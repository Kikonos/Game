// v0.7.1 the reach timeline bar (UPDATE-0.7.1.md §5): now, must-land-by, report, departure and the earliest arrival
// on one horizontal bar, the gap drawn in red, labels in UTC and local alternating above and below. Static.

import { useLayoutEffect, useRef } from 'react';
import type { ReachSpec } from '../../engine/problems/types';
import { legText, reachLayout, reachTone, reachVerdict, tickTimes, type BarTick } from './problemLogic';

/** Space between two labels of one row (px). */
const FIT_GAP = 8;

/**
 * Lays one row of labels out in pixels once they are drawn: each sits on its tick where it can, is pushed along when it
 * would touch its neighbour and is kept inside the bar. The percent layout (problemLogic alternate) guesses the label
 * widths and a dated label ('16 Sep 30 23:00 UTC') is wider than the guess (Crew Control: 'Must land by' ran into
 * 'Departs'). A row that cannot fit at all gets the small type (.tight).
 */
function fitRow(row: HTMLElement) {
  const W = row.clientWidth;
  if (!W) return;
  row.classList.remove('tight');
  const labs = [...row.querySelectorAll<HTMLElement>(':scope > .rb-lab')];
  if (!labs.length) return;
  const place = () => {
    const items = labs.map((el) => ({ el, x: (Number(el.dataset.x) / 100) * W, w: el.offsetWidth, l: 0 })).sort((a, b) => a.x - b.x);
    for (const it of items) it.l = Math.max(0, Math.min(W - it.w, it.x - it.w / 2));
    for (let i = 1; i < items.length; i++) items[i].l = Math.max(items[i].l, items[i - 1].l + items[i - 1].w + FIT_GAP);
    for (let i = items.length - 1; i >= 0; i--) {
      const lim = i === items.length - 1 ? W : items[i + 1].l - FIT_GAP;
      items[i].l = Math.max(0, Math.min(items[i].l, lim - items[i].w));
    }
    for (const it of items) {
      it.el.style.left = `${it.l}px`;
      it.el.style.transform = 'none';
      it.el.style.alignItems = it.x <= it.l + it.w * 0.2 ? 'flex-start' : it.x >= it.l + it.w * 0.8 ? 'flex-end' : 'center';
    }
    return items.reduce((n, it) => n + it.w, 0) + FIT_GAP * (items.length - 1) <= W;
  };
  if (!place()) {
    row.classList.add('tight');
    place();
  }
}

/** A ref for a row of .rb-lab labels (each with data-x, its tick 0–100) that fits them after every render and resize. */
export function useFitLabels() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    fitRow(row);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => fitRow(row));
    ro.observe(row);
    return () => ro.disconnect();
  });
  return ref;
}

export function BarTicks({ ticks, airport, side, now }: { ticks: BarTick[]; airport: string; side: 'above' | 'below'; /** v0.12.1 dates on labels off this day */ now?: number }) {
  const ref = useFitLabels();
  return (
    <div ref={ref} className={`rb-labels ${side}`}>
      {ticks.filter((t) => t.side === side).map((t) => {
        const [utc, local] = tickTimes(t.t, airport, now);
        const lx = t.lx ?? t.x;
        const edge = lx < 8 ? 'left' : lx > 92 ? 'right' : '';
        return (
          <div key={t.key} className={`rb-lab ${edge} ${t.tone ?? ''}`} style={{ left: `${lx}%` }} data-x={t.x}>
            <b>{t.label}</b>
            <span className="num">{utc}</span>
            <span className="num dim">{local}</span>
          </div>
        );
      })}
    </div>
  );
}

export function ReachBar({ spec, limited }: { spec: ReachSpec; /** the day after the ride would run too long (the card's WHY) */ limited?: boolean }) {
  const lay = reachLayout(spec);
  return (
    <div className="reach" role="img" aria-label={reachVerdict(spec, limited)}>
      <BarTicks ticks={lay.ticks} airport={spec.to} side="above" now={spec.now} />
      <div className="rb-track">
        {lay.gap && <span className="rb-gap" style={{ left: `${lay.gap.x0}%`, width: `${lay.gap.x1 - lay.gap.x0}%` }} />}
        {lay.ticks.map((t) => <span key={t.key} className={`rb-tick ${t.tone ?? ''}`} style={{ left: `${t.x}%` }} />)}
      </div>
      <BarTicks ticks={lay.ticks} airport={spec.to} side="below" now={spec.now} />
      <div className={`rb-verdict small ${reachTone(spec, limited)}`}>{reachVerdict(spec, limited)}</div>
      {spec.legs.length > 0 && <div className="tiny dim">{spec.legs.map((l) => legText(l, spec.now)).join(' · ')}</div>}
    </div>
  );
}
