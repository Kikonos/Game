// v0.27.7 dark only: whatever an old settings file holds, the game shows the dark look.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { settingsFrom } from './store';
import { applyTheme, resolveTheme, THEME_COLOR } from './theme';

describe('Dark only (v0.27.7)', () => {
  it('a stored Light or System choice loads as dark', () => {
    expect(settingsFrom({ theme: 'light' }).theme).toBe('dark');
    expect(settingsFrom({ theme: 'system' }).theme).toBe('dark');
    expect(settingsFrom({}).theme).toBe('dark');
    expect(resolveTheme('light')).toBe('dark');
    expect(applyTheme('light')).toBe('dark');
    expect(THEME_COLOR.dark).toBe('#070b14');
  });

  it('no light rules are left in the style sheets, and the page paints dark from the start', () => {
    const css = readFileSync(new URL('../styles/theme.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/data-theme='light'/);
    expect(css).toMatch(/--bg: #070b14/);
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(html).not.toMatch(/light/);
  });
});
