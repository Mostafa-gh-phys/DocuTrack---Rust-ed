use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAppInfo {
    pub name: String,
    pub version: String,
    pub edition: String,
    pub release_channel: String,
    pub github_repo: String,
    pub runtime: String,
    pub os: String,
    pub arch: String,
    pub data_dir: String,
    pub vault_dir: String,
    pub db_path: String,
    pub book_count: usize,
    pub annotation_count: usize,
    pub course_count: usize,
    pub fts_enabled: bool,
    pub watched_folder: Option<String>,
    pub running_in_appimage: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookMetadata {
    pub id: String,
    pub owner_id: String,
    pub title: String,
    pub author: String,
    pub format: String,
    pub folder_path: String,
    pub file_size: u64,
    pub page_count: u32,
    pub current_page: u32,
    pub progress: u32,
    pub is_favorite: bool,
    pub offline_pinned: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disk_rel_path: Option<String>,
    pub added_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_opened_at: Option<i64>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub owner_id: String,
    pub book_id: String,
    pub page: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub quote: String,
    pub note: String,
    pub color: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rects: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ink_strokes: Option<Vec<String>>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseModule {
    pub module_number: u32,
    pub title: String,
    pub duration_minutes: u32,
    #[serde(default)]
    pub objectives: Vec<String>,
    pub lecture_notes: String,
    pub quiz_question: String,
    pub quiz_answer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyCourse {
    pub id: String,
    pub owner_id: String,
    pub book_id: String,
    pub title: String,
    pub summary: String,
    #[serde(default)]
    pub key_concepts: Vec<String>,
    #[serde(default)]
    pub modules: Vec<CourseModule>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingGoal {
    pub id: String,
    pub owner_id: String,
    pub daily_pages_target: u32,
    pub weekly_minutes_target: u32,
    pub yearly_books_target: u32,
    pub current_streak_days: u32,
    pub longest_streak_days: u32,
    pub total_pages_read: u32,
    pub total_minutes_read: u32,
    #[serde(default)]
    pub daily_history: Vec<String>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentTextChunk {
    pub book_id: String,
    pub book_title: String,
    pub page: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_title: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedDiskFile {
    pub full_path: String,
    pub rel_path: String,
    pub folder_path: String,
    pub file_name: String,
    pub format: String,
    pub file_size: u64,
    pub modified_ms: i64,
    pub content_hash: String,
    pub is_duplicate: bool,
    pub duplicate_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanFolderReport {
    pub root_path: String,
    pub total_files_seen: usize,
    pub supported_count: usize,
    pub new_files: Vec<ScannedDiskFile>,
    pub skipped_duplicates: usize,
    pub files: Vec<ScannedDiskFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub key: String,
    pub reason: String,
    pub books: Vec<BookMetadata>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedDocumentMeta {
    pub format: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    pub page_count_hint: Option<u32>,
    pub stripped_preamble_bytes: usize,
    pub valid_header: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderWatchEvent {
    pub root_path: String,
    pub event_kind: String,
    pub paths: Vec<String>,
    pub timestamp_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibgenMirrorCandidate {
    pub url: String,
    pub label: String,
    pub engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibgenMirrorStatus {
    pub url: String,
    pub label: String,
    pub engine: String,
    pub open: bool,
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_code: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibgenMirrorsResponse {
    pub mirrors: Vec<LibgenMirrorStatus>,
    pub best_mirror: Option<String>,
    pub discovered_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibgenBookResult {
    pub id: String,
    pub md5: String,
    pub title: String,
    pub authors: String,
    pub publisher: String,
    pub year: Option<i32>,
    pub pages: Option<u32>,
    pub language: String,
    pub size_label: String,
    pub size_bytes: u64,
    pub extension: String,
    pub mirror_origin: String,
    pub detail_url: String,
    pub download_page_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibgenSearchResponse {
    pub used_mirror: String,
    pub results: Vec<LibgenBookResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibgenSavedFile {
    pub file_name: String,
    pub saved_path: String,
    pub byte_length: u64,
    pub content_type: String,
    pub content_hash: String,
    pub imported_book: Option<BookMetadata>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebTranslationResponse {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub translated_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detected_language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_used: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VocabularyDefinition {
    pub part_of_speech: String,
    pub meaning: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub example: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PronunciationInfoResponse {
    pub text: String,
    pub language: String,
    pub detected_lang: String,
    pub phonetic: Option<String>,
    pub romanization: Option<String>,
    pub definitions: Vec<VocabularyDefinition>,
    pub synonyms: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiProxyResponse {
    pub status: u16,
    pub content_type: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCloudSyncRequest {
    pub action: String,
    pub provider: String,
    pub target_url: String,
    pub auth_type: String,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub archive: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCloudSyncResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub found: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archive: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uploaded_bytes: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSnapshotRecord {
    pub id: String,
    pub created_at_ms: i64,
    pub trigger: String,
    pub book_count: usize,
    pub annotation_count: usize,
    pub course_count: usize,
    pub size_bytes: usize,
    pub destination: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupExportPayload {
    pub app: String,
    pub schema_version: u32,
    pub exported_at_ms: i64,
    pub books: Vec<BookMetadata>,
    pub annotations: Vec<Annotation>,
    #[serde(default)]
    pub courses: Vec<StudyCourse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reading_goal: Option<ReadingGoal>,
    pub preferences: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub current_edition: String,
    pub release_channel: String,
    pub github_repo: String,
    pub update_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_edition: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_page_url: Option<String>,
    pub can_auto_install: bool,
    pub checked_at_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInstallResult {
    pub installed: bool,
    pub relaunched: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
}
