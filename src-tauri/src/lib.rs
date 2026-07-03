mod browser_profiles;
mod commands;
mod config;
mod paths;
mod screenshot;
mod services;
mod state;
mod types;

use commands::*;
use state::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Log plugin (dev only). Writes to stdout AND a file so screenshot
            // capture logs can be collected for debugging.
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .targets([
                            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                                file_name: Some("linkii.log".to_string()),
                            }),
                        ])
                        .build(),
                )?;
            }

            // Load app state: the persisted pause flag is read from appDataDir
            // at startup (synchronously spawned — app.manage needs the value).
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let state = tauri::async_runtime::block_on(AppState::new(app_data_dir));
            app.manage(state);

            // Force the dark window theme, and open DevTools in debug builds.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_theme(Some(tauri::Theme::Dark));
                #[cfg(debug_assertions)]
                {
                    window.open_devtools();
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            check_urls,
            crawl_site,
            cancel_check,
            set_paused,
            get_paused,
            export_results,
            get_screenshot,
            open_screenshots_folder,
            delete_screenshots,
            retry_screenshot,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
