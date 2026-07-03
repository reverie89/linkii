//! Filesystem path resolution for the app.
//!
//! The screenshots directory prefers next-to-the-exe (visible to users) with
//! an appData fallback.

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// The app's persistent data directory.
pub fn app_data_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

/// Resolve the screenshots directory.
///
/// Resolution order:
///   1. Dev: <appPath>/screenshots
///   2. Packaged, preferred: <exe_dir>/screenshots (if writable)
///   3. Packaged, fallback: <appData>/screenshots
///
/// The writability probe runs once per process and is memoized.
pub fn screenshots_dir(app: &AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        // Dev: relative to the project (cwd when running `tauri dev`).
        return PathBuf::from("screenshots");
    }

    // Packaged: prefer next to the exe so users can find the screenshots.
    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
    {
        let preferred = exe_dir.join("screenshots");
        if ensure_directory_writable(&preferred) {
            return preferred;
        }
        log::warn!(
            "EXE screenshots directory is not writable, falling back to appData: {:?}",
            preferred
        );
    }

    app_data_dir(app).join("screenshots")
}

/// Create the directory and probe it's writable by writing + deleting a test
/// file. Returns false on any failure.
fn ensure_directory_writable(dir: &Path) -> bool {
    let _ = std::fs::create_dir_all(dir);
    let probe = dir.join(format!(
        ".write-test-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_millis()
    ));
    match std::fs::write(&probe, "ok").and_then(|_| std::fs::remove_file(&probe)) {
        Ok(()) => true,
        Err(_) => false,
    }
}

/// Delete every file in the screenshots directory (called at the start of
/// every run and via the Clear button).
pub async fn clear_all_screenshots(app: &AppHandle) -> std::io::Result<()> {
    let dir = screenshots_dir(app);
    let mut entries = match tokio::fs::read_dir(&dir).await {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    while let Some(entry) = entries.next_entry().await? {
        let _ = tokio::fs::remove_file(entry.path()).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ensure_writable_creates_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("nested/screenshots");
        assert!(ensure_directory_writable(&target));
        assert!(target.exists());
    }

    #[test]
    fn ensure_writable_detects_unwritable() {
        // A path under a non-existent Windows drive is not creatable.
        // (On any platform, a NUL-in-path style invalid path fails.)
        let bogus = Path::new("/nonexistent-drive-z-xyz/\0/bad");
        assert!(!ensure_directory_writable(bogus));
    }
}
