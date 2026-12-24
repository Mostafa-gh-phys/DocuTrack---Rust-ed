import React, {useEffect, useMemo, useState} from 'react';
import {
  ArrowDownUp,
  BookPlus,
  Download,
  ExternalLink,
  Globe,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  DEFAULT_LIBGEN_MIRRORS,
  LIBGEN_TOPICS,
  normalizeCatalogFormats,
  sortLibgenResults,
  type LibgenBookResult,
  type LibgenMirrorStatus,
  type LibgenSortDirection,
  type LibgenSortField,
  type LibgenTopic,
} from '../utils/libgenParser';
import {isTauriRuntime, nativeTauriApi} from '../utils/tauriBridge';

interface DownloadFilesViewProps {
  isOnline: boolean;
  simulatedOffline: boolean;
  watchedFolderName?: string | null;
  onImportDownloadedFile: (
    buffer: ArrayBuffer,
    filename: string,
    targetFolder: string,
  ) => Promise<{savedToDiskRelPath?: string | null} | void>;
}

export const DownloadFilesView: React.FC<DownloadFilesViewProps> = ({
  isOnline,
  simulatedOffline,
  watchedFolderName,
  onImportDownloadedFile,
}) => {
  const [mirrors, setMirrors] = useState<LibgenMirrorStatus[]>(() =>
    DEFAULT_LIBGEN_MIRRORS.map((m) => ({...m, open: false, latencyMs: null})),
  );
  const [activeMirror, setActiveMirror] = useState<string>(DEFAULT_LIBGEN_MIRRORS[0].url);
  const [customMirrorInput, setCustomMirrorInput] = useState('');
  const [probingMirrors, setProbingMirrors] = useState(false);
  const [probeSummary, setProbeSummary] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [searchTopic, setSearchTopic] = useState<LibgenTopic>('all');
  const [searchColumn, setSearchColumn] = useState<'def' | 'title' | 'author' | 'identifier' | 'publisher'>('def');
  const [formatFilter, setFormatFilter] = useState<string>('all');
  const [languageFilter, setLanguageFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<LibgenSortField>('relevance');
  const [sortDirection, setSortDirection] = useState<LibgenSortDirection>('desc');
  const [resultsLimit, setResultsLimit] = useState<number>(50);

  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<LibgenBookResult[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [busyDownloadId, setBusyDownloadId] = useState<string | null>(null);
  const [downloadFeedback, setDownloadFeedback] = useState<string | null>(null);
  const [staticFallbackMode, setStaticFallbackMode] = useState(false);

  const clearStaleServiceWorkers = async () => {
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // Ignore cleanup failures
    }
  };

  const probeMirrorsFromBrowser = async (extraMirror?: string): Promise<LibgenMirrorStatus[]> => {
    const candidates = [...DEFAULT_LIBGEN_MIRRORS];
    if (extraMirror?.trim()) {
      try {
        const parsed = new URL(extraMirror.trim());
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          const origin = parsed.origin;
          if (!candidates.some((c) => c.url.toLowerCase() === origin.toLowerCase())) {
            candidates.unshift({
              url: origin,
              label: `${parsed.hostname} (Custom)`,
              engine: /(libgen\.li|libgen\.gs|libgen\.vg|libgen\.la|libgen\.bz|libgen\.gl)/i.test(origin)
                ? 'plus'
                : 'classic',
            });
          }
        }
      } catch {
        // Ignore invalid custom mirror URL
      }
    }

    const probed = await Promise.all(
      candidates.map(async (c): Promise<LibgenMirrorStatus> => {
        const started = performance.now();
        try {
          await fetch(`${c.url}/?ping=${Date.now()}`, {
            method: 'GET',
            mode: 'no-cors',
            cache: 'no-store',
            signal: AbortSignal.timeout(4500),
          });
          return {
            ...c,
            open: true,
            latencyMs: Math.max(1, Math.round(performance.now() - started)),
          };
        } catch (err) {
          return {
            ...c,
            open: false,
            latencyMs: null,
            error: err instanceof Error ? err.message : 'Unreachable',
          };
        }
      }),
    );

    probed.sort((a, b) => {
      if (a.open !== b.open) return a.open ? -1 : 1;
      return (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999);
    });
    return probed;
  };

  const readJsonResponse = async <T,>(res: Response, label: string): Promise<T> => {
    const raw = await res.text();
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error(`${label} returned an empty response (HTTP ${res.status}).`);
    }
    if (trimmed.startsWith('<')) {
      throw new Error(`__HTML_RESPONSE__:${label}:${res.status}`);
    }
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new Error(`${label} returned invalid JSON (HTTP ${res.status}).`);
    }
  };

  const discoverOpenMirrors = async (extraMirror?: string) => {
    if (!isOnline || simulatedOffline) {
      setProbeSummary('Offline mode active — reconnect to probe LibGen mirrors.');
      return;
    }
    setProbingMirrors(true);
    setProbeSummary('Scanning mirrors and discovering open addresses...');
    const cleanedExtra = extraMirror?.trim() || customMirrorInput.trim() || undefined;

    try {
      if (isTauriRuntime()) {
        const nativeRes = await nativeTauriApi.libgenProbeMirrors(cleanedExtra);
        setStaticFallbackMode(false);
        if (Array.isArray(nativeRes.mirrors) && nativeRes.mirrors.length > 0) {
          setMirrors(nativeRes.mirrors);
          const openOnes = nativeRes.mirrors.filter((m) => m.open);
          if (nativeRes.bestMirror) {
            setActiveMirror(nativeRes.bestMirror);
          }
          setProbeSummary(
            openOnes.length > 0
              ? `Found ${openOnes.length} open mirror${openOnes.length === 1 ? '' : 's'} — connected to ${nativeRes.bestMirror || openOnes[0].url}`
              : 'All probed mirrors timed out or are blocked. Add a custom working mirror URL above.',
          );
        }
        return;
      }

      const fetchMirrorsApi = async (useGetFallback = false) => {
        const qs = new URLSearchParams({t: String(Date.now())});
        if (cleanedExtra) qs.set('customMirror', cleanedExtra);
        const res = useGetFallback
          ? await fetch(`/api/libgen/mirrors?${qs.toString()}`, {
              method: 'GET',
              headers: {Accept: 'application/json'},
              cache: 'no-store',
            })
          : await fetch(`/api/libgen/mirrors?t=${Date.now()}`, {
              method: 'POST',
              headers: {'Content-Type': 'application/json', Accept: 'application/json'},
              cache: 'no-store',
              body: JSON.stringify({customMirror: cleanedExtra}),
            });
        return {
          res,
          data: await readJsonResponse<{
            mirrors?: LibgenMirrorStatus[];
            bestMirror?: string | null;
            discoveredCount?: number;
            error?: string;
          }>(res, 'Mirror discovery'),
        };
      };

      let payload: Awaited<ReturnType<typeof fetchMirrorsApi>>;
      try {
        payload = await fetchMirrorsApi(false);
      } catch (firstErr) {
        if (firstErr instanceof Error && firstErr.message.startsWith('__HTML_RESPONSE__')) {
          await clearStaleServiceWorkers();
          payload = await fetchMirrorsApi(true);
        } else {
          throw firstErr;
        }
      }

      const {res, data} = payload;
      if (!res.ok) throw new Error(data.error || 'Mirror check failed.');
      setStaticFallbackMode(false);
      if (Array.isArray(data.mirrors) && data.mirrors.length > 0) {
        setMirrors(data.mirrors);
        const openOnes = data.mirrors.filter((m) => m.open);
        if (data.bestMirror) {
          setActiveMirror(data.bestMirror);
        }
        setProbeSummary(
          openOnes.length > 0
            ? `Found ${openOnes.length} open mirror${openOnes.length === 1 ? '' : 's'} — connected to ${data.bestMirror || openOnes[0].url}`
            : 'No preset mirrors responded from this network. You can enter a working custom LibGen address above.',
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('__HTML_RESPONSE__')) {
        setStaticFallbackMode(true);
        const probed = await probeMirrorsFromBrowser(cleanedExtra);
        setMirrors(probed);
        const openOnes = probed.filter((m) => m.open);
        if (openOnes[0]) {
          setActiveMirror(openOnes[0].url);
        }
        setProbeSummary(
          openOnes.length > 0
            ? `Checked ${probed.length} mirrors directly from browser (${openOnes.length} reachable — fastest: ${openOnes[0].url}). Direct Open Archive search + mirror links active.`
            : 'Mirror check finished; enter a custom LibGen mirror or search Open Archive below.',
        );
      } else {
        setProbeSummary(err instanceof Error ? err.message : 'Unable to probe LibGen mirrors.');
      }
    } finally {
      setProbingMirrors(false);
    }
  };

  useEffect(() => {
    void discoverOpenMirrors();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const searchOpenArchiveFallback = async (
    cleanedQuery: string,
    limit: number,
    topic: LibgenTopic = 'all',
  ): Promise<LibgenBookResult[]> => {
    const searchUrl = new URL('https://archive.org/advancedsearch.php');
    const topicClause =
      topic === 'fiction'
        ? ' AND (subject:(fiction OR literature OR novel) OR mediatype:texts)'
        : topic === 'articles'
          ? ' AND (subject:(journal OR article OR research OR paper) OR mediatype:texts)'
          : topic === 'comics'
            ? ' AND subject:(comics OR graphic novel OR manga)'
            : topic === 'magazines'
              ? ' AND (collection:magazine_rack OR subject:magazine)'
              : ' AND mediatype:texts';
    searchUrl.searchParams.set('q', `(${cleanedQuery})${topicClause}`);
    searchUrl.searchParams.append('fl[]', 'identifier');
    searchUrl.searchParams.append('fl[]', 'title');
    searchUrl.searchParams.append('fl[]', 'creator');
    searchUrl.searchParams.append('fl[]', 'publisher');
    searchUrl.searchParams.append('fl[]', 'year');
    searchUrl.searchParams.append('fl[]', 'language');
    searchUrl.searchParams.append('fl[]', 'format');
    searchUrl.searchParams.append('fl[]', 'item_size');
    searchUrl.searchParams.set('rows', String(Math.min(50, limit)));
    searchUrl.searchParams.set('output', 'json');

    const res = await fetch(searchUrl.toString(), {signal: AbortSignal.timeout(8000)});
    if (!res.ok) throw new Error(`Archive search returned HTTP ${res.status}.`);
    const json = (await res.json()) as {
      response?: {
        docs?: Array<{
          identifier?: string;
          title?: string | string[];
          creator?: string | string[];
          publisher?: string | string[];
          year?: string | number;
          language?: string | string[];
          format?: string[];
          item_size?: number;
        }>;
      };
    };

    const docs = Array.isArray(json.response?.docs) ? json.response.docs : [];
    const mapped: LibgenBookResult[] = [];
    for (const d of docs) {
      if (!d || !d.identifier) continue;
      const formats = normalizeCatalogFormats(d.format).map((f) => f.toLowerCase());
      const ext = formats.some((f) => f.includes('djvu'))
        ? 'djvu'
        : formats.some((f) => f.includes('epub'))
          ? 'epub'
          : 'pdf';
      const titleStr = Array.isArray(d.title) ? String(d.title[0] || d.identifier) : String(d.title || d.identifier);
      const creatorStr = Array.isArray(d.creator) ? d.creator.join(', ') : String(d.creator || 'Unknown Author');
      const pubStr = Array.isArray(d.publisher) ? String(d.publisher[0] || 'Internet Archive') : String(d.publisher || 'Internet Archive');
      const langStr = Array.isArray(d.language) ? String(d.language[0] || 'English') : String(d.language || 'English');
      const parsedYear = d.year ? Number(String(d.year).match(/\d{4}/)?.[0] || 0) || null : null;
      const sizeBytes = Number(d.item_size || 0);
      const sizeLabel =
        sizeBytes > 1024 * 1024
          ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
          : sizeBytes > 1024
            ? `${Math.round(sizeBytes / 1024)} KB`
            : '—';
      const directUrl = `https://archive.org/download/${encodeURIComponent(d.identifier)}/${encodeURIComponent(d.identifier)}.${ext}`;
      mapped.push({
        id: d.identifier,
        md5: '',
        title: titleStr,
        authors: creatorStr,
        publisher: pubStr,
        year: parsedYear,
        pages: null,
        language: langStr,
        sizeLabel,
        sizeBytes,
        extension: ext,
        mirrorOrigin: 'https://archive.org',
        detailUrl: `https://archive.org/details/${encodeURIComponent(d.identifier)}`,
        downloadPageUrl: directUrl,
      });
    }
    return mapped;
  };

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleaned = query.trim();
    if (!cleaned) return;
    if (!isOnline || simulatedOffline) {
      setSearchError('Disable Offline Reading Mode to search catalogs.');
      return;
    }

    setSearching(true);
    setSearchError(null);
    setHasSearched(true);
    try {
      if (isTauriRuntime()) {
        const openListArr = mirrors.filter((m) => m.open).map((m) => m.url);
        const nativeSearch = await nativeTauriApi.libgenSearch({
          query: cleaned,
          mirror: activeMirror,
          openMirrors: openListArr,
          column: searchColumn,
          topic: searchTopic,
          limit: resultsLimit,
        });
        setStaticFallbackMode(false);
        if (nativeSearch.usedMirror && nativeSearch.usedMirror !== activeMirror) {
          setActiveMirror(nativeSearch.usedMirror);
        }
        setResults(Array.isArray(nativeSearch.results) ? (nativeSearch.results as LibgenBookResult[]) : []);
        return;
      }

      const openList = mirrors.filter((m) => m.open).map((m) => m.url).join(',');
      const params = new URLSearchParams({
        q: cleaned,
        mirror: activeMirror,
        ...(openList ? {openMirrors: openList} : {}),
        column: searchColumn,
        topic: searchTopic,
        limit: String(resultsLimit),
      });
      const res = await fetch(`/api/libgen/search?${params.toString()}`, {
        headers: {Accept: 'application/json'},
        cache: 'no-store',
      });
      const data = await readJsonResponse<{
        results?: LibgenBookResult[];
        usedMirror?: string;
        error?: string;
      }>(res, 'LibGen search');
      if (!res.ok) {
        throw new Error(data.error || 'LibGen search failed.');
      }
      setStaticFallbackMode(false);
      if (data.usedMirror && data.usedMirror !== activeMirror) {
        setActiveMirror(data.usedMirror);
      }
      setResults(Array.isArray(data.results) ? data.results : []);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('__HTML_RESPONSE__')) {
        try {
          setStaticFallbackMode(true);
          const archiveResults = await searchOpenArchiveFallback(cleaned, resultsLimit, searchTopic);
          setResults(archiveResults);
        } catch (fallbackErr) {
          setSearchError(fallbackErr instanceof Error ? fallbackErr.message : 'Search request failed.');
          setResults([]);
        }
      } else {
        setSearchError(err instanceof Error ? err.message : 'Search request failed.');
        setResults([]);
      }
    } finally {
      setSearching(false);
    }
  };

  const handleDownloadAction = async (item: LibgenBookResult, mode: 'import' | 'save') => {
    setBusyDownloadId(item.id);
    setDownloadFeedback(null);
    try {
      let buffer: ArrayBuffer;
      const safeTitle = item.title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'document';
      const fallbackExt = item.extension || 'pdf';
      let filename = `${safeTitle}.${fallbackExt}`;

      if (item.mirrorOrigin === 'https://archive.org' || staticFallbackMode) {
        const directRes = await fetch(item.downloadPageUrl);
        if (!directRes.ok) throw new Error(`Direct fetch returned HTTP ${directRes.status}.`);
        buffer = await directRes.arrayBuffer();
      } else if (isTauriRuntime()) {
        const saved = await nativeTauriApi.libgenDownload({
          md5: item.md5,
          downloadPageUrl: item.downloadPageUrl,
          mirrorOrigin: item.mirrorOrigin,
          title: item.title,
          author: item.authors,
          extension: item.extension,
          importToLibrary: true,
        });
        filename = saved.fileName || filename;
        const vaultId = saved.importedBook?.id;
        if (vaultId) {
          buffer = await nativeTauriApi.readBookBinary(vaultId, saved.importedBook?.format || fallbackExt);
          if (mode === 'save') {
            await nativeTauriApi.deleteBook(vaultId).catch(() => {});
          }
        } else {
          const res = await fetch(item.downloadPageUrl);
          if (!res.ok) throw new Error(`Native download returned no buffer (${saved.savedPath}).`);
          buffer = await res.arrayBuffer();
        }
      } else {
        const res = await fetch('/api/libgen/download', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            md5: item.md5,
            downloadPageUrl: item.downloadPageUrl,
            mirrorOrigin: item.mirrorOrigin,
            title: item.title,
            extension: item.extension,
          }),
        });
        if (!res.ok) {
          const errBody = await readJsonResponse<{error?: string}>(res, 'Download request').catch((e) => ({
            error: e instanceof Error ? e.message : `Download failed (HTTP ${res.status})`,
          }));
          throw new Error(errBody.error || `Download failed (HTTP ${res.status})`);
        }

        const rawName = res.headers.get('X-Filename');
        if (rawName) filename = decodeURIComponent(rawName);
        buffer = await res.arrayBuffer();
      }

      if (mode === 'import') {
        const supported = /^(pdf|epub|djvu)$/i.test(fallbackExt);
        if (!supported) {
          throw new Error(
            `Format .${fallbackExt.toUpperCase()} downloaded — DocuTrack library supports .pdf, .epub, and .djvu directly. Use "Save" to download raw .${fallbackExt} to disk.`,
          );
        }
        const saveResult = await onImportDownloadedFile(buffer, filename, '/LibGen Downloads');
        const savedRel = saveResult && 'savedToDiskRelPath' in saveResult ? saveResult.savedToDiskRelPath : null;
        setDownloadFeedback(
          savedRel
            ? `Added "${item.title}" to DocuTrack Shelf (/LibGen Downloads) AND saved directly to hard-disk folder (${savedRel}).`
            : watchedFolderName
              ? `Added "${item.title}" to DocuTrack Shelf (/LibGen Downloads). Resume Watch in sidebar to mirror to "${watchedFolderName}".`
              : `Added "${item.title}" to DocuTrack Shelf (/LibGen Downloads). Link an Auto-Bookshelf Folder in the Library sidebar to auto-write files to your hard disk too.`,
        );
      } else {
        // Save downloads BOTH to user's disk AND adds supported e-books cleanly to the library + linked disk folder
        if (/^(pdf|epub|djvu)$/i.test(fallbackExt)) {
          const saveResult = await onImportDownloadedFile(buffer, filename, '/LibGen Downloads');
          const savedRel = saveResult && 'savedToDiskRelPath' in saveResult ? saveResult.savedToDiskRelPath : null;
          if (savedRel) {
            setDownloadFeedback(
              `Saved "${filename}" directly into linked hard-disk folder (${savedRel}) and added to your DocuTrack shelf.`,
            );
            return;
          }
        }
        const blob = new Blob([buffer]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        setDownloadFeedback(`Saved "${filename}" to your downloads folder and added to your DocuTrack shelf.`);
      }
    } catch (err) {
      setDownloadFeedback(err instanceof Error ? err.message : 'Unable to fetch file from mirror.');
    } finally {
      setBusyDownloadId(null);
    }
  };

  const availableFormats = useMemo(() => {
    const set = new Set<string>();
    results.forEach((r) => {
      if (r.extension) set.add(r.extension.toLowerCase());
    });
    return Array.from(set).sort();
  }, [results]);

  const availableLanguages = useMemo(() => {
    const set = new Set<string>();
    results.forEach((r) => {
      if (r.language) set.add(r.language);
    });
    return Array.from(set).sort();
  }, [results]);

  const displayedResults = useMemo(() => {
    const filtered = results.filter((item) => {
      if (formatFilter !== 'all' && item.extension.toLowerCase() !== formatFilter) return false;
      if (languageFilter !== 'all' && item.language !== languageFilter) return false;
      return true;
    });
    return sortLibgenResults(filtered, sortBy, sortDirection);
  }, [results, formatFilter, languageFilter, sortBy, sortDirection]);

  return (
    <div className="flex-1 p-6 max-w-6xl mx-auto w-full space-y-6">
      <div className="pb-4 border-b app-border flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Download Files (LibGen Mirror Search)
          </h1>
          <p className="mt-1 text-sm opacity-75">
            Automatically locate open Library Genesis addresses, search and sort catalogs inside DocuTrack, and import PDF, EPUB, or DjVu editions directly into your library.
          </p>
        </div>
      </div>

      {/* Mirror Selector & Auto-Discovery */}
      <section
        aria-label="LibGen mirror status"
        className="rounded-xl border app-border app-surface p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <Globe className="w-4 h-4 accent-text" aria-hidden="true" />
            <span>Mirror Addresses &amp; Auto-Discovery</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="url"
              value={customMirrorInput}
              onChange={(e) => setCustomMirrorInput(e.target.value)}
              placeholder="https://libgen.example"
              aria-label="Custom LibGen mirror URL"
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent text-xs font-mono w-56"
            />
            <button
              type="button"
              disabled={probingMirrors}
              onClick={() => void discoverOpenMirrors(customMirrorInput)}
              className="px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${probingMirrors ? 'animate-spin' : ''}`} aria-hidden="true" />
              {probingMirrors ? 'Finding Open Address...' : 'Find Open Address'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {mirrors.map((m) => {
            const selected = activeMirror === m.url;
            return (
              <button
                key={m.url}
                type="button"
                onClick={() => setActiveMirror(m.url)}
                className={`px-3 py-1.5 rounded-lg border text-xs flex items-center gap-2 transition-colors whitespace-nowrap ${
                  selected
                    ? 'accent-btn border-transparent font-medium'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <span className="font-mono">{m.url.replace(/^https?:\/\//, '')}</span>
                <span className={`text-[11px] tabular-nums ${selected ? 'opacity-90' : m.open ? 'text-emerald-600 dark:text-emerald-400' : 'opacity-50'}`}>
                  {m.open ? `${m.latencyMs ?? 0}ms` : 'closed'}
                </span>
              </button>
            );
          })}
        </div>

        {probeSummary && (
          <p className="text-xs text-slate-500 dark:text-slate-400">{probeSummary}</p>
        )}
      </section>

      {/* Search & Sort Controls */}
      <form
        onSubmit={(e) => void handleSearch(e)}
        className="rounded-xl border app-border app-surface p-5 space-y-4"
      >
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search books by title, author, ISBN, or topic..."
              aria-label="Search LibGen catalog"
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent text-sm"
            />
          </div>

          <select
            aria-label="Material collection"
            value={searchTopic}
            onChange={(e) => setSearchTopic(e.target.value as LibgenTopic)}
            className="px-3 py-2 rounded-lg border app-border app-surface text-xs font-medium"
          >
            {LIBGEN_TOPICS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Search field"
            value={searchColumn}
            onChange={(e) => setSearchColumn(e.target.value as typeof searchColumn)}
            className="px-3 py-2 rounded-lg border app-border app-surface text-xs font-medium"
          >
            <option value="def">All Fields</option>
            <option value="title">Title</option>
            <option value="author">Author</option>
            <option value="publisher">Publisher</option>
            <option value="identifier">ISBN / Identifier</option>
          </select>

          <select
            aria-label="Max search results"
            value={resultsLimit}
            onChange={(e) => setResultsLimit(Number(e.target.value))}
            className="px-3 py-2 rounded-lg border app-border app-surface text-xs font-medium tabular-nums"
          >
            <option value={25}>25 results</option>
            <option value={50}>50 results</option>
            <option value={100}>100 results</option>
          </select>

          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="px-5 py-2 rounded-lg accent-btn text-xs font-semibold whitespace-nowrap disabled:opacity-50"
          >
            {searching ? 'Searching...' : 'Search Catalog'}
          </button>
        </div>

        {/* Client-side Filter & Multi-Field Sort Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="libgen-format-filter" className="text-slate-500 dark:text-slate-400">
              Format
            </label>
            <select
              id="libgen-format-filter"
              value={formatFilter}
              onChange={(e) => setFormatFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              <option value="all">All ({results.length})</option>
              {availableFormats.map((ext) => (
                <option key={ext} value={ext}>
                  .{ext.toUpperCase()}
                </option>
              ))}
            </select>

            <label htmlFor="libgen-lang-filter" className="text-slate-500 dark:text-slate-400 ml-2">
              Language
            </label>
            <select
              id="libgen-lang-filter"
              value={languageFilter}
              onChange={(e) => setLanguageFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              <option value="all">All Languages</option>
              {availableLanguages.map((lang) => (
                <option key={lang} value={lang}>
                  {lang}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="libgen-sort-by" className="text-slate-500 dark:text-slate-400">
              Sort by
            </label>
            <select
              id="libgen-sort-by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as LibgenSortField)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
            >
              <option value="relevance">Relevance</option>
              <option value="title">Title</option>
              <option value="authors">Author</option>
              <option value="year">Publication Year</option>
              <option value="sizeBytes">File Size</option>
              <option value="extension">Format</option>
            </select>

            <button
              type="button"
              onClick={() => setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'))}
              aria-label={`Sort direction: ${sortDirection === 'asc' ? 'Ascending' : 'Descending'}`}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1"
            >
              <ArrowDownUp className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{sortDirection === 'asc' ? 'Asc' : 'Desc'}</span>
            </button>
          </div>
        </div>
      </form>

      {searchError && (
        <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-700 dark:text-red-300">
          {searchError}
        </div>
      )}

      {downloadFeedback && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 p-3.5 text-xs text-blue-800 dark:text-blue-200">
          {downloadFeedback}
        </div>
      )}

      {/* Results Table */}
      <section className="rounded-xl border app-border app-surface overflow-hidden">
        {!hasSearched ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            Enter a book title, author, or ISBN above to search the active LibGen mirror inside DocuTrack.
          </div>
        ) : searching ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            Querying {activeMirror.replace(/^https?:\/\//, '')}...
          </div>
        ) : displayedResults.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            No matching files found on {activeMirror.replace(/^https?:\/\//, '')}. Try switching mirrors or broadening your search terms.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 font-semibold">Title &amp; Authors</th>
                  <th className="py-2.5 px-2.5 font-semibold">Publisher</th>
                  <th className="py-2.5 px-2 font-semibold text-right">Year</th>
                  <th className="py-2.5 px-2.5 font-semibold">Language</th>
                  <th className="py-2.5 px-2 font-semibold text-right">Size</th>
                  <th className="py-2.5 px-2 font-semibold">Format</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {displayedResults.map((item) => {
                  const isBusy = busyDownloadId === item.id;
                  const canDirectImport = /^(pdf|epub|djvu)$/i.test(item.extension);
                  return (
                    <tr
                      key={item.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-2.5 px-3 max-w-[320px] min-w-[180px]">
                        <div className="font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                          {item.title}
                        </div>
                        <div className="mt-0.5 text-slate-500 dark:text-slate-400 truncate">
                          {item.authors}
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 text-slate-600 dark:text-slate-400 max-w-[115px] truncate">
                        {item.publisher}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {item.year ?? '—'}
                      </td>
                      <td className="py-2.5 px-2.5 text-slate-600 dark:text-slate-400 max-w-[96px] truncate">
                        {item.language}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {item.sizeLabel}
                      </td>
                      <td className="py-2.5 px-2 font-mono font-semibold uppercase text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {item.extension}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {canDirectImport && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDownloadAction(item, 'import')}
                              className="px-2 py-1 rounded-lg accent-btn text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <BookPlus className="w-3 h-3" aria-hidden="true" />
                              {isBusy ? 'Fetching...' : 'Import'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDownloadAction(item, 'save')}
                            className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" aria-hidden="true" />
                            Save
                          </button>
                          <a
                            href={`/api/libgen/browse?url=${encodeURIComponent(item.downloadPageUrl)}`}
                            target="_blank"
                            rel="noreferrer noopener"
                            title="Open mirror page through DocuTrack server proxy (bypasses ISP nginx blocks)"
                            aria-label={`Open ${item.title} via DocuTrack mirror proxy`}
                            className="px-2 py-1 rounded-lg border app-border text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10 inline-flex items-center gap-1"
                          >
                            <Globe className="w-3 h-3" aria-hidden="true" />
                            Proxy
                          </a>
                          <a
                            href={item.downloadPageUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            aria-label={`Open direct mirror link for ${item.title}`}
                            className="p-1 rounded-lg border app-border opacity-70 hover:opacity-100"
                          >
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
