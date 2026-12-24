/// <reference lib="webworker" />
import initDjvu, {WasmDocument, wasmSimd128Supported} from 'djvu-rs';
import type DjVuJsDocumentType from 'djvujs-dist/library/src/DjVuDocument.js';
import type {DjVuJsBookmark} from 'djvujs-dist/library/src/DjVuDocument.js';

interface DjvuOutlineItem {
  title: string;
  page: number;
  depth: number;
}

interface DjvuPageDimensions {
  width: number;
  height: number;
  dpi: number;
}

let djvuInitPromise: Promise<boolean> | null = null;
let djvuWasmAvailable = false;

async function ensureWorkerDjvuInit(): Promise<boolean> {
  if (djvuWasmAvailable) return true;
  if (!djvuInitPromise) {
    djvuInitPromise = (async () => {
      try {
        const variant = wasmSimd128Supported() ? 'simd128' : 'scalar';
        await initDjvu(`/workers/djvu/${variant}/djvu_rs_bg.wasm`);
        djvuWasmAvailable = true;
        return true;
      } catch {
        djvuInitPromise = null;
        return false;
      }
    })();
  }
  return await djvuInitPromise;
}

let djvuJsClassPromise: Promise<typeof DjVuJsDocumentType> | null = null;
async function loadDjVuJsClass(): Promise<typeof DjVuJsDocumentType> {
  if (!djvuJsClassPromise) {
    djvuJsClassPromise = import('djvujs-dist/library/src/DjVuDocument.js').then((mod) => mod.default);
  }
  return await djvuJsClassPromise;
}

function flattenBookmarks(
  doc: DjVuJsDocumentType,
  items: DjVuJsBookmark[],
  out: DjvuOutlineItem[],
  depth = 0,
): void {
  for (const item of items) {
    if (out.length >= 250) break;
    const rawTitle = (item.description || '').trim();
    const resolvedPage = item.url ? doc.getPageNumberByUrl(item.url) : null;
    if (rawTitle && resolvedPage && resolvedPage >= 1) {
      out.push({
        title: rawTitle,
        page: resolvedPage,
        depth: Math.min(depth, 5),
      });
    }
    if (Array.isArray(item.children) && item.children.length > 0) {
      flattenBookmarks(doc, item.children, out, depth + 1);
    }
  }
}

function isBitmapBlankWhite(pixels: Uint8Array | Uint8ClampedArray): boolean {
  const len = pixels.length;
  if (len === 0) return true;
  const stride = Math.max(4, Math.floor(len / 8000) & ~3);
  for (let i = 0; i < len - 3; i += stride) {
    if (pixels[i] < 248 || pixels[i + 1] < 248 || pixels[i + 2] < 248) {
      return false;
    }
  }
  return true;
}

let docBuffer: ArrayBuffer | null = null;
let wasmDoc: WasmDocument | null = null;
let jsDoc: DjVuJsDocumentType | null = null;
let jsSizes: Array<{width: number; height: number; dpi: number}> | null = null;
let pageCount = 1;
const wasmDisabledPages = new Set<number>();
const sizeCache = new Map<number, DjvuPageDimensions>();

async function getOrCreateJsDoc(): Promise<DjVuJsDocumentType | null> {
  if (jsDoc) return jsDoc;
  if (!docBuffer) return null;
  try {
    const DjVuJsDocument = await loadDjVuJsClass();
    jsDoc = new DjVuJsDocument(docBuffer);
    pageCount = Math.max(1, jsDoc.getPagesQuantity());
    return jsDoc;
  } catch {
    return null;
  }
}

function releaseState(): void {
  try {
    wasmDoc?.free?.();
  } catch {
    // Ignore
  }
  wasmDoc = null;
  jsDoc = null;
  jsSizes = null;
  docBuffer = null;
  wasmDisabledPages.clear();
  sizeCache.clear();
}

type WorkerRequest =
  | {reqId: number; type: 'open'; buffer: ArrayBuffer}
  | {reqId: number; type: 'getNativeSize'; pageNumber: number}
  | {reqId: number; type: 'getOutline'}
  | {reqId: number; type: 'getPageText'; pageNumber: number}
  | {reqId: number; type: 'renderPage'; pageNumber: number; targetDpi: number; maxPixelWidth: number}
  | {reqId: number; type: 'close'};

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'open') {
      releaseState();
      docBuffer = msg.buffer;
      const wasmReady = await ensureWorkerDjvuInit();
      if (wasmReady) {
        try {
          wasmDoc = WasmDocument.from_bytes(new Uint8Array(docBuffer));
          if (wasmDoc.page_count() <= 0) {
            wasmDoc.free();
            wasmDoc = null;
          }
        } catch {
          wasmDoc = null;
        }
      }
      if (!wasmDoc) {
        const DjVuJsDocument = await loadDjVuJsClass();
        jsDoc = new DjVuJsDocument(docBuffer);
      }

      let count = 1;
      if (wasmDoc) {
        try {
          count = Math.max(1, wasmDoc.page_count());
        } catch {
          count = 0;
        }
      }
      if (jsDoc && count <= 0) {
        count = Math.max(1, jsDoc.getPagesQuantity());
      }
      if (!wasmDoc && jsDoc) {
        count = Math.max(1, jsDoc.getPagesQuantity());
      }
      pageCount = Math.max(1, count);

      self.postMessage({
        reqId: msg.reqId,
        ok: true,
        result: {
          engine: wasmDoc ? ('wasm+js' as const) : ('djvujs' as const),
          pageCount,
        },
      });
      return;
    }

    if (msg.type === 'getNativeSize') {
      const clamped = Math.max(1, Math.min(msg.pageNumber, pageCount));
      const cached = sizeCache.get(clamped);
      if (cached) {
        self.postMessage({reqId: msg.reqId, ok: true, result: cached});
        return;
      }

      let result: DjvuPageDimensions | null = null;
      if (wasmDoc && !wasmDisabledPages.has(clamped)) {
        let wasmPage: ReturnType<WasmDocument['page']> | null = null;
        try {
          wasmPage = wasmDoc.page(clamped - 1);
          const dpi = Math.max(72, Math.min(600, wasmPage.dpi() || 300));
          const width = Math.max(120, wasmPage.width_at(dpi));
          const height = Math.max(160, wasmPage.height_at(dpi));
          result = {width, height, dpi};
        } catch {
          wasmDisabledPages.add(clamped);
        } finally {
          try {
            wasmPage?.free?.();
          } catch {
            // Ignore
          }
        }
      }

      if (!result) {
        const activeJs = await getOrCreateJsDoc();
        if (activeJs) {
          try {
            if (!jsSizes) jsSizes = activeJs.getPagesSizes();
            const entry = jsSizes[clamped - 1];
            if (entry && entry.width > 0 && entry.height > 0) {
              result = {
                width: entry.width,
                height: entry.height,
                dpi: Math.max(72, Math.min(600, entry.dpi || 300)),
              };
            }
          } catch {
            // Ignore
          }
        }
      }

      const finalDim = result || {width: 680, height: 920, dpi: 300};
      sizeCache.set(clamped, finalDim);
      self.postMessage({reqId: msg.reqId, ok: true, result: finalDim});
      return;
    }

    if (msg.type === 'getOutline') {
      const activeJs = await getOrCreateJsDoc();
      let outline: DjvuOutlineItem[] = [];
      if (activeJs) {
        try {
          const contents = activeJs.getContents();
          if (Array.isArray(contents) && contents.length > 0) {
            flattenBookmarks(activeJs, contents, outline);
          }
        } catch {
          outline = [];
        }
      }
      self.postMessage({reqId: msg.reqId, ok: true, result: outline});
      return;
    }

    if (msg.type === 'getPageText') {
      const clamped = Math.max(1, Math.min(msg.pageNumber, pageCount));
      let text = '';

      if (wasmDoc && !wasmDisabledPages.has(clamped)) {
        let wasmPage: ReturnType<WasmDocument['page']> | null = null;
        try {
          wasmPage = wasmDoc.page(clamped - 1);
          text = (wasmPage.text() || '').trim();
        } catch {
          wasmDisabledPages.add(clamped);
        } finally {
          try {
            wasmPage?.free?.();
          } catch {
            // Ignore
          }
        }
      }

      if (!text) {
        const activeJs = await getOrCreateJsDoc();
        if (activeJs) {
          try {
            const jsPage = await activeJs.getPage(clamped);
            text = (jsPage.getText() || '').trim();
          } catch {
            text = '';
          }
        }
      }

      self.postMessage({reqId: msg.reqId, ok: true, result: text});
      return;
    }

    if (msg.type === 'renderPage') {
      const clamped = Math.max(1, Math.min(msg.pageNumber, pageCount));
      const maxPixelWidth = msg.maxPixelWidth;
      const safeTargetDpi = Math.max(72, Math.min(480, Math.round(msg.targetDpi)));

      if (wasmDoc && !wasmDisabledPages.has(clamped)) {
        let wasmPage: ReturnType<WasmDocument['page']> | null = null;
        try {
          wasmPage = wasmDoc.page(clamped - 1);
          const nativeDpi = Math.max(72, Math.min(600, wasmPage.dpi() || 300));
          const nativeWidth = Math.max(1, wasmPage.width_at(nativeDpi));
          const nativeHeight = Math.max(1, wasmPage.height_at(nativeDpi));
          sizeCache.set(clamped, {width: nativeWidth, height: nativeHeight, dpi: nativeDpi});

          let effectiveDpi = safeTargetDpi;
          let width = Math.max(1, wasmPage.width_at(effectiveDpi));
          let height = Math.max(1, wasmPage.height_at(effectiveDpi));

          if (width < nativeWidth && nativeWidth <= maxPixelWidth) {
            effectiveDpi = nativeDpi;
            width = nativeWidth;
            height = nativeHeight;
          }
          if (width > maxPixelWidth) {
            effectiveDpi = Math.max(72, Math.floor((effectiveDpi * maxPixelWidth) / width));
            width = Math.max(1, wasmPage.width_at(effectiveDpi));
            height = Math.max(1, wasmPage.height_at(effectiveDpi));
          }

          const pixels = wasmPage.render(effectiveDpi);
          const text = (wasmPage.text() || '').trim();
          const isBlank = isBitmapBlankWhite(pixels);

          const copied = new Uint8ClampedArray(pixels.length);
          copied.set(pixels);

          self.postMessage(
            {
              reqId: msg.reqId,
              ok: true,
              result: {
                rgbaBuffer: copied.buffer,
                bitmapWidth: width,
                bitmapHeight: height,
                outWidth: width,
                outHeight: height,
                text,
                isBlankBitmap: isBlank,
                nativeWidth,
                nativeHeight,
                nativeDpi,
              },
            },
            [copied.buffer],
          );
          return;
        } catch {
          wasmDisabledPages.add(clamped);
        } finally {
          try {
            wasmPage?.free?.();
          } catch {
            // Ignore
          }
        }
      }

      const activeJs = await getOrCreateJsDoc();
      if (!activeJs) {
        throw new Error('Unable to decode DjVu page using either WASM or DjVu.js.');
      }

      const jsPage = await activeJs.getPage(clamped);
      const nativeDpi = Math.max(72, Math.min(600, jsPage.getDpi() || 300));
      const imageData = jsPage.getImageData(true);
      const nativeWidth = Math.max(1, imageData.width);
      const nativeHeight = Math.max(1, imageData.height);
      sizeCache.set(clamped, {width: nativeWidth, height: nativeHeight, dpi: nativeDpi});

      const desiredScale = safeTargetDpi / nativeDpi;
      let outW = desiredScale > 1.05 ? Math.round(nativeWidth * desiredScale) : nativeWidth;
      let outH = desiredScale > 1.05 ? Math.round(nativeHeight * desiredScale) : nativeHeight;
      if (outW > maxPixelWidth) {
        const capScale = maxPixelWidth / outW;
        outW = maxPixelWidth;
        outH = Math.max(1, Math.round(outH * capScale));
      }

      const isBlank = isBitmapBlankWhite(imageData.data);
      const text = (jsPage.getText() || '').trim();

      const rawBuffer = imageData.data.buffer as ArrayBuffer;
      const transferableBuffer =
        imageData.data.byteOffset === 0 && imageData.data.byteLength === rawBuffer.byteLength
          ? rawBuffer
          : imageData.data.slice().buffer;

      self.postMessage(
        {
          reqId: msg.reqId,
          ok: true,
          result: {
            rgbaBuffer: transferableBuffer,
            bitmapWidth: nativeWidth,
            bitmapHeight: nativeHeight,
            outWidth: outW,
            outHeight: outH,
            text,
            isBlankBitmap: isBlank,
            nativeWidth,
            nativeHeight,
            nativeDpi,
          },
        },
        [transferableBuffer],
      );
      return;
    }

    if (msg.type === 'close') {
      releaseState();
      self.postMessage({reqId: msg.reqId, ok: true, result: true});
      return;
    }
  } catch (err) {
    self.postMessage({
      reqId: msg.reqId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
