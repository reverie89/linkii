//! Site crawler: BFS over a domain + external-link status checks.
//!
//! Discovers pages via sitemap.xml (and robots.txt Sitemap: directives),
//! BFS-crawls internal links extracting `<a href>`s, then checks all external
//! links concurrently. Reuses the shared HTTP helpers (CLAUDE.md §DRY: link
//! extraction, fetch, and classification all flow through http_shared).

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

use chrono::Utc;
use reqwest::{Client, StatusCode};
use scraper::{Html, Selector};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::browser_profiles::get_random_profile;
use crate::config::MAX_CRAWL_PAGES;
use crate::services::http_shared::{
    build_error_details, classify_status, fetch_with_retry, is_success_status, FetchOutcome,
};
use crate::services::link_checker::CheckCallbacks;
use crate::services::rate_limit::RateLimiters;
use crate::services::sitemap;
use crate::types::{
    ElementType, ErrorCategory, LinkCheckResult, LinkCheckStep, ProgressUpdate, StepUpdate,
};

/// A queued page to crawl, with the page it was discovered on.
struct QueuedPage {
    url: String,
    found_on_page: Option<String>,
    /// The sitemap file this URL was listed in (sitemap-seeded pages only).
    /// HTML-discovered links always carry `found_on_page` and leave this None.
    source_sitemap: Option<String>,
    /// The kind of element that referenced this URL. `None` = anchor (the
    /// legacy default); `Some(Image)` etc. for non-anchor resources. Set on
    /// resource URLs discovered by `extract_resources` so the emitted
    /// `LinkCheckResult` carries the right `element_type`.
    element_type: Option<ElementType>,
}

/// Shared progress counters for a crawl, cheaply cloneable (all Arc).
#[derive(Clone)]
struct CrawlCounters {
    checked: Arc<tokio::sync::Mutex<u32>>,
    broken_count: Arc<tokio::sync::Mutex<u32>>,
    warning_count: Arc<tokio::sync::Mutex<u32>>,
    pages_crawled: Arc<tokio::sync::Mutex<u32>>,
}

/// Emit a result: honour pause + cancellation, update counters, dispatch.
async fn emit_result(
    counters: &CrawlCounters,
    callbacks: &CheckCallbacks,
    result: LinkCheckResult,
    token: &CancellationToken,
) {
    if token.is_cancelled() {
        return;
    }
    (callbacks.wait_for_resume)().await;
    if token.is_cancelled() {
        return;
    }
    {
        let mut c = counters.checked.lock().await;
        *c += 1;
        let cat = result.error_category;
        if cat.is_broken() {
            *counters.broken_count.lock().await += 1;
        } else if cat.is_warning() {
            *counters.warning_count.lock().await += 1;
        }
    }
    (callbacks.on_result)(result);
}

/// Emit a progress update from the current counters. `discovered_total` is
/// the size of `checked_urls` (the true discovered count, not double-counting
/// external links).
async fn emit_progress(
    counters: &CrawlCounters,
    callbacks: &CheckCallbacks,
    current_url: String,
    discovered_total: usize,
    token: &CancellationToken,
) {
    if token.is_cancelled() {
        return;
    }
    let c = *counters.checked.lock().await;
    let b = *counters.broken_count.lock().await;
    let w = *counters.warning_count.lock().await;
    let pc = *counters.pages_crawled.lock().await;
    let total = discovered_total.max(c as usize) as u32;
    (callbacks.on_progress)(ProgressUpdate {
        checked: c,
        total,
        broken_count: b,
        warning_count: w,
        current_url,
        pages_crawled: Some(pc),
    });
}

/// Crawl `start_url` and check every link found.
///
/// Orchestrates three phases, each extracted into its own function so this
/// body reads as the high-level recipe (CLAUDE.md §KISS — a 200-line function
/// is a smell):
///   1. `seed_crawl_frontier` — discover sitemap seeds + enqueue the start URL
///   2. the BFS loop (`crawl_internal_pages`) — fetch each internal page,
///      extract its links, route internal vs external
///   3. `check_external_links` — check all discovered external links concurrently
pub async fn crawl_site(
    start_url: String,
    check_resources: bool,
    client: &Client,
    callbacks: &CheckCallbacks,
    token: &CancellationToken,
) {
    let limiters = Arc::new(RateLimiters::new());

    // Validate the start URL — emit a single INVALID_URL result if it won't parse.
    let parsed_start = match Url::parse(&start_url) {
        Ok(u) => u,
        Err(_) => {
            let checked_at = Utc::now().to_rfc3339();
            (callbacks.on_result)(LinkCheckResult {
                sn: None,
                url: start_url,
                final_url: None,
                status: None,
                status_text: "Invalid URL".into(),
                response_time: None,
                error_category: ErrorCategory::InvalidUrl,
                error_details: build_error_details(
                    ErrorCategory::InvalidUrl,
                    "Cannot parse start URL",
                ),
                screenshot_path: None,
                screenshot_annotation_error: None,
                screenshot_capture_error: None,
                target_element_html: None,
                element_type: None,
                checked_at,
                found_on_page: None,
                source_sitemap: None,
                current_step: None,
            });
            return;
        }
    };
    let start_hostname = parsed_start.host_str().unwrap_or("").to_owned();

    let counters = CrawlCounters::new();
    let mut frontier = CrawlFrontier::new();

    // Step 1: seed the crawl queue with the start URL + sitemap-discovered URLs.
    seed_crawl_frontier(
        &start_url,
        &start_hostname,
        client,
        callbacks,
        token,
        &mut frontier,
    )
    .await;
    if token.is_cancelled() {
        return;
    }

    // Step 2: BFS-crawl internal pages, extracting + routing links.
    crawl_internal_pages(
        &start_hostname,
        check_resources,
        client,
        callbacks,
        token,
        &limiters,
        &counters,
        &mut frontier,
    )
    .await;
    if token.is_cancelled() {
        return;
    }

    // Step 3: check all discovered external links concurrently.
    check_external_links(
        client,
        callbacks,
        token,
        &limiters,
        &counters,
        &mut frontier,
    )
    .await;
}

/// The mutable bookkeeping a crawl accumulates: the BFS queue, the set of URLs
/// already dispatched (so a link discovered twice isn't fetched twice), the set
/// of pages already crawled, the pending external links, and the referrer map
/// (which page's `<a href>` first discovered each link). Bundled into a struct
/// so the phase functions take one `&mut` instead of five.
struct CrawlFrontier {
    crawled: HashSet<String>,
    checked_urls: HashSet<String>,
    crawl_queue: VecDeque<QueuedPage>,
    external_queue: Vec<QueuedPage>,
    /// The real referrer (the page whose `<a href>` discovered a link) for every
    /// extracted link — including ones already enqueued as sitemap seeds (which
    /// carry `found_on_page=None`). Resolved at result-emit time so a
    /// sitemap-seeded page that's also linked from a real page gets its real
    /// referrer, and the screenshot captures the page that *contains* the link
    /// rather than the broken destination.
    referrer_of: HashMap<String, String>,
}

impl CrawlFrontier {
    fn new() -> Self {
        Self {
            crawled: HashSet::new(),
            checked_urls: HashSet::new(),
            crawl_queue: VecDeque::new(),
            external_queue: Vec::new(),
            referrer_of: HashMap::new(),
        }
    }

    /// Record that `link` was discovered on `page_url`. First-wins: the earliest
    /// (most authoritative) referrer is kept, so a sitemap seed (None) is beaten
    /// by a real page that links to the same URL.
    fn record_referrer(&mut self, link: &str, page_url: &str) {
        self.referrer_of
            .entry(link.to_owned())
            .or_insert_with(|| page_url.to_owned());
    }

    /// Route a freshly-extracted link: mark its referrer, and if unseen, enqueue
    /// it to the internal crawl queue (same host) or the external check queue.
    fn route_extracted_link(&mut self, link: String, page_url: &str, start_hostname: &str) {
        self.record_referrer(&link, page_url);
        if !self.checked_urls.insert(link.clone()) {
            return;
        }
        match Url::parse(&link) {
            Ok(u) => {
                let link_host = u.host_str().unwrap_or("");
                if link_host == start_hostname {
                    self.crawl_queue.push_back(QueuedPage {
                        url: link,
                        found_on_page: Some(page_url.to_owned()),
                        source_sitemap: None,
                        element_type: None,
                    });
                } else {
                    self.external_queue.push(QueuedPage {
                        url: link,
                        found_on_page: Some(page_url.to_owned()),
                        source_sitemap: None,
                        element_type: None,
                    });
                }
            }
            Err(_) => {} // skip unparseable
        }
    }

    /// Route a freshly-extracted non-anchor resource (image/script/etc.).
    /// Resources are ALWAYS check-only — they never enter the crawl frontier
    /// (an image's bytes have no `<a href>` to follow), so they bypass the
    /// internal/external host split and go straight to the check queue. The
    /// caller (`extract_resources`) has already excluded URLs that appear on an
    /// anchor, so the resource type wins here.
    fn route_extracted_resource(&mut self, url: String, page_url: &str, et: ElementType) {
        self.record_referrer(&url, page_url);
        if !self.checked_urls.insert(url.clone()) {
            return;
        }
        self.external_queue.push(QueuedPage {
            url,
            found_on_page: Some(page_url.to_owned()),
            source_sitemap: None,
            element_type: Some(et),
        });
    }
}

impl CrawlCounters {
    fn new() -> Self {
        Self {
            checked: Arc::new(tokio::sync::Mutex::new(0u32)),
            broken_count: Arc::new(tokio::sync::Mutex::new(0u32)),
            warning_count: Arc::new(tokio::sync::Mutex::new(0u32)),
            pages_crawled: Arc::new(tokio::sync::Mutex::new(0u32)),
        }
    }
}

/// Step 1: discover sitemap seeds and enqueue the start URL + seeds into the
/// frontier's crawl queue. The start URL is always the crawl root (an explicit
/// entry point, never attributed to a sitemap); sitemap-discovered seeds follow,
/// each tagged with its source sitemap.
async fn seed_crawl_frontier(
    start_url: &str,
    start_hostname: &str,
    client: &Client,
    callbacks: &CheckCallbacks,
    token: &CancellationToken,
    frontier: &mut CrawlFrontier,
) {
    (callbacks.wait_for_resume)().await;
    let sitemap_urls = if token.is_cancelled() {
        Vec::new()
    } else {
        sitemap::discover_sitemap_urls(client, start_hostname, token).await
    };

    // The user-entered start URL is always the crawl root, regardless of
    // whether a sitemap was found: it is an explicit entry point (not a sitemap
    // discovery), so it carries no source_sitemap and renders as a top-level
    // page root rather than nesting under a sitemap group. Seeded first so
    // `checked_urls` dedupes it ahead of any sitemap listing for the same URL.
    let norm_start = normalise_url(start_url);
    frontier.checked_urls.insert(norm_start.clone());
    frontier.crawl_queue.push_back(QueuedPage {
        url: norm_start,
        found_on_page: None,
        source_sitemap: None,
        element_type: None,
    });

    // Sitemap-discovered seeds are appended after the start URL. Each carries
    // its source sitemap so renderer/export can attribute orphans correctly.
    for (u, source) in sitemap_urls {
        let norm = normalise_url(&u);
        if frontier.checked_urls.insert(norm.clone()) {
            frontier.crawl_queue.push_back(QueuedPage {
                url: norm,
                found_on_page: None,
                source_sitemap: Some(source),
                element_type: None,
            });
        }
    }
}

/// Step 2: BFS-crawl every internal page. Dequeue a page, fetch it, emit its
/// result + progress, then extract its links and route each to the internal or
/// external queue. Stops on cancellation or when `MAX_CRAWL_PAGES` is reached.
async fn crawl_internal_pages(
    start_hostname: &str,
    check_resources: bool,
    client: &Client,
    callbacks: &CheckCallbacks,
    token: &CancellationToken,
    limiters: &Arc<RateLimiters>,
    counters: &CrawlCounters,
    frontier: &mut CrawlFrontier,
) {
    while let Some(next_page) = frontier.crawl_queue.pop_front() {
        if token.is_cancelled() {
            break;
        }
        if *counters.pages_crawled.lock().await >= MAX_CRAWL_PAGES as u32 {
            break;
        }
        let page_url = next_page.url.clone();
        let found_on_page = next_page.found_on_page.clone();
        let source_sitemap = next_page.source_sitemap.clone();
        // Prefer the real referrer over a sitemap seed's None — so a seeded
        // page that's also linked from a real page annotates on that page.
        let found_on_page = resolve_found_on_page(
            found_on_page.as_deref(),
            frontier.referrer_of.get(&page_url).map(|s| s.as_str()),
        );
        if frontier.crawled.contains(&page_url) {
            continue;
        }
        (callbacks.wait_for_resume)().await;
        if token.is_cancelled() {
            break;
        }
        frontier.crawled.insert(page_url.clone());
        *counters.pages_crawled.lock().await += 1;
        let checked_at = Utc::now().to_rfc3339();

        (callbacks.on_step_update)(build_http_request_step(
            &page_url,
            &checked_at,
            found_on_page.as_deref(),
            source_sitemap.as_deref(),
            None,
        ));

        let fetched = {
            let client = client.clone();
            let start_hostname = start_hostname.to_owned();
            let page_url = page_url.clone();
            // Clone token for the closure; the outer clone is borrowed by schedule.
            let inner_token = token.clone();
            limiters
                .schedule(start_hostname.as_str(), token, async move {
                    if inner_token.is_cancelled() {
                        return None;
                    }
                    Some(fetch_page(&client, &page_url, &inner_token).await)
                })
                .await
        };

        // schedule() returns Option<T> where T is the closure's output;
        // the closure returns Option<PageFetchResult>, so unwrap twice.
        let fetched = match fetched {
            Some(Some(f)) => f,
            _ => break, // cancelled (before or during the closure)
        };
        if token.is_cancelled() {
            break;
        }

        (callbacks.on_step_update)(build_http_complete_step(
            &page_url,
            &checked_at,
            &fetched,
            found_on_page.as_deref(),
            source_sitemap.as_deref(),
            None,
        ));

        let result = page_fetch_to_link_result(
            &page_url,
            &fetched,
            &checked_at,
            found_on_page.as_deref(),
            source_sitemap.as_deref(),
            None,
        );
        emit_result(counters, callbacks, result, token).await;
        if token.is_cancelled() {
            break;
        }
        let cu = frontier.checked_urls.len();
        emit_progress(counters, callbacks, page_url.clone(), cu, token).await;

        let final_url = fetched.final_url_or(&page_url);
        if !should_extract_links_after_fetch(&final_url, start_hostname) {
            continue;
        }

        let html = match &fetched.html {
            Some(h) => h.clone(),
            None => continue,
        };

        // Extract links and route internal vs external.
        let links = extract_links(&html, &final_url);
        let anchor_set: HashSet<String> = links.iter().cloned().collect();
        for link in links {
            frontier.route_extracted_link(link, &page_url, start_hostname);
        }

        // Optionally also discover non-anchor resources (images, scripts,
        // stylesheets, etc.). These are CHECK-ONLY: they never enter the crawl
        // frontier (fetching an image's bytes to "extract links" from them
        // would be garbage), so they're routed straight to the external-check
        // queue regardless of host. Deduped against anchors so a URL that
        // appears on both an `<a>` and an `<img>` is checked once as an anchor.
        if check_resources {
            for (res_url, et) in extract_resources(&html, &final_url, &anchor_set) {
                frontier.route_extracted_resource(res_url, &page_url, et);
            }
        }
    }
}

/// Step 3: check every discovered external link concurrently, each throttled
/// by its own per-domain limiter. External links keep their discovered referrer
/// (resolved against the referrer map for consistency).
async fn check_external_links(
    client: &Client,
    callbacks: &CheckCallbacks,
    token: &CancellationToken,
    limiters: &Arc<RateLimiters>,
    counters: &CrawlCounters,
    frontier: &mut CrawlFrontier,
) {
    // Drain the external queue so the borrow on `frontier` ends before spawning
    // (the tasks only need the cloned per-item data, not the frontier itself).
    let external_queue = std::mem::take(&mut frontier.external_queue);

    let mut tasks = Vec::new();
    for mut ext in external_queue {
        // External links are discovered with a real referrer, but resolve
        // anyway for consistency (and in case a future change seeds them None).
        ext.found_on_page = resolve_found_on_page(
            ext.found_on_page.as_deref(),
            frontier.referrer_of.get(&ext.url).map(|s| s.as_str()),
        );
        let domain = crate::services::http_shared::extract_domain(&ext.url);
        let client = client.clone();
        let limiters = Arc::clone(limiters);
        let callbacks = callbacks.clone();
        let token = token.clone();
        let counters = counters.clone();

        tasks.push(tokio::spawn(async move {
            let checked_at = Utc::now().to_rfc3339();
            let ran = limiters
                .schedule(&domain, &token, async {
                    if token.is_cancelled() {
                        return None;
                    }
                    (callbacks.wait_for_resume)().await;
                    if token.is_cancelled() {
                        return None;
                    }
                    (callbacks.on_step_update)(build_http_request_step(
                        &ext.url,
                        &checked_at,
                        ext.found_on_page.as_deref(),
                        ext.source_sitemap.as_deref(),
                        ext.element_type,
                    ));

                    let fetched = fetch_page(&client, &ext.url, &token).await;
                    (callbacks.on_step_update)(build_http_complete_step(
                        &ext.url,
                        &checked_at,
                        &fetched,
                        ext.found_on_page.as_deref(),
                        ext.source_sitemap.as_deref(),
                        ext.element_type,
                    ));
                    let result = page_fetch_to_link_result(
                        &ext.url,
                        &fetched,
                        &checked_at,
                        ext.found_on_page.as_deref(),
                        ext.source_sitemap.as_deref(),
                        ext.element_type,
                    );

                    emit_result(&counters, &callbacks, result, &token).await;
                    Some(())
                })
                .await;
            let _ = ran;
        }));
    }
    for t in tasks {
        let _ = t.await;
    }
}

/// Check every link found *on* a set of seed pages. Used by the `Check URLs`
/// command: each entered URL is fetched as HTML, its `<a href>` links are
/// extracted, and every discovered link is checked — with `found_on_page` set
/// to the seed page that contained it. This is a depth-1 crawl with no sitemap
/// discovery and no internal recursion: the entered pages are the *sources*,
/// their links are the *destinations*.
///
/// This makes `Check URLs` consistent with `Check Website`: a "broken link"
/// only exists in the context of a page that links to it, so every checked
/// link carries the page it was found on — and the screenshot layer can
/// annotate the link on that page.
///
/// Reuses the crawler's fetch/extract/emit helpers (CLAUDE.md §DRY). The seed
/// pages themselves are NOT emitted as results — only the links found on them.
/// (If a seed is itself unreachable, that surfaces as its discovered links
/// being empty, not as a separate result.)
pub async fn check_links_on_pages(
    seeds: Vec<String>,
    check_resources: bool,
    client: &Client,
    callbacks: &CheckCallbacks,
    token: &CancellationToken,
) {
    let limiters = Arc::new(RateLimiters::new());

    let counters = CrawlCounters {
        checked: Arc::new(tokio::sync::Mutex::new(0u32)),
        broken_count: Arc::new(tokio::sync::Mutex::new(0u32)),
        warning_count: Arc::new(tokio::sync::Mutex::new(0u32)),
        pages_crawled: Arc::new(tokio::sync::Mutex::new(0u32)),
    };

    // Fetch each seed page and collect (link, found_on_page, element_type)
    // triples, deduped by link across all seeds. First-seen wins for the
    // referrer, matching the crawler's first-seen-authority rule.
    let mut discovered: HashMap<String, (String, Option<ElementType>)> = HashMap::new();
    let mut seeds_crawled: u32 = 0;

    for seed in seeds {
        if token.is_cancelled() {
            break;
        }
        let norm_seed = normalise_url(&seed);
        (callbacks.wait_for_resume)().await;
        if token.is_cancelled() {
            break;
        }

        let checked_at = Utc::now().to_rfc3339();
        (callbacks.on_step_update)(build_http_request_step(
            &norm_seed,
            &checked_at,
            None,
            None,
            None,
        ));

        let domain = crate::services::http_shared::extract_domain(&norm_seed);
        let fetched = {
            let client = client.clone();
            let norm_seed = norm_seed.clone();
            let inner_token = token.clone();
            limiters
                .schedule(&domain, &token, async move {
                    if inner_token.is_cancelled() {
                        return None;
                    }
                    Some(fetch_page(&client, &norm_seed, &inner_token).await)
                })
                .await
        };
        let fetched = match fetched {
            Some(Some(f)) => f,
            _ => break, // cancelled
        };
        seeds_crawled += 1;
        *counters.pages_crawled.lock().await = seeds_crawled;

        (callbacks.on_step_update)(build_http_complete_step(
            &norm_seed,
            &checked_at,
            &fetched,
            None,
            None,
            None,
        ));

        let html = match &fetched.html {
            Some(h) => h.clone(),
            None => continue, // non-HTML or error — no links to extract
        };

        let final_url = fetched.final_url_or(&norm_seed);
        let anchor_links = extract_links(&html, &final_url);
        let anchor_set: HashSet<String> = anchor_links.iter().cloned().collect();
        for link in anchor_links {
            discovered
                .entry(link)
                .or_insert_with(|| (norm_seed.clone(), None));
        }

        // Optionally also discover non-anchor resources (same dedup-against-
        // anchors rule as the crawler). Resources carry their ElementType so
        // the emitted result + screenshot annotation reflect the right tag.
        if check_resources {
            for (res_url, et) in extract_resources(&html, &final_url, &anchor_set) {
                discovered
                    .entry(res_url)
                    .or_insert_with(|| (norm_seed.clone(), Some(et)));
            }
        }
    }

    if token.is_cancelled() {
        return;
    }

    // Check every discovered link concurrently. Each carries the seed it was
    // found on as found_on_page. Unlike crawl_site, there is no
    // internal/external routing — every link on the page is checked.
    let discovered_count = discovered.len();
    let mut tasks = Vec::new();
    for (link, (found_on_page, element_type)) in discovered {
        let domain = crate::services::http_shared::extract_domain(&link);
        let client = client.clone();
        let limiters = limiters.clone();
        let callbacks = callbacks.clone();
        let token = token.clone();
        let counters = counters.clone();

        tasks.push(tokio::spawn(async move {
            let checked_at = Utc::now().to_rfc3339();
            let ran = limiters
                .schedule(&domain, &token, async {
                    if token.is_cancelled() {
                        return None;
                    }
                    (callbacks.wait_for_resume)().await;
                    if token.is_cancelled() {
                        return None;
                    }
                    (callbacks.on_step_update)(build_http_request_step(
                        &link,
                        &checked_at,
                        Some(&found_on_page),
                        None,
                        element_type,
                    ));

                    let fetched = fetch_page(&client, &link, &token).await;
                    (callbacks.on_step_update)(build_http_complete_step(
                        &link,
                        &checked_at,
                        &fetched,
                        Some(&found_on_page),
                        None,
                        element_type,
                    ));
                    let result = page_fetch_to_link_result(
                        &link,
                        &fetched,
                        &checked_at,
                        Some(&found_on_page),
                        None,
                        element_type,
                    );
                    emit_result(&counters, &callbacks, result, &token).await;
                    Some(())
                })
                .await;
            let _ = ran;
        }));
    }
    for t in tasks {
        let _ = t.await;
    }

    // Final progress update. `total` is the discovered-link count.
    emit_progress(&counters, callbacks, String::new(), discovered_count, token).await;
}

// ── Crawl-only helpers ──────────────────────────────────────────────────────

/// Resolve the effective referrer for a link.
///
/// A real referrer (a page whose `<a href>` discovered the link) beats a
/// sitemap seed's `None`. Sitemap-seeded pages start with `found_on_page =
/// None` (see the seed loop), and the link-extraction dedup otherwise freezes
/// that None — even when a real page links to them. The `referrer_of` map
/// captures the real referrer for every extracted link; this helper merges the
/// two so screenshots annotate on the page that *contains* the link.
///
/// - `seed`: the value carried on the queued page (None for sitemap seeds).
/// - `referrer`: the real referrer from `referrer_of`, if any.
///
/// Rule: seed wins if non-empty (first-seen authority); otherwise referrer.
fn resolve_found_on_page(seed: Option<&str>, referrer: Option<&str>) -> Option<String> {
    seed.filter(|s| !s.trim().is_empty())
        .or(referrer)
        .map(str::to_owned)
}

/// Only extract links from pages that remain on the crawl seed's host after
/// redirects. Cross-host redirects are valid link results, not new crawl roots.
fn should_extract_links_after_fetch(final_url: &str, start_hostname: &str) -> bool {
    Url::parse(final_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h == start_hostname))
        .unwrap_or(false)
}

/// Strip fragment + trailing slash (except root).
fn normalise_url(url: &str) -> String {
    match Url::parse(url) {
        Ok(mut u) => {
            u.set_fragment(None);
            if u.path() != "/" && u.path().ends_with('/') {
                let p = u.path().trim_end_matches('/').to_owned();
                u.set_path(&p);
            }
            u.to_string()
        }
        Err(_) => url.to_owned(),
    }
}

/// The result of fetching a page for crawling.
struct PageFetchResult {
    status: Option<StatusCode>,
    status_text: String,
    final_url: String,
    response_time_ms: u64,
    /// HTML body — only for 2xx text/html responses.
    html: Option<String>,
    error_category: Option<ErrorCategory>,
    raw_error: Option<String>,
}

impl PageFetchResult {
    /// final_url if set, else fallback.
    fn final_url_or(&self, fallback: &str) -> String {
        if self.final_url.is_empty() {
            fallback.to_owned()
        } else {
            self.final_url.clone()
        }
    }
}

/// Fetch a page for crawling. Like fetch_with_retry but also reads the body
/// for text/html 2xx responses (so the crawler can extract links).
async fn fetch_page(client: &Client, url: &str, token: &CancellationToken) -> PageFetchResult {
    let headers = get_random_profile().headers;
    let outcome = fetch_with_retry(client, url, &headers, token).await;
    match outcome {
        FetchOutcome::Failure(f) => PageFetchResult {
            status: None,
            status_text: f.status_text,
            final_url: url.to_owned(),
            response_time_ms: f.response_time.as_millis() as u64,
            html: None,
            error_category: Some(f.category),
            raw_error: Some(f.raw_error),
        },
        FetchOutcome::Success {
            status,
            final_url,
            response,
            content_type,
            response_time,
        } => {
            let status_text = status.canonical_reason().unwrap_or("").to_owned();
            let status_u16 = status.as_u16();
            let mut html = None;
            if is_success_status(status_u16) && content_type.contains("text/html") {
                // Read the body — required for link extraction. Errors here
                // are treated as a non-HTML response (no links to extract).
                if let Ok(body) = response.text().await {
                    html = Some(body);
                }
            }
            PageFetchResult {
                status: Some(status),
                status_text,
                final_url,
                response_time_ms: response_time.as_millis() as u64,
                html,
                error_category: None,
                raw_error: None,
            }
        }
    }
}

/// Convert a fetched page into a LinkCheckResult.
fn page_fetch_to_link_result(
    url: &str,
    fetched: &PageFetchResult,
    checked_at: &str,
    found_on_page: Option<&str>,
    source_sitemap: Option<&str>,
    element_type: Option<ElementType>,
) -> LinkCheckResult {
    if let Some(category) = fetched.error_category {
        return LinkCheckResult {
            sn: None,
            url: url.to_owned(),
            final_url: None,
            status: fetched.status.map(|s| s.as_u16()),
            status_text: fetched.status_text.clone(),
            response_time: None,
            error_category: category,
            error_details: build_error_details(
                category,
                fetched.raw_error.as_deref().unwrap_or(""),
            ),
            screenshot_path: None,
            screenshot_annotation_error: None,
            screenshot_capture_error: None,
            target_element_html: None,
            element_type,
            checked_at: checked_at.to_owned(),
            found_on_page: found_on_page.map(|s| s.to_owned()),
            source_sitemap: source_sitemap.map(|s| s.to_owned()),
            current_step: None,
        };
    }

    let status_u16 = fetched.status.map(|s| s.as_u16()).unwrap_or(0);
    let is_redirected = fetched.final_url != url;
    let category = classify_status(status_u16, is_redirected);
    LinkCheckResult {
        sn: None,
        url: url.to_owned(),
        final_url: is_redirected.then(|| fetched.final_url.clone()),
        status: Some(status_u16),
        status_text: fetched.status_text.clone(),
        response_time: Some(fetched.response_time_ms),
        error_category: category,
        error_details: build_error_details(
            category,
            &format!("{} {}", status_u16, fetched.status_text),
        ),
        screenshot_path: None,
        screenshot_annotation_error: None,
        screenshot_capture_error: None,
        target_element_html: None,
        element_type,
        checked_at: checked_at.to_owned(),
        found_on_page: found_on_page.map(|s| s.to_owned()),
        source_sitemap: source_sitemap.map(|s| s.to_owned()),
        current_step: None,
    }
}

/// Build an HTTP_COMPLETE step from a fetched page.
fn build_http_complete_step(
    url: &str,
    checked_at: &str,
    fetched: &PageFetchResult,
    found_on_page: Option<&str>,
    source_sitemap: Option<&str>,
    element_type: Option<ElementType>,
) -> StepUpdate {
    // Error path: no response time, populate error_category + details.
    if let Some(category) = fetched.error_category {
        return StepUpdate {
            url: url.to_owned(),
            checked_at: Some(checked_at.to_owned()),
            found_on_page: found_on_page.map(|s| s.to_owned()),
            source_sitemap: source_sitemap.map(|s| s.to_owned()),
            sn: None,
            step: LinkCheckStep::HttpComplete,
            response_time: None,
            status: fetched.status.map(|s| s.as_u16()),
            status_text: Some(fetched.status_text.clone()),
            error_category: Some(category),
            error_details: Some(build_error_details(
                category,
                fetched.raw_error.as_deref().unwrap_or(""),
            )),
            screenshot_path: None,
            screenshot_annotation_error: None,
            screenshot_capture_error: None,
            target_element_html: None,
            element_type,
        };
    }
    // Success path: response time set, no error fields.
    StepUpdate {
        url: url.to_owned(),
        checked_at: Some(checked_at.to_owned()),
        found_on_page: found_on_page.map(|s| s.to_owned()),
        source_sitemap: source_sitemap.map(|s| s.to_owned()),
        sn: None,
        step: LinkCheckStep::HttpComplete,
        response_time: Some(fetched.response_time_ms),
        status: fetched.status.map(|s| s.as_u16()),
        status_text: Some(fetched.status_text.clone()),
        error_category: None,
        error_details: None,
        screenshot_path: None,
        screenshot_annotation_error: None,
        screenshot_capture_error: None,
        target_element_html: None,
        element_type,
    }
}

/// Build an HTTP_REQUEST step — the "starting to fetch" signal sent before a
/// page/link is fetched. Carries only the URL identity; all status fields are
/// None until the fetch completes (see `build_http_complete_step`).
fn build_http_request_step(
    url: &str,
    checked_at: &str,
    found_on_page: Option<&str>,
    source_sitemap: Option<&str>,
    element_type: Option<ElementType>,
) -> StepUpdate {
    StepUpdate {
        url: url.to_owned(),
        checked_at: Some(checked_at.to_owned()),
        found_on_page: found_on_page.map(|s| s.to_owned()),
        source_sitemap: source_sitemap.map(|s| s.to_owned()),
        sn: None,
        step: LinkCheckStep::HttpRequest,
        response_time: None,
        status: None,
        status_text: None,
        error_category: None,
        error_details: None,
        screenshot_path: None,
        screenshot_annotation_error: None,
        screenshot_capture_error: None,
        target_element_html: None,
        element_type,
    }
}

/// Extract http(s) links from an HTML page, resolved against `base_url`.
/// Uses the `scraper` crate (CSS-selector based) instead of the TS regex.
fn extract_links(html: &str, base_url: &str) -> Vec<String> {
    let document = Html::parse_document(html);
    // Parse errors on Selector are impossible for a valid literal CSS string.
    let selector = Selector::parse("a[href]").expect("valid selector");
    let base = match Url::parse(base_url) {
        Ok(u) => u,
        Err(_) => return Vec::new(),
    };
    let mut links: HashSet<String> = HashSet::new();
    for element in document.select(&selector) {
        let href = match element.value().attr("href") {
            Some(h) => h,
            None => continue,
        };
        // Skip fragment-only and empty hrefs.
        let href = href.trim();
        if href.is_empty() || href.starts_with('#') {
            continue;
        }
        if let Ok(resolved) = base.join(href) {
            if resolved.scheme() == "http" || resolved.scheme() == "https" {
                links.insert(normalise_url(resolved.as_str()));
            }
        }
    }
    links.into_iter().collect()
}

/// Extract non-anchor resource URLs (images, scripts, stylesheets, media,
/// iframes, embeds) from an HTML page, resolved against `base_url`. Each entry
/// carries its [`ElementType`] so the emitted result + screenshot annotation
/// reflect the right tag.
///
/// `exclude` is the set of URLs already discovered on `<a href>` (anchor wins
/// when a URL appears on both an anchor and a resource). Resources are
/// check-only: the caller routes them to the check queue, never the crawl
/// frontier.
///
/// Sibling to [`extract_links`] (CLAUDE.md §SOLID: one responsibility per
/// function). Reuses the same `scraper` + `Url::join` + scheme-filter pattern.
fn extract_resources(
    html: &str,
    base_url: &str,
    exclude: &HashSet<String>,
) -> Vec<(String, ElementType)> {
    let document = Html::parse_document(html);
    let base = match Url::parse(base_url) {
        Ok(u) => u,
        Err(_) => return Vec::new(),
    };

    // Insert if it's a fresh http(s) URL not already claimed by an anchor.
    let mut seen: HashSet<String> = HashSet::new();
    let mut push = |out: &mut Vec<(String, ElementType)>, raw: &str, et: ElementType| {
        let raw = raw.trim();
        if raw.is_empty() || raw.starts_with('#') {
            return;
        }
        let Ok(resolved) = base.join(raw) else { return };
        if resolved.scheme() != "http" && resolved.scheme() != "https" {
            return;
        }
        let norm = normalise_url(resolved.as_str());
        if exclude.contains(&norm) || !seen.insert(norm.clone()) {
            return;
        }
        out.push((norm, et));
    };

    let mut out: Vec<(String, ElementType)> = Vec::new();

    // Images: <img src>, <img data-src>, <source src>, plus srcset on either.
    let img_sel = Selector::parse("img, source").expect("valid selector");
    for el in document.select(&img_sel) {
        if let Some(src) = el.value().attr("src") {
            push(&mut out, src, ElementType::Image);
        }
        if let Some(data_src) = el.value().attr("data-src") {
            push(&mut out, data_src, ElementType::Image);
        }
        if let Some(srcset) = el.value().attr("srcset").or_else(|| el.value().attr("data-srcset")) {
            for url in parse_srcset(srcset) {
                push(&mut out, &url, ElementType::Image);
            }
        }
    }

    // Media: <video src>, <video poster>, <audio src>, and <source src>
    // children of <video>/<audio>. (A bare <picture><source> is matched by the
    // image selector above; here we only want media <source>s.)
    let media_sel = Selector::parse("video, audio").expect("valid selector");
    for el in document.select(&media_sel) {
        if let Some(src) = el.value().attr("src") {
            push(&mut out, src, ElementType::Media);
        }
        // <video poster="..."> points at a still image — treat as Media too.
        if let Some(poster) = el.value().attr("poster") {
            push(&mut out, poster, ElementType::Media);
        }
    }
    let media_source_sel =
        Selector::parse("video > source[src], audio > source[src]").expect("valid selector");
    for el in document.select(&media_source_sel) {
        if let Some(src) = el.value().attr("src") {
            push(&mut out, src, ElementType::Media);
        }
    }

    // Scripts: <script src>.
    let script_sel = Selector::parse("script[src]").expect("valid selector");
    for el in document.select(&script_sel) {
        if let Some(src) = el.value().attr("src") {
            push(&mut out, src, ElementType::Script);
        }
    }

    // Stylesheets: <link rel="stylesheet" href>. `rel~=` matches
    // whitespace-separated tokens so `rel="preload stylesheet"` also counts.
    let css_sel = Selector::parse("link[rel~='stylesheet'][href]").expect("valid selector");
    for el in document.select(&css_sel) {
        if let Some(href) = el.value().attr("href") {
            push(&mut out, href, ElementType::Stylesheet);
        }
    }

    // Iframes: <iframe src>.
    let iframe_sel = Selector::parse("iframe[src]").expect("valid selector");
    for el in document.select(&iframe_sel) {
        if let Some(src) = el.value().attr("src") {
            push(&mut out, src, ElementType::Iframe);
        }
    }

    // Embeds: <embed src>, <object data>.
    let embed_sel = Selector::parse("embed[src], object[data]").expect("valid selector");
    for el in document.select(&embed_sel) {
        if let Some(src) = el.value().attr("src").or_else(|| el.value().attr("data")) {
            push(&mut out, src, ElementType::Embed);
        }
    }

    out
}

/// Parse a `srcset` attribute into its list of URLs (descriptors discarded).
/// Format: `"url1 1x, url2 2x"` or `"url1 100w, url2 200w"`. Each candidate is
/// comma-split, then the first whitespace-separated token (the URL) is taken.
/// Per the HTML spec a URL may contain no ASCII whitespace; for robustness we
/// trim rather than validate strictly.
fn parse_srcset(srcset: &str) -> Vec<String> {
    srcset
        .split(',')
        .filter_map(|candidate| {
            let url = candidate.trim().split_whitespace().next()?;
            (!url.is_empty()).then(|| url.to_owned())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_picks_referrer_when_seed_is_none() {
        // Sitemap seed case: silver-hubs seeded with None, but community-
        // engagement links to it. The real referrer must win.
        assert_eq!(
            resolve_found_on_page(None, Some("https://x/ce")),
            Some("https://x/ce".to_string())
        );
    }

    #[test]
    fn resolve_keeps_seed_when_seed_is_authoritative() {
        // First-seen wins: a real, non-None seed beats a later referrer.
        assert_eq!(
            resolve_found_on_page(Some("https://x/seed"), Some("https://x/ce")),
            Some("https://x/seed".to_string())
        );
    }

    #[test]
    fn resolve_treats_empty_seed_as_none() {
        // An empty/whitespace seed (defensive) falls through to the referrer.
        assert_eq!(
            resolve_found_on_page(Some("   "), Some("https://x/ce")),
            Some("https://x/ce".to_string())
        );
    }

    #[test]
    fn resolve_returns_none_when_neither_present() {
        assert_eq!(resolve_found_on_page(None, None), None);
    }

    #[test]
    fn should_extract_links_for_same_host_final_url() {
        assert!(should_extract_links_after_fetch(
            "https://www.nhb.gov.sg/sitemap",
            "www.nhb.gov.sg"
        ));
    }

    #[test]
    fn should_extract_links_for_same_host_redirect_url() {
        assert!(should_extract_links_after_fetch(
            "https://www.nhb.gov.sg/en/sitemap",
            "www.nhb.gov.sg"
        ));
    }

    #[test]
    fn should_not_extract_links_for_external_redirect_url() {
        assert!(!should_extract_links_after_fetch(
            "https://www.nationalgallery.sg/",
            "www.nhb.gov.sg"
        ));
    }

    #[test]
    fn should_not_extract_links_for_invalid_final_url() {
        assert!(!should_extract_links_after_fetch(
            "not a url",
            "www.nhb.gov.sg"
        ));
    }

    #[test]
    fn page_fetch_to_link_result_propagates_source_sitemap() {
        // A sitemap-discovered page (no HTML referrer) must carry its source
        // sitemap through to the emitted result so the renderer/export can
        // attribute it correctly.
        let fetched = PageFetchResult {
            status: Some(StatusCode::OK),
            status_text: "OK".into(),
            final_url: "https://www.nhb.gov.sg/heritage".into(),
            response_time_ms: 42,
            html: None,
            error_category: None,
            raw_error: None,
        };
        let r = page_fetch_to_link_result(
            "https://www.nhb.gov.sg/heritage",
            &fetched,
            "2026-01-01T00:00:00Z",
            None,
            Some("https://www.nhb.gov.sg/sitemap.xml"),
            None,
        );
        assert_eq!(r.found_on_page, None);
        assert_eq!(
            r.source_sitemap.as_deref(),
            Some("https://www.nhb.gov.sg/sitemap.xml")
        );
    }

    #[test]
    fn page_fetch_to_link_result_prefers_referrer_over_sitemap() {
        // When both a referrer and a sitemap are present, the referrer is the
        // authoritative origin (mirrors resolve_found_on_page's rule). The
        // sitemap is still carried for attribution when the referrer is absent.
        let fetched = PageFetchResult {
            status: Some(StatusCode::OK),
            status_text: "OK".into(),
            final_url: "https://www.nhb.gov.sg/heritage".into(),
            response_time_ms: 42,
            html: None,
            error_category: None,
            raw_error: None,
        };
        let r = page_fetch_to_link_result(
            "https://www.nhb.gov.sg/heritage",
            &fetched,
            "2026-01-01T00:00:00Z",
            Some("https://www.nhb.gov.sg/en"),
            Some("https://www.nhb.gov.sg/sitemap.xml"),
            None,
        );
        assert_eq!(
            r.found_on_page.as_deref(),
            Some("https://www.nhb.gov.sg/en")
        );
    }

    #[test]
    fn page_fetch_to_link_result_omits_source_sitemap_when_none() {
        // The bare-start-URL path (no sitemap discovery) must not synthesize a
        // source — found_on_page and source_sitemap are both None.
        let fetched = PageFetchResult {
            status: Some(StatusCode::OK),
            status_text: "OK".into(),
            final_url: "https://example.com".into(),
            response_time_ms: 42,
            html: None,
            error_category: None,
            raw_error: None,
        };
        let r = page_fetch_to_link_result(
            "https://example.com",
            &fetched,
            "2026-01-01T00:00:00Z",
            None,
            None,
            None,
        );
        assert_eq!(r.found_on_page, None);
        assert_eq!(r.source_sitemap, None);
    }

    #[test]
    fn parse_srcset_splits_urls_and_drops_descriptors() {
        // "url 1x, url 2x" and "url 100w" forms — descriptors discarded.
        let urls = parse_srcset("a.jpg 1x, b.jpg 2x");
        assert_eq!(urls, vec!["a.jpg".to_string(), "b.jpg".to_string()]);
        let urls = parse_srcset("  small.jpg 100w , large.jpg 200w  ");
        assert_eq!(
            urls,
            vec!["small.jpg".to_string(), "large.jpg".to_string()]
        );
        // Empty / whitespace-only entries dropped.
        assert!(parse_srcset(" , ").is_empty());
        assert!(parse_srcset("").is_empty());
    }

    #[test]
    fn extract_resources_finds_each_type() {
        let html = r#"
            <html><body>
              <img src="/img/hero.png">
              <img data-src="/img/lazy.jpg">
              <picture><source srcset="retina.webp 2x"></picture>
              <video src="/vid/clipl.mp4" poster="/vid/poster.jpg"></video>
              <audio src="/aud/theme.mp3"></audio>
              <script src="/js/app.js"></script>
              <link rel="stylesheet" href="/css/style.css">
              <link rel="preload" href="/css/preload.css" as="style">
              <iframe src="/embed.html"></iframe>
              <embed src="/flash.swf">
              <object data="/obj/data.pdf"></object>
            </body></html>
        "#;
        let exclude = HashSet::new();
        let found = extract_resources(html, "https://example.com/page", &exclude);
        let by_url: HashMap<String, ElementType> = found.into_iter().collect();

        // Each expected URL present with the right type.
        assert_eq!(
            by_url.get("https://example.com/img/hero.png"),
            Some(&ElementType::Image)
        );
        // data-src resolved too.
        assert_eq!(
            by_url.get("https://example.com/img/lazy.jpg"),
            Some(&ElementType::Image)
        );
        // srcset parsed (descriptor dropped), resolved against base.
        assert_eq!(
            by_url.get("https://example.com/retina.webp"),
            Some(&ElementType::Image)
        );
        assert_eq!(
            by_url.get("https://example.com/vid/clipl.mp4"),
            Some(&ElementType::Media)
        );
        // poster treated as Media.
        assert_eq!(
            by_url.get("https://example.com/vid/poster.jpg"),
            Some(&ElementType::Media)
        );
        assert_eq!(
            by_url.get("https://example.com/aud/theme.mp3"),
            Some(&ElementType::Media)
        );
        assert_eq!(
            by_url.get("https://example.com/js/app.js"),
            Some(&ElementType::Script)
        );
        // stylesheet link matches; preload (rel="preload") does NOT match
        // the rel~="stylesheet" selector.
        assert_eq!(
            by_url.get("https://example.com/css/style.css"),
            Some(&ElementType::Stylesheet)
        );
        assert!(
            by_url.get("https://example.com/css/preload.css").is_none(),
            "rel=preload must not be treated as a stylesheet"
        );
        assert_eq!(
            by_url.get("https://example.com/embed.html"),
            Some(&ElementType::Iframe)
        );
        assert_eq!(
            by_url.get("https://example.com/flash.swf"),
            Some(&ElementType::Embed)
        );
        assert_eq!(
            by_url.get("https://example.com/obj/data.pdf"),
            Some(&ElementType::Embed)
        );
    }

    #[test]
    fn extract_resources_excludes_urls_already_on_anchors() {
        // A URL that appears on both an <a href> and an <img src> is checked
        // once as an anchor (anchor wins), so extract_resources must drop it.
        let html = r#"<a href="/dupe.html">x</a><img src="/dupe.html">"#;
        let mut exclude = HashSet::new();
        exclude.insert("https://example.com/dupe.html".to_string());
        let found = extract_resources(html, "https://example.com/page", &exclude);
        assert!(
            found.is_empty(),
            "URL on both anchor and image must be excluded from resources"
        );
    }

    #[test]
    fn extract_resources_skips_non_http_schemes() {
        // mailto:/data:/javascript: must not be queued for HTTP checking.
        let html = r#"<a href="mailto:x@y.com">m</a>
                     <img src="data:image/png;base64,abc">
                     <script src="javascript:void(0)"></script>"#;
        let exclude = HashSet::new();
        let found = extract_resources(html, "https://example.com/page", &exclude);
        assert!(found.is_empty(), "non-http(s) schemes must be skipped");
    }

    #[test]
    fn extract_resources_dedupes_repeated_urls() {
        // Same URL on two <img> tags ⇒ one entry.
        let html = r#"<img src="/img/a.jpg"><img src="/img/a.jpg">"#;
        let exclude = HashSet::new();
        let found = extract_resources(html, "https://example.com/page", &exclude);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].1, ElementType::Image);
    }
}
