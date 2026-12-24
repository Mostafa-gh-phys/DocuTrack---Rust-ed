import {RESOURCE_LIMITS} from '../batchYield';

export interface PdfiumPageSize {
  width: number;
  height: number;
}

export interface ComputedPdfRenderDimensions {
  displayWidth: number;
  displayHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  dpr: number;
}

/**
 * Pure helper computing crisp PDF CSS display size and bounded HiDPI raster pixel dimensions
 * matching `RESOURCE_LIMITS` so large blueprints & academic scans stay sharp without blowing RAM.
 */
export function computePdfRenderDimensions(
  originalWidth: number,
  originalHeight: number,
  scale: number,
  devicePixelRatio = 1,
): ComputedPdfRenderDimensions {
  const safeOrigW = Math.max(1, originalWidth || 612);
  const safeOrigH = Math.max(1, originalHeight || 792);
  const safeScale = Math.max(0.2, Math.min(6.0, scale || 1));

  const displayWidth = Math.max(1, Math.floor(safeOrigW * safeScale));
  const displayHeight = Math.max(1, Math.floor(safeOrigH * safeScale));

  const baseDpr = Math.max(devicePixelRatio || 1, 1);
  // Supersample standard/small pages cleanly up to 2.0x so text & vector lines stay crisp even on 1x displays
  const supersampleFloor = displayWidth <= 1250 ? 2.0 : displayWidth <= 1700 ? 1.5 : 1.0;
  const desiredDpr = Math.min(RESOURCE_LIMITS.maxRenderDpr, Math.max(baseDpr, supersampleFloor));

  const maxDprForWidth = RESOURCE_LIMITS.maxSheetPixelWidth / Math.max(1, displayWidth);
  const maxDprForHeight = 4096 / Math.max(1, displayHeight);
  const maxDprForArea = Math.sqrt(
    (RESOURCE_LIMITS.maxSheetPixelWidth * 4096) / Math.max(1, displayWidth * displayHeight),
  );
  const dpr = Math.max(0.25, Math.min(desiredDpr, maxDprForWidth, maxDprForHeight, maxDprForArea));

  return {
    displayWidth,
    displayHeight,
    pixelWidth: Math.max(1, Math.floor(displayWidth * dpr)),
    pixelHeight: Math.max(1, Math.floor(displayHeight * dpr)),
    dpr,
  };
}

/**
 * Off-thread Google PDFium C++ WebAssembly document client.
 * Terminating this instance immediately frees 100% of WASM heap memory back to the OS.
 */
export class WorkerPdfiumDocument {
  readonly pageCount: number;
  private worker: Worker;
  private nextReqId = 1;
  private pending = new Map<number, {resolve: (val: unknown) => void; reject: (err: Error) => void}>();
  private sizeCache = new Map<number, PdfiumPageSize>();
  private disposed = false;

  constructor(worker: Worker, pageCount: number) {
    this.worker = worker;
    this.pageCount = Math.max(1, pageCount);
    this.worker.onmessage = (
      event: MessageEvent<{reqId: number; ok: boolean; result?: unknown; error?: string}>,
    ) => {
      const msg = event.data;
      const entry = this.pending.get(msg.reqId);
      if (!entry) return;
      this.pending.delete(msg.reqId);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'PDFium worker operation failed'));
      }
    };
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || 'PDFium worker crashed');
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
    };
  }

  private callWorker<T>(payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('PDFium document already closed'));
    }
    const reqId = this.nextReqId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(reqId, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      try {
        this.worker.postMessage({...payload, reqId}, transfer);
      } catch (err) {
        this.pending.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async getMeta(): Promise<{title?: string; author?: string}> {
    return await this.callWorker<{title?: string; author?: string}>({type: 'getMeta'});
  }

  async getPageNativeSize(pageNumber: number): Promise<PdfiumPageSize> {
    const clamped = Math.max(1, Math.min(pageNumber, this.pageCount));
    const cached = this.sizeCache.get(clamped);
    if (cached) return cached;
    const size = await this.callWorker<PdfiumPageSize>({type: 'getNativeSize', pageNumber: clamped});
    this.sizeCache.set(clamped, size);
    return size;
  }

  async getPageText(pageNumber: number): Promise<string> {
    const clamped = Math.max(1, Math.min(pageNumber, this.pageCount));
    return await this.callWorker<string>({type: 'getPageText', pageNumber: clamped});
  }

  async renderPageToCanvas(
    pageNumber: number,
    canvas: HTMLCanvasElement,
    scale: number,
    includeText = false,
  ): Promise<{
    width: number;
    height: number;
    nativeWidth: number;
    nativeHeight: number;
    text: string;
  }> {
    const clamped = Math.max(1, Math.min(pageNumber, this.pageCount));
    const native = await this.getPageNativeSize(clamped);
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const dims = computePdfRenderDimensions(native.width, native.height, scale, dpr);

    const decoded = await this.callWorker<{
      rgbaBuffer: ArrayBuffer;
      bitmapWidth: number;
      bitmapHeight: number;
      originalWidth: number;
      originalHeight: number;
      text: string;
    }>({
      type: 'renderPage',
      pageNumber: clamped,
      scale,
      targetWidth: dims.pixelWidth,
      targetHeight: dims.pixelHeight,
      includeText,
    });

    this.sizeCache.set(clamped, {
      width: decoded.originalWidth,
      height: decoded.originalHeight,
    });

    canvas.width = decoded.bitmapWidth;
    canvas.height = decoded.bitmapHeight;
    canvas.style.width = `${dims.displayWidth}px`;
    canvas.style.height = `${dims.displayHeight}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }
    const pixels = new Uint8ClampedArray(decoded.rgbaBuffer);
    const expectedBytes = decoded.bitmapWidth * decoded.bitmapHeight * 4;
    if (pixels.byteLength !== expectedBytes) {
      throw new Error('PDFium returned unexpected RGBA bitmap dimensions.');
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.putImageData(new ImageData(pixels, decoded.bitmapWidth, decoded.bitmapHeight), 0, 0);

    return {
      width: dims.displayWidth,
      height: dims.displayHeight,
      nativeWidth: decoded.originalWidth,
      nativeHeight: decoded.originalHeight,
      text: decoded.text,
    };
  }

  free(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.pending.values()) {
      entry.reject(new Error('PDFium document closed'));
    }
    this.pending.clear();
    this.sizeCache.clear();
    try {
      this.worker.terminate();
    } catch {
      // Ignore termination error
    }
  }
}

export async function openPdfiumDocument(buffer: ArrayBuffer): Promise<WorkerPdfiumDocument | null> {
  if (typeof Worker === 'undefined') return null;
  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./pdfiumRender.worker.ts', import.meta.url), {type: 'module'});
    const transferable = buffer.slice(0);
    const activeWorker = worker;
    const pageCount = await new Promise<number>((resolve, reject) => {
      const reqId = 0;
      const cleanup = () => {
        activeWorker.onmessage = null;
        activeWorker.onerror = null;
      };
      activeWorker.onmessage = (
        event: MessageEvent<{reqId: number; ok: boolean; result?: {pageCount: number}; error?: string}>,
      ) => {
        const msg = event.data;
        if (msg.reqId !== reqId) return;
        cleanup();
        if (msg.ok && msg.result && msg.result.pageCount > 0) {
          resolve(msg.result.pageCount);
        } else {
          reject(new Error(msg.error || 'PDFium failed to open document'));
        }
      };
      activeWorker.onerror = (ev) => {
        cleanup();
        reject(new Error(ev.message || 'PDFium worker failed to initialize'));
      };
      activeWorker.postMessage({reqId, type: 'open', buffer: transferable}, [transferable]);
    });

    return new WorkerPdfiumDocument(activeWorker, pageCount);
  } catch (err) {
    try {
      worker?.terminate();
    } catch {
      // Ignore
    }
    console.warn('PDFium WASM worker unavailable, falling back to PDF.js engine:', err);
    return null;
  }
}
