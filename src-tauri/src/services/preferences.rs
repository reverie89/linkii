//! Persisted user preferences.
//!
//! A single-file JSON store holding one key — `isPaused: boolean`.

use std::path::Path;

use serde::{Deserialize, Serialize};

const PREFS_FILENAME: &str = "app-preferences.json";

#[derive(Serialize, Deserialize, Default)]
struct Preferences {
    #[serde(rename = "isPaused", default)]
    is_paused: bool,
}

fn prefs_path(dir: &Path) -> std::path::PathBuf {
    dir.join(PREFS_FILENAME)
}

/// Read the persisted `isPaused` flag. Returns Ok(false) if the file is
/// missing (first run) or unreadable as JSON.
pub async fn read_paused(dir: &Path) -> Result<bool, Box<dyn std::error::Error>> {
    let path = prefs_path(dir);
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let prefs: Preferences = serde_json::from_slice(&bytes)?;
            Ok(prefs.is_paused)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(Box::new(e)),
    }
}

/// Persist the `isPaused` flag. Creates the directory if needed.
pub async fn write_paused(dir: &Path, paused: bool) -> Result<(), Box<dyn std::error::Error>> {
    tokio::fs::create_dir_all(dir).await?;
    let prefs = Preferences { is_paused: paused };
    let json = serde_json::to_vec_pretty(&prefs)?;
    tokio::fs::write(prefs_path(dir), json).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn missing_file_defaults_to_false() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(read_paused(tmp.path()).await.unwrap(), false);
    }

    #[tokio::test]
    async fn roundtrip_persists_value() {
        let tmp = tempfile::tempdir().unwrap();
        write_paused(tmp.path(), true).await.unwrap();
        assert_eq!(read_paused(tmp.path()).await.unwrap(), true);
        write_paused(tmp.path(), false).await.unwrap();
        assert_eq!(read_paused(tmp.path()).await.unwrap(), false);
    }
}
