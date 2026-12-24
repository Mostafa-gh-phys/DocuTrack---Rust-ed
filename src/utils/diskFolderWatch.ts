import {openDB, type DBSchema, type IDBPDatabase} from 'idb';
import type {BookMetadata} from '../types/library';
import {
  computeBufferSha256,
  detectSupportedBookFormat,
  normalizeFolderPath,
} from './libraryLogic';

export interface WatchedDirectoryFileHandleLike {
  kind: 'file';
  name: string;
  getFile?: () => Promise<File>;
  createWritable?: () => Promise<{
    write(data: BufferSource | Blob | string): Promise<void>;
    close(): Promise<void>;
  }>;
}

export interface WatchedDirectoryHandleLike {
  name: string;
  kind?: 'directory';
  queryPermission?: (opts?: {mode?: 'read' | 'readwrite'}) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (opts?: {mode?: 'read' | 'readwrite'}) => Promise<'granted' | 'denied' | 'prompt'>;
  getDirectoryHandle?: (name: string, opts?: {create?: boolean}) => Promise<WatchedDirectoryHandleLike>;
  getFileHandle?: (name: string, opts?: {create?: boolean}) => Promise<WatchedDirectoryFileHandleLike>;
  removeEntry?: (name: string, opts?: {recursive?: boolean}) => Promise<void>;
  values?: () => AsyncIterable<
    | WatchedDirectoryFileHandleLike
    | (WatchedDirectoryHandleLike & {kind: 'directory'})
  >;
}

export interface ElectronDesktopBridge {
  isElectron?: boolean;
  platform?: string;
  pickFolder?: () => Promise<{folderPath: string; folderName: string} | null>;
  scanFolder?: (
    folderPath: string,
  ) => Promise<Array<{relPath: string; name: string; size: number; lastModified: number; dataBase64?: string}>>;
  readFolderFile?: (rootPath: string, relPath: string) => Promise<Uint8Array | null>;
  writeFolderFile?: (rootPath: string, relPath: string, bytes: Uint8Array) => Promise<boolean>;
  deleteFolderFile?: (rootPath: string, relPath: string) => Promise<boolean>;
}

export function getElectronDesktopBridge(): ElectronDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {docutrackDesktop?: ElectronDesktopBridge};
  return w.docutrackDesktop || null;
}

export function hasElectronFolderSyncBridge(): boolean {
  const b = getElectronDesktopBridge();
  return Boolean(b?.isElectron && typeof b.pickFolder === 'function' && typeof b.scanFolder === 'function');
}

interface WatchDbSchema extends DBSchema {
  handles: {
    key: string;
    value: WatchedDirectoryHandleLike;
  };
}

export interface WatchedFolderSnapshotMeta {
  folderName: string;
  electronFolderPath?: string;
  linkedAtMs: number;
  lastScanAtMs: number;
  knownSignatures: string[];
  /** Relative paths mapped cleanly for two-way deletion tracking */
  syncedRelPaths: string[];
  autoPollEnabled: boolean;
}

const WATCH_META_KEY = 'docutrack_watched_folder_meta_v1';

let watchDbPromise: Promise<IDBPDatabase<WatchDbSchema>> | null = null;
function getWatchDb(): Promise<IDBPDatabase<WatchDbSchema>> {
  if (!watchDbPromise) {
    watchDbPromise = openDB<WatchDbSchema>('docutrack-watch-handles', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('handles')) {
          db.createObjectStore('handles');
        }
      },
    });
  }
  return watchDbPromise;
}

export function normalizeDiskRelPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function buildWatchedFileSignature(relPath: string, size: number, lastModified: number): string {
  return `${normalizeDiskRelPath(relPath).toLowerCase()}|${Math.max(0, size)}|${Math.max(0, lastModified)}`;
}

export function buildDiskRelativePathForBook(
  folderName: string,
  targetFolderPath: string,
  filename: string,
): string {
  const cleanRoot = folderName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'Library';
  const norm = normalizeFolderPath(targetFolderPath);
  const segs = norm
    .split('/')
    .filter(Boolean)
    .filter((s, idx) => !(idx === 0 && (s === 'Root' || s === cleanRoot)));
  const safeFilename = filename.replace(/[\\/]+/g, '_').trim() || `document_${Date.now()}.pdf`;
  return segs.length > 0 ? `${cleanRoot}/${segs.join('/')}/${safeFilename}` : `${cleanRoot}/${safeFilename}`;
}

export function loadWatchedFolderMeta(): WatchedFolderSnapshotMeta | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(WATCH_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WatchedFolderSnapshotMeta>;
    if (!parsed.folderName) return null;
    return {
      folderName: String(parsed.folderName),
      electronFolderPath: parsed.electronFolderPath ? String(parsed.electronFolderPath) : undefined,
      linkedAtMs: Number(parsed.linkedAtMs || Date.now()),
      lastScanAtMs: Number(parsed.lastScanAtMs || 0),
      knownSignatures: Array.isArray(parsed.knownSignatures) ? parsed.knownSignatures.map(String) : [],
      syncedRelPaths: Array.isArray(parsed.syncedRelPaths) ? parsed.syncedRelPaths.map(String) : [],
      autoPollEnabled: parsed.autoPollEnabled !== false,
    };
  } catch {
    return null;
  }
}

export function saveWatchedFolderMeta(meta: WatchedFolderSnapshotMeta | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!meta) {
      localStorage.removeItem(WATCH_META_KEY);
    } else {
      localStorage.setItem(WATCH_META_KEY, JSON.stringify(meta));
    }
  } catch {
    // Ignore quota errors
  }
}

export async function saveWatchedDirectoryHandle(handle: WatchedDirectoryHandleLike | null): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await getWatchDb();
    if (!handle) {
      await db.delete('handles', 'primary');
    } else {
      await db.put('handles', handle, 'primary');
    }
  } catch {
    // Some browsers disallow structured-cloning directory handles
  }
}

export async function loadWatchedDirectoryHandle(): Promise<WatchedDirectoryHandleLike | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await getWatchDb();
    return (await db.get('handles', 'primary')) || null;
  } catch {
    return null;
  }
}

export interface DiskScanEntry {
  relPath: string;
  name: string;
  size: number;
  lastModified: number;
}

function normalizeComparableStem(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pure metadata-first two-way sync diff: inspects paths, sizes, mtimes, AND library-wide
 * existing books BEFORE any binary bytes are read from disk so unchanged or already-in-library
 * books cost zero I/O or RAM and are never re-imported as duplicates.
 */
export function diffTwoWayDiskMetadata(
  scannedEntries: DiskScanEntry[],
  knownSignatures: string[],
  previousSyncedRelPaths: string[],
  existingBooks: BookMetadata[],
): {
  newRelPaths: string[];
  deletedBookIds: string[];
  allSignatures: string[];
  currentRelPaths: string[];
  skippedMetadataDuplicateCount: number;
} {
  const seen = new Set(knownSignatures);
  const prevRelSet = new Set(previousSyncedRelPaths.map((p) => normalizeDiskRelPath(p).toLowerCase()));
  const existingSizeFormatStems = new Set<string>();
  for (const b of existingBooks) {
    if (b.fileSize > 0) {
      existingSizeFormatStems.add(`${b.format}|${b.fileSize}|${normalizeComparableStem(b.title)}`);
      if (b.diskRelPath) {
        const diskBase = normalizeDiskRelPath(b.diskRelPath).split('/').pop() || '';
        if (diskBase) {
          existingSizeFormatStems.add(`${b.format}|${b.fileSize}|${normalizeComparableStem(diskBase)}`);
        }
      }
    }
  }

  const allSignatures: string[] = [];
  const currentRelPaths: string[] = [];
  const currentRelLowerSet = new Set<string>();
  const newRelPaths: string[] = [];
  let skippedMetadataDuplicateCount = 0;

  for (const entry of scannedEntries) {
    const extFormat = detectSupportedBookFormat(entry.name);
    if (!extFormat) continue;
    const rel = normalizeDiskRelPath(entry.relPath || entry.name);
    const relLower = rel.toLowerCase();
    currentRelPaths.push(rel);
    currentRelLowerSet.add(relLower);

    const sig = buildWatchedFileSignature(rel, entry.size, entry.lastModified);
    allSignatures.push(sig);
    if (seen.has(sig)) continue;

    // Also match against books already tracked by diskRelPath + same fileSize
    const matchedByRel = existingBooks.find(
      (b) => b.diskRelPath && normalizeDiskRelPath(b.diskRelPath).toLowerCase() === relLower && b.fileSize === entry.size,
    );
    if (matchedByRel) continue;

    // Library-wide duplicate check across ALL folders (matches exact fileSize + format + normalized title/filename)
    const normStem = normalizeComparableStem(entry.name);
    if (
      entry.size > 0 &&
      normStem &&
      existingSizeFormatStems.has(`${extFormat}|${entry.size}|${normStem}`)
    ) {
      skippedMetadataDuplicateCount += 1;
      continue;
    }

    newRelPaths.push(rel);
  }

  // Detect files removed on disk since the previous sync snapshot
  const deletedBookIds: string[] = [];
  if (prevRelSet.size > 0) {
    for (const book of existingBooks) {
      if (!book.diskRelPath) continue;
      const normRel = normalizeDiskRelPath(book.diskRelPath).toLowerCase();
      if (prevRelSet.has(normRel) && !currentRelLowerSet.has(normRel)) {
        deletedBookIds.push(book.id);
      }
    }
  }

  return {
    newRelPaths,
    deletedBookIds,
    allSignatures,
    currentRelPaths,
    skippedMetadataDuplicateCount,
  };
}

/**
 * Exact binary SHA-256 duplicate guard for watched folder scans:
 * catches files already inside the library even when their disk filename differs
 * from the embedded PDF/EPUB title or lives in a different library folder.
 */
export async function filterNonDuplicateWatchedFiles(
  candidateFiles: File[],
  existingBooks: BookMetadata[],
  loadExistingBinary?: (bookId: string) => Promise<ArrayBuffer | undefined>,
): Promise<{uniqueFiles: File[]; skippedDuplicateNames: string[]}> {
  if (candidateFiles.length === 0) {
    return {uniqueFiles: [], skippedDuplicateNames: []};
  }

  const knownHashes = new Set<string>();
  const candidateSizes = new Set(candidateFiles.map((f) => f.size).filter((s) => s > 0));

  for (const book of existingBooks) {
    if (book.contentHash) {
      knownHashes.add(book.contentHash);
    } else if (loadExistingBinary && book.fileSize > 0 && candidateSizes.has(book.fileSize)) {
      try {
        const bin = await loadExistingBinary(book.id);
        if (bin) {
          knownHashes.add(await computeBufferSha256(bin));
        }
      } catch {
        // Ignore unreadable legacy binary during hash check
      }
    }
  }

  const uniqueFiles: File[] = [];
  const skippedDuplicateNames: string[] = [];

  for (const file of candidateFiles) {
    try {
      const buf = await file.arrayBuffer();
      const hash = await computeBufferSha256(buf);
      if (knownHashes.has(hash)) {
        skippedDuplicateNames.push(file.name);
        continue;
      }
      knownHashes.add(hash);
      uniqueFiles.push(file);
    } catch {
      uniqueFiles.push(file);
    }
  }

  return {uniqueFiles, skippedDuplicateNames};
}

/**
 * Pure two-way sync diff:
 * 1) Finds files added or updated on disk to push into the bookshelf (`newFiles`).
 * 2) Finds files previously synced to/from this watched folder that were removed on disk (`deletedBookIds`).
 */
export function diffTwoWayDiskSync(
  scannedFiles: File[],
  knownSignatures: string[],
  previousSyncedRelPaths: string[],
  existingBooks: BookMetadata[],
): {
  newFiles: File[];
  deletedBookIds: string[];
  allSignatures: string[];
  currentRelPaths: string[];
  skippedMetadataDuplicateCount: number;
} {
  const entryToFile = new Map<string, File>();
  const entries: DiskScanEntry[] = [];

  for (const file of scannedFiles) {
    if (!detectSupportedBookFormat(file.name)) continue;
    const rel = normalizeDiskRelPath(
      (file as File & {webkitRelativePath?: string}).webkitRelativePath || file.name,
    );
    entryToFile.set(rel.toLowerCase(), file);
    entries.push({
      relPath: rel,
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
    });
  }

  const metaDiff = diffTwoWayDiskMetadata(
    entries,
    knownSignatures,
    previousSyncedRelPaths,
    existingBooks,
  );

  const newFiles = metaDiff.newRelPaths
    .map((rel) => entryToFile.get(rel.toLowerCase()))
    .filter((f): f is File => Boolean(f));

  return {
    newFiles,
    deletedBookIds: metaDiff.deletedBookIds,
    allSignatures: metaDiff.allSignatures,
    currentRelPaths: metaDiff.currentRelPaths,
    skippedMetadataDuplicateCount: metaDiff.skippedMetadataDuplicateCount,
  };
}

/** Backwards-compatible wrapper used by earlier unit tests */
export function filterNewDiskFilesForBookshelf(
  scannedFiles: File[],
  knownSignatures: string[],
  existingBooks: BookMetadata[],
): {newFiles: File[]; allSignatures: string[]} {
  const res = diffTwoWayDiskSync(scannedFiles, knownSignatures, [], existingBooks);
  return {newFiles: res.newFiles, allSignatures: res.allSignatures};
}

export async function collectSupportedFilesFromDirectoryHandle(
  rootHandle: WatchedDirectoryHandleLike,
): Promise<File[]> {
  const collected: File[] = [];
  const walk = async (handle: WatchedDirectoryHandleLike, prefix: string) => {
    if (!handle.values) return;
    for await (const entry of handle.values()) {
      if (entry.kind === 'file' && entry.getFile) {
        if (!detectSupportedBookFormat(entry.name)) continue;
        const file = await entry.getFile();
        Object.defineProperty(file, 'webkitRelativePath', {
          value: `${prefix}/${file.name}`,
          configurable: true,
        });
        collected.push(file);
      } else if (entry.kind === 'directory') {
        await walk(entry as WatchedDirectoryHandleLike, `${prefix}/${entry.name}`);
      }
    }
  };
  await walk(rootHandle, rootHandle.name);
  return collected;
}

export async function writeBufferToWebDirectoryHandle(
  rootHandle: WatchedDirectoryHandleLike,
  relPath: string,
  buffer: ArrayBuffer,
): Promise<{ok: boolean; signature: string; relPath: string}> {
  const normalized = normalizeDiskRelPath(relPath);
  const parts = normalized.split('/').filter(Boolean);
  const fileName = parts[parts.length - 1] || `document_${Date.now()}.pdf`;
  // Strip leading rootHandle.name prefix if present
  const folderSegs = parts[0] === rootHandle.name ? parts.slice(1, -1) : parts.slice(0, -1);

  if (!rootHandle.getDirectoryHandle || !rootHandle.getFileHandle) {
    return {ok: false, signature: '', relPath: normalized};
  }

  if (rootHandle.queryPermission && rootHandle.requestPermission) {
    const cur = await rootHandle.queryPermission({mode: 'readwrite'});
    if (cur !== 'granted') {
      const req = await rootHandle.requestPermission({mode: 'readwrite'});
      if (req !== 'granted') {
        return {ok: false, signature: '', relPath: normalized};
      }
    }
  }

  let dir = rootHandle;
  for (const seg of folderSegs) {
    if (!dir.getDirectoryHandle) return {ok: false, signature: '', relPath: normalized};
    dir = await dir.getDirectoryHandle(seg, {create: true});
  }
  if (!dir.getFileHandle) return {ok: false, signature: '', relPath: normalized};

  const fileHandle = await dir.getFileHandle(fileName, {create: true});
  if (!fileHandle.createWritable) return {ok: false, signature: '', relPath: normalized};

  const writable = await fileHandle.createWritable();
  await writable.write(buffer);
  await writable.close();

  const savedFile = fileHandle.getFile ? await fileHandle.getFile() : null;
  const sig = buildWatchedFileSignature(
    normalized,
    savedFile ? savedFile.size : buffer.byteLength,
    savedFile ? savedFile.lastModified : Date.now(),
  );
  return {ok: true, signature: sig, relPath: normalized};
}

export async function deleteFileFromWebDirectoryHandle(
  rootHandle: WatchedDirectoryHandleLike,
  relPath: string,
): Promise<boolean> {
  const normalized = normalizeDiskRelPath(relPath);
  const parts = normalized.split('/').filter(Boolean);
  const fileName = parts[parts.length - 1];
  if (!fileName) return false;
  const folderSegs = parts[0] === rootHandle.name ? parts.slice(1, -1) : parts.slice(0, -1);

  try {
    let dir = rootHandle;
    for (const seg of folderSegs) {
      if (!dir.getDirectoryHandle) return false;
      dir = await dir.getDirectoryHandle(seg, {create: false});
    }
    if (!dir.removeEntry) return false;
    await dir.removeEntry(fileName);
    return true;
  } catch {
    return false;
  }
}
