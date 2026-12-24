pub mod commands;
pub mod libgen;
pub mod models;
pub mod pdf_meta;
pub mod scanner;
pub mod security;
pub mod storage;
pub mod sync;
pub mod translate;
pub mod updater;
pub mod watcher;

use commands::AppState;
use reqwest::redirect::Policy;
use reqwest::Client;
use std::sync::Arc;
use storage::LibraryStore;
use tauri::Manager;
use watcher::FolderWatcherState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve OS app data directory");

            let store = Arc::new(
                LibraryStore::open(data_dir)
                    .expect("failed to initialize DocuTrack SQLite database"),
            );

            // Disable automatic redirects so every redirect hop passes SSRF checks.
            let http = Client::builder()
                .redirect(Policy::none())
                .pool_max_idle_per_host(6)
                .build()
                .expect("failed to initialize native HTTP client");

            let watcher = FolderWatcherState::default();
            if let Ok(Some(val)) = store.get_kv("watched_folder") {
                if let Some(folder_str) = val.as_str() {
                    let path = std::path::Path::new(folder_str);
                    if path.is_dir() {
                        let _ = watcher.start(app.handle().clone(), path);
                    }
                }
            }

            app.manage(AppState {
                store,
                http,
                watcher,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_native_app_info,
            commands::list_books,
            commands::upsert_book,
            commands::delete_book,
            commands::read_book_binary,
            commands::write_book_binary,
            commands::list_annotations,
            commands::upsert_annotation,
            commands::delete_annotation,
            commands::list_courses,
            commands::upsert_course,
            commands::delete_course,
            commands::get_reading_goal,
            commands::save_reading_goal,
            commands::save_text_chunks,
            commands::search_text_chunks,
            commands::get_preferences,
            commands::save_preferences,
            commands::export_backup,
            commands::import_backup,
            commands::list_backup_snapshots,
            commands::save_backup_snapshot,
            commands::get_backup_snapshot_archive,
            commands::scan_watched_folder,
            commands::start_folder_watch,
            commands::stop_folder_watch,
            commands::import_disk_file,
            commands::find_duplicates,
            commands::inspect_document,
            commands::libgen_probe_mirrors,
            commands::libgen_search,
            commands::libgen_download,
            commands::web_translate,
            commands::pronunciation_info,
            commands::pronunciation_audio,
            commands::local_ai_proxy,
            commands::custom_cloud_sync,
            commands::check_app_update,
            commands::install_app_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DocuTrack Rust + Tauri 2.0 application");
}
