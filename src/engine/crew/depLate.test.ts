// v0.27.3 the player, save "Chevron" 8 Dec 2028: "I keep getting crew alarms for this Jetstar contract why?" The
// Melbourne capacity lease (30 Nov 2028 to 3 Jul 2029) had its crew base start at the aircraft's leg home on 3 Jul 2029:
// no duty of the programme joined a tour, each flew as a trip from Lisbon, and four rotations were sub-chartered. The
// deployment now starts at its first duty with work, and the losses come back once (crew/depRefund.ts).

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { deserialize } from '../save';
import { fromUTC } from '../core/time';
import { autoRosterPlan } from './roster';
import { depLosses, lateDeployments, rampEnd, refundLateDeployments } from './depRefund';
import { pushMessage } from '../core/messages';
import { DAY } from '../core/time';

describe('a base deployment never starts at its contract end (v0.27.3, Jetstar at Melbourne)', () => {
  const g = deserialize(fixture('v0273-jetstar-mel'));
  const dep = () => Object.values(g.deployments).find((d) => d.contractId === 'k3075')!;

  it('the sub-charters and days off it cost are given back on load, once', () => {
    expect(g.stats.depRefund?.money).toBe(328_926);
    expect(g.messages.filter((m) => /^Refund: crew planning error, Jetstar/.test(m.title))).toHaveLength(1);
    expect(depLosses(g, new Set(g.stats.depRefund!.paid))).toEqual([]);
  });

  it('the next roster run starts the base at its first open duty, and the programme joins tours', () => {
    expect(dep().start).toBe(fromUTC(2029, 7, 3));
    autoRosterPlan(g, { aircraftIds: [dep().aircraftId] });
    expect(dep().start).toBe(fromUTC(2028, 12, 15));
    const tours = Object.values(g.pairings).filter((p) => p.deploymentId === dep().id && p.tour && p.tour.from < fromUTC(2029, 1, 1));
    expect(tours.length).toBeGreaterThanOrEqual(3);
    // Still the error's window (its losses until 15 Dec come back as they come), no other deployment.
    expect(lateDeployments(g).map((x) => x.dep.id)).toEqual([dep().id]);
  });

  it('v0.27.4 the ramp-up until the first crew change comes back too, in one payment at its end', () => {
    const d = dep();
    const end = rampEnd(g, d);
    expect(end).toBeGreaterThan(d.start);
    expect(end).toBeLessThanOrEqual(d.start + 42 * DAY);
    const no = Object.values(g.flights).find((f) => f.contractId === d.contractId && f.aircraftId === d.aircraftId && f.kind === 'revenue' && f.std > d.start + 2 * DAY && f.std < end)!.no;
    const before = g.stats.depRefund!.money;
    g.now = d.start + 3 * DAY;
    pushMessage(g, { cue: null, tone: 'info', cat: 'crew', title: `Test Pilot works the day off on Tue 19 Dec 2028 for ${no} (+$2.5K)`, body: 'Paid at twice a day\'s pay once they report.' });
    expect(refundLateDeployments(g)).toBe(0);
    g.now = end;
    expect(refundLateDeployments(g)).toBe(2_500);
    expect(refundLateDeployments(g)).toBe(0);
    expect(g.stats.depRefund!.money).toBe(before + 2_500);
    expect(g.messages.find((m) => /^Refund: crew planning error, Jetstar/.test(m.title) && /first crew change/.test(m.body))).toBeTruthy();
  });
});
