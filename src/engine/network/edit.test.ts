// v0.26 the route edit sheet (edit.ts): the draft and everything worked out from it never change the game; Confirm
// equals applying each change by hand; the quote is what Confirm costs; the forecast is deterministic; save and load,
// and an older save (no v0.25 fields) still edits.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { createGame } from '../newGame';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import {
  applyRouteEdit, devLaunchRoute, editBlock, editCalibration, editChanges, editDraft, editHints, forecastRouteEdit, quoteRouteEdit, routeEditable,
  setFareLevel, setMarketing, setOverbook, setSeries, setTanker, type RouteEdit,
} from '.';

const newGame = (seed = 3) => createGame({ name: 'Atlântica Wings', code: 'AW', livery: { primary: '#0b1f4d', secondary: '#f5c451', tail: 'sweep' }, base: 'LIS', seed });
const biggest = (g: GameState) => Object.values(g.fleet).sort((a, b) => b.cabin.total - a.cabin.total)[0];
const run = (g: GameState, days: number) => {
  const end = g.now + days * DAY;
  while (g.now < end) advanceTo(g, Math.min(end, g.now + DAY), new Set());
};
const stateOf = (g: GameState) => JSON.parse(serialize(g)).state;
const copy = (g: GameState) => deserialize(serialize(g));

/** A route flying two months (closed months to calibrate on, bookings ahead). */
let cached: string | null = null;
function setup(): { g: GameState; id: string } {
  if (!cached) {
    const g = newGame(21);
    devLaunchRoute(g, 'LIS-OXB', biggest(g).id);
    run(g, 75);
    cached = serialize(g);
  }
  const g = deserialize(cached);
  const id = Object.keys(g.network!.routes)[0];
  return { g, id };
}

/** A draft with a day added, an hour later, fares and marketing up, overbooking flipped, tankering on. */
function bigDraft(g: GameState, id: string): RouteEdit {
  const d = editDraft(g, id)!;
  const s = d.series[0];
  let add = 0;
  while (s.days & (1 << add)) add++;
  return { ...d, series: [{ ...s, days: s.days | (1 << add), out: s.out + 60 }], fares: 'high', marketing: 'high', overbook: !d.overbook, tanker: true };
}

describe('v0.26 route edit sheet', () => {
  it('a flying route is editable; the draft starts as the route stands (no changes)', () => {
    const { g, id } = setup();
    const r = g.network!.routes[id];
    expect(routeEditable(r)).toBe(true);
    const d = editDraft(g, id)!;
    expect(d.series).toEqual(r.series);
    expect(editChanges(g, id, d)).toEqual([]);
    expect(editBlock(g, id, d)).toBeNull();
    expect(applyRouteEdit(g, id, d)).toBe('Nothing to change.');
  });

  it('the draft, its quote, forecast, calibration and hints never change the game', () => {
    const { g, id } = setup();
    const before = stateOf(g);
    const d = bigDraft(g, id);
    editChanges(g, id, d);
    editBlock(g, id, d);
    quoteRouteEdit(g, id, d);
    const cal = editCalibration(g, id);
    forecastRouteEdit(g, id, d, cal);
    editHints(g, id, d, cal);
    quoteRouteEdit(g, id, { ...d, sale: true });
    expect(stateOf(g)).toEqual(before);
  });

  it('Confirm equals applying each change by hand, and the quote is what it costs', () => {
    const { g, id } = setup();
    const d = bigDraft(g, id);
    expect(editChanges(g, id, d).map((c) => c.key.replace(/^.*:/, ''))).toEqual(expect.arrayContaining(['days', 'out', 'fares', 'marketing', 'overbook', 'tanker']));
    const a = copy(g);
    const b = copy(g);
    const q = quoteRouteEdit(a, id, d);
    expect(q.ok).toBe(true);
    const cash0 = a.company.cash;
    expect(applyRouteEdit(a, id, d)).toBeNull();
    // By hand: the timetable, then each sales and cost setting.
    expect(setSeries(b, id, d.series[0])).toBeNull();
    setFareLevel(b, id, d.fares);
    setOverbook(b, id, d.overbook);
    setMarketing(b, id, d.marketing);
    setTanker(b, id, d.tanker);
    const ra = a.network!.routes[id];
    const rb = b.network!.routes[id];
    expect(ra.series).toEqual(rb.series);
    expect(ra.fares).toEqual(rb.fares);
    expect(ra.marketing).toBe(rb.marketing);
    expect(ra.tanker).toBe(rb.tanker);
    expect(ra.rotations).toEqual(rb.rotations);
    expect(ra.reputation).toBe(rb.reputation);
    expect(a.company.cash).toBe(b.company.cash);
    expect(a.finance.current.lines).toEqual(b.finance.current.lines);
    expect(Object.keys(a.flights).sort()).toEqual(Object.keys(b.flights).sort());
    // The quote's money is the confirm's (cost through the statement, refunds in cash).
    expect(Math.round(cash0 - a.company.cash)).toBe(q.cost + q.refunds);
    // One Inbox note sums it up.
    const note = a.messages.find((m) => m.title.endsWith('route changed'));
    expect(note?.ref).toEqual({ kind: 'route', id });
  });

  it('a refused draft changes nothing (all or nothing)', () => {
    const { g, id } = setup();
    const before = stateOf(g);
    const d = editDraft(g, id)!;
    const bad = { ...d, fares: 'high' as const, series: [{ ...d.series[0], days: 0 }] };
    expect(editBlock(g, id, bad)).toBe('Pick at least one day.');
    expect(applyRouteEdit(g, id, bad)).toBe('Pick at least one day.');
    expect(quoteRouteEdit(g, id, bad).ok).toBe(false);
    const other = Object.values(g.fleet).find((x) => x.typeId !== d.series[0].typeId);
    if (other) expect(editBlock(g, id, { ...d, series: [{ ...d.series[0], tail: other.id }] })).toMatch(/not a/);
    expect(stateOf(g)).toEqual(before);
  });

  it('the forecast is deterministic, calibrated on the flown months, and its months add up', () => {
    const { g, id } = setup();
    const d = bigDraft(g, id);
    const cal = editCalibration(g, id);
    expect(cal.months).toBeGreaterThan(0);
    expect(cal.lfActual).not.toBeNull();
    // The calibrated model matches the flown load.
    expect(Math.abs((cal.lfModel ?? 0) - (cal.lfActual ?? 0))).toBeLessThan(0.03);
    const f1 = forecastRouteEdit(g, id, d, cal)!;
    const f2 = forecastRouteEdit(copy(g), id, d)!;
    expect(f2).toEqual(f1);
    expect(f1.keys.length).toBeGreaterThanOrEqual(12);
    expect(f1.keys.length).toBeLessThanOrEqual(13);
    for (const side of [f1.now, f1.after]) {
      expect(side.months).toHaveLength(f1.keys.length);
      expect(Math.abs(side.months.reduce((a, v) => a + v, 0) - side.result)).toBeLessThanOrEqual(12);
      expect(side.lf).toBeGreaterThan(0);
      expect(side.lf).toBeLessThanOrEqual(1);
    }
    // One more day a week: more rotations, block hours and aircraft time.
    expect(f1.after.rotations).toBeGreaterThan(f1.now.rotations);
    expect(f1.after.bh).toBeGreaterThan(f1.now.bh);
    expect(f1.after.acShare).toBeGreaterThan(f1.now.acShare);
    // Unchanged draft: both sides the same.
    const same = forecastRouteEdit(g, id, editDraft(g, id)!, cal)!;
    expect(same.after).toEqual(same.now);
  });

  it('hints are valid drafts whose forecast gains what they say', () => {
    const { g, id } = setup();
    const d = editDraft(g, id)!;
    const cal = editCalibration(g, id);
    const hints = editHints(g, id, d, cal);
    expect(hints.length).toBeLessThanOrEqual(3);
    expect(editHints(g, id, d, cal)).toEqual(hints);
    const base = forecastRouteEdit(g, id, d, cal)!.after.result;
    for (const h of hints) {
      expect(h.gain).toBeGreaterThan(0);
      expect(editBlock(g, id, h.edit)).toBeNull();
      expect(forecastRouteEdit(g, id, h.edit, cal)!.after.result - base).toBe(h.gain);
    }
  });

  it('save and load after a confirm; an older save (no v0.25 fields) still edits', () => {
    const { g, id } = setup();
    const d = bigDraft(g, id);
    expect(applyRouteEdit(g, id, d)).toBeNull();
    const back = copy(g);
    expect(back.network!.routes[id].series).toEqual(g.network!.routes[id].series);
    expect(back.network!.routes[id].fares).toEqual(g.network!.routes[id].fares);
    run(back, 3);
    // An older save: no study base, no case at Go, no per-sector passengers or per-aircraft hours.
    const raw = JSON.parse(serialize(setup().g));
    for (const r of Object.values(raw.state.network.routes) as Record<string, unknown>[]) {
      delete r.caseAt;
      delete (r.study as Record<string, unknown> | undefined)?.base;
      for (const p of Object.values(r.pnl as Record<string, Record<string, unknown>>)) { delete p.paxSec; delete p.acBh; }
    }
    const old = deserialize(JSON.stringify(raw));
    const od = editDraft(old, id)!;
    expect(od).not.toBeNull();
    expect(forecastRouteEdit(old, id, bigDraft(old, id))).not.toBeNull();
    expect(applyRouteEdit(old, id, bigDraft(old, id))).toBeNull();
  });
});
