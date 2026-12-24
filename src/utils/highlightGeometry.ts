import type {AnnotationPosition} from '../types/library';

/**
 * Merges horizontally overlapping/touching DOM selection rectangles on the same line
 * and trims vertical intrusion between adjacent lines so PDF/DjVu highlights and
 * underlines never double-tint on overlaps or slice into neighboring lines of text.
 */
export function normalizeSelectionRects(rawRects: AnnotationPosition[]): AnnotationPosition[] {
  const valid = rawRects
    .filter((r) => r && r.width > 0.002 && r.height > 0.002)
    .map((r) => ({
      x: Math.max(0, Math.min(1, r.x)),
      y: Math.max(0, Math.min(1, r.y)),
      width: Math.max(0.002, Math.min(1 - Math.max(0, r.x), r.width)),
      height: Math.max(0.002, Math.min(1 - Math.max(0, r.y), r.height)),
    }));

  if (valid.length === 0) return [];

  // Sort top-to-bottom, then left-to-right
  valid.sort((a, b) => (Math.abs(a.y - b.y) < 0.006 ? a.x - b.x : a.y - b.y));

  // Cluster rectangles into visual text lines without merging adjacent overhanging lines
  const lines: AnnotationPosition[][] = [];
  for (const r of valid) {
    const rMid = r.y + r.height / 2;
    const targetLine = lines.find((line) => {
      const rep = line[0];
      const repMid = rep.y + rep.height / 2;
      const top = Math.max(rep.y, r.y);
      const bottom = Math.min(rep.y + rep.height, r.y + r.height);
      const overlap = bottom - top;
      const minH = Math.min(rep.height, r.height);
      const maxH = Math.max(rep.height, r.height);
      if (minH <= 0 || overlap <= 0) return false;
      const sameHeightBand = overlap / maxH >= 0.48;
      const alignedCenter = Math.abs(rMid - repMid) <= minH * 0.42 && overlap / minH >= 0.5;
      return sameHeightBand || alignedCenter;
    });
    if (targetLine) {
      targetLine.push(r);
    } else {
      lines.push([r]);
    }
  }

  // Merge horizontally overlapping or closely adjacent spans within each visual line
  const mergedLines: AnnotationPosition[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let current = {...line[0]};
    for (let i = 1; i < line.length; i++) {
      const next = line[i];
      const currentRight = current.x + current.width;
      const nextRight = next.x + next.width;
      if (next.x <= currentRight + 0.008) {
        const top = Math.min(current.y, next.y);
        const bottom = Math.max(current.y + current.height, next.y + next.height);
        current = {
          x: Math.min(current.x, next.x),
          y: top,
          width: Math.max(currentRight, nextRight) - Math.min(current.x, next.x),
          height: bottom - top,
        };
      } else {
        mergedLines.push(current);
        current = {...next};
      }
    }
    mergedLines.push(current);
  }

  // Prevent vertical overlap between consecutive distinct lines so underlines & highlights stay crisp
  mergedLines.sort((a, b) => (Math.abs(a.y - b.y) < 0.004 ? a.x - b.x : a.y - b.y));
  for (let i = 0; i < mergedLines.length - 1; i++) {
    const a = mergedLines[i];
    // Find nearest subsequent line that horizontally overlaps in X and starts below a.y
    for (let j = i + 1; j < mergedLines.length; j++) {
      const b = mergedLines[j];
      const sameRow = Math.abs(b.y - a.y) < 0.004;
      if (sameRow) continue;
      const horizOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      if (horizOverlap > 0.002 && b.y > a.y && a.y + a.height > b.y - 0.0015) {
        a.height = Math.max(0.006, Number((b.y - a.y - 0.002).toFixed(4)));
      }
      if (b.y > a.y + a.height + 0.02) break;
    }
  }

  return mergedLines.slice(0, 32).map((r) => ({
    x: Number(r.x.toFixed(4)),
    y: Number(r.y.toFixed(4)),
    width: Number(r.width.toFixed(4)),
    height: Number(r.height.toFixed(4)),
  }));
}
