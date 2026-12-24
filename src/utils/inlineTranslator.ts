import {loadLocalAiConfig, type LocalAiConfig, translateWithLocalAi} from './localAiClient';
import {isTauriRuntime, nativeTauriApi} from './tauriBridge';

export type InlineTranslationMode = 'auto' | 'online' | 'ai';

export interface WebTranslatorLink {
  id: 'google' | 'deepl' | 'bing' | 'reverso';
  label: string;
  url: string;
}

export interface InlineTranslationOutcome {
  method: 'ai-engine' | 'online-resource' | 'system-translator' | 'web-links';
  providerLabel?: string;
  translatedText?: string;
  sourceLanguage?: string;
  targetLanguageLabel: string;
  targetLangCode: string;
  note: string;
  links: WebTranslatorLink[];
}

export interface VocabularyDefinition {
  partOfSpeech: string;
  meaning: string;
  example?: string;
}

export interface PronunciationData {
  text: string;
  language: string;
  detectedLang?: string;
  phonetic: string | null;
  romanization: string | null;
  definitions: VocabularyDefinition[];
  synonyms: string[];
  audioUrl: string;
}

export const TRANSLATOR_LANGUAGES = [
  'Auto-detect',
  'English',
  'Spanish',
  'French',
  'German',
  'Persian',
  'Japanese',
  'Chinese',
  'Arabic',
  'Portuguese',
  'Korean',
  'Italian',
  'Russian',
  'Turkish',
  'Hindi',
] as const;

const LANGUAGE_TO_ISO: Record<string, string> = {
  'Auto-detect': 'auto',
  English: 'en',
  Spanish: 'es',
  French: 'fr',
  German: 'de',
  Persian: 'fa',
  Japanese: 'ja',
  Chinese: 'zh',
  Arabic: 'ar',
  Portuguese: 'pt',
  Korean: 'ko',
  Italian: 'it',
  Russian: 'ru',
  Turkish: 'tr',
  Hindi: 'hi',
};

export function resolveTranslatorLanguageCode(languageLabel: string): string {
  return LANGUAGE_TO_ISO[languageLabel] || (languageLabel === 'Auto-detect' ? 'auto' : 'es');
}

export function buildWebTranslatorLinks(
  rawText: string,
  targetLanguageLabel: string,
  sourceLanguageLabel = 'Auto-detect',
): WebTranslatorLink[] {
  const code = resolveTranslatorLanguageCode(targetLanguageLabel);
  const srcCode = resolveTranslatorLanguageCode(sourceLanguageLabel);
  const sl = srcCode === targetLanguageLabel ? 'auto' : srcCode;
  const clipped = (rawText || '').trim().slice(0, 1800);

  const googleUrl = new URL('https://translate.google.com/');
  googleUrl.searchParams.set('sl', sl);
  googleUrl.searchParams.set('tl', code === 'auto' ? 'en' : code);
  googleUrl.searchParams.set('text', clipped);
  googleUrl.searchParams.set('op', 'translate');

  const deeplCode = code === 'zh' ? 'zh-hans' : code === 'pt' ? 'pt-pt' : code === 'auto' ? 'en' : code;
  const deeplUrl = new URL('https://www.deepl.com/translator');
  deeplUrl.hash = `#${sl}/${encodeURIComponent(deeplCode)}/${encodeURIComponent(clipped)}`;

  const bingUrl = new URL('https://www.bing.com/translator');
  bingUrl.searchParams.set('from', sl === 'auto' ? 'auto' : sl);
  bingUrl.searchParams.set('to', code === 'zh' ? 'zh-Hans' : code === 'auto' ? 'en' : code);
  bingUrl.searchParams.set('text', clipped);

  const reversoUrl = new URL('https://www.reverso.net/text-translation');
  reversoUrl.hash = `#sl=${sl}&tl=${encodeURIComponent(code === 'auto' ? 'en' : code)}&text=${encodeURIComponent(clipped.slice(0, 900))}`;

  return [
    {id: 'google', label: 'Open in Google Translate', url: googleUrl.toString()},
    {id: 'deepl', label: 'Open in DeepL Translator', url: deeplUrl.toString()},
    {id: 'bing', label: 'Open in Bing Translator', url: bingUrl.toString()},
    {id: 'reverso', label: 'Open in Reverso Context', url: reversoUrl.toString()},
  ];
}

interface BrowserTranslatorInstance {
  translate(input: string): Promise<string>;
  destroy?: () => void;
}

interface BrowserTranslatorApi {
  availability?: (opts: {sourceLanguage: string; targetLanguage: string}) => Promise<string>;
  create(opts: {sourceLanguage: string; targetLanguage: string}): Promise<BrowserTranslatorInstance>;
}

export function isSystemTranslatorAvailable(): boolean {
  const g = globalThis as unknown as {Translator?: BrowserTranslatorApi};
  return Boolean(g.Translator && typeof g.Translator.create === 'function');
}

async function tryBrowserOnDeviceTranslator(
  clipped: string,
  targetLangCode: string,
  sourceLangCode: string,
): Promise<{translatedText: string; sourceLanguage: string} | null> {
  const g = globalThis as unknown as {Translator?: BrowserTranslatorApi};
  if (!g.Translator || typeof g.Translator.create !== 'function') return null;

  const src = !sourceLangCode || sourceLangCode === 'auto' || sourceLangCode === targetLangCode ? 'en' : sourceLangCode;
  const withTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Translator timeout')), ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });

  try {
    if (typeof g.Translator.availability === 'function') {
      const status = await withTimeout(
        g.Translator.availability({sourceLanguage: src, targetLanguage: targetLangCode}),
        500,
      );
      if (status !== 'available' && status !== 'readily' && status !== 'yes') {
        return null;
      }
    }
    const translator = await withTimeout(
      g.Translator.create({sourceLanguage: src, targetLanguage: targetLangCode}),
      2000,
    );
    try {
      const translatedText = await withTimeout(translator.translate(clipped), 2000);
      if (translatedText && translatedText.trim()) {
        return {translatedText: translatedText.trim(), sourceLanguage: src.toUpperCase()};
      }
    } finally {
      translator.destroy?.();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Queries Google Translate's CORS-enabled endpoint directly from the browser when `/api/translate/web`
 * is unreachable (static/offline preview builds), falling back cleanly to MyMemory.
 */
async function tryDirectGoogleOrMyMemoryTranslate(
  clipped: string,
  targetLangCode: string,
  sourceLangCode = 'auto',
): Promise<{translatedText: string; sourceLanguage: string; providerLabel: string} | null> {
  const sl = sourceLangCode && sourceLangCode !== targetLangCode ? sourceLangCode : 'auto';
  try {
    const gtUrl = new URL('https://translate.googleapis.com/translate_a/single');
    gtUrl.searchParams.set('client', 'gtx');
    gtUrl.searchParams.set('sl', sl);
    gtUrl.searchParams.set('tl', targetLangCode);
    gtUrl.searchParams.set('dt', 't');
    gtUrl.searchParams.set('q', clipped.slice(0, 1800));

    const res = await fetch(gtUrl.toString(), {signal: AbortSignal.timeout(7000)});
    if (res.ok) {
      const payload = (await res.json()) as unknown[];
      if (Array.isArray(payload) && Array.isArray(payload[0])) {
        const translated = (payload[0] as unknown[][])
          .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
          .join('')
          .trim();
        const detected = typeof payload[2] === 'string' ? payload[2].toUpperCase() : sl.toUpperCase();
        if (translated) {
          return {
            translatedText: translated,
            sourceLanguage: detected || 'AUTO',
            providerLabel: 'Google Translate',
          };
        }
      }
    }
  } catch {
    // Fall through to MyMemory
  }

  try {
    const mmPair = `${sl === 'auto' ? 'en' : sl}|${targetLangCode}`;
    const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clipped.slice(0, 500))}&langpair=${encodeURIComponent(mmPair)}`;
    const mmRes = await fetch(mmUrl, {signal: AbortSignal.timeout(7000)});
    if (mmRes.ok) {
      const mmData = (await mmRes.json()) as {
        responseStatus?: number;
        responseData?: {translatedText?: string; match?: number};
      };
      const out = mmData.responseData?.translatedText?.trim();
      if (mmData.responseStatus === 200 && out && !/MYMEMORY WARNING/i.test(out)) {
        return {
          translatedText: out,
          sourceLanguage: sl === 'auto' ? 'EN' : sl.toUpperCase(),
          providerLabel: 'MyMemory Online',
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function tryOnlineWebResourceTranslate(
  clipped: string,
  targetLangCode: string,
  targetLanguageLabel: string,
  sourceLangCode = 'auto',
): Promise<{translatedText: string; sourceLanguage: string; providerLabel: string} | null> {
  if (isTauriRuntime()) {
    try {
      const nativeRes = await nativeTauriApi.webTranslate(
        clipped,
        sourceLangCode || 'auto',
        targetLangCode,
      );
      if (nativeRes.available !== false && nativeRes.translatedText?.trim()) {
        return {
          translatedText: nativeRes.translatedText.trim(),
          sourceLanguage: (nativeRes.detectedLanguage || 'AUTO').toUpperCase(),
          providerLabel: nativeRes.providerUsed || 'Google Translate (Rust)',
        };
      }
    } catch {
      // Fallback to direct/web fetch below
    }
  }
  let serverAnsweredWithJson = false;
  try {
    const res = await fetch('/api/translate/web', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        text: clipped,
        sourceCode: sourceLangCode || 'auto',
        targetCode: targetLangCode,
        targetLanguage: targetLanguageLabel,
      }),
      signal: AbortSignal.timeout(7500),
    });
    const raw = await res.text();
    if (raw.trim() && !raw.trim().startsWith('<')) {
      serverAnsweredWithJson = true;
      if (res.ok) {
        const data = JSON.parse(raw) as {
          available?: boolean;
          translatedText?: string;
          detectedLanguage?: string;
          providerUsed?: string;
        };
        if (data.available !== false && typeof data.translatedText === 'string' && data.translatedText.trim()) {
          return {
            translatedText: data.translatedText.trim(),
            sourceLanguage: (data.detectedLanguage || 'AUTO').toUpperCase(),
            providerLabel: data.providerUsed || 'Google Translate',
          };
        }
      }
    }
  } catch {
    // Ignore transient network failures to /api/translate/web
  }

  // Only invoke direct cross-origin fetches inside the Electron desktop shell where CORS does not block
  // (never pollute standard web browser console with blocked CORS fetches when the server proxy already tried).
  const isElectronRuntime =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as {docutrackDesktop?: unknown}).docutrackDesktop);
  if (!serverAnsweredWithJson && isElectronRuntime) {
    return await tryDirectGoogleOrMyMemoryTranslate(clipped, targetLangCode, sourceLangCode);
  }
  return null;
}

export async function translateInSite(params: {
  rawText: string;
  targetLanguageLabel: string;
  sourceLangCode?: string;
  mode?: InlineTranslationMode;
  aiConfig?: LocalAiConfig;
  contextTitle?: string;
  isOnline?: boolean;
}): Promise<InlineTranslationOutcome> {
  const {
    rawText,
    targetLanguageLabel,
    sourceLangCode = 'auto',
    mode = 'auto',
    aiConfig,
    contextTitle,
    isOnline = true,
  } = params;

  const clipped = (rawText || '').trim().slice(0, 2800);
  const rawCode = resolveTranslatorLanguageCode(targetLanguageLabel);
  const targetLangCode = rawCode === 'auto' ? 'en' : rawCode;
  const links = buildWebTranslatorLinks(clipped, targetLanguageLabel);

  if (!clipped) {
    return {
      method: 'web-links',
      targetLanguageLabel,
      targetLangCode,
      note: 'Select a passage in the document or paste text above to translate with Google Translate.',
      links,
    };
  }

  const resolvedAiConfig = aiConfig || loadLocalAiConfig();
  const isLocalAi = resolvedAiConfig.provider !== 'gemini';
  const errors: string[] = [];

  const runAiTranslation = async (): Promise<InlineTranslationOutcome | null> => {
    if (!isLocalAi && !isOnline) {
      errors.push('Cloud Gemini is offline.');
      return null;
    }
    try {
      const aiRes = await translateWithLocalAi(resolvedAiConfig, {
        text: clipped,
        targetLanguage: targetLanguageLabel,
        contextTitle,
      });
      return {
        method: 'ai-engine',
        providerLabel: aiRes.providerLabel,
        translatedText: aiRes.translatedText,
        sourceLanguage: aiRes.detectedLanguage,
        targetLanguageLabel,
        targetLangCode,
        note: `Translated in-site using ${aiRes.providerLabel}.`,
        links,
      };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'AI translation unavailable.');
      return null;
    }
  };

  const runOnlineTranslation = async (): Promise<InlineTranslationOutcome | null> => {
    if (!isOnline) {
      errors.push('Online Google Translate requires an internet connection.');
      return null;
    }
    const webRes = await tryOnlineWebResourceTranslate(clipped, targetLangCode, targetLanguageLabel, sourceLangCode);
    if (!webRes) {
      errors.push('Online translation services did not respond.');
      return null;
    }
    return {
      method: 'online-resource',
      providerLabel: webRes.providerLabel,
      translatedText: webRes.translatedText,
      sourceLanguage: webRes.sourceLanguage,
      targetLanguageLabel,
      targetLangCode,
      note: `Translated via ${webRes.providerLabel}.`,
      links,
    };
  };

  if (mode === 'ai') {
    const aiOutcome = await runAiTranslation();
    if (aiOutcome) return aiOutcome;
    const onlineFallback = await runOnlineTranslation();
    if (onlineFallback) return onlineFallback;
  } else if (mode === 'online') {
    const onlineOutcome = await runOnlineTranslation();
    if (onlineOutcome) return onlineOutcome;
    const aiFallback = await runAiTranslation();
    if (aiFallback) return aiFallback;
  } else {
    // Auto: check Online Google Translate first for crisp Google Translate side-panel fidelity, then AI / Browser fallback
    if (isLocalAi) {
      const localFirst = await runAiTranslation();
      if (localFirst) return localFirst;
    }
    const onlineOutcome = await runOnlineTranslation();
    if (onlineOutcome) return onlineOutcome;
    if (!isLocalAi) {
      const cloudAiFallback = await runAiTranslation();
      if (cloudAiFallback) return cloudAiFallback;
    }
  }

  // Browser on-device Translator API check (fast non-blocking fallback)
  const deviceRes = await tryBrowserOnDeviceTranslator(clipped, targetLangCode, sourceLangCode);
  if (deviceRes) {
    return {
      method: 'system-translator',
      providerLabel: 'On-Device Browser Engine',
      translatedText: deviceRes.translatedText,
      sourceLanguage: deviceRes.sourceLanguage,
      targetLanguageLabel,
      targetLangCode,
      note: 'Translated on-device by your browser.',
      links,
    };
  }

  return {
    method: 'web-links',
    targetLanguageLabel,
    targetLangCode,
    note:
      errors.length > 0
        ? `${errors[0]} Use Google Translate direct link below.`
        : 'Google Translate web links ready below.',
    links,
  };
}

export function buildGooglePronounceAudioUrl(text: string, langCode: string): string {
  const cleanCode = langCode && langCode !== 'auto' ? langCode : 'en';
  return `/api/translate/pronounce?text=${encodeURIComponent(text.trim().slice(0, 200))}&tl=${encodeURIComponent(cleanCode)}`;
}

export async function fetchVocabularyPronunciation(
  rawText: string,
  targetLangCode: string,
  sourceLangCode = 'auto',
): Promise<PronunciationData | null> {
  const cleaned = (rawText || '').trim().slice(0, 260);
  if (!cleaned) return null;
  const tl = targetLangCode && targetLangCode !== 'auto' ? targetLangCode : 'en';
  const sl = sourceLangCode || 'auto';
  if (isTauriRuntime()) {
    try {
      const [info, audioDataUri] = await Promise.all([
        nativeTauriApi.pronunciationInfo(cleaned, sl, tl),
        nativeTauriApi.pronunciationAudio(cleaned, infoLangFallback(sl, tl)).catch(() => ''),
      ]);
      return {
        text: info.text,
        language: info.language,
        detectedLang: info.detectedLang,
        phonetic: info.phonetic,
        romanization: info.romanization,
        definitions: info.definitions || [],
        synonyms: info.synonyms || [],
        audioUrl: audioDataUri || '',
      };
    } catch {
      return null;
    }
  }
  try {
    const url = `/api/translate/pronounce?mode=info&text=${encodeURIComponent(cleaned)}&tl=${encodeURIComponent(
      tl,
    )}&sl=${encodeURIComponent(sl)}`;
    const res = await fetch(url, {signal: AbortSignal.timeout(6000)});
    const raw = await res.text();
    if (!res.ok || !raw.trim() || raw.trim().startsWith('<')) return null;
    return JSON.parse(raw) as PronunciationData;
  } catch {
    return null;
  }
}

function infoLangFallback(sl: string, tl: string): string {
  return sl && sl !== 'auto' ? sl : tl || 'en';
}

/** Backwards-compatible wrapper used by tests and legacy callers. */
export async function translateWithSystemOrWeb(
  rawText: string,
  targetLanguageLabel: string,
  sourceLangCode = 'auto',
): Promise<InlineTranslationOutcome> {
  return translateInSite({
    rawText,
    targetLanguageLabel,
    sourceLangCode,
    mode: 'auto',
    isOnline: true,
  });
}
