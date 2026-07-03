//! Shared HTTP helpers used by both the link checker and the site crawler.
//!
//! Keeping these in one place prevents drift between the two engines
//! (CLAUDE.md §DRY: never copy-paste logic across link_checker and
//! site_crawler). Error details, domain extraction, the retry ladder, and
//! status classification all live here.

use std::time::{Duration, Instant};

use reqwest::{Client, StatusCode};
use tokio_util::sync::CancellationToken;

use crate::config::{MAX_REDIRECTS, MAX_RETRIES, REQUEST_TIMEOUT_MS, RETRY_DELAY_MS};
use crate::types::{ErrorCategory, ErrorDetails};

// ── URL helpers ──────────────────────────────────────────────────────────────

/// Extract the hostname from a URL, falling back to the raw string on failure.
pub fn extract_domain(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_owned()))
        .unwrap_or_else(|| url.to_owned())
}

// ── Error-details factory ────────────────────────────────────────────────────

/// Per-category human-readable copy (description + suggested action).
fn error_copy(category: ErrorCategory) -> (&'static str, &'static str) {
    match category {
        ErrorCategory::Ok => ("The link is accessible.", "No action needed."),
        ErrorCategory::Redirect => (
            "The link redirects successfully to a working page.",
            "Consider updating to the final URL to avoid the redirect.",
        ),
        ErrorCategory::NotFound => (
            "The page does not exist on the server.",
            "Remove or update this link.",
        ),
        ErrorCategory::ServerError => (
            "The server encountered an error while processing the request.",
            "Check again later; contact the site owner if persistent.",
        ),
        ErrorCategory::NetworkError => (
            "Could not establish a connection (DNS failure, refused, or SSL error).",
            "Verify the domain is correct and the site is online.",
        ),
        ErrorCategory::Timeout => (
            "The server did not respond within the time limit.",
            "Check again later; the site may be temporarily slow.",
        ),
        ErrorCategory::RedirectLoop => (
            "The URL creates an infinite redirect chain.",
            "Remove this link; the redirect configuration is broken.",
        ),
        ErrorCategory::Blocked => (
            "Access is restricted (authentication required or rate-limited).",
            "The link may work for authenticated users; verify manually.",
        ),
        ErrorCategory::InvalidUrl => (
            "The URL is malformed and cannot be requested.",
            "Fix the URL format.",
        ),
    }
}

/// Build a full ErrorDetails (description + suggestedAction + retryable flag).
pub fn build_error_details(category: ErrorCategory, raw_error: &str) -> ErrorDetails {
    let (description, suggested_action) = error_copy(category);
    ErrorDetails {
        specific_error: raw_error.to_owned(),
        description: description.to_owned(),
        suggested_action: suggested_action.to_owned(),
        is_retryable: category.is_retryable(),
    }
}

// ── Fetch + retry/classify ───────────────────────────────────────────────────

/// Terminal network-level failure after all retries are exhausted.
pub struct FetchFailure {
    pub category: ErrorCategory,
    pub status_text: String,
    pub raw_error: String,
    pub response_time: Duration,
}

pub enum FetchOutcome {
    Success {
        status: StatusCode,
        final_url: String,
        response_time: Duration,
        content_type: String,
        response: reqwest::Response,
    },
    Failure(FetchFailure),
}

/// Build a single shared reqwest client (connection-pooled, rustls).
pub fn build_http_client() -> Client {
    Client::builder()
        .redirect(reqwest::redirect::Policy::limited(MAX_REDIRECTS))
        .timeout(Duration::from_millis(REQUEST_TIMEOUT_MS))
        .build()
        .expect("failed to build reqwest client")
}

/// GET `url` with timeout + retry, classifying network-level failures into
/// an `ErrorCategory`.
///
/// Shared by the single-URL checker and the crawler so the retry ladder
/// lives in exactly one place (CLAUDE.md §DRY).
///
/// - Returns early (cancelled) if `token` is cancelled.
/// - Retries timeouts up to MAX_RETRIES times, other network errors once,
///   waiting RETRY_DELAY_MS between attempts.
/// - Redirect loops are terminal immediately.
pub async fn fetch_with_retry(
    client: &Client,
    url: &str,
    headers: &[(String, String)],
    token: &CancellationToken,
) -> FetchOutcome {
    fetch_with_retry_inner(client, url, headers, token, 0).await
}

async fn fetch_with_retry_inner(
    client: &Client,
    url: &str,
    headers: &[(String, String)],
    token: &CancellationToken,
    retry_count: u32,
) -> FetchOutcome {
    let start = Instant::now();

    let mut req = client.get(url);
    for (k, v) in headers {
        req = req.header(k, v);
    }

    // If already cancelled before we start, bail immediately.
    if token.is_cancelled() {
        return cancelled_outcome(start);
    }
    // Race the request against cancellation — reqwest honors its own
    // timeout (set on the client), but we also want cancellation to win.
    let send = req.send();
    let result = tokio::select! {
        r = send => r,
        _ = token.cancelled() => return cancelled_outcome(start),
    };

    match result {
        Ok(response) => {
            let status = response.status();
            let final_url = response.url().to_string();
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            FetchOutcome::Success {
                status,
                final_url,
                response_time: start.elapsed(),
                content_type,
                response,
            }
        }
        Err(err) => {
            if token.is_cancelled() {
                return cancelled_outcome(start);
            }

            let response_time = start.elapsed();
            let err_str = err.to_string();

            // Timeout → retry, then classify as TIMEOUT.
            if err.is_timeout() {
                if retry_count < MAX_RETRIES {
                    if sleep_or_cancel(Duration::from_millis(RETRY_DELAY_MS), token)
                        .await
                        .is_err()
                    {
                        return cancelled_outcome(start);
                    }
                    return Box::pin(fetch_with_retry_inner(
                        client,
                        url,
                        headers,
                        token,
                        retry_count + 1,
                    ))
                    .await;
                }
                return FetchOutcome::Failure(FetchFailure {
                    category: ErrorCategory::Timeout,
                    status_text: "Timeout".into(),
                    raw_error: "Request timed out".into(),
                    response_time,
                });
            }

            // Redirect loops are terminal.
            if err.is_redirect() || err_str.contains("redirect") || err_str.contains("too many") {
                return FetchOutcome::Failure(FetchFailure {
                    category: ErrorCategory::RedirectLoop,
                    status_text: "Redirect Loop".into(),
                    raw_error: err_str,
                    response_time,
                });
            }

            // Other network errors (DNS, refused, SSL) → retry once, then classify.
            if retry_count == 0 {
                if sleep_or_cancel(Duration::from_millis(RETRY_DELAY_MS), token)
                    .await
                    .is_err()
                {
                    return cancelled_outcome(start);
                }
                return Box::pin(fetch_with_retry_inner(
                    client,
                    url,
                    headers,
                    token,
                    retry_count + 1,
                ))
                .await;
            }
            FetchOutcome::Failure(FetchFailure {
                category: ErrorCategory::NetworkError,
                status_text: "Network Error".into(),
                raw_error: err_str,
                response_time,
            })
        }
    }
}

fn cancelled_outcome(start: Instant) -> FetchOutcome {
    FetchOutcome::Failure(FetchFailure {
        category: ErrorCategory::NetworkError,
        status_text: "Cancelled".into(),
        raw_error: "Operation cancelled".into(),
        response_time: start.elapsed(),
    })
}

/// Sleep that aborts immediately if the token cancels. Returns Err on cancel.
pub async fn sleep_or_cancel(dur: Duration, token: &CancellationToken) -> Result<(), ()> {
    tokio::select! {
        _ = tokio::time::sleep(dur) => Ok(()),
        _ = token.cancelled() => Err(()),
    }
}

// ── Status-code classification ───────────────────────────────────────────────

/// Whether a status code is a 2xx success. Centralized so the crawler, the
/// sitemap fetcher, and `classify_status` all agree on the success band
/// (CLAUDE.md §DRY — don't re-derive `(200..300)` inline).
pub fn is_success_status(status: u16) -> bool {
    (200..300).contains(&status)
}

/// Classify an HTTP status code into an ErrorCategory.
pub fn classify_status(status: u16, is_redirected: bool) -> ErrorCategory {
    if is_success_status(status) {
        return if is_redirected {
            ErrorCategory::Redirect
        } else {
            ErrorCategory::Ok
        };
    }
    if status == 401 || status == 403 || status == 429 {
        return ErrorCategory::Blocked;
    }
    if (400..500).contains(&status) {
        return ErrorCategory::NotFound;
    }
    if status >= 500 {
        return ErrorCategory::ServerError;
    }
    // 3xx that wasn't followed to a 2xx.
    if is_redirected {
        ErrorCategory::Redirect
    } else {
        ErrorCategory::Ok
    }
}
