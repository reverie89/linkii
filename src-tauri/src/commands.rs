//! Tauri commands — the Rust side of the IPC contract.
//!
//! One `#[tauri::command]` per renderer→Rust channel (see
//! `src/renderer/src/lib/backend.ts`). Long-running operations (`check_urls`,
//! `crawl_site`) stream progress / result / step events back to the main
//! window via `app.emit`.

use std::sync::{Arc, Mutex};

use futures::future::BoxFuture;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::screenshot::orchestration::{
    capture_single, outcome_to_retry_result, wrap_with_sn_and_screenshot,
};
use crate::services::http_shared::build_http_client;
use crate::services::link_checker::CheckCallbacks;
// Alias to avoid colliding with the `crawl_site` command below.
use crate::services::site_crawler::check_links_on_pages;
use crate::services::site_crawler::crawl_site as run_crawl;
use crate::state::AppState;
use crate::types::{
    ElementType, ExportStatus, ExportStatusKind, LinkCheckResult, ScreenshotRetryResult, StepUpdate,
};

/// Build the callback bundle the engines call into. Each callback emits the
/// matching event to the main window. `wait_for_resume` blocks while paused.
fn make_callbacks(app: &AppHandle, _state: &AppState) -> CheckCallbacks {
    let app_for_events = app.clone();

    let on_progress = {
        let app = app_for_events.clone();
        Arc::new(move |p| {
            let _ = app.emit("check-progress", p);
        })
    };
    let on_result = {
        let app = app_for_events.clone();
        Arc::new(move |r: LinkCheckResult| {
            let _ = app.emit("check-result", r);
        })
    };
    let on_step_update = {
        let app = app_for_events.clone();
        Arc::new(move |s: StepUpdate| {
            let _ = app.emit("check-step-update", s);
        })
    };

    // wait_for_resume: loop on the pause flag, woken by the resume Notify.
    // Reads the flag from AppState each iteration via the app handle.
    let wait_for_resume: Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync> = {
        let app = app.clone();
        Arc::new(move || {
            let app = app.clone();
            Box::pin(async move {
                let state: State<AppState> = app.state();
                loop {
                    if !state.inner().is_paused().await {
                        return;
                    }
                    let notify = state.inner().resume_notify();
                    notify.notified().await;
                }
            })
        })
    };

    CheckCallbacks {
        on_progress,
        on_result,
        on_step_update,
        wait_for_resume,
    }
}

/// Await every spawned screenshot-capture task before the command resolves.
///
/// Each capture runs in a detached task (see `wrap_with_sn_and_screenshot`),
/// gated by a 4-permit semaphore and taking up to `SCREENSHOT_TIMEOUT_MS`.
/// The crawler's own join loop only awaits the HTTP-check tasks, so without
/// this drain the command returns while captures are still queued — and the
/// renderer, having unsubscribed on command resolve, drops their final
/// `check-result` (carrying `screenshot_path`). The file still lands on disk
/// but the row stays stuck in "Capturing screenshot…" and the CSV cell is blank.
///
/// On cancellation, capture tasks abort quickly (they check the token and
/// `select_acquire` returns `None`), so draining after a cancel returns fast.
async fn drain_capture_handles(handles: &Arc<Mutex<Vec<JoinHandle<()>>>>) {
    let pending: Vec<JoinHandle<()>> = match handles.lock() {
        Ok(mut guard) => std::mem::take(&mut *guard),
        // Poisoned only if a task panicked while holding it; we never hold it
        // across an await, so this is effectively unreachable. Skip drain.
        Err(_) => return,
    };
    for handle in pending {
        let _ = handle.await;
    }
}

/// Start a bulk URL check. Streams events until complete or cancelled.
/// Each entered URL is fetched as HTML and its links are checked (see
/// `check_links_on_pages`); the orchestrator below attaches screenshots.
#[tauri::command]
pub async fn check_urls(
    urls: Vec<String>,
    check_resources: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client = build_http_client();
    let callbacks = make_callbacks(&app, state.inner());
    let token = state.inner().begin_operation().await;

    // Clear any screenshots from a prior run.
    let _ = crate::paths::clear_all_screenshots(&app).await;

    let sn_counter = Arc::new(tokio::sync::Mutex::new(0u32));
    let capture_handles: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::new(Mutex::new(Vec::new()));
    let screenshot_callbacks =
        wrap_with_sn_and_screenshot(&callbacks, &app, &sn_counter, &token, &capture_handles);

    // Check URLs mode: each entered URL is fetched as HTML and its `<a href>`
    // links are checked, with found_on_page set to the page that contained
    // them. A "broken link" only exists in the context of a page that links
    // to it — so every checked result carries its source page, and the
    // screenshot layer annotates the link there. When `check_resources` is
    // set, non-anchor resources (images, scripts, stylesheets, …) are also
    // discovered and checked.
    check_links_on_pages(urls, check_resources, &client, &screenshot_callbacks, &token).await;

    // Wait for every screenshot capture to finish (or abort on cancel) before
    // resolving — otherwise the renderer unsubscribes and drops the final
    // screenshot-path events for late captures (see drain_capture_handles).
    drain_capture_handles(&capture_handles).await;

    Ok(())
}

/// Start a site crawl. Same streaming pattern as check_urls.
#[tauri::command]
pub async fn crawl_site(
    start_url: String,
    check_resources: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client = build_http_client();
    let callbacks = make_callbacks(&app, state.inner());
    let token = state.inner().begin_operation().await;

    let _ = crate::paths::clear_all_screenshots(&app).await;

    let sn_counter = Arc::new(tokio::sync::Mutex::new(0u32));
    let capture_handles: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::new(Mutex::new(Vec::new()));
    let screenshot_callbacks =
        wrap_with_sn_and_screenshot(&callbacks, &app, &sn_counter, &token, &capture_handles);

    run_crawl(start_url, check_resources, &client, &screenshot_callbacks, &token).await;

    // Wait for every screenshot capture to finish (or abort on cancel) before
    // resolving — see check_urls / drain_capture_handles for rationale.
    drain_capture_handles(&capture_handles).await;

    Ok(())
}

/// Cancel the in-flight operation (if any). Fire-and-forget from the renderer.
#[tauri::command]
pub async fn cancel_check(state: State<'_, AppState>) -> Result<(), String> {
    state.inner().cancel_current().await;
    Ok(())
}

/// Set the pause flag and persist it. Returns the persisted value.
#[tauri::command]
pub async fn set_paused(
    paused: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let dir = crate::paths::app_data_dir(&app);
    Ok(state.inner().set_paused(&dir, paused).await)
}

/// Read the persisted pause flag.
#[tauri::command]
pub async fn get_paused(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    // On startup the flag is loaded from disk into state; just return it.
    let _ = app;
    Ok(state.inner().is_paused().await)
}

/// Read a screenshot file and return it as a base64 data URL.
#[tauri::command]
pub async fn get_screenshot(file_path: String) -> Result<String, String> {
    let bytes = tokio::fs::read(&file_path)
        .await
        .map_err(|e| e.to_string())?;
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:image/jpeg;base64,{b64}"))
}

/// Open the screenshots folder in the OS file manager.
#[tauri::command]
pub async fn open_screenshots_folder(app: AppHandle) -> Result<(), String> {
    let dir = crate::paths::screenshots_dir(&app);
    // Ensure it exists so the file manager opens something.
    let _ = tokio::fs::create_dir_all(&dir).await;
    open::that(&dir).map_err(|e| e.to_string())
}

/// Delete a specific list of screenshot files. Used by per-mode Clear so that
/// clearing one tab's results leaves the other tab's screenshots on disk.
/// Missing files are silently ignored (the result array may already be stale).
#[tauri::command]
pub async fn delete_screenshots(files: Vec<String>) -> Result<(), String> {
    for f in files {
        let _ = tokio::fs::remove_file(std::path::Path::new(&f)).await;
    }
    Ok(())
}

/// Re-attempt screenshot capture for a single broken/warning link, invoked
/// from the details modal when the original capture failed. Returns the
/// outcome synchronously (not streamed) so the renderer can replace the row's
/// screenshot fields wholesale — clearing the stale `screenshotCaptureError`.
///
/// A capture failure is returned as `Ok(ScreenshotRetryResult { … error })`,
/// not an `Err`: the command itself only errors on programmer misuse (e.g. no
/// referrer, which can't be retried). This matches how the batch path treats a
/// failed capture as a normal result.
///
/// Uses a standalone `CancellationToken` (not the in-flight operation's) so a
/// retry is independent of any running check/crawl and has no concurrency cap
/// — a single user-initiated recapture is acceptable alongside a batch.
#[tauri::command]
pub async fn retry_screenshot(
    found_on_page: Option<String>,
    url: String,
    sn: Option<u32>,
    element_type: Option<ElementType>,
    app: AppHandle,
) -> Result<ScreenshotRetryResult, String> {
    // No referrer → no page to capture (a broken link only exists in the
    // context of a page that links to it). Surface honestly rather than
    // capturing the useless broken URL itself.
    let page_to_shot = match found_on_page.map(|s| s.trim().to_string()) {
        Some(s) if !s.is_empty() => s,
        _ => {
            return Ok(ScreenshotRetryResult {
                screenshot_path: None,
                screenshot_annotation_error: None,
                screenshot_capture_error: Some(
                    "No source page for this link — cannot take a screenshot.".into(),
                ),
                target_element_html: None,
                element_type,
            })
        }
    };

    // Preserve the original filename so the retry overwrites the (failed) file.
    let filename = sn.unwrap_or(0).to_string();
    let token = CancellationToken::new();

    match capture_single(&app, &page_to_shot, &url, &filename, element_type, token).await {
        Ok(outcome) => Ok(outcome_to_retry_result(outcome, element_type)),
        Err(e) => Ok(ScreenshotRetryResult {
            screenshot_path: None,
            screenshot_annotation_error: None,
            screenshot_capture_error: Some(format!("Failed on {page_to_shot}: {e}")),
            target_element_html: None,
            element_type,
        }),
    }
}

/// Export results to CSV. If no path is given, the save dialog is shown.
#[tauri::command]
pub async fn export_results(
    results: Vec<LinkCheckResult>,
    output_path: String,
    app: AppHandle,
) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

    let save_path = if output_path.is_empty() {
        // Show a save dialog; emit 'canceled' if the user backs out.
        let timestamp = chrono::Utc::now().timestamp_millis();
        let default_name = format!("linkii-{timestamp}.csv");
        let picked = app
            .dialog()
            .file()
            .set_file_name(&default_name)
            .add_filter("CSV", &["csv"])
            .blocking_save_file();
        match picked {
            Some(p) => p.into_path().map_err(|e| e.to_string())?,
            None => {
                let _ = app.emit(
                    "export-status",
                    ExportStatus {
                        status: ExportStatusKind::Canceled,
                        message: None,
                    },
                );
                return Ok(());
            }
        }
    } else {
        std::path::PathBuf::from(output_path)
    };

    match crate::services::export::export_to_csv(&results, &save_path).await {
        Ok(()) => {
            let _ = app.emit(
                "export-status",
                ExportStatus {
                    status: ExportStatusKind::Completed,
                    message: None,
                },
            );
            // Open the containing folder so the user can find the file.
            if let Some(parent) = save_path.parent() {
                let _ = open::that(parent);
            }
            Ok(())
        }
        Err(e) => {
            let _ = app.emit(
                "export-status",
                ExportStatus {
                    status: ExportStatusKind::Error,
                    message: Some(e.clone()),
                },
            );
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `drain_capture_handles` must await every queued handle and leave the
    /// vec empty — otherwise a future change could reintroduce the detached-
    /// capture race this drain exists to close (rows stuck in "Capturing
    /// screenshot…" because their final check-result was emitted after the
    /// command resolved and the renderer unsubscribed).
    #[tokio::test]
    async fn drain_capture_handles_awaits_all_and_clears() {
        let handles: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::new(Mutex::new(Vec::new()));

        // Spawn three tasks of varying cost and record their completion order
        // so we can assert drain actually awaited them (not just returned).
        let order = Arc::new(Mutex::new(Vec::<u32>::new()));
        for id in [3u32, 1, 2] {
            let order = order.clone();
            let handle = tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(id as u64 * 5)).await;
                order.lock().unwrap().push(id);
            });
            handles.lock().unwrap().push(handle);
        }

        drain_capture_handles(&handles).await;

        assert!(handles.lock().unwrap().is_empty(), "vec must be cleared");
        assert_eq!(
            order.lock().unwrap().as_slice(),
            &[1, 2, 3],
            "all tasks must have completed"
        );
    }

    /// Draining an empty vec is a no-op (the crawl/check paths always call it,
    /// including when no broken links were found and nothing was spawned).
    #[tokio::test]
    async fn drain_capture_handles_empty_is_noop() {
        let handles: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::new(Mutex::new(Vec::new()));
        drain_capture_handles(&handles).await;
        assert!(handles.lock().unwrap().is_empty());
    }

    /// A task that panics surfaces as a JoinError but must not poison the
    /// drain — the mutex only guards the Vec push/pop, never held across an
    /// await, so a panicked handle is just skipped and the rest still drain.
    #[tokio::test]
    async fn drain_capture_handles_tolerates_panicking_task() {
        let handles: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::new(Mutex::new(Vec::new()));

        let ok_ran = Arc::new(Mutex::new(false));
        let ok_ran_clone = ok_ran.clone();

        handles.lock().unwrap().push(tokio::spawn(async {
            panic!("boom");
        }));
        handles.lock().unwrap().push(tokio::spawn(async move {
            *ok_ran_clone.lock().unwrap() = true;
        }));

        // Must not propagate the panic and must drain both handles.
        drain_capture_handles(&handles).await;

        assert!(handles.lock().unwrap().is_empty());
        assert!(
            *ok_ran.lock().unwrap(),
            "healthy task after the panic must still run"
        );
    }
}
