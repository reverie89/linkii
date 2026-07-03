//! Screenshot capture engine.
//!
//! The engine navigates an offscreen webview to a page, locates the
//! broken-link element (FIND), draws the highlight box as an in-page CSS
//! overlay (DRAW), captures the full page, and crops to the box + context
//! buffer. There is no post-capture pixel scanning or painting.
//!
//! Pipeline (shared by every platform; see `webview2.rs` for the canonical
//! description): LOAD → PREP → RESIZE → FIND → DRAW → CAPTURE → CROP. Each
//! in-page step is a *synchronous* script call whose return value is captured
//! directly — no async IIFE, no window side-effects, no read-back races.
//!
//! - `find_link.rs` — FIND: locate the broken `<a>` (sync script + parser).
//! - `draw_overlay.rs` — DRAW: inject the red highlight overlay (sync script).
//! - `geometry.rs` — `Rect`, crop math, DPR/scroll-height/sticky helpers.
//! - `media_block.rs` — autoplay/mute scripts (init + post-load sweep).
//! - `orchestration.rs` — progressive-screenshot wrapper around the engine.
//!
//! The four helper modules above are pure JS-snippet builders + crop math —
//! they contain no platform code, so every engine shares them.
//!
//! Platform-specific capture lives behind the [`ScreenshotEngine`] trait so
//! each OS is isolated and swappable
//! (CLAUDE.md §Soundness: the highest-risk piece is quarantined behind a seam).
//!
//! - `webview2.rs` + `webview2_com.rs` — Windows (WebView2 / `ICoreWebView2`).
//! - `stub.rs` — every other target (macOS/iOS/Android/BSDs/Linux): honest "not
//!   implemented" error.

// Platform-agnostic helpers — pure JS-string builders + crop math. Compiled
// on every target that has a real engine. Gated to the desktop OS with a
// native engine so they aren't dead code on the stub targets.
#[cfg(target_os = "windows")]
pub mod draw_overlay;
#[cfg(target_os = "windows")]
pub mod find_link;
#[cfg(target_os = "windows")]
pub mod geometry;
#[cfg(target_os = "windows")]
pub mod media_block;

pub mod orchestration;

// Native engine + its unsafe FFI seam.
#[cfg(target_os = "windows")]
pub mod webview2;
#[cfg(target_os = "windows")]
pub mod webview2_com;

// Stub for targets without a native engine (macOS/iOS/Android/BSDs/Linux).
#[cfg(not(target_os = "windows"))]
pub mod stub;

use std::path::PathBuf;

use tokio_util::sync::CancellationToken;

use crate::types::ElementType;

/// Outcome of a capture attempt.
pub struct CaptureOutcome {
    pub output_path: PathBuf,
    pub annotation_error: Option<String>,
    pub target_element_html: Option<String>,
}

/// A screenshot capture engine. Implementations are platform-specific
/// (WebView2 on Windows, stub elsewhere). The trait is `Send + Sync` so it
/// can live in app state and be called from spawned tasks.
#[async_trait::async_trait]
pub trait ScreenshotEngine: Send + Sync {
    /// Capture a screenshot of `page_url`, clipping around the element
    /// referencing `broken_link_url`. `element_type` tells the FIND step which
    /// tag/attribute to scan (`<a href>` by default; `<img>`, `<script>`, …
    /// when resource checking is on). Falls back to a full viewport screenshot
    /// when the element can't be located. Honours cancellation via `token`.
    async fn capture(
        &self,
        page_url: &str,
        filename: &str,
        broken_link_url: Option<&str>,
        element_type: Option<ElementType>,
        screenshots_dir: &PathBuf,
        token: CancellationToken,
    ) -> Result<CaptureOutcome, String>;
}

/// Construct the platform-appropriate screenshot engine, bound to a Tauri
/// app handle (needed to spawn offscreen WebviewWindows for capture).
///
/// - Windows → WebView2 engine (`webview2.rs`).
/// - Other   → `StubEngine` (the trait boundary means a platform can be filled
///   in later without touching the rest of the app).
pub fn create_engine(app: &tauri::AppHandle) -> Box<dyn ScreenshotEngine> {
    #[cfg(target_os = "windows")]
    {
        crate::screenshot::webview2::create_engine_with_app(app)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Box::new(crate::screenshot::stub::StubEngine)
    }
}
