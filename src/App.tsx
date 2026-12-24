import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {onAuthStateChanged, type User} from 'firebase/auth';
import {
  BookOpen,
  FolderUp,
  Globe,
  GraduationCap,
  HelpCircle,
  Library,
  Maximize2,
  Moon,
  Palette,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Target,
  WifiOff,
  X,
} from 'lucide-react';
import {AppearanceDialog} from './components/AppearanceDialog';
import {CommandPaletteModal} from './components/CommandPaletteModal';
import {ConverterView} from './components/ConverterView';
import {CoursesHubView} from './components/CoursesHubView';
import {DocuTrackLogo} from './components/DocuTrackLogo';
import {DownloadFilesView} from './components/DownloadFilesView';
import {DuplicatesModal} from './components/DuplicatesModal';
import {ImportModal} from './components/ImportModal';
import {LibrarySidebar} from './components/LibrarySidebar';
import {LibraryView} from './components/LibraryView';
import {QuickGuideModal} from './components/QuickGuideModal';
import {ReaderView} from './components/ReaderView';
import {ReadingGoalsView} from './components/ReadingGoalsView';
import {SoftwareUpdateDialog} from './components/SoftwareUpdateDialog';
import {SyncBackupView} from './components/SyncBackupView';
import {
  auth,
  deleteAnnotationFromCloud,
  deleteBookFromCloud,
  disableCloudNetwork,
  enableCloudNetwork,
  ensureUserProfile,
  signInWithGoogle,
  signOutUser,
  subscribeToCloudLibrary,
  syncAnnotationToCloud,
  syncBookToCloud,
  syncCourseToCloud,
  syncPreferencesToCloud,
  syncReadingGoalToCloud,
  testConnection,
  type CloudInitialSnapshotSummary,
} from './firebase';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import type {
  Annotation,
  BackupFrequency,
  BackupSnapshotRecord,
  BookFormat,
  BookMetadata,
  DocumentTextChunk,
  LibraryCollection,
  ReaderPreferences,
  ReadingGoal,
  SemanticSearchResult,
  SortDirection,
  SortField,
  StudyCourse,
} from './types/library';
import {
  buildFolderTree,
  calculateProgress,
  createDefaultReadingGoal,
  detectSupportedBookFormat,
  findDuplicateBookGroups,
  recordReadingActivity,
  resetRecentReadingStats,
  sanitizeId,
  searchLocalSemanticChunks,
  sortAndFilterBooks,
  validateBackupArchive,
} from './utils/libraryLogic';
import {
  loadCustomCloudConfig,
  mergeLibraryArchives,
  pullFromCustomCloud,
  pushToCustomCloud,
  saveCustomCloudConfig,
  testCustomCloudConnection,
  type CustomCloudConfig,
} from './utils/customCloudSync';
import {
  loadGitHubSyncConfig,
  pullFromGitHubRepo,
  saveGitHubSyncConfig,
  syncWithGitHubRepo,
  testGitHubRepoConnection,
  type GitHubSyncConfig,
} from './utils/githubSync';
import {
  openBookInTabs,
  closeBookInTabs,
  reconcileTabsWithLibrary,
  type DocumentTabState,
} from './utils/documentSearch';
import {yieldToMain} from './utils/batchYield';
import {
  buildDiskRelativePathForBook,
  buildWatchedFileSignature,
  collectSupportedFilesFromDirectoryHandle,
  deleteFileFromWebDirectoryHandle,
  diffTwoWayDiskMetadata,
  diffTwoWayDiskSync,
  filterNonDuplicateWatchedFiles,
  getElectronDesktopBridge,
  hasElectronFolderSyncBridge,
  loadWatchedDirectoryHandle,
  loadWatchedFolderMeta,
  normalizeDiskRelPath,
  saveWatchedDirectoryHandle,
  saveWatchedFolderMeta,
  writeBufferToWebDirectoryHandle,
  type WatchedDirectoryHandleLike,
  type WatchedFolderSnapshotMeta,
} from './utils/diskFolderWatch';
import {
  generateCourseWithProvider,
  loadLocalAiConfig,
  saveLocalAiConfig,
  type LocalAiConfig,
} from './utils/localAiClient';
import {
  createLocalBackupSnapshot,
  DEFAULT_PREFERENCES,
  deleteAnnotationLocal,
  deleteBookLocal,
  extractCoverFromBuffer,
  getBackupArchiveById,
  getBookBinary,
  indexRemainingBookChunks,
  ingestImportedBuffer,
  ingestImportedFile,
  initializeLibraryStore,
  restoreFromArchive,
  saveAnnotationLocal,
  saveBookCover,
  saveBookLocal,
  saveCourseLocal,
  savePreferencesLocal,
  saveReadingGoalLocal,
  scanAndBackfillBookHashes,
} from './utils/offlineStorage';
import {isDarkUiTheme} from './utils/themeTokens';
import {
  buildCommandPaletteItems,
  WORKSPACE_ITEMS,
  type CommandPaletteItem,
  type WorkspaceTabId,
} from './utils/desktopShellLogic';
import {isTauriRuntime, nativeTauriApi, type NativeTauriAppInfo} from './utils/tauriBridge';

type WorkspaceTab = WorkspaceTabId;

interface DirectoryHandleLike {
  name: string;
  getFileHandle: (name: string, opts?: {create?: boolean}) => Promise<{
    createWritable: () => Promise<{write: (data: string) => Promise<void>; close: () => Promise<void>}>;
  }>;
  values?: () => AsyncIterable<FileSystemHandleLike>;
}

interface FileSystemHandleLike {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<File>;
  values?: () => AsyncIterable<FileSystemHandleLike>;
}

export default function App() {
  const isOnline = useOnlineStatus();
  const [simulatedOffline, setSimulatedOffline] = useState(false);

  const [initialized, setInitialized] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('library');
  const [tabState, setTabState] = useState<DocumentTabState>({openTabIds: [], activeTabId: null});
  const [readerMinimized, setReaderMinimized] = useState(false);
  const openBookId = tabState.activeTabId;
  const [readerInitialRightTab, setReaderInitialRightTab] = useState<'typography' | 'translate' | 'course' | null>(null);

  const [books, setBooks] = useState<BookMetadata[]>([]);
  const [bookCovers, setBookCovers] = useState<Record<string, string>>({});
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [courses, setCourses] = useState<StudyCourse[]>([]);
  const [textChunks, setTextChunks] = useState<DocumentTextChunk[]>([]);
  const [preferences, setPreferences] = useState<ReaderPreferences>(DEFAULT_PREFERENCES);
  const [readingGoal, setReadingGoal] = useState<ReadingGoal>(() => createDefaultReadingGoal('local'));
  const [backups, setBackups] = useState<BackupSnapshotRecord[]>([]);
  const [localAiConfig, setLocalAiConfig] = useState<LocalAiConfig>(() => loadLocalAiConfig());

  // Unified desktop modals, palette, updates & converter selection
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [quickGuideOpen, setQuickGuideOpen] = useState(false);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const [nativeInfo, setNativeInfo] = useState<NativeTauriAppInfo | null>(null);
  const [tipDismissed, setTipDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('docutrack_tip_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [converterBookId, setConverterBookId] = useState<string | null>(null);
  const pendingUploadFolderRef = useRef<string | undefined>(undefined);

  // Library filters & sort state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [activeCollection, setActiveCollection] = useState<LibraryCollection>('all');
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [activeFormat, setActiveFormat] = useState<BookFormat | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [semanticMode, setSemanticMode] = useState(false);
  const [semanticResults, setSemanticResults] = useState<SemanticSearchResult[]>([]);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticSourceLabel, setSemanticSourceLabel] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortField>('lastOpenedAt');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  // Firebase Cloud Auth & Sync
  const [user, setUser] = useState<User | null>(null);
  const [cloudReachable, setCloudReachable] = useState(false);
  const [syncStatus, setSyncStatus] = useState('Local library ready');
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{done: number; total: number; currentName: string} | null>(null);
  const cancelImportRef = useRef(false);
  const importNoticeTimerRef = useRef<number | null>(null);

  // Automated local disk backup handle, watched bookshelf folder & Custom/GitHub Cloud Sync
  const backupDirHandleRef = useRef<DirectoryHandleLike | null>(null);
  const [linkedBackupDirName, setLinkedBackupDirName] = useState<string | null>(null);
  const autoBackupTimerRef = useRef<number | null>(null);
  const [customCloudConfig, setCustomCloudConfig] = useState<CustomCloudConfig>(() => loadCustomCloudConfig());
  const [customCloudStatus, setCustomCloudStatus] = useState<string | null>(null);
  const [customCloudBusy, setCustomCloudBusy] = useState(false);

  const [githubConfig, setGithubConfig] = useState<GitHubSyncConfig>(() => loadGitHubSyncConfig());
  const [githubStatus, setGithubStatus] = useState<string | null>(null);
  const [githubBusy, setGithubBusy] = useState(false);
  const githubAutoTimerRef = useRef<number | null>(null);
  const githubSyncLockRef = useRef(false);

  const watchedDirHandleRef = useRef<WatchedDirectoryHandleLike | null>(null);
  const watchedScanLockRef = useRef(false);
  const [watchedFolderMeta, setWatchedFolderMeta] = useState<WatchedFolderSnapshotMeta | null>(() =>
    loadWatchedFolderMeta(),
  );
  const [watchedFolderBusy, setWatchedFolderBusy] = useState(false);
  const [watchedFolderNeedsPermission, setWatchedFolderNeedsPermission] = useState(false);

  const cloudWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const cloudPushedBookIdsRef = useRef<Set<string>>(new Set());
  const userRef = useRef(user);
  userRef.current = user;
  const cloudReachableRef = useRef(cloudReachable);
  cloudReachableRef.current = cloudReachable;

  const booksRef = useRef(books);
  booksRef.current = books;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const coursesRef = useRef(courses);
  coursesRef.current = courses;
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const readingGoalRef = useRef(readingGoal);
  readingGoalRef.current = readingGoal;
  const simulatedOfflineRef = useRef(simulatedOffline);
  simulatedOfflineRef.current = simulatedOffline;
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;
  const importProgressRef = useRef(importProgress);
  importProgressRef.current = importProgress;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // Sync UI theme, accent color, and Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.uiTheme = preferences.uiTheme || 'light';
    root.dataset.accent = preferences.accentColor || 'cobalt';
    if (isDarkUiTheme(preferences.uiTheme)) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [preferences.uiTheme, preferences.accentColor]);

  // Initial IndexedDB Hydration + lazy cover thumbnail backfill
  useEffect(() => {
    let cancelled = false;
    async function boot() {
      const store = await initializeLibraryStore();
      if (cancelled) return;
      setBooks(store.books);
      setBookCovers(store.covers);
      setAnnotations(store.annotations);
      setCourses(store.courses);
      setPreferences(store.preferences);
      setReadingGoal(store.readingGoal);
      setTextChunks(store.textChunks);
      setBackups(store.backups);
      setInitialized(true);

      if (isTauriRuntime()) {
        void nativeTauriApi
          .getAppInfo()
          .then((info) => {
            if (cancelled) return;
            setNativeInfo(info);
            setSyncStatus(`Rust SQLite Vault · Edition ${info.edition}`);
          })
          .catch(() => {});
      }

      // Generate cover thumbnails locally for any moderately sized books missing cached covers
      const missingCovers = store.books.filter(
        (b) => !store.covers[b.id] && !b.coverUrl && b.fileSize <= 32 * 1024 * 1024,
      );
      if (missingCovers.length > 0) {
        for (const book of missingCovers) {
          if (cancelled) break;
          try {
            const bin = await getBookBinary(book.id);
            if (!bin) continue;
            const thumb = await extractCoverFromBuffer(book.format, bin, book.title, book.author);
            if (thumb && !cancelled) {
              await saveBookCover(book.id, thumb);
              setBookCovers((prev) => ({...prev, [book.id]: thumb}));
            }
          } catch {
            // Keep clean typographic cover fallback if extraction fails
          }
          await yieldToMain(40);
        }
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, []);

  // Desktop Keyboard Shortcuts (Ctrl+K Command Palette, Ctrl+O Import, ? Quick Guide, 1-6 Workspaces)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        Boolean(target) &&
        (target!.tagName === 'INPUT' ||
          target!.tagName === 'TEXTAREA' ||
          target!.tagName === 'SELECT' ||
          target!.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setImportModalOpen(true);
        return;
      }
      if (isEditable || (openBookId && !readerMinimized)) return;

      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setQuickGuideOpen((prev) => !prev);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const matched = WORKSPACE_ITEMS.find((w) => w.shortcut === e.key);
        if (matched) {
          e.preventDefault();
          setActiveTab(matched.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openBookId, readerMinimized]);

  const enqueueCloudSync = useCallback((task: (uid: string) => Promise<void>) => {
    cloudWriteQueueRef.current = cloudWriteQueueRef.current
      .then(async () => {
        const activeUser = userRef.current;
        if (!activeUser || !isOnlineRef.current || simulatedOfflineRef.current || !cloudReachableRef.current) {
          return;
        }
        await task(activeUser.uid);
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('unavailable') || msg.includes('offline')) {
          setCloudReachable(false);
          setSyncStatus('Cloud Firestore temporarily unreachable — changes saved locally');
        } else {
          console.warn('Background cloud sync warning:', msg);
          setSyncStatus(`Sync warning: ${msg.slice(0, 120)}`);
        }
      });
  }, []);

  const ensureParentBookSynced = useCallback(async (uid: string, bookId: string) => {
    if (cloudPushedBookIdsRef.current.has(bookId)) return;
    const book = booksRef.current.find((b) => b.id === bookId);
    if (!book) return;
    await syncBookToCloud(uid, book);
    cloudPushedBookIdsRef.current.add(book.id);
  }, []);

  // Firebase Auth Listener (tracks signed-in user cleanly)
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      cloudPushedBookIdsRef.current.clear();
      if (!nextUser) {
        setCloudReachable(false);
        void disableCloudNetwork();
        setSyncStatus('Local-first mode (sign in for cross-device sync)');
      }
    });
    return () => {
      unsubAuth();
    };
  }, []);

  // Keep Firestore network aligned with browser online/offline & simulated-offline state
  useEffect(() => {
    let cancelled = false;
    if (!user) {
      setCloudReachable(false);
      void disableCloudNetwork();
      return;
    }
    if (!isOnline || simulatedOffline) {
      setCloudReachable(false);
      void disableCloudNetwork();
      setSyncStatus('Offline mode — changes saved locally in IndexedDB');
      return;
    }
    void (async () => {
      setSyncStatus('Connecting to Cross-Device Cloud Sync...');
      await enableCloudNetwork();
      const reachable = await testConnection();
      if (cancelled) return;
      setCloudReachable(reachable);
      if (!reachable) {
        setSyncStatus('Cloud Firestore unreachable — operating in local-first mode');
      } else {
        setSyncStatus('Connected to Cross-Device Cloud Sync');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, isOnline, simulatedOffline]);

  // Real-time Cross-Device Cloud Subscription (only after IndexedDB boot & reachable auth session)
  useEffect(() => {
    if (!initialized || !user || !cloudReachable || !isOnline || simulatedOffline) {
      return;
    }

    let cancelled = false;
    const activeUser = user;

    const reconcileLocalDeltasToCloud = async (summary: CloudInitialSnapshotSummary) => {
      try {
        await ensureUserProfile(activeUser);
        if (cancelled) return;

        for (const [id] of summary.booksById.entries()) {
          cloudPushedBookIdsRef.current.add(id);
        }

        for (const localBook of booksRef.current) {
          if (cancelled) return;
          const cloudTs = summary.booksById.get(localBook.id);
          if (cloudTs === undefined || (localBook.updatedAtMs || 0) > cloudTs) {
            await syncBookToCloud(activeUser.uid, localBook);
            cloudPushedBookIdsRef.current.add(localBook.id);
          }
        }

        for (const localAnn of annotationsRef.current) {
          if (cancelled) return;
          const cloudTs = summary.annsById.get(localAnn.id);
          if (cloudTs === undefined || (localAnn.updatedAtMs || 0) > cloudTs) {
            await ensureParentBookSynced(activeUser.uid, localAnn.bookId);
            await syncAnnotationToCloud(activeUser.uid, localAnn);
          }
        }

        for (const localCourse of coursesRef.current) {
          if (cancelled) return;
          const cloudTs = summary.coursesById.get(localCourse.id);
          if (cloudTs === undefined || (localCourse.updatedAtMs || 0) > cloudTs) {
            await ensureParentBookSynced(activeUser.uid, localCourse.bookId);
            await syncCourseToCloud(activeUser.uid, localCourse);
          }
        }

        if (cancelled) return;
        const localPrefsTs = preferencesRef.current.updatedAtMs || 0;
        if (
          (summary.prefsUpdatedAtMs === null && localPrefsTs > 0) ||
          (summary.prefsUpdatedAtMs !== null && localPrefsTs > summary.prefsUpdatedAtMs)
        ) {
          await syncPreferencesToCloud(activeUser.uid, preferencesRef.current);
        }

        const localGoalTs = readingGoalRef.current.updatedAtMs || 0;
        if (
          (summary.goalUpdatedAtMs === null && localGoalTs > 0) ||
          (summary.goalUpdatedAtMs !== null && localGoalTs > summary.goalUpdatedAtMs)
        ) {
          await syncReadingGoalToCloud(activeUser.uid, readingGoalRef.current);
        }

        if (!cancelled) {
          setSyncStatus(`Cross-device sync active (${booksRef.current.length} books in library)`);
        }
      } catch (pushErr) {
        if (!cancelled) {
          console.warn('Cross-device reconciliation warning:', pushErr);
          setSyncStatus(
            `Sync warning: ${pushErr instanceof Error ? pushErr.message.slice(0, 120) : 'Deferred push'}`,
          );
        }
      }
    };

    const unsubCloud = subscribeToCloudLibrary(activeUser.uid, {
      onBooks: (cloudBooks) => {
        if (cloudBooks.length > 0) {
          for (const b of cloudBooks) cloudPushedBookIdsRef.current.add(b.id);
          setBooks((prev) => {
            const merged = new Map<string, BookMetadata>();
            for (const local of prev) merged.set(local.id, local);
            for (const cloud of cloudBooks) {
              const existing = merged.get(cloud.id);
              if (!existing) {
                merged.set(cloud.id, cloud);
                void saveBookLocal(cloud);
              } else if ((cloud.updatedAtMs || 0) >= (existing.updatedAtMs || 0)) {
                const nextBook = {...existing, ...cloud};
                merged.set(cloud.id, nextBook);
                void saveBookLocal(nextBook);
              }
            }
            return Array.from(merged.values());
          });
        }
      },
      onAnnotations: (cloudAnns) => {
        if (cloudAnns.length > 0) {
          setAnnotations((prev) => {
            const merged = new Map<string, Annotation>();
            for (const a of prev) merged.set(a.id, a);
            for (const cloud of cloudAnns) {
              const existing = merged.get(cloud.id);
              if (!existing || (cloud.updatedAtMs || 0) >= (existing.updatedAtMs || 0)) {
                merged.set(cloud.id, cloud);
                void saveAnnotationLocal(cloud);
              }
            }
            return Array.from(merged.values());
          });
        }
      },
      onCourses: (cloudCourses) => {
        if (cloudCourses.length > 0) {
          setCourses((prev) => {
            const merged = new Map<string, StudyCourse>();
            for (const c of prev) merged.set(c.id, c);
            for (const cloud of cloudCourses) {
              const existing = merged.get(cloud.id);
              if (!existing || (cloud.updatedAtMs || 0) >= (existing.updatedAtMs || 0)) {
                merged.set(cloud.id, cloud);
                void saveCourseLocal(cloud);
              }
            }
            return Array.from(merged.values());
          });
        }
      },
      onPreferences: (cloudPrefs) => {
        if ((cloudPrefs.updatedAtMs || 0) >= (preferencesRef.current.updatedAtMs || 0)) {
          setPreferences((prev) => {
            const mergedPrefs: ReaderPreferences = {...prev, ...cloudPrefs};
            void savePreferencesLocal(mergedPrefs);
            return mergedPrefs;
          });
        }
      },
      onGoal: (cloudGoal) => {
        if ((cloudGoal.updatedAtMs || 0) >= (readingGoalRef.current.updatedAtMs || 0)) {
          setReadingGoal(cloudGoal);
          void saveReadingGoalLocal(cloudGoal);
        }
      },
      onInitialSnapshotReady: (summary) => {
        if (!cancelled) {
          void reconcileLocalDeltasToCloud(summary);
        }
      },
      onError: (err) => {
        if (err.message.includes('unavailable') || err.message.includes('offline')) {
          setCloudReachable(false);
          setSyncStatus('Cloud Firestore temporarily unreachable — local-first mode active');
        } else {
          setSyncStatus(`Sync warning: ${err.message}`);
        }
      },
    });

    return () => {
      cancelled = true;
      unsubCloud();
    };
  }, [initialized, user, cloudReachable, isOnline, simulatedOffline, ensureParentBookSynced]);

  // Automated Local Storage Backup Runner
  const runBackupSnapshot = useCallback(
    async (trigger: 'manual' | 'auto') => {
      const destLabel = linkedBackupDirName
        ? `Local Disk (${linkedBackupDirName}) + IndexedDB`
        : 'IndexedDB Snapshot Vault';
      const {record, archive} = await createLocalBackupSnapshot(trigger, destLabel);
      setBackups((prev) => [record, ...prev].slice(0, 15));

      if (backupDirHandleRef.current) {
        try {
          const handle = await backupDirHandleRef.current.getFileHandle('docutrack-latest-backup.json', {
            create: true,
          });
          const writable = await handle.createWritable();
          await writable.write(JSON.stringify(archive, null, 2));
          await writable.close();
        } catch (err) {
          console.warn('Could not write to linked backup directory:', err);
        }
      }
    },
    [linkedBackupDirName],
  );

  const scheduleAutoBackup = useCallback(() => {
    if (preferences.backupFrequency === 'onChange') {
      if (autoBackupTimerRef.current) {
        window.clearTimeout(autoBackupTimerRef.current);
      }
      autoBackupTimerRef.current = window.setTimeout(() => {
        void runBackupSnapshot('auto');
      }, 30000);
    }

    if (
      githubConfig.enabled &&
      githubConfig.owner.trim() &&
      githubConfig.repo.trim() &&
      githubConfig.token.trim() &&
      isOnlineRef.current &&
      !simulatedOfflineRef.current
    ) {
      if (githubAutoTimerRef.current) {
        window.clearTimeout(githubAutoTimerRef.current);
      }
      githubAutoTimerRef.current = window.setTimeout(() => {
        void (async () => {
          if (githubSyncLockRef.current) return;
          githubSyncLockRef.current = true;
          try {
            const {archive: localArchive} = await createLocalBackupSnapshot('auto', 'GitHub Auto-Sync Snapshot');
            const result = await syncWithGitHubRepo(githubConfig, localArchive);
            await restoreFromArchive(result.mergedArchive);
            const nextCfg: GitHubSyncConfig = {...githubConfig, lastSyncedAtMs: Date.now()};
            setGithubConfig(nextCfg);
            saveGitHubSyncConfig(nextCfg, Boolean(nextCfg.token));
            setGithubStatus(
              `Auto-synced ${result.mergedArchive.books.length} books to ${githubConfig.owner}/${githubConfig.repo} at ${new Date().toLocaleTimeString()}.`,
            );
          } catch (err) {
            setGithubStatus(
              `Auto-sync warning: ${err instanceof Error ? err.message : 'GitHub push failed'}`,
            );
          } finally {
            githubSyncLockRef.current = false;
          }
        })();
      }, 6000);
    }
  }, [preferences.backupFrequency, runBackupSnapshot, githubConfig]);

  // Scheduled Hourly / Daily Backup Interval
  useEffect(() => {
    if (preferences.backupFrequency !== 'hourly' && preferences.backupFrequency !== 'daily') {
      return;
    }
    const ms = preferences.backupFrequency === 'hourly' ? 3600000 : 86400000;
    const id = window.setInterval(() => {
      void runBackupSnapshot('auto');
    }, ms);
    return () => window.clearInterval(id);
  }, [preferences.backupFrequency, runBackupSnapshot]);

  const folderTree = useMemo(() => buildFolderTree(books), [books]);
  const visibleBooks = useMemo(
    () =>
      sortAndFilterBooks(books, {
        collection: activeCollection,
        folderPath: activeFolder,
        format: activeFormat,
        query: semanticMode ? '' : searchQuery,
        sortBy,
        sortDirection,
      }),
    [books, activeCollection, activeFolder, activeFormat, semanticMode, searchQuery, sortBy, sortDirection],
  );

  const openBook = useMemo(
    () => (openBookId ? books.find((b) => b.id === openBookId) || null : null),
    [books, openBookId],
  );

  const openTabBooks = useMemo(() => {
    const byId = new Map(books.map((b) => [b.id, b]));
    return tabState.openTabIds.map((id) => byId.get(id)).filter((b): b is BookMetadata => Boolean(b));
  }, [books, tabState.openTabIds]);

  useEffect(() => {
    const validIds = new Set(books.map((b) => b.id));
    setTabState((prev) => reconcileTabsWithLibrary(prev, validIds));
  }, [books]);

  const duplicateRemovableCount = useMemo(() => {
    const groups = findDuplicateBookGroups(books, annotations);
    return groups.reduce((acc, g) => acc + Math.max(0, g.books.length - 1), 0);
  }, [books, annotations]);

  const writeBinaryToLinkedDiskFolder = useCallback(
    async (
      buffer: ArrayBuffer,
      filename: string,
      targetFolderPath: string,
    ): Promise<{diskRelPath?: string}> => {
      const meta = loadWatchedFolderMeta();
      const folderName = meta?.folderName;
      if (!meta || !folderName) return {};

      const relPath = buildDiskRelativePathForBook(folderName, targetFolderPath, filename);
      const normRel = normalizeDiskRelPath(relPath);
      const bridge = getElectronDesktopBridge();

      let savedSig = '';
      if (meta.electronFolderPath && bridge?.writeFolderFile) {
        const subRel = normRel.startsWith(`${folderName}/`)
          ? normRel.slice(folderName.length + 1)
          : normRel;
        const ok = await bridge
          .writeFolderFile(meta.electronFolderPath, subRel, new Uint8Array(buffer))
          .catch(() => false);
        if (!ok) return {};
        savedSig = buildWatchedFileSignature(normRel, buffer.byteLength, Date.now());
      } else if (watchedDirHandleRef.current) {
        const res = await writeBufferToWebDirectoryHandle(watchedDirHandleRef.current, normRel, buffer).catch(
          () => ({ok: false, signature: '', relPath: normRel}),
        );
        if (!res.ok) return {};
        savedSig = res.signature;
      } else {
        return {};
      }

      const nextSigs = Array.from(new Set([...meta.knownSignatures, savedSig].filter(Boolean)));
      const nextSynced = Array.from(new Set([...meta.syncedRelPaths, normRel]));
      const nextMeta: WatchedFolderSnapshotMeta = {
        ...meta,
        knownSignatures: nextSigs,
        syncedRelPaths: nextSynced,
      };
      setWatchedFolderMeta(nextMeta);
      saveWatchedFolderMeta(nextMeta);
      return {diskRelPath: normRel};
    },
    [],
  );

  const handleImportFileList = async (
    files: FileList | File[],
    fallbackFolder?: string,
    importOptions?: {fromWatchedDiskScan?: boolean},
  ) => {
    const supportedFiles = Array.from(files).filter((f) => detectSupportedBookFormat(f.name) !== null);
    if (importNoticeTimerRef.current) {
      window.clearTimeout(importNoticeTimerRef.current);
      importNoticeTimerRef.current = null;
    }

    if (supportedFiles.length === 0) {
      setImportNotice('No supported PDF, EPUB, or DjVu files were found in the selection.');
      importNoticeTimerRef.current = window.setTimeout(() => setImportNotice(null), 4500);
      return;
    }

    const ownerId = user?.uid || 'local';
    const isBulkBatch = supportedFiles.length > 4;
    const samplePageLimit = isBulkBatch ? 2 : 6;
    cancelImportRef.current = false;

    const allSuccessful: NonNullable<Awaited<ReturnType<typeof ingestImportedFile>>>[] = [];
    let pendingBooks: BookMetadata[] = [];
    let pendingChunks: DocumentTextChunk[] = [];
    let pendingCovers: Record<string, string> = {};

    const flushBatchToState = () => {
      if (pendingBooks.length === 0) return;
      const booksBatch = pendingBooks;
      const chunksBatch = pendingChunks;
      const coversBatch = pendingCovers;
      pendingBooks = [];
      pendingChunks = [];
      pendingCovers = {};

      setBooks((prev) => [...booksBatch, ...prev]);
      if (Object.keys(coversBatch).length > 0) {
        setBookCovers((prev) => ({...prev, ...coversBatch}));
      }
      if (chunksBatch.length > 0) {
        setTextChunks((prev) => [...chunksBatch, ...prev]);
      }
    };

    try {
      for (let i = 0; i < supportedFiles.length; i++) {
        if (cancelImportRef.current) break;

        const file = supportedFiles[i];
        setImportProgress({done: i, total: supportedFiles.length, currentName: file.name});
        setImportNotice(
          `Importing ${i + 1} of ${supportedFiles.length}: ${file.name}`,
        );

        const rel = (file as File & {webkitRelativePath?: string}).webkitRelativePath;
        const explicitFolder = rel && rel.includes('/') ? undefined : fallbackFolder;

        try {
          let diskRelPath =
            importOptions?.fromWatchedDiskScan && rel ? normalizeDiskRelPath(rel) : undefined;
          if (!importOptions?.fromWatchedDiskScan && loadWatchedFolderMeta()) {
            const diskBuf = await file.arrayBuffer().catch(() => null);
            if (diskBuf) {
              const written = await writeBinaryToLinkedDiskFolder(
                diskBuf,
                file.name,
                explicitFolder || '/Local Drive',
              );
              if (written.diskRelPath) diskRelPath = written.diskRelPath;
            }
          }
          const res = await ingestImportedFile(file, ownerId, explicitFolder, {
            samplePageLimit,
            diskRelPath,
          });
          if (res) {
            allSuccessful.push(res);
            pendingBooks.unshift(res.book);
            pendingChunks.push(...res.chunks);
            if (res.coverDataUrl) pendingCovers[res.book.id] = res.coverDataUrl;
            enqueueCloudSync(async (uid) => {
              await syncBookToCloud(uid, res.book);
              cloudPushedBookIdsRef.current.add(res.book.id);
            });
          }
        } catch (err) {
          console.warn(`Skipped ${file.name} during import:`, err);
        }

        if (pendingBooks.length >= 4) {
          flushBatchToState();
        }

        // Yield to UI event loop & GC between files so CPU/RAM stay bounded
        if (i < supportedFiles.length - 1) {
          await new Promise((r) => window.setTimeout(r, isBulkBatch ? 24 : 8));
        }
      }

      flushBatchToState();
    } finally {
      setImportProgress(null);
    }

    if (allSuccessful.length > 0) {
      const wasCancelled = cancelImportRef.current;
      setImportNotice(
        wasCancelled
          ? `Import stopped early — saved ${allSuccessful.length} of ${supportedFiles.length} documents.`
          : `Imported ${allSuccessful.length} document${allSuccessful.length > 1 ? 's' : ''} into your library.`,
      );
      scheduleAutoBackup();

      // Only auto-run deep background text indexing for small imports (1..6 docs) so bulk imports stay lightweight
      const pendingIndex = allSuccessful.filter((r) => r.needsFullIndex);
      if (pendingIndex.length > 0 && allSuccessful.length <= 6) {
        window.setTimeout(() => {
          void (async () => {
            for (const item of pendingIndex) {
              const fullChunks = await indexRemainingBookChunks(item.book, item.chunks);
              if (fullChunks.length > item.chunks.length) {
                setTextChunks((prev) => [
                  ...prev.filter((c) => c.bookId !== item.book.id),
                  ...fullChunks,
                ]);
              }
              await new Promise((r) => window.setTimeout(r, 250));
            }
          })();
        }, 300);
      }
    } else {
      setImportNotice(
        cancelImportRef.current
          ? 'Import cancelled.'
          : 'No supported PDF, EPUB, or DjVu files could be imported.',
      );
    }
    importNoticeTimerRef.current = window.setTimeout(() => setImportNotice(null), 4500);
  };

  const handleImportDirectory = async () => {
    const win = window as unknown as {
      showDirectoryPicker?: () => Promise<DirectoryHandleLike>;
    };
    if (typeof win.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await win.showDirectoryPicker();
        const collected: File[] = [];
        const walk = async (handle: DirectoryHandleLike | FileSystemHandleLike, prefix: string) => {
          if (!handle.values) return;
          for await (const entry of handle.values()) {
            if (entry.kind === 'file' && entry.getFile) {
              if (!detectSupportedBookFormat(entry.name)) continue;
              const f = await entry.getFile();
              Object.defineProperty(f, 'webkitRelativePath', {
                value: `${prefix}/${f.name}`,
                configurable: true,
              });
              collected.push(f);
            } else if (entry.kind === 'directory') {
              await walk(entry, `${prefix}/${entry.name}`);
            }
          }
        };
        await walk(dirHandle, dirHandle.name);
        await handleImportFileList(collected);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    folderInputRef.current?.click();
  };

  const handleAddConvertedToLibrary = async (
    buffer: ArrayBuffer,
    filename: string,
    targetFolder: string,
  ): Promise<BookMetadata | null> => {
    const ownerId = user?.uid || 'local';
    const diskWrite = await writeBinaryToLinkedDiskFolder(buffer, filename, targetFolder);
    const res = await ingestImportedBuffer(buffer, filename, ownerId, targetFolder, {
      diskRelPath: diskWrite.diskRelPath,
    });
    if (!res) return null;

    setBooks((prev) => [res.book, ...prev]);
    if (res.coverDataUrl) {
      setBookCovers((prev) => ({...prev, [res.book.id]: res.coverDataUrl!}));
    }
    setTextChunks((prev) => [...res.chunks, ...prev]);
    enqueueCloudSync(async (uid) => {
      await syncBookToCloud(uid, res.book);
      cloudPushedBookIdsRef.current.add(res.book.id);
    });
    scheduleAutoBackup();
    setImportNotice(
      diskWrite.diskRelPath
        ? `Saved "${res.book.title}" to Library shelf and synced to hard-disk folder.`
        : `Added "${res.book.title}" to your library.`,
    );
    window.setTimeout(() => setImportNotice(null), 4500);
    return res.book;
  };

  const handleOpenBook = (
    book: BookMetadata,
    targetPage?: number,
    rightTab: 'typography' | 'translate' | 'course' | null = null,
  ) => {
    const pageToOpen = targetPage || book.currentPage || 1;
    const updated: BookMetadata = {
      ...book,
      currentPage: pageToOpen,
      progress: calculateProgress(pageToOpen, book.pageCount),
      lastOpenedAt: Date.now(),
      updatedAtMs: Date.now(),
    };
    setBooks((prev) => prev.map((b) => (b.id === book.id ? updated : b)));
    void saveBookLocal(updated);
    enqueueCloudSync(async (uid) => {
      await syncBookToCloud(uid, updated);
      cloudPushedBookIdsRef.current.add(updated.id);
    });
    setReaderInitialRightTab(rightTab);
    setReaderMinimized(false);
    setTabState((prev) => openBookInTabs(prev, book.id));
  };

  const handleSwitchReaderTab = (bookId: string) => {
    setReaderInitialRightTab(null);
    setReaderMinimized(false);
    setTabState((prev) => openBookInTabs(prev, bookId));
  };

  const handleCloseReaderTab = (bookId: string) => {
    setTabState((prev) => {
      const next = closeBookInTabs(prev, bookId);
      if (next.openTabIds.length === 0) {
        setReaderMinimized(false);
      }
      return next;
    });
  };

  const handleUpdateProgress = useCallback(
    (bookId: string, page: number, pageCount: number) => {
      setBooks((prev) =>
        prev.map((b) => {
          if (b.id !== bookId) return b;
          const updated: BookMetadata = {
            ...b,
            pageCount: Math.max(1, pageCount),
            currentPage: Math.max(1, Math.min(page, pageCount)),
            progress: calculateProgress(page, pageCount),
            lastOpenedAt: Date.now(),
            updatedAtMs: Date.now(),
          };
          void saveBookLocal(updated);
          enqueueCloudSync(async (uid) => {
            await syncBookToCloud(uid, updated);
            cloudPushedBookIdsRef.current.add(updated.id);
          });
          return updated;
        }),
      );
      scheduleAutoBackup();
    },
    [enqueueCloudSync, scheduleAutoBackup],
  );

  const handleToggleFavorite = (book: BookMetadata) => {
    const updated = {...book, isFavorite: !book.isFavorite, updatedAtMs: Date.now()};
    setBooks((prev) => prev.map((b) => (b.id === book.id ? updated : b)));
    void saveBookLocal(updated);
    enqueueCloudSync(async (uid) => {
      await syncBookToCloud(uid, updated);
      cloudPushedBookIdsRef.current.add(updated.id);
    });
    scheduleAutoBackup();
  };

  const handleToggleOfflinePin = async (book: BookMetadata) => {
    const updated = {...book, offlinePinned: !book.offlinePinned, updatedAtMs: Date.now()};
    setBooks((prev) => prev.map((b) => (b.id === book.id ? updated : b)));
    await saveBookLocal(updated);
    enqueueCloudSync(async (uid) => {
      await syncBookToCloud(uid, updated);
      cloudPushedBookIdsRef.current.add(updated.id);
    });
    scheduleAutoBackup();
  };

  const handleDeleteBook = async (book: BookMetadata, options?: {skipDiskDelete?: boolean}) => {
    setTabState((prev) => closeBookInTabs(prev, book.id));
    setBooks((prev) => prev.filter((b) => b.id !== book.id));
    setBookCovers((prev) => {
      const next = {...prev};
      delete next[book.id];
      return next;
    });
    setAnnotations((prev) => prev.filter((a) => a.bookId !== book.id));
    setCourses((prev) => prev.filter((c) => c.bookId !== book.id));
    setTextChunks((prev) => prev.filter((t) => t.bookId !== book.id));
    await deleteBookLocal(book.id);

    if (!options?.skipDiskDelete && book.diskRelPath) {
      const meta = loadWatchedFolderMeta();
      const normRel = normalizeDiskRelPath(book.diskRelPath);
      const bridge = getElectronDesktopBridge();
      if (meta?.electronFolderPath && bridge?.deleteFolderFile) {
        const subRel = normRel.startsWith(`${meta.folderName}/`)
          ? normRel.slice(meta.folderName.length + 1)
          : normRel;
        await bridge.deleteFolderFile(meta.electronFolderPath, subRel).catch(() => false);
      } else if (watchedDirHandleRef.current) {
        await deleteFileFromWebDirectoryHandle(watchedDirHandleRef.current, normRel).catch(() => false);
      }
      if (meta) {
        const nextMeta: WatchedFolderSnapshotMeta = {
          ...meta,
          syncedRelPaths: meta.syncedRelPaths.filter(
            (p) => normalizeDiskRelPath(p).toLowerCase() !== normRel.toLowerCase(),
          ),
        };
        setWatchedFolderMeta(nextMeta);
        saveWatchedFolderMeta(nextMeta);
      }
    }

    enqueueCloudSync(async (uid) => {
      await deleteBookFromCloud(uid, book.id);
      cloudPushedBookIdsRef.current.delete(book.id);
    });
    scheduleAutoBackup();
  };

  const handleScanBookHashes = useCallback(async (): Promise<BookMetadata[]> => {
    const enriched = await scanAndBackfillBookHashes(books);
    setBooks(enriched);
    return enriched;
  }, [books]);

  const handleDeleteDuplicates = async (
    removals: {removeBook: BookMetadata; keepBookId: string}[],
    preserveAnnotations: boolean,
  ) => {
    if (removals.length === 0) return;
    const removeIds = new Set(removals.map((r) => r.removeBook.id));
    const keepMap = new Map(removals.map((r) => [r.removeBook.id, r.keepBookId]));
    const bookById = new Map(books.map((b) => [b.id, b]));

    if (preserveAnnotations) {
      const toMigrate = annotations.filter((a) => removeIds.has(a.bookId));
      const migrated: Annotation[] = [];
      for (const oldAnn of toMigrate) {
        const targetBookId = keepMap.get(oldAnn.bookId);
        if (!targetBookId || !bookById.has(targetBookId)) continue;
        const now = Date.now();
        const nextAnn: Annotation = {
          ...oldAnn,
          id: sanitizeId(`ann_${now}_${Math.random().toString(36).slice(2, 6)}`),
          bookId: targetBookId,
          createdAtMs: oldAnn.createdAtMs || now,
          updatedAtMs: now,
        };
        migrated.push(nextAnn);
        await saveAnnotationLocal(nextAnn);
        await deleteAnnotationLocal(oldAnn.id);
        enqueueCloudSync(async (uid) => {
          await ensureParentBookSynced(uid, nextAnn.bookId);
          await syncAnnotationToCloud(uid, nextAnn);
          await deleteAnnotationFromCloud(uid, oldAnn.id);
        });
      }
      if (migrated.length > 0) {
        setAnnotations((prev) => [
          ...migrated,
          ...prev.filter((a) => !removeIds.has(a.bookId)),
        ]);
      }
    }

    for (const item of removals) {
      if (openBookId === item.removeBook.id) {
        setTabState((prev) => openBookInTabs(prev, item.keepBookId));
      }
      await handleDeleteBook(item.removeBook, {skipDiskDelete: true});
    }

    if (importNoticeTimerRef.current) {
      window.clearTimeout(importNoticeTimerRef.current);
      importNoticeTimerRef.current = null;
    }
    setImportNotice(
      `Removed ${removals.length} duplicate ${removals.length === 1 ? 'entry' : 'entries'} from your DocuTrack library.`,
    );
    importNoticeTimerRef.current = window.setTimeout(() => setImportNotice(null), 4500);
  };

  const handleAddAnnotation = (
    draft: Omit<Annotation, 'id' | 'ownerId' | 'createdAtMs' | 'updatedAtMs'>,
  ) => {
    const now = Date.now();
    const ann: Annotation = {
      ...draft,
      id: sanitizeId(`ann_${now}`),
      ownerId: user?.uid || 'local',
      createdAtMs: now,
      updatedAtMs: now,
    };
    setAnnotations((prev) => [ann, ...prev]);
    void saveAnnotationLocal(ann);
    enqueueCloudSync(async (uid) => {
      await ensureParentBookSynced(uid, ann.bookId);
      await syncAnnotationToCloud(uid, ann);
    });
    scheduleAutoBackup();
  };

  const handleUpdateAnnotation = (
    id: string,
    patch: Partial<Pick<Annotation, 'note' | 'color' | 'tags'>>,
  ) => {
    setAnnotations((prev) =>
      prev.map((a) => {
        if (a.id !== id) return a;
        const updated: Annotation = {...a, ...patch, updatedAtMs: Date.now()};
        void saveAnnotationLocal(updated);
        enqueueCloudSync(async (uid) => {
          await ensureParentBookSynced(uid, updated.bookId);
          await syncAnnotationToCloud(uid, updated);
        });
        return updated;
      }),
    );
    scheduleAutoBackup();
  };

  const handleDeleteAnnotation = (id: string) => {
    setAnnotations((prev) => prev.filter((a) => a.id !== id));
    void deleteAnnotationLocal(id);
    enqueueCloudSync(async (uid) => {
      await deleteAnnotationFromCloud(uid, id);
    });
    scheduleAutoBackup();
  };

  const handleUpdatePreferences = (nextPrefs: ReaderPreferences) => {
    const stamped = {...nextPrefs, updatedAtMs: Date.now()};
    setPreferences(stamped);
    void savePreferencesLocal(stamped);
    enqueueCloudSync(async (uid) => {
      await syncPreferencesToCloud(uid, stamped);
    });
  };

  const handleRecordReadingActivity = useCallback(
    (pagesDelta: number, minutesDelta: number) => {
      setReadingGoal((prev) => {
        const next = recordReadingActivity(prev, pagesDelta, minutesDelta);
        void saveReadingGoalLocal(next);
        enqueueCloudSync(async (uid) => {
          await syncReadingGoalToCloud(uid, next);
        });
        return next;
      });
      scheduleAutoBackup();
    },
    [enqueueCloudSync, scheduleAutoBackup],
  );

  const handleUpdateGoalTargets = (targets: {
    dailyPagesTarget: number;
    weeklyMinutesTarget: number;
    yearlyBooksTarget: number;
  }) => {
    setReadingGoal((prev) => {
      const next: ReadingGoal = {
        ...prev,
        ...targets,
        updatedAtMs: Date.now(),
      };
      void saveReadingGoalLocal(next);
      enqueueCloudSync(async (uid) => {
        await syncReadingGoalToCloud(uid, next);
      });
      return next;
    });
    scheduleAutoBackup();
  };

  const handleResetReadingStats = (scope: '7days' | '30days' | 'all') => {
    setReadingGoal((prev) => {
      const next = resetRecentReadingStats(prev, scope);
      void saveReadingGoalLocal(next);
      enqueueCloudSync(async (uid) => {
        await syncReadingGoalToCloud(uid, next);
      });
      return next;
    });
    scheduleAutoBackup();
  };

  const handleRunSemanticSearch = async (query: string) => {
    setSemanticLoading(true);
    const runLocalOrRustSearch = async (): Promise<{hits: SemanticSearchResult[]; label: string}> => {
      if (isTauriRuntime()) {
        try {
          const rustChunks = await nativeTauriApi.searchTextChunks(query, 24);
          if (rustChunks.length > 0) {
            const hits = searchLocalSemanticChunks(query, rustChunks);
            if (hits.length > 0) {
              return {hits, label: 'Rust SQLite FTS5 BM25 Index'};
            }
          }
        } catch {
          // Fall through to in-memory semantic index
        }
      }
      return {
        hits: searchLocalSemanticChunks(query, textChunks),
        label: 'Offline Local Semantic Index',
      };
    };

    if (!isOnline || simulatedOffline) {
      const {hits, label} = await runLocalOrRustSearch();
      setSemanticResults(hits);
      setSemanticSourceLabel(label);
      setSemanticLoading(false);
      return;
    }

    try {
      const res = await fetch('/api/ai/semantic-search', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({query, chunks: textChunks}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Semantic search error');
      setSemanticResults(data.results || []);
      setSemanticSourceLabel('Gemini Semantic Embedding Index');
    } catch {
      const {hits, label} = await runLocalOrRustSearch();
      setSemanticResults(hits);
      setSemanticSourceLabel(label === 'Rust SQLite FTS5 BM25 Index' ? label : 'Local Semantic Fallback (API unavailable)');
    } finally {
      setSemanticLoading(false);
    }
  };

  const handleUpdateLocalAiConfig = (next: LocalAiConfig) => {
    setLocalAiConfig(next);
    saveLocalAiConfig(next);
  };

  const handleGenerateCourse = async (
    book: BookMetadata,
    mode: 'course' | 'summary',
    textContent: string,
  ): Promise<StudyCourse | null> => {
    const data = await generateCourseWithProvider(localAiConfig, {
      title: book.title,
      author: book.author,
      content: textContent,
      mode,
    });

    const now = Date.now();
    const course: StudyCourse = {
      id: sanitizeId(`course_${book.id}_${now}`),
      ownerId: user?.uid || 'local',
      bookId: book.id,
      title: data.title || `${book.title} — Study Course`,
      summary: data.summary || '',
      keyConcepts: Array.isArray(data.keyConcepts) ? data.keyConcepts : [],
      modules: Array.isArray(data.modules) ? data.modules : [],
      createdAtMs: now,
      updatedAtMs: now,
    };
    setCourses((prev) => [course, ...prev.filter((c) => c.bookId !== book.id)]);
    await saveCourseLocal(course);
    enqueueCloudSync(async (uid) => {
      await ensureParentBookSynced(uid, course.bookId);
      await syncCourseToCloud(uid, course);
    });
    scheduleAutoBackup();
    return course;
  };

  const handleSyncAllToCloud = async () => {
    if (!user) return;
    if (!isOnline || simulatedOffline) {
      setSyncStatus('Offline mode — library is saved locally and will sync when online.');
      return;
    }
    setSyncStatus('Checking Firestore connection...');
    await enableCloudNetwork();
    const reachable = await testConnection();
    if (!reachable) {
      setCloudReachable(false);
      setSyncStatus('Cloud Firestore unreachable — changes remain safely stored locally in IndexedDB.');
      return;
    }
    setCloudReachable(true);
    setSyncStatus('Synchronizing library to Firestore...');
    try {
      await ensureUserProfile(user);
      for (const b of books) {
        await syncBookToCloud(user.uid, b);
        cloudPushedBookIdsRef.current.add(b.id);
      }
      for (const a of annotations) {
        await ensureParentBookSynced(user.uid, a.bookId);
        await syncAnnotationToCloud(user.uid, a);
      }
      for (const c of courses) {
        await ensureParentBookSynced(user.uid, c.bookId);
        await syncCourseToCloud(user.uid, c);
      }
      await syncPreferencesToCloud(user.uid, preferences);
      await syncReadingGoalToCloud(user.uid, readingGoal);
      setSyncStatus(`Synchronized ${books.length} books & ${annotations.length} notes at ${new Date().toLocaleTimeString()}`);
    } catch (err) {
      setSyncStatus(err instanceof Error ? err.message : 'Cloud sync failed');
    }
  };

  const handleDownloadBackupFile = async (backupId?: string) => {
    const archive = backupId
      ? await getBackupArchiveById(backupId)
      : (await createLocalBackupSnapshot('manual', 'Exported Archive File')).archive;
    if (!archive) return;

    const blob = new Blob([JSON.stringify(archive, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `docutrack-library-${new Date(archive.exportedAtMs).toISOString().slice(0, 10)}.docutrack-backup.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreBackupFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text());
      if (!validateBackupArchive(parsed)) {
        setImportNotice('Invalid backup archive format.');
        return;
      }
      await restoreFromArchive(parsed);
      const refreshed = await initializeLibraryStore();
      setBooks(refreshed.books);
      setAnnotations(refreshed.annotations);
      setCourses(refreshed.courses);
      setPreferences(refreshed.preferences);
      setReadingGoal(refreshed.readingGoal);
      setTextChunks(refreshed.textChunks);
      setImportNotice(`Restored ${refreshed.books.length} books from backup archive.`);
    } catch {
      setImportNotice('Failed to parse backup JSON file.');
    }
    window.setTimeout(() => setImportNotice(null), 4000);
  };

  const handleRestoreSnapshot = async (backupId: string) => {
    const archive = await getBackupArchiveById(backupId);
    if (!archive) return;
    await restoreFromArchive(archive);
    const refreshed = await initializeLibraryStore();
    setBooks(refreshed.books);
    setAnnotations(refreshed.annotations);
    setCourses(refreshed.courses);
    setPreferences(refreshed.preferences);
    setReadingGoal(refreshed.readingGoal);
    setImportNotice('Restored library state from local snapshot.');
    window.setTimeout(() => setImportNotice(null), 4000);
  };

  const handleLinkLocalBackupFolder = async () => {
    const win = window as unknown as {
      showDirectoryPicker?: (opts?: {mode?: string}) => Promise<DirectoryHandleLike>;
    };
    if (!win.showDirectoryPicker) return;
    try {
      const handle = await win.showDirectoryPicker({mode: 'readwrite'});
      backupDirHandleRef.current = handle;
      setLinkedBackupDirName(handle.name);
      await runBackupSnapshot('manual');
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        console.warn('Directory link cancelled or unavailable:', err);
      }
    }
  };

  const handleUpdateCustomCloudConfig = (next: CustomCloudConfig, persistSecret: boolean) => {
    setCustomCloudConfig(next);
    saveCustomCloudConfig(next, persistSecret);
  };

  const handleTestCustomCloud = async (): Promise<{ok: boolean; message: string}> => {
    if (!isOnline || simulatedOffline) {
      return {ok: false, message: 'Disable Offline Reading Mode to test your remote storage endpoint.'};
    }
    setCustomCloudBusy(true);
    try {
      return await testCustomCloudConnection(customCloudConfig);
    } catch (err) {
      return {ok: false, message: err instanceof Error ? err.message : 'Connection test failed.'};
    } finally {
      setCustomCloudBusy(false);
    }
  };

  const handlePullCustomCloud = async () => {
    if (!isOnline || simulatedOffline) {
      setCustomCloudStatus('Offline mode active — reconnect to pull from custom cloud storage.');
      return;
    }
    setCustomCloudBusy(true);
    setCustomCloudStatus('Pulling remote library archive...');
    try {
      const remote = await pullFromCustomCloud(customCloudConfig);
      if (!remote.found || !remote.archive) {
        setCustomCloudStatus('No remote DocuTrack archive found at this endpoint yet.');
        return;
      }
      const {archive: localArchive} = await createLocalBackupSnapshot('auto', 'Pre-Pull Local State');
      const merged = mergeLibraryArchives(localArchive, remote.archive);
      await restoreFromArchive(merged);
      const refreshed = await initializeLibraryStore();
      setBooks(refreshed.books);
      setBookCovers(refreshed.covers);
      setAnnotations(refreshed.annotations);
      setCourses(refreshed.courses);
      setPreferences(refreshed.preferences);
      setReadingGoal(refreshed.readingGoal);
      setTextChunks(refreshed.textChunks);
      const nextCfg: CustomCloudConfig = {...customCloudConfig, lastSyncedAtMs: Date.now()};
      setCustomCloudConfig(nextCfg);
      saveCustomCloudConfig(nextCfg, Boolean(nextCfg.secret));
      setCustomCloudStatus(
        `Merged ${merged.books.length} books & ${merged.annotations.length} annotations from remote storage.`,
      );
    } catch (err) {
      setCustomCloudStatus(err instanceof Error ? err.message : 'Pull from custom cloud failed.');
    } finally {
      setCustomCloudBusy(false);
    }
  };

  const handleSyncCustomCloud = async () => {
    if (!isOnline || simulatedOffline) {
      setCustomCloudStatus('Offline mode active — changes remain safely in IndexedDB.');
      return;
    }
    setCustomCloudBusy(true);
    setCustomCloudStatus('Synchronizing with custom cloud storage...');
    try {
      const {archive: localArchive} = await createLocalBackupSnapshot('manual', 'Custom Cloud Sync Snapshot');
      let payloadToPush = localArchive;

      try {
        const remote = await pullFromCustomCloud(customCloudConfig);
        if (remote.found && remote.archive) {
          payloadToPush = mergeLibraryArchives(localArchive, remote.archive);
          await restoreFromArchive(payloadToPush);
          const refreshed = await initializeLibraryStore();
          setBooks(refreshed.books);
          setBookCovers(refreshed.covers);
          setAnnotations(refreshed.annotations);
          setCourses(refreshed.courses);
          setPreferences(refreshed.preferences);
          setReadingGoal(refreshed.readingGoal);
          setTextChunks(refreshed.textChunks);
        }
      } catch (pullErr) {
        // Proceed with push if file does not exist yet (404 handled cleanly inside pullFromCustomCloud)
        throw pullErr;
      }

      const pushRes = await pushToCustomCloud(customCloudConfig, payloadToPush);
      const nextCfg: CustomCloudConfig = {...customCloudConfig, lastSyncedAtMs: Date.now()};
      setCustomCloudConfig(nextCfg);
      saveCustomCloudConfig(nextCfg, Boolean(nextCfg.secret));
      setCustomCloudStatus(
        `Synced ${payloadToPush.books.length} books & ${payloadToPush.annotations.length} notes (${Math.round(
          pushRes.uploadedBytes / 1024,
        )} KB) to custom cloud.`,
      );
    } catch (err) {
      setCustomCloudStatus(err instanceof Error ? err.message : 'Custom cloud sync failed.');
    } finally {
      setCustomCloudBusy(false);
    }
  };

  // GitHub Repository Sync Handlers
  const handleUpdateGitHubConfig = (next: GitHubSyncConfig, persistToken: boolean) => {
    setGithubConfig(next);
    saveGitHubSyncConfig(next, persistToken);
  };

  const handleTestGitHub = async (): Promise<{ok: boolean; message: string}> => {
    if (!isOnline || simulatedOffline) {
      return {ok: false, message: 'Disable Offline Reading Mode to test GitHub repository connectivity.'};
    }
    setGithubBusy(true);
    try {
      return await testGitHubRepoConnection(githubConfig);
    } catch (err) {
      return {ok: false, message: err instanceof Error ? err.message : 'GitHub connection test failed.'};
    } finally {
      setGithubBusy(false);
    }
  };

  const handlePullGitHub = async () => {
    if (!isOnline || simulatedOffline) {
      setGithubStatus('Offline mode active — reconnect to pull from GitHub.');
      return;
    }
    setGithubBusy(true);
    setGithubStatus('Pulling library snapshot from GitHub repository...');
    try {
      const remote = await pullFromGitHubRepo(githubConfig);
      if (!remote.found || !remote.archive) {
        setGithubStatus('No DocuTrack sync file found in this repository/branch yet.');
        return;
      }
      const {archive: localArchive} = await createLocalBackupSnapshot('auto', 'Pre-GitHub Pull State');
      const merged = mergeLibraryArchives(localArchive, remote.archive);
      await restoreFromArchive(merged);
      const refreshed = await initializeLibraryStore();
      setBooks(refreshed.books);
      setBookCovers(refreshed.covers);
      setAnnotations(refreshed.annotations);
      setCourses(refreshed.courses);
      setPreferences(refreshed.preferences);
      setReadingGoal(refreshed.readingGoal);
      setTextChunks(refreshed.textChunks);
      const nextCfg: GitHubSyncConfig = {...githubConfig, lastSyncedAtMs: Date.now()};
      setGithubConfig(nextCfg);
      saveGitHubSyncConfig(nextCfg, Boolean(nextCfg.token));
      setGithubStatus(
        `Merged ${merged.books.length} books & ${merged.annotations.length} annotations from ${githubConfig.owner}/${githubConfig.repo}.`,
      );
    } catch (err) {
      setGithubStatus(err instanceof Error ? err.message : 'Pull from GitHub failed.');
    } finally {
      setGithubBusy(false);
    }
  };

  const handleSyncGitHub = async () => {
    if (!isOnline || simulatedOffline) {
      setGithubStatus('Offline mode active — changes remain safely stored locally.');
      return;
    }
    setGithubBusy(true);
    setGithubStatus('Synchronizing library with GitHub repository...');
    try {
      const {archive: localArchive} = await createLocalBackupSnapshot('manual', 'GitHub Repo Sync Snapshot');
      const result = await syncWithGitHubRepo(githubConfig, localArchive);
      await restoreFromArchive(result.mergedArchive);
      const refreshed = await initializeLibraryStore();
      setBooks(refreshed.books);
      setBookCovers(refreshed.covers);
      setAnnotations(refreshed.annotations);
      setCourses(refreshed.courses);
      setPreferences(refreshed.preferences);
      setReadingGoal(refreshed.readingGoal);
      setTextChunks(refreshed.textChunks);
      const nextCfg: GitHubSyncConfig = {...githubConfig, lastSyncedAtMs: Date.now()};
      setGithubConfig(nextCfg);
      saveGitHubSyncConfig(nextCfg, Boolean(nextCfg.token));
      setGithubStatus(
        `Committed ${result.mergedArchive.books.length} books & ${result.mergedArchive.annotations.length} notes (${Math.round(
          result.uploadedBytes / 1024,
        )} KB) to ${githubConfig.owner}/${githubConfig.repo}.`,
      );
    } catch (err) {
      setGithubStatus(err instanceof Error ? err.message : 'GitHub repository sync failed.');
    } finally {
      setGithubBusy(false);
    }
  };

  // Auto-pull & merge from GitHub Repository once on startup when configured
  const githubBootPulledRef = useRef(false);
  useEffect(() => {
    if (
      !initialized ||
      githubBootPulledRef.current ||
      !githubConfig.enabled ||
      !githubConfig.owner.trim() ||
      !githubConfig.repo.trim() ||
      !isOnline ||
      simulatedOffline
    ) {
      return;
    }
    githubBootPulledRef.current = true;
    void (async () => {
      try {
        const remote = await pullFromGitHubRepo(githubConfig);
        if (!remote.found || !remote.archive) return;
        const {archive: localArchive} = await createLocalBackupSnapshot('auto', 'Pre-GitHub Boot Merge');
        const merged = mergeLibraryArchives(localArchive, remote.archive);
        await restoreFromArchive(merged);
        const refreshed = await initializeLibraryStore();
        setBooks(refreshed.books);
        setBookCovers(refreshed.covers);
        setAnnotations(refreshed.annotations);
        setCourses(refreshed.courses);
        setPreferences(refreshed.preferences);
        setReadingGoal(refreshed.readingGoal);
        setTextChunks(refreshed.textChunks);
        setGithubStatus(
          `Synced ${merged.books.length} books & ${merged.annotations.length} notes from ${githubConfig.owner}/${githubConfig.repo}.`,
        );
      } catch (err) {
        setGithubStatus(
          `GitHub startup sync warning: ${err instanceof Error ? err.message : 'Could not reach repo'}`,
        );
      }
    })();
  }, [initialized, githubConfig, isOnline, simulatedOffline]);

  // Two-Way Watched Hard-Disk Folder <-> Bookshelf Sync (Electron native IPC + Web File System Access)
  const scanWatchedFolderNow = useCallback(async (silent = false) => {
    if (silent && typeof document !== 'undefined' && document.hidden) return;
    const currentMeta = loadWatchedFolderMeta();
    const bridge = getElectronDesktopBridge();
    const useElectron = Boolean(currentMeta?.electronFolderPath && bridge?.scanFolder);
    const handle = watchedDirHandleRef.current;
    if ((!useElectron && !handle) || watchedScanLockRef.current || importProgressRef.current) return;

    watchedScanLockRef.current = true;
    if (!silent) setWatchedFolderBusy(true);
    try {
      let folderDisplayName = currentMeta?.folderName || handle?.name || 'Watched Folder';
      let newFiles: File[] = [];
      let deletedBookIds: string[] = [];
      let allSignatures: string[] = [];
      let currentRelPaths: string[] = [];
      let skippedMetadataDuplicateCount = 0;

      if (useElectron && currentMeta?.electronFolderPath && bridge?.scanFolder && bridge.readFolderFile) {
        const entries = await bridge.scanFolder(currentMeta.electronFolderPath);
        const mappedEntries = entries
          .filter((item) => Boolean(detectSupportedBookFormat(item.name)))
          .map((item) => ({
            rawRelPath: item.relPath,
            relPath: `${folderDisplayName}/${normalizeDiskRelPath(item.relPath)}`,
            name: item.name,
            size: item.size,
            lastModified: item.lastModified,
          }));

        const metaDiff = diffTwoWayDiskMetadata(
          mappedEntries,
          currentMeta?.knownSignatures || [],
          currentMeta?.syncedRelPaths || [],
          booksRef.current,
        );
        deletedBookIds = metaDiff.deletedBookIds;
        allSignatures = metaDiff.allSignatures;
        currentRelPaths = metaDiff.currentRelPaths;
        skippedMetadataDuplicateCount = metaDiff.skippedMetadataDuplicateCount;

        // Only read binary contents over IPC for genuinely new/modified non-duplicate files
        const newRelSet = new Set(metaDiff.newRelPaths.map((p) => p.toLowerCase()));
        for (const item of mappedEntries) {
          if (!newRelSet.has(item.relPath.toLowerCase())) continue;
          const bytes = await bridge.readFolderFile(currentMeta.electronFolderPath, item.rawRelPath);
          if (!bytes) continue;
          const copyBuf = new Uint8Array(bytes).buffer;
          const fileObj = new File([copyBuf], item.name, {lastModified: item.lastModified});
          Object.defineProperty(fileObj, 'webkitRelativePath', {
            value: item.relPath,
            configurable: true,
          });
          newFiles.push(fileObj);
        }
      } else if (handle) {
        folderDisplayName = handle.name;
        if (handle.queryPermission) {
          let perm = await handle.queryPermission({mode: 'readwrite'});
          if (perm !== 'granted') {
            perm = await handle.queryPermission({mode: 'read'});
          }
          if (perm !== 'granted' && !silent && handle.requestPermission) {
            perm = await handle.requestPermission({mode: 'readwrite'}).catch(async () =>
              handle.requestPermission ? handle.requestPermission({mode: 'read'}) : ('denied' as const),
            );
          }
          if (perm !== 'granted') {
            setWatchedFolderNeedsPermission(true);
            return;
          }
        }
        setWatchedFolderNeedsPermission(false);
        const scannedFiles = await collectSupportedFilesFromDirectoryHandle(handle);
        const webDiff = diffTwoWayDiskSync(
          scannedFiles,
          currentMeta?.knownSignatures || [],
          currentMeta?.syncedRelPaths || [],
          booksRef.current,
        );
        newFiles = webDiff.newFiles;
        deletedBookIds = webDiff.deletedBookIds;
        allSignatures = webDiff.allSignatures;
        currentRelPaths = webDiff.currentRelPaths;
        skippedMetadataDuplicateCount = webDiff.skippedMetadataDuplicateCount;
      }

      for (const delId of deletedBookIds) {
        const target = booksRef.current.find((b) => b.id === delId);
        if (target) {
          await handleDeleteBook(target, {skipDiskDelete: true});
        }
      }

      const {uniqueFiles, skippedDuplicateNames} = await filterNonDuplicateWatchedFiles(
        newFiles,
        booksRef.current,
        getBookBinary,
      );
      const totalSkippedDuplicates = skippedMetadataDuplicateCount + skippedDuplicateNames.length;

      if (uniqueFiles.length > 0) {
        await handleImportFileList(uniqueFiles, undefined, {fromWatchedDiskScan: true});
      }

      if (!silent && totalSkippedDuplicates > 0) {
        if (importNoticeTimerRef.current) window.clearTimeout(importNoticeTimerRef.current);
        setImportNotice(
          uniqueFiles.length > 0
            ? `Synced ${uniqueFiles.length} new file${uniqueFiles.length === 1 ? '' : 's'} from "${folderDisplayName}" (skipped ${totalSkippedDuplicates} duplicate${totalSkippedDuplicates === 1 ? '' : 's'} already in library).`
            : `Watched folder "${folderDisplayName}" checked — skipped ${totalSkippedDuplicates} duplicate file${totalSkippedDuplicates === 1 ? '' : 's'} already in library.`,
        );
        importNoticeTimerRef.current = window.setTimeout(() => setImportNotice(null), 5000);
      }

      const nextMeta: WatchedFolderSnapshotMeta = {
        folderName: folderDisplayName,
        electronFolderPath: currentMeta?.electronFolderPath,
        linkedAtMs: currentMeta?.linkedAtMs || Date.now(),
        lastScanAtMs: Date.now(),
        knownSignatures: allSignatures,
        syncedRelPaths: currentRelPaths,
        autoPollEnabled: currentMeta?.autoPollEnabled ?? true,
      };
      setWatchedFolderMeta(nextMeta);
      saveWatchedFolderMeta(nextMeta);
    } catch (err) {
      if (!silent) {
        console.warn('Watched folder scan failed:', err);
      }
    } finally {
      watchedScanLockRef.current = false;
      if (!silent) setWatchedFolderBusy(false);
    }
  }, []);

  // Rehydrate watched disk folder (Electron native folder or Web DirectoryHandle) after boot
  useEffect(() => {
    if (!initialized) return;
    let cancelled = false;
    void (async () => {
      const meta = loadWatchedFolderMeta();
      if (meta?.electronFolderPath && hasElectronFolderSyncBridge()) {
        if (meta.autoPollEnabled && !cancelled) {
          await scanWatchedFolderNow(true);
        }
        return;
      }
      const handle = await loadWatchedDirectoryHandle();
      if (!handle || cancelled) return;
      watchedDirHandleRef.current = handle;
      if (meta && meta.autoPollEnabled) {
        await scanWatchedFolderNow(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialized, scanWatchedFolderNow]);

  // Background interval & window focus check for two-way disk changes (paused while hidden)
  useEffect(() => {
    if (!initialized || !watchedFolderMeta?.autoPollEnabled) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void scanWatchedFolderNow(true);
    }, 30000);
    const onFocus = () => {
      void scanWatchedFolderNow(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
    };
  }, [initialized, watchedFolderMeta?.autoPollEnabled, scanWatchedFolderNow]);

  const handleLinkWatchedFolder = async () => {
    const bridge = getElectronDesktopBridge();
    if (hasElectronFolderSyncBridge() && bridge?.pickFolder) {
      try {
        setWatchedFolderBusy(true);
        const picked = await bridge.pickFolder();
        if (!picked) {
          setWatchedFolderBusy(false);
          return;
        }
        const initialMeta: WatchedFolderSnapshotMeta = {
          folderName: picked.folderName,
          electronFolderPath: picked.folderPath,
          linkedAtMs: Date.now(),
          lastScanAtMs: 0,
          knownSignatures: [],
          syncedRelPaths: [],
          autoPollEnabled: true,
        };
        setWatchedFolderMeta(initialMeta);
        saveWatchedFolderMeta(initialMeta);
        setWatchedFolderNeedsPermission(false);
        watchedScanLockRef.current = false;
        await scanWatchedFolderNow(false);
        return;
      } finally {
        setWatchedFolderBusy(false);
      }
    }

    const win = window as unknown as {
      showDirectoryPicker?: (opts?: {mode?: 'read' | 'readwrite'}) => Promise<WatchedDirectoryHandleLike>;
    };
    if (typeof win.showDirectoryPicker === 'function') {
      try {
        setWatchedFolderBusy(true);
        let dirHandle: WatchedDirectoryHandleLike;
        try {
          dirHandle = await win.showDirectoryPicker({mode: 'readwrite'});
        } catch (rwErr) {
          if (rwErr instanceof DOMException && rwErr.name === 'AbortError') throw rwErr;
          dirHandle = await win.showDirectoryPicker({mode: 'read'});
        }
        watchedDirHandleRef.current = dirHandle;
        await saveWatchedDirectoryHandle(dirHandle);
        const initialMeta: WatchedFolderSnapshotMeta = {
          folderName: dirHandle.name,
          linkedAtMs: Date.now(),
          lastScanAtMs: 0,
          knownSignatures: [],
          syncedRelPaths: [],
          autoPollEnabled: true,
        };
        setWatchedFolderMeta(initialMeta);
        saveWatchedFolderMeta(initialMeta);
        setWatchedFolderNeedsPermission(false);
        watchedScanLockRef.current = false;
        await scanWatchedFolderNow(false);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          setWatchedFolderBusy(false);
          return;
        }
        if (err instanceof DOMException && err.name === 'SecurityError') {
          setImportNotice(
            'Two-way persistent folder sync requires opening DocuTrack in its own browser tab or desktop app; importing folder contents now.',
          );
          if (importNoticeTimerRef.current) window.clearTimeout(importNoticeTimerRef.current);
          importNoticeTimerRef.current = window.setTimeout(() => setImportNotice(null), 5500);
        }
      } finally {
        setWatchedFolderBusy(false);
      }
    }
    folderInputRef.current?.click();
  };

  const handleUnlinkWatchedFolder = async () => {
    watchedDirHandleRef.current = null;
    await saveWatchedDirectoryHandle(null);
    setWatchedFolderMeta(null);
    setWatchedFolderNeedsPermission(false);
    saveWatchedFolderMeta(null);
  };

  const handleToggleWatchedAutoPoll = () => {
    if (!watchedFolderMeta) return;
    const next: WatchedFolderSnapshotMeta = {
      ...watchedFolderMeta,
      autoPollEnabled: !watchedFolderMeta.autoPollEnabled,
    };
    setWatchedFolderMeta(next);
    saveWatchedFolderMeta(next);
  };

  const effectiveOffline = !isOnline || simulatedOffline;
  const darkActive = isDarkUiTheme(preferences.uiTheme);
  const currentWorkspaceMeta = WORKSPACE_ITEMS.find((w) => w.id === activeTab) || WORKSPACE_ITEMS[0];

  const commandPaletteItems = useMemo(
    () => buildCommandPaletteItems(books, darkActive, effectiveOffline),
    [books, darkActive, effectiveOffline],
  );

  if (!initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center app-shell-bg text-sm opacity-75">
        Opening DocuTrack Library...
      </div>
    );
  }

  // Full-Viewport Multi-Tab Document Reader (when not minimized to bookshelf)
  if (openBook && !readerMinimized) {
    return (
      <ReaderView
        book={openBook}
        openTabBooks={openTabBooks}
        annotations={annotations}
        courses={courses}
        preferences={preferences}
        isOnline={isOnline}
        simulatedOffline={simulatedOffline}
        allowLocalOffline={localAiConfig.provider !== 'gemini'}
        localAiConfig={localAiConfig}
        initialRightTab={readerInitialRightTab}
        onBack={() => {
          setReaderMinimized(false);
          setTabState((prev) => ({...prev, activeTabId: null}));
        }}
        onMinimize={() => setReaderMinimized(true)}
        onSwitchTab={handleSwitchReaderTab}
        onCloseTab={handleCloseReaderTab}
        onUpdateProgress={handleUpdateProgress}
        onUpdatePreferences={handleUpdatePreferences}
        onAddAnnotation={handleAddAnnotation}
        onUpdateAnnotation={handleUpdateAnnotation}
        onDeleteAnnotation={handleDeleteAnnotation}
        onGenerateCourse={handleGenerateCourse}
        onRecordReadingSession={handleRecordReadingActivity}
      />
    );
  }

  const handleSelectCommandPaletteItem = (item: CommandPaletteItem) => {
    setCommandPaletteOpen(false);
    if (item.id.startsWith('nav:')) {
      const targetTab = item.id.slice(4) as WorkspaceTab;
      setActiveTab(targetTab);
      return;
    }
    if (item.id.startsWith('book:')) {
      const bookId = item.id.slice(5);
      const targetBook = books.find((b) => b.id === bookId);
      if (targetBook) handleOpenBook(targetBook);
      return;
    }
    switch (item.id) {
      case 'action:import':
        setImportModalOpen(true);
        break;
      case 'action:guide':
        setQuickGuideOpen(true);
        break;
      case 'action:appearance':
        setAppearanceOpen(true);
        break;
      case 'action:toggle-dark':
        handleUpdatePreferences({
          ...preferences,
          uiTheme: darkActive ? 'light' : 'dark',
          updatedAtMs: Date.now(),
        });
        break;
      case 'action:toggle-offline':
        setSimulatedOffline((prev) => !prev);
        break;
      case 'action:duplicates':
        setDuplicatesOpen(true);
        break;
      case 'action:updates':
        setUpdatesOpen(true);
        break;
    }
  };

  const dismissTipBar = () => {
    setTipDismissed(true);
    try {
      window.localStorage.setItem('docutrack_tip_dismissed', '1');
    } catch {
      // ignore
    }
  };

  const workspaceIcons: Record<WorkspaceTab, React.ReactNode> = {
    library: <Library className="w-4 h-4" aria-hidden="true" />,
    downloads: <Globe className="w-4 h-4" aria-hidden="true" />,
    courses: <GraduationCap className="w-4 h-4" aria-hidden="true" />,
    convert: <RefreshCw className="w-4 h-4" aria-hidden="true" />,
    goals: <Target className="w-4 h-4" aria-hidden="true" />,
    sync: <ShieldCheck className="w-4 h-4" aria-hidden="true" />,
  };

  return (
    <div className="h-screen overflow-hidden flex flex-col app-shell-bg">
      {/* Hidden File & Directory Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.epub,.djvu"
        multiple
        onChange={(e) => {
          if (e.target.files) {
            const folder = pendingUploadFolderRef.current;
            pendingUploadFolderRef.current = undefined;
            void handleImportFileList(e.target.files, folder);
          }
          e.target.value = '';
        }}
        className="hidden"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        onChange={(e) => {
          const pickedFiles = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (pickedFiles.length > 0) {
            void (async () => {
              const supported = pickedFiles.filter((f) => Boolean(detectSupportedBookFormat(f.name)));
              const {uniqueFiles, skippedDuplicateNames} = await filterNonDuplicateWatchedFiles(
                supported,
                booksRef.current,
                getBookBinary,
              );
              if (uniqueFiles.length > 0) {
                await handleImportFileList(uniqueFiles);
              } else if (skippedDuplicateNames.length > 0) {
                if (importNoticeTimerRef.current) window.clearTimeout(importNoticeTimerRef.current);
                setImportNotice(
                  `Skipped ${skippedDuplicateNames.length} duplicate file${skippedDuplicateNames.length === 1 ? '' : 's'} already in your library.`,
                );
                importNoticeTimerRef.current = window.setTimeout(() => setImportNotice(null), 4500);
              }
            })();
          }
        }}
        className="hidden"
      />

      {/* Desktop Modals & Palette */}
      <ImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onPickFiles={(targetFolder) => {
          pendingUploadFolderRef.current = targetFolder;
          fileInputRef.current?.click();
        }}
        onPickFolder={() => void handleImportDirectory()}
        onDropFiles={async (files, fallbackFolder) => {
          await handleImportFileList(files, fallbackFolder);
        }}
      />

      <AppearanceDialog
        open={appearanceOpen}
        preferences={preferences}
        onUpdatePreferences={handleUpdatePreferences}
        onClose={() => setAppearanceOpen(false)}
      />

      <DuplicatesModal
        open={duplicatesOpen}
        books={books}
        annotations={annotations}
        onClose={() => setDuplicatesOpen(false)}
        onScanHashes={handleScanBookHashes}
        onDeleteDuplicates={handleDeleteDuplicates}
      />

      <CommandPaletteModal
        open={commandPaletteOpen}
        items={commandPaletteItems}
        onClose={() => setCommandPaletteOpen(false)}
        onSelect={handleSelectCommandPaletteItem}
      />

      <QuickGuideModal
        open={quickGuideOpen}
        onClose={() => setQuickGuideOpen(false)}
        onJumpWorkspace={(tab) => setActiveTab(tab)}
        onTriggerImport={() => setImportModalOpen(true)}
      />

      <SoftwareUpdateDialog
        open={updatesOpen}
        onClose={() => setUpdatesOpen(false)}
      />

      {/* Compact Native Desktop Top Strip */}
      <header className="h-12 px-3 sm:px-4 app-surface border-b app-border flex items-center justify-between gap-3 shrink-0">
        {/* Left: Compact Brand + Current Workspace + Minimized Reader Document Tabs */}
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setActiveTab('library')}
            aria-label="DocuTrack Home"
            className="whitespace-nowrap shrink-0 focus:outline-none"
          >
            <DocuTrackLogo size="sm" />
          </button>

          <span className="hidden sm:inline-block h-4 w-px bg-black/10 dark:bg-white/15 shrink-0" aria-hidden="true" />

          <span className="hidden sm:inline text-xs font-semibold tracking-tight whitespace-nowrap shrink-0">
            {currentWorkspaceMeta.label}
          </span>

          {readerMinimized && openTabBooks.length > 0 && (
            <div
              data-testid="minimized-reader-bar"
              className="hidden md:flex items-center gap-1.5 min-w-0 overflow-x-auto pl-2 border-l app-border"
            >
              {openTabBooks.map((tb) => {
                const isLastActive = tb.id === openBookId;
                return (
                  <div
                    key={tb.id}
                    className={`flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] max-w-[180px] shrink-0 ${
                      isLastActive ? 'accent-border accent-soft font-medium' : 'app-border opacity-85 hover:opacity-100'
                    }`}
                  >
                    <BookOpen className="w-3 h-3 accent-text shrink-0" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => handleSwitchReaderTab(tb.id)}
                      className="truncate text-left"
                      title={`Resume ${tb.title}`}
                    >
                      {tb.title}
                    </button>
                    <button
                      type="button"
                      aria-label={`Close minimized tab ${tb.title}`}
                      onClick={() => handleCloseReaderTab(tb.id)}
                      className="p-0.5 opacity-60 hover:opacity-100"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
              <button
                type="button"
                onClick={() => setReaderMinimized(false)}
                title="Restore reader window"
                className="px-2 py-1 rounded-md accent-soft text-[11px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Maximize2 className="w-3 h-3" aria-hidden="true" />
                Resume
              </button>
            </div>
          )}
        </div>

        {/* Center/Right: Desktop Command Bar + Quick Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            data-testid="command-palette-trigger"
            onClick={() => setCommandPaletteOpen(true)}
            aria-label="Open command palette"
            title="Command Palette (Ctrl+K)"
            className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 rounded-lg border app-border app-surface-muted hover:opacity-90 text-xs opacity-85 transition-opacity whitespace-nowrap shrink-0"
          >
            <Search className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
            <span className="hidden md:inline">Search commands or books…</span>
            <kbd className="hidden sm:inline px-1.5 py-0.5 rounded border app-border app-surface text-[10px] font-mono opacity-75">
              Ctrl+K
            </kbd>
          </button>

          <button
            type="button"
            data-testid="quick-guide-trigger"
            onClick={() => setQuickGuideOpen(true)}
            aria-label="Quick Guide and Keyboard Shortcuts"
            title="Quick Guide & Shortcuts (?)"
            className="p-1.5 sm:px-2.5 sm:py-1.5 rounded-lg border app-border hover:bg-black/5 dark:hover:bg-white/10 text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <HelpCircle className="w-3.5 h-3.5 accent-text" aria-hidden="true" />
            <span className="hidden xl:inline">Guide</span>
          </button>

          <button
            type="button"
            data-testid="software-updates-trigger"
            onClick={() => setUpdatesOpen(true)}
            aria-label="Edition and Software Updates"
            title={nativeInfo ? `Edition ${nativeInfo.edition} · Check updates` : 'Edition & AppImage Updates'}
            className="p-1.5 sm:px-2.5 sm:py-1.5 rounded-lg border app-border hover:bg-black/5 dark:hover:bg-white/10 text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5 accent-text" aria-hidden="true" />
            <span className="hidden xl:inline font-mono tabular-nums">
              {nativeInfo ? `Ed. ${nativeInfo.edition}` : 'Updates'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            title="Import documents or folder (Ctrl+O)"
            className="px-2.5 sm:px-3 py-1.5 rounded-lg accent-btn text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FolderUp className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Import</span>
          </button>
        </div>
      </header>

      {/* Mobile / Tablet Compact Workspace Strip */}
      <nav
        aria-label="Primary workspace"
        className="lg:hidden flex items-center justify-between gap-1 px-3 py-1.5 app-surface border-b app-border overflow-x-auto shrink-0"
      >
        {WORKSPACE_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap flex items-center gap-1.5 ${
              activeTab === item.id ? 'accent-soft font-semibold' : 'opacity-65'
            }`}
          >
            {workspaceIcons[item.id]}
            <span>{item.shortLabel}</span>
          </button>
        ))}
      </nav>

      {/* Desktop Body: Left Activity Rail + Active Workspace */}
      <div className="flex-1 min-h-0 flex">
        {/* Desktop Activity Rail */}
        <aside
          aria-label="Desktop workspace rail"
          className="hidden lg:flex w-14 shrink-0 border-r app-border app-surface flex-col items-center justify-between py-2.5 select-none"
        >
          <nav aria-label="Primary workspace" className="flex flex-col items-center gap-1.5 w-full px-1.5">
            {WORKSPACE_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  title={`${item.label} (${item.shortcut})`}
                  className={`relative w-full py-2 rounded-lg flex flex-col items-center justify-center gap-0.5 transition-colors ${
                    active
                      ? 'accent-soft accent-text font-semibold'
                      : 'opacity-65 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r"
                      style={{backgroundColor: 'var(--accent)'}}
                    />
                  )}
                  {workspaceIcons[item.id]}
                  <span className="text-[9px] leading-none tracking-tight truncate max-w-full px-0.5">
                    {item.shortLabel}
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="flex flex-col items-center gap-1.5 w-full px-1.5 pt-2 border-t app-border">
            <button
              type="button"
              onClick={() => setAppearanceOpen(true)}
              aria-label="Themes and fonts"
              title="Themes, Accent Colors & Fonts"
              className="w-full p-2 rounded-lg flex items-center justify-center opacity-70 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <Palette className="w-4 h-4 accent-text" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() =>
                handleUpdatePreferences({
                  ...preferences,
                  uiTheme: darkActive ? 'light' : 'dark',
                  updatedAtMs: Date.now(),
                })
              }
              aria-label={darkActive ? 'Switch to Light theme' : 'Switch to Dark theme'}
              title={darkActive ? 'Switch to Light mode' : 'Switch to Dark mode'}
              className="w-full p-2 rounded-lg flex items-center justify-center opacity-70 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              {darkActive ? (
                <Sun className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setQuickGuideOpen(true)}
              aria-label="Quick Guide"
              title="Quick Guide & Shortcuts (?)"
              className="w-full p-2 rounded-lg flex items-center justify-center opacity-70 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <HelpCircle className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </aside>

        {/* Main Workspace Column */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* Offline Status or Import Feedback Bar */}
          {(effectiveOffline || importNotice) && (
            <div className="px-5 py-1.5 border-b app-border bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs flex items-center justify-between gap-4 shrink-0">
              <div className="flex items-center gap-2">
                {effectiveOffline && <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                <span>
                  {importNotice ||
                    'Offline Reading Mode active — all pinned PDF, EPUB, DjVu files, annotations, and study courses remain available locally.'}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {importProgress && (
                  <button
                    type="button"
                    onClick={() => {
                      cancelImportRef.current = true;
                    }}
                    className="font-medium underline whitespace-nowrap"
                  >
                    Cancel ({importProgress.done}/{importProgress.total})
                  </button>
                )}
                {simulatedOffline && (
                  <button
                    type="button"
                    onClick={() => setSimulatedOffline(false)}
                    className="font-medium underline whitespace-nowrap"
                  >
                    Reconnect
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Subtle Dismissible Learnability Tip (never blocks user flow) */}
          {activeTab === 'library' && !tipDismissed && (
            <div className="px-5 py-1.5 border-b app-border app-surface-muted text-xs flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0 opacity-80">
                <span className="truncate">
                  Press <kbd className="px-1 py-0.5 rounded border app-border app-surface font-mono text-[10px]">Ctrl+K</kbd> to jump to any book or tool,{' '}
                  <kbd className="px-1 py-0.5 rounded border app-border app-surface font-mono text-[10px]">?</kbd> for shortcuts, or drop PDF/EPUB/DjVu files here.
                </span>
                <button
                  type="button"
                  onClick={() => setQuickGuideOpen(true)}
                  className="accent-text font-medium hover:underline whitespace-nowrap shrink-0"
                >
                  Open Guide
                </button>
              </div>
              <button
                type="button"
                onClick={dismissTipBar}
                aria-label="Dismiss tip"
                className="p-0.5 rounded opacity-55 hover:opacity-100 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Active Tab Workspace */}
          {activeTab === 'library' ? (
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
              <LibrarySidebar
                books={books}
                activeCollection={activeCollection}
                activeFolder={activeFolder}
                activeFormat={activeFormat}
                simulatedOffline={simulatedOffline}
                isOnline={isOnline}
                userEmail={user?.email || null}
                readingGoal={readingGoal}
                collapsed={sidebarCollapsed}
                watchedFolderMeta={watchedFolderMeta}
                watchedFolderBusy={watchedFolderBusy}
                watchedFolderNeedsPermission={watchedFolderNeedsPermission}
                onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
                onSelectCollection={setActiveCollection}
                onSelectFolder={setActiveFolder}
                onSelectFormat={setActiveFormat}
                onToggleSimulatedOffline={() => setSimulatedOffline((prev) => !prev)}
                onOpenSyncBackup={() => setActiveTab('sync')}
                onOpenGoals={() => setActiveTab('goals')}
                onLinkWatchedFolder={() => void handleLinkWatchedFolder()}
                onScanWatchedFolder={() => void scanWatchedFolderNow(false)}
                onUnlinkWatchedFolder={() => void handleUnlinkWatchedFolder()}
                onToggleWatchedAutoPoll={handleToggleWatchedAutoPoll}
              />
              <div className="flex-1 min-w-0 min-h-0 flex flex-col">
                <LibraryView
                  books={visibleBooks}
                  allLibraryBooks={books}
                  totalBooksCount={books.length}
                  folderTree={folderTree}
                  activeCollection={activeCollection}
                  activeFormat={activeFormat}
                  bookCovers={bookCovers}
                  annotations={annotations}
                  courses={courses}
                  activeFolder={activeFolder}
                  searchQuery={searchQuery}
                  semanticMode={semanticMode}
                  semanticResults={semanticResults}
                  semanticLoading={semanticLoading}
                  semanticSourceLabel={semanticSourceLabel}
                  sortBy={sortBy}
                  sortDirection={sortDirection}
                  viewMode={viewMode}
                  onSelectFolder={setActiveFolder}
                  onSearchChange={setSearchQuery}
                  onToggleSemanticMode={() => {
                    setSemanticMode((prev) => !prev);
                    setSemanticResults([]);
                    setSemanticSourceLabel(null);
                  }}
                  onRunSemanticSearch={(q) => void handleRunSemanticSearch(q)}
                  onSortChange={setSortBy}
                  onToggleSortDirection={() =>
                    setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'))
                  }
                  onViewModeChange={setViewMode}
                  onOpenBook={handleOpenBook}
                  onToggleFavorite={handleToggleFavorite}
                  onToggleOfflinePin={(b) => void handleToggleOfflinePin(b)}
                  onDeleteBook={(b) => void handleDeleteBook(b)}
                  onOpenCourseModal={(b) => {
                    handleOpenBook(b, undefined, 'course');
                  }}
                  onConvertBook={(b) => {
                    setConverterBookId(b.id);
                    setActiveTab('convert');
                  }}
                  onTriggerImport={() => setImportModalOpen(true)}
                  onDropFiles={async (files) => {
                    await handleImportFileList(files);
                  }}
                  onOpenDuplicatesModal={() => setDuplicatesOpen(true)}
                  duplicateCount={duplicateRemovableCount}
                />
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
              {activeTab === 'downloads' && (
                <DownloadFilesView
                  isOnline={isOnline}
                  simulatedOffline={simulatedOffline}
                  watchedFolderName={watchedFolderMeta?.folderName}
                  onImportDownloadedFile={async (buffer, filename, targetFolder) => {
                    const saved = await handleAddConvertedToLibrary(buffer, filename, targetFolder);
                    return {savedToDiskRelPath: saved?.diskRelPath ?? null};
                  }}
                />
              )}

              {activeTab === 'goals' && (
                <ReadingGoalsView
                  goal={readingGoal}
                  books={books}
                  onLogActivity={handleRecordReadingActivity}
                  onUpdateTargets={handleUpdateGoalTargets}
                  onResetStats={handleResetReadingStats}
                />
              )}

              {activeTab === 'courses' && (
                <CoursesHubView
                  books={books}
                  courses={courses}
                  isOnline={isOnline}
                  simulatedOffline={simulatedOffline}
                  localAiConfig={localAiConfig}
                  onUpdateLocalAiConfig={handleUpdateLocalAiConfig}
                  onOpenBook={(b) => handleOpenBook(b)}
                  onGenerateCourse={handleGenerateCourse}
                />
              )}

              {activeTab === 'convert' && (
                <ConverterView
                  books={books}
                  initialBookId={converterBookId}
                  onAddConvertedToLibrary={handleAddConvertedToLibrary}
                  onOpenBook={(b) => handleOpenBook(b)}
                />
              )}

              {activeTab === 'sync' && (
                <SyncBackupView
                  user={user}
                  syncStatus={syncStatus}
                  backups={backups}
                  preferences={preferences}
                  linkedBackupDirName={linkedBackupDirName}
                  customCloudConfig={customCloudConfig}
                  customCloudStatus={customCloudStatus}
                  customCloudBusy={customCloudBusy}
                  githubConfig={githubConfig}
                  githubStatus={githubStatus}
                  githubBusy={githubBusy}
                  onSignIn={() => void signInWithGoogle()}
                  onSignOut={() => void signOutUser()}
                  onSyncAllToCloud={() => void handleSyncAllToCloud()}
                  onChangeBackupFrequency={(freq: BackupFrequency) =>
                    handleUpdatePreferences({...preferences, backupFrequency: freq, updatedAtMs: Date.now()})
                  }
                  onTriggerManualBackup={() => void runBackupSnapshot('manual')}
                  onDownloadBackupFile={(id) => void handleDownloadBackupFile(id)}
                  onRestoreBackupFile={(file) => void handleRestoreBackupFile(file)}
                  onRestoreSnapshot={(id) => void handleRestoreSnapshot(id)}
                  onLinkLocalBackupFolder={() => void handleLinkLocalBackupFolder()}
                  onUpdateCustomCloudConfig={handleUpdateCustomCloudConfig}
                  onTestCustomCloud={handleTestCustomCloud}
                  onSyncCustomCloud={handleSyncCustomCloud}
                  onPullCustomCloud={handlePullCustomCloud}
                  onUpdateGitHubConfig={handleUpdateGitHubConfig}
                  onTestGitHub={handleTestGitHub}
                  onSyncGitHub={handleSyncGitHub}
                  onPullGitHub={handlePullGitHub}
                  onOpenUpdates={() => setUpdatesOpen(true)}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
