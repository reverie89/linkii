//! Stub screenshot engine for platforms without a native capture impl yet
//! (e.g. macOS, iOS, Android, BSDs). Returns an honest error rather than
//! pretending to succeed. The trait boundary means a real impl can be dropped
//! in later without touching the rest of the app.

use async_trait::async_trait;
use tokio_util::sync::CancellationToken;

use super::{CaptureOutcome, ScreenshotEngine};
use crate::types::ElementType;

pub struct StubEngine;

#[async_trait]
impl ScreenshotEngine for StubEngine {
    async fn capture(
        &self,
        _page_url: &str,
        _filename: &str,
        _broken_link_url: Option<&str>,
        _element_type: Option<ElementType>,
        _screenshots_dir: &std::path::PathBuf,
        _token: CancellationToken,
    ) -> Result<CaptureOutcome, String> {
        Err("Screenshot capture is not implemented on this platform yet.".into())
    }
}
