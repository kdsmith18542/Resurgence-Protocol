'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import Brand from './Brand';
import Icon from './Icon';
import ThemeSwitcher from './ThemeSwitcher';
import WalletControls from './WalletControls';
import { NavItem, PROTOCOL_NAV, USE_NAV, isActive } from './nav';

/**
 * The frame around every page. Both themes share it; the stylesheet decides which menu
 * shows (see "App shell" in globals.css):
 *   - Ledger: side menu on wide screens
 *   - Night ledger: links in the top bar with a Protocol menu
 *   - Phones, either theme: top bar plus a tab bar along the bottom
 */
export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <SideMenu pathname={pathname} />
      <div className="shell-content min-h-screen">
        <TopBar pathname={pathname} />
        <PreviewBanner />
        <main id="main" className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
      <BottomTabs pathname={pathname} />
    </>
  );
}

function SideLink({ item, pathname }: { item: NavItem; pathname: string | null }) {
  const active = isActive(pathname, item.href);
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors ${
        active ? 'bg-accent-950 font-semibold text-accent-300' : 'text-body hover:bg-inset hover:text-ink'
      }`}
    >
      <Icon name={item.icon} className="h-4 w-4 shrink-0 opacity-80" />
      {item.label}
    </Link>
  );
}

function SideMenu({ pathname }: { pathname: string | null }) {
  return (
    <aside
      className="shell-side fixed inset-y-0 left-0 z-30 w-[var(--sidebar-width)] flex-col border-r border-line bg-surface"
      aria-label="Main menu"
    >
      <div className="flex h-16 items-center px-5">
        <Brand />
      </div>
      <nav className="flex-1 overflow-y-auto px-3 pb-6">
        <p className="eyebrow px-2.5 pb-1.5 pt-3">Use</p>
        <div className="space-y-0.5">
          {USE_NAV.map((item) => (
            <SideLink key={item.href} item={item} pathname={pathname} />
          ))}
        </div>
        <p className="eyebrow px-2.5 pb-1.5 pt-6">Protocol</p>
        <div className="space-y-0.5">
          {PROTOCOL_NAV.map((item) => (
            <SideLink key={item.href} item={item} pathname={pathname} />
          ))}
        </div>
      </nav>
      <p className="border-t border-line px-5 py-4 text-xs leading-relaxed text-muted">
        Rewards are paid in RESURGE, which has no market price yet.
      </p>
    </aside>
  );
}

function TopLink({ item, pathname }: { item: NavItem; pathname: string | null }) {
  const active = isActive(pathname, item.href);
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={`relative flex h-16 items-center px-1 text-sm transition-colors ${
        active
          ? 'font-semibold text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent-500'
          : 'text-body hover:text-ink'
      }`}
    >
      {item.short ?? item.label}
    </Link>
  );
}

function ProtocolMenu({ pathname }: { pathname: string | null }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const active = PROTOCOL_NAV.some((item) => isActive(pathname, item.href));

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex h-16 items-center gap-1 px-1 text-sm ${active ? 'font-semibold text-ink' : 'text-body hover:text-ink'}`}
      >
        Protocol
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor" aria-hidden="true">
          <path d="M5.5 7.5 10 12l4.5-4.5" stroke="currentColor" strokeWidth="1.5" fill="none" />
        </svg>
      </button>
      {open && (
        <div role="menu" className="card absolute left-0 top-14 z-50 w-60 p-1.5">
          {PROTOCOL_NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              role="menuitem"
              className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm hover:bg-inset ${
                isActive(pathname, item.href) ? 'bg-inset font-medium text-ink' : 'text-body'
              }`}
            >
              <Icon name={item.icon} className="h-4 w-4 opacity-80" />
              {item.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function TopBar({ pathname }: { pathname: string | null }) {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-surface/95">
      <div className="mx-auto flex h-16 w-full items-center gap-6 px-4 sm:px-6 lg:px-8">
        <Brand className="shell-brand-top" />
        <nav className="shell-top-links items-center gap-6" aria-label="Main menu">
          {USE_NAV.map((item) => (
            <TopLink key={item.href} item={item} pathname={pathname} />
          ))}
          <ProtocolMenu pathname={pathname} />
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <ThemeSwitcher />
          <WalletControls />
        </div>
      </div>
    </header>
  );
}

/**
 * Says plainly what visitors are looking at. Hidden only when a deployment sets
 * NEXT_PUBLIC_SHOW_PREVIEW_BANNER=false, which should wait for mainnet and an audit.
 */
function PreviewBanner() {
  if (process.env.NEXT_PUBLIC_SHOW_PREVIEW_BANNER === 'false') return null;
  return (
    <div className="border-b border-caution-800 bg-caution-950 px-4 py-2 text-center text-sm text-caution-200 sm:px-6">
      <strong className="font-semibold">Testnet preview.</strong> Tokens here have no value, and the contracts are not
      audited yet.
    </div>
  );
}

function BottomTabs({ pathname }: { pathname: string | null }) {
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => setMoreOpen(false), [pathname]);
  const moreActive = PROTOCOL_NAV.some((item) => isActive(pathname, item.href));

  return (
    <>
      {moreOpen && (
        <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setMoreOpen(false)}>
          <nav
            aria-label="Protocol"
            className="card absolute inset-x-3 bottom-20 p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="eyebrow px-2.5 pb-1.5 pt-1">Protocol</p>
            {PROTOCOL_NAV.map((item) => (
              <SideLink key={item.href} item={item} pathname={pathname} />
            ))}
          </nav>
        </div>
      )}
      <nav
        aria-label="Main menu"
        className="shell-bottom-tabs fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
      >
        {USE_NAV.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${
                active ? 'font-semibold text-accent-400' : 'text-muted'
              }`}
            >
              <Icon name={item.icon} />
              {item.short ?? item.label}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          className={`flex flex-col items-center gap-0.5 py-2 text-[11px] ${
            moreActive || moreOpen ? 'font-semibold text-accent-400' : 'text-muted'
          }`}
        >
          <Icon name="more" />
          More
        </button>
      </nav>
    </>
  );
}
