//! App-wide operation state: cancellation token, pause flag, and the
//! pause-wakeup notification.
//!
//! Holds the single in-flight operation's CancellationToken and the persisted
//! pause flag.

use std::sync::Arc;

use tokio::sync::{Mutex, Notify};
use tokio_util::sync::CancellationToken;

use crate::services::preferences;

/// App state managed by Tauri (injected via `app.manage`).
///
/// One operation may be in flight at a time. The `current_token` is replaced
/// on each new operation; `cancel_check` cancels it. The pause flag is
/// persisted to disk and read at startup.
pub struct AppState {
    /// The current operation's cancellation token, if any.
    current_token: Mutex<Option<CancellationToken>>,
    /// Pause flag — persisted across runs.
    paused: Mutex<bool>,
    /// Woken when the user resumes a paused operation.
    resume_notify: Arc<Notify>,
}

impl AppState {
    /// Load initial state: the persisted paused flag is read from the
    /// preferences file, but at boot no operation is in flight, so a
    /// persisted `true` is meaningless — reset it to false so a fresh
    /// launch never inherits a stale pause.
    pub async fn new(app_data_dir: std::path::PathBuf) -> Self {
        let persisted = preferences::read_paused(&app_data_dir)
            .await
            .unwrap_or(false);
        let paused = false;
        if persisted {
            // Best-effort: keep the file in sync so get_paused on the
            // renderer side also sees unpaused.
            let _ = preferences::write_paused(&app_data_dir, false).await;
        }
        AppState {
            current_token: Mutex::new(None),
            paused: Mutex::new(paused),
            resume_notify: Arc::new(Notify::new()),
        }
    }

    /// Start a new operation: replace any existing token with a fresh one and
    /// return it. (The previous operation, if running, is left to finish on
    /// its own — cancellation is explicit via `cancel_check`.)
    pub async fn begin_operation(&self) -> CancellationToken {
        let token = CancellationToken::new();
        let mut current = self.current_token.lock().await;
        *current = Some(token.clone());
        token
    }

    /// Cancel the current operation, if any.
    pub async fn cancel_current(&self) {
        if let Some(token) = self.current_token.lock().await.take() {
            token.cancel();
        }
    }

    /// Set the pause flag, persist it, and wake any paused waiters on resume.
    pub async fn set_paused(&self, app_data_dir: &std::path::Path, paused: bool) -> bool {
        *self.paused.lock().await = paused;
        // Persist best-effort — a write failure doesn't change the in-memory flag.
        let _ = preferences::write_paused(app_data_dir, paused).await;
        if !paused {
            self.resume_notify.notify_waiters();
        }
        paused
    }

    /// Read the current pause flag.
    pub async fn is_paused(&self) -> bool {
        *self.paused.lock().await
    }

    /// The pause-wakeup notifier (shared with the engine's wait_for_resume).
    pub fn resume_notify(&self) -> Arc<Notify> {
        self.resume_notify.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn new_unpauses_regardless_of_persisted_value() {
        let tmp = tempfile::tempdir().unwrap();
        // Persist true (e.g. app was force-killed mid-pause), then boot.
        preferences::write_paused(tmp.path(), true).await.unwrap();
        let state = AppState::new(tmp.path().to_path_buf()).await;
        assert_eq!(state.is_paused().await, false);
        // File should also be reset so the renderer's get_paused sees false.
        assert_eq!(preferences::read_paused(tmp.path()).await.unwrap(), false);
    }

    #[tokio::test]
    async fn new_starts_unpaused_on_first_run() {
        let tmp = tempfile::tempdir().unwrap();
        // No preferences file exists yet.
        let state = AppState::new(tmp.path().to_path_buf()).await;
        assert_eq!(state.is_paused().await, false);
    }
}
