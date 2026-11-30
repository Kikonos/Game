// v0.26 the player (iPad): a double or triple tap zoomed the page and it stayed zoomed. The page never zooms; a zoomed
// page is set back to 1; the map keeps its own gestures.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VIEWPORT, isStrayDoubleTap, resetPageZoom } from './noPageZoom';

function fakePage(scale: number) {
  const meta = { content: 'width=device-width, initial-scale=1.0, viewport-fit=cover' };
  const timers: (() => void)[] = [];
  let scrolled = false;
  const doc = { querySelector: () => meta } as unknown as Document;
  const win = {
    visualViewport: { scale },
    setTimeout: (fn: () => void) => (timers.push(fn), 1),
    scrollTo: () => (scrolled = true),
  } as unknown as Window;
  return { meta, doc, win, timers, scrolled: () => scrolled };
}

describe('no page zoom', () => {
  it('index.html never lets the page zoom', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain(`content="${VIEWPORT}"`);
    expect(VIEWPORT).toContain('maximum-scale=1');
    expect(VIEWPORT).toContain('user-scalable=no');
    expect(readFileSync('src/styles/app.css', 'utf8')).toMatch(/html, body, #root \{ touch-action: manipulation; \}/);
  });

  it('a quick second tap near the first is a double tap; a slow or distant one is not', () => {
    expect(isStrayDoubleTap(null, 100, 0, 0)).toBe(false);
    expect(isStrayDoubleTap({ t: 0, x: 10, y: 10 }, 200, 14, 12)).toBe(true);
    expect(isStrayDoubleTap({ t: 0, x: 10, y: 10 }, 500, 10, 10)).toBe(false);
    expect(isStrayDoubleTap({ t: 0, x: 10, y: 10 }, 200, 200, 10)).toBe(false);
  });

  it('a zoomed page is set back to 1; an unzoomed one is left alone', () => {
    const z = fakePage(2.4);
    expect(resetPageZoom(z.doc, z.win)).toBe(true);
    expect(z.meta.content).toContain('minimum-scale=1');
    expect(z.scrolled()).toBe(true);
    z.timers.forEach((f) => f());
    expect(z.meta.content).toBe(VIEWPORT);
    const n = fakePage(1);
    expect(resetPageZoom(n.doc, n.win)).toBe(false);
    expect(n.meta.content).not.toBe(VIEWPORT);
  });
});
