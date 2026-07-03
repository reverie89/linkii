//! Progressive-screenshot orchestration: wraps the engine's `on_result`
//! callback so each result gets a sequential number, an initial emit, and
//! (for broken/warning links) a screenshot capture of the page that hosts
//! the broken link, with the link annotated as an in-page overlay.
//!
//! Extracted from `commands.rs` so command handlers stay thin and the
//! screenshot lifecycle has a single home (CLAUDE.md §SOLID: one
//! responsibility per file).

use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::config::SCREENSHOT_CONCURRENCY;
use crate::screenshot::CaptureOutcome;
use crate::services::link_checker::CheckCallbacks;
use crate::services::rate_limit::select_acquire;
use crate::types::{ElementType, LinkCheckResult, LinkCheckStep, ScreenshotRetryResult, StepUpdate};

/// Wrap `inner`'s `on_result` so each result gets:
///   1. an sn (sequential number, assigned from `sn_counter` if unset),
///   2. an initial check-result emit with `currentStep = HTTP_COMPLETE`,
///   3. (for broken/warning links) a screenshot capture of the page that hosts
///      the broken link, with the link annotated as an in-page overlay.
///
/// The capture runs in a spawned task gated by a per-operation semaphore
/// (`SCREENSHOT_CONCURRENCY` permits). Cancellation aborts captures quietly.
/// The other three callbacks (progress, step-update, wait_for_resume) pass
/// through unchanged.
///
/// Each spawned capture task's `JoinHandle` is pushed into `capture_handles`.
/// The command layer drains this before returning `Ok(())`, so the renderer's
/// event listeners are still attached when each capture emits its final
/// `check-result` (carrying `screenshot_path`). Without this drain, a capture
/// queued behind the semaphore would finish *after* the command resolves, after
/// the renderer has unsubscribed — the file lands on disk but the
/// screenshot-path event is dropped, leaving the row stuck in "Capturing
/// screenshot…" and the CSV cell blank.
pub fn wrap_with_sn_and_screenshot(
    inner: &CheckCallbacks,
    app: &AppHandle,
    sn_counter: &Arc<tokio::sync::Mutex<u32>>,
    token: &CancellationToken,
    capture_handles: &Arc<Mutex<Vec<JoinHandle<()>>>>,
) -> CheckCallbacks {
    let app = app.clone();
    let sn_counter = sn_counter.clone();
    let token = token.clone();
    let capture_handles = capture_handles.clone();

    // One semaphore per operation, shared across every spawned capture task.
    // Each capture spawns a hidden WebView2 window (a heavyweight OS resource);
    // without a cap, a crawl surfacing many broken links floods the browser
    // process. See SCREENSHOT_CONCURRENCY doc comment for the tuning rationale.
    let capture_semaphore = Arc::new(Semaphore::new(SCREENSHOT_CONCURRENCY));

    let on_result = Arc::new(move |mut result: LinkCheckResult| {
        let app = app.clone();
        let sn_counter = sn_counter.clone();
        let token = token.clone();
        let capture_semaphore = capture_semaphore.clone();

        let handle = tokio::spawn(async move {
            assign_sn(&sn_counter, &mut result).await;

            let needs_screenshot =
                result.error_category.is_broken() || result.error_category.is_warning();
            result.current_step = if needs_screenshot {
                Some(LinkCheckStep::HttpComplete)
            } else {
                Some(LinkCheckStep::Complete)
            };

            // Initial emit.
            let _ = app.emit("check-result", result.clone());

            if !needs_screenshot {
                return;
            }

            // SCREENSHOT_START.
            let _ = app.emit(
                "check-step-update",
                build_screenshot_step(&result, LinkCheckStep::ScreenshotStart),
            );

            capture_for_result(&app, &mut result, &capture_semaphore, &token).await;

            // If neither a path nor an error was recorded, record an honest
            // "nothing happened" error so the renderer shows the right state.
            if result.screenshot_path.is_none() && result.screenshot_capture_error.is_none() {
                let referrer = result.found_on_page.as_deref();
                result.screenshot_capture_error = Some(if referrer.is_none() {
                    "No source page for this link — cannot take a screenshot.".into()
                } else {
                    "Screenshot capture did not complete.".into()
                });
            }

            let _ = app.emit(
                "check-step-update",
                build_screenshot_step(&result, LinkCheckStep::ScreenshotComplete),
            );

            result.current_step = Some(LinkCheckStep::Complete);
            let _ = app.emit("check-result", result);
        });

        // Track the handle so the command layer can drain it before returning
        // — guaranteeing the renderer's listeners are still attached when the
        // capture's final check-result (with screenshot_path) is emitted.
        // A std Mutex is fine: held only for the push, never across an await.
        if let Ok(mut handles) = capture_handles.lock() {
            handles.push(handle);
        }
    });

    CheckCallbacks {
        on_progress: inner.on_progress.clone(),
        on_result,
        on_step_update: inner.on_step_update.clone(),
        wait_for_resume: inner.wait_for_resume.clone(),
    }
}

/// Assign a sequential number to `result.sn` if it isn't already set.
async fn assign_sn(sn_counter: &Arc<tokio::sync::Mutex<u32>>, result: &mut LinkCheckResult) {
    if result.sn.is_some() {
        return;
    }
    let mut sn = sn_counter.lock().await;
    *sn += 1;
    result.sn = Some(*sn);
}

/// Capture the page where the broken link lives (`found_on_page`) and annotate
/// the link on it.
///
/// `found_on_page` is the single source of truth — both Check URLs and Check
/// Website populate it, since a "broken link" only exists in the context of a
/// page that links to it. There is no fallback to the broken URL itself: a page
/// never links to itself usefully, and a plain screenshot of the broken
/// destination would show the user nothing about where the broken link *is*.
/// If the referrer can't be captured or the link can't be located on it, that
/// surfaces honestly as `screenshot_capture_error`.
async fn capture_for_result(
    app: &AppHandle,
    result: &mut LinkCheckResult,
    capture_semaphore: &Arc<Semaphore>,
    token: &CancellationToken,
) {
    // Acquire a screenshot-concurrency permit before capture. Released
    // automatically when `_permit` drops. If cancelled while queued,
    // abort quietly (cancellation is intentional).
    let Some(_permit) = select_acquire(capture_semaphore, token).await else {
        return;
    };

    if token.is_cancelled() {
        return;
    }

    let Some(page_to_shot) = result.found_on_page.clone() else {
        return;
    };

    let filename = result.sn.unwrap_or(0).to_string();
    match capture_single(
        app,
        &page_to_shot,
        &result.url,
        &filename,
        result.element_type,
        token.clone(),
    )
    .await
    {
        Ok(outcome) => apply_outcome(result, outcome),
        Err(e) => result.screenshot_capture_error = Some(format!("Failed on {page_to_shot}: {e}")),
    }
}

/// The shared capture primitive: drive the platform engine for a single page
/// and return its raw outcome. Owns engine + screenshots-dir resolution so both
/// the batch path (`capture_for_result`) and the per-item retry command
/// (`commands::retry_screenshot`) go through one code path (CLAUDE.md §DRY).
///
/// Callers translate the `Ok`/`Err` into the appropriate `LinkCheckResult`
/// fields themselves — the batch path keeps its semaphore/cancellation gating
/// and the retry path its standalone token, neither of which belong here.
pub async fn capture_single(
    app: &AppHandle,
    found_on_page: &str,
    broken_link_url: &str,
    filename: &str,
    element_type: Option<ElementType>,
    token: CancellationToken,
) -> Result<CaptureOutcome, String> {
    let screenshots_dir = crate::paths::screenshots_dir(app);
    let engine = crate::screenshot::create_engine(app);
    engine
        .capture(
            found_on_page,
            filename,
            Some(broken_link_url),
            element_type,
            &screenshots_dir,
            token,
        )
        .await
}

/// Fold a successful [`CaptureOutcome`] into a `LinkCheckResult`'s screenshot
/// fields. Called by the batch path (`capture_for_result`). The retry command
/// uses [`outcome_to_retry_result`] instead — same field set, different sink —
/// so the field-translation logic for an outcome lives in this module.
pub fn apply_outcome(result: &mut LinkCheckResult, outcome: CaptureOutcome) {
    let retry = outcome_to_retry_result(outcome, result.element_type);
    result.screenshot_path = retry.screenshot_path;
    result.screenshot_annotation_error = retry.screenshot_annotation_error;
    result.screenshot_capture_error = retry.screenshot_capture_error;
    result.target_element_html = retry.target_element_html;
    // element_type is already on the result (set at discovery time); the retry
    // result mirrors it back unchanged.
    // If the link wasn't located on the referrer (target_element_html is None),
    // the screenshot is a plain capture of the right page — still useful as
    // context, and we don't claim an annotation that didn't happen.
}

/// Translate a successful [`CaptureOutcome`] into the wire shape the retry
/// command returns. A successful capture carries no `screenshot_capture_error`,
/// so the field-translation for the success path has one home here.
/// `element_type` rides along from the original result so the retry outcome is
/// a drop-in replacement for the row's screenshot slice.
pub fn outcome_to_retry_result(
    outcome: CaptureOutcome,
    element_type: Option<ElementType>,
) -> ScreenshotRetryResult {
    ScreenshotRetryResult {
        screenshot_path: Some(outcome.output_path.to_string_lossy().into_owned()),
        screenshot_annotation_error: outcome.annotation_error,
        screenshot_capture_error: None,
        target_element_html: outcome.target_element_html,
        element_type,
    }
}

/// Build a screenshot-related StepUpdate carrying the result's identity fields.
fn build_screenshot_step(result: &LinkCheckResult, step: LinkCheckStep) -> StepUpdate {
    StepUpdate {
        url: result.url.clone(),
        checked_at: Some(result.checked_at.clone()),
        found_on_page: result.found_on_page.clone(),
        source_sitemap: result.source_sitemap.clone(),
        sn: result.sn,
        step,
        response_time: result.response_time,
        status: result.status,
        status_text: Some(result.status_text.clone()),
        error_category: Some(result.error_category),
        error_details: Some(result.error_details.clone()),
        screenshot_path: result.screenshot_path.clone(),
        screenshot_annotation_error: result.screenshot_annotation_error.clone(),
        screenshot_capture_error: result.screenshot_capture_error.clone(),
        target_element_html: result.target_element_html.clone(),
        element_type: result.element_type,
    }
}
