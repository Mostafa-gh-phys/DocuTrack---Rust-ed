/// <reference lib="webworker" />
import {PDFiumLibrary, type PDFiumDocument} from '@hyzyla/pdfium';

interface PdfPageSize {
  width: number;
  height: number;
}

let libraryPromise: Promise<PDFiumLibrary> | null = null;
let libraryInstance: PDFiumLibrary | null = null;
let activeDoc: PDFiumDocument | null = null;
let pageCount = 0;
const sizeCache = new Map<number, PdfPageSize>();

async function ensurePdfiumLibrary(): Promise<PDFiumLibrary> {
  if (libraryInstance) return libraryInstance;
  if (!libraryPromise) {
    libraryPromise = (async () => {
      const wasmUrl = new URL('/workers/pdf/pdfium.wasm', self.location.origin).href;
      const lib = await PDFiumLibrary.init({wasmUrl});
      libraryInstance = lib;
      return lib;
    })().catch((err) => {
      libraryPromise = null;
      throw err;
    });
  }
  return await libraryPromise;
}

function releaseDoc(): void {
  if (activeDoc) {
    try {
      activeDoc.destroy();
    } catch {
      // Ignore already destroyed document
    }
    activeDoc = null;
  }
  pageCount = 0;
  sizeCache.clear();
}

function releaseAll(): void {
  releaseDoc();
  if (libraryInstance) {
    try {
      libraryInstance.destroy();
    } catch {
      // Ignore cleanup error
    }
    libraryInstance = null;
    libraryPromise = null;
  }
}

type PdfiumWorkerRequest =
  | {reqId: number; type: 'open'; buffer: ArrayBuffer}
  | {reqId: number; type: 'getMeta'}
  | {reqId: number; type: 'getNativeSize'; pageNumber: number}
  | {reqId: number; type: 'getPageText'; pageNumber: number}
  | {
      reqId: number;
      type: 'renderPage';
      pageNumber: number;
      scale: number;
      targetWidth: number;
      targetHeight: number;
      includeText?: boolean;
    }
  | {reqId: number; type: 'close'};

self.onmessage = async (event: MessageEvent<PdfiumWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'open') {
      releaseDoc();
      const lib = await ensurePdfiumLibrary();
      const bytes = new Uint8Array(msg.buffer);
      const doc = await lib.loadDocument(bytes);
      const count = doc.getPageCount();
      if (!Number.isFinite(count) || count <= 0) {
        doc.destroy();
        throw new Error('PDFium opened document with zero readable pages.');
      }
      activeDoc = doc;
      pageCount = count;
      try {
        activeDoc.initializeFormFields();
      } catch {
        // Form fields optional for read-only PDFs
      }

      self.postMessage({
        reqId: msg.reqId,
        ok: true,
        result: {pageCount},
      });
      return;
    }

    if (msg.type === 'getMeta') {
      if (!activeDoc) throw new Error('No active PDFium document');
      const title = activeDoc.getMetaText('Title')?.trim() || undefined;
      const author = activeDoc.getMetaText('Author')?.trim() || undefined;
      self.postMessage({reqId: msg.reqId, ok: true, result: {title, author}});
      return;
    }

    if (msg.type === 'getNativeSize') {
      if (!activeDoc) throw new Error('No active PDFium document');
      const clamped = Math.max(1, Math.min(msg.pageNumber, pageCount));
      const cached = sizeCache.get(clamped);
      if (cached) {
        self.postMessage({reqId: msg.reqId, ok: true, result: cached});
        return;
      }

      const page = activeDoc.getPage(clamped - 1);
      try {
        const orig = page.getOriginalSize();
        const dim: PdfPageSize = {
          width: Math.max(1, orig.originalWidth || 612),
          height: Math.max(1, orig.originalHeight || 792),
        };
        sizeCache.set(clamped, dim);
        self.postMessage({reqId: msg.reqId, ok: true, result: dim});
      } finally {
        page.close();
      }
      return;
    }

    if (msg.type === 'getPageText') {
      if (!activeDoc) throw new Error('No active PDFium document');
      const clamped = Math.max(1, Math.min(msg.pageNumber, pageCount));
      const page = activeDoc.getPage(clamped - 1);
      try {
        const text = (page.getText() || '').replace(/\s+/g, ' ').trim();
        self.postMessage({reqId: msg.reqId, ok: true, result: text});
      } finally {
        page.close();
      }
      return;
    }

    if (msg.type === 'renderPage') {
      if (!activeDoc) throw new Error('No active PDFium document');
      const clamped = Math.max(1, Math.min(msg.pageNumber, pageCount));
      const page = activeDoc.getPage(clamped - 1);
      try {
        const orig = page.getOriginalSize();
        const originalWidth = Math.max(1, orig.originalWidth || 612);
        const originalHeight = Math.max(1, orig.originalHeight || 792);
        sizeCache.set(clamped, {width: originalWidth, height: originalHeight});

        const safeW = Math.max(1, Math.round(msg.targetWidth));
        const safeH = Math.max(1, Math.round(msg.targetHeight));

        const rendered = await page.render({
          width: safeW,
          height: safeH,
          colorSpace: 'RGBA',
          renderFormFields: true,
          transparent: false,
        });

        const text = msg.includeText ? (page.getText() || '').replace(/\s+/g, ' ').trim() : '';

        const rawBuf = rendered.data.buffer as ArrayBuffer;
        const transferableBuffer =
          rendered.data.byteOffset === 0 && rendered.data.byteLength === rawBuf.byteLength
            ? rawBuf
            : rendered.data.slice().buffer;

        self.postMessage(
          {
            reqId: msg.reqId,
            ok: true,
            result: {
              rgbaBuffer: transferableBuffer,
              bitmapWidth: rendered.width,
              bitmapHeight: rendered.height,
              originalWidth,
              originalHeight,
              text,
            },
          },
          [transferableBuffer],
        );
      } finally {
        // Immediately free native C++ page handle so RAM stays flat across huge books
        page.close();
      }
      return;
    }

    if (msg.type === 'close') {
      releaseAll();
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
