// v0.30.7 (Chevron bug report of 23 Dec 2026): extra crew only up to the crew seats; southern summer time (a 05:30
// Sydney report read as 04:30 got the night limit); a deployment tour's crew acclimatise from when they arrived.

import { describe, expect, it } from 'vitest';
import { crewInPaxSeats } from '../core/perf';
import { fromUTC, localOffset } from '../core/time';
import type { Pairing } from '../core/types';
import { demoFlights } from '../dev';
import { advanceTo } from '../sim';
import { fixtureGame } from './fixtures';
import { assignCrew } from './rosterActions';
import { tripStartOf } from './timeline';

describe('v0.30.7 crew fixes', () => {
  it('southern summer time: Sydney and Auckland one hour ahead in January, Brisbane and Perth not', () => {
    expect(localOffset('SYD', fromUTC(2031, 1, 1)) / 60).toBe(11);
    expect(localOffset('SYD', fromUTC(2030, 7, 1)) / 60).toBe(10);
    expect(localOffset('SYD', fromUTC(2030, 10, 5, 15)) / 60).toBe(10);
    expect(localOffset('SYD', fromUTC(2030, 10, 5, 17)) / 60).toBe(11);
    expect(localOffset('MEL', fromUTC(2031, 4, 5, 17)) / 60).toBe(10);
    expect(localOffset('AKL', fromUTC(2031, 1, 1)) / 60).toBe(13);
    expect(localOffset('AKL', fromUTC(2030, 6, 1)) / 60).toBe(12);
    expect(localOffset('BNE', fromUTC(2031, 1, 1)) / 60).toBe(10);
    expect(localOffset('PER', fromUTC(2031, 1, 1)) / 60).toBe(8);
    expect(localOffset('LIS', fromUTC(2030, 7, 1)) / 60).toBe(1);
  });

  it('a tour pairing counts from when its crew arrived; a base trip from its own start', () => {
    const g = fixtureGame(5);
    const ids = Object.keys(g.crew).slice(0, 2);
    for (const id of ids) g.crew[id].awaySince = g.now - 10 * 1440;
    g.crew[ids[1]].awaySince = g.now - 7 * 1440;
    const p = { start: g.now, slots: ids.map((id) => ({ role: g.crew[id].role, crewId: id })) } as unknown as Pairing;
    expect(tripStartOf(g, p)).toBe(g.now);
    p.tour = { set: 0, from: g.now - 20 * 1440, to: g.now + 9 * 1440 };
    expect(tripStartOf(g, p)).toBe(g.now - 7 * 1440);
    g.crew[ids[0]].awaySince = null;
    expect(tripStartOf(g, p)).toBe(g.now);
  });

  it('extra cabin crew stop at the crew seats', () => {
    const g = fixtureGame(5);
    demoFlights(g, undefined, 4, 'revenue');
    advanceTo(g, g.now + 60);
    const d = Object.values(g.duties).filter((x) => x.report > g.now + 6 * 60).sort((a, b) => a.report - b.report)[0];
    const p = g.pairings[d.pairingId];
    const typeId = g.fleet[p.aircraftId!].typeId;
    const free = Object.values(g.crew).filter((c) => (c.role === 'CC' || c.role === 'PUR') && !p.slots.some((s) => s.crewId === c.id));
    let refused = '';
    for (const c of free) {
      const r = assignCrew(g, d.id, c.id, 'CC', { force: true });
      if (!r.ok && /seat left/.test(r.error ?? '')) { refused = r.error!; break; }
    }
    expect(refused).toMatch(/^No crew seat left on the .+: every one is taken$/);
    expect(crewInPaxSeats(typeId, p.slots.map((s) => s.role))).toBe(0);
  });
});
