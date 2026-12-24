import type {
  Annotation,
  BackupSnapshotRecord,
  BookMetadata,
  DocumentTextChunk,
  ReadingGoal,
  StudyCourse,
} from '../types/library';
import type {LibgenMirrorStatus, LibgenTopic} from './libgenParser';

interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export interface NativeTauriAppInfo {
  name: string;
  version: string;
  edition: string;
  releaseChannel: string;
  githubRepo: string;
  runtime: string;
  os: string;
  arch: string;
  dataDir: string;
  vaultDir: string;
  dbPath: string;
  bookCount: number;
  annotationCount: number;
  courseCount: number;
  ftsEnabled: boolean;
  watchedFolder: string | null;
  runningInAppimage: boolean;
}

export interface AppUpdateInfo {
  currentVersion: string;
  currentEdition: string;
  releaseChannel: string;
  githubRepo: string;
  updateAvailable: boolean;
  latestVersion: string | null;
  latestEdition: string | null;
  releaseTag: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  downloadUrl: string | null;
  expectedSha256: string | null;
  releasePageUrl: string | null;
  canAutoInstall: boolean;
  checkedAtMs: number;
  message: string | null;
}

export interface AppUpdateInstallResult {
  installed: boolean;
  relaunched: boolean;
  message: string;
  savedPath: string | null;
}

export interface NativeScannedDiskFile {
  fullPath: string;
  relPath: string;
  folderPath: string;
  fileName: string;
  format: string;
  fileSize: number;
  modifiedMs: number;
  contentHash: string;
  isDuplicate: boolean;
  duplicateReason?: string | null;
}

export interface NativeScanFolderReport {
  rootPath: string;
  totalFilesSeen: number;
  supportedCount: number;
  newFiles: NativeScannedDiskFile[];
  skippedDuplicates: number;
  files: NativeScannedDiskFile[];
}

export interface NativeLibgenMirrorsResponse {
  mirrors: LibgenMirrorStatus[];
  bestMirror: string | null;
  discoveredCount: number;
}

export interface NativeLibgenSearchResponse {
  usedMirror: string;
  results: Array<{
    id: string;
    md5: string;
    title: string;
    authors: string;
    publisher: string;
    year: number | null;
    pages: number | null;
    language: string;
    sizeLabel: string;
    sizeBytes: number;
    extension: string;
    mirrorOrigin: string;
    detailUrl: string;
    downloadPageUrl: string;
    topic?: LibgenTopic;
  }>;
}

export interface NativeLibgenSavedFile {
  fileName: string;
  savedPath: string;
  byteLength: number;
  contentType: string;
  contentHash: string;
  importedBook: BookMetadata | null;
}

export interface NativeWebTranslationResponse {
  available: boolean;
  translatedText?: string;
  detectedLanguage?: string;
  providerUsed?: string;
  error?: string;
}

export interface NativePronunciationInfo {
  text: string;
  language: string;
  detectedLang: string;
  phonetic: string | null;
  romanization: string | null;
  definitions: Array<{
    partOfSpeech: string;
    meaning: string;
    example?: string;
  }>;
  synonyms: string[];
}

/**
 * Returns true when DocuTrack is running inside the native Rust + Tauri 2.0 desktop shell.
 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  );
}

export async function tauriInvoke<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const invoke = typeof window !== 'undefined' ? window.__TAURI_INTERNALS__?.invoke : undefined;
  if (typeof invoke !== 'function') {
    throw new Error(`Tauri runtime unavailable for command "${command}".`);
  }
  return await invoke<T>(command, args);
}

export const nativeTauriApi = {
  getAppInfo: () => tauriInvoke<NativeTauriAppInfo>('get_native_app_info'),
  listBooks: () => tauriInvoke<BookMetadata[]>('list_books'),
  upsertBook: (book: BookMetadata) => tauriInvoke<void>('upsert_book', {book}),
  deleteBook: (id: string) => tauriInvoke<void>('delete_book', {id}),
  readBookBinary: (id: string, format: string) =>
    tauriInvoke<number[]>('read_book_binary', {id, format}).then((arr) => new Uint8Array(arr).buffer),
  writeBookBinary: (id: string, format: string, buffer: ArrayBuffer) =>
    tauriInvoke<string>('write_book_binary', {
      id,
      format,
      bytes: Array.from(new Uint8Array(buffer)),
    }),
  listAnnotations: (bookId?: string) =>
    tauriInvoke<Annotation[]>('list_annotations', {bookId: bookId ?? null}),
  upsertAnnotation: (annotation: Annotation) =>
    tauriInvoke<void>('upsert_annotation', {annotation}),
  deleteAnnotation: (id: string) => tauriInvoke<void>('delete_annotation', {id}),
  listCourses: (bookId?: string) =>
    tauriInvoke<StudyCourse[]>('list_courses', {bookId: bookId ?? null}),
  upsertCourse: (course: StudyCourse) => tauriInvoke<void>('upsert_course', {course}),
  deleteCourse: (id: string) => tauriInvoke<void>('delete_course', {id}),
  getReadingGoal: () => tauriInvoke<ReadingGoal | null>('get_reading_goal'),
  saveReadingGoal: (goal: ReadingGoal) => tauriInvoke<void>('save_reading_goal', {goal}),
  saveTextChunks: (chunks: DocumentTextChunk[]) =>
    tauriInvoke<void>('save_text_chunks', {chunks}),
  searchTextChunks: (query: string, limit = 50) =>
    tauriInvoke<DocumentTextChunk[]>('search_text_chunks', {query, limit}),
  getPreferences: () => tauriInvoke<Record<string, unknown> | null>('get_preferences'),
  savePreferences: (preferences: Record<string, unknown>) =>
    tauriInvoke<void>('save_preferences', {preferences}),
  listBackupSnapshots: () => tauriInvoke<BackupSnapshotRecord[]>('list_backup_snapshots'),
  saveBackupSnapshot: (params: {
    trigger: string;
    destination: string;
    archiveJson: string;
    bookCount: number;
    annotationCount: number;
    courseCount: number;
  }) => tauriInvoke<BackupSnapshotRecord>('save_backup_snapshot', params),
  getBackupSnapshotArchive: (id: string) =>
    tauriInvoke<string | null>('get_backup_snapshot_archive', {id}),
  scanWatchedFolder: (folderPath: string) =>
    tauriInvoke<NativeScanFolderReport>('scan_watched_folder', {folderPath}),
  startFolderWatch: (folderPath: string) =>
    tauriInvoke<string>('start_folder_watch', {folderPath}),
  stopFolderWatch: () => tauriInvoke<void>('stop_folder_watch'),
  importDiskFile: (filePath: string, folderPath?: string) =>
    tauriInvoke<BookMetadata>('import_disk_file', {filePath, folderPath: folderPath ?? null}),
  findDuplicates: () =>
    tauriInvoke<Array<{key: string; reason: string; books: BookMetadata[]}>>('find_duplicates'),
  libgenProbeMirrors: (customMirror?: string) =>
    tauriInvoke<NativeLibgenMirrorsResponse>('libgen_probe_mirrors', {
      customMirror: customMirror ?? null,
    }),
  libgenSearch: (params: {
    query: string;
    mirror?: string;
    openMirrors?: string[];
    column?: string;
    topic?: LibgenTopic;
    limit?: number;
  }) => tauriInvoke<NativeLibgenSearchResponse>('libgen_search', params),
  libgenDownload: (params: {
    md5: string;
    downloadPageUrl: string;
    mirrorOrigin?: string;
    title?: string;
    author?: string;
    extension?: string;
    importToLibrary?: boolean;
  }) => tauriInvoke<NativeLibgenSavedFile>('libgen_download', params),
  webTranslate: (text: string, sourceCode?: string, targetCode?: string) =>
    tauriInvoke<NativeWebTranslationResponse>('web_translate', {
      text,
      sourceCode: sourceCode ?? null,
      targetCode: targetCode ?? null,
    }),
  pronunciationInfo: (text: string, sourceLang?: string, targetLang?: string) =>
    tauriInvoke<NativePronunciationInfo>('pronunciation_info', {
      text,
      sourceLang: sourceLang ?? null,
      targetLang: targetLang ?? null,
    }),
  pronunciationAudio: (text: string, targetLang?: string) =>
    tauriInvoke<string>('pronunciation_audio', {text, targetLang: targetLang ?? null}),
  localAiProxy: (params: {
    targetUrl: string;
    method?: 'GET' | 'POST';
    bearerToken?: string;
    body?: unknown;
  }) =>
    tauriInvoke<{status: number; contentType: string; body: string}>('local_ai_proxy', params),
  customCloudSync: (request: {
    action: 'test' | 'pull' | 'push';
    provider: 'webdav' | 'custom-json';
    targetUrl: string;
    authType: 'basic' | 'bearer' | 'none';
    username?: string;
    secret?: string;
    archive?: unknown;
  }) => tauriInvoke<Record<string, unknown>>('custom_cloud_sync', {request}),
  checkAppUpdate: (repoOverride?: string) =>
    tauriInvoke<AppUpdateInfo>('check_app_update', {repoOverride: repoOverride ?? null}),
  installAppUpdate: (downloadUrl: string, expectedSha256?: string | null) =>
    tauriInvoke<AppUpdateInstallResult>('install_app_update', {
      downloadUrl,
      expectedSha256: expectedSha256 ?? null,
    }),
};
