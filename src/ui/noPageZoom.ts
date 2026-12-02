/**
 * v0.26 the player (iPad home-screen app): "I accidentally double or triple pressed and the game zoomed and like this
 * lock the zoom". The UI is a fixed-layout game with its own UI size (Settings), so the page itself never zooms:
 * - the viewport meta says maximum-scale=1, user-scalable=no (index.html; Android, Chromium, older iOS);
 * - html/body/#root are touch-action: manipulation (app.css), which iOS 13+ reads as "no double-tap zoom";
 * - Safari's pinch (gesturestart) is cancelled outside the map, and two-finger moves outside the map are too;
 * - a quick second tap on something that is not a control (text, a panel) is cancelled, as old iOS still zooms there;
 * - if the page is zoomed anyway (an old version, a system gesture), it is set back to 1 at load and after the fingers lift.
 * The maps (flat and globe) keep their own pinch, double tap and two-finger tap: they use pointer events on a
 * touch-action: none surface, and this module leaves touches that start on them alone.
 */

/** Surfaces that handle their own pinch / double tap. */
export const OWN_GESTURES = '.worldmap.interactive, .globe-stage, [data-own-gestures]';
/** Things a quick second tap must still reach (their click). */
const CONTROLS = 'button, a, input, select, textarea, label, summary, [role="button"], [role="tab"], [role="option"], [role="checkbox"], [role="switch"], [contenteditable]';
/** Two taps closer than this (ms) and this far apart (px) are a double tap. */
export const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 30;

export const VIEWPORT = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';

const ownsGesture = (t: EventTarget | null): boolean => t instanceof Element && !!t.closest(OWN_GESTURES);

/** Whether a tap ending at `t` (ms) at (x, y) is the second of a double tap after `last` and lands off any control. */
export function isStrayDoubleTap(last: { t: number; x: number; y: number } | null, t: number, x: number, y: number): boolean {
  if (!last) return false;
  return t - last.t < DOUBLE_TAP_MS && Math.hypot(x - last.x, y - last.y) < DOUBLE_TAP_PX;
}

/** The page's pinch-zoom (1: none). */
export const pageScale = (win: Window = window): number => win.visualViewport?.scale ?? 1;

/** Set a zoomed page back to scale 1: Safari and Chromium re-apply the viewport meta when its content changes. */
export function resetPageZoom(doc: Document = document, win: Window = window): boolean {
  if (pageScale(win) <= 1.01) return false;
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return false;
  meta.content = VIEWPORT.replace('initial-scale=1', 'initial-scale=1, minimum-scale=1');
  win.setTimeout(() => (meta.content = VIEWPORT), 60);
  win.scrollTo(0, 0);
  return true;
}

export function installNoPageZoom(doc: Document = document, win: Window = window): () => void {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta && meta.content !== VIEWPORT) meta.content = VIEWPORT;

  // Safari's own pinch events: the map's listener (on the map element) zooms the map; anywhere else nothing happens.
  const onGesture = (e: Event) => {
    if (!ownsGesture(e.target)) e.preventDefault();
  };
  // Two fingers moving outside the map: no page pinch.
  const onTouchMove = (e: TouchEvent) => {
    if (e.touches.length > 1 && !ownsGesture(e.target) && e.cancelable) e.preventDefault();
  };
  let last: { t: number; x: number; y: number } | null = null;
  const onTouchEnd = (e: TouchEvent) => {
    const tch = e.changedTouches[0];
    if (!tch || e.touches.length > 0) return;
    const now = e.timeStamp || performance.now();
    const target = e.target instanceof Element ? e.target : null;
    const stray = isStrayDoubleTap(last, now, tch.clientX, tch.clientY);
    last = { t: now, x: tch.clientX, y: tch.clientY };
    if (!stray || !target || ownsGesture(target) || target.closest(CONTROLS)) return;
    last = null;
    if (e.cancelable) e.preventDefault();
  };
  // Zoomed anyway: back to 1 once the fingers are up (never mid-gesture, never while typing).
  let timer = 0;
  const settle = () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      const a = doc.activeElement;
      if (a instanceof HTMLElement && a.matches('input, textarea, select, [contenteditable]')) return;
      resetPageZoom(doc, win);
    }, 400);
  };
  const vv = win.visualViewport;
  doc.addEventListener('gesturestart', onGesture, { passive: false });
  doc.addEventListener('gesturechange', onGesture, { passive: false });
  doc.addEventListener('touchmove', onTouchMove, { passive: false });
  doc.addEventListener('touchend', onTouchEnd, { passive: false });
  doc.addEventListener('touchend', settle, { passive: true });
  vv?.addEventListener('resize', settle);
  // Already zoomed when the app opens (a home-screen app keeps its zoom between launches).
  resetPageZoom(doc, win);
  win.addEventListener('pageshow', () => resetPageZoom(doc, win));
  return () => {
    doc.removeEventListener('gesturestart', onGesture);
    doc.removeEventListener('gesturechange', onGesture);
    doc.removeEventListener('touchmove', onTouchMove);
    doc.removeEventListener('touchend', onTouchEnd);
    doc.removeEventListener('touchend', settle);
    vv?.removeEventListener('resize', settle);
    win.clearTimeout(timer);
  };
}
