import React, {useEffect, useMemo, useRef, useState} from 'react';
import {BookOpen, Command, CornerDownLeft, Layers, Search, Sparkles, X} from 'lucide-react';
import type {CommandPaletteItem} from '../utils/desktopShellLogic';
import {filterCommandPaletteItems} from '../utils/desktopShellLogic';

interface CommandPaletteModalProps {
  open: boolean;
  items: CommandPaletteItem[];
  onClose: () => void;
  onSelect: (item: CommandPaletteItem) => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  open,
  items,
  onClose,
  onSelect,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(
    () => filterCommandPaletteItems(items, query, 20),
    [items, query],
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0,
      );
      return;
    }
    if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      onSelect(filtered[activeIndex]);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-start justify-center pt-[12vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleKeyDown}
        className="w-full max-w-xl rounded-xl border app-border app-surface shadow-2xl overflow-hidden flex flex-col max-h-[70vh]"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b app-border">
          <Search className="w-4 h-4 opacity-55 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command, workspace, or book title..."
            aria-label="Search commands and documents"
            className="flex-1 bg-transparent text-sm focus:outline-none placeholder:opacity-50"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded-md opacity-60 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto py-1.5 divide-y divide-black/5 dark:divide-white/5">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs opacity-65">
              No matching commands or documents for "{query}".
            </div>
          ) : (
            filtered.map((item, idx) => {
              const selected = idx === activeIndex;
              const Icon =
                item.category === 'Document'
                  ? BookOpen
                  : item.category === 'Workspace'
                    ? Layers
                    : Sparkles;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => onSelect(item)}
                  className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                    selected ? 'accent-soft' : 'hover:bg-black/5 dark:hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${selected ? 'accent-text' : 'opacity-60'}`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{item.title}</p>
                      <p className="text-xs opacity-65 truncate">{item.subtitle}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] opacity-55">{item.category}</span>
                    {item.shortcut ? (
                      <kbd className="px-1.5 py-0.5 text-[11px] font-mono rounded border app-border app-surface-muted opacity-85">
                        {item.shortcut}
                      </kbd>
                    ) : selected ? (
                      <CornerDownLeft className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t app-border app-surface-muted flex items-center justify-between text-[11px] opacity-70">
          <span className="flex items-center gap-1.5">
            <Command className="w-3 h-3" aria-hidden="true" />
            Use ↑ ↓ to navigate, Enter to run, Esc to close
          </span>
          <span className="tabular-nums">{filtered.length} shown</span>
        </div>
      </div>
    </div>
  );
};
