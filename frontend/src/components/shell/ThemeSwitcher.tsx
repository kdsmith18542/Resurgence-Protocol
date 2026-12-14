'use client';
import { useEffect, useRef, useState } from 'react';
import { THEME_OPTIONS, ThemeChoice, applyTheme, readChoice, saveChoice } from '@/lib/theme';

/**
 * Lets the visitor pick Ledger (light, side menu), Night ledger (dark, top menu) or
 * match their device. The choice is kept in this browser only.
 */
export default function ThemeSwitcher({ align = 'right' }: { align?: 'left' | 'right' }) {
  const [choice, setChoice] = useState<ThemeChoice>('ledger');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setChoice(readChoice());
  }, []);

  // Follow the device while "Match my device" is chosen.
  useEffect(() => {
    if (choice !== 'system' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [choice]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (value: ThemeChoice) => {
    setChoice(value);
    saveChoice(value);
    setOpen(false);
  };

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Change theme"
        className="btn btn-secondary px-2.5"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
        </svg>
        <span className="hidden xl:inline">Theme</span>
      </button>
      {open && (
        <div
          role="menu"
          className={`card absolute z-50 mt-2 w-60 p-1.5 ${align === 'right' ? 'right-0' : 'left-0'}`}
        >
          {THEME_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="menuitemradio"
              aria-checked={choice === opt.value}
              onClick={() => pick(opt.value)}
              className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-inset ${
                choice === opt.value ? 'bg-inset' : ''
              }`}
            >
              <span
                className={`mt-1 h-3 w-3 shrink-0 rounded-full border ${
                  choice === opt.value ? 'border-accent-600 bg-accent-600' : 'border-line'
                }`}
                aria-hidden="true"
              />
              <span>
                <span className="block text-sm font-medium text-ink">{opt.label}</span>
                <span className="block text-xs text-muted">{opt.hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
