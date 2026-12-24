import 'dotenv/config';
import dns from 'node:dns/promises';
import net from 'node:net';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI, ThinkingLevel, Type} from '@google/genai';
import {
  buildAlternateLibgenDownloadUrls,
  buildLibgenSearchUrl,
  DEFAULT_LIBGEN_MIRRORS,
  extractDiscoveredMirrorsFromHtml,
  extractLibgenDirectUrls,
  inferMirrorEngine,
  isNginxOrBlockedPage,
  parseLibgenSearchHtml,
  rewriteHtmlForProxyBrowse,
  type LibgenBookResult,
  type LibgenMirrorCandidate,
  type LibgenMirrorStatus,
  type LibgenTopic,
} from './src/utils/libgenParser.ts';
import {parseAiCoursePayload, parseTranslationPayload} from './src/utils/localAiClient.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractReadableGeminiError(err: unknown): {status: number; message: string; retryable: boolean} {
  const raw = err instanceof Error ? err.message : String(err || 'Gemini request failed');
  const isTimeout =
    (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
    /timed out|aborted|ETIMEDOUT/i.test(raw);
  let status = isTimeout ? 504 : 502;
  let message = isTimeout ? 'Cloud Gemini request timed out under heavy load.' : raw;
  try {
    const parsed = JSON.parse(raw) as {error?: {code?: number; message?: string; status?: string}};
    if (parsed?.error) {
      if (typeof parsed.error.code === 'number') status = parsed.error.code;
      if (typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
        message = parsed.error.message.trim();
      }
    }
  } catch {
    if (!isTimeout) {
      const statusMatch = raw.match(/\b(400|403|404|429|500|502|503|504)\b/);
      if (statusMatch) status = Number(statusMatch[1]);
    }
  }
  const retryable =
    isTimeout ||
    status === 503 ||
    status === 429 ||
    status === 504 ||
    /UNAVAILABLE|high demand|RESOURCE_EXHAUSTED|timeout|fetch failed/i.test(raw);
  return {status, message, retryable};
}

async function generateTextWithRetry(
  ai: GoogleGenAI,
  buildRequest: (model: string, abortSignal: AbortSignal) => Parameters<GoogleGenAI['models']['generateContent']>[0],
) {
  const models = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  let lastError: unknown;

  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const model = models[mIdx];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Gemini upstream call timed out')), 14000);
    try {
      const req = buildRequest(model, controller.signal);
      const result = await Promise.race([
        ai.models.generateContent(req),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => reject(new Error('Gemini upstream call timed out')),
            {once: true},
          );
        }),
      ]);
      return result;
    } catch (err) {
      lastError = err;
      const info = extractReadableGeminiError(err);
      if (!info.retryable) throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

function isLoopbackIp(rawIp: string | undefined): boolean {
  if (!rawIp) return false;
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip === '127.0.0.1' || ip === '::1';
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

interface SearchChunkInput {
  bookId: string;
  bookTitle: string;
  page: number;
  text: string;
}

function isPrivateOrReservedIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1' || ip === '::' || ip === '0.0.0.0') return true;
  if (net.isIPv6(ip)) {
    // Block loopback, link-local (fe80::/10), unique-local (fc00::/7), multicast
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb') || ip.startsWith('ff')) {
      return true;
    }
    return false;
  }
  if (!net.isIPv4(ip)) return true;
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Cloud metadata / link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid remote endpoint URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP and HTTPS remote endpoints are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Private or local network hostnames are blocked.');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private, loopback, or metadata IP addresses are blocked.');
    }
    return parsed;
  }
  const records = await dns.lookup(host, {all: true});
  if (!records || records.length === 0) {
    throw new Error(`Could not resolve remote host "${host}".`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Remote endpoint resolves to a private or reserved network address.');
    }
  }
  return parsed;
}

async function fetchExternalChecked(
  initialUrl: string,
  init: RequestInit,
  maxRedirects = 2,
  timeoutMs = 15000,
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await assertSafeExternalUrl(currentUrl);
    const res = await fetch(validated.toString(), {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || hop === maxRedirects) {
        throw new Error(`Remote endpoint returned unexpected redirect (HTTP ${res.status}).`);
      }
      currentUrl = new URL(loc, validated).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects from remote endpoint.');
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  const standardJson = express.json({limit: '4mb'});
  const syncJson = express.json({limit: '12mb'});
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
    if (req.path === '/api/cloud/custom-sync') {
      syncJson(req, res, next);
    } else {
      standardJson(req, res, next);
    }
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      aiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
    });
  });

  // 1. AI Lecture Course & Summary Generation
  app.post('/api/ai/course', async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const {title, author, content, mode} = req.body as {
      title?: string;
      author?: string;
      content?: string;
      mode?: 'course' | 'summary';
    };

    const normalizedContent =
      (typeof content === 'string' && content.trim().length >= 20
        ? content.trim()
        : `Title: ${title || 'Untitled Document'}\nAuthor: ${author || 'Unknown'}\n${typeof content === 'string' ? content.trim() : ''}`.trim());

    if (!normalizedContent || normalizedContent.length < 3) {
      res.status(400).json({error: 'Document title or content is required to generate a study course.'});
      return;
    }

    const clippedContent = normalizedContent.slice(0, 32000);
    const prompt =
      mode === 'summary'
        ? `Analyze the document "${title || 'Untitled'}" by ${author || 'Unknown'} and produce a crisp executive summary, key concepts, and a structured 3-module study guide.\n\nDocument excerpt:\n${clippedContent}`
        : `Transform the document "${title || 'Untitled'}" by ${author || 'Unknown'} into a comprehensive, well-paced lecture course with an executive summary, core concepts, and 4 progressive lecture modules. Each module should have clear learning objectives, detailed lecture notes grounded in the source text, key takeaways, and a comprehension check question with its answer.\n\nDocument text:\n${clippedContent}`;

    try {
      const response = await generateTextWithRetry(ai, (model, abortSignal) => ({
        model,
        contents: prompt,
        config: {
          abortSignal,
          systemInstruction:
            'You are an expert academic curriculum designer and research synthesizer. Ground every module, summary, and quiz in the provided document text or metadata. Write clear, structured, scholarly prose.',
          ...(model === 'gemini-4-hydrogen' ? {thinkingConfig: {thinkingLevel: ThinkingLevel.LOW}} : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: {type: Type.STRING, description: 'Course or study guide title'},
              summary: {type: Type.STRING, description: 'Executive summary (2-3 cohesive paragraphs)'},
              keyConcepts: {
                type: Type.ARRAY,
                items: {type: Type.STRING},
                description: '5 to 8 concise core concepts from the document',
              },
              modules: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    moduleNumber: {type: Type.INTEGER},
                    title: {type: Type.STRING},
                    durationMinutes: {type: Type.INTEGER},
                    objectives: {
                      type: Type.ARRAY,
                      items: {type: Type.STRING},
                    },
                    lectureNotes: {type: Type.STRING},
                    quizQuestion: {type: Type.STRING},
                    quizAnswer: {type: Type.STRING},
                  },
                  required: [
                    'moduleNumber',
                    'title',
                    'durationMinutes',
                    'objectives',
                    'lectureNotes',
                    'quizQuestion',
                    'quizAnswer',
                  ],
                },
              },
            },
            required: ['title', 'summary', 'keyConcepts', 'modules'],
          },
        },
      }));

      const rawText = (response.text ?? '').trim();
      const parsed = parseAiCoursePayload(rawText || '{}', title || 'Study Course');
      res.json(parsed);
    } catch (error) {
      const info = extractReadableGeminiError(error);
      console.error('Gemini course generation error:', info.message);
      res.status(info.status >= 400 && info.status < 600 ? info.status : 502).json({
        error: `${info.message} You can also switch Study Course AI Engine to Ollama or LM Studio to run offline with local models.`,
      });
    }
  });

  // 1b. Strict Loopback-Only Proxy for Local Ollama / LM Studio (avoids browser CORS failures on localhost)
  app.post('/api/ai/local-proxy', async (req, res) => {
    const reqHost = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (!isLoopbackIp(req.socket.remoteAddress) || (reqHost !== 'localhost' && reqHost !== '127.0.0.1')) {
      res.status(403).json({error: 'Local AI proxy is restricted to loopback desktop sessions.'});
      return;
    }

    const {targetUrl, method, headers, body} = (req.body || {}) as {
      targetUrl?: string;
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
    };
    if (!targetUrl || typeof targetUrl !== 'string') {
      res.status(400).json({error: 'Missing local target URL.'});
      return;
    }
    const upperMethod = (method || 'GET').toUpperCase();
    if (upperMethod !== 'GET' && upperMethod !== 'POST') {
      res.status(400).json({error: 'Unsupported HTTP method.'});
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(targetUrl.trim());
    } catch {
      res.status(400).json({error: 'Invalid local AI endpoint URL.'});
      return;
    }

    const host = parsed.hostname.toLowerCase();
    const isTargetLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (!isTargetLoopback || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      res.status(400).json({error: 'Local proxy only permits loopback Ollama/LM Studio endpoints.'});
      return;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const allowedPaths = new Set(['/api/tags', '/api/chat', '/v1/models', '/v1/chat/completions']);
    if (!allowedPaths.has(cleanPath)) {
      res.status(400).json({error: 'Unsupported local AI endpoint path.'});
      return;
    }

    const forwardedHeaders: Record<string, string> = {};
    if (upperMethod === 'POST') {
      forwardedHeaders['Content-Type'] = 'application/json';
    }
    if (headers && typeof headers.Authorization === 'string' && headers.Authorization.startsWith('Bearer ')) {
      forwardedHeaders.Authorization = headers.Authorization.slice(0, 512);
    }

    try {
      const upstream = await fetch(parsed.toString(), {
        method: upperMethod,
        headers: forwardedHeaders,
        body: upperMethod === 'POST' && body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(120000),
      });
      const text = await upstream.text();
      res.status(upstream.status).type(upstream.headers.get('content-type') || 'application/json').send(text);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Local AI runtime unreachable on loopback.',
      });
    }
  });

  // 2. Online Translation in Document
  app.post('/api/ai/translate', async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const {text, targetLanguage, contextTitle} = req.body as {
      text?: string;
      targetLanguage?: string;
      contextTitle?: string;
    };

    if (!text || typeof text !== 'string' || !text.trim()) {
      res.status(400).json({error: 'Text to translate is required.'});
      return;
    }
    if (!targetLanguage || typeof targetLanguage !== 'string') {
      res.status(400).json({error: 'Target language is required.'});
      return;
    }

    try {
      const response = await generateTextWithRetry(ai, (model, abortSignal) => ({
        model,
        contents: `Translate the following passage from "${contextTitle || 'Document'}" into ${targetLanguage}. Preserve technical accuracy, tone, and paragraph structure.\n\nPassage:\n${text.slice(0, 8000)}`,
        config: {
          abortSignal,
          systemInstruction:
            'You are a literary and technical translator. Return accurate, natural translation along with detected source language and up to 4 brief domain-term notes if helpful.',
          ...(model === 'gemini-4-hydrogen' ? {thinkingConfig: {thinkingLevel: ThinkingLevel.LOW}} : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedLanguage: {type: Type.STRING},
              translatedText: {type: Type.STRING},
              glossaryNotes: {
                type: Type.ARRAY,
                items: {type: Type.STRING},
              },
            },
            required: ['detectedLanguage', 'translatedText', 'glossaryNotes'],
          },
        },
      }));

      const parsed = parseTranslationPayload(response.text ?? '', 'Cloud Gemini');
      res.json({
        detectedLanguage: parsed.detectedLanguage,
        translatedText: parsed.translatedText,
        glossaryNotes: [],
      });
    } catch (error) {
      const info = extractReadableGeminiError(error);
      console.error('Gemini translation error:', info.message);
      res.status(info.status >= 400 && info.status < 600 ? info.status : 502).json({error: info.message});
    }
  });

  // 2b. In-Site Online Web Translation Proxy (Google Translate / MyMemory fixed HTTPS endpoints)
  app.post('/api/translate/web', async (req, res) => {
    const {text, sourceCode, targetCode} = (req.body || {}) as {
      text?: string;
      sourceCode?: string;
      targetCode?: string;
      targetLanguage?: string;
    };
    const cleaned = typeof text === 'string' ? text.trim().slice(0, 3200) : '';
    const langCode = typeof targetCode === 'string' && /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(targetCode.trim())
      ? targetCode.trim()
      : 'es';
    const slCode =
      typeof sourceCode === 'string' && /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(sourceCode.trim()) && sourceCode.trim() !== langCode
        ? sourceCode.trim()
        : 'auto';

    if (!cleaned) {
      res.status(400).json({error: 'Text to translate is required.'});
      return;
    }

    const tryGoogle = async () => {
      const gUrl = new URL('https://translate.googleapis.com/translate_a/single');
      gUrl.searchParams.set('client', 'gtx');
      gUrl.searchParams.set('sl', slCode);
      gUrl.searchParams.set('tl', langCode);
      gUrl.searchParams.set('dt', 't');
      gUrl.searchParams.set('q', cleaned);

      const gRes = await fetch(gUrl.toString(), {
        method: 'GET',
        headers: {'User-Agent': 'DocuTrack/1.0'},
        signal: AbortSignal.timeout(3200),
      });
      if (!gRes.ok) throw new Error(`HTTP ${gRes.status}`);
      const gData = (await gRes.json()) as [Array<[string, ...unknown[]]>, unknown, string?];
      const joined = Array.isArray(gData?.[0])
        ? gData[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('').trim()
        : '';
      if (!joined) throw new Error('Empty Google response');
      return {
        translatedText: joined,
        detectedLanguage: typeof gData[2] === 'string' ? gData[2].toUpperCase() : slCode.toUpperCase(),
        providerUsed: 'Google Translate (Online)',
      };
    };

    const tryMyMemory = async () => {
      const sourceFallback = slCode !== 'auto' ? slCode : langCode.toLowerCase().startsWith('en') ? 'es' : 'en';
      const mmUrl = new URL('https://api.mymemory.translated.net/get');
      mmUrl.searchParams.set('q', cleaned.slice(0, 500));
      mmUrl.searchParams.set('langpair', `${sourceFallback}|${langCode}`);
      const mmRes = await fetch(mmUrl.toString(), {
        method: 'GET',
        headers: {'User-Agent': 'DocuTrack/1.0'},
        signal: AbortSignal.timeout(3200),
      });
      if (!mmRes.ok) throw new Error(`HTTP ${mmRes.status}`);
      const mmData = (await mmRes.json()) as {
        responseStatus?: number;
        responseData?: {translatedText?: string};
      };
      const txt = mmData?.responseData?.translatedText?.trim();
      if (!txt || mmData.responseStatus !== 200) throw new Error('Empty MyMemory response');
      return {
        translatedText: txt,
        detectedLanguage: sourceFallback.toUpperCase(),
        providerUsed: 'MyMemory (Online)',
      };
    };

    try {
      const winner = await Promise.any([tryGoogle(), tryMyMemory()]);
      res.json({available: true, ...winner});
      return;
    } catch {
      res.json({available: false, error: 'Online translation providers did not respond.'});
    }
  });

  // 2c. Google Vocabulary Pronunciation (IPA / Phonetics / Definitions + Google TTS MP3 Proxy)
  app.get('/api/translate/pronounce', async (req, res) => {
    const rawText = typeof req.query.text === 'string' ? req.query.text.trim().slice(0, 320) : '';
    const rawTl = typeof req.query.tl === 'string' ? req.query.tl.trim() : 'en';
    const rawSl = typeof req.query.sl === 'string' ? req.query.sl.trim() : 'auto';
    const mode = typeof req.query.mode === 'string' ? req.query.mode : 'audio';

    const tl = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(rawTl) ? rawTl : 'en';
    const sl = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(rawSl) ? rawSl : 'auto';
    if (!rawText) {
      res.status(400).json({error: 'Vocabulary text is required.'});
      return;
    }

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
      const definitions: {partOfSpeech: string; meaning: string; example?: string}[] = [];
      const synonyms: string[] = [];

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

          const gRes = await fetch(gUrl.toString(), {
            headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) DocuTrack/1.0'},
            signal: AbortSignal.timeout(3500),
          });
          if (gRes.ok) {
            const gData = (await gRes.json()) as unknown[];
            if (typeof gData[2] === 'string' && gData[2] && sl === 'auto') {
              detectedLang = gData[2].toLowerCase();
            }
            if (Array.isArray(gData[0])) {
              for (const seg of gData[0] as unknown[]) {
                if (Array.isArray(seg) && typeof seg[3] === 'string' && seg[3].trim()) {
                  romanization = seg[3].trim();
                  break;
                }
              }
            }
            if (Array.isArray(gData[12])) {
              for (const group of gData[12] as unknown[]) {
                if (!Array.isArray(group)) continue;
                const pos = typeof group[0] === 'string' ? group[0] : 'term';
                const entries = Array.isArray(group[1]) ? (group[1] as unknown[]) : [];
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
              for (const synGroup of gData[11] as unknown[]) {
                if (!Array.isArray(synGroup) || !Array.isArray(synGroup[1])) continue;
                for (const sEntry of synGroup[1] as unknown[]) {
                  if (Array.isArray(sEntry) && Array.isArray(sEntry[0])) {
                    for (const w of (sEntry[0] as unknown[]).slice(0, 4)) {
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
          // Optional Google dictionary lookup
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
            const dJson = (await dRes.json()) as Array<{
              phonetic?: string;
              phonetics?: Array<{text?: string; audio?: string}>;
              meanings?: Array<{
                partOfSpeech?: string;
                definitions?: Array<{definition?: string; example?: string; synonyms?: string[]}>;
              }>;
            }>;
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
          // Optional IPA dictionary lookup
        }
      })();

      await Promise.allSettled([gPromise, dPromise]);

      res.json({
        text: rawText,
        language: tl,
        detectedLang,
        phonetic: phonetic || romanization || null,
        romanization: romanization || null,
        definitions: definitions.slice(0, 4),
        synonyms: synonyms.slice(0, 6),
        audioUrl: `/api/translate/pronounce?text=${encodeURIComponent(rawText)}&tl=${encodeURIComponent(tl)}`,
      });
      return;
    }

    // Audio stream proxy (Google Translate TTS)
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
        res.status(204).end();
        return;
      }
      const buf = Buffer.from(await ttsRes.arrayBuffer());
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buf);
    } catch {
      res.status(204).end();
    }
  });

  // 3. Semantic Search via Gemini Embeddings + Conceptual Match Explanation
  app.post('/api/ai/semantic-search', async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const {query, chunks} = req.body as {
      query?: string;
      chunks?: SearchChunkInput[];
    };

    if (!query || !query.trim() || !Array.isArray(chunks) || chunks.length === 0) {
      res.status(400).json({error: 'Search query and document chunks are required.'});
      return;
    }

    const limitedChunks = chunks.slice(0, 40);

    try {
      const contentsToEmbed = [
        query.trim(),
        ...limitedChunks.map((c) => `${c.bookTitle} (p.${c.page}): ${c.text.slice(0, 1200)}`),
      ];

      const embedResponse = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: contentsToEmbed,
      });

      const embeddings = embedResponse.embeddings || [];
      const queryVec = embeddings[0]?.values || [];

      const scored = limitedChunks
        .map((chunk, idx) => {
          const vec = embeddings[idx + 1]?.values || [];
          const similarity = cosineSimilarity(queryVec, vec);
          return {
            ...chunk,
            score: Math.round(similarity * 1000) / 1000,
          };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 8);

      // Generate concise semantic rationale for top hits
      let reasons: Record<string, string> = {};
      try {
        const reasonPrompt = `Query: "${query.trim()}"\nExplain in one short phrase (max 12 words) why each passage below is semantically relevant to the query.\n${scored
          .slice(0, 5)
          .map((s, i) => `[${i}] ${s.bookTitle} p.${s.page}: ${s.text.slice(0, 320)}`)
          .join('\n')}`;
        const reasonRes = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: reasonPrompt,
          config: {
            thinkingConfig: {thinkingLevel: ThinkingLevel.LOW},
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                explanations: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      index: {type: Type.INTEGER},
                      reason: {type: Type.STRING},
                    },
                    required: ['index', 'reason'],
                  },
                },
              },
              required: ['explanations'],
            },
          },
        });
        const reasonJson = JSON.parse((reasonRes.text ?? '{}').trim()) as {
          explanations?: {index: number; reason: string}[];
        };
        for (const item of reasonJson.explanations || []) {
          reasons[String(item.index)] = item.reason;
        }
      } catch {
        // Non-fatal: vector scores still succeed
      }

      res.json({
        mode: 'semantic-embedding',
        results: scored.map((item, idx) => ({
          bookId: item.bookId,
          bookTitle: item.bookTitle,
          page: item.page,
          snippet: item.text.slice(0, 260),
          score: item.score,
          reason: reasons[String(idx)] || 'High semantic vector similarity',
        })),
      });
    } catch (error) {
      console.error('Gemini semantic search error:', error);
      const message = error instanceof Error ? error.message : 'Semantic search failed.';
      res.status(502).json({error: message});
    }
  });

  // 4. Custom Cloud Storage Sync Proxy (WebDAV / Nextcloud / ownCloud / Custom HTTPS JSON)
  app.post('/api/cloud/custom-sync', async (req, res) => {
    const {action, provider, targetUrl, authType, username, secret, archive} = (req.body || {}) as {
      action?: 'test' | 'pull' | 'push';
      provider?: 'webdav' | 'custom-json';
      targetUrl?: string;
      authType?: 'basic' | 'bearer' | 'none';
      username?: string;
      secret?: string;
      archive?: unknown;
    };

    if (action !== 'test' && action !== 'pull' && action !== 'push') {
      res.status(400).json({error: 'Invalid sync action.'});
      return;
    }
    if (!targetUrl || typeof targetUrl !== 'string') {
      res.status(400).json({error: 'Remote target URL is required.'});
      return;
    }

    const headers: Record<string, string> = {};
    if (authType === 'basic' && (username || secret)) {
      const token = Buffer.from(`${username || ''}:${secret || ''}`, 'utf8').toString('base64');
      headers.Authorization = `Basic ${token}`;
    } else if (authType === 'bearer' && secret) {
      headers.Authorization = `Bearer ${secret}`;
    }

    try {
      await assertSafeExternalUrl(targetUrl);

      if (action === 'test') {
        let remoteRes = await fetchExternalChecked(targetUrl, {
          method: provider === 'webdav' ? 'PROPFIND' : 'HEAD',
          headers: provider === 'webdav' ? {...headers, Depth: '0'} : headers,
        });
        if (remoteRes.status === 405 || remoteRes.status === 501) {
          remoteRes = await fetchExternalChecked(targetUrl, {
            method: 'GET',
            headers,
          });
        }
        if (remoteRes.status === 401 || remoteRes.status === 403) {
          res.json({
            ok: false,
            status: remoteRes.status,
            message: `Authentication rejected by server (HTTP ${remoteRes.status}). Check username / app password or token.`,
          });
          return;
        }
        const ok = (remoteRes.status >= 200 && remoteRes.status < 400) || remoteRes.status === 404;
        res.json({
          ok,
          status: remoteRes.status,
          message: ok
            ? remoteRes.status === 404
              ? 'Endpoint reachable (remote file will be created on first sync).'
              : `Connected successfully (HTTP ${remoteRes.status}).`
            : `Remote server returned HTTP ${remoteRes.status}.`,
        });
        return;
      }

      if (action === 'pull') {
        const remoteRes = await fetchExternalChecked(targetUrl, {
          method: 'GET',
          headers: {...headers, Accept: 'application/json'},
        });
        if (remoteRes.status === 404) {
          res.json({found: false});
          return;
        }
        if (!remoteRes.ok) {
          res.status(remoteRes.status >= 400 && remoteRes.status < 600 ? remoteRes.status : 502).json({
            error: `Pull failed: remote endpoint returned HTTP ${remoteRes.status}.`,
          });
          return;
        }
        const text = await remoteRes.text();
        if (!text.trim()) {
          res.json({found: false});
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          res.status(502).json({error: 'Remote sync endpoint did not return valid JSON.'});
          return;
        }
        res.json({found: true, archive: parsed});
        return;
      }

      // action === 'push'
      if (!archive || typeof archive !== 'object') {
        res.status(400).json({error: 'Valid backup archive payload is required for push.'});
        return;
      }
      const bodyText = JSON.stringify(archive);

      if (provider === 'webdav') {
        const lastSlash = targetUrl.lastIndexOf('/');
        if (lastSlash > 8) {
          const parentDir = targetUrl.slice(0, lastSlash);
          try {
            await fetchExternalChecked(parentDir, {method: 'MKCOL', headers});
          } catch {
            // Directory already exists or server disallows redundant MKCOL
          }
        }
      }

      const remoteRes = await fetchExternalChecked(targetUrl, {
        method: 'PUT',
        headers: {
          ...headers,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: bodyText,
      });
      if (!remoteRes.ok) {
        res.status(remoteRes.status >= 400 && remoteRes.status < 600 ? remoteRes.status : 502).json({
          error: `Push failed: remote server returned HTTP ${remoteRes.status}.`,
        });
        return;
      }
      res.json({
        status: remoteRes.status,
        uploadedBytes: Buffer.byteLength(bodyText, 'utf8'),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Custom cloud sync request failed.';
      const status = /blocked|invalid|required/i.test(msg) ? 400 : 502;
      res.status(status).json({error: msg});
    }
  });

  // 5. LibGen Mirror Auto-Discovery, Search & Verified File Fetch
  app.all('/api/libgen/mirrors', async (req, res) => {
    const bodyMirror = (req.body || {}) as {customMirror?: string};
    const queryMirror = typeof req.query.customMirror === 'string' ? req.query.customMirror : undefined;
    const customMirror = bodyMirror.customMirror ?? queryMirror;
    const candidates: LibgenMirrorCandidate[] = [...DEFAULT_LIBGEN_MIRRORS];

    if (customMirror && typeof customMirror === 'string' && customMirror.trim()) {
      try {
        const safeCustom = await assertSafeExternalUrl(customMirror.trim());
        const normalized = safeCustom.origin;
        if (!candidates.some((c) => c.url.toLowerCase() === normalized.toLowerCase())) {
          candidates.unshift({
            url: normalized,
            label: `${safeCustom.hostname} (Custom)`,
            engine: inferMirrorEngine(normalized),
          });
        }
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid custom mirror URL.',
        });
        return;
      }
    }

    // Attempt lightweight auto-discovery of any newly listed mirrors from Wikipedia mirror table if reachable
    let discoveredCount = 0;
    try {
      const wikiRes = await fetchExternalChecked(
        'https://en.wikipedia.org/wiki/Library_Genesis',
        {method: 'GET', headers: {'User-Agent': 'DocuTrack/1.0'}},
        1,
      );
      if (wikiRes.ok) {
        const wikiHtml = await wikiRes.text();
        const extra = extractDiscoveredMirrorsFromHtml(wikiHtml);
        for (const item of extra) {
          if (!candidates.some((c) => c.url.toLowerCase() === item.url.toLowerCase())) {
            candidates.push(item);
            discoveredCount++;
          }
        }
      }
    } catch {
      // Optional discovery fallback
    }

    const probeOne = async (candidate: LibgenMirrorCandidate): Promise<LibgenMirrorStatus> => {
      const started = Date.now();
      try {
        const validated = await assertSafeExternalUrl(candidate.url);
        const probeRes = await fetch(validated.toString(), {
          method: 'GET',
          headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'},
          redirect: 'follow',
          signal: AbortSignal.timeout(4500),
        });
        const latencyMs = Date.now() - started;
        if (!probeRes.ok) {
          return {...candidate, open: false, latencyMs, statusCode: probeRes.status, error: `HTTP ${probeRes.status}`};
        }
        const snippet = (await probeRes.text()).slice(0, 14000);
        const blocked = isNginxOrBlockedPage(snippet);
        const looksLikeLibgen =
          !blocked &&
          /name=["']?req["']?|search\.php|index\.php|tablelibgen|Library Genesis/i.test(snippet);
        return {
          ...candidate,
          open: looksLikeLibgen,
          latencyMs,
          statusCode: probeRes.status,
          error: looksLikeLibgen ? undefined : blocked ? 'Nginx / ISP blocked page' : 'Unexpected response page',
        };
      } catch (err) {
        return {
          ...candidate,
          open: false,
          latencyMs: null,
          error: err instanceof Error ? err.message : 'Unreachable',
        };
      }
    };

    const probed = await Promise.all(candidates.slice(0, 10).map(probeOne));
    probed.sort((a, b) => {
      if (a.open !== b.open) return a.open ? -1 : 1;
      return (a.latencyMs ?? 99999) - (b.latencyMs ?? 99999);
    });
    const bestMirror = probed.find((m) => m.open)?.url || null;
    res.json({mirrors: probed, bestMirror, discoveredCount});
  });

  app.get('/api/libgen/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const requestedMirror = typeof req.query.mirror === 'string' ? req.query.mirror.trim() : '';
    const openMirrorsRaw = typeof req.query.openMirrors === 'string' ? req.query.openMirrors : '';
    const column = (typeof req.query.column === 'string' ? req.query.column : 'def') as
      | 'def'
      | 'title'
      | 'author'
      | 'identifier'
      | 'publisher';
    const rawTopic = typeof req.query.topic === 'string' ? req.query.topic.trim() : 'all';
    const topic: LibgenTopic = (
      ['all', 'scitech', 'fiction', 'articles', 'comics', 'magazines', 'standards'].includes(rawTopic)
        ? rawTopic
        : 'all'
    ) as LibgenTopic;
    const limit = Number(req.query.limit) || 50;

    if (!q || q.length < 2) {
      res.status(400).json({error: 'Search query must be at least 2 characters.'});
      return;
    }

    const mirrorList: string[] = [];
    const candidateInputs = [
      ...(requestedMirror ? [requestedMirror] : []),
      ...openMirrorsRaw.split(',').map((s) => s.trim()).filter(Boolean),
    ];
    for (const m of candidateInputs) {
      try {
        const parsed = await assertSafeExternalUrl(m);
        if (!mirrorList.includes(parsed.origin)) {
          mirrorList.push(parsed.origin);
        }
      } catch (err) {
        if (m === requestedMirror) {
          res.status(400).json({error: err instanceof Error ? err.message : 'Invalid mirror URL.'});
          return;
        }
      }
    }
    for (const def of DEFAULT_LIBGEN_MIRRORS) {
      if (!mirrorList.includes(def.url)) mirrorList.push(def.url);
    }

    let lastError = 'All probed LibGen mirrors failed to respond.';
    let emptyFallbackOrigin: string | null = null;
    for (const mirrorOrigin of mirrorList.slice(0, 7)) {
      try {
        const engine = inferMirrorEngine(mirrorOrigin);
        // Classic mirrors partition scitech / fiction / scimag across separate search routes
        const topicsToQuery: LibgenTopic[] =
          engine === 'classic' && topic === 'all' ? ['scitech', 'fiction', 'articles'] : [topic];

        const aggregated: LibgenBookResult[] = [];
        const seenIds = new Set<string>();
        let anyNonBlockedResponse = false;

        const queryResponses = await Promise.allSettled(
          topicsToQuery.map(async (t) => {
            const searchUrl = buildLibgenSearchUrl(mirrorOrigin, q, column, limit, t);
            const searchRes = await fetchExternalChecked(
              searchUrl,
              {
                method: 'GET',
                headers: {
                  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                  Accept: 'text/html,application/xhtml+xml',
                },
              },
              2,
              7500,
            );
            if (!searchRes.ok) {
              throw new Error(`${mirrorOrigin} returned HTTP ${searchRes.status}`);
            }
            const html = await searchRes.text();
            if (isNginxOrBlockedPage(html)) {
              throw new Error(`${mirrorOrigin} returned an nginx / blocked gateway page`);
            }
            anyNonBlockedResponse = true;
            return parseLibgenSearchHtml(html, mirrorOrigin, t);
          }),
        );

        for (const qr of queryResponses) {
          if (qr.status === 'fulfilled') {
            for (const item of qr.value) {
              if (!seenIds.has(item.id)) {
                seenIds.add(item.id);
                aggregated.push(item);
              }
            }
          } else if (!anyNonBlockedResponse) {
            lastError = qr.reason instanceof Error ? qr.reason.message : `Failed querying ${mirrorOrigin}`;
          }
        }

        if (aggregated.length > 0 || (anyNonBlockedResponse && requestedMirror === mirrorOrigin)) {
          res.json({usedMirror: mirrorOrigin, results: aggregated});
          return;
        }
        if (anyNonBlockedResponse && !emptyFallbackOrigin) {
          emptyFallbackOrigin = mirrorOrigin;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : `Failed querying ${mirrorOrigin}`;
      }
    }

    if (emptyFallbackOrigin) {
      res.json({usedMirror: emptyFallbackOrigin, results: []});
      return;
    }

    res.status(502).json({error: lastError});
  });

  app.get('/api/libgen/browse', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).send('Missing target URL');
      return;
    }
    try {
      await assertSafeExternalUrl(rawUrl);
      const md5Match = rawUrl.match(/([a-fA-F0-9]{32})/);
      const candidates = md5Match
        ? buildAlternateLibgenDownloadUrls(md5Match[1], rawUrl)
        : [rawUrl];

      for (const candidateUrl of candidates) {
        try {
          const upstream = await fetchExternalChecked(
            candidateUrl,
            {
              method: 'GET',
              headers: {
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 DocuTrack/1.0',
                Accept: 'text/html,application/xhtml+xml,*/*',
              },
            },
            3,
            9000,
          );
          if (!upstream.ok) continue;
          const ct = (upstream.headers.get('content-type') || '').toLowerCase();
          if (!ct.includes('text/html')) {
            const buf = Buffer.from(await upstream.arrayBuffer());
            res.setHeader('Content-Type', ct || 'application/octet-stream');
            res.send(buf);
            return;
          }
          const html = await upstream.text();
          if (isNginxOrBlockedPage(html)) continue;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.send(rewriteHtmlForProxyBrowse(html, upstream.url || candidateUrl));
          return;
        } catch {
          // Try next alternate mirror
        }
      }

      res
        .status(502)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(
          `<html><body style="font-family:system-ui,sans-serif;padding:32px;background:#0f172a;color:#e2e8f0;"><h2>Mirror Unavailable (Nginx / ISP Block)</h2><p>All fallback mirrors returned an nginx block or timed out for this link. Use the <strong>Import</strong> or <strong>Save</strong> buttons inside DocuTrack Download Files, or try finding an open mirror in DocuTrack.</p></body></html>`,
        );
    } catch (err) {
      res.status(400).send(err instanceof Error ? err.message : 'Invalid URL');
    }
  });

  app.post('/api/libgen/download', async (req, res) => {
    const {md5, downloadPageUrl, mirrorOrigin, title, extension} = (req.body || {}) as {
      md5?: string;
      downloadPageUrl?: string;
      mirrorOrigin?: string;
      title?: string;
      extension?: string;
    };

    if (!downloadPageUrl || typeof downloadPageUrl !== 'string') {
      res.status(400).json({error: 'Download page URL is required.'});
      return;
    }

    const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024;
    try {
      await assertSafeExternalUrl(downloadPageUrl);
      const landingCandidates = buildAlternateLibgenDownloadUrls(md5 || '', downloadPageUrl, mirrorOrigin);

      let fileRes: Response | null = null;
      let lastFailure = 'All mirror gateways returned nginx error pages or rejected the download.';

      for (const landingUrl of landingCandidates) {
        try {
          await assertSafeExternalUrl(landingUrl);
          const landingRes = await fetchExternalChecked(
            landingUrl,
            {
              method: 'GET',
              headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) DocuTrack/1.0'},
            },
            2,
            10000,
          );
          if (!landingRes.ok) {
            lastFailure = `Mirror ${new URL(landingUrl).hostname} returned HTTP ${landingRes.status}.`;
            continue;
          }

          const contentType = (landingRes.headers.get('content-type') || '').toLowerCase();
          if (!contentType.includes('text/html')) {
            fileRes = landingRes;
            break;
          }

          const html = await landingRes.text();
          if (isNginxOrBlockedPage(html)) {
            lastFailure = `Mirror ${new URL(landingUrl).hostname} returned an nginx blocked page; cycling next mirror...`;
            continue;
          }

          const directUrls = extractLibgenDirectUrls(html, landingRes.url || landingUrl);
          for (const candidateUrl of directUrls.slice(0, 4)) {
            try {
              await assertSafeExternalUrl(candidateUrl);
              const attempt = await fetchExternalChecked(
                candidateUrl,
                {
                  method: 'GET',
                  headers: {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) DocuTrack/1.0'},
                },
                3,
                14000,
              );
              const ct = (attempt.headers.get('content-type') || '').toLowerCase();
              if (attempt.ok && !ct.includes('text/html')) {
                fileRes = attempt;
                break;
              }
            } catch {
              // Try next candidate direct link
            }
          }
          if (fileRes) break;
        } catch (err) {
          lastFailure = err instanceof Error ? err.message : lastFailure;
        }
      }

      if (!fileRes) {
        res.status(502).json({
          error: `${lastFailure} Try clicking Find Open Address to switch mirrors.`,
        });
        return;
      }

      const contentLen = Number(fileRes.headers.get('content-length') || 0);
      if (contentLen > MAX_DOWNLOAD_BYTES) {
        res.status(413).json({error: 'File exceeds DocuTrack 120 MB direct download safety cap.'});
        return;
      }

      const arrayBuf = await fileRes.arrayBuffer();
      if (arrayBuf.byteLength > MAX_DOWNLOAD_BYTES) {
        res.status(413).json({error: 'Downloaded file exceeds 120 MB safety cap.'});
        return;
      }

      const cleanTitle = (title || 'document').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'document';
      const cleanExt = (extension || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '') || 'pdf';
      const filename = `${cleanTitle}.${cleanExt}`;

      res.setHeader('Content-Type', fileRes.headers.get('content-type') || 'application/octet-stream');
      res.setHeader('X-Filename', encodeURIComponent(filename));
      res.send(Buffer.from(arrayBuf));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Download failed.';
      res.status(/blocked|invalid|required/i.test(msg) ? 400 : 502).json({error: msg});
    }
  });

  app.get('/api/updates/check', async (req, res) => {
    const rawRepo =
      typeof req.query.repo === 'string' && req.query.repo.trim()
        ? req.query.repo.trim()
        : 'Mostafa-gh-phys/DocuTrack';
    const currentEdition =
      typeof req.query.edition === 'string' && req.query.edition.trim()
        ? req.query.edition.trim()
        : '1.0.0';
    const cleanRepo = rawRepo
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(cleanRepo)) {
      res.status(400).json({error: 'Repository must be in owner/repo format.'});
      return;
    }

    try {
      const manifestUrl = `https://github.com/${cleanRepo}/releases/latest/download/latest.json`;
      const manifestRes = await fetchExternalChecked(
        manifestUrl,
        {
          method: 'GET',
          headers: {'User-Agent': 'DocuTrack-Updater/2.0', Accept: 'application/json'},
        },
        4,
        8000,
      );
      if (manifestRes.ok) {
        const manifest = (await manifestRes.json()) as {
          version?: string;
          edition?: string;
          tag?: string;
          notes?: string;
          pub_date?: string;
          platforms?: Record<string, {url?: string; sha256?: string}>;
        };
        const latestEdition = manifest.edition || manifest.version || '1.0.0';
        const linuxAsset = manifest.platforms?.['linux-x86_64'];
        res.json({
          currentVersion: '1.0.0',
          currentEdition,
          releaseChannel: 'stable',
          githubRepo: cleanRepo,
          updateAvailable: latestEdition !== currentEdition,
          latestVersion: manifest.version || latestEdition,
          latestEdition,
          releaseTag: manifest.tag || null,
          releaseNotes: manifest.notes || null,
          publishedAt: manifest.pub_date || null,
          downloadUrl: linuxAsset?.url || null,
          expectedSha256: linuxAsset?.sha256 || null,
          releasePageUrl: `https://github.com/${cleanRepo}/releases/latest`,
          canAutoInstall: false,
          checkedAtMs: Date.now(),
          message:
            latestEdition !== currentEdition
              ? `Edition ${latestEdition} is available on GitHub Releases.`
              : 'You are on the latest published edition.',
        });
        return;
      }

      const apiUrl = `https://api.github.com/repos/${cleanRepo}/releases/latest`;
      const apiRes = await fetchExternalChecked(
        apiUrl,
        {
          method: 'GET',
          headers: {
            'User-Agent': 'DocuTrack-Updater/2.0',
            Accept: 'application/vnd.github+json',
          },
        },
        3,
        8000,
      );
      if (!apiRes.ok) {
        res.json({
          currentVersion: '1.0.0',
          currentEdition,
          releaseChannel: 'stable',
          githubRepo: cleanRepo,
          updateAvailable: false,
          latestVersion: null,
          latestEdition: null,
          releaseTag: null,
          releaseNotes: null,
          publishedAt: null,
          downloadUrl: null,
          expectedSha256: null,
          releasePageUrl: `https://github.com/${cleanRepo}/releases`,
          canAutoInstall: false,
          checkedAtMs: Date.now(),
          message: 'No GitHub Releases published yet for this repository.',
        });
        return;
      }

      const rel = (await apiRes.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        published_at?: string;
        html_url?: string;
        assets?: Array<{name: string; browser_download_url: string}>;
      };
      const appImageAsset = rel.assets?.find((a) => a.name.toLowerCase().endsWith('.appimage'));
      const latestEdition = (rel.name || rel.tag_name || '').replace(/^(edition-|tauri-v|v)/i, '') || '1.0.0';
      res.json({
        currentVersion: '1.0.0',
        currentEdition,
        releaseChannel: 'stable',
        githubRepo: cleanRepo,
        updateAvailable: Boolean(rel.tag_name && latestEdition !== currentEdition),
        latestVersion: latestEdition,
        latestEdition,
        releaseTag: rel.tag_name || null,
        releaseNotes: rel.body || null,
        publishedAt: rel.published_at || null,
        downloadUrl: appImageAsset?.browser_download_url || null,
        expectedSha256: null,
        releasePageUrl: rel.html_url || `https://github.com/${cleanRepo}/releases/latest`,
        canAutoInstall: false,
        checkedAtMs: Date.now(),
        message: rel.tag_name
          ? `Latest GitHub Release: ${rel.tag_name}`
          : 'No GitHub Releases published yet.',
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Could not query GitHub Releases.',
      });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'API route not found.'});
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      plugins: disableHmr
        ? [
            {
              name: 'disable-vite-client-ws-when-hmr-off',
              enforce: 'post',
              transform(code, id) {
                if (id.includes('vite/dist/client/client.mjs')) {
                  return code.replace(
                    'let wsTransport = createWebSocketModuleRunnerTransport({',
                    'let wsTransport = { connect() {}, disconnect() {}, send() {} }; if (false) createWebSocketModuleRunnerTransport({',
                  );
                }
              },
            },
          ]
        : [],
      server: {
        middlewareMode: true,
        hmr: !disableHmr,
        ws: disableHmr ? false : {server: httpServer},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`DocuTrack server running at http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
