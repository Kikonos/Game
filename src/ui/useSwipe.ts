// v0.30.9 a horizontal swipe on touch (pointer events): left or right past 60 px, mostly sideways, under 700 ms.
// Mouse drags and vertical scrolls are left alone.

import { useEffect, useRef, type RefObject } from 'react';

export const SWIPE = { minX: 60, maxRatio: 0.6, maxMs: 700 };

/** Which way a gesture went, or null (pure). */
export function swipeDir(dx: number, dy: number, ms: number): 'left' | 'right' | null {
  if (ms > SWIPE.maxMs || Math.abs(dx) < SWIPE.minX || Math.abs(dy) > Math.abs(dx) * SWIPE.maxRatio) return null;
  return dx < 0 ? 'left' : 'right';
}

export function useSwipe(ref: RefObject<HTMLElement | null>, onSwipe: (dir: 'left' | 'right') => void): void {
  const cb = useRef(onSwipe);
  cb.current = onSwipe;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let start: { x: number; y: number; t: number } | null = null;
    const down = (e: PointerEvent) => { start = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY, t: e.timeStamp }; };
    const up = (e: PointerEvent) => {
      if (!start) return;
      const d = swipeDir(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t);
      start = null;
      if (d) cb.current(d);
    };
    const cancel = () => { start = null; };
    el.addEventListener('pointerdown', down, { passive: true });
    el.addEventListener('pointerup', up, { passive: true });
    el.addEventListener('pointercancel', cancel, { passive: true });
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
    };
  }, [ref]);
}
