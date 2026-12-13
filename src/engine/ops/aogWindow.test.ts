// v0.30 (bot seed 2, CS-TWQ AOG six days at Catania) the AOG card acts on a window of 16 legs at most (windowLegs).
// A rival flew those 16; the legs after them that still fell inside the repair stayed on the grounded aircraft as they
// were, and the planner put an empty CTA–MAD before MAD–LGW had landed. Now they wait for the part.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import { flightsOf } from '../core/entities';
import type { Aircraft, Flight, GameState } from '../core/types';
import { acceptOffer } from '../contracts';
import { leased, legsOffer, newGame } from '../contracts/testkit';
import { advanceTo } from '../sim';
import { aogDecision, resolveDecision } from './events';
import { startAog } from './maintenance';
import { windowLegs } from './flights';

/** A Palma round trip, then two Faro rotations a day; the aircraft AOG at Palma for six days at the return. */
function longAog(seed = 21): { g: GameState; ac: Aircraft; ret: Flight } {
  const g = newGame(seed);
  const ac = leased(g);
  const home = g.company.homeBase;
  const t0 = Math.floor(g.now / DAY) * DAY + 3 * DAY;
  const legs: [string, string, number][] = [[home, 'PMI', t0 + 8 * 60], ['PMI', home, t0 + DAY + 12 * 60]];
  for (let d = 2; d < 9; d++) {
    for (const h of [6, 13]) legs.push([home, 'FAO', t0 + d * DAY + h * 60], ['FAO', home, t0 + d * DAY + (h + 2) * 60]);
  }
  const o = legsOffer(g, legs, 150);
  o.broker = undefined;
  const r = acceptOffer(g, o.id, [ac.id]);
  if (!r.ok) throw new Error(r.error);
  const ret = Object.values(g.flights).find((f) => f.contractId === r.data!.contractId && f.from === 'PMI')!;
  advanceTo(g, ret.std - 2, new Set());
  expect(ac.at).toBe('PMI');
  g.decisions.length = 0;
  startAog(g, ac, ret);
  const m = g.maintenance[ac.maintId!];
  m.end = g.now + 6 * DAY;
  g.decisions.length = 0;
  aogDecision(g, ac, ret, m);
  return { g, ac, ret };
}

describe('AOG longer than the card window (v0.30)', () => {
  for (const opt of ['cancel', 'subcharter']) {
    it(`${opt}: the legs past the 16-leg window wait for the part, none left inside the repair`, () => {
      const { g, ac } = longAog();
      const m = g.maintenance[ac.maintId!];
      const win = windowLegs(g, ac, m.at, m.end + 30);
      expect(win.length).toBe(16);
      // Legs past the window that leave before the repair ends: the case the card used to leave alone.
      const past = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled' && !win.includes(f) && f.std < m.end);
      expect(past.length).toBeGreaterThan(0);
      const d = g.decisions.find((x) => x.kind === 'aog')!;
      // The card says what the wait costs those legs.
      expect(d.options.find((o) => o.id === opt)!.chips!.some((c) => /legs? (cancelled|delayed)$/.test(c))).toBe(true);
      expect(resolveDecision(g, d.id, opt).ok).toBe(true);
      advanceTo(g, g.now + 1, new Set());
      const left = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled' || f.status === 'enroute');
      for (const f of left) expect(f.std + f.delay, `${f.no} ${f.from}–${f.to}`).toBeGreaterThanOrEqual(m.end);
      // And nothing planned on the aircraft overlaps (the invariant's ac-plan-overlap).
      const s = left.map((f) => ({ f, a: f.std + f.delay, b: f.sta + f.delay })).sort((x, y) => x.a - y.a);
      for (let i = 1; i < s.length; i++) expect(s[i].a, `${s[i].f.no} before ${s[i - 1].f.no} lands`).toBeGreaterThanOrEqual(s[i - 1].b);
    });
  }
});
