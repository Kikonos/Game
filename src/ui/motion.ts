// v0.27.9 motion, after Apple: things glide in on a soft spring curve and leave a little faster than they came.
// A closing dialog, panel or log is unmounted at once by React; ghostOut leaves a frozen copy in its place that plays
// the exit (styles/acmi/v0279motion.css .ghost-out) and removes itself. Pure UI: the engine never sees it.

/** How long an exit plays (keep in step with v0279motion.css). */
export const EXIT_MS = 280;

const reduced = (): boolean => {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

/** Plays `kind`'s exit on a copy of `el` (nothing in tests, with reduced motion, or when `el` is missing). */
export function ghostOut(el: Element | null | undefined, kind: 'modal' | 'panel' | 'log' | 'fold'): void {
  if (!el || typeof document === 'undefined' || reduced()) return;
  const host = el.parentElement;
  if (!host || !(el instanceof HTMLElement)) return;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const g = el.cloneNode(true) as HTMLElement;
  g.classList.add('ghost-out', `ghost-${kind}`);
  g.setAttribute('aria-hidden', 'true');
  g.removeAttribute('id');
  g.inert = true;
  const fixed = getComputedStyle(el).position === 'fixed';
  if (!fixed) {
    // Lifted out of its layout at the same place on screen.
    Object.assign(g.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', right: 'auto', bottom: 'auto', zIndex: '90' });
  }
  host.appendChild(g);
  let done = false;
  const drop = () => {
    if (done) return;
    done = true;
    g.remove();
  };
  g.addEventListener('animationend', (e) => { if (e.target === g) drop(); });
  setTimeout(drop, EXIT_MS + 160);
}

/** The topmost open dialog (a centred card, a phone sheet, or the phone's full-screen log). */
export function topDialog(): Element | null {
  if (typeof document === 'undefined') return null;
  const all = document.querySelectorAll('.modal-backdrop:not(.ghost-out), .oplog-full:not(.ghost-out)');
  return all.length ? all[all.length - 1] : null;
}

