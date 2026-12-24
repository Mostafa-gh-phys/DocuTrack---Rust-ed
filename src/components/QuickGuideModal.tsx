import React, {useEffect} from 'react';
import {
  BookOpen,
  Command,
  FolderSync,
  GraduationCap,
  HelpCircle,
  Highlighter,
  Keyboard,
  RefreshCw,
  X,
} from 'lucide-react';
import type {WorkspaceTabId} from '../utils/desktopShellLogic';

interface QuickGuideModalProps {
  open: boolean;
  onClose: () => void;
  onJumpWorkspace: (tab: WorkspaceTabId) => void;
  onTriggerImport: () => void;
}

const WORKFLOW_STEPS: Array<{
  step: string;
  title: string;
  description: string;
  actionLabel: string;
  target: 'import' | WorkspaceTabId;
  icon: React.FC<{className?: string}>;
}> = [
  {
    step: '01',
    title: 'Add or Watch a Local Folder',
    description:
      'Drop PDF, EPUB, or DjVu files directly onto the bookshelf, or link a disk folder for automatic two-way sync with SHA-256 deduplication.',
    actionLabel: 'Import Files',
    target: 'import',
    icon: FolderSync,
  },
  {
    step: '02',
    title: 'Read in Multi-Tab Distraction-Free Mode',
    description:
      'Open multiple books as desktop tabs. Highlight passages, draw freehand ink, tune scanned pages, or translate & pronounce words inline.',
    actionLabel: 'Open Bookshelf',
    target: 'library',
    icon: BookOpen,
  },
  {
    step: '03',
    title: 'Generate Study Courses & Convert Formats',
    description:
      'Turn any book into structured lecture notes & quizzes via Gemini or local Ollama/LM Studio, or convert between PDF, EPUB, Markdown, and TXT.',
    actionLabel: 'Open Study Hub',
    target: 'courses',
    icon: GraduationCap,
  },
  {
    step: '04',
    title: 'Back Up & Update Automatically',
    description:
      'Everything lives locally in SQLite first. Export snapshots, sync via WebDAV or GitHub, and update Linux AppImage editions from GitHub Releases.',
    actionLabel: 'Vault & Updates',
    target: 'sync',
    icon: RefreshCw,
  },
];

const SHORTCUTS: Array<{keys: string; description: string}> = [
  {keys: 'Ctrl + K', description: 'Open Command Palette (jump to any book or tool)'},
  {keys: 'Ctrl + O', description: 'Import PDF, EPUB, or DjVu files'},
  {keys: '1 – 6', description: 'Switch between the 6 desktop workspaces'},
  {keys: '?', description: 'Open or close this Quick Guide'},
  {keys: '← / →', description: 'Previous or next page inside the Reader'},
  {keys: 'Ctrl + F', description: 'Search full text inside the active document'},
  {keys: 'Esc', description: 'Close active dialog or exit Reader focus'},
];

export const QuickGuideModal: React.FC<QuickGuideModalProps> = ({
  open,
  onClose,
  onJumpWorkspace,
  onTriggerImport,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="DocuTrack Quick Guide and Keyboard Shortcuts"
        className="w-full max-w-3xl rounded-xl border app-border app-surface shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="px-6 py-4 border-b app-border flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <HelpCircle className="w-5 h-5 accent-text" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold tracking-tight">
                DocuTrack Quick Start &amp; Shortcuts
              </h2>
              <p className="text-xs opacity-65">
                Everything you need to master your desktop document library in under a minute
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick guide"
            className="p-1.5 rounded-lg opacity-65 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          {/* 4-Step Guided Workflow */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {WORKFLOW_STEPS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="rounded-xl border app-border app-surface-muted p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono opacity-60">{item.step}</span>
                      <Icon className="w-4 h-4 accent-text" aria-hidden="true" />
                    </div>
                    <h3 className="text-sm font-semibold">{item.title}</h3>
                    <p className="text-xs opacity-75 leading-relaxed">{item.description}</p>
                  </div>
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        if (item.target === 'import') {
                          onTriggerImport();
                        } else {
                          onJumpWorkspace(item.target);
                        }
                      }}
                      className="text-xs font-medium accent-text hover:underline"
                    >
                      {item.actionLabel} →
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Reader Highlights & Keyboard Shortcuts */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t app-border">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider opacity-65 flex items-center gap-1.5">
                <Keyboard className="w-3.5 h-3.5 accent-text" aria-hidden="true" />
                Keyboard Shortcuts
              </h3>
              <div className="divide-y divide-black/5 dark:divide-white/5 border app-border rounded-lg overflow-hidden">
                {SHORTCUTS.map((s) => (
                  <div
                    key={s.keys}
                    className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="opacity-80">{s.description}</span>
                    <kbd className="px-2 py-0.5 font-mono text-[11px] rounded border app-border app-surface-muted whitespace-nowrap shrink-0">
                      {s.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider opacity-65 flex items-center gap-1.5">
                <Highlighter className="w-3.5 h-3.5 accent-text" aria-hidden="true" />
                Reader Power Tools
              </h3>
              <ul className="space-y-2.5 text-xs opacity-80 leading-relaxed">
                <li>
                  <strong className="font-semibold">Select any text</strong> in a PDF or EPUB to highlight in 5 colors, underline, attach a note, translate inline, or listen to pronunciation.
                </li>
                <li>
                  <strong className="font-semibold">Area &amp; Ink tools</strong> let you box diagrams or draw freehand annotations directly over technical pages.
                </li>
                <li>
                  <strong className="font-semibold">Scan Enhance</strong> cleans faded or skewed DjVu/PDF scans with live contrast, brightness, and bleed reduction.
                </li>
                <li>
                  <strong className="font-semibold">Command Palette</strong> (<kbd className="font-mono px-1 py-0.5 rounded border app-border">Ctrl+K</kbd>) opens any book or feature without hunting through menus.
                </li>
              </ul>
            </div>
          </div>
        </div>

        <div className="px-6 py-3 border-t app-border app-surface-muted flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 opacity-70">
            <Command className="w-3.5 h-3.5" aria-hidden="true" />
            Tip: Press Ctrl+K anytime to jump directly to a book or command
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg accent-btn font-medium"
          >
            Got It
          </button>
        </div>
      </div>
    </div>
  );
};
