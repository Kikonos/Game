// v0.11 colour themes; v0.27.7 dark only (the player: "remove light mode altogether"). Puts data-theme on <html>,
// sets color-scheme and the PWA theme-color. Every colour, including the map, charts and SVG drawn from script,
// comes from the CSS tokens in styles/theme.css.

/** v0.27.7 settings saved before keep their old value; it always shows dark. */
export type ThemePref = 'light' | 'dark' | 'system';
export type Theme = 'dark';

/** The PWA status-bar / browser chrome colour (the page background). */
export const THEME_COLOR: Record<Theme, string> = { dark: '#070b14' };

/** The theme a choice shows now: always dark. */
export function resolveTheme(_pref?: ThemePref): Theme {
  return 'dark';
}

/** The theme on screen. */
export const activeTheme = (): Theme => 'dark';

/** Applies the dark look to the document. */
export function applyTheme(_pref?: ThemePref, _onChange?: () => void): Theme {
  try {
    const root = document.documentElement;
    root.dataset.theme = 'dark';
    root.style.colorScheme = 'dark';
    root.style.background = THEME_COLOR.dark;
    for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) m.content = THEME_COLOR.dark;
    const sb = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (sb) sb.content = 'black';
  } catch {
    // no DOM (tests)
  }
  return 'dark';
}
