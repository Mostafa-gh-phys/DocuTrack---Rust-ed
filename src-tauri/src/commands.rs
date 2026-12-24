use crate::libgen::{download_libgen_into_vault, probe_mirrors, search_libgen};
use crate::models::{
    Annotation, AppUpdateInfo, AppUpdateInstallResult, BackupExportPayload, BackupSnapshotRecord,
    BookMetadata, CustomCloudSyncRequest, CustomCloudSyncResponse, DocumentTextChunk,
    DuplicateGroup, InspectedDocumentMeta, LibgenMirrorsResponse, LibgenSavedFile,
    LibgenSearchResponse, LocalAiProxyResponse, NativeAppInfo, PronunciationInfoResponse,
    ReadingGoal, ScanFolderReport, StudyCourse, WebTranslationResponse,
};
use crate::pdf_meta::inspect_document_bytes;
use crate::scanner::{
    compute_file_sha256, detect_supported_book_format, find_duplicate_groups,
    scan_folder_deduplicated,
};
use crate::storage::{now_ms, LibraryStore};
use crate::sync::run_custom_cloud_sync;
use crate::translate::{
    fetch_pronunciation_audio_base64, fetch_pronunciation_info, proxy_local_ai, translate_web,
};
use crate::updater::{
    check_for_updates, current_channel, current_edition, current_semver, default_github_repo,
    download_and_install_update, is_running_in_appimage,
};
use crate::watcher::FolderWatcherState;
use reqwest::Client;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, State};

pub struct AppState {
    pub store: Arc<LibraryStore>,
    pub http: Client,
    pub watcher: FolderWatcherState,
}

#[tauri::command]
pub fn get_native_app_info(state: State<'_, AppState>) -> NativeAppInfo {
    let (book_count, annotation_count, course_count) = state.store.counts();
    NativeAppInfo {
        name: "DocuTrack".to_string(),
        version: current_semver().to_string(),
        edition: current_edition().to_string(),
        release_channel: current_channel().to_string(),
        github_repo: default_github_repo().to_string(),
        runtime: "Rust + Tauri 2.0".to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        data_dir: state.store.data_dir.to_string_lossy().to_string(),
        vault_dir: state.store.vault_dir.to_string_lossy().to_string(),
        db_path: state.store.db_path.to_string_lossy().to_string(),
        book_count,
        annotation_count,
        course_count,
        fts_enabled: state.store.fts_enabled,
        watched_folder: state.watcher.current_folder(),
        running_in_appimage: is_running_in_appimage(),
    }
}

#[tauri::command]
pub fn list_books(state: State<'_, AppState>) -> Result<Vec<BookMetadata>, String> {
    state.store.list_books()
}

#[tauri::command]
pub fn upsert_book(state: State<'_, AppState>, book: BookMetadata) -> Result<(), String> {
    state.store.upsert_book(&book)
}

#[tauri::command]
pub fn delete_book(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.store.delete_book(&id)
}

#[tauri::command]
pub fn read_book_binary(
    state: State<'_, AppState>,
    id: String,
    format: String,
) -> Result<Vec<u8>, String> {
    state.store.read_book_bytes(&id, &format)
}

#[tauri::command]
pub fn write_book_binary(
    state: State<'_, AppState>,
    id: String,
    format: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let path = state.store.write_book_bytes(&id, &format, &bytes)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn list_annotations(
    state: State<'_, AppState>,
    book_id: Option<String>,
) -> Result<Vec<Annotation>, String> {
    state.store.list_annotations(book_id.as_deref())
}

#[tauri::command]
pub fn upsert_annotation(state: State<'_, AppState>, annotation: Annotation) -> Result<(), String> {
    state.store.upsert_annotation(&annotation)
}

#[tauri::command]
pub fn delete_annotation(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.store.delete_annotation(&id)
}

#[tauri::command]
pub fn list_courses(
    state: State<'_, AppState>,
    book_id: Option<String>,
) -> Result<Vec<StudyCourse>, String> {
    state.store.list_courses(book_id.as_deref())
}

#[tauri::command]
pub fn upsert_course(state: State<'_, AppState>, course: StudyCourse) -> Result<(), String> {
    state.store.upsert_course(&course)
}

#[tauri::command]
pub fn delete_course(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.store.delete_course(&id)
}

#[tauri::command]
pub fn get_reading_goal(state: State<'_, AppState>) -> Result<Option<ReadingGoal>, String> {
    state.store.get_reading_goal()
}

#[tauri::command]
pub fn save_reading_goal(state: State<'_, AppState>, goal: ReadingGoal) -> Result<(), String> {
    state.store.save_reading_goal(&goal)
}

#[tauri::command]
pub fn save_text_chunks(
    state: State<'_, AppState>,
    chunks: Vec<DocumentTextChunk>,
) -> Result<(), String> {
    state.store.save_text_chunks(&chunks)
}

#[tauri::command]
pub fn search_text_chunks(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<DocumentTextChunk>, String> {
    state.store.search_text_chunks(&query, limit.unwrap_or(50))
}

#[tauri::command]
pub fn get_preferences(state: State<'_, AppState>) -> Result<Option<serde_json::Value>, String> {
    state.store.get_kv("preferences")
}

#[tauri::command]
pub fn save_preferences(
    state: State<'_, AppState>,
    preferences: serde_json::Value,
) -> Result<(), String> {
    state.store.set_kv("preferences", &preferences)
}

#[tauri::command]
pub fn export_backup(state: State<'_, AppState>) -> Result<BackupExportPayload, String> {
    state.store.export_backup()
}

#[tauri::command]
pub fn import_backup(
    state: State<'_, AppState>,
    payload: BackupExportPayload,
) -> Result<serde_json::Value, String> {
    let (books, annotations) = state.store.import_backup(&payload)?;
    Ok(serde_json::json!({
        "booksImported": books,
        "annotationsImported": annotations
    }))
}

#[tauri::command]
pub fn list_backup_snapshots(
    state: State<'_, AppState>,
) -> Result<Vec<BackupSnapshotRecord>, String> {
    state.store.list_backup_snapshots()
}

#[tauri::command]
pub fn save_backup_snapshot(
    state: State<'_, AppState>,
    trigger: String,
    destination: String,
    archive_json: String,
    book_count: usize,
    annotation_count: usize,
    course_count: usize,
) -> Result<BackupSnapshotRecord, String> {
    state.store.save_backup_snapshot(
        &trigger,
        &destination,
        &archive_json,
        book_count,
        annotation_count,
        course_count,
    )
}

#[tauri::command]
pub fn get_backup_snapshot_archive(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<String>, String> {
    state.store.get_backup_snapshot_archive(&id)
}

#[tauri::command]
pub fn scan_watched_folder(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<ScanFolderReport, String> {
    let books = state.store.list_books()?;
    scan_folder_deduplicated(Path::new(&folder_path), &books)
}

#[tauri::command]
pub fn start_folder_watch(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<String, String> {
    let started = state.watcher.start(app, Path::new(&folder_path))?;
    let _ = state.store.set_kv("watched_folder", &serde_json::json!(started));
    Ok(started)
}

#[tauri::command]
pub fn stop_folder_watch(state: State<'_, AppState>) -> Result<(), String> {
    state.watcher.stop();
    let _ = state.store.set_kv("watched_folder", &serde_json::Value::Null);
    Ok(())
}

#[tauri::command]
pub fn import_disk_file(
    state: State<'_, AppState>,
    file_path: String,
    folder_path: Option<String>,
) -> Result<BookMetadata, String> {
    let path = PathBuf::from(&file_path);
    if !path.exists() || !path.is_file() {
        return Err("Source file does not exist.".to_string());
    }
    let format = detect_supported_book_format(&path)
        .ok_or_else(|| "Unsupported document format. Supported: PDF, EPUB, DjVu.".to_string())?;
    let content_hash = compute_file_sha256(&path)?;
    let existing = state.store.list_books()?;
    if let Some(dup) = existing
        .iter()
        .find(|b| b.content_hash.as_deref() == Some(content_hash.as_str()))
    {
        return Ok(dup.clone());
    }

    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let meta = inspect_document_bytes(format, &bytes);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Untitled Document".to_string());
    let id = format!("disk_{}", &content_hash[..16]);
    state.store.copy_file_into_vault(&path, &id, format)?;
    let ts = now_ms();

    let book = BookMetadata {
        id,
        owner_id: "local".to_string(),
        title: meta.title.unwrap_or(stem),
        author: meta.author.unwrap_or_else(|| "Unknown Author".to_string()),
        format: format.to_string(),
        folder_path: folder_path.unwrap_or_else(|| "/Imported".to_string()),
        file_size: bytes.len() as u64,
        page_count: meta.page_count_hint.unwrap_or(1).max(1),
        current_page: 1,
        progress: 0,
        is_favorite: false,
        offline_pinned: true,
        tags: vec!["disk-import".to_string()],
        cover_url: None,
        excerpt: None,
        language: meta.language,
        content_hash: Some(content_hash),
        disk_rel_path: path.file_name().map(|s| s.to_string_lossy().to_string()),
        added_at: ts,
        last_opened_at: Some(ts),
        updated_at_ms: ts,
    };
    state.store.upsert_book(&book)?;
    Ok(book)
}

#[tauri::command]
pub fn find_duplicates(state: State<'_, AppState>) -> Result<Vec<DuplicateGroup>, String> {
    let books = state.store.list_books()?;
    Ok(find_duplicate_groups(&books))
}

#[tauri::command]
pub fn inspect_document(format: String, bytes: Vec<u8>) -> InspectedDocumentMeta {
    inspect_document_bytes(&format, &bytes)
}

#[tauri::command]
pub async fn libgen_probe_mirrors(
    state: State<'_, AppState>,
    custom_mirror: Option<String>,
) -> Result<LibgenMirrorsResponse, String> {
    probe_mirrors(&state.http, custom_mirror).await
}

#[tauri::command]
pub async fn libgen_search(
    state: State<'_, AppState>,
    query: String,
    mirror: Option<String>,
    open_mirrors: Option<Vec<String>>,
    column: Option<String>,
    topic: Option<String>,
    limit: Option<usize>,
) -> Result<LibgenSearchResponse, String> {
    search_libgen(&state.http, query, mirror, open_mirrors, column, topic, limit).await
}

#[tauri::command]
pub async fn libgen_download(
    state: State<'_, AppState>,
    md5: String,
    download_page_url: String,
    mirror_origin: Option<String>,
    title: Option<String>,
    author: Option<String>,
    extension: Option<String>,
    import_to_library: Option<bool>,
) -> Result<LibgenSavedFile, String> {
    download_libgen_into_vault(
        &state.http,
        &state.store,
        md5,
        download_page_url,
        mirror_origin,
        title,
        author,
        extension,
        import_to_library.unwrap_or(true),
    )
    .await
}

#[tauri::command]
pub async fn web_translate(
    state: State<'_, AppState>,
    text: String,
    source_code: Option<String>,
    target_code: Option<String>,
) -> Result<WebTranslationResponse, String> {
    Ok(translate_web(&state.http, text, source_code, target_code).await)
}

#[tauri::command]
pub async fn pronunciation_info(
    state: State<'_, AppState>,
    text: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<PronunciationInfoResponse, String> {
    fetch_pronunciation_info(&state.http, text, source_lang, target_lang).await
}

#[tauri::command]
pub async fn pronunciation_audio(
    state: State<'_, AppState>,
    text: String,
    target_lang: Option<String>,
) -> Result<String, String> {
    fetch_pronunciation_audio_base64(&state.http, text, target_lang).await
}

#[tauri::command]
pub async fn local_ai_proxy(
    state: State<'_, AppState>,
    target_url: String,
    method: Option<String>,
    bearer_token: Option<String>,
    body: Option<serde_json::Value>,
) -> Result<LocalAiProxyResponse, String> {
    proxy_local_ai(&state.http, target_url, method, bearer_token, body).await
}

#[tauri::command]
pub async fn custom_cloud_sync(
    state: State<'_, AppState>,
    request: CustomCloudSyncRequest,
) -> Result<CustomCloudSyncResponse, String> {
    run_custom_cloud_sync(&state.http, request).await
}

#[tauri::command]
pub async fn check_app_update(
    state: State<'_, AppState>,
    repo_override: Option<String>,
) -> Result<AppUpdateInfo, String> {
    check_for_updates(&state.http, repo_override.as_deref()).await
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, AppState>,
    download_url: String,
    expected_sha256: Option<String>,
) -> Result<AppUpdateInstallResult, String> {
    download_and_install_update(&state.http, &app, &download_url, expected_sha256.as_deref()).await
}
