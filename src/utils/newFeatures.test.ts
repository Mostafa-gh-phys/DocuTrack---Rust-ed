import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CanvasMemoryGovernor,
  computeAutofitZoom,
  RESOURCE_LIMITS,
} from './batchYield';
import {
  buildDiskRelativePathForBook,
  diffTwoWayDiskMetadata,
  diffTwoWayDiskSync,
  filterNewDiskFilesForBookshelf,
  filterNonDuplicateWatchedFiles,
} from './diskFolderWatch';
import {normalizePdfBytes} from './parsers/pdfParser';
import {
  closeBookInTabs,
  openBookInTabs,
  reconcileTabsWithLibrary,
  searchDocumentPages,
} from './documentSearch';
import {normalizeGitHubRepoInputs, validateGitHubSyncConfig} from './githubSync';
import {normalizeSelectionRects} from './highlightGeometry';
import {
  buildGooglePronounceAudioUrl,
  buildWebTranslatorLinks,
} from './inlineTranslator';
import {
  buildAlternateLibgenDownloadUrls,
  buildLibgenSearchUrl,
  extractDiscoveredMirrorsFromHtml,
  extractLibgenDirectUrls,
  inferMirrorEngine,
  isNginxOrBlockedPage,
  LIBGEN_TOPICS,
  normalizeCatalogFormats,
  parseLibgenSearchHtml,
  parseLibgenSizeToBytes,
  rewriteHtmlForProxyBrowse,
  sortLibgenResults,
} from './libgenParser';
import {
  clampPreferencesPayload,
  createDefaultReadingGoal,
  getMonthlyReadingStats,
  resetRecentReadingStats,
} from './libraryLogic';
import {
  parseAiCoursePayload,
  parseTranslationPayload,
  validateLocalAiEndpoint,
} from './localAiClient';
import {
  clampPomodoroSettings,
  DEFAULT_POMODORO_SETTINGS,
  formatTimerSeconds,
  getNextPomodoroTransition,
  getPhaseDurationSeconds,
} from './pomodoro';
import {READER_THEMES, UI_THEMES} from './themeTokens';
import type {BookMetadata, ReaderPreferences, ReadingGoal} from '../types/library';

test('PomodoroFocusTimer state machine & clamping work deterministically', () => {
  const clamped = clampPomodoroSettings({
    focusMinutes: 300,
    shortBreakMinutes: 0,
    longBreakMinutes: 120,
    roundsBeforeLongBreak: 1,
  });
  assert.equal(clamped.focusMinutes, 180);
  assert.equal(clamped.shortBreakMinutes, 5); // 0 falls back to default then clamped
  assert.equal(clamped.longBreakMinutes, 90);
  assert.equal(clamped.roundsBeforeLongBreak, 2);

  assert.equal(getPhaseDurationSeconds('focus', DEFAULT_POMODORO_SETTINGS), 1500);
  assert.equal(getPhaseDurationSeconds('shortBreak', DEFAULT_POMODORO_SETTINGS), 300);
  assert.equal(getPhaseDurationSeconds('longBreak', DEFAULT_POMODORO_SETTINGS), 900);
  assert.equal(formatTimerSeconds(125), '02:05');

  const firstBreak = getNextPomodoroTransition({
    phase: 'focus',
    completedRoundsInCycle: 0,
    settings: DEFAULT_POMODORO_SETTINGS,
  });
  assert.equal(firstBreak.nextPhase, 'shortBreak');
  assert.equal(firstBreak.nextRoundsInCycle, 1);
  assert.equal(firstBreak.completedFocusWork, true);

  const fourthBreak = getNextPomodoroTransition({
    phase: 'focus',
    completedRoundsInCycle: 3,
    settings: DEFAULT_POMODORO_SETTINGS,
  });
  assert.equal(fourthBreak.nextPhase, 'longBreak');
  assert.equal(fourthBreak.nextRoundsInCycle, 4);

  const resetCycle = getNextPomodoroTransition({
    phase: 'longBreak',
    completedRoundsInCycle: 4,
    settings: DEFAULT_POMODORO_SETTINGS,
  });
  assert.equal(resetCycle.nextPhase, 'focus');
  assert.equal(resetCycle.nextRoundsInCycle, 0);
});

test('LibGen parser handles Classic & Plus HTML tables, sizes, sorting & mirror discovery', () => {
  assert.equal(parseLibgenSizeToBytes('4 MB'), 4 * 1024 * 1024);
  assert.equal(parseLibgenSizeToBytes('512 KB'), 512 * 1024);
  assert.equal(inferMirrorEngine('https://libgen.li'), 'plus');
  assert.equal(inferMirrorEngine('https://libgen.is'), 'classic');

  const plusUrl = buildLibgenSearchUrl('https://libgen.li/', 'linear algebra', 'title', 50);
  assert.match(plusUrl, /^https:\/\/libgen\.li\/index\.php\?req=linear%20algebra/);
  const classicUrl = buildLibgenSearchUrl('https://libgen.is', 'calculus', 'author', 25);
  assert.match(classicUrl, /^https:\/\/libgen\.is\/search\.php\?req=calculus.*column=author/);

  const classicHtml = `
    <table class="c">
      <tr><th>ID</th><th>Author(s)</th><th>Title</th><th>Publisher</th><th>Year</th><th>Pages</th><th>Language</th><th>Size</th><th>Extension</th><th>Mirrors</th></tr>
      <tr>
        <td>1042</td>
        <td>Gilbert Strang</td>
        <td><a href="book/index.php?md5=0123456789abcdef0123456789abcdef">Introduction to Linear Algebra<font> 5th ed.</font></a></td>
        <td>Wellesley-Cambridge</td>
        <td>2016</td>
        <td>584</td>
        <td>English</td>
        <td>12 MB</td>
        <td>pdf</td>
        <td><a href="https://library.lol/main/0123456789abcdef0123456789abcdef">[1]</a></td>
      </tr>
      <tr>
        <td>1043</td>
        <td>Sheldon Axler</td>
        <td><a href="book/index.php?md5=fedcba9876543210fedcba9876543210">Linear Algebra Done Right</a></td>
        <td>Springer</td>
        <td>2024</td>
        <td>340</td>
        <td>English</td>
        <td>4 MB</td>
        <td>epub</td>
        <td><a href="https://library.lol/main/fedcba9876543210fedcba9876543210">[1]</a></td>
      </tr>
    </table>
  `;

  const parsed = parseLibgenSearchHtml(classicHtml, 'https://libgen.is');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'Introduction to Linear Algebra');
  assert.equal(parsed[0].authors, 'Gilbert Strang');
  assert.equal(parsed[0].year, 2016);
  assert.equal(parsed[0].extension, 'pdf');
  assert.equal(parsed[1].extension, 'epub');

  const sortedByYearDesc = sortLibgenResults(parsed, 'year', 'desc');
  assert.equal(sortedByYearDesc[0].title, 'Linear Algebra Done Right');

  const sortedBySizeAsc = sortLibgenResults(parsed, 'sizeBytes', 'asc');
  assert.equal(sortedBySizeAsc[0].extension, 'epub');

  const landingHtml = `<a href="https://cdn.example.com/get.php?md5=abc"><h2>GET</h2></a>`;
  const directUrls = extractLibgenDirectUrls(landingHtml, 'https://library.lol/main/abc');
  assert.deepEqual(directUrls, ['https://cdn.example.com/get.php?md5=abc']);

  const discovered = extractDiscoveredMirrorsFromHtml(
    'Active links: https://libgen.bz/ and https://libgen.pw/plus',
  );
  assert.equal(discovered.some((m) => m.url === 'https://libgen.pw'), true);
});

test('Local AI client validates endpoints and normalizes strict, fenced, and prose model outputs', () => {
  assert.equal(validateLocalAiEndpoint('http://localhost:11434/').baseUrl, 'http://localhost:11434');
  assert.equal(validateLocalAiEndpoint('ftp://bad.local').valid, false);

  const fenced = parseAiCoursePayload(
    '```json\n{"title":"Quantum Study","summary":"Wave mechanics.","keyConcepts":["Superposition"],"modules":[{"moduleNumber":1,"title":"States","durationMinutes":20,"objectives":["Define ket"],"lectureNotes":"Hilbert space.","quizQuestion":"Q?","quizAnswer":"A."}]}\n```',
    'Quantum Book',
  );
  assert.equal(fenced.title, 'Quantum Study');
  assert.equal(fenced.modules.length, 1);
  assert.equal(fenced.modules[0].quizAnswer, 'A.');

  const prose = parseAiCoursePayload(
    'This introductory overview summarizes key ideas from the manuscript across chapters.\n\nThe first section details foundational theorems and proofs in clear prose for review.',
    'Analysis Notes',
  );
  assert.equal(prose.title, 'Analysis Notes — Local AI Study Guide');
  assert.equal(prose.modules.length, 1);
});

test('CanvasMemoryGovernor enforces strict canvas count and byte caps via LRU eviction', () => {
  const gov = new CanvasMemoryGovernor(3, 8 * 1024 * 1024);
  const makeFakeCanvas = (w: number, h: number) =>
    ({width: w, height: h}) as unknown as HTMLCanvasElement;

  const c1 = makeFakeCanvas(1000, 1000); // ~4MB
  const c2 = makeFakeCanvas(1000, 1000); // ~4MB
  const c3 = makeFakeCanvas(1000, 1000); // ~4MB (exceeds 8MB cap -> evicts c1)
  gov.register('p1', c1);
  gov.register('p2', c2);
  gov.register('p3', c3);

  assert.equal(gov.getEntryCount(), 2);
  assert.equal((c1 as unknown as {width: number}).width, 0);
  assert.equal((c3 as unknown as {width: number}).width, 1000);

  gov.clearAll();
  assert.equal(gov.getEntryCount(), 0);
});

test('Monthly statistics and resetRecentReadingStats handle 7d, 30d, and all scopes accurately', () => {
  const today = '2026-11-23';
  const base: ReadingGoal = {
    ...createDefaultReadingGoal('u1', today),
    dailyHistory: [
      '2026-10-01|40|50', // older than 30d
      '2026-11-10|30|40', // within 30d, outside 7d
      '2026-11-20|25|30', // within 7d
      '2026-11-23|15|20', // today
    ],
    totalPagesRead: 110,
    totalMinutesRead: 140,
  };

  const monthly = getMonthlyReadingStats(base, [], today);
  assert.equal(monthly.last30Days.length, 30);
  assert.equal(monthly.monthlyPages, 70);
  assert.equal(monthly.monthlyMinutes, 90);
  assert.equal(monthly.activeDays, 3);
  assert.equal(monthly.bestDayPages, 30);

  const after7d = resetRecentReadingStats(base, '7days', today);
  assert.equal(after7d.dailyHistory.some((h) => h.startsWith('2026-11-10|')), true);
  assert.equal(after7d.dailyHistory.some((h) => h.startsWith('2026-11-20|')), false);
  assert.equal(after7d.dailyHistory.some((h) => h.startsWith('2026-11-23|')), false);

  const after30d = resetRecentReadingStats(base, '30days', today);
  assert.equal(after30d.dailyHistory.some((h) => h.startsWith('2026-10-01|')), true);
  assert.equal(after30d.dailyHistory.some((h) => h.startsWith('2026-11-10|')), false);

  const afterAll = resetRecentReadingStats(base, 'all', today);
  assert.equal(afterAll.dailyHistory.length, 0);
  assert.equal(afterAll.totalPagesRead, 0);
  assert.equal(afterAll.currentStreakDays, 0);
});

test('All 21 reader themes, 12 UI themes (including Tokyo Night), and applyThemeToDocument survive clampPreferencesPayload', () => {
  const themeKeys: string[] = Object.keys(READER_THEMES);
  const uiKeys: string[] = Object.keys(UI_THEMES);
  assert.equal(themeKeys.length, 21);
  assert.equal(uiKeys.length, 12);
  assert.ok(themeKeys.includes('tokyo-night'));
  assert.ok(uiKeys.includes('tokyo-night'));

  for (let i = 0; i < themeKeys.length; i++) {
    const themeKey: string = themeKeys[i];
    const uiKey: string = uiKeys[i % uiKeys.length];
    const prefs: ReaderPreferences = {
      theme: themeKey as ReaderPreferences['theme'],
      uiTheme: uiKey as ReaderPreferences['uiTheme'],
      accentColor: 'cobalt',
      fontFamily: 'serif',
      fontSize: 18,
      lineHeight: 1.7,
      maxWidth: 740,
      columnCount: 1,
      epubViewMode: 'scroll',
      applyThemeToDocument: false,
      backupFrequency: 'onChange',
      updatedAtMs: 123,
    };
    const clamped = clampPreferencesPayload(prefs, 'u1');
    assert.equal(clamped.theme, themeKey);
    assert.equal(clamped.uiTheme, uiKey);
    assert.equal(clamped.applyThemeToDocument, false);
  }
});

test('computeAutofitZoom calculates aspect-ratio accurate Fit Width and Fit Page scales', () => {
  const fitWidth = computeAutofitZoom({
    fitMode: 'width',
    manualZoom: 1,
    pageWidth: 612,
    pageHeight: 792,
    viewportWidth: 1000,
    viewportHeight: 720,
    isDoublePage: false,
  });
  const fitPage = computeAutofitZoom({
    fitMode: 'page',
    manualZoom: 1,
    pageWidth: 612,
    pageHeight: 792,
    viewportWidth: 1000,
    viewportHeight: 720,
    isDoublePage: false,
  });
  const fitDouble = computeAutofitZoom({
    fitMode: 'page',
    manualZoom: 1,
    pageWidth: 612,
    pageHeight: 792,
    viewportWidth: 1000,
    viewportHeight: 720,
    isDoublePage: true,
  });
  assert.ok(fitWidth > fitPage);
  assert.ok(fitDouble < fitPage);
  assert.ok(fitPage >= 0.25 && fitPage <= 5.0);
});

test('GitHub sync validator allows valid repo settings and blocks path traversal', () => {
  const good = validateGitHubSyncConfig({
    enabled: true,
    owner: 'octocat',
    repo: 'docutrack-library',
    branch: 'main',
    filePath: '/sync/library.json/',
    token: 'ghp_test',
  });
  assert.equal(good.valid, true);
  assert.equal(good.cleanPath, 'sync/library.json');

  const traversal = validateGitHubSyncConfig({
    enabled: true,
    owner: 'octocat',
    repo: 'docutrack-library',
    branch: 'main',
    filePath: '../secrets.json',
    token: '',
  });
  assert.equal(traversal.valid, false);

  const badOwner = validateGitHubSyncConfig({
    enabled: true,
    owner: 'bad owner/slash',
    repo: 'repo',
    branch: 'main',
    filePath: 'sync.json',
    token: '',
  });
  assert.equal(badOwner.valid, false);
});

test('buildWebTranslatorLinks generates safe HTTPS links independent of AI JSON', () => {
  const links = buildWebTranslatorLinks('Quantum mechanics waves & operators', 'French');
  assert.equal(links.length, 4);
  for (const link of links) {
    assert.ok(link.url.startsWith('https://'));
  }
  assert.match(links[0].url, /translate\.google\.com/);
  assert.match(links[0].url, /tl=fr/);
});

test('filterNewDiskFilesForBookshelf pushes newly added disk files and skips already-indexed files', () => {
  const existingBooks: BookMetadata[] = [
    {
      id: 'b1',
      ownerId: 'local',
      title: 'Linear Algebra',
      author: 'Strang',
      format: 'pdf',
      folderPath: '/WatchDir',
      fileSize: 1024,
      pageCount: 10,
      currentPage: 1,
      progress: 10,
      isFavorite: false,
      offlinePinned: true,
      tags: [],
      addedAt: 1,
      updatedAtMs: 1,
    },
  ];

  const seenFile = {name: 'Linear Algebra.pdf', size: 1024, lastModified: 100, webkitRelativePath: 'WatchDir/Linear Algebra.pdf'} as unknown as File;
  const freshFile = {name: 'Topology Notes.epub', size: 2048, lastModified: 200, webkitRelativePath: 'WatchDir/Topology Notes.epub'} as unknown as File;

  const {newFiles, allSignatures} = filterNewDiskFilesForBookshelf(
    [seenFile, freshFile],
    [],
    existingBooks,
  );
  assert.equal(allSignatures.length, 2);
  assert.equal(newFiles.length, 1);
  assert.equal(newFiles[0].name, 'Topology Notes.epub');
});

test('parseAiCoursePayload strips <think> blocks with braces and normalizeGitHubRepoInputs parses URLs', () => {
  const withThink =
    '<think>Let me outline {internal scratch} reasoning first.</think>\n```json\n{"title":"Category Theory","summary":"Functors and natural transformations.","keyConcepts":["Functors"],"modules":[{"moduleNumber":1,"title":"Categories","durationMinutes":25,"objectives":["Define morphisms"],"lectureNotes":"Objects and arrows.","quizQuestion":"What is identity?","quizAnswer":"f o id = f"}]}\n```';
  const parsed = parseAiCoursePayload(withThink, 'Categories');
  assert.equal(parsed.title, 'Category Theory');
  assert.equal(parsed.modules.length, 1);
  assert.equal(parsed.modules[0].title, 'Categories');

  assert.deepEqual(normalizeGitHubRepoInputs('https://github.com/octocat/docutrack-sync.git', ''), {
    owner: 'octocat',
    repo: 'docutrack-sync',
  });
  assert.deepEqual(normalizeGitHubRepoInputs('alice/library-backup', ''), {
    owner: 'alice',
    repo: 'library-backup',
  });
});

test('normalizeSelectionRects merges same-line rects and clamps multi-line vertical overlaps', () => {
  const normalized = normalizeSelectionRects([
    // Line 1: two slightly overlapping / adjacent horizontal spans whose height intrudes into Line 2
    {x: 0.1, y: 0.2, width: 0.18, height: 0.045},
    {x: 0.275, y: 0.201, width: 0.22, height: 0.045},
    // Line 2 starting at y=0.232 (would overlap 0.2 + 0.045 = 0.245)
    {x: 0.1, y: 0.232, width: 0.35, height: 0.025},
  ]);

  assert.equal(normalized.length, 2);
  // Merged line 1 width covers 0.1 -> 0.495 cleanly
  assert.ok(normalized[0].width >= 0.39 && normalized[0].width <= 0.4);
  // Clamped line 1 bottom stays strictly above line 2 top
  assert.ok(normalized[0].y + normalized[0].height < normalized[1].y);
});

test('parseTranslationPayload handles JSON, <think> fenced output, prose fallback, and empty errors', () => {
  const fromJson = parseTranslationPayload(
    '<think>Analyzing syntax...</think>\n```json\n{"detectedLanguage":"en","translatedText":"Hola mundo"}\n```',
    'Ollama',
  );
  assert.equal(fromJson.detectedLanguage, 'EN');
  assert.equal(fromJson.translatedText, 'Hola mundo');
  assert.equal(fromJson.providerLabel, 'Ollama');

  const fromProse = parseTranslationPayload('<think>ok</think>Bonjour le monde', 'LM Studio');
  assert.equal(fromProse.detectedLanguage, 'AUTO');
  assert.equal(fromProse.translatedText, 'Bonjour le monde');

  assert.throws(() => parseTranslationPayload('<think>only thought</think>', 'Ollama'));
});

test('Multi-file reader tab state deduplicates, switches, closes with fallback, and reconciles deletions', () => {
  let tabs = {openTabIds: [] as string[], activeTabId: null as string | null};
  tabs = openBookInTabs(tabs, 'doc-1');
  tabs = openBookInTabs(tabs, 'doc-2');
  tabs = openBookInTabs(tabs, 'doc-3');
  assert.deepEqual(tabs.openTabIds, ['doc-1', 'doc-2', 'doc-3']);
  assert.equal(tabs.activeTabId, 'doc-3');

  // Re-opening an already open doc switches focus without duplicating tabs
  tabs = openBookInTabs(tabs, 'doc-1');
  assert.deepEqual(tabs.openTabIds, ['doc-1', 'doc-2', 'doc-3']);
  assert.equal(tabs.activeTabId, 'doc-1');

  // Closing the active tab picks adjacent neighbor cleanly
  tabs = closeBookInTabs(tabs, 'doc-1');
  assert.deepEqual(tabs.openTabIds, ['doc-2', 'doc-3']);
  assert.equal(tabs.activeTabId, 'doc-2');

  // Deleting doc-2 from library reconciles active tab to remaining open tab
  tabs = reconcileTabsWithLibrary(tabs, new Set(['doc-3']));
  assert.deepEqual(tabs.openTabIds, ['doc-3']);
  assert.equal(tabs.activeTabId, 'doc-3');
});

test('searchDocumentPages finds case-insensitive and case-sensitive hits with ordered snippets', () => {
  const hits = searchDocumentPages(
    [
      {page: 3, text: 'Quantum mechanics introduces the Hamiltonian operator.'},
      {page: 1, text: 'hamiltonian formalism in classical physics.'},
    ],
    'Hamiltonian',
    {caseSensitive: false},
  );
  assert.equal(hits.length, 2);
  assert.equal(hits[0].page, 1);
  assert.equal(hits[1].page, 3);

  const exactHits = searchDocumentPages(
    [
      {page: 3, text: 'Quantum mechanics introduces the Hamiltonian operator.'},
      {page: 1, text: 'hamiltonian formalism in classical physics.'},
    ],
    'Hamiltonian',
    {caseSensitive: true},
  );
  assert.equal(exactHits.length, 1);
  assert.equal(exactHits[0].page, 3);
});

test('normalizeCatalogFormats safely handles strings, arrays, objects, and empty inputs', () => {
  assert.deepEqual(normalizeCatalogFormats('Text PDF'), ['Text PDF']);
  assert.deepEqual(normalizeCatalogFormats(['EPUB', 'PDF', '']), ['EPUB', 'PDF']);
  assert.deepEqual(normalizeCatalogFormats(undefined), []);
  assert.deepEqual(normalizeCatalogFormats(null), []);
  assert.deepEqual(normalizeCatalogFormats({a: 1}), []);
});

test('Two-way disk folder sync detects added files and removed synced files accurately', () => {
  const syncedBook: BookMetadata = {
    id: 'b_synced',
    ownerId: 'local',
    title: 'Topology',
    author: 'Munkres',
    format: 'pdf',
    folderPath: '/Books/Math',
    diskRelPath: 'Books/Math/Topology.pdf',
    fileSize: 2048,
    pageCount: 10,
    currentPage: 1,
    progress: 10,
    isFavorite: false,
    offlinePinned: true,
    tags: ['pdf'],
    addedAt: 1,
    updatedAtMs: 1,
  };

  assert.equal(
    buildDiskRelativePathForBook('Books', '/Books/Math', 'Calculus.pdf'),
    'Books/Math/Calculus.pdf',
  );

  // Disk folder now has Calculus.pdf added and Topology.pdf deleted from disk
  const newDiskFile = {
    name: 'Calculus.pdf',
    size: 4096,
    lastModified: 900,
    webkitRelativePath: 'Books/Math/Calculus.pdf',
  } as unknown as File;

  const diff = diffTwoWayDiskSync(
    [newDiskFile],
    ['books/math/topology.pdf|2048|100'],
    ['Books/Math/Topology.pdf'],
    [syncedBook],
  );

  assert.equal(diff.newFiles.length, 1);
  assert.equal(diff.newFiles[0].name, 'Calculus.pdf');
  assert.deepEqual(diff.deletedBookIds, ['b_synced']);
});

test('LibGen topic URLs, Fiction/SciMag table parsing, nginx detection, alternate mirrors, and browse proxy work accurately', () => {
  assert.equal(LIBGEN_TOPICS.length, 7);

  // Plus topics & Classic fiction / scimag URLs
  const plusFiction = buildLibgenSearchUrl('https://libgen.bz', 'dune', 'title', 50, 'fiction');
  assert.match(plusFiction, /topics%5B%5D=f/);
  const classicFiction = buildLibgenSearchUrl('https://libgen.is', 'dune', 'title', 50, 'fiction');
  assert.match(classicFiction, /^https:\/\/libgen\.is\/fiction\/\?q=dune/);
  const classicArticles = buildLibgenSearchUrl('https://libgen.is', 'quantum', 'def', 50, 'articles');
  assert.match(classicArticles, /^https:\/\/libgen\.is\/scimag\/\?q=quantum/);

  // Nginx / ISP block detection
  assert.equal(isNginxOrBlockedPage('<html><head><title>Welcome to nginx!</title></head><body><center>nginx/1.18</center></body></html>'), true);
  assert.equal(isNginxOrBlockedPage('<form><input name="req"><table class="c"></table></form>'), false);

  // Classic Fiction table parsing
  const fictionHtml = `
    <table class="catalog">
      <tr><th>Author</th><th>Series</th><th>Title</th><th>Language</th><th>File</th><th>Mirrors</th></tr>
      <tr>
        <td>Frank Herbert</td>
        <td>Dune Chronicles</td>
        <td><a href="/fiction/abcdef0123456789abcdef0123456789">Dune</a></td>
        <td>English</td>
        <td>EPUB / 1.4 MB</td>
        <td><a href="https://library.lol/fiction/abcdef0123456789abcdef0123456789">[1]</a></td>
      </tr>
    </table>
  `;
  const fictionParsed = parseLibgenSearchHtml(fictionHtml, 'https://libgen.is', 'fiction');
  assert.equal(fictionParsed.length, 1);
  assert.equal(fictionParsed[0].title, 'Dune');
  assert.equal(fictionParsed[0].extension, 'epub');
  assert.equal(fictionParsed[0].topic, 'fiction');

  // Alternate mirror fallback generation + browse link proxy rewriting + pronunciation audio URL
  const alts = buildAlternateLibgenDownloadUrls('0123456789abcdef0123456789abcdef', 'https://libgen.bz/ads.php?md5=0123456789abcdef0123456789abcdef');
  assert.ok(alts.some((u) => u.includes('libgen.la')));
  assert.ok(alts.some((u) => u.includes('library.lol')));

  const proxied = rewriteHtmlForProxyBrowse('<script>alert(1)</script><a href="/get.php?md5=abc">GET</a>', 'https://libgen.la/ads.php');
  assert.ok(!proxied.includes('<script>'));
  assert.ok(proxied.includes('/api/libgen/browse?url='));

  const pronUrl = buildGooglePronounceAudioUrl('epistemology', 'en');
  assert.equal(pronUrl, '/api/translate/pronounce?text=epistemology&tl=en');
});

test('RESOURCE_LIMITS keep crisp 2x DPR, canvas count/byte ceiling, and continuous window strictly bounded', () => {
  assert.ok(RESOURCE_LIMITS.maxRenderDpr >= 1.5 && RESOURCE_LIMITS.maxRenderDpr <= 2.0);
  assert.ok(RESOURCE_LIMITS.maxCanvasCount <= 4);
  assert.ok(RESOURCE_LIMITS.maxCanvasBytes <= 64 * 1024 * 1024);
  assert.ok(RESOURCE_LIMITS.maxSheetPixelWidth >= 2560 && RESOURCE_LIMITS.maxSheetPixelWidth <= 3200);
  assert.ok(RESOURCE_LIMITS.continuousPageWindow <= 4);
});

test('normalizePdfBytes strips leading preamble bytes before %PDF- header', () => {
  const dirty = new TextEncoder().encode('garbage-header\r\n%PDF-1.4\n1 0 obj');
  const cleaned = normalizePdfBytes(dirty.buffer);
  assert.equal(new TextDecoder().decode(cleaned.slice(0, 8)), '%PDF-1.4');
});

test('LibGen Plus default search sends all 6 main-site columns and skips italic date/vol links in titles', () => {
  const defaultPlusUrl = buildLibgenSearchUrl('https://libgen.li', 'linear algebra', 'def', 50, 'all');
  for (const col of ['t', 'a', 's', 'y', 'p', 'i']) {
    assert.ok(defaultPlusUrl.includes(`columns%5B%5D=${col}`), `Missing column ${col}`);
  }

  const realRowHtml = `
    <table class="table  table-striped" id="tablelibgen">
      <tr>
        <td>
          <b><a href="series.php?id=16672">Linear Algebra and its Applications</a>
          <a href="edition.php?id=8693623"><i> 1990-jul vol. 136 iss. none</i></a> pp.277-279</b><br>
          <a href="edition.php?id=8693623">Report : NIU conference on linear algebra <i></i></a><br>
          <a href="edition.php?id=8693623"><i><font color="green">DOI: 10.1016/0024-3795(90)90034-a</font></a></i>
        </td>
        <td>Biswa Nath Datta</td>
        <td>Elsevier</td>
        <td><nobr>1990</nobr></td>
        <td>English</td>
        <td>3</td>
        <td><nobr><a href="/file.php?id=8942116">420 KB</a></nobr></td>
        <td>pdf</td>
        <td><a href="/ads.php?md5=0123456789abcdef0123456789abcdef">1</a></td>
      </tr>
    </table>
  `;
  const parsed = parseLibgenSearchHtml(realRowHtml, 'https://libgen.li', 'all');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, 'Report : NIU conference on linear algebra');
  assert.equal(parsed[0].authors, 'Biswa Nath Datta');
});

test('diffTwoWayDiskMetadata filters unchanged entries without reading binaries and spots additions/deletions', () => {
  const existingBooks: BookMetadata[] = [
    {
      id: 'b_keep',
      ownerId: 'local',
      title: 'Topology',
      author: 'Munkres',
      format: 'pdf',
      folderPath: '/Books/Math',
      diskRelPath: 'Books/Math/Topology.pdf',
      fileSize: 2048,
      pageCount: 10,
      currentPage: 1,
      progress: 10,
      isFavorite: false,
      offlinePinned: true,
      tags: ['pdf'],
      addedAt: 1,
      updatedAtMs: 1,
    },
    {
      id: 'b_other_folder',
      ownerId: 'local',
      title: 'Functional Analysis',
      author: 'Rudin',
      format: 'pdf',
      folderPath: '/Local Drive',
      fileSize: 5120,
      pageCount: 20,
      currentPage: 1,
      progress: 5,
      isFavorite: false,
      offlinePinned: true,
      tags: ['pdf'],
      addedAt: 1,
      updatedAtMs: 1,
    },
    {
      id: 'b_removed',
      ownerId: 'local',
      title: 'Geometry',
      author: 'Hartshorne',
      format: 'pdf',
      folderPath: '/Books/Math',
      diskRelPath: 'Books/Math/Geometry.pdf',
      fileSize: 4096,
      pageCount: 12,
      currentPage: 1,
      progress: 8,
      isFavorite: false,
      offlinePinned: true,
      tags: ['pdf'],
      addedAt: 1,
      updatedAtMs: 1,
    },
  ];

  const diff = diffTwoWayDiskMetadata(
    [
      {relPath: 'Books/Math/Topology.pdf', name: 'Topology.pdf', size: 2048, lastModified: 100},
      {relPath: 'Books/Math/Functional_Analysis.pdf', name: 'Functional_Analysis.pdf', size: 5120, lastModified: 250},
      {relPath: 'Books/Math/Algebra.djvu', name: 'Algebra.djvu', size: 8192, lastModified: 300},
    ],
    ['books/math/topology.pdf|2048|100', 'books/math/geometry.pdf|4096|200'],
    ['Books/Math/Topology.pdf', 'Books/Math/Geometry.pdf'],
    existingBooks,
  );

  assert.deepEqual(diff.newRelPaths, ['Books/Math/Algebra.djvu']);
  assert.deepEqual(diff.deletedBookIds, ['b_removed']);
  assert.equal(diff.skippedMetadataDuplicateCount, 1);
  assert.equal(diff.allSignatures.length, 3);
});

test('filterNonDuplicateWatchedFiles skips binary-identical renamed files already in library', async () => {
  const bytesSame = new TextEncoder().encode('%PDF-1.4 identical-content-payload');
  const bytesFresh = new TextEncoder().encode('%PDF-1.4 brand-new-book-payload');

  const existingBinary = bytesSame.slice().buffer;
  const existingBooks: BookMetadata[] = [
    {
      id: 'b_existing',
      ownerId: 'local',
      title: 'Original Title Inside App',
      author: 'Author',
      format: 'pdf',
      folderPath: '/LibGen Downloads',
      fileSize: bytesSame.byteLength,
      pageCount: 5,
      currentPage: 1,
      progress: 20,
      isFavorite: false,
      offlinePinned: true,
      tags: ['pdf'],
      addedAt: 1,
      updatedAtMs: 1,
    },
  ];

  const renamedDupFile = new File([bytesSame], 'Totally_Different_Disk_Name.pdf');
  const freshFile = new File([bytesFresh], 'Brand_New_Notes.pdf');

  const {uniqueFiles, skippedDuplicateNames} = await filterNonDuplicateWatchedFiles(
    [renamedDupFile, freshFile],
    existingBooks,
    async (id) => (id === 'b_existing' ? existingBinary : undefined),
  );

  assert.deepEqual(
    uniqueFiles.map((f) => f.name),
    ['Brand_New_Notes.pdf'],
  );
  assert.deepEqual(skippedDuplicateNames, ['Totally_Different_Disk_Name.pdf']);
});
