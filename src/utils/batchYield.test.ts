import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BoundedTaskQueue,
  computeAutofitZoom,
  computeDjvuRenderSpec,
  computeSelectionPopoverPosition,
  MAX_ZOOM_SCALE,
  MIN_ZOOM_SCALE,
} from './batchYield';
import {resolveEpubPath, safeDecodeUri} from './parsers/epubParser';

test('computeAutofitZoom handles manual clamping, single page fit-width/fit-page, and 2-up spread', () => {
  assert.equal(
    computeAutofitZoom({
      fitMode: 'manual',
      manualZoom: 1.356,
      pageWidth: 612,
      pageHeight: 792,
      viewportWidth: 1200,
      viewportHeight: 800,
      isDoublePage: false,
    }),
    1.36,
  );

  // Clamp below minZoom (0.25) and above maxZoom (5.0)
  assert.equal(
    computeAutofitZoom({
      fitMode: 'manual',
      manualZoom: 0.1,
      pageWidth: 612,
      pageHeight: 792,
      viewportWidth: 1200,
      viewportHeight: 800,
      isDoublePage: false,
    }),
    MIN_ZOOM_SCALE,
  );
  assert.equal(
    computeAutofitZoom({
      fitMode: 'manual',
      manualZoom: 6.5,
      pageWidth: 612,
      pageHeight: 792,
      viewportWidth: 1200,
      viewportHeight: 800,
      isDoublePage: false,
    }),
    MAX_ZOOM_SCALE,
  );
  // 3.5x zoom passes through unclamped
  assert.equal(
    computeAutofitZoom({
      fitMode: 'manual',
      manualZoom: 3.5,
      pageWidth: 612,
      pageHeight: 792,
      viewportWidth: 1200,
      viewportHeight: 800,
      isDoublePage: false,
    }),
    3.5,
  );

  // Fit width: single page vs double page
  const singleWidthZoom = computeAutofitZoom({
    fitMode: 'width',
    manualZoom: 1.0,
    pageWidth: 600,
    pageHeight: 800,
    viewportWidth: 1284,
    viewportHeight: 900,
    isDoublePage: false,
  });
  // usableW = 1284 - 84 = 1200 -> 1200 / 600 = 2.0
  assert.equal(singleWidthZoom, 2);

  const doubleWidthZoom = computeAutofitZoom({
    fitMode: 'width',
    manualZoom: 1.0,
    pageWidth: 600,
    pageHeight: 800,
    viewportWidth: 1328,
    viewportHeight: 900,
    isDoublePage: true,
  });
  // usableW = 1328 - 114 = 1214 -> singleColW = (1214 - 14) / 2 = 600 -> 600 / 600 = 1.0
  assert.equal(doubleWidthZoom, 1);

  // Fit page constrains by height when viewport is short
  const fitPageZoom = computeAutofitZoom({
    fitMode: 'page',
    manualZoom: 1.0,
    pageWidth: 600,
    pageHeight: 1000,
    viewportWidth: 1400,
    viewportHeight: 564,
    isDoublePage: false,
  });
  // usableH = 564 - 64 = 500 -> 500 / 1000 = 0.5
  assert.equal(fitPageZoom, 0.5);
});

test('computeDjvuRenderSpec enforces sharp high-DPI rendering across normal and high zoom', () => {
  const normal = computeDjvuRenderSpec({
    nativeWidth: 2550,
    nativeHeight: 3300,
    nativeDpi: 300,
    zoomScale: 1.0,
    devicePixelRatio: 2,
  });
  assert.equal(normal.basePointsW, 612);
  assert.ok(normal.renderDpi >= 240, `Expected crisp DjVu DPI >= 240, got ${normal.renderDpi}`);

  const zoomed = computeDjvuRenderSpec({
    nativeWidth: 2550,
    nativeHeight: 3300,
    nativeDpi: 300,
    zoomScale: 3.0,
    devicePixelRatio: 1.5,
  });
  assert.equal(zoomed.displayW, 1836);
  assert.ok(zoomed.renderDpi >= 300, `Expected zoomed DjVu DPI >= 300, got ${zoomed.renderDpi}`);
});

test('computeSelectionPopoverPosition anchors above selection and flips below near top edge', () => {
  const mid = computeSelectionPopoverPosition(
    {top: 320, left: 400, bottom: 342, right: 620, width: 220, height: 22},
    1280,
    800,
    460,
    48,
  );
  assert.equal(mid.top, 262);
  assert.equal(mid.left, 280);

  const nearTop = computeSelectionPopoverPosition(
    {top: 12, left: 20, bottom: 34, right: 140, width: 120, height: 22},
    1280,
    800,
    460,
    48,
  );
  assert.equal(nearTop.top, 44);
  assert.equal(nearTop.left, 12);
});

test('BoundedTaskQueue strictly enforces concurrency cap and runs tasks in FIFO order', async () => {
  const queue = new BoundedTaskQueue(2);
  let active = 0;
  let maxActive = 0;
  const startedOrder: number[] = [];

  const tasks = [1, 2, 3, 4, 5, 6].map((id) =>
    queue.run(async () => {
      startedOrder.push(id);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 8));
      active -= 1;
      return id * 10;
    }),
  );

  const results = await Promise.all(tasks);
  assert.deepEqual(results, [10, 20, 30, 40, 50, 60]);
  assert.deepEqual(startedOrder, [1, 2, 3, 4, 5, 6]);
  assert.ok(maxActive <= 2, `Expected maxActive <= 2, got ${maxActive}`);
});

test('safeDecodeUri and resolveEpubPath normalize relative, encoded, and nested EPUB paths safely', () => {
  assert.equal(safeDecodeUri('Chapter%201%2FIntro.xhtml'), 'Chapter 1/Intro.xhtml');
  assert.equal(safeDecodeUri('Malformed%E0%A4%A'), 'Malformed%E0%A4%A');

  assert.equal(resolveEpubPath('OEBPS/Text', '../Images/cover%20page.jpg#top'), 'OEBPS/Images/cover%20page.jpg');
  assert.equal(resolveEpubPath('OEBPS/Text', '..\\Styles\\main.css?v=2'), 'OEBPS/Styles/main.css');
  assert.equal(resolveEpubPath('OEBPS/Text', '/META-INF/container.xml'), 'META-INF/container.xml');
  assert.equal(resolveEpubPath('', './chapter1.xhtml'), 'chapter1.xhtml');
});

test('BoundedTaskQueue schedules lower numeric priority ahead of queued background tasks', async () => {
  const queue = new BoundedTaskQueue(1);
  const executionOrder: string[] = [];

  const first = queue.run(async () => {
    executionOrder.push('initial');
    await new Promise((r) => setTimeout(r, 15));
  }, 5);
  const lowA = queue.run(async () => {
    executionOrder.push('low-A');
  }, 10);
  const lowB = queue.run(async () => {
    executionOrder.push('low-B');
  }, 10);
  const urgent = queue.run(async () => {
    executionOrder.push('urgent');
  }, 0);

  await Promise.all([first, lowA, lowB, urgent]);
  assert.deepEqual(executionOrder, ['initial', 'urgent', 'low-A', 'low-B']);
});

test('openFastZip reads DEFLATE and STORE entries without decompressing unused files upfront', async () => {
  const {strToU8, zipSync} = await import('fflate');
  const {openFastZip} = await import('./parsers/fastZip');

  const archiveBytes = zipSync({
    'mimetype': [strToU8('application/epub+zip'), {level: 0}],
    'META-INF/container.xml': [strToU8('<container><rootfile full-path="OEBPS/content.opf"/></container>'), {level: 6}],
    'OEBPS/Text/Chapter 1.xhtml': [strToU8('<html><body><h1>Chapter One</h1></body></html>'), {level: 6}],
  });

  const zip = await openFastZip(archiveBytes.buffer.slice(archiveBytes.byteOffset, archiveBytes.byteOffset + archiveBytes.byteLength));
  assert.equal(zip.keys().length, 3);
  assert.equal(await zip.readText('mimetype'), 'application/epub+zip');
  assert.equal(await zip.readText('/meta-inf/CONTAINER.XML'), '<container><rootfile full-path="OEBPS/content.opf"/></container>');
  assert.equal(
    await zip.readText('OEBPS/Text/Chapter%201.xhtml'),
    '<html><body><h1>Chapter One</h1></body></html>',
  );
  assert.equal(await zip.readText('OEBPS/missing.xhtml'), null);
});

test('computePdfRenderDimensions supersamples standard pages cleanly and clamps extreme zoom within RESOURCE_LIMITS', async () => {
  const {computePdfRenderDimensions} = await import('./parsers/pdfiumClient');

  const normal = computePdfRenderDimensions(612, 792, 1.0, 1);
  assert.equal(normal.displayWidth, 612);
  assert.equal(normal.displayHeight, 792);
  assert.equal(normal.pixelWidth, 1224);
  assert.equal(normal.pixelHeight, 1584);
  assert.equal(normal.dpr, 2);

  const huge = computePdfRenderDimensions(612, 792, 6.0, 2);
  assert.ok(huge.pixelWidth <= 3200, `Expected pixelWidth <= 3200, got ${huge.pixelWidth}`);
  assert.ok(huge.pixelHeight <= 4096, `Expected pixelHeight <= 4096, got ${huge.pixelHeight}`);
});
