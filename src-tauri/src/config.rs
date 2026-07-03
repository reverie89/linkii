//! Process-wide configuration: timeouts, limits, window geometry.
//!
//! Single source of truth for every tunable (CLAUDE.md §KISS — one source of
//! truth). If a value is used in two places, it lives here, not duplicated.

/// Maximum time for a single blocking operation: HTTP request, screenshot
/// capture, or the outer screenshot wait.
pub const OPERATION_TIMEOUT_MS: u64 = 15_000;

/// HTTP request timeout. Shares the operation-timeout value.
pub const REQUEST_TIMEOUT_MS: u64 = OPERATION_TIMEOUT_MS;

/// `cfg` attribute applied to every screenshot constant below. Defined as a
/// macro so the (long) `any(...)` predicate reads as one idea and isn't
/// copy-pasted 20 times — it's the drop-in replacement for the per-constant
/// `#[cfg(target_os = "windows")]` this file used when only WebView2 existed.
/// The helper modules (`find_link`, `draw_overlay`, `geometry`, `media_block`)
/// are gated the same way in `screenshot/mod.rs`.
macro_rules! native {
    ($(#[$meta:meta])* $v:vis const $name:ident: $ty:ty = $val:expr;) => {
        #[cfg(target_os = "windows")]
        $(#[$meta])*
        $v const $name: $ty = $val;
    };
}

native!(
    /// Screenshot-capture window default size.
    pub const SCREENSHOT_WINDOW_WIDTH: u32 = 1280;
);
native!(
    /// Screenshot-capture window default height.
    pub const SCREENSHOT_WINDOW_HEIGHT: u32 = 800;
);

// ── HTTP / rate-limiting constants ─────────────────────────────────────────

/// Delay between a failed attempt and its retry.
pub const RETRY_DELAY_MS: u64 = 1_000;

/// Max retry attempts for timeout-class failures.
pub const MAX_RETRIES: u32 = 2;

/// Overall concurrency cap across all domains.
pub const GLOBAL_CONCURRENCY: usize = 10;

/// Per-domain concurrency cap.
pub const PER_DOMAIN_CONCURRENCY: usize = 2;

/// Minimum gap between requests to the same domain.
pub const PER_DOMAIN_MIN_TIME_MS: u64 = 500;

// ── Crawl limits ───────────────────────────────────────────────────────────

/// Hard cap on pages fetched during a BFS crawl.
pub const MAX_CRAWL_PAGES: usize = 2_000;

/// Recursion cap when processing sitemap-index files.
pub const MAX_SUBSITEMAPS: usize = 50;

// ── Screenshot constants ────────────────────────────────────────────────────
//
// The capture engine draws the highlight box as an in-page CSS overlay BEFORE
// capturing the full page, then crops to the box + context buffer. There is no
// post-capture pixel scanning or painting. See `screenshot/draw_overlay.rs`
// for the overlay CSS and `screenshot/webview2.rs` for the crop math.

native!(
    /// JPEG re-encode quality for the final cropped screenshot.
    pub const SCREENSHOT_QUALITY: u8 = 85;
);

native!(
    /// Overall capture deadline (load + settle + lookup + capture + crop), raced
    /// against cancellation in `capture_inner`.
    ///
    /// Deliberately larger than `OPERATION_TIMEOUT_MS`: real-world pages routinely
    /// take 6-12s to fully load and paint (sitemaps, JS-heavy SPAs), and the
    /// lookup script needs time to run after that. Screenshots are a background
    /// task, not user-blocking, so a generous budget is preferable to silently
    /// failing because the lookup never got to execute. Observed load times on
    /// nhb.gov.sg: median 6s, max ~12s — a 45s cap leaves ample room for the
    /// lookup loop + capture even on the slowest pages.
    pub const SCREENSHOT_TIMEOUT_MS: u64 = 45_000;
);

/// Maximum concurrent screenshot captures. Each capture spawns a hidden
/// WebView2 window (a heavyweight OS/browser-process resource); on a crawl that
/// surfaces many broken links, unbounded concurrency floods the browser process.
/// 4 balances throughput against resource contention.
pub const SCREENSHOT_CONCURRENCY: usize = 4;

// ── Screenshot capture constants ──────────────────────────────────────────────
//
// The constants below feed the native capture engine — WebView2
// (`screenshot/webview2*.rs`, Windows). The pipeline shape (LOAD→PREP→RESIZE→
// FIND→DRAW→CAPTURE→CROP) and the in-page overlay + crop math are defined once
// here and in the shared helper modules. Other targets keep the stub and would
// see these as dead code, hence the gate.

native!(
    /// Per-step timeout for step 1.LOAD (waiting for PageLoadEvent::Finished).
    /// Deliberately less than SCREENSHOT_TIMEOUT_MS so a page that never finishes
    /// loading fails fast and frees its screenshot-concurrency permit.
    pub const PAGE_LOAD_TIMEOUT_MS: u64 = 15_000;
);

native!(
    /// Inset of the highlight overlay around the broken-link element (CSS px).
    /// Interpolated into the overlay CSS in `screenshot/draw_overlay.rs`.
    pub const HIGHLIGHT_INSET: i32 = 6;
);

native!(
    /// Minimum highlight overlay dimension (CSS px) so tiny links still get a
    /// visible box. Interpolated into the overlay CSS in `screenshot/draw_overlay.rs`.
    pub const HIGHLIGHT_MIN_BOX: i32 = 24;
);

// ── Highlight overlay visual spec ────────────────────────────────────────────
//
// The draw step injects the overlay as in-page CSS (see `screenshot/
// draw_overlay.rs`). These constants are the single source of truth for its
// color recipe so the red isn't hard-coded in seven places.

native!(
    /// Solid border + label background color for the highlight overlay (CSS hex).
    /// Named per CLAUDE.md §KISS — one constant, not a bare `#ef4444` repeated.
    pub const HIGHLIGHT_BORDER_CSS: &str = "#ef4444";
);

native!(
    /// Translucent fill tinting the inside of the box (CSS rgba, ~15% opacity).
    pub const HIGHLIGHT_FILL_CSS: &str = "rgba(239,68,68,0.15)";
);

native!(
    /// Outer glow color bleeding past the box edges (CSS rgba, ~35% opacity).
    pub const HIGHLIGHT_GLOW_CSS: &str = "rgba(239,68,68,0.35)";
);

native!(
    /// Solid border width around the highlight box (CSS px).
    pub const HIGHLIGHT_BORDER_WIDTH_PX: u32 = 4;
);

native!(
    /// Settle delay after PageLoadEvent::Finished, before running the lookup.
    /// Gives JS-rendered / SPA content (React/Vue mounts, lazy images, font
    /// loading, setTimeout-batched work) time to paint after the DOM's load event.
    pub const POST_LOAD_SETTLE_MS: u64 = 1_500;
);

native!(
    /// Settle delay after resizing the capture window to the page height, before
    /// running the FIND lookup. Lets layout reflow settle at the new size.
    pub const POST_RESIZE_SETTLE_MS: u64 = 300;
);

native!(
    /// Settle delay after injecting the DRAW overlay, before capturing. Gives the
    /// browser one paint cycle so the box is baked into the photo.
    pub const POST_DRAW_SETTLE_MS: u64 = 150;
);

native!(
    /// Incremental delay per scroll step while scrolling the page into view before
    /// capture (e.g. to trigger lazy-loaded content).
    pub const SCROLL_STEP_SETTLE_MS: u64 = 120;
);

native!(
    /// Safety deadline for a single native completion callback — CapturePreview /
    /// ExecuteScript on Windows (COM). The engine bridges the platform's
    /// async-completion pattern back to a `tokio::oneshot`; if the callback never
    /// fires (engine hung, page navigated away mid-call) this caps the wait so the
    /// capture fails fast instead of hanging its screenshot-concurrency permit.
    pub const COM_COMPLETION_TIMEOUT_SECS: u64 = 10;
);

/// Maximum number of HTTP redirects `reqwest` will follow per request.
pub const MAX_REDIRECTS: usize = 10;

// ── Full-page capture + crop ────────────────────────────────────────────────

native!(
    /// Hard cap on the captured page height in DEVICE pixels. Guards against
    /// memory blowup on very tall / infinite-scroll pages: a 1280-wide page at
    /// this height is ~80 MB raw, ×2 DPR ~160 MB, ×concurrent captures still sane.
    /// When the page exceeds this, the window is sized to the cap and the link is
    /// scrolled into view instead of capturing the full document.
    pub const FULL_PAGE_MAX_DEVICE_PX: u32 = 16_000;
);

native!(
    /// Context buffer around the highlight box, in CSS px. The crop region is the
    /// box inflated by this much on every side, so the user sees roughly where the
    /// link sits (a heading, a paragraph, a nav area) rather than just the box.
    pub const CROP_CONTEXT_PADDING_PX: i32 = 400;
);

native!(
    /// Minimum crop dimension in CSS px. A tiny link still yields a context image
    /// at least this large (grown around the box). Prevents a near-empty crop.
    pub const CROP_MIN_DIM_PX: u32 = 600;
);

native!(
    /// Maximum crop dimension in CSS px. Caps the final JPEG size so a huge link
    /// (e.g. a banner) doesn't produce a multi-megabyte screenshot.
    pub const CROP_MAX_DIM_PX: u32 = 2000;
);
