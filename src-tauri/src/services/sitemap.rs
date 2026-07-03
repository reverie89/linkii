//! Sitemap discovery: read robots.txt `Sitemap:` directives + common sitemap
//! paths, then recursively process sitemap-index files to collect seed URLs.
//!
//! Extracted from `site_crawler.rs` so the crawler module owns only the BFS
//! loop + link checking, not sitemap parsing (CLAUDE.md §SOLID: one
//! responsibility per file).

use std::collections::HashSet;

use reqwest::Client;
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::browser_profiles::get_random_profile;
use crate::config::MAX_SUBSITEMAPS;
use crate::services::http_shared::{fetch_with_retry, is_success_status, FetchOutcome};

/// Discover sitemap seed URLs for a hostname. Checks robots.txt for
/// `Sitemap:` directives, then the common sitemap paths.
///
/// Returns `(seed_url, source_sitemap)` pairs: each discovered page is paired
/// with the specific sitemap file it was listed in, so the caller (and the
/// renderer/export layers) can attribute sitemap-discovered pages to their
/// source rather than treating them as referrer-less orphans.
pub async fn discover_sitemap_urls(
    client: &Client,
    hostname: &str,
    token: &CancellationToken,
) -> Vec<(String, String)> {
    let mut candidates: Vec<String> = Vec::new();

    // robots.txt Sitemap: directives.
    if let Some(robots) = fetch_text(client, &format!("https://{hostname}/robots.txt"), token).await
    {
        for line in robots.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed
                .strip_prefix("Sitemap:")
                .or_else(|| trimmed.strip_prefix("sitemap:"))
            {
                let s = rest.trim();
                if !s.is_empty() {
                    candidates.push(s.to_owned());
                }
            }
        }
    }

    candidates.push(format!("https://{hostname}/sitemap.xml"));
    candidates.push(format!("https://{hostname}/sitemap_index.xml"));

    let mut discovered: Vec<(String, String)> = Vec::new();
    let mut processed: HashSet<String> = HashSet::new();

    for candidate in candidates {
        if token.is_cancelled() {
            break;
        }
        process_sitemap(
            client,
            &candidate,
            &mut processed,
            &mut discovered,
            token,
            0,
        )
        .await;
    }

    // Filter to same hostname only (on the seed URL).
    discovered
        .into_iter()
        .filter(|(u, _)| {
            Url::parse(u)
                .ok()
                .and_then(|p| p.host_str().map(|h| h == hostname))
                .unwrap_or(false)
        })
        .collect()
}

/// Recursively process a sitemap (index or URL list). Depth-bounded by
/// `MAX_SUBSITEMAPS`.
///
/// `discovered` collects `(seed_url, source_sitemap)` tuples — each leaf page
/// is attributed to the specific sub-sitemap it was listed in (not the index
/// that referenced that sub-sitemap), giving per-source granularity.
async fn process_sitemap(
    client: &Client,
    url: &str,
    processed: &mut HashSet<String>,
    discovered: &mut Vec<(String, String)>,
    token: &CancellationToken,
    depth: usize,
) {
    if !processed.insert(url.to_owned()) {
        return;
    }
    if token.is_cancelled() || depth > 1 {
        return;
    }
    let xml = match fetch_text(client, url, token).await {
        Some(t) => t,
        None => return,
    };
    if is_sitemap_index(&xml) {
        // Recurse into sub-sitemaps (first level only, capped). Boxed because
        // async recursion requires an indirection (Rust's futures are sized).
        for sub in parse_sitemap_urls(&xml).into_iter().take(MAX_SUBSITEMAPS) {
            if token.is_cancelled() {
                break;
            }
            Box::pin(process_sitemap(
                client,
                &sub,
                processed,
                discovered,
                token,
                depth + 1,
            ))
            .await;
        }
    } else {
        // Leaf sitemap: attribute every listed page to *this* sitemap file.
        for seed in parse_sitemap_urls(&xml) {
            discovered.push((seed, url.to_owned()));
        }
    }
}

/// Parse `<loc>` URLs out of a sitemap XML body.
fn parse_sitemap_urls(xml: &str) -> Vec<String> {
    // A substring scan is sufficient and avoids pulling in a regex crate.
    // <loc>…</loc> entries are well-formed in valid sitemaps, and malformed
    // ones are simply skipped.
    let mut urls = Vec::new();
    for cap in xml.split("<loc>").skip(1) {
        if let Some(end) = cap.find("</loc>") {
            let u = cap[..end].trim();
            if u.starts_with("http://") || u.starts_with("https://") {
                urls.push(u.to_owned());
            }
        }
    }
    urls
}

fn is_sitemap_index(xml: &str) -> bool {
    xml.contains("<sitemapindex")
}

/// Fetch a URL as plain text (any content type). Used for robots.txt and
/// sitemap XML, which aren't `text/html` and therefore aren't captured by
/// `fetch_page`'s html field.
async fn fetch_text(client: &Client, url: &str, token: &CancellationToken) -> Option<String> {
    let headers = get_random_profile().headers;
    let outcome = fetch_with_retry(client, url, &headers, token).await;
    match outcome {
        FetchOutcome::Failure(_) => None,
        FetchOutcome::Success {
            response, status, ..
        } => {
            if !is_success_status(status.as_u16()) {
                return None;
            }
            response.text().await.ok()
        }
    }
}
