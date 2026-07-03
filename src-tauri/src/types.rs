//! Shared contract between the Rust backend and the TS renderer.
//!
//! Mirrors `src/shared/types.ts`. Every struct uses `#[serde(rename_all =
//! "camelCase")]` so the JSON wire shape matches the TS interface exactly —
//! the renderer must not need any changes. Add a field here ⟺ add it in
//! types.ts (one source of truth for cross-boundary types).

use serde::{Deserialize, Serialize};

/// HTTP outcome category. String variants must match the TS enum members
/// verbatim (serialized as their string value, not their ordinal).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCategory {
    /// 2xx — link works.
    Ok,
    /// 3xx followed to a 2xx final — link works.
    Redirect,
    /// 404, 410 — BROKEN.
    NotFound,
    /// 5xx — BROKEN.
    ServerError,
    /// DNS failure, connection refused, SSL error — BROKEN.
    NetworkError,
    /// No response within timeout — BROKEN.
    Timeout,
    /// Too many redirects — BROKEN.
    RedirectLoop,
    /// 401, 403, 429 — WARNING (protected, not broken).
    Blocked,
    /// Malformed URL — BROKEN.
    InvalidUrl,
}

impl ErrorCategory {
    /// True for categories that count as a broken link (red).
    pub fn is_broken(self) -> bool {
        matches!(
            self,
            ErrorCategory::NotFound
                | ErrorCategory::ServerError
                | ErrorCategory::NetworkError
                | ErrorCategory::Timeout
                | ErrorCategory::RedirectLoop
                | ErrorCategory::InvalidUrl
        )
    }

    /// True for the protected/blocked category (amber warning).
    pub fn is_warning(self) -> bool {
        matches!(self, ErrorCategory::Blocked)
    }

    /// True for retryable categories (transient failures worth a retry).
    pub fn is_retryable(self) -> bool {
        matches!(
            self,
            ErrorCategory::ServerError | ErrorCategory::Timeout | ErrorCategory::NetworkError
        )
    }
}

/// Step in the checking lifecycle, emitted as a `StepUpdate` to the renderer.
/// Variants match the TS `LinkCheckStep` enum string values.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LinkCheckStep {
    Started,
    HttpRequest,
    HttpComplete,
    ScreenshotStart,
    ScreenshotComplete,
    Complete,
}

/// The kind of page element that references a checked URL. Lets the renderer
/// (and CSV export) distinguish a broken `<a>` from a broken `<img>`,
/// `<script>`, stylesheet `<link>`, etc. Absence (`None`) means an anchor —
/// the legacy default before non-anchor resource checking existed — so old
/// results stay valid without migration.
///
/// Variants match the TS `ElementType` enum string values verbatim.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ElementType {
    /// `<a href>` / `<area href>` — the original link type.
    Anchor,
    /// `<img>`, `<picture>`, `<source>` (incl. `srcset`).
    Image,
    /// `<video>` / `<audio>` (`src` or `poster`).
    Media,
    /// `<script src>`.
    Script,
    /// `<link rel="stylesheet" href>`.
    Stylesheet,
    /// `<iframe src>`.
    Iframe,
    /// `<embed src>` / `<object data>`.
    Embed,
}

impl ElementType {
    /// Short label for the DRAW overlay ("Broken " + this). Lowercase first
    /// word, used as `format!("Broken {label}")`.
    pub fn overlay_label(self) -> &'static str {
        match self {
            ElementType::Anchor => "Link",
            ElementType::Image => "Image",
            ElementType::Media => "Media",
            ElementType::Script => "Script",
            ElementType::Stylesheet => "Stylesheet",
            ElementType::Iframe => "Iframe",
            ElementType::Embed => "Embed",
        }
    }

    /// CSV column label (capitalized).
    pub fn csv_label(self) -> &'static str {
        match self {
            ElementType::Anchor => "Anchor",
            ElementType::Image => "Image",
            ElementType::Media => "Media",
            ElementType::Script => "Script",
            ElementType::Stylesheet => "Stylesheet",
            ElementType::Iframe => "Iframe",
            ElementType::Embed => "Embed",
        }
    }
}

/// Human-readable error details attached to every result.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorDetails {
    /// e.g. "404 Not Found", "ECONNREFUSED".
    pub specific_error: String,
    /// Human-readable explanation.
    pub description: String,
    /// Suggested remediation.
    pub suggested_action: String,
    pub is_retryable: bool,
}

/// A single checked link's full result row.
///
/// Field-for-field mirror of `LinkCheckResult` in types.ts. Optional fields
/// are `Option<T>` and skip serialization when `None` (`#[serde(skip_serializing_if)])`
/// so the renderer sees `undefined`, matching the TS `?` semantics).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCheckResult {
    pub sn: Option<u32>,
    pub url: String,
    pub final_url: Option<String>,
    pub status: Option<u16>,
    pub status_text: String,
    pub response_time: Option<u64>,
    pub error_category: ErrorCategory,
    pub error_details: ErrorDetails,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_annotation_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_capture_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_element_html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element_type: Option<ElementType>,
    /// ISO 8601 timestamp.
    pub checked_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub found_on_page: Option<String>,
    /// The sitemap this URL was listed in, when it was discovered from a
    /// sitemap and no HTML referrer exists. Sitemap seeds carry no referrer
    /// page, so `source_sitemap` stands in as the origin for grouping/export.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_sitemap: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_step: Option<LinkCheckStep>,
}

/// Progress update emitted during a check (the `check-progress` event).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressUpdate {
    pub checked: u32,
    pub total: u32,
    pub broken_count: u32,
    pub warning_count: u32,
    pub current_url: String,
    /// Crawl-mode only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages_crawled: Option<u32>,
}

/// Per-step lifecycle update (the `check-step-update` event).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepUpdate {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub found_on_page: Option<String>,
    /// Mirrors `LinkCheckResult::source_sitemap` — see that field's docs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_sitemap: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sn: Option<u32>,
    pub step: LinkCheckStep,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_time: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_category: Option<ErrorCategory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_details: Option<ErrorDetails>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_annotation_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_capture_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_element_html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element_type: Option<ElementType>,
}

/// Payload of the `export-status` event. Emitted as a single object; the
/// renderer's `onExportStatus` adapter splits it back into two callback args.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStatus {
    pub status: ExportStatusKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportStatusKind {
    Completed,
    Canceled,
    Error,
}

/// Outcome of a per-item screenshot retry (the `retry_screenshot` command).
/// Returned directly via `invoke` rather than streamed, so the renderer can
/// replace the row's screenshot fields wholesale (clearing a stale error).
///
/// Exactly one of `screenshot_path` (success) or `screenshot_capture_error`
/// (failure) is set. `screenshot_annotation_error` / `target_element_html`
/// ride along on success exactly as in `LinkCheckResult`. The field set
/// mirrors `LinkCheckResult`'s screenshot slice so the renderer can fold the
/// whole struct in without remapping names.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotRetryResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_annotation_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screenshot_capture_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_element_html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element_type: Option<ElementType>,
}
