// v0.27.4 crew travel together where it costs nothing: a ticket out to a far station takes a departure our crew already
// hold seats on, up to 12 h before its own and still landing rested. Not a rule: with no such seat it is the plan's own.
import { describe, expect, it } from 'vitest';
import { isDeparture } from '../ops/commercial';
import { addDeadhead, addFlight } from '../core/entities';
import { blockMinutes } from '../core/perf';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { buildDuties } from './duties';
import { addCrew, fixtureGame } from './fixtures';
import { dhBlock, JOIN_EARLY, outTicket } from './timeline';

function far() {
  const g = fixtureGame();
  const acId = Object.keys(g.fleet)[0];
  const ac = g.fleet[acId];
  ac.at = 'RUH';
  const std = Math.floor(g.now / DAY) * DAY + 4 * DAY + 9 * 60;
  const b = blockMinutes(ac.typeId, 'RUH', 'JED');
  addFlight(g, { no: 'T1', aircraftId: acId, contractId: null, kind: 'revenue', from: 'RUH', to: 'JED', std, sta: std + b });
  addFlight(g, { no: 'T2', aircraftId: acId, contractId: null, kind: 'revenue', from: 'JED', to: 'RUH', std: std + b + 50, sta: std + 2 * b + 50 });
  const d = buildDuties(g, acId, g.now, g.now + 6 * DAY)[0];
  const crew = addCrew(g, { CPT: 2, FO: 2, PUR: 1, CC: 3 });
  return { g, d, p: g.pairings[d.pairingId], crew };
}

/** A booked seat for `ids` on the LIS–RUH departure at std. */
function held(g: GameState, std: number, ids: string[]): void {
  const blk = dhBlock('LIS', 'RUH');
  addDeadhead(g, { crewIds: ids, from: 'LIS', to: 'RUH', std, sta: std + blk, cost: 0 });
}

/** The latest LIS–RUH departure in [lo, hi), or null. */
function depBetween(lo: number, hi: number): number | null {
  for (let t = Math.floor((hi - 1) / 60) * 60; t >= lo; t -= 60) if (isDeparture('LIS', 'RUH', t)) return t;
  return null;
}

describe('crew tickets out join a group', () => {
  it('takes a departure our crew already hold when it is a few hours earlier and still rests', () => {
    const { g, d, p, crew } = far();
    const own = outTicket(g, p, d, 'LIS').plan.std;
    const earlier = depBetween(own - JOIN_EARLY, own);
    expect(earlier).not.toBeNull();
    held(g, earlier!, [crew[2], crew[3]]);
    const o = outTicket(g, p, d, 'LIS');
    expect(o.why).toBeNull();
    expect(o.plan.std).toBe(earlier!);
  });
  it('keeps its own seat when the group leaves too early, or when no one holds a seat', () => {
    const { g, d, p, crew } = far();
    const own = outTicket(g, p, d, 'LIS').plan.std;
    const tooEarly = depBetween(own - 2 * DAY, own - JOIN_EARLY - 60);
    if (tooEarly !== null) held(g, tooEarly, [crew[2], crew[3]]);
    expect(outTicket(g, p, d, 'LIS').plan.std).toBe(own);
  });
});
