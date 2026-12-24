import assert from 'node:assert/strict';
import test from 'node:test';
import type {BookMetadata} from '../types/library';
import {
  buildCommandPaletteItems,
  filterCommandPaletteItems,
  normalizeArbitraryEditionToSemver,
  WORKSPACE_ITEMS,
} from './desktopShellLogic';

function makeBook(overrides: Partial<BookMetadata>): BookMetadata {
  return {
    id: 'b1',
    ownerId: 'local',
    title: 'Designing Data-Intensive Applications',
    author: 'Martin Kleppmann',
    format: 'pdf',
    folderPath: '/Engineering',
    fileSize: 1024,
    pageCount: 600,
    currentPage: 120,
    progress: 20,
    isFavorite: false,
    offlinePinned: true,
    tags: ['systems'],
    addedAt: 1,
    lastOpenedAt: 2,
    updatedAtMs: 2,
    ...overrides,
  };
}

test('normalizeArbitraryEditionToSemver converts arbitrary edition identifiers into valid Cargo SemVer', () => {
  assert.equal(normalizeArbitraryEditionToSemver('v2.4.1'), '2.4.1');
  assert.equal(normalizeArbitraryEditionToSemver('edition-2026.12'), '2026.12.0');
  assert.equal(normalizeArbitraryEditionToSemver('2026.4-aurora'), '2026.4.0-aurora');
  assert.equal(normalizeArbitraryEditionToSemver('42'), '42.0.0');
  assert.equal(normalizeArbitraryEditionToSemver(''), '1.0.0');
});

test('buildCommandPaletteItems includes all 6 workspaces, core actions, and library documents', () => {
  const books = [
    makeBook({id: 'b1', title: 'Quantum Mechanics', author: 'Griffiths'}),
    makeBook({id: 'b2', title: 'Rust Atomics and Locks', author: 'Mara Bos', format: 'epub'}),
  ];
  const items = buildCommandPaletteItems(books, false, false);

  for (const ws of WORKSPACE_ITEMS) {
    assert.ok(items.some((i) => i.id === `nav:${ws.id}`), `missing workspace ${ws.id}`);
  }
  assert.ok(items.some((i) => i.id === 'action:import'));
  assert.ok(items.some((i) => i.id === 'action:guide'));
  assert.ok(items.some((i) => i.id === 'action:updates'));
  assert.ok(items.some((i) => i.id === 'book:b1'));
  assert.ok(items.some((i) => i.id === 'book:b2'));
});

test('filterCommandPaletteItems scores exact/prefix matches higher and supports multi-token filtering', () => {
  const books = [
    makeBook({id: 'b1', title: 'Rust Atomics and Locks', author: 'Mara Bos', format: 'epub'}),
    makeBook({id: 'b2', title: 'Calculus Made Easy', author: 'Silvanus Thompson', format: 'pdf'}),
  ];
  const items = buildCommandPaletteItems(books, true, true);

  const rustHits = filterCommandPaletteItems(items, 'rust epub');
  assert.equal(rustHits[0]?.id, 'book:b1');

  const updateHits = filterCommandPaletteItems(items, 'appimage update');
  assert.equal(updateHits[0]?.id, 'action:updates');

  const emptyHits = filterCommandPaletteItems(items, 'nonexistent-xyz-term');
  assert.equal(emptyHits.length, 0);
});
