//! CSV export.
//!
//! Writes a UTF-8-BOM CSV with CRLF line endings (Excel-friendly on Windows).
//!
//! Column schema (12 columns): the immediate-referrer `Crawled URL` column was
//! replaced by `Crawl Depth` + `Crawl Path` — a full root→parent breadcrumb
//! reconstructed by walking `found_on_page`. The referrer was always the last
//! segment of the path, so it was redundant; depth/path are non-redundant and
//! let the reader trace a broken link to its source without manual joins.
//!
//! For sitemap-discovered pages with no HTML referrer (an orphan in the
//! referrer chain), `source_sitemap` stands in as the path root: the row reads
//! as depth 1, path = sitemap URL. This mirrors the renderer's sitemap grouping
//! so the CSV and UI agree on a link's origin. A sitemap is always a synthetic
//! root (never itself a result), so the walk terminates there.

use std::collections::HashMap;
use std::path::Path;

use crate::types::LinkCheckResult;

/// Separator used when joining ancestor URLs into the Crawl Path column.
const PATH_SEPARATOR: &str = " \u{203A} "; // " › "

/// Quote a CSV field if it contains comma, quote, or newline.
fn csv_escape(value: &str) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_owned()
    }
}

/// "Broken" / "Warning" / "OK" label for the Category column.
fn category_label(result: &LinkCheckResult) -> &'static str {
    if result.error_category.is_broken() {
        "Broken"
    } else if result.error_category.is_warning() {
        "Warning"
    } else {
        "OK"
    }
}

/// Basename of the screenshot file, or empty if none.
fn screenshot_filename(result: &LinkCheckResult) -> String {
    match &result.screenshot_path {
        Some(p) => Path::new(p)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_owned(),
        None => String::new(),
    }
}

/// Build a url → found_on_page map for the path/depth walk. First-seen wins,
/// matching the crawler's referrer first-seen-authority rule. None-refs (seeds,
/// orphans) map to absent entries so they terminate the walk at depth 0.
///
/// Returns a parallel `sitemap_map` for results with no HTML referrer but a
/// `source_sitemap` — those get the sitemap as a depth-1 synthetic root.
fn build_referrer_maps(results: &[LinkCheckResult]) -> (HashMap<&str, &str>, HashMap<&str, &str>) {
    let mut referrer_map: HashMap<&str, &str> = HashMap::new();
    let mut sitemap_map: HashMap<&str, &str> = HashMap::new();
    for r in results {
        match &r.found_on_page {
            Some(referrer) if !referrer.trim().is_empty() => {
                referrer_map
                    .entry(r.url.as_str())
                    .or_insert(referrer.as_str());
            }
            _ => {
                if let Some(sitemap) = &r.source_sitemap {
                    if !sitemap.trim().is_empty() {
                        sitemap_map
                            .entry(r.url.as_str())
                            .or_insert(sitemap.as_str());
                    }
                }
            }
        }
    }
    (referrer_map, sitemap_map)
}

/// Walk `found_on_page` from `url` up to a null root, returning (depth, path).
///
/// `depth` = number of ancestor pages (0 for roots with no sitemap). `path` =
/// ancestors joined root→parent, exclusive of `url` itself (so a depth-3 link's
/// path has 3 segments). A `visited` set guards against pathological cycles (the
/// deduped referrers can't actually form one, but we defend anyway).
///
/// If the walk terminates at depth 0 (no HTML referrer) and `sitemap_map` has
/// the URL, the sitemap becomes the depth-1 root — a sitemap is always a
/// synthetic root, so the walk stops there (sitemap URLs aren't in
/// `referrer_map`).
fn crawl_path_and_depth<'a>(
    url: &str,
    referrer_map: &HashMap<&str, &'a str>,
    sitemap_map: &HashMap<&str, &'a str>,
) -> (usize, String) {
    let mut ancestors: Vec<&str> = Vec::new();
    let mut visited: Vec<&str> = Vec::new();
    let mut current = url;
    while let Some(parent) = referrer_map.get(current) {
        if visited.contains(parent) {
            break; // cycle defense (cannot happen with deduped referrers)
        }
        visited.push(parent);
        ancestors.push(*parent);
        current = *parent;
    }
    // No HTML referrer chain → fall back to the sitemap as a synthetic root.
    if ancestors.is_empty() {
        if let Some(sitemap) = sitemap_map.get(url) {
            ancestors.push(*sitemap);
        }
    }
    // ancestors are leaf→root (parent first); reverse for root→parent display.
    ancestors.reverse();
    let depth = ancestors.len();
    let path = ancestors.join(PATH_SEPARATOR);
    (depth, path)
}

/// Write the results to a CSV file at `output_path`.
pub async fn export_to_csv(results: &[LinkCheckResult], output_path: &Path) -> Result<(), String> {
    let headers = [
        "S/N",
        "Crawl Depth",
        "Crawl Path",
        "Checked URL",
        "Status Code",
        "Category",
        "Response Time (ms)",
        "Response Status Code",
        "Suggested Action",
        "Target Element HTML",
        "Element Type",
        "Screenshot File",
        "Checked At",
    ];

    let (referrer_map, sitemap_map) = build_referrer_maps(results);

    let mut lines: Vec<String> = Vec::with_capacity(results.len() + 1);
    lines.push(
        headers
            .iter()
            .map(|h| csv_escape(h))
            .collect::<Vec<_>>()
            .join(","),
    );

    for r in results {
        let sn = r.sn.map(|n| n.to_string()).unwrap_or_default();
        let status = r.status.map(|s| s.to_string()).unwrap_or_default();
        let rt = r.response_time.map(|t| t.to_string()).unwrap_or_default();
        let html = r.target_element_html.clone().unwrap_or_default();
        // Absent element_type ⇒ anchor (the legacy default before non-anchor
        // resource checking). Surfaced as a label so the CSV reads cleanly.
        let element_type_label = r
            .element_type
            .map(|et| et.csv_label())
            .unwrap_or("Anchor")
            .to_owned();
        let (depth, path) = crawl_path_and_depth(&r.url, &referrer_map, &sitemap_map);
        let row = [
            sn,
            depth.to_string(),
            path,
            r.url.clone(),
            status,
            category_label(r).to_owned(),
            rt,
            r.error_details.specific_error.clone(),
            r.error_details.suggested_action.clone(),
            html,
            element_type_label,
            screenshot_filename(r),
            r.checked_at.clone(),
        ];
        lines.push(
            row.iter()
                .map(|f| csv_escape(f))
                .collect::<Vec<_>>()
                .join(","),
        );
    }

    // UTF-8 BOM + CRLF line endings (Excel-friendly on Windows).
    let mut content = String::from("\u{FEFF}");
    content.push_str(&lines.join("\r\n"));

    tokio::fs::write(output_path, content)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{ErrorCategory, ErrorDetails};

    fn make_result(
        url: &str,
        found_on_page: Option<&str>,
        sn: Option<u32>,
        category: ErrorCategory,
    ) -> LinkCheckResult {
        LinkCheckResult {
            sn,
            url: url.into(),
            final_url: None,
            status: Some(404),
            status_text: "Not Found".into(),
            response_time: Some(123),
            error_category: category,
            error_details: ErrorDetails {
                specific_error: "404 Not Found".into(),
                description: "desc".into(),
                suggested_action: "fix it".into(),
                is_retryable: false,
            },
            screenshot_path: None,
            screenshot_annotation_error: None,
            screenshot_capture_error: None,
            target_element_html: None,
            element_type: None,
            checked_at: "2024-01-01T00:00:00Z".into(),
            found_on_page: found_on_page.map(str::to_owned),
            source_sitemap: None,
            current_step: None,
        }
    }

    /// `make_result` variant that also sets `source_sitemap`.
    fn make_result_with_sitemap(
        url: &str,
        found_on_page: Option<&str>,
        source_sitemap: Option<&str>,
        sn: Option<u32>,
        category: ErrorCategory,
    ) -> LinkCheckResult {
        let mut r = make_result(url, found_on_page, sn, category);
        r.source_sitemap = source_sitemap.map(str::to_owned);
        r
    }

    #[tokio::test]
    async fn writes_bom_and_crlf() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("out.csv");
        export_to_csv(
            &[make_result(
                "https://example.com",
                None,
                Some(1),
                ErrorCategory::NotFound,
            )],
            &path,
        )
        .await
        .unwrap();
        let bytes = tokio::fs::read(&path).await.unwrap();
        // BOM prefix.
        assert_eq!(&bytes[0..3], &[0xEF, 0xBB, 0xBF]);
        let text = std::str::from_utf8(&bytes[3..]).unwrap();
        // CRLF between header and row.
        assert!(text.contains("\r\n"));
        assert!(text.contains("Broken"));
        assert!(text.contains("S/N"));
        // New columns present.
        assert!(text.contains("Crawl Depth"));
        assert!(text.contains("Crawl Path"));
        assert!(text.contains("Element Type"));
        // Absent element_type defaults to "Anchor" in the CSV.
        assert!(text.contains("Anchor"));
    }

    #[test]
    fn escapes_commas_and_quotes() {
        assert_eq!(csv_escape("simple"), "simple");
        assert_eq!(csv_escape("a,b"), "\"a,b\"");
        assert_eq!(csv_escape("say \"hi\""), "\"say \"\"hi\"\"\"");
    }

    #[test]
    fn crawl_path_and_depth_for_root_is_zero_empty() {
        let map = HashMap::new();
        let sitemap_map = HashMap::new();
        let (depth, path) = crawl_path_and_depth("https://example.com", &map, &sitemap_map);
        assert_eq!(depth, 0);
        assert_eq!(path, "");
    }

    #[test]
    fn crawl_path_and_depth_walks_referrer_chain() {
        let mut map: HashMap<&str, &str> = HashMap::new();
        map.insert(
            "https://example.com/products/widgets",
            "https://example.com/products",
        );
        map.insert("https://example.com/products", "https://example.com");
        let sitemap_map = HashMap::new();
        // example.com has no referrer → root.
        let (depth, path) =
            crawl_path_and_depth("https://example.com/products/widgets", &map, &sitemap_map);
        assert_eq!(depth, 2);
        assert_eq!(
            path,
            "https://example.com \u{203A} https://example.com/products"
        );
    }

    #[test]
    fn crawl_path_and_depth_handles_check_urls_mode_seed_depth_one() {
        // Check-URLs mode: a seed is the referrer but never a result, so the
        // seed has no entry in the map — the link's path is just the seed.
        let mut map: HashMap<&str, &str> = HashMap::new();
        map.insert("https://broken.example.com/x", "https://seed-a.com");
        let sitemap_map = HashMap::new();
        let (depth, path) =
            crawl_path_and_depth("https://broken.example.com/x", &map, &sitemap_map);
        assert_eq!(depth, 1);
        assert_eq!(path, "https://seed-a.com");
    }

    #[test]
    fn crawl_path_and_depth_folds_sitemap_when_no_referrer() {
        // Sitemap-discovered orphan: no HTML referrer, but a source sitemap →
        // the sitemap becomes the depth-1 synthetic root.
        let map: HashMap<&str, &str> = HashMap::new();
        let mut sitemap_map: HashMap<&str, &str> = HashMap::new();
        sitemap_map.insert(
            "https://example.com/orphan",
            "https://example.com/sitemap.xml",
        );
        let (depth, path) = crawl_path_and_depth("https://example.com/orphan", &map, &sitemap_map);
        assert_eq!(depth, 1);
        assert_eq!(path, "https://example.com/sitemap.xml");
    }

    #[test]
    fn crawl_path_and_depth_defends_against_cycles() {
        let mut map: HashMap<&str, &str> = HashMap::new();
        map.insert("https://a.com", "https://b.com");
        map.insert("https://b.com", "https://a.com"); // pathological cycle
        let sitemap_map = HashMap::new();
        let (depth, _path) = crawl_path_and_depth("https://a.com", &map, &sitemap_map);
        // Should terminate, not loop forever.
        assert!(depth <= 2);
    }

    #[tokio::test]
    async fn nested_results_emit_depth_and_path_columns() {
        let results = vec![
            make_result("https://example.com", None, Some(1), ErrorCategory::Ok),
            make_result(
                "https://example.com/products",
                Some("https://example.com"),
                Some(2),
                ErrorCategory::Ok,
            ),
            make_result(
                "https://external.com/ref",
                Some("https://example.com/products"),
                Some(3),
                ErrorCategory::NotFound,
            ),
        ];
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("nested.csv");
        export_to_csv(&results, &path).await.unwrap();
        let bytes = tokio::fs::read(&path).await.unwrap();
        let text = std::str::from_utf8(&bytes[3..]).unwrap(); // skip BOM

        // Root row: depth 0, empty path.
        assert!(text.contains(",0,,https://example.com,"));
        // Mid row: depth 1, path = root.
        assert!(text.contains(",1,https://example.com,https://example.com/products,"));
        // Leaf row: depth 2, path = root › products. The separator (›) is not a
        // CSV-special char, so the path is unquoted; the row continues with the
        // checked URL, status, category, etc.
        assert!(text.contains(
            ",2,https://example.com \u{203A} https://example.com/products,https://external.com/ref,404,Broken,"
        ));
    }

    #[tokio::test]
    async fn sitemap_sourced_orphan_reads_as_depth_one_with_sitemap_path() {
        // A sitemap-discovered page with no HTML referrer should read as
        // depth 1, path = sitemap URL — mirroring the renderer's grouping.
        let results = vec![make_result_with_sitemap(
            "https://www.nhb.gov.sg/heritage",
            None,
            Some("https://www.nhb.gov.sg/sitemap.xml"),
            Some(1),
            ErrorCategory::Ok,
        )];
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("sitemap.csv");
        export_to_csv(&results, &path).await.unwrap();
        let bytes = tokio::fs::read(&path).await.unwrap();
        let text = std::str::from_utf8(&bytes[3..]).unwrap(); // skip BOM

        assert!(
            text.contains(",1,https://www.nhb.gov.sg/sitemap.xml,https://www.nhb.gov.sg/heritage,")
        );
    }
}
