export function yieldToMain(ms = 0): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function releaseCanvasMemory(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore detached or restricted canvas contexts
  }
}

export type DocumentFitMode = 'manual' | 'width' | 'page';

export const MIN_ZOOM_SCALE = 0.25;
export const MAX_ZOOM_SCALE = 5.0;

export interface AutofitZoomParams {
  fitMode: DocumentFitMode;
  manualZoom: number;
  pageWidth: number;
  pageHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  isDoublePage: boolean;
  minZoom?: number;
  maxZoom?: number;
}

/**
 * Deterministic zoom factor calculation shared by PDF and DjVu viewers.
 * Supports Manual, Fit Width (single or side-by-side 2-up spread), and Fit Page.
 */
export function computeAutofitZoom(params: AutofitZoomParams): number {
  const {
    fitMode,
    manualZoom,
    pageWidth,
    pageHeight,
    viewportWidth,
    viewportHeight,
    isDoublePage,
    minZoom = MIN_ZOOM_SCALE,
    maxZoom = MAX_ZOOM_SCALE,
  } = params;

  if (fitMode === 'manual') {
    return Number(Math.min(maxZoom, Math.max(minZoom, manualZoom)).toFixed(2));
  }

  const safePageW = Math.max(120, pageWidth);
  const safePageH = Math.max(120, pageHeight);
  const sideGutters = viewportWidth >= 640 ? 84 : 44;
  const padX = isDoublePage ? sideGutters + 30 : sideGutters;
  const padY = 64;
  const usableW = Math.max(200, viewportWidth - padX);
  const usableH = Math.max(220, viewportHeight - padY);
  const singleColW = isDoublePage ? Math.max(160, (usableW - 14) / 2) : usableW;

  const widthScale = singleColW / safePageW;
  const heightScale = usableH / safePageH;
  const raw = fitMode === 'page' ? Math.min(widthScale, heightScale) : widthScale;
  return Number(Math.min(maxZoom, Math.max(minZoom, raw)).toFixed(2));
}

export interface DjvuRenderSpecInput {
  nativeWidth: number;
  nativeHeight: number;
  nativeDpi: number;
  zoomScale: number;
  devicePixelRatio?: number;
  scanEnhanced?: boolean;
  maxPixelWidth?: number;
}

export interface DjvuRenderSpec {
  basePointsW: number;
  basePointsH: number;
  displayW: number;
  displayH: number;
  renderDpi: number;
}

/**
 * Calculates crisp CSS display dimensions and physical backing DPI for DjVu pages
 * so scanned glyphs remain sharp across 25%–500% zoom and HiDPI screens.
 */
export function computeDjvuRenderSpec(input: DjvuRenderSpecInput): DjvuRenderSpec {
  const safeNativeDpi = Math.max(72, Math.min(600, input.nativeDpi || 300));
  const safeNativeW = Math.max(120, input.nativeWidth || 612);
  const safeNativeH = Math.max(160, input.nativeHeight || 792);
  const aspect = safeNativeW / safeNativeH;

  // Map physical page inches (width / nativeDpi * 72pt) so DjVu matches PDF point scale cleanly
  const physicalPtsW = Math.round(safeNativeW * (72 / safeNativeDpi));
  const basePointsW = Math.max(480, Math.min(1100, physicalPtsW));
  const basePointsH = Math.max(160, Math.round(basePointsW / Math.max(0.25, aspect)));

  const clampedZoom = Math.min(MAX_ZOOM_SCALE, Math.max(MIN_ZOOM_SCALE, input.zoomScale));
  const displayW = Math.max(120, Math.round(basePointsW * clampedZoom));
  const displayH = Math.max(160, Math.round(displayW / Math.max(0.25, aspect)));

  const dpr = Math.min(2, Math.max(1, input.devicePixelRatio || 1));
  const maxPx = Math.max(1600, input.maxPixelWidth || RESOURCE_LIMITS.maxSheetPixelWidth);
  const desiredBackingW = Math.min(maxPx, Math.round(displayW * dpr));
  const dpiFromBacking = Math.round((safeNativeDpi * desiredBackingW) / safeNativeW);
  const maxDpiForWidth = Math.max(72, Math.floor((safeNativeDpi * maxPx) / safeNativeW));
  const crispFloor = clampedZoom >= 0.65 ? Math.min(safeNativeDpi, maxDpiForWidth, input.scanEnhanced ? 360 : 300) : 150;
  const renderDpi = Math.max(72, Math.min(480, maxDpiForWidth, Math.max(dpiFromBacking, crispFloor)));

  return {basePointsW, basePointsH, displayW, displayH, renderDpi};
}

export interface SelectionAnchorRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
  width: number;
  height: number;
}

/**
 * Computes fixed viewport coordinates for the floating contextual annotation bar
 * anchored immediately above (or below if near the top edge) a text selection.
 */
export function computeSelectionPopoverPosition(
  anchor: SelectionAnchorRect,
  viewportW: number,
  viewportH: number,
  popoverW = 420,
  popoverH = 48,
): {top: number; left: number} {
  const margin = 12;
  const centerX = anchor.left + anchor.width / 2;
  const maxLeft = Math.max(margin, viewportW - popoverW - margin);
  const left = Math.max(margin, Math.min(maxLeft, Math.round(centerX - popoverW / 2)));

  const preferAboveTop = anchor.top - popoverH - 10;
  const top =
    preferAboveTop >= margin + 8
      ? Math.round(preferAboveTop)
      : Math.min(Math.max(margin, viewportH - popoverH - margin), Math.round(anchor.bottom + 10));

  return {top, left};
}

/**
 * Lightweight concurrency-bounded task runner to prevent simultaneous heavy PDF/DjVu decodes.
 */
export class BoundedTaskQueue {
  private concurrency: number;
  private active = 0;
  private nextSeq = 0;
  private queue: Array<{priority: number; seq: number; start: () => void}> = [];

  constructor(concurrency = 2) {
    this.concurrency = Math.max(1, concurrency);
  }

  run<T>(task: () => Promise<T>, priority = 100): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const execute = async () => {
        this.active++;
        try {
          const result = await task();
          resolve(result);
        } catch (err) {
          reject(err);
        } finally {
          this.active--;
          if (this.queue.length > 0) {
            let bestIdx = 0;
            for (let i = 1; i < this.queue.length; i++) {
              const a = this.queue[i];
              const b = this.queue[bestIdx];
              if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) {
                bestIdx = i;
              }
            }
            const [next] = this.queue.splice(bestIdx, 1);
            next?.start();
          }
        }
      };

      if (this.active < this.concurrency) {
        void execute();
      } else {
        this.queue.push({
          priority,
          seq: this.nextSeq++,
          start: () => void execute(),
        });
      }
    });
  }
}

export const RESOURCE_LIMITS = {
  maxRenderDpr: 2.0,
  maxCanvasCount: 4,
  maxCanvasBytes: 64 * 1024 * 1024, // 64 MB total decoded bitmap ceiling across max 4 active sheets
  maxSheetPixelWidth: 3200,
  continuousPageWindow: 4,
} as const;

/**
 * Global LRU canvas memory governor: ensures decoded page bitmaps never exhaust system RAM
 * when browsing or fast-scrolling multi-hundred-page PDF/DjVu documents.
 */
export class CanvasMemoryGovernor {
  private entries = new Map<string, {canvas: HTMLCanvasElement; bytes: number}>();
  private maxEntries: number;
  private maxBytes: number;

  constructor(maxEntries: number = RESOURCE_LIMITS.maxCanvasCount, maxBytes: number = RESOURCE_LIMITS.maxCanvasBytes) {
    this.maxEntries = Math.max(2, maxEntries);
    this.maxBytes = Math.max(4 * 1024 * 1024, maxBytes);
  }

  getTotalBytes(): number {
    let total = 0;
    for (const item of this.entries.values()) total += item.bytes;
    return total;
  }

  getEntryCount(): number {
    return this.entries.size;
  }

  register(key: string, canvas: HTMLCanvasElement, protectedKeys?: Set<string>): void {
    const bytes = Math.max(0, canvas.width * canvas.height * 4);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, {canvas, bytes});
    this.evictIfOverBudget(key, protectedKeys);
  }

  release(key: string): void {
    const item = this.entries.get(key);
    if (!item) return;
    this.entries.delete(key);
    releaseCanvasMemory(item.canvas);
  }

  clearAll(): void {
    for (const item of this.entries.values()) {
      releaseCanvasMemory(item.canvas);
    }
    this.entries.clear();
  }

  private evictIfOverBudget(keepKey: string, protectedKeys?: Set<string>): void {
    for (const [k, item] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.getTotalBytes() <= this.maxBytes) break;
      if (k === keepKey || protectedKeys?.has(k)) continue;
      this.entries.delete(k);
      releaseCanvasMemory(item.canvas);
    }
  }
}

export const globalCanvasGovernor = new CanvasMemoryGovernor();

