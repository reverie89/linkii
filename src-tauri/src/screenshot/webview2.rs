//! Windows screenshot engine via WebView2.
//!
//! Uses Tauri's `WebviewWindow` + wry's `PlatformWebview` to access the
//! underlying `ICoreWebView2`, whose `CapturePreview` writes the rendered
//! page to an `IStream`.
//!
//! ## Approach — draw-on-page + full-page capture + crop
//!
//! The highlight box is drawn as an in-page CSS overlay BEFORE capture, so it
//! is already baked into the pixels. We then capture the full page and crop to
//! the box + context buffer. This structurally eliminates the old "box drawn
//! but hidden in the image" bug: the overlay is at document coordinates, the
//! photo covers the document, so the box is always somewhere in the photo.
//!
//! ## The linear pipeline
//!
//! Every in-page step is a **synchronous** `ExecuteScript` call. This is
//! deliberate and load-bearing: WebView2's `ExecuteScript` captures a sync
//! return value directly, but cannot await a Promise. The previous pipeline
//! used an async IIFE whose body ran as microtasks *after* ExecuteScript
//! returned, so its results were never captured — producing permanent null
//! results. The sync design makes each step's outcome unambiguous.
//!
//!   1. LOAD     page in a hidden webview; wait for PageLoadEvent::Finished + settle
//!   2. PREP     pause media; hide sticky/fixed elements; scroll-to-load lazy images
//!   3. RESIZE   window to the page's full height (capped) so nothing is below the fold
//!   4. FIND     [sync] locate the `<a>` matching the broken URL → rect + html, or null
//!   5. DRAW     [sync] inject the red overlay div at the rect (only if found)
//!   6. CAPTURE  CapturePreview → PNG
//!   7. CROP     Rust: crop PNG to box + context buffer, scaled by DPR, encode JPEG
//!
//! ## Media blocking (autoplay + mute)
//!
//! Autoplaying video/audio is silenced in two layers (defense in depth):
//! - **Layer 1 — document-start init script** (`media_block::init_script`):
//!   patches `HTMLMediaElement.prototype` (stubbed `play`, forced
//!   `muted`/`autoplay`/`volume`) and a `MutationObserver` for media added
//!   later. Runs before page scripts on every navigation.
//! - **Layer 2 — post-load sweep** (`media_block::sweep_script`): run in
//!   step 2.PREP as a backstop for anything Layer 1 missed.
//!
//! (An earlier "Layer 0" tried to pass `--mute-audio` /
//! `--autoplay-policy=…` as WebView2 `additional_browser_args`, but that was
//! removed — see the NOTE below — because overriding the launch args broke
//! controller initialization.)
//!
//! See `find_link.rs` (FIND), `draw_overlay.rs` (DRAW), `geometry.rs`
//! (rect/crop/parse helpers), `media_block.rs` (autoplay/mute scripts).

use std::path::PathBuf;
use std::sync::Arc;

use async_trait::async_trait;

use super::webview2_com::trace;
use super::webview2_com::{capture_preview_to_file, exec_script_and_await};
use image::ImageFormat;
use tauri::{
    webview::PageLoadEvent, AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder,
};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use super::draw_overlay;
use super::find_link;
use super::geometry;
use super::media_block;
use super::{CaptureOutcome, ScreenshotEngine};
use crate::config::{
    FULL_PAGE_MAX_DEVICE_PX, PAGE_LOAD_TIMEOUT_MS, POST_DRAW_SETTLE_MS, POST_LOAD_SETTLE_MS,
    POST_RESIZE_SETTLE_MS, SCREENSHOT_QUALITY, SCREENSHOT_TIMEOUT_MS, SCREENSHOT_WINDOW_HEIGHT,
    SCREENSHOT_WINDOW_WIDTH, SCROLL_STEP_SETTLE_MS,
};
use crate::types::ElementType;

// NOTE: the capture webview previously passed `additional_browser_args` here
// (`--mute-audio --autoplay-policy=...` + the msWebOOUI/msPdfOOUI/msSmartScreen
// `--disable-features`). Removed because passing any `additional_browser_args`
// makes wry drop its own default launch args, and without them the WebView2
// CoreWebView2 controller never initializes — `ExecuteScript` silently drops
// its completion channel and no page ever loads (every capture times out).
// Media blocking now relies solely on the document-start init script
// (Layer 1) + post-load sweep (Layer 2).

pub struct WebView2Engine {
    app: AppHandle,
}

/// Construct the WebView2 engine bound to a Tauri app handle.
pub fn create_engine_with_app(app: &AppHandle) -> Box<dyn ScreenshotEngine> {
    Box::new(WebView2Engine { app: app.clone() })
}

#[async_trait]
impl ScreenshotEngine for WebView2Engine {
    async fn capture(
        &self,
        page_url: &str,
        filename: &str,
        broken_link_url: Option<&str>,
        element_type: Option<ElementType>,
        screenshots_dir: &PathBuf,
        token: CancellationToken,
    ) -> Result<CaptureOutcome, String> {
        capture_inner(
            &self.app,
            page_url,
            filename,
            broken_link_url,
            element_type,
            screenshots_dir,
            token,
        )
        .await
    }
}

async fn capture_inner(
    app: &AppHandle,
    page_url: &str,
    filename: &str,
    broken_link_url: Option<&str>,
    element_type: Option<ElementType>,
    screenshots_dir: &PathBuf,
    token: CancellationToken,
) -> Result<CaptureOutcome, String> {
    tokio::fs::create_dir_all(screenshots_dir)
        .await
        .map_err(|e| e.to_string())?;

    let png_path = screenshots_dir.join(format!("{filename}.png"));
    let jpg_path = screenshots_dir.join(format!("{filename}.jpg"));

    // Shared notifier fired by the on_page_load handler when the page finishes
    // loading. Without it the screenshot is taken before the DOM (esp.
    // JS-rendered/SPA content) is painted, producing blank captures.
    let load_finished = Arc::new(Notify::new());

    // Build a hidden webview window for capture. Tauri dedupes by label, so
    // include the pid to avoid collisions across rapid captures.
    let label = format!("screenshot-{filename}-{}", std::process::id());
    let url: url::Url = page_url
        .parse()
        .map_err(|e: url::ParseError| e.to_string())?;
    let load_finished_for_handler = load_finished.clone();
    let webview = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .visible(false)
        .inner_size(
            SCREENSHOT_WINDOW_WIDTH as f64,
            SCREENSHOT_WINDOW_HEIGHT as f64,
        )
        // Media blocking: document-start init script (Layer 1) + post-load sweep
        // (Layer 2, step 2.PREP below). We intentionally do NOT pass
        // `additional_browser_args` here: doing so makes wry drop its own default
        // args, and without them the WebView2 CoreWebView2 controller never
        // initializes — `with_webview` runs but `ExecuteScript`'s completion
        // channel drops silently, so no page ever loads and every capture times
        // out (a window with `additional_browser_args` set fails at the JS-eval
        // stage even for example.com, while one without loads in ~2s). The
        // `--mute-audio` / `--autoplay-policy` args those browser_args carried
        // are covered well enough by the init script's play() patch.
        .initialization_script(media_block::init_script())
        .on_page_load(move |_wv, payload| {
            trace!("[screenshot] PageLoadEvent: {:?}", payload.event());
            if payload.event() == PageLoadEvent::Finished {
                load_finished_for_handler.notify_one();
            }
        })
        .build()
        .map_err(|e| format!("failed to build capture window: {e}"))?;

    // Tear down the window no matter how we exit.
    let app_handle = app.clone();
    let label_for_cleanup = label.clone();
    let cleanup = move || {
        if let Some(w) = app_handle.get_webview_window(&label_for_cleanup) {
            let _ = w.destroy();
        }
    };

    trace!(
        "[screenshot] === capture start: page={} broken={:?} file={} ===",
        page_url,
        broken_link_url,
        filename
    );
    let t0 = std::time::Instant::now();

    // Race the whole capture against the screenshot timeout + cancellation.
    let result = tokio::select! {
        r = perform_capture(&webview, page_url, broken_link_url, element_type, &png_path, &load_finished, token.clone()) => r,
        _ = tokio::time::sleep(std::time::Duration::from_millis(SCREENSHOT_TIMEOUT_MS)) => {
            cleanup();
            trace!("[screenshot] !!! TIMED OUT after {}ms", SCREENSHOT_TIMEOUT_MS);
            return Err(format!("Timed out after {SCREENSHOT_TIMEOUT_MS}ms"));
        }
        _ = token.cancelled() => {
            cleanup();
            trace!("[screenshot] cancelled");
            return Err("Operation cancelled".into());
        }
    };
    cleanup();

    let (png_bytes, found, dpr) = match result {
        Ok(b) => {
            trace!(
                "[screenshot] capture OK: {}ms, {} bytes PNG",
                t0.elapsed().as_millis(),
                b.0.len()
            );
            b
        }
        Err(e) => {
            trace!(
                "[screenshot] !!! perform_capture FAILED ({}ms): {}",
                t0.elapsed().as_millis(),
                e
            );
            return Err(e);
        }
    };

    // Decode the captured PNG and crop to the highlight box + context buffer.
    let img = image::load_from_memory_with_format(&png_bytes, ImageFormat::Png)
        .map_err(|e| format!("failed to decode captured PNG: {e}"))?;
    let rgba = img.to_rgba8();
    let (width, height) = rgba.dimensions();
    trace!(
        "[screenshot] decoded PNG: {}x{} (dpr={})",
        width,
        height,
        dpr
    );

    // Determine the crop region: the found link's highlight box inflated by a
    // context buffer, clamped to the page. If no link was found, ship the full
    // page (or viewport) uncropped — still a valid screenshot, just no box.
    let final_image = match &found {
        Some(f) => {
            let crop_region = geometry::inflate_to_crop_region(&f.highlight, width, height, dpr);
            geometry::crop_to_box(&img, &crop_region, dpr, (width, height))
        }
        None => img,
    };

    // Re-encode (cropped or full) as JPEG.
    let mut jpeg_buf = std::io::Cursor::new(Vec::new());
    let mut encoder =
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_buf, SCREENSHOT_QUALITY);
    encoder
        .encode_image(&final_image)
        .map_err(|e| format!("failed to encode JPEG: {e}"))?;
    let jpeg_bytes = jpeg_buf.into_inner();

    tokio::fs::write(&jpg_path, &jpeg_bytes)
        .await
        .map_err(|e| e.to_string())?;
    let _ = tokio::fs::remove_file(&png_path).await; // clean up intermediate PNG
    trace!(
        "[screenshot] wrote JPEG ({} bytes) in {}ms total — box={}",
        jpeg_bytes.len(),
        t0.elapsed().as_millis(),
        found.is_some()
    );

    Ok(CaptureOutcome {
        output_path: jpg_path,
        // The overlay is baked into the pixels by the browser; there is no
        // separate annotation step that can fail. This field is retained on
        // CaptureOutcome for contract compatibility with the orchestrator.
        annotation_error: None,
        target_element_html: found.as_ref().map(|f| f.html.clone()),
    })
}

/// Run the 7-step linear capture pipeline. Returns the captured PNG bytes,
/// the found link (if any), and the DPR.
async fn perform_capture(
    webview: &tauri::WebviewWindow,
    _page_url: &str,
    broken_link_url: Option<&str>,
    element_type: Option<ElementType>,
    png_path: &PathBuf,
    load_finished: &Notify,
    token: CancellationToken,
) -> Result<(Vec<u8>, Option<find_link::FoundLink>, f64), String> {
    let t_start = std::time::Instant::now();

    // 1. LOAD — wait for the page to finish loading. Three-way race: the load
    //    event, cancellation, or a per-step timeout shorter than the outer
    //    SCREENSHOT_TIMEOUT_MS so a page that never finishes loading fails fast
    //    and frees its screenshot-concurrency permit.
    tokio::select! {
        _ = load_finished.notified() => {
            trace!("[screenshot] 1.LOAD page loaded (Finished) after {}ms", t_start.elapsed().as_millis());
        }
        _ = token.cancelled() => return Err("Operation cancelled".into()),
        _ = tokio::time::sleep(std::time::Duration::from_millis(PAGE_LOAD_TIMEOUT_MS)) => {
            trace!("[screenshot] 1.LOAD timed out after {}ms (Finished never fired)", PAGE_LOAD_TIMEOUT_MS);
            return Err(format!("Page did not finish loading within {PAGE_LOAD_TIMEOUT_MS}ms"));
        }
    }
    // Settle delay for SPA/JS-rendered content (React/Vue mounts, lazy images,
    // font loading, setTimeout-batched work).
    sleep_or_cancel(
        std::time::Duration::from_millis(POST_LOAD_SETTLE_MS),
        &token,
    )
    .await?;

    // 2. PREP — pause media, hide sticky/fixed elements, scroll-to-load.
    //    Media is muted/autoplay-blocked at 3 layers (browser args +
    //    document-start init script set on the builder); this sweep is the
    //    post-load backstop. See `media_block`.
    let _ = webview.eval(media_block::sweep_script());
    let _ = exec_script_and_await(webview, geometry::hide_sticky_elements_script()).await;
    scroll_to_load(webview, &token).await;
    trace!(
        "[screenshot] 2.PREP done ({}ms total)",
        t_start.elapsed().as_millis()
    );

    // 3. RESIZE — window to full page height so nothing is below the fold.
    resize_to_full_page(webview, &token).await;
    sleep_or_cancel(
        std::time::Duration::from_millis(POST_RESIZE_SETTLE_MS),
        &token,
    )
    .await?;

    // 4. FIND — locate the broken-link element. Synchronous: ExecuteScript
    //    captures the return value directly (no Promise, no window side-effect,
    //    no read-back race). A single call — no retry loop, because a sync
    //    script either finds the link or doesn't on the first run.
    let mut found: Option<find_link::FoundLink> = None;
    if let Some(broken) = broken_link_url {
        let target_path_with_search = url::Url::parse(broken)
            .map(|u| {
                format!(
                    "{}{}",
                    u.path(),
                    u.query().map(|q| format!("?{q}")).unwrap_or_default()
                )
            })
            .unwrap_or_default();
        let script = find_link::build_find_script(broken, &target_path_with_search, element_type);
        trace!("[screenshot] 4.FIND target={} type={:?}", broken, element_type);
        match exec_script_and_await(webview, &script).await {
            Ok(raw) => {
                found = find_link::parse_found_link(&raw);
                match &found {
                    Some(f) => trace!(
                        "[screenshot] 4.FIND found: rect=({},{},{},{}) html_len={} ({}ms)",
                        f.rect.x as i32,
                        f.rect.y as i32,
                        f.rect.width as i32,
                        f.rect.height as i32,
                        f.html.len(),
                        t_start.elapsed().as_millis()
                    ),
                    None => trace!(
                        "[screenshot] 4.FIND no match (link not present on page) ({}ms)",
                        t_start.elapsed().as_millis()
                    ),
                }
            }
            Err(e) => trace!("[screenshot] 4.FIND script failed: {}", e),
        }
    }

    // 5. DRAW — inject the overlay at the found rect (only if found).
    //    Fire-and-forget eval: it's a pure DOM mutation with nothing to read
    //    back. A short settle lets the browser composite the new element.
    //    The label reflects the element type ("Broken Image", "Broken
    //    Script", …) so the annotation matches what was actually located.
    if let Some(f) = &found {
        let label_kind = element_type.unwrap_or(ElementType::Anchor);
        let label = format!("Broken {}", label_kind.overlay_label());
        let _ = webview.eval(&draw_overlay::build_draw_script(&f.highlight, &label));
        trace!("[screenshot] 5.DRAW overlay injected ({})", label);
        sleep_or_cancel(
            std::time::Duration::from_millis(POST_DRAW_SETTLE_MS),
            &token,
        )
        .await?;
    }

    // 6. CAPTURE — the viewport (now the full page) to a PNG.
    trace!(
        "[screenshot] 6.CAPTURE starting CapturePreview ({}ms elapsed)",
        t_start.elapsed().as_millis()
    );
    let png_bytes = capture_preview_to_file(webview, png_path).await?;

    // 7. CROP happens in capture_inner (it needs img dims + dpr). Read DPR here.
    let dpr = exec_script_and_await(webview, geometry::read_dpr_script())
        .await
        .map(|raw| geometry::parse_dpr(&raw))
        .unwrap_or(1.0);
    trace!(
        "[screenshot] 7.CROP dpr={} (crop applied in capture_inner)",
        dpr
    );

    Ok((png_bytes, found, dpr))
}

/// Walk the page top-to-bottom in viewport-sized steps to trigger lazy-loaded
/// content (`<img loading="lazy">`, `IntersectionObserver`-gated widgets),
/// then return to the top. Best-effort: any error is logged and skipped —
/// lazy loads only affect screenshot *quality*, not correctness. Capped at
/// roughly FULL_PAGE_MAX_DEVICE_PX so infinite-scroll sites can't loop forever.
async fn scroll_to_load(webview: &tauri::WebviewWindow, token: &CancellationToken) {
    let page_height = exec_script_and_await(webview, geometry::read_scroll_height_script())
        .await
        .map(|raw| geometry::parse_scroll_height(&raw))
        .unwrap_or(0);
    if page_height == 0 {
        return;
    }

    let cap = (FULL_PAGE_MAX_DEVICE_PX as u32).saturating_add(SCREENSHOT_WINDOW_HEIGHT);
    let limit = page_height.min(cap);
    let step = SCREENSHOT_WINDOW_HEIGHT;
    let mut y = 0u32;
    while y < limit {
        if token.is_cancelled() {
            return;
        }
        let js = format!("window.scrollTo(0, {y}); undefined");
        let _ = webview.eval(&js);
        // Let lazy content react + load.
        if sleep_or_cancel(
            std::time::Duration::from_millis(SCROLL_STEP_SETTLE_MS),
            token,
        )
        .await
        .is_err()
        {
            return;
        }
        y = y.saturating_add(step);
    }
    // Back to top so the page is in a known position when FIND measures rects.
    let _ = webview.eval("window.scrollTo(0, 0); undefined");
    let _ = sleep_or_cancel(
        std::time::Duration::from_millis(SCROLL_STEP_SETTLE_MS),
        token,
    )
    .await;
}

/// Resize the capture window to the page's full scroll height so the entire
/// document is captured in one shot. Capped at FULL_PAGE_MAX_DEVICE_PX (as a
/// CSS-px approximation — exactness doesn't matter here; the crop math uses
/// the actual PNG dimensions). Best-effort: on any failure we leave the window
/// at its viewport size and proceed (degraded but functional).
async fn resize_to_full_page(webview: &tauri::WebviewWindow, token: &CancellationToken) {
    let page_height = exec_script_and_await(webview, geometry::read_scroll_height_script())
        .await
        .map(|raw| geometry::parse_scroll_height(&raw))
        .unwrap_or(0);
    if page_height <= SCREENSHOT_WINDOW_HEIGHT {
        return; // page already fits in the viewport; no resize needed
    }

    let target_height = page_height
        .min(FULL_PAGE_MAX_DEVICE_PX)
        .max(SCREENSHOT_WINDOW_HEIGHT);
    trace!(
        "[screenshot] 3.RESIZE window to {}x{} (page height {})",
        SCREENSHOT_WINDOW_WIDTH,
        target_height,
        page_height
    );

    if token.is_cancelled() {
        return;
    }
    // LogicalSize is in CSS px — Tauri handles the DPR conversion to the
    // physical window size. set_size is best-effort.
    if let Err(e) = webview.set_size(LogicalSize::new(
        SCREENSHOT_WINDOW_WIDTH as f64,
        target_height as f64,
    )) {
        trace!(
            "[screenshot] resize failed (continuing at viewport size): {}",
            e
        );
    }
}

/// Sleep that aborts on cancellation, returning a `String` error on cancel.
///
/// Thin adapter over `http_shared::sleep_or_cancel` (which returns `Err(())`)
/// so the retry/cancel sleep logic has one home (CLAUDE.md §DRY) — the
/// screenshot layer just lifts the error into the `String` its callers expect.
async fn sleep_or_cancel(
    dur: std::time::Duration,
    token: &CancellationToken,
) -> Result<(), String> {
    crate::services::http_shared::sleep_or_cancel(dur, token)
        .await
        .map_err(|_| "Operation cancelled".to_string())
}
