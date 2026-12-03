// v0.27 F37020 JED–PFO 10 Aug 2028 (the Chevron save played on 30 days; v26-crew judged the alarm WRONG): captain
// Gustavo Castro sat in Brussels between two tours there, his way out to the second (TB4062, 26 Aug) a ticket booked
// from Lisbon on 25 Aug. The trip from Jeddah sent him back to the Brussels station (the second tour's period had begun on
// 10 Aug), which left that ticket leaving from where he was not: refused, "due in Lisbon for their ticket out to TB4062
// on 26 Aug". A legal way home existed: Jeddah–Lisbon on 11 Aug, two weeks before the ticket. Pinned: the trip now takes
// him home (where his ticket out leaves), and the roster seats him.
// Fixture: the alarm's snapshot (9 Aug 2028 08:27), inbox emptied.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import type { GameState } from '../core/types';
import { fixture } from '../fixtures/compatKit';
import { deserialize } from '../save';
import { planCrew } from './check';
import { flightCrewStatus } from './index';
import { emptyResult, fillAll } from './roster';
import { segsOf } from './timeline';

/** As the alarm saw it (this version's once-on-load repairs off, as scripts/crewcheck.ts reads a snapshot). */
function load(): GameState {
  const data = JSON.parse(fixture('v026-f37020')) as { state: GameState };
  data.state.stats.sideTripRedo = true;
  data.state.stats.perCrewRedo = true;
  data.state.stats.planRefund ??= 0;
  return deserialize(JSON.stringify(data));
}

describe('F37020: the way home is where the ticket out leaves', () => {
  it('plans Gustavo Castro home to Lisbon after the Jeddah trip, and the roster seats him', () => {
    const g = load();
    const f = Object.values(g.flights).find((x) => x.no === 'F37020' && x.from === 'JED' && x.status === 'scheduled' && x.std > g.now && x.std < g.now + 2 * 1440)!;
    expect(f).toBeTruthy();
    const p = g.pairings[g.duties[f.dutyId!].pairingId];
    const c = Object.values(g.crew).find((x) => x.first === 'Gustavo' && x.last === 'Castro')!;
    expect(c.loc).toBe('BRU');
    const plan = planCrew(g, c, p, segsOf(g, c), false, BAL.rosterSlack);
    expect(plan.issues.filter((i) => i.level === 'illegal')).toEqual([]);
    // (Only his published day off of 9 Aug stands in the way: the roster buys it back, Settings › automatically.)
    expect(plan.issues.map((i) => i.code)).toEqual(['daysOff']);
    expect(plan.home).toMatchObject({ from: 'JED', to: 'LIS' });
    expect(plan.backTo).toBeUndefined();
    expect(flightCrewStatus(g, f.id, { live: false }).level).toBe('missing');
    fillAll(g, [p], emptyResult());
    expect(f.crewIds).toContain(c.id);
    expect(['legal', 'tight']).toContain(flightCrewStatus(g, f.id, { live: false }).level);
  });
});
