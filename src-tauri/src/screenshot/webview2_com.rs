//! WebView2 COM FFI bridges: the unsafe `with_webview` + `ICoreWebView2` calls
//! that the capture pipeline needs.
//!
//! Isolated in its own module so all the Win32/COM `unsafe` lives behind a
//! single seam (CLAUDE.md §Soundness: the highest-risk piece is quarantined).
//! The two async wrappers bridge the COM completion-handler callback pattern
//! back to Rust `await` via oneshot channels.

use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::oneshot;

use crate::config::COM_COMPLETION_TIMEOUT_SECS;
use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
use windows::core::{PCSTR, PCWSTR};
use windows::Win32::System::Com::IStream;
use windows::Win32::UI::Shell::SHCreateStreamOnFileA;

use webview2_com::{CapturePreviewCompletedHandler, ExecuteScriptCompletedHandler};

// STGM_WRITE | STGM_CREATE — open the file for writing, create/truncate.
// (STGM_WRITE=0x1, STGM_CREATE=0x1000 → 0x1001)
const STGM_WRITE_CREATE: u32 = 0x1001;

/// Debug trace to a temp file (tauri-plugin-log wasn't flushing to LogDir).
/// Opens-appends-flushes per write so it's readable live. No-op on failure.
macro_rules! trace {
    ($($arg:tt)*) => {{
        use std::io::Write;
        let p = std::env::temp_dir().join("linkii-screenshot-trace.log");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
            let _ = writeln!(f, $($arg)*);
            let _ = f.flush();
        }
    }};
}

pub(super) use trace;

/// Capture the webview's rendered content to a PNG file via WebView2's
/// `CapturePreview`, then read the bytes back.
///
/// `CapturePreview` is async at the COM level: it writes to the given
/// `IStream` and a `CapturePreviewCompletedHandler` fires when done. Because
/// `with_webview` runs its closure on the webview's thread, the completion
/// handler also fires there. We bridge the completion result back to this
/// async task via a oneshot channel.
pub(super) async fn capture_preview_to_file(
    webview: &tauri::WebviewWindow,
    png_path: &PathBuf,
) -> Result<Vec<u8>, String> {
    let (tx, rx) = oneshot::channel::<Result<(), String>>();
    let png_path_owned = png_path.clone();
    let tx = Arc::new(std::sync::Mutex::new(Some(tx)));

    webview
        .with_webview(move |wv| {
            // All WebView2 COM calls are unsafe — they cross the FFI boundary.
            unsafe {
                // PlatformWebview::controller() → ICoreWebView2Controller → CoreWebView2().
                let core = match wv.controller().CoreWebView2() {
                    Ok(c) => c,
                    Err(e) => {
                        if let Some(t) = tx.lock().unwrap().take() {
                            let _ = t.send(Err(format!("CoreWebView2() failed: {e}")));
                        }
                        return;
                    }
                };

                // Create a file-backed IStream for CapturePreview to write to.
                // SHCreateStreamOnFileA needs an ANSI (PCSTR) path — ASCII paths
                // (screenshot temp files) encode identically as UTF-8/ANSI.
                let path_str = png_path_owned.to_string_lossy().into_owned();
                let path_bytes = format!("{path_str}\0"); // NUL-terminated
                let pcstr = PCSTR(path_bytes.as_ptr());
                let stream: IStream = match SHCreateStreamOnFileA(pcstr, STGM_WRITE_CREATE) {
                    Ok(s) => s,
                    Err(e) => {
                        if let Some(t) = tx.lock().unwrap().take() {
                            let _ = t.send(Err(format!("SHCreateStreamOnFileA failed: {e}")));
                        }
                        return;
                    }
                };

                // Completion handler — fires when CapturePreview finishes writing.
                // The completed_callback macro generates a `create` constructor.
                let tx_inner = tx.clone();
                let handler = CapturePreviewCompletedHandler::create(Box::new(
                    move |result: windows::core::Result<()>| {
                        let res = result.map_err(|e| format!("CapturePreview failed: {e}"));
                        if let Some(t) = tx_inner.lock().unwrap().take() {
                            let _ = t.send(res);
                        }
                        Ok(())
                    },
                ));

                if let Err(e) = core.CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                    &stream,
                    &handler,
                ) {
                    if let Some(t) = tx.lock().unwrap().take() {
                        let _ = t.send(Err(format!("CapturePreview call failed: {e}")));
                    }
                }
                // If the call succeeded, the completion handler will send the result.
            }
        })
        .map_err(|e| format!("with_webview failed: {e}"))?;

    // Await the completion handler's signal (with a safety timeout in case
    // the handler never fires).
    match tokio::time::timeout(
        std::time::Duration::from_secs(COM_COMPLETION_TIMEOUT_SECS),
        rx,
    )
    .await
    {
        Ok(Ok(Ok(()))) => {}
        Ok(Ok(Err(e))) => return Err(e),
        Ok(Err(_)) => return Err("capture completion channel dropped".into()),
        Err(_) => {
            return Err(format!(
                "CapturePreview timed out (no completion in {COM_COMPLETION_TIMEOUT_SECS}s)"
            )
            .into())
        }
    }

    // Read back the written PNG.
    tokio::fs::read(png_path)
        .await
        .map_err(|e| format!("failed to read captured PNG: {e}"))
}

/// Run a JS string under `ICoreWebView2::ExecuteScript` and await its return
/// value. Used for the synchronous scripts in the capture pipeline (FIND, DPR,
/// scroll height, sticky hide) — because they're synchronous, ExecuteScript
/// returns their actual value (a JSON string), which the caller decodes.
///
/// ExecuteScript wraps the script's return value as a JSON string (e.g. JS
/// `null` → the string `"null"`, an object → `"{...}"`). The
/// `ExecuteScriptCompletedHandler` callback receives `(Result<()>, String)`
/// — webview2-com auto-converts the HRESULT and the PCWSTR payload for us —
/// and we return that String for the caller to decode.
pub(super) async fn exec_script_and_await(
    webview: &tauri::WebviewWindow,
    script: &str,
) -> Result<String, String> {
    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    let tx = Arc::new(std::sync::Mutex::new(Some(tx)));

    // Encode the JS as a NUL-terminated UTF-16 wide string for PCWSTR.
    let wide: Vec<u16> = script.encode_utf16().chain(std::iter::once(0)).collect();

    webview
        .with_webview(move |wv| unsafe {
            let core = match wv.controller().CoreWebView2() {
                Ok(c) => c,
                Err(e) => {
                    if let Some(t) = tx.lock().unwrap().take() {
                        let _ = t.send(Err(format!("CoreWebView2() failed: {e}")));
                    }
                    return;
                }
            };

            let js_pcwstr = PCWSTR::from_raw(wide.as_ptr());
            let tx_inner = tx.clone();
            let handler = ExecuteScriptCompletedHandler::create(Box::new(
                move |result: windows::core::Result<()>, payload: String| {
                    let res = result
                        .map(|_| payload)
                        .map_err(|e| format!("ExecuteScript failed: {e}"));
                    if let Some(t) = tx_inner.lock().unwrap().take() {
                        let _ = t.send(res);
                    }
                    Ok(())
                },
            ));

            if let Err(e) = core.ExecuteScript(js_pcwstr, &handler) {
                if let Some(t) = tx.lock().unwrap().take() {
                    let _ = t.send(Err(format!("ExecuteScript call failed: {e}")));
                }
            }
        })
        .map_err(|e| format!("with_webview failed: {e}"))?;

    match tokio::time::timeout(
        std::time::Duration::from_secs(COM_COMPLETION_TIMEOUT_SECS),
        rx,
    )
    .await
    {
        Ok(Ok(Ok(s))) => Ok(s),
        Ok(Ok(Err(e))) => Err(e),
        Ok(Err(_)) => Err("ExecuteScript completion channel dropped".into()),
        Err(_) => Err(format!(
            "ExecuteScript timed out (no completion in {COM_COMPLETION_TIMEOUT_SECS}s)"
        )
        .into()),
    }
}
