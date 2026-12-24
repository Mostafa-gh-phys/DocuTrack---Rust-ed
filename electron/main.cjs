const {app, BrowserWindow, Menu, shell, ipcMain, dialog} = require('electron');
const fs = require('fs');
const http = require('http');
const path = require('path');

// Restrict renderer JS heap, disk cache, and background CPU usage without impairing document decoding
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=384');
app.commandLine.appendSwitch('renderer-process-limit', '2');
app.commandLine.appendSwitch('disk-cache-size', '52428800');
app.commandLine.appendSwitch('media-cache-size', '16777216');

let mainWindow = null;
let serverInstance = null;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.bcmap': 'application/octet-stream',
};

const SUPPORTED_BOOK_EXTS = new Set(['.pdf', '.epub', '.djvu']);

function readHttpJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      if (raw.length < 2 * 1024 * 1024) raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  });
  res.end(JSON.stringify(payload));
}

const DESKTOP_LIBGEN_MIRRORS = [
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

function isNginxOrBlockedPage(html) {
  const head = String(html || '').slice(0, 6000);
  if (!head.trim()) return true;
  if (/bait\.className\s*=\s*["']ad\b/i.test(head)) return true;
  if (
    /<title>\s*(welcome to nginx|502 bad gateway|503 service|504 gateway|403 forbidden|404 not found|attention required!?\s*\|\s*cloudflare|just a moment)/i.test(
      head,
    )
  ) {
    return true;
  }
  return /<center>\s*nginx(?:\/[\d.]+)?\s*<\/center>/i.test(head) || /welcome to nginx!/i.test(head);
}

function inferDesktopMirrorEngine(url) {
  return /(libgen\.li|libgen\.gs|libgen\.vg|libgen\.la|libgen\.bz|libgen\.gl)/i.test(url) ? 'plus' : 'classic';
}

function decodeHtmlEntities(input) {
  return String(input || '')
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

function stripHtmlTags(input) {
  return decodeHtmlEntities(
    String(input || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' '),
  );
}

function parseDesktopSizeToBytes(sizeLabel) {
  const match = String(sizeLabel || '')
    .trim()
    .match(/^([\d.,]+)\s*(B|KB|Kb|KiB|MB|Mb|MiB|GB|Gb|GiB)?$/i);
  if (!match) return 0;
  const num = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return 0;
  const unit = (match[2] || 'B').toUpperCase();
  if (unit.startsWith('G')) return Math.round(num * 1024 * 1024 * 1024);
  if (unit.startsWith('M')) return Math.round(num * 1024 * 1024);
  if (unit.startsWith('K')) return Math.round(num * 1024);
  return Math.round(num);
}

function extractAttr(tag, attrName) {
  const regex = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = String(tag || '').match(regex);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function resolveHttpUrl(rawHref, baseOrigin) {
  if (!rawHref) return null;
  try {
    const resolved = new URL(rawHref.trim(), baseOrigin);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function buildDesktopLibgenSearchUrl(mirrorOrigin, query, column, limit, topic) {
  const origin = mirrorOrigin.replace(/\/+$/, '');
  const engine = inferDesktopMirrorEngine(origin);
  const cleanQ = encodeURIComponent(query.trim());
  const safeRes = [25, 50, 100].includes(limit) ? limit : 50;

  if (engine === 'plus') {
    const colMap = {
      def: ['t', 'a', 's', 'y', 'p', 'i'],
      title: ['t'],
      author: ['a'],
      identifier: ['i'],
      publisher: ['p'],
    };
    const topicCodes = {
      all: ['l', 'c', 'f', 'a', 'm', 'r', 's'],
      scitech: ['l'],
      fiction: ['f'],
      articles: ['a'],
      comics: ['c'],
      magazines: ['m'],
      standards: ['s'],
    };
    const selectedCols = (colMap[column] || colMap.def).map((c) => `columns%5B%5D=${c}`).join('&');
    const selectedTopics = (topicCodes[topic] || topicCodes.all).map((c) => `topics%5B%5D=${c}`).join('&');
    return `${origin}/index.php?req=${cleanQ}&${selectedCols}&objects%5B%5D=f&objects%5B%5D=e&objects%5B%5D=s&objects%5B%5D=a&objects%5B%5D=p&objects%5B%5D=w&${selectedTopics}&res=${safeRes}&filesuns=all`;
  }

  if (topic === 'fiction') {
    const criteriaMap = {def: '', title: 'title', author: 'authors', identifier: 'isbn', publisher: ''};
    return `${origin}/fiction/?q=${cleanQ}&criteria=${criteriaMap[column] || ''}&language=&format=`;
  }
  if (topic === 'articles') {
    return `${origin}/scimag/?q=${cleanQ}`;
  }
  const lgTopicMap = {
    all: 'libgen',
    scitech: 'libgen',
    fiction: 'fiction',
    articles: 'scimag',
    comics: 'comics',
    magazines: 'magz',
    standards: 'standarts',
  };
  return `${origin}/search.php?req=${cleanQ}&lg_topic=${lgTopicMap[topic] || 'libgen'}&open=0&view=simple&res=${safeRes}&phrase=1&column=${column || 'def'}`;
}

function buildDesktopAlternateDownloadUrls(md5, primaryUrl, mirrorOrigin) {
  const urls = [];
  const pushUnique = (u) => {
    if (u && typeof u === 'string' && !urls.includes(u)) urls.push(u);
  };
  pushUnique(primaryUrl);
  const cleanMd5 = String(md5 || '').trim().toLowerCase();
  if (/^[a-f0-9]{32}$/.test(cleanMd5)) {
    if (mirrorOrigin && inferDesktopMirrorEngine(mirrorOrigin) === 'plus') {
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

function parseDesktopLibgenHtml(html, mirrorOrigin, topicHint) {
  const origin = mirrorOrigin.replace(/\/+$/, '');
  const results = [];
  const seenKeys = new Set();
  const isFictionCatalog =
    topicHint === 'fiction' || /<table[^>]*class=["'][^"']*\bcatalog\b[^"']*["']/i.test(html);
  const isScimagCatalog =
    topicHint === 'articles' || (/scimag/i.test(html) && /<th[^>]*>\s*Journal\s*<\/th>/i.test(html));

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

    let authors = '';
    let title = '';
    let publisher = '';
    let yearRaw = '';
    let pagesRaw = '';
    let language = '';
    let sizeLabel = '';
    let extension = '';

    if (isFictionCatalog && cellMatches.length >= 5 && cellMatches.length <= 7) {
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
      authors = cellTexts[0] || '';
      title = cellTexts[1] || '';
      publisher = cellTexts[2] || 'Journal Article';
      yearRaw = cellTexts[2] || '';
      sizeLabel = cellTexts[3] || '';
      extension = 'pdf';
      language = 'English';
    } else if (cellMatches.length >= 9 && /^\d+$/.test(cellTexts[0])) {
      authors = cellTexts[1];
      title = stripHtmlTags(cellMatches[2].replace(/<font[^>]*>[\s\S]*?<\/font>/gi, ' ')) || cellTexts[2];
      publisher = cellTexts[3];
      yearRaw = cellTexts[4];
      pagesRaw = cellTexts[5];
      language = cellTexts[6];
      sizeLabel = cellTexts[7];
      extension = cellTexts[8];
    } else {
      const cell0Links = cellMatches[0] ? Array.from(cellMatches[0].matchAll(anchorRegex)) : [];
      const isValidPlusTitleLink = (attrs, innerHtml) => {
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
      const resolved = resolveHttpUrl(extractAttr(detailLink[1], 'href') || '', origin);
      if (resolved) detailUrl = resolved;
    }

    const downloadLinkCandidate = linkHrefMatches.find((m) => {
      const href = extractAttr(m[1], 'href') || '';
      return /(library\.lol|library\.gift|libgen\.(li|is|rs|st|gs|vg|la|bz|gl)\/(ads|get)\.php|\/ads\.php|\/get\.php)/i.test(href);
    });
    const fallbackDownloadUrl = md5
      ? inferDesktopMirrorEngine(origin) === 'plus'
        ? `${origin}/ads.php?md5=${md5}`
        : `https://library.lol/main/${md5}`
      : detailUrl;
    const extractedHref = downloadLinkCandidate ? extractAttr(downloadLinkCandidate[1], 'href') : null;
    const downloadPageUrl = (extractedHref ? resolveHttpUrl(extractedHref, origin) : null) || fallbackDownloadUrl;

    const key = md5 || `${title.toLowerCase()}|${cleanExt}|${sizeLabel}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    results.push({
      id: md5 || `row_${i}`,
      md5,
      title,
      authors: authors || 'Unknown Author',
      publisher: publisher || '—',
      year,
      pages,
      language: language || 'English',
      sizeLabel: sizeLabel || '—',
      sizeBytes: parseDesktopSizeToBytes(sizeLabel),
      extension: cleanExt || 'pdf',
      mirrorOrigin: origin,
      detailUrl,
      downloadPageUrl,
      topic: topicHint,
    });
  }
  return results;
}

function extractDesktopDirectDownloadUrls(html, pageUrl) {
  const candidates = [];
  const links = Array.from(String(html || '').matchAll(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi));
  for (const m of links) {
    const href = extractAttr(m[1], 'href');
    if (!href) continue;
    const label = stripHtmlTags(m[2]).toLowerCase();
    const resolved = resolveHttpUrl(href, pageUrl);
    if (!resolved) continue;
    if (/\bget\b|download|cloudflare|ipfs|pinata|dweb/i.test(label) || /(get\.php|download\/|cloudflare-ipfs|ipfs\.io)/i.test(resolved)) {
      if (!candidates.includes(resolved)) candidates.push(resolved);
    }
  }
  return candidates;
}

function rewriteHtmlForDesktopBrowse(html, baseUrl) {
  const baseHref = String(baseUrl || '').replace(/"/g, '&quot;');
  const sanitized = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  const rewritten = sanitized.replace(/(<a\b[^>]*\bhref\s*=\s*)(["'])([^"']+)\2/gi, (full, prefix, quote, rawHref) => {
    if (rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return full;
    const abs = resolveHttpUrl(rawHref, baseUrl);
    if (!abs) return full;
    return `${prefix}${quote}/api/libgen/browse?url=${encodeURIComponent(abs)}${quote}`;
  });
  const banner = `<div style="position:sticky;top:0;z-index:9999;background:#0f172a;color:#e2e8f0;padding:8px 14px;font:12px/1.4 system-ui,sans-serif;border-bottom:1px solid #334155;">DocuTrack Mirror Proxy · Viewing ${baseHref}</div>`;
  if (/<head\b[^>]*>/i.test(rewritten)) {
    return rewritten.replace(/<head\b([^>]*)>/i, `<head$1><base href="${baseHref}">`).replace(/<body\b([^>]*)>/i, `<body$1>${banner}`);
  }
  return `<base href="${baseHref}">${banner}${rewritten}`;
}

async function handleDesktopApiRoute(req, res, reqUrl) {
  const pathname = reqUrl.pathname;

  if (pathname === '/api/health') {
    return sendJson(res, 200, {status: 'ok', desktop: true});
  }

  // Native desktop web translation endpoint (Google Translate + MyMemory)
  if (pathname === '/api/translate/web' && req.method === 'POST') {
    const body = await readHttpJsonBody(req);
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 2800) : '';
    const targetCode = typeof body.targetCode === 'string' ? body.targetCode.trim() : 'es';
    const sourceCode = typeof body.sourceCode === 'string' && body.sourceCode.trim() ? body.sourceCode.trim() : 'auto';
    if (!text) return sendJson(res, 400, {error: 'Text to translate is required.'});

    try {
      const gtUrl = new URL('https://translate.googleapis.com/translate_a/single');
      gtUrl.searchParams.set('client', 'gtx');
      gtUrl.searchParams.set('sl', sourceCode === targetCode ? 'auto' : sourceCode);
      gtUrl.searchParams.set('tl', targetCode === 'auto' ? 'en' : targetCode);
      gtUrl.searchParams.set('dt', 't');
      gtUrl.searchParams.set('q', text);
      const gtRes = await fetch(gtUrl.toString(), {signal: AbortSignal.timeout(8000)});
      if (gtRes.ok) {
        const gtData = await gtRes.json();
        if (Array.isArray(gtData) && Array.isArray(gtData[0])) {
          const translatedText = gtData[0]
            .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
            .join('')
            .trim();
          const detectedLanguage = typeof gtData[2] === 'string' ? gtData[2].toUpperCase() : 'AUTO';
          if (translatedText) {
            return sendJson(res, 200, {
              available: true,
              translatedText,
              detectedLanguage,
              providerUsed: 'Google Translate (Online)',
            });
          }
        }
      }
    } catch {
      // Fallback below
    }

    try {
      const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 500))}&langpair=${encodeURIComponent(
        `${sourceCode === 'auto' ? 'en' : sourceCode}|${targetCode}`,
      )}`;
      const mmRes = await fetch(mmUrl, {signal: AbortSignal.timeout(7000)});
      if (mmRes.ok) {
        const mmData = await mmRes.json();
        const translatedText = mmData?.responseData?.translatedText?.trim();
        if (mmData?.responseStatus === 200 && translatedText && !/MYMEMORY WARNING/i.test(translatedText)) {
          return sendJson(res, 200, {
            available: true,
            translatedText,
            detectedLanguage: sourceCode.toUpperCase(),
            providerUsed: 'MyMemory Online',
          });
        }
      }
    } catch {
      // Ignore
    }

    return sendJson(res, 200, {
      available: false,
      error: 'Online translation endpoint unavailable from this network.',
    });
  }

  // Google Vocabulary Pronunciation (IPA / Romanization / Definitions + Google TTS Audio Proxy)
  if (pathname === '/api/translate/pronounce' && req.method === 'GET') {
    const rawText = String(reqUrl.searchParams.get('text') || '').trim().slice(0, 320);
    const rawTl = String(reqUrl.searchParams.get('tl') || 'en').trim();
    const rawSl = String(reqUrl.searchParams.get('sl') || 'auto').trim();
    const mode = String(reqUrl.searchParams.get('mode') || 'audio');
    const tl = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(rawTl) ? rawTl : 'en';
    const sl = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(rawSl) ? rawSl : 'auto';
    if (!rawText) return sendJson(res, 400, {error: 'Vocabulary text is required.'});

    if (mode === 'info') {
      const guessedSourceLang =
        sl && sl !== 'auto'
          ? sl.split('-')[0].toLowerCase()
          : /[\u0600-\u06FF]/.test(rawText)
            ? 'ar'
            : /[\u4E00-\u9FFF]/.test(rawText)
              ? 'zh'
              : /[\u0400-\u04FF]/.test(rawText)
                ? 'ru'
                : 'en';
      let phonetic = '';
      let romanization = '';
      let detectedLang = guessedSourceLang;
      const definitions = [];
      const synonyms = [];

      const firstWord = rawText.split(/\s+/)[0]?.replace(/[^a-zA-Z\u00C0-\u024F'-]/g, '') || '';
      const shouldQueryDict = Boolean(firstWord && firstWord.length <= 42 && !/\s/.test(rawText.trim()));

      const gPromise = (async () => {
        try {
          const gUrl = new URL('https://translate.googleapis.com/translate_a/single');
          gUrl.searchParams.set('client', 'gtx');
          gUrl.searchParams.set('sl', sl);
          gUrl.searchParams.set('tl', tl);
          gUrl.searchParams.append('dt', 't');
          gUrl.searchParams.append('dt', 'rm');
          gUrl.searchParams.append('dt', 'md');
          gUrl.searchParams.append('dt', 'bd');
          gUrl.searchParams.set('q', rawText);
          const gRes = await fetch(gUrl.toString(), {signal: AbortSignal.timeout(3500)});
          if (gRes.ok) {
            const gData = await gRes.json();
            if (typeof gData[2] === 'string' && gData[2] && sl === 'auto') {
              detectedLang = gData[2].toLowerCase();
            }
            if (Array.isArray(gData[0])) {
              for (const seg of gData[0]) {
                if (Array.isArray(seg) && typeof seg[3] === 'string' && seg[3].trim()) {
                  romanization = seg[3].trim();
                  break;
                }
              }
            }
            if (Array.isArray(gData[12])) {
              for (const group of gData[12]) {
                if (!Array.isArray(group)) continue;
                const pos = typeof group[0] === 'string' ? group[0] : 'term';
                const entries = Array.isArray(group[1]) ? group[1] : [];
                for (const ent of entries.slice(0, 2)) {
                  if (Array.isArray(ent) && typeof ent[0] === 'string' && ent[0].trim()) {
                    definitions.push({
                      partOfSpeech: pos,
                      meaning: ent[0].trim(),
                      example: typeof ent[2] === 'string' ? ent[2].trim() : undefined,
                    });
                  }
                }
              }
            }
            if (Array.isArray(gData[11])) {
              for (const synGroup of gData[11]) {
                if (!Array.isArray(synGroup) || !Array.isArray(synGroup[1])) continue;
                for (const sEntry of synGroup[1]) {
                  if (Array.isArray(sEntry) && Array.isArray(sEntry[0])) {
                    for (const w of sEntry[0].slice(0, 4)) {
                      if (typeof w === 'string' && w.trim() && !synonyms.includes(w.trim())) {
                        synonyms.push(w.trim());
                      }
                    }
                  }
                }
              }
            }
          }
        } catch {
          // Ignore optional lookup
        }
      })();

      const dPromise = (async () => {
        if (!shouldQueryDict) return;
        try {
          const dRes = await fetch(
            `https://api.dictionaryapi.dev/api/v2/entries/${encodeURIComponent(guessedSourceLang)}/${encodeURIComponent(firstWord.toLowerCase())}`,
            {signal: AbortSignal.timeout(3500)},
          );
          if (dRes.ok) {
            const dJson = await dRes.json();
            const first = dJson?.[0];
            if (first) {
              phonetic =
                first.phonetic?.trim() ||
                first.phonetics?.find((p) => typeof p.text === 'string' && p.text.trim())?.text?.trim() ||
                '';
              if (definitions.length === 0 && Array.isArray(first.meanings)) {
                for (const m of first.meanings.slice(0, 2)) {
                  const def = m.definitions?.[0];
                  if (def?.definition) {
                    definitions.push({
                      partOfSpeech: m.partOfSpeech || 'word',
                      meaning: def.definition,
                      example: def.example,
                    });
                  }
                }
              }
            }
          }
        } catch {
          // Optional IPA dictionary
        }
      })();

      await Promise.allSettled([gPromise, dPromise]);

      return sendJson(res, 200, {
        text: rawText,
        language: tl,
        detectedLang,
        phonetic: phonetic || romanization || null,
        romanization: romanization || null,
        definitions: definitions.slice(0, 4),
        synonyms: synonyms.slice(0, 6),
        audioUrl: `/api/translate/pronounce?text=${encodeURIComponent(rawText)}&tl=${encodeURIComponent(tl)}`,
      });
    }

    try {
      const ttsUrl = new URL('https://translate.google.com/translate_tts');
      ttsUrl.searchParams.set('ie', 'UTF-8');
      ttsUrl.searchParams.set('client', 'tw-ob');
      ttsUrl.searchParams.set('tl', tl);
      ttsUrl.searchParams.set('q', rawText.slice(0, 200));
      const ttsRes = await fetch(ttsUrl.toString(), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://translate.google.com/',
        },
        signal: AbortSignal.timeout(4500),
      });
      const ct = (ttsRes.headers.get('content-type') || '').toLowerCase();
      if (!ttsRes.ok || !ct.includes('audio')) {
        res.writeHead(204);
        res.end();
        return;
      }
      const buf = Buffer.from(await ttsRes.arrayBuffer());
      res.writeHead(200, {'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store'});
      res.end(buf);
      return;
    } catch {
      res.writeHead(204);
      res.end();
      return;
    }
  }

  // Native desktop LibGen mirrors probe (rejects nginx/blocked gateway pages)
  if (pathname === '/api/libgen/mirrors') {
    const body = req.method === 'POST' ? await readHttpJsonBody(req) : {};
    const customMirror =
      (typeof body.customMirror === 'string' && body.customMirror) ||
      reqUrl.searchParams.get('customMirror') ||
      '';
    const candidates = [...DESKTOP_LIBGEN_MIRRORS];
    if (customMirror.trim()) {
      try {
        const u = new URL(customMirror.trim());
        if ((u.protocol === 'https:' || u.protocol === 'http:') && !candidates.some((c) => c.url === u.origin)) {
          candidates.unshift({
            url: u.origin,
            label: `${u.hostname} (Custom)`,
            engine: inferDesktopMirrorEngine(u.origin),
          });
        }
      } catch {
        // Ignore
      }
    }

    const mirrors = await Promise.all(
      candidates.slice(0, 10).map(async (c) => {
        const started = Date.now();
        try {
          const r = await fetch(c.url, {
            method: 'GET',
            headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'},
            signal: AbortSignal.timeout(4500),
          });
          const latencyMs = Date.now() - started;
          if (!r.ok) {
            return {...c, open: false, statusCode: r.status, latencyMs, error: `HTTP ${r.status}`};
          }
          const snippet = (await r.text()).slice(0, 14000);
          const blocked = isNginxOrBlockedPage(snippet);
          const looksLikeLibgen =
            !blocked && /name=["']?req["']?|search\.php|index\.php|tablelibgen|Library Genesis/i.test(snippet);
          return {
            ...c,
            open: looksLikeLibgen,
            statusCode: r.status,
            latencyMs,
            error: looksLikeLibgen ? undefined : blocked ? 'Nginx / ISP blocked page' : 'Unexpected response',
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

    mirrors.sort((a, b) => {
      if (a.open !== b.open) return a.open ? -1 : 1;
      return (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999);
    });

    const best = mirrors.find((m) => m.open);
    return sendJson(res, 200, {
      mirrors,
      bestMirror: best ? best.url : null,
      discoveredCount: 0,
    });
  }

  // Native desktop LibGen topic-aware search + Open Archive fallback
  if (pathname === '/api/libgen/search') {
    const q = (reqUrl.searchParams.get('q') || '').trim();
    const requestedMirror = (reqUrl.searchParams.get('mirror') || '').trim();
    const openMirrorsRaw = reqUrl.searchParams.get('openMirrors') || '';
    const column = reqUrl.searchParams.get('column') || 'def';
    const rawTopic = reqUrl.searchParams.get('topic') || 'all';
    const topic = ['all', 'scitech', 'fiction', 'articles', 'comics', 'magazines', 'standards'].includes(rawTopic)
      ? rawTopic
      : 'all';
    const limit = Math.min(100, Math.max(25, Number(reqUrl.searchParams.get('limit') || 50)));
    if (!q || q.length < 2) return sendJson(res, 400, {error: 'Search query must be at least 2 characters.'});

    const mirrorList = [];
    for (const m of [requestedMirror, ...openMirrorsRaw.split(',')].map((s) => s.trim()).filter(Boolean)) {
      try {
        const parsed = new URL(m);
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !mirrorList.includes(parsed.origin)) {
          mirrorList.push(parsed.origin);
        }
      } catch {
        // Ignore
      }
    }
    for (const def of DESKTOP_LIBGEN_MIRRORS) {
      if (!mirrorList.includes(def.url)) mirrorList.push(def.url);
    }

    for (const mirrorOrigin of mirrorList.slice(0, 6)) {
      try {
        const engine = inferDesktopMirrorEngine(mirrorOrigin);
        const topicsToQuery = engine === 'classic' && topic === 'all' ? ['scitech', 'fiction', 'articles'] : [topic];
        const aggregated = [];
        const seenIds = new Set();
        let anyOk = false;

        const responses = await Promise.allSettled(
          topicsToQuery.map(async (t) => {
            const url = buildDesktopLibgenSearchUrl(mirrorOrigin, q, column, limit, t);
            const r = await fetch(url, {
              headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', Accept: 'text/html'},
              signal: AbortSignal.timeout(7500),
            });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const html = await r.text();
            if (isNginxOrBlockedPage(html)) throw new Error('Nginx blocked page');
            anyOk = true;
            return parseDesktopLibgenHtml(html, mirrorOrigin, t);
          }),
        );

        for (const qr of responses) {
          if (qr.status === 'fulfilled') {
            for (const item of qr.value) {
              if (!seenIds.has(item.id)) {
                seenIds.add(item.id);
                aggregated.push(item);
              }
            }
          }
        }
        if (aggregated.length > 0 || (anyOk && requestedMirror === mirrorOrigin)) {
          return sendJson(res, 200, {usedMirror: mirrorOrigin, results: aggregated});
        }
      } catch {
        // Try next mirror
      }
    }

    // Fallback to Open Archive if all LibGen mirrors are blocked on this network
    try {
      const searchUrl = new URL('https://archive.org/advancedsearch.php');
      const topicClause =
        topic === 'fiction'
          ? ' AND (subject:fiction OR subject:novel)'
          : topic === 'articles'
            ? ' AND (collection:journals OR subject:research)'
            : topic === 'magazines'
              ? ' AND collection:magazine_rack'
              : '';
      searchUrl.searchParams.set('q', `(${q}) AND mediatype:texts${topicClause}`);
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

      const ar = await fetch(searchUrl.toString(), {signal: AbortSignal.timeout(9000)});
      if (!ar.ok) return sendJson(res, 502, {error: `Catalog returned HTTP ${ar.status}`});
      const json = await ar.json();
      const docs = Array.isArray(json?.response?.docs) ? json.response.docs : [];
      const results = docs
        .filter((d) => d && d.identifier)
        .map((d) => {
          const formatsRaw = Array.isArray(d.format)
            ? d.format.map((x) => String(x || '').toLowerCase())
            : typeof d.format === 'string'
              ? [d.format.toLowerCase()]
              : [];
          const ext = formatsRaw.some((f) => f.includes('djvu'))
            ? 'djvu'
            : formatsRaw.some((f) => f.includes('epub'))
              ? 'epub'
              : 'pdf';
          const titleStr = Array.isArray(d.title) ? d.title[0] : d.title || d.identifier;
          const creatorStr = Array.isArray(d.creator) ? d.creator.join(', ') : d.creator || 'Unknown Author';
          const pubStr = Array.isArray(d.publisher) ? d.publisher[0] : d.publisher || 'Internet Archive';
          const langStr = Array.isArray(d.language) ? d.language[0] : d.language || 'English';
          const parsedYear = d.year ? Number(String(d.year).match(/\d{4}/)?.[0] || 0) || null : null;
          const sizeBytes = Number(d.item_size || 0);
          const sizeLabel =
            sizeBytes > 1024 * 1024
              ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
              : sizeBytes > 1024
                ? `${Math.round(sizeBytes / 1024)} KB`
                : '—';
          return {
            id: String(d.identifier),
            md5: '',
            title: String(titleStr),
            authors: String(creatorStr),
            publisher: String(pubStr),
            year: parsedYear,
            pages: null,
            language: String(langStr),
            sizeLabel,
            sizeBytes,
            extension: ext,
            mirrorOrigin: 'https://archive.org',
            detailUrl: `https://archive.org/details/${encodeURIComponent(d.identifier)}`,
            downloadPageUrl: `https://archive.org/download/${encodeURIComponent(d.identifier)}/${encodeURIComponent(d.identifier)}.${ext}`,
            topic,
          };
        });
      return sendJson(res, 200, {results, usedMirror: 'https://archive.org'});
    } catch (err) {
      return sendJson(res, 502, {error: err instanceof Error ? err.message : 'Catalog search failed.'});
    }
  }

  // Built-in LibGen Browser Mirror Proxy (bypasses nginx/ISP blocks)
  if (pathname === '/api/libgen/browse' && req.method === 'GET') {
    const rawUrl = (reqUrl.searchParams.get('url') || '').trim();
    if (!rawUrl) {
      res.writeHead(400, {'Content-Type': 'text/plain; charset=utf-8'});
      res.end('Missing target URL');
      return;
    }
    const md5Match = rawUrl.match(/([a-fA-F0-9]{32})/);
    const candidates = md5Match ? buildDesktopAlternateDownloadUrls(md5Match[1], rawUrl) : [rawUrl];

    for (const candidateUrl of candidates) {
      try {
        const upstream = await fetch(candidateUrl, {
          headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 DocuTrack/1.0'},
          signal: AbortSignal.timeout(9000),
        });
        if (!upstream.ok) continue;
        const ct = (upstream.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html')) {
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.writeHead(200, {'Content-Type': ct || 'application/octet-stream'});
          res.end(buf);
          return;
        }
        const html = await upstream.text();
        if (isNginxOrBlockedPage(html)) continue;
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
        res.end(rewriteHtmlForDesktopBrowse(html, upstream.url || candidateUrl));
        return;
      } catch {
        // Next mirror
      }
    }

    res.writeHead(502, {'Content-Type': 'text/html; charset=utf-8'});
    res.end(
      '<html><body style="font-family:system-ui,sans-serif;padding:32px;background:#0f172a;color:#e2e8f0;"><h2>Mirror Unavailable</h2><p>Alternate mirrors timed out or returned nginx gateway errors. Use Import/Save inside DocuTrack Download Files.</p></body></html>',
    );
    return;
  }

  // Native desktop direct LibGen file download (auto-cycles mirrors on nginx errors)
  if (pathname === '/api/libgen/download' && req.method === 'POST') {
    const body = await readHttpJsonBody(req);
    const {md5, downloadPageUrl, mirrorOrigin, title, extension} = body;
    if (!downloadPageUrl || typeof downloadPageUrl !== 'string') {
      return sendJson(res, 400, {error: 'Download page URL is required.'});
    }
    const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024;
    const candidates = buildDesktopAlternateDownloadUrls(md5 || '', downloadPageUrl, mirrorOrigin);
    let fileRes = null;
    let lastFailure = 'All mirror gateways returned nginx error pages.';

    for (const landingUrl of candidates) {
      try {
        const landingRes = await fetch(landingUrl, {
          headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) DocuTrack/1.0'},
          signal: AbortSignal.timeout(10000),
        });
        if (!landingRes.ok) {
          lastFailure = `Mirror returned HTTP ${landingRes.status}`;
          continue;
        }
        const ct = (landingRes.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html')) {
          fileRes = landingRes;
          break;
        }
        const html = await landingRes.text();
        if (isNginxOrBlockedPage(html)) {
          lastFailure = 'Mirror returned an nginx blocked page; switching mirror...';
          continue;
        }
        const directUrls = extractDesktopDirectDownloadUrls(html, landingRes.url || landingUrl);
        for (const cand of directUrls.slice(0, 4)) {
          try {
            const attempt = await fetch(cand, {
              headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) DocuTrack/1.0'},
              signal: AbortSignal.timeout(14000),
            });
            const act = (attempt.headers.get('content-type') || '').toLowerCase();
            if (attempt.ok && !act.includes('text/html')) {
              fileRes = attempt;
              break;
            }
          } catch {
            // Next candidate
          }
        }
        if (fileRes) break;
      } catch (err) {
        lastFailure = err instanceof Error ? err.message : lastFailure;
      }
    }

    if (!fileRes) {
      return sendJson(res, 502, {error: `${lastFailure} Try clicking Find Open Address.`});
    }
    const arrayBuf = await fileRes.arrayBuffer();
    if (arrayBuf.byteLength > MAX_DOWNLOAD_BYTES) {
      return sendJson(res, 413, {error: 'Downloaded file exceeds 120 MB safety cap.'});
    }
    const cleanTitle = String(title || 'document').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'document';
    const cleanExt = String(extension || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '') || 'pdf';
    res.writeHead(200, {
      'Content-Type': fileRes.headers.get('content-type') || 'application/octet-stream',
      'X-Filename': encodeURIComponent(`${cleanTitle}.${cleanExt}`),
    });
    res.end(Buffer.from(arrayBuf));
    return;
  }

  return sendJson(res, 404, {error: `Unsupported desktop API route: ${pathname}`});
}

function startDesktopServer() {
  return new Promise((resolve, reject) => {
    const distDir = path.join(__dirname, '..', 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');

    const server = http.createServer((req, res) => {
      void (async () => {
        try {
          const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
          if (reqUrl.pathname.startsWith('/api/')) {
            await handleDesktopApiRoute(req, res, reqUrl);
            return;
          }

          let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
          if (!relPath) relPath = 'index.html';

          const candidate = path.normalize(path.join(distDir, relPath));
          const insideDist = candidate.startsWith(distDir);

          const targetFile =
            insideDist && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
              ? candidate
              : indexHtmlPath;

          if (!fs.existsSync(targetFile)) {
            res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8'});
            res.end('DocuTrack desktop build missing dist/ bundle. Run npm run build first.');
            return;
          }

          const ext = path.extname(targetFile).toLowerCase();
          const contentType = MIME_TYPES[ext] || 'application/octet-stream';
          const data = fs.readFileSync(targetFile);
          res.writeHead(200, {'Content-Type': contentType});
          res.end(data);
        } catch (err) {
          res.writeHead(500, {'Content-Type': 'text/plain; charset=utf-8'});
          res.end(err instanceof Error ? err.message : 'Internal Server Error');
        }
      })();
    });

    const PREFERRED_PORT = 34819;
    let triedFallback = false;

    server.on('error', (err) => {
      if (!triedFallback && err && err.code === 'EADDRINUSE') {
        triedFallback = true;
        server.listen(0, '127.0.0.1');
        return;
      }
      reject(err);
    });

    server.once('listening', () => {
      const addr = server.address();
      serverInstance = server;
      resolve(addr.port);
    });

    server.listen(PREFERRED_PORT, '127.0.0.1');
  });
}

function resolveSafeChildPath(rootDir, relPath) {
  const normalizedRoot = path.resolve(rootDir);
  const rootBase = path.basename(normalizedRoot);
  const cleanedRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleanedRel.split('/').filter(Boolean);
  const innerParts = parts[0] === rootBase ? parts.slice(1) : parts;
  const resolved = path.resolve(normalizedRoot, ...innerParts);
  if (!resolved.startsWith(normalizedRoot + path.sep) && resolved !== normalizedRoot) {
    throw new Error('Unsafe path traversal blocked.');
  }
  return resolved;
}

function registerDesktopIpcHandlers() {
  ipcMain.handle('docutrack:pick-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Select Hard-Disk Library Sync Folder',
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
    const folderPath = result.filePaths[0];
    return {
      folderPath,
      folderName: path.basename(folderPath) || 'Library',
    };
  });

  ipcMain.handle('docutrack:scan-folder', async (_event, rootDir) => {
    if (!rootDir || typeof rootDir !== 'string' || !fs.existsSync(rootDir)) return [];
    const normalizedRoot = path.resolve(rootDir);
    const rootName = path.basename(normalizedRoot) || 'Library';
    const out = [];

    async function walk(dir, relPrefix) {
      const entries = await fs.promises.readdir(dir, {withFileTypes: true});
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, `${relPrefix}/${entry.name}`);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!SUPPORTED_BOOK_EXTS.has(ext)) continue;
          const st = await fs.promises.stat(full);
          out.push({
            relPath: `${relPrefix}/${entry.name}`,
            name: entry.name,
            size: st.size,
            lastModified: Math.round(st.mtimeMs),
          });
        }
      }
    }

    await walk(normalizedRoot, rootName);
    return out;
  });

  ipcMain.handle('docutrack:read-folder-file', async (_event, rootDir, relPath) => {
    try {
      const target = resolveSafeChildPath(rootDir, relPath);
      const buf = await fs.promises.readFile(target);
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  });

  ipcMain.handle('docutrack:write-folder-file', async (_event, rootDir, relPath, bytes) => {
    try {
      const target = resolveSafeChildPath(rootDir, relPath);
      await fs.promises.mkdir(path.dirname(target), {recursive: true});
      const nodeBuf = Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      await fs.promises.writeFile(target, nodeBuf);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('docutrack:delete-folder-file', async (_event, rootDir, relPath) => {
    try {
      const target = resolveSafeChildPath(rootDir, relPath);
      if (fs.existsSync(target)) {
        await fs.promises.unlink(target);
      }
      return true;
    } catch {
      return false;
    }
  });
}

async function createWindow() {
  const port = await startDesktopServer();
  const iconCandidates = [
    path.join(__dirname, '..', 'dist', 'pwa-512x512.png'),
    path.join(__dirname, '..', 'public', 'pwa-512x512.png'),
  ];
  const resolvedIcon = iconCandidates.find((p) => fs.existsSync(p));

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    title: 'DocuTrack',
    autoHideMenuBar: true,
    ...(resolvedIcon ? {icon: resolvedIcon} : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });

  if (typeof mainWindow.removeMenu === 'function') {
    mainWindow.removeMenu();
  }
  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return {action: 'deny'};
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}`);

  const winSession = mainWindow.webContents.session;
  mainWindow.on('closed', () => {
    winSession.clearCache().catch(() => {});
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  registerDesktopIpcHandlers();
  void createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (serverInstance) {
    serverInstance.close();
    serverInstance = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
