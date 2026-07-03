//! Rate-limiting tree: one global concurrency cap + per-domain rate limiters.
//!
//! A shared `Semaphore` (permits=GLOBAL_CONCURRENCY) caps overall concurrency,
//! and each domain gets a `governor` direct rate limiter that enforces the
//! 500ms minimum spacing, plus a small per-domain semaphore for the
//! maxConcurrent=2 cap. Cancellation drops in-flight waits immediately.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use governor::{
    clock::DefaultClock, state::direct::NotKeyed, state::InMemoryState, Quota, RateLimiter,
};
use nonzero_ext::nonzero;
use tokio::sync::{Mutex, Semaphore, SemaphorePermit};
use tokio_util::sync::CancellationToken;

use crate::config::{GLOBAL_CONCURRENCY, PER_DOMAIN_CONCURRENCY, PER_DOMAIN_MIN_TIME_MS};

/// A per-domain limiter: its own small concurrency semaphore + a min-time
/// governor. Cloned cheaply (all fields are Arc-shared).
#[derive(Clone)]
struct DomainLimiter {
    /// Caps concurrent in-flight requests to this domain.
    concurrency: Arc<Semaphore>,
    /// Enforces the minimum gap between requests (500ms).
    min_time: Arc<RateLimiter<NotKeyed, InMemoryState, DefaultClock>>,
}

impl DomainLimiter {
    fn new() -> Self {
        // One permit per PER_DOMAIN_MIN_TIME window — at most one request
        // every 500ms to this domain.
        let quota = Quota::with_period(Duration::from_millis(PER_DOMAIN_MIN_TIME_MS))
            .expect("min time > 0")
            .allow_burst(nonzero!(1u32));
        DomainLimiter {
            concurrency: Arc::new(Semaphore::new(PER_DOMAIN_CONCURRENCY)),
            min_time: Arc::new(RateLimiter::direct(quota)),
        }
    }
}

/// The limiter tree: a global semaphore + lazily-created per-domain limiters.
pub struct RateLimiters {
    /// Global concurrency cap (permits = GLOBAL_CONCURRENCY).
    global: Arc<Semaphore>,
    /// Per-domain limiters, created on first use.
    domains: Arc<Mutex<HashMap<String, DomainLimiter>>>,
}

impl RateLimiters {
    pub fn new() -> Self {
        RateLimiters {
            global: Arc::new(Semaphore::new(GLOBAL_CONCURRENCY)),
            domains: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Run `f` under both the global and per-domain limits for `domain`.
    ///
    /// Acquires (in order): global permit → domain min-time slot → domain
    /// concurrency permit. Each acquisition races against `token`; on cancel
    /// the task aborts and any acquired permit is released (permits drop on
    /// scope exit). Returns `None` if cancelled before `f` could run.
    pub async fn schedule<F, T>(&self, domain: &str, token: &CancellationToken, f: F) -> Option<T>
    where
        F: std::future::Future<Output = T>,
    {
        // 1. Global concurrency permit — held for the whole request.
        let _global_permit = select_acquire(&self.global, token).await?;

        // 2. Fetch-or-create the domain limiter, then drop the map lock
        //    before awaiting (don't hold the Mutex across the request).
        let domain_limiter = {
            let mut domains = self.domains.lock().await;
            domains
                .entry(domain.to_owned())
                .or_insert_with(DomainLimiter::new)
                .clone()
        };

        // 3. Domain min-time (500ms spacing).
        tokio::select! {
            _ = domain_limiter.min_time.until_ready() => {}
            _ = token.cancelled() => return None,
        }

        // 4. Domain concurrency permit — held for the whole request.
        let _domain_permit = select_acquire(&domain_limiter.concurrency, token).await?;

        // 5. Run the work; permits release when this scope ends.
        Some(f.await)
    }
}

impl Default for RateLimiters {
    fn default() -> Self {
        Self::new()
    }
}

/// Acquire a single permit, racing against cancellation.
/// Returns the held permit on success, None if cancelled first.
///
/// Shared by `RateLimiters::schedule` (HTTP concurrency) and the screenshot
/// orchestrator in `commands.rs` (screenshot concurrency) — both cap concurrent
/// OS-heavy work behind a semaphore that drops on cancel (CLAUDE.md §DRY).
pub(crate) async fn select_acquire<'a>(
    semaphore: &'a Semaphore,
    token: &CancellationToken,
) -> Option<SemaphorePermit<'a>> {
    tokio::select! {
        permit = semaphore.acquire() => permit.ok(),
        _ = token.cancelled() => None,
    }
}
