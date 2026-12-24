import type {Annotation, HighlightColor} from '../types/library';

const HIGHLIGHT_FILL: Record<HighlightColor, string> = {
  amber: 'rgba(251, 191, 36, 0.34)',
  sage: 'rgba(52, 211, 153, 0.32)',
  sky: 'rgba(56, 189, 248, 0.32)',
  rose: 'rgba(251, 113, 133, 0.30)',
  violet: 'rgba(167, 139, 250, 0.32)',
};

const UNDERLINE_STROKE: Record<HighlightColor, string> = {
  amber: '#d97706',
  sage: '#059669',
  sky: '#0284c7',
  rose: '#e11d48',
  violet: '#7c3aed',
};

function styleMarkElement(mark: HTMLElement, ann: Annotation, isFocused: boolean): void {
  const kind = ann.kind || 'highlight';
  const stroke = UNDERLINE_STROKE[ann.color] || UNDERLINE_STROKE.amber;
  mark.dataset.annId = ann.id;
  mark.dataset.annKind = kind;
  mark.title = ann.note ? `${ann.note}` : 'Click to inspect or edit annotation';

  if (kind === 'underline') {
    mark.style.backgroundColor = isFocused ? 'rgba(59, 130, 246, 0.14)' : 'transparent';
    mark.style.textDecorationLine = 'underline';
    mark.style.textDecorationColor = stroke;
    mark.style.textDecorationThickness = '2px';
    mark.style.textUnderlineOffset = '2px';
    mark.style.textDecorationSkipInk = 'auto';
  } else {
    mark.style.backgroundColor = HIGHLIGHT_FILL[ann.color] || HIGHLIGHT_FILL.amber;
    if (isFocused) {
      mark.style.outline = `2px solid ${stroke}`;
    }
  }
}

function collectTextNodes(container: HTMLElement): {
  textNodes: {node: Text; text: string; start: number; end: number}[];
  fullText: string;
} {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: {node: Text; text: string; start: number; end: number}[] = [];
  let fullText = '';
  let node: Node | null = walker.nextNode();
  while (node) {
    const t = node as Text;
    const val = t.nodeValue || '';
    if (val.length > 0) {
      const start = fullText.length;
      fullText += val;
      textNodes.push({node: t, text: val, start, end: fullText.length});
    }
    node = walker.nextNode();
  }
  return {textNodes, fullText};
}

/**
 * Populates a managed DOM element with sanitized EPUB chapter HTML, then wraps
 * matching highlight & underline annotation quotes plus optional search query hits in
 * interactive <mark> elements without altering underlying stored HTML.
 */
export function renderEpubChapterWithAnnotations(
  container: HTMLElement,
  sanitizedHtml: string,
  chapterAnnotations: Annotation[],
  focusedAnnotationId: string | null,
  searchQuery?: string,
): void {
  container.innerHTML = sanitizedHtml || '<p>Empty chapter.</p>';

  const textMarks = chapterAnnotations.filter((a) => {
    const k = a.kind || 'highlight';
    return (k === 'highlight' || k === 'underline') && a.quote && a.quote.trim().length >= 3;
  });

  for (const ann of textMarks) {
    const needleRaw = ann.quote.replace(/\s+/g, ' ').trim();
    if (!needleRaw) continue;
    const needle = needleRaw.slice(0, 260);
    const shortNeedle = needle.slice(0, 80);

    const {textNodes, fullText} = collectTextNodes(container);
    if (!fullText) continue;

    let matchStart = fullText.indexOf(needle);
    let matchLen = needle.length;

    if (matchStart === -1 && shortNeedle.length >= 12) {
      matchStart = fullText.indexOf(shortNeedle);
      matchLen = shortNeedle.length;
    }

    if (matchStart === -1) {
      const escaped = shortNeedle
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\s+/g, '\\s+');
      try {
        const rx = new RegExp(escaped);
        const m = rx.exec(fullText);
        if (m) {
          matchStart = m.index;
          matchLen = m[0].length;
        }
      } catch {
        // Ignore invalid regex patterns
      }
    }

    if (matchStart === -1) continue;
    const matchEnd = matchStart + matchLen;
    const isFocused = focusedAnnotationId === ann.id;
    const kind = ann.kind || 'highlight';

    const overlapping = textNodes.filter((tn) => tn.end > matchStart && tn.start < matchEnd);
    for (const seg of overlapping) {
      const localStart = Math.max(0, matchStart - seg.start);
      const localEnd = Math.min(seg.text.length, matchEnd - seg.start);
      if (localEnd <= localStart) continue;

      const existingMark = seg.node.parentElement?.closest('mark[data-ann-id]') as HTMLElement | null;
      if (existingMark && existingMark.dataset.annKind === kind) {
        continue;
      }

      const range = document.createRange();
      range.setStart(seg.node, localStart);
      range.setEnd(seg.node, localEnd);

      const mark = document.createElement('mark');
      styleMarkElement(mark, ann, isFocused);

      try {
        range.surroundContents(mark);
      } catch {
        // Skip partial range errors if DOM changed unexpectedly
      }
    }
  }

  // Wrap in-document word search hits cleanly when active
  const cleanSearch = (searchQuery || '').trim();
  if (cleanSearch.length >= 1) {
    const {textNodes, fullText} = collectTextNodes(container);
    const lowerFull = fullText.toLowerCase();
    const lowerNeedle = cleanSearch.toLowerCase();
    const rangesToWrap: {start: number; end: number}[] = [];
    let pos = 0;
    while (pos <= lowerFull.length - lowerNeedle.length && rangesToWrap.length < 150) {
      const found = lowerFull.indexOf(lowerNeedle, pos);
      if (found === -1) break;
      rangesToWrap.push({start: found, end: found + cleanSearch.length});
      pos = found + Math.max(1, lowerNeedle.length);
    }

    // Wrap from end -> start per text node so offsets stay intact
    for (let sIdx = textNodes.length - 1; sIdx >= 0; sIdx--) {
      const seg = textNodes[sIdx];
      const segHits = rangesToWrap.filter((r) => r.end > seg.start && r.start < seg.end);
      if (segHits.length === 0) continue;
      for (let hIdx = segHits.length - 1; hIdx >= 0; hIdx--) {
        const hit = segHits[hIdx];
        const localStart = Math.max(0, hit.start - seg.start);
        const localEnd = Math.min(seg.text.length, hit.end - seg.start);
        if (localEnd <= localStart) continue;
        try {
          const range = document.createRange();
          range.setStart(seg.node, localStart);
          range.setEnd(seg.node, localEnd);
          const hitEl = document.createElement('mark');
          hitEl.dataset.searchHit = 'true';
          hitEl.style.backgroundColor = 'rgba(251, 146, 60, 0.48)';
          hitEl.style.color = 'inherit';
          hitEl.style.borderRadius = '2px';
          hitEl.style.outline = '1px solid rgba(234, 88, 12, 0.65)';
          range.surroundContents(hitEl);
        } catch {
          // Ignore range boundary conflicts
        }
      }
    }
  }
}
