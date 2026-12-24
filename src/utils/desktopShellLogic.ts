import type {BookMetadata} from '../types/library';

export type WorkspaceTabId =
  | 'library'
  | 'downloads'
  | 'courses'
  | 'convert'
  | 'goals'
  | 'sync';

export interface CommandPaletteItem {
  id: string;
  title: string;
  subtitle: string;
  category: 'Workspace' | 'Document' | 'Action';
  shortcut?: string;
  keywords: string;
}

export const WORKSPACE_ITEMS: Array<{
  id: WorkspaceTabId;
  label: string;
  shortLabel: string;
  description: string;
  shortcut: string;
}> = [
  {
    id: 'library',
    label: 'Bookshelf & Folders',
    shortLabel: 'Library',
    description: 'Browse documents, collections, folders, and watched disk directories',
    shortcut: '1',
  },
  {
    id: 'downloads',
    label: 'Discover & Download',
    shortLabel: 'Discover',
    description: 'Search open mirrors and save PDF, EPUB, or DjVu files straight to your vault',
    shortcut: '2',
  },
  {
    id: 'courses',
    label: 'AI Study Hub',
    shortLabel: 'Courses',
    description: 'Generate structured lecture modules, summaries, and quizzes from any book',
    shortcut: '3',
  },
  {
    id: 'convert',
    label: 'Format Converter',
    shortLabel: 'Convert',
    description: 'Convert between PDF, EPUB, Markdown, HTML, and plain text locally',
    shortcut: '4',
  },
  {
    id: 'goals',
    label: 'Reading Goals & Streaks',
    shortLabel: 'Goals',
    description: 'Track daily pages, weekly reading minutes, yearly targets, and streaks',
    shortcut: '5',
  },
  {
    id: 'sync',
    label: 'Vault, Sync & Updates',
    shortLabel: 'Vault',
    description: 'Manage SQLite vault, backups, WebDAV/GitHub sync, and AppImage updates',
    shortcut: '6',
  },
];

export function normalizeArbitraryEditionToSemver(editionInput: string): string {
  const cleaned = editionInput
    .trim()
    .replace(/^(tauri-v|edition-|v)/i, '')
    .replace(/[^0-9A-Za-z._-]/g, '-');
  if (!cleaned) return '1.0.0';
  if (/^[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$/.test(cleaned)) {
    return cleaned;
  }
  const nums = cleaned.match(/\d+/g) || [];
  const major = nums[0] ? String(Number(nums[0])) : '1';
  const minor = nums[1] ? String(Number(nums[1])) : '0';
  const patch = nums[2] ? String(Number(nums[2])) : '0';
  const suffixMatch = cleaned.match(/[a-zA-Z][0-9A-Za-z.-]*/);
  const pre = suffixMatch ? `-${suffixMatch[0].replace(/[^0-9A-Za-z.-]/g, '-')}` : '';
  return `${major}.${minor}.${patch}${pre}`;
}

export function buildCommandPaletteItems(
  books: BookMetadata[],
  darkActive: boolean,
  effectiveOffline: boolean,
): CommandPaletteItem[] {
  const workspaces: CommandPaletteItem[] = WORKSPACE_ITEMS.map((w) => ({
    id: `nav:${w.id}`,
    title: `Go to ${w.label}`,
    subtitle: w.description,
    category: 'Workspace',
    shortcut: w.shortcut,
    keywords: `${w.id} ${w.label} ${w.shortLabel} ${w.description}`.toLowerCase(),
  }));

  const actions: CommandPaletteItem[] = [
    {
      id: 'action:import',
      title: 'Import Documents or Folder',
      subtitle: 'Add PDF, EPUB, or DjVu files into your local library vault',
      category: 'Action',
      shortcut: 'Ctrl+O',
      keywords: 'import add upload open file folder pdf epub djvu',
    },
    {
      id: 'action:guide',
      title: 'Quick Guide & Keyboard Shortcuts',
      subtitle: 'Learn workflows, reader tools, and keyboard shortcuts in 30 seconds',
      category: 'Action',
      shortcut: '?',
      keywords: 'help guide tutorial learn shortcuts manual',
    },
    {
      id: 'action:appearance',
      title: 'Themes, Accent Colors & Reader Fonts',
      subtitle: 'Customize desktop UI theme, reading paper palette, and typography',
      category: 'Action',
      keywords: 'theme appearance font color dark light paper sepia',
    },
    {
      id: 'action:toggle-dark',
      title: darkActive ? 'Switch to Light Appearance' : 'Switch to Dark Appearance',
      subtitle: 'Toggle desktop color scheme immediately',
      category: 'Action',
      keywords: 'dark light mode theme toggle',
    },
    {
      id: 'action:toggle-offline',
      title: effectiveOffline ? 'Disable Offline Reading Mode' : 'Enable Offline Reading Mode',
      subtitle: 'Work purely from local SQLite / IndexedDB cache without network requests',
      category: 'Action',
      keywords: 'offline airplane local cache mode',
    },
    {
      id: 'action:duplicates',
      title: 'Find & Merge Duplicate Books',
      subtitle: 'Scan SHA-256 hashes and titles to remove duplicate entries safely',
      category: 'Action',
      keywords: 'duplicates deduplicate sha256 clean merge',
    },
    {
      id: 'action:updates',
      title: 'Check for AppImage Updates',
      subtitle: 'Query GitHub Releases for newer DocuTrack editions',
      category: 'Action',
      keywords: 'update upgrade release appimage github edition version',
    },
  ];

  const docItems: CommandPaletteItem[] = books.slice(0, 60).map((b) => ({
    id: `book:${b.id}`,
    title: b.title,
    subtitle: `${b.author} · ${b.format.toUpperCase()} · Page ${b.currentPage}/${b.pageCount} (${b.progress}%)`,
    category: 'Document',
    keywords: `${b.title} ${b.author} ${b.format} ${b.folderPath} ${b.tags.join(' ')}`.toLowerCase(),
  }));

  return [...actions, ...workspaces, ...docItems];
}

export function filterCommandPaletteItems(
  items: CommandPaletteItem[],
  query: string,
  limit = 24,
): CommandPaletteItem[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return items.slice(0, limit);
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const scored: Array<{item: CommandPaletteItem; score: number}> = [];

  for (const item of items) {
    const titleLower = item.title.toLowerCase();
    const hay = `${titleLower} ${item.subtitle.toLowerCase()} ${item.keywords}`;
    if (!tokens.every((t) => hay.includes(t))) continue;

    let score = 1;
    if (titleLower.startsWith(q)) score += 6;
    else if (titleLower.includes(q)) score += 4;
    if (item.category === 'Action') score += 2;
    else if (item.category === 'Workspace') score += 1.5;
    scored.push({item, score});
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}
