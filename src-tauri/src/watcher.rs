use crate::models::FolderWatchEvent;
use crate::scanner::detect_supported_book_format;
use crate::storage::now_ms;
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

pub struct FolderWatcherState {
    watcher: Mutex<Option<RecommendedWatcher>>,
    watched_root: Mutex<Option<PathBuf>>,
}

impl Default for FolderWatcherState {
    fn default() -> Self {
        Self {
            watcher: Mutex::new(None),
            watched_root: Mutex::new(None),
        }
    }
}

impl FolderWatcherState {
    pub fn current_folder(&self) -> Option<String> {
        self.watched_root
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.to_string_lossy().to_string()))
    }

    pub fn stop(&self) {
        if let Ok(mut w) = self.watcher.lock() {
            *w = None;
        }
        if let Ok(mut r) = self.watched_root.lock() {
            *r = None;
        }
    }

    pub fn start(&self, app: AppHandle, folder_path: &Path) -> Result<String, String> {
        if !folder_path.exists() || !folder_path.is_dir() {
            return Err("Folder to watch does not exist or is not a directory.".to_string());
        }

        let canonical = folder_path
            .canonicalize()
            .unwrap_or_else(|_| folder_path.to_path_buf());
        let root_string = canonical.to_string_lossy().to_string();
        let emit_root = root_string.clone();

        let mut watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| {
                if let Ok(event) = res {
                    let book_paths: Vec<String> = event
                        .paths
                        .into_iter()
                        .filter(|p| detect_supported_book_format(p).is_some())
                        .map(|p| p.to_string_lossy().to_string())
                        .collect();
                    if book_paths.is_empty() {
                        return;
                    }
                    let payload = FolderWatchEvent {
                        root_path: emit_root.clone(),
                        event_kind: format!("{:?}", event.kind),
                        paths: book_paths,
                        timestamp_ms: now_ms(),
                    };
                    let _ = app.emit("docutrack://watched-folder-event", payload);
                }
            },
            Config::default(),
        )
        .map_err(|e| format!("Failed initializing native file watcher: {e}"))?;

        watcher
            .watch(&canonical, RecursiveMode::Recursive)
            .map_err(|e| format!("Failed watching folder: {e}"))?;

        if let Ok(mut w) = self.watcher.lock() {
            *w = Some(watcher);
        }
        if let Ok(mut r) = self.watched_root.lock() {
            *r = Some(canonical);
        }

        Ok(root_string)
    }
}
