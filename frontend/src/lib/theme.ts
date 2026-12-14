/**
 * Visitors can switch between the two site themes. Each theme brings its own menu:
 *   - ledger: light pages, side menu (default)
 *   - night: dark pages, top menu
 * "system" follows the device's light or dark setting.
 */
export type ThemeName = 'ledger' | 'night';
export type ThemeChoice = ThemeName | 'system';

export const THEME_STORAGE_KEY = 'resurgence-theme';
export const DEFAULT_THEME: ThemeName = 'ledger';

export const THEME_OPTIONS: { value: ThemeChoice; label: string; hint: string }[] = [
  { value: 'ledger', label: 'Ledger', hint: 'Light, side menu' },
  { value: 'night', label: 'Night ledger', hint: 'Dark, top menu' },
  { value: 'system', label: 'Match my device', hint: 'Follows light or dark mode' },
];

export function layoutFor(theme: ThemeName): 'side' | 'top' {
  return theme === 'night' ? 'top' : 'side';
}

export function resolveTheme(choice: ThemeChoice): ThemeName {
  if (choice === 'system') {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'night';
    }
    return 'ledger';
  }
  return choice === 'night' ? 'night' : 'ledger';
}

export function readChoice(): ThemeChoice {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'ledger' || saved === 'night' || saved === 'system') return saved;
  } catch {
    // Storage can be blocked (private mode, strict settings); fall back to the default.
  }
  return DEFAULT_THEME;
}

export function applyTheme(choice: ThemeChoice) {
  const theme = resolveTheme(choice);
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.layout = layoutFor(theme);
}

export function saveChoice(choice: ThemeChoice) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Not fatal: the theme still applies for this visit.
  }
  applyTheme(choice);
}

/**
 * Runs inline in <head> before the first paint, so a returning visitor never sees the
 * wrong theme flash. Keep it self-contained: it cannot import anything.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)};var c=localStorage.getItem(k)||${JSON.stringify(DEFAULT_THEME)};var t=c==='system'?(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'night':'ledger'):c;if(t!=='night')t='ledger';var d=document.documentElement;d.setAttribute('data-theme',t);d.setAttribute('data-layout',t==='night'?'top':'side');}catch(e){}})();`;
