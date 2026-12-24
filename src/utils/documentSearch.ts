export interface DocumentSearchHit {
  id: string;
  page: number;
  chapterTitle?: string;
  matchIndexInPage: number;
  snippetBefore: string;
  matchText: string;
  snippetAfter: string;
}

export interface SearchablePageEntry {
  page: number;
  title?: string;
  text: string;
}

export interface DocumentTabState {
  openTabIds: string[];
  activeTabId: string | null;
}

/**
 * Pure multi-file reader tab state helpers (safe deduplication & fallback switching on close).
 */
export function openBookInTabs(state: DocumentTabState, bookId: string): DocumentTabState {
  if (!bookId) return state;
  const exists = state.openTabIds.includes(bookId);
  return {
    openTabIds: exists ? state.openTabIds : [...state.openTabIds, bookId],
    activeTabId: bookId,
  };
}

export function closeBookInTabs(state: DocumentTabState, bookId: string): DocumentTabState {
  const idx = state.openTabIds.indexOf(bookId);
  if (idx === -1) return state;
  const nextIds = state.openTabIds.filter((id) => id !== bookId);
  if (nextIds.length === 0) {
    return {openTabIds: [], activeTabId: null};
  }
  if (state.activeTabId !== bookId) {
    return {openTabIds: nextIds, activeTabId: state.activeTabId};
  }
  const fallbackIdx = Math.min(idx, nextIds.length - 1);
  return {
    openTabIds: nextIds,
    activeTabId: nextIds[fallbackIdx] || null,
  };
}

export function reconcileTabsWithLibrary(state: DocumentTabState, validBookIds: Set<string>): DocumentTabState {
  const nextIds = state.openTabIds.filter((id) => validBookIds.has(id));
  if (nextIds.length === state.openTabIds.length && (!state.activeTabId || validBookIds.has(state.activeTabId))) {
    return state;
  }
  return {
    openTabIds: nextIds,
    activeTabId:
      state.activeTabId && nextIds.includes(state.activeTabId)
        ? state.activeTabId
        : nextIds[0] || null,
  };
}

/**
 * Performs fast in-document phrase/word search across indexed pages or chapters.
 */
export function searchDocumentPages(
  pages: SearchablePageEntry[],
  rawQuery: string,
  options: {caseSensitive?: boolean; maxHits?: number} = {},
): DocumentSearchHit[] {
  const needle = rawQuery.trim();
  if (!needle) return [];
  const caseSensitive = Boolean(options.caseSensitive);
  const maxHits = Math.max(1, options.maxHits ?? 250);
  const normalizedNeedle = caseSensitive ? needle : needle.toLowerCase();

  const ordered = [...pages].sort((a, b) => a.page - b.page);
  const hits: DocumentSearchHit[] = [];

  for (const entry of ordered) {
    if (!entry.text) continue;
    const haystack = caseSensitive ? entry.text : entry.text.toLowerCase();
    let searchFrom = 0;
    let matchIndexInPage = 0;

    while (searchFrom <= haystack.length - normalizedNeedle.length) {
      const idx = haystack.indexOf(normalizedNeedle, searchFrom);
      if (idx === -1) break;

      const beforeStart = Math.max(0, idx - 42);
      const afterEnd = Math.min(entry.text.length, idx + needle.length + 52);

      hits.push({
        id: `hit_${entry.page}_${matchIndexInPage}_${idx}`,
        page: entry.page,
        chapterTitle: entry.title,
        matchIndexInPage,
        snippetBefore: (beforeStart > 0 ? '...' : '') + entry.text.slice(beforeStart, idx),
        matchText: entry.text.slice(idx, idx + needle.length),
        snippetAfter: entry.text.slice(idx + needle.length, afterEnd) + (afterEnd < entry.text.length ? '...' : ''),
      });

      matchIndexInPage += 1;
      searchFrom = idx + Math.max(1, normalizedNeedle.length);
      if (hits.length >= maxHits) return hits;
    }
  }

  return hits;
}
