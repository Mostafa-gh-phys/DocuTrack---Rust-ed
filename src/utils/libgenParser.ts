export interface LibgenMirrorCandidate {
  url: string;
  label: string;
  engine: 'classic' | 'plus';
}

export interface LibgenMirrorStatus extends LibgenMirrorCandidate {
  open: boolean;
  latencyMs: number | null;
  statusCode?: number;
  error?: string;
}

export type LibgenTopic =
  | 'all'
  | 'scitech'
  | 'fiction'
  | 'articles'
  | 'comics'
  | 'magazines'
  | 'standards';

export const LIBGEN_TOPICS: {id: LibgenTopic; label: string}[] = [
  {id: 'all', label: 'All Materials'},
  {id: 'scitech', label: 'Science & Non-Fiction'},
  {id: 'fiction', label: 'Fiction & Literature'},
  {id: 'articles', label: 'Scientific Articles'},
  {id: 'comics', label: 'Comics & Graphic Novels'},
  {id: 'magazines', label: 'Magazines'},
  {id: 'standards', label: 'Technical Standards'},
];

export interface LibgenBookResult {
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
}

export type LibgenSortField = 'relevance' | 'title' | 'authors' | 'year' | 'sizeBytes' | 'extension';
export type LibgenSortDirection = 'asc' | 'desc';

export const DEFAULT_LIBGEN_MIRRORS: LibgenMirrorCandidate[] = [
  {url: 'https://libgen.bz', label: 'libgen.bz (Plus)', engine: 'plus'},
  {url: 'https://libgen.vg', label: 'libgen.vg (Plus)', engine: 'plus'},
  {url: 'https://libgen.la', label: 'libgen.la (Plus)', engine: 'plus'},
  {url: 'https://libgen.li', label: 'libgen.li (Plus)', engine: 'plus'},
  {url: 'https://libgen.gs', label: 'libgen.gs (Plus)', engine: 'plus'},
  {url: 'https://libgen.gl', label: 'libgen.gl (Plus)', engine: 'plus'},
  {url: 'https://libgen.is', label: 'libgen.is (Classic)', engine: 'classic'},
  {url: 'https://libgen.rs', label: 'libgen.rs (Classic)', engine: 'classic'},
  {url: 'https://libgen.st', label: 'libgen.st (Classic)', engine: 'classic'},
];

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(
    input
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' '),
  );
}

export function parseLibgenSizeToBytes(sizeLabel: string): number {
  const match = (sizeLabel || '').trim().match(/^([\d.,]+)\s*(B|KB|Kb|KiB|MB|Mb|MiB|GB|Gb|GiB)?$/i);
  if (!match) return 0;
  const num = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return 0;
  const unit = (match[2] || 'B').toUpperCase();
  if (unit.startsWith('G')) return Math.round(num * 1024 * 1024 * 1024);
  if (unit.startsWith('M')) return Math.round(num * 1024 * 1024);
  if (unit.startsWith('K')) return Math.round(num * 1024);
  return Math.round(num);
}

export function inferMirrorEngine(mirrorUrl: string): 'classic' | 'plus' {
  const lower = mirrorUrl.toLowerCase();
  if (/(libgen\.li|libgen\.gs|libgen\.vg|libgen\.la|libgen\.bz|libgen\.gl)/.test(lower)) {
    return 'plus';
  }
  return 'classic';
}

export function isNginxOrBlockedPage(html: string): boolean {
  const head = (html || '').slice(0, 6000);
  if (!head.trim()) return true;
  if (/bait\.className\s*=\s*["']ad\b/i.test(head)) return true;
  if (
    /<title>\s*(welcome to nginx|502 bad gateway|503 service|504 gateway|403 forbidden|404 not found|attention required!?\s*\|\s*cloudflare|just a moment)/i.test(
      head,
    )
  ) {
    return true;
  }
  if (
    /<center>\s*nginx(?:\/[\d.]+)?\s*<\/center>/i.test(head) ||
    /welcome to nginx!/i.test(head)
  ) {
    return true;
  }
  return false;
}

export function buildLibgenSearchUrl(
  mirrorOrigin: string,
  query: string,
  column: 'def' | 'title' | 'author' | 'identifier' | 'publisher' = 'def',
  limit = 50,
  topic: LibgenTopic = 'all',
): string {
  const origin = mirrorOrigin.replace(/\/+$/, '');
  const engine = inferMirrorEngine(origin);
  const cleanQ = encodeURIComponent(query.trim());
  const safeRes = [25, 50, 100].includes(limit) ? limit : 50;

  if (engine === 'plus') {
    const colMap: Record<string, string[]> = {
      def: ['t', 'a', 's', 'y', 'p', 'i'],
      title: ['t'],
      author: ['a'],
      identifier: ['i'],
      publisher: ['p'],
    };
    const topicCodes: Record<LibgenTopic, string[]> = {
      all: ['l', 'c', 'f', 'a', 'm', 'r', 's'],
      scitech: ['l'],
      fiction: ['f'],
      articles: ['a'],
      comics: ['c'],
      magazines: ['m'],
      standards: ['s'],
    };
    const selectedCols = (colMap[column] || colMap.def)
      .map((code) => `columns%5B%5D=${code}`)
      .join('&');
    const selectedTopics = (topicCodes[topic] || topicCodes.all)
      .map((code) => `topics%5B%5D=${code}`)
      .join('&');
    return `${origin}/index.php?req=${cleanQ}&${selectedCols}&objects%5B%5D=f&objects%5B%5D=e&objects%5B%5D=s&objects%5B%5D=a&objects%5B%5D=p&objects%5B%5D=w&${selectedTopics}&res=${safeRes}&filesuns=all`;
  }

  // Classic mirrors use dedicated endpoints per material type
  if (topic === 'fiction') {
    const criteriaMap: Record<string, string> = {
      def: '',
      title: 'title',
      author: 'authors',
      identifier: 'isbn',
      publisher: '',
    };
    const crit = criteriaMap[column] || '';
    return `${origin}/fiction/?q=${cleanQ}&criteria=${crit}&language=&format=`;
  }
  if (topic === 'articles') {
    return `${origin}/scimag/?q=${cleanQ}`;
  }
  const lgTopicMap: Record<LibgenTopic, string> = {
    all: 'libgen',
    scitech: 'libgen',
    fiction: 'fiction',
    articles: 'scimag',
    comics: 'comics',
    magazines: 'magz',
    standards: 'standarts',
  };
  const lgTopic = lgTopicMap[topic] || 'libgen';
  return `${origin}/search.php?req=${cleanQ}&lg_topic=${lgTopic}&open=0&view=simple&res=${safeRes}&phrase=1&column=${column}`;
}

export function buildAlternateLibgenDownloadUrls(
  md5: string,
  primaryUrl: string,
  mirrorOrigin?: string,
): string[] {
  const urls: string[] = [];
  const pushUnique = (u: string | null | undefined) => {
    if (!u || typeof u !== 'string') return;
    if (!urls.includes(u)) urls.push(u);
  };

  pushUnique(primaryUrl);
  const cleanMd5 = (md5 || '').trim().toLowerCase();
  if (/^[a-f0-9]{32}$/.test(cleanMd5)) {
    if (mirrorOrigin && inferMirrorEngine(mirrorOrigin) === 'plus') {
      pushUnique(`${mirrorOrigin.replace(/\/+$/, '')}/ads.php?md5=${cleanMd5}`);
    }
    pushUnique(`https://libgen.la/ads.php?md5=${cleanMd5}`);
    pushUnique(`https://libgen.bz/ads.php?md5=${cleanMd5}`);
    pushUnique(`https://libgen.vg/ads.php?md5=${cleanMd5}`);
    pushUnique(`https://libgen.li/ads.php?md5=${cleanMd5}`);
    pushUnique(`https://libgen.gs/ads.php?md5=${cleanMd5}`);
    pushUnique(`https://library.lol/main/${cleanMd5}`);
    pushUnique(`https://library.gift/main/${cleanMd5}`);
  }
  return urls;
}

export function extractAttributeValue(htmlTag: string, attrName: string): string | null {
  const regex = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = htmlTag.match(regex);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

export function resolveSafeHttpUrl(rawHref: string, baseOrigin: string): string | null {
  if (!rawHref) return null;
  try {
    const resolved = new URL(rawHref.trim(), baseOrigin);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Parses HTML search tables from Classic LibGen (.is/.rs/.st non-fiction, fiction, scimag) and Plus (.li/.gs/.vg/.bz/.la).
 */
export function parseLibgenSearchHtml(
  html: string,
  mirrorOrigin: string,
  topicHint?: LibgenTopic,
): LibgenBookResult[] {
  const origin = mirrorOrigin.replace(/\/+$/, '');
  const results: LibgenBookResult[] = [];
  const seenKeys = new Set<string>();

  const isFictionCatalog =
    topicHint === 'fiction' || /<table[^>]*class=["'][^"']*\bcatalog\b[^"']*["']/i.test(html);
  const isScimagCatalog =
    topicHint === 'articles' || (/scimag/i.test(html) && /<th[^>]*>\s*Journal\s*<\/th>/i.test(html));

  // Locate primary result table (class="c", id="tablelibgen", or class="catalog")
  const tableMatch =
    html.match(/<table[^>]*class=["'][^"']*\bc\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i) ||
    html.match(/<table[^>]*id=["']?tablelibgen["']?[^>]*>([\s\S]*?)<\/table>/i) ||
    html.match(/<table[^>]*class=["'][^"']*\bcatalog\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);

  const tableBody = tableMatch ? tableMatch[1] : html;
  const rowMatches = tableBody.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];

  for (let i = 0; i < rowMatches.length; i++) {
    const row = rowMatches[i];
    if (/<th\b/i.test(row) && !/<td\b/i.test(row)) continue;

    const cellMatches = row.match(/<td\b[^>]*>([\s\S]*?)<\/td>/gi) || [];
    const minCells = isFictionCatalog || isScimagCatalog ? 5 : 8;
    if (cellMatches.length < minCells) continue;

    const cellTexts = cellMatches.map((c) => stripHtmlTags(c));
    const md5Match = row.match(/md5=([a-fA-F0-9]{32})/i) || row.match(/\b([a-fA-F0-9]{32})\b/);
    const md5 = md5Match ? md5Match[1].toLowerCase() : '';

    const anchorRegex = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi;
    const linkHrefMatches = Array.from(row.matchAll(anchorRegex));

    const idCandidate = cellTexts[0].match(/^\d+$/) ? cellTexts[0] : `row_${i}`;
    let authors = '';
    let title = '';
    let publisher = '';
    let yearRaw = '';
    let pagesRaw = '';
    let language = '';
    let sizeLabel = '';
    let extension = '';

    if (isFictionCatalog && cellMatches.length >= 5 && cellMatches.length <= 7) {
      // Classic /fiction/ layout: [0] Author(s), [1] Series, [2] Title, [3] Language, [4] File ("EPUB / 1.2 MB")
      authors = cellTexts[0] || '';
      title = cellTexts[2] || cellTexts[1] || '';
      publisher = cellTexts[1] ? `Series: ${cellTexts[1]}` : 'Fiction Archive';
      language = cellTexts[3] || 'English';
      const fileSpec = cellTexts[4] || '';
      const fileMatch = fileSpec.match(/([a-z0-9]+)\s*\/\s*([\d.,]+\s*[KMGT]?B)/i);
      if (fileMatch) {
        extension = fileMatch[1];
        sizeLabel = fileMatch[2];
      } else {
        extension = fileSpec.split(/[\s/]+/)[0] || 'epub';
        sizeLabel = fileSpec;
      }
    } else if (isScimagCatalog && cellMatches.length >= 5 && cellMatches.length <= 7) {
      // Classic /scimag/ layout: [0] Author(s), [1] Article Title + DOI, [2] Journal + Year, [3] Size, [4] Mirrors
      authors = cellTexts[0] || '';
      title = cellTexts[1] || '';
      publisher = cellTexts[2] || 'Journal Article';
      yearRaw = cellTexts[2] || '';
      sizeLabel = cellTexts[3] || '';
      extension = 'pdf';
      language = 'English';
    } else {
      const titleFromCell2 = cellMatches[2]
        ? stripHtmlTags(cellMatches[2].replace(/<font[^>]*>[\s\S]*?<\/font>/gi, ' '))
        : '';

      if (cellMatches.length >= 9 && /^\d+$/.test(cellTexts[0])) {
        authors = cellTexts[1];
        title = titleFromCell2 || cellTexts[2];
        publisher = cellTexts[3];
        yearRaw = cellTexts[4];
        pagesRaw = cellTexts[5];
        language = cellTexts[6];
        sizeLabel = cellTexts[7];
        extension = cellTexts[8];
      } else {
        // Plus engine layout: cell[0] = title/edition, cell[1] = authors, cell[2] = publisher, cell[3] = year, cell[4] = lang, cell[5] = pages, cell[6] = size, cell[7] = ext
        const cell0Links = cellMatches[0] ? Array.from(cellMatches[0].matchAll(anchorRegex)) : [];
        const isValidPlusTitleLink = (attrs: string, innerHtml: string): boolean => {
          if (!/(?:edition|book\/index)\.php/i.test(attrs)) return false;
          if (/<font\b/i.test(innerHtml)) return false;
          if (/^<i\b/i.test(innerHtml.trim())) return false;
          const txt = stripHtmlTags(innerHtml);
          if (txt.length < 2) return false;
          if (/^\d{4}(?:-[a-z]{3})?\s+vol\./i.test(txt)) return false;
          if (/^(?:ISBN|DOI|ISSN)\s*:/i.test(txt)) return false;
          return true;
        };
        const plusEditionLink =
          cell0Links.find((m) => isValidPlusTitleLink(m[1], m[2])) ||
          cell0Links.find((m) => /(?:edition|book\/index)\.php/i.test(m[1]) && !/<font\b/i.test(m[2]) && stripHtmlTags(m[2]).length >= 2);
        const cell0Cleaned = cellMatches[0]
          ? stripHtmlTags(
              cellMatches[0]
                .replace(/<font[^>]*>[\s\S]*?<\/font>/gi, ' ')
                .replace(/<span[^>]*class=["'][^"']*badge[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, ' '),
            )
          : '';
        title =
          (plusEditionLink
            ? stripHtmlTags(plusEditionLink[2].replace(/<font[^>]*>[\s\S]*?<\/font>/gi, ' '))
            : '') ||
          cell0Cleaned ||
          stripHtmlTags(cellMatches[0] || '');
        authors = cellTexts[1] || '';
        publisher = cellTexts[2] || '';
        yearRaw = cellTexts[3] || '';
        language = cellTexts[4] || '';
        pagesRaw = cellTexts[5] || '';
        sizeLabel = cellTexts[6] || '';
        extension = cellTexts[7] || '';
      }
    }

    title = title.trim();
    if (!title || /^(id|title|author)$/i.test(title)) continue;

    const cleanExt = (extension || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!cleanExt && !md5) continue;

    const yearMatch = yearRaw.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
    const year = yearMatch ? Number(yearMatch[1]) : null;
    const pagesMatch = pagesRaw.match(/\d+/);
    const pages = pagesMatch ? Number(pagesMatch[0]) : null;

    const detailLink =
      linkHrefMatches.find((m) => /(book\/index\.php|edition\.php|fiction\/[a-f0-9]{32})/i.test(m[1])) ||
      linkHrefMatches.find((m) => /(file\.php|ads\.php)/i.test(m[1]));

    let detailUrl = md5 ? `${origin}/book/index.php?md5=${md5}` : origin;
    if (detailLink) {
      const href = extractAttributeValue(detailLink[1], 'href');
      const resolved = href ? resolveSafeHttpUrl(href, origin) : null;
      if (resolved) detailUrl = resolved;
    }

    const downloadLinkCandidate = linkHrefMatches.find((m) => {
      const href = extractAttributeValue(m[1], 'href') || '';
      return /(library\.lol|library\.gift|libgen\.(li|is|rs|st|gs|vg|la|bz|gl)\/(ads|get)\.php|\/ads\.php|\/get\.php)/i.test(
        href,
      );
    });
    const fallbackDownloadUrl = md5
      ? inferMirrorEngine(origin) === 'plus'
        ? `${origin}/ads.php?md5=${md5}`
        : `https://library.lol/main/${md5}`
      : detailUrl;

    const extractedHref = downloadLinkCandidate
      ? extractAttributeValue(downloadLinkCandidate[1], 'href')
      : null;
    const downloadPageUrl =
      (extractedHref ? resolveSafeHttpUrl(extractedHref, origin) : null) || fallbackDownloadUrl;

    const key = md5 || `${title.toLowerCase()}|${cleanExt}|${sizeLabel}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    results.push({
      id: md5 || idCandidate,
      md5,
      title,
      authors: authors || 'Unknown Author',
      publisher: publisher || '—',
      year,
      pages,
      language: language || 'English',
      sizeLabel: sizeLabel || '—',
      sizeBytes: parseLibgenSizeToBytes(sizeLabel),
      extension: cleanExt || 'pdf',
      mirrorOrigin: origin,
      detailUrl,
      downloadPageUrl,
      topic: topicHint,
    });
  }

  return results;
}

/**
 * Extracts direct file download URLs from a LibGen mirror landing page (library.lol / ads.php / get.php).
 */
export function extractLibgenDirectUrls(html: string, pageUrl: string): string[] {
  const candidates: string[] = [];
  const links = Array.from(html.matchAll(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi));

  for (const m of links) {
    const href = extractAttributeValue(m[1], 'href');
    if (!href) continue;
    const label = stripHtmlTags(m[2]).toLowerCase();
    const resolved = resolveSafeHttpUrl(href, pageUrl);
    if (!resolved) continue;

    if (
      /\bget\b|download|cloudflare|ipfs|pinata|dweb/i.test(label) ||
      /(get\.php|download\/|cloudflare-ipfs|ipfs\.io)/i.test(resolved)
    ) {
      if (!candidates.includes(resolved)) {
        candidates.push(resolved);
      }
    }
  }
  return candidates;
}

export function sortLibgenResults(
  items: LibgenBookResult[],
  sortBy: LibgenSortField,
  direction: LibgenSortDirection,
): LibgenBookResult[] {
  if (sortBy === 'relevance') {
    return direction === 'asc' ? [...items].reverse() : [...items];
  }
  const factor = direction === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    switch (sortBy) {
      case 'title':
        return a.title.localeCompare(b.title) * factor;
      case 'authors':
        return a.authors.localeCompare(b.authors) * factor;
      case 'year':
        return ((a.year || 0) - (b.year || 0)) * factor;
      case 'sizeBytes':
        return (a.sizeBytes - b.sizeBytes) * factor;
      case 'extension':
        return a.extension.localeCompare(b.extension) * factor;
      default:
        return 0;
    }
  });
}

/**
 * Discovers additional mirror URLs listed on LibGen wiki/mirror directory HTML pages.
 */
export function extractDiscoveredMirrorsFromHtml(html: string): LibgenMirrorCandidate[] {
  const discovered: LibgenMirrorCandidate[] = [];
  const seen = new Set(DEFAULT_LIBGEN_MIRRORS.map((m) => m.url.toLowerCase()));
  const matches = html.match(/https?:\/\/libgen\.[a-z]{2,6}/gi) || [];

  for (const raw of matches) {
    const clean = raw.toLowerCase().replace(/\/+$/, '');
    if (seen.has(clean)) continue;
    seen.add(clean);
    const host = clean.replace(/^https?:\/\//, '');
    discovered.push({
      url: clean,
      label: `${host} (Discovered)`,
      engine: inferMirrorEngine(clean),
    });
    if (discovered.length >= 8) break;
  }
  return discovered;
}

/**
 * Normalizes catalog `format` fields (Internet Archive returns string | string[] | null) safely.
 */
export function normalizeCatalogFormats(rawFormat: unknown): string[] {
  if (Array.isArray(rawFormat)) {
    return rawFormat.map((entry) => String(entry ?? '').trim()).filter(Boolean);
  }
  if (typeof rawFormat === 'string') {
    const trimmed = rawFormat.trim();
    if (!trimmed) return [];
    return trimmed
      .split(/[,;|]+/)
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Rewrites HTML fetched via the server LibGen proxy so links route safely through `/api/libgen/browse`
 * without ISP DNS or nginx blocking the user's browser.
 */
export function rewriteHtmlForProxyBrowse(html: string, baseUrl: string): string {
  const baseHref = baseUrl.replace(/"/g, '&quot;');
  const sanitized = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  const rewrittenLinks = sanitized.replace(
    /(<a\b[^>]*\bhref\s*=\s*)(["'])([^"']+)\2/gi,
    (full, prefix, quote, rawHref) => {
      if (rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return full;
      const abs = resolveSafeHttpUrl(rawHref, baseUrl);
      if (!abs) return full;
      const proxied = `/api/libgen/browse?url=${encodeURIComponent(abs)}`;
      return `${prefix}${quote}${proxied}${quote}`;
    },
  );

  const banner = `<div style="position:sticky;top:0;z-index:9999;background:#0f172a;color:#e2e8f0;padding:8px 14px;font:12px/1.4 system-ui,sans-serif;border-bottom:1px solid #334155;">DocuTrack Mirror Proxy · Viewing ${baseHref}</div>`;
  if (/<head\b[^>]*>/i.test(rewrittenLinks)) {
    return rewrittenLinks
      .replace(/<head\b([^>]*)>/i, `<head$1><base href="${baseHref}">`)
      .replace(/<body\b([^>]*)>/i, `<body$1>${banner}`);
  }
  return `<base href="${baseHref}">${banner}${rewrittenLinks}`;
}
