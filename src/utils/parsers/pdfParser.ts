import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {OutlineItem} from '../../types/library';
import {RESOURCE_LIMITS, releaseCanvasMemory, yieldToMain} from '../batchYield';
import {openPdfiumDocument, type WorkerPdfiumDocument} from './pdfiumClient';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/workers/pdf.worker.min.mjs';

export interface HybridPdfDocument {
  engine: 'pdfium+pdfjs' | 'pdfjs' | 'pdfium';
  pageCount: number;
  pdfium: WorkerPdfiumDocument | null;
  pdfJsDoc: pdfjsLib.PDFDocumentProxy | null;
}

export interface ParsedPdfInfo {
  pageCount: number;
  title?: string;
  author?: string;
  outline: OutlineItem[];
  pageTexts: {page: number; text: string}[];
}

/**
 * Strips leading garbage/preamble bytes before the `%PDF-` signature when present
 * within the first 4 KB (common in archived/legacy PDFs).
 */
export function normalizePdfBytes(buffer: ArrayBuffer): Uint8Array {
  const raw = new Uint8Array(buffer.slice(0));
  const scanLimit = Math.min(raw.length - 5, 4096);
  for (let i = 0; i <= scanLimit; i++) {
    if (
      raw[i] === 0x25 && // %
      raw[i + 1] === 0x50 && // P
      raw[i + 2] === 0x44 && // D
      raw[i + 3] === 0x46 && // F
      raw[i + 4] === 0x2d // -
    ) {
      return i === 0 ? raw : raw.slice(i);
    }
  }
  return raw;
}

function buildPdfGetDocumentParams(
  data: Uint8Array,
  disableFontFace: boolean,
): Parameters<typeof pdfjsLib.getDocument>[0] {
  return {
    data,
    cMapUrl: '/workers/pdf/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/workers/pdf/standard_fonts/',
    iccUrl: '/workers/pdf/iccs/',
    wasmUrl: '/workers/pdf/wasm/',
    useSystemFonts: true,
    enableXfa: true,
    isEvalSupported: false,
    disableFontFace,
    ignoreErrors: true,
    stopAtErrors: false,
  } as Parameters<typeof pdfjsLib.getDocument>[0];
}

export async function loadPdfDocument(buffer: ArrayBuffer): Promise<pdfjsLib.PDFDocumentProxy> {
  const normalized = normalizePdfBytes(buffer);
  try {
    const loadingTask = pdfjsLib.getDocument(buildPdfGetDocumentParams(normalized.slice(), false));
    return await loadingTask.promise;
  } catch (primaryErr) {
    // Legacy PDFs with corrupt embedded Type1/TrueType font tables often succeed with disableFontFace: true
    try {
      const retryTask = pdfjsLib.getDocument(buildPdfGetDocumentParams(normalized.slice(), true));
      return await retryTask.promise;
    } catch {
      throw primaryErr;
    }
  }
}

const swapCanvasPool: HTMLCanvasElement[] = [];

function borrowSwapCanvas(): HTMLCanvasElement {
  return swapCanvasPool.pop() || document.createElement('canvas');
}

function returnSwapCanvas(canvas: HTMLCanvasElement): void {
  if (swapCanvasPool.length < 2) {
    swapCanvasPool.push(canvas);
  } else {
    releaseCanvasMemory(canvas);
  }
}

export function releasePooledPdfSwapCanvases(): void {
  while (swapCanvasPool.length > 0) {
    const c = swapCanvasPool.pop();
    if (c) releaseCanvasMemory(c);
  }
}

export async function closePdfDocument(doc: pdfjsLib.PDFDocumentProxy | null | undefined): Promise<void> {
  releasePooledPdfSwapCanvases();
  if (!doc) return;
  try {
    await doc.cleanup?.();
  } catch {
    // Ignore cleanup errors on already-closed workers
  }
  try {
    await (doc as unknown as {destroy?: () => Promise<void>}).destroy?.();
  } catch {
    // Ignore destroy errors if already destroyed
  }
}

export async function openHybridPdfDocument(buffer: ArrayBuffer): Promise<HybridPdfDocument> {
  const normalized = normalizePdfBytes(buffer);
  const pdfiumBuffer = normalized.buffer.slice(normalized.byteOffset, normalized.byteOffset + normalized.byteLength) as ArrayBuffer;
  const pdfJsBuffer = pdfiumBuffer.slice(0);

  const [pdfiumResult, pdfJsResult] = await Promise.allSettled([
    openPdfiumDocument(pdfiumBuffer),
    loadPdfDocument(pdfJsBuffer),
  ]);

  const pdfium = pdfiumResult.status === 'fulfilled' ? pdfiumResult.value : null;
  const pdfJsDoc = pdfJsResult.status === 'fulfilled' ? pdfJsResult.value : null;

  if (!pdfium && !pdfJsDoc) {
    const firstErr =
      pdfJsResult.status === 'rejected'
        ? pdfJsResult.reason
        : pdfiumResult.status === 'rejected'
          ? pdfiumResult.reason
          : new Error('Unable to open PDF document.');
    throw firstErr instanceof Error ? firstErr : new Error(String(firstErr));
  }

  const pageCount = Math.max(1, pdfium?.pageCount || pdfJsDoc?.numPages || 1);
  const engine: HybridPdfDocument['engine'] =
    pdfium && pdfJsDoc ? 'pdfium+pdfjs' : pdfium ? 'pdfium' : 'pdfjs';

  return {engine, pageCount, pdfium, pdfJsDoc};
}

export async function closeHybridPdfDocument(doc: HybridPdfDocument | null | undefined): Promise<void> {
  if (!doc) return;
  try {
    doc.pdfium?.free();
  } catch {
    // Ignore cleanup error
  }
  await closePdfDocument(doc.pdfJsDoc);
}

interface RawPdfOutlineNode {
  title?: string;
  dest?: string | unknown[] | null;
  items?: RawPdfOutlineNode[];
}

async function resolvePdfDestinationPage(
  doc: pdfjsLib.PDFDocumentProxy,
  dest: string | unknown[] | null | undefined,
): Promise<number> {
  if (!dest) return 1;
  try {
    let destArray: unknown[] | null = null;
    if (typeof dest === 'string') {
      destArray = await doc.getDestination(dest);
    } else if (Array.isArray(dest)) {
      destArray = dest;
    }
    const targetRef = destArray?.[0];
    if (targetRef && typeof targetRef === 'object') {
      const idx = await doc.getPageIndex(targetRef as Parameters<pdfjsLib.PDFDocumentProxy['getPageIndex']>[0]);
      if (Number.isFinite(idx) && idx >= 0) {
        return Math.min(doc.numPages, idx + 1);
      }
    } else if (typeof targetRef === 'number' && Number.isFinite(targetRef)) {
      return Math.max(1, Math.min(doc.numPages, Math.floor(targetRef) + 1));
    }
  } catch {
    // Unresolved outline destination falls back safely to page 1
  }
  return 1;
}

async function flattenPdfOutlineNodes(
  doc: pdfjsLib.PDFDocumentProxy,
  nodes: RawPdfOutlineNode[],
  out: OutlineItem[],
  depth = 0,
  maxItems = 250,
): Promise<void> {
  for (const item of nodes) {
    if (out.length >= maxItems) break;
    const label = (item.title || '').trim();
    const pageNum = await resolvePdfDestinationPage(doc, item.dest);
    if (label) {
      out.push({title: label, page: pageNum, depth: Math.min(depth, 5)});
    }
    if (Array.isArray(item.items) && item.items.length > 0) {
      await flattenPdfOutlineNodes(doc, item.items, out, depth + 1, maxItems);
    }
  }
}

export async function extractPdfOutlineAndMeta(doc: pdfjsLib.PDFDocumentProxy): Promise<{
  title?: string;
  author?: string;
  outline: OutlineItem[];
}> {
  let title: string | undefined;
  let author: string | undefined;
  const outline: OutlineItem[] = [];

  await Promise.all([
    (async () => {
      try {
        const meta = await doc.getMetadata();
        const info = meta.info as Record<string, unknown> | undefined;
        if (info && typeof info.Title === 'string' && info.Title.trim()) title = info.Title.trim();
        if (info && typeof info.Author === 'string' && info.Author.trim()) author = info.Author.trim();
      } catch {
        // Metadata optional
      }
    })(),
    (async () => {
      try {
        const rawOutline = await doc.getOutline();
        if (Array.isArray(rawOutline) && rawOutline.length > 0) {
          await flattenPdfOutlineNodes(doc, rawOutline as RawPdfOutlineNode[], outline, 0, 250);
        }
      } catch {
        // Outline optional
      }
    })(),
  ]);

  if (outline.length === 0) {
    const cap = Math.min(doc.numPages, 200);
    for (let i = 1; i <= cap; i++) {
      outline.push({title: `Page ${i}`, page: i, depth: 0});
    }
  }

  return {title, author, outline};
}

export async function extractPdfPageTextRange(
  doc: pdfjsLib.PDFDocumentProxy,
  startPage: number,
  endPage: number,
): Promise<{page: number; text: string}[]> {
  const start = Math.max(1, startPage);
  const end = Math.min(doc.numPages, endPage);
  if (end < start) return [];

  const results: {page: number; text: string}[] = [];
  const batchSize = 4;

  for (let batchStart = start; batchStart <= end; batchStart += batchSize) {
    const batchEnd = Math.min(end, batchStart + batchSize - 1);
    const nums = Array.from({length: batchEnd - batchStart + 1}, (_, i) => batchStart + i);
    const batch = await Promise.all(
      nums.map(async (pageNum) => {
        const page = await doc.getPage(pageNum);
        try {
          const content = await page.getTextContent().catch(() => null);
          const text = content
            ? content.items
                .map((item) => ('str' in item ? item.str : ''))
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim()
            : '';
          return {page: pageNum, text};
        } finally {
          page.cleanup?.();
        }
      }),
    );
    results.push(...batch);
    if (batchEnd < end) {
      await yieldToMain(4);
    }
  }

  return results;
}

export async function extractPdfMetadataAndText(
  buffer: ArrayBuffer,
  maxPagesToIndex = 10,
): Promise<ParsedPdfInfo> {
  const doc = await loadPdfDocument(buffer);
  try {
    const sampleLimit = maxPagesToIndex > 0 ? Math.min(doc.numPages, maxPagesToIndex) : doc.numPages;

    const [metaAndOutline, pageTexts] = await Promise.all([
      extractPdfOutlineAndMeta(doc),
      extractPdfPageTextRange(doc, 1, sampleLimit),
    ]);

    return {
      pageCount: doc.numPages,
      title: metaAndOutline.title,
      author: metaAndOutline.author,
      outline: metaAndOutline.outline,
      pageTexts,
    };
  } finally {
    await closePdfDocument(doc);
  }
}

export interface PdfRenderTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  scaleX: number;
  fontFamily: string;
}

let measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!measureCtx) {
    const c = document.createElement('canvas');
    measureCtx = c.getContext('2d');
  }
  return measureCtx;
}

const activeCanvasRenderTasks = new WeakMap<HTMLCanvasElement, pdfjsLib.RenderTask>();
const canvasRenderSeq = new WeakMap<HTMLCanvasElement, number>();

export async function renderPdfPageToCanvas(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale = 1.45,
): Promise<{width: number; height: number; textItems: PdfRenderTextItem[]}> {
  const seq = (canvasRenderSeq.get(canvas) || 0) + 1;
  canvasRenderSeq.set(canvas, seq);

  const prevTask = activeCanvasRenderTasks.get(canvas);
  if (prevTask) {
    try {
      prevTask.cancel();
    } catch {
      // Ignore already settled task
    }
    try {
      await prevTask.promise;
    } catch {
      // Expected RenderingCancelledException
    }
  }

  const page = await doc.getPage(pageNumber);
  try {
    if (canvasRenderSeq.get(canvas) !== seq) {
      const cancelledErr = new Error('Rendering cancelled');
      cancelledErr.name = 'RenderingCancelledException';
      throw cancelledErr;
    }

    const baseDpr = Math.max(window.devicePixelRatio || 1, 1);
    const viewport = page.getViewport({scale});
    // Supersample standard/small pages cleanly up to 2.0x so text & scans stay crisp even on 1x DPR displays
    const supersampleFloor =
      viewport.width <= 1250
        ? 2.0
        : viewport.width <= 1700
          ? 1.5
          : 1.0;
    const desiredDpr = Math.min(RESOURCE_LIMITS.maxRenderDpr, Math.max(baseDpr, supersampleFloor));
    const maxDprForWidth = RESOURCE_LIMITS.maxSheetPixelWidth / Math.max(1, viewport.width);
    const maxDprForHeight = 4096 / Math.max(1, viewport.height);
    const maxDprForArea = Math.sqrt(
      (RESOURCE_LIMITS.maxSheetPixelWidth * 4096) / Math.max(1, viewport.width * viewport.height),
    );
    const dpr = Math.max(0.25, Math.min(desiredDpr, maxDprForWidth, maxDprForHeight, maxDprForArea));

  const targetPixelW = Math.max(1, Math.floor(viewport.width * dpr));
  const targetPixelH = Math.max(1, Math.floor(viewport.height * dpr));

  // Render onto a pooled offscreen swap canvas so the visible sheet never flashes white and GPU textures aren't reallocated
  const swapCanvas = borrowSwapCanvas();
  if (swapCanvas.width !== targetPixelW) swapCanvas.width = targetPixelW;
  if (swapCanvas.height !== targetPixelH) swapCanvas.height = targetPixelH;
  const swapCtx = swapCanvas.getContext('2d');
  if (!swapCtx) {
    releaseCanvasMemory(swapCanvas);
    throw new Error('Canvas 2D context unavailable');
  }
  swapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Solid archival white backing prevents transparent/legacy Type3/CCITT PDFs from rendering dark or blank
  swapCtx.fillStyle = '#ffffff';
  swapCtx.fillRect(0, 0, viewport.width, viewport.height);

  const renderTask = page.render({
    canvasContext: swapCtx,
    viewport,
    canvas: swapCanvas,
    intent: 'display',
  });
  activeCanvasRenderTasks.set(canvas, renderTask);

  try {
    try {
      await renderTask.promise;
    } catch (renderErr) {
      if (renderErr instanceof Error && renderErr.name === 'RenderingCancelledException') {
        throw renderErr;
      }
      // Resilient fallback for damaged/corrupt legacy PDF page streams: render legible text content onto sheet
      const fallbackContent = await page.getTextContent().catch(() => null);
      const fallbackLines = fallbackContent
        ? fallbackContent.items
            .map((it) => ('str' in it ? it.str : ''))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
        : '';
      swapCtx.fillStyle = '#ffffff';
      swapCtx.fillRect(0, 0, viewport.width, viewport.height);
      swapCtx.fillStyle = '#1e293b';
      swapCtx.font = '14px Georgia, serif';
      swapCtx.fillText(`Legacy PDF Page ${pageNumber} (Recovered Text Mode)`, 36, 48);
      if (fallbackLines) {
        const words = fallbackLines.split(' ');
        let line = '';
        let yPos = 84;
        const maxLineW = Math.max(200, viewport.width - 72);
        for (const word of words) {
          const testLine = line ? `${line} ${word}` : word;
          if (swapCtx.measureText(testLine).width > maxLineW) {
            swapCtx.fillText(line, 36, yPos);
            line = word;
            yPos += 22;
            if (yPos > viewport.height - 36) break;
          } else {
            line = testLine;
          }
        }
        if (line && yPos <= viewport.height - 36) {
          swapCtx.fillText(line, 36, yPos);
        }
      }
    }

    if (canvasRenderSeq.get(canvas) !== seq) {
      const cancelledErr = new Error('Rendering cancelled');
      cancelledErr.name = 'RenderingCancelledException';
      throw cancelledErr;
    }

    canvas.width = targetPixelW;
    canvas.height = targetPixelH;
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const visibleCtx = canvas.getContext('2d');
    if (visibleCtx) {
      visibleCtx.setTransform(1, 0, 0, 1, 0, 0);
      visibleCtx.drawImage(swapCanvas, 0, 0);
    }
  } finally {
    returnSwapCanvas(swapCanvas);
    if (activeCanvasRenderTasks.get(canvas) === renderTask) {
      activeCanvasRenderTasks.delete(canvas);
    }
  }

  const textContent = (await page.getTextContent().catch(() => null)) || {items: [], styles: {}};
  const styles = (textContent.styles || {}) as Record<string, {fontFamily?: string}>;
  const mCtx = getMeasureCtx();
  const textItems: PdfRenderTextItem[] = [];
  let lastMeasureFamily = '';

  for (const item of textContent.items) {
    if ('str' in item && item.str.trim()) {
      const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const fontSize = Math.hypot(tx[2], tx[3]) || 12;
      const styleDef = item.fontName ? styles[item.fontName] : undefined;
      const rawFamily = (styleDef?.fontFamily || '').toLowerCase();
      const fontFamily = rawFamily.includes('mono') || rawFamily.includes('courier')
        ? 'ui-monospace, monospace'
        : rawFamily.includes('serif') || rawFamily.includes('times')
          ? 'Georgia, "Times New Roman", serif'
          : 'system-ui, -apple-system, sans-serif';

      const targetWidth = Math.max(1, Math.abs((item.width || 0) * scale));
      let scaleX = 1;
      if (mCtx && targetWidth > 2) {
        if (lastMeasureFamily !== fontFamily) {
          mCtx.font = `100px ${fontFamily}`;
          lastMeasureFamily = fontFamily;
        }
        const measuredAt100 = mCtx.measureText(item.str).width;
        const measured = measuredAt100 * (fontSize / 100);
        if (measured > 1) {
          scaleX = Math.max(0.45, Math.min(2.2, Number((targetWidth / measured).toFixed(4))));
        }
      }

      textItems.push({
        str: item.str,
        x: tx[4],
        y: tx[5] - fontSize * 0.88,
        width: targetWidth,
        fontSize,
        scaleX,
        fontFamily,
      });
    }
  }

    return {
      width: Math.floor(viewport.width),
      height: Math.floor(viewport.height),
      textItems,
    };
  } finally {
    page.cleanup?.();
  }
}

/**
 * Extracts only the invisible selectable text-layer geometry from PDF.js without
 * running PDF.js's software canvas rasterizer (used alongside PDFium WASM rendering).
 */
export async function extractPdfPageTextItems(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  scale = 1.45,
): Promise<PdfRenderTextItem[]> {
  const clamped = Math.max(1, Math.min(pageNumber, doc.numPages));
  const page = await doc.getPage(clamped);
  try {
    const viewport = page.getViewport({scale});
    const textContent = (await page.getTextContent().catch(() => null)) || {items: [], styles: {}};
    const styles = (textContent.styles || {}) as Record<string, {fontFamily?: string}>;
    const mCtx = getMeasureCtx();
    const textItems: PdfRenderTextItem[] = [];
    let lastMeasureFamily = '';

    for (const item of textContent.items) {
      if ('str' in item && item.str.trim()) {
        const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
        const fontSize = Math.hypot(tx[2], tx[3]) || 12;
        const styleDef = item.fontName ? styles[item.fontName] : undefined;
        const rawFamily = (styleDef?.fontFamily || '').toLowerCase();
        const fontFamily = rawFamily.includes('mono') || rawFamily.includes('courier')
          ? 'ui-monospace, monospace'
          : rawFamily.includes('serif') || rawFamily.includes('times')
            ? 'Georgia, "Times New Roman", serif'
            : 'system-ui, -apple-system, sans-serif';

        const targetWidth = Math.max(1, Math.abs((item.width || 0) * scale));
        let scaleX = 1;
        if (mCtx && targetWidth > 2) {
          if (lastMeasureFamily !== fontFamily) {
            mCtx.font = `100px ${fontFamily}`;
            lastMeasureFamily = fontFamily;
          }
          const measured = mCtx.measureText(item.str).width * (fontSize / 100);
          if (measured > 1) {
            scaleX = Math.max(0.45, Math.min(2.2, Number((targetWidth / measured).toFixed(4))));
          }
        }

        textItems.push({
          str: item.str,
          x: tx[4],
          y: tx[5] - fontSize * 0.88,
          width: targetWidth,
          fontSize,
          scaleX,
          fontFamily,
        });
      }
    }
    return textItems;
  } finally {
    page.cleanup?.();
  }
}

export async function extractPdfCoverThumbnail(doc: pdfjsLib.PDFDocumentProxy): Promise<string | undefined> {
  if (typeof document === 'undefined' || doc.numPages < 1) return undefined;
  const canvas = document.createElement('canvas');
  try {
    const page = await doc.getPage(1);
    try {
      const unscaled = page.getViewport({scale: 1});
      const targetWidth = 220;
      const scale = Math.max(0.2, Math.min(1.4, targetWidth / Math.max(1, unscaled.width)));
      const viewport = page.getViewport({scale});

      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        viewport,
        canvas,
      }).promise;

      return canvas.toDataURL('image/jpeg', 0.76);
    } finally {
      page.cleanup?.();
    }
  } catch {
    return undefined;
  } finally {
    releaseCanvasMemory(canvas);
  }
}

