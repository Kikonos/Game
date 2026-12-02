// v0.27 a set member added later (a spare joining a tour, a seat filled again) got a ticket of their own on the same
// departure the rest of the set flew home on: two bookings, one flight (bot seed 21: set 4 at Copenhagen, three crew on
// each of two bookings of the same flight to Lisbon; 14 such pairs in 200 days). A ticket of a duty that ends up on the
// departure another of its tickets takes (re-timed to the timetable, moved onto the last duty) now joins that booking.

import { describe, expect, it } from 'vitest';
import { acceptOffer } from '../contracts';
import { legsOffer, newGame } from '../contracts/testkit';
import { addDeadhead } from '../core/entities';
import { DAY } from '../core/time';
import { nextDeparture } from '../ops/commercial';
import { advanceTo } from '../sim';
import { retimeToTimetable } from './roster';
import { touchCrew } from './timeline';

describe('one booking per departure', () => {
  it('two tickets of one duty re-timed onto one departure become one booking, crew and cost summed', () => {
    const g = newGame();
    const [a1] = Object.values(g.fleet);
    const t0 = Math.ceil(g.now / DAY) * DAY + 5 * DAY;
    const r = acceptOffer(g, legsOffer(g, [['LIS', 'LHR', t0 + 8 * 60], ['LHR', 'LIS', t0 + 12 * 60]]).id, [a1.id]);
    expect(r.ok).toBe(true);
    advanceTo(g, g.now + 1, new Set());
    const f0 = Object.values(g.flights).find((f) => f.contractId === (r.ok ? r.data!.contractId : '') && f.kind === 'revenue' && f.dutyId)!;
    const d = g.duties[f0.dutyId!];
    const crew = g.pairings[d.pairingId].slots.map((s) => s.crewId).filter((x): x is string => !!x);
    expect(crew.length).toBeGreaterThanOrEqual(4);
    // Two bookings LIS–MAD a few minutes apart, neither on the timetable, both moving to the next departure.
    const dep = nextDeparture('LIS', 'MAD', t0 + 2 * DAY + 9 * 60)!;
    expect(dep).not.toBeNull();
    const a = addDeadhead(g, { crewIds: crew.slice(0, 3), from: 'LIS', to: 'MAD', std: dep + 3, sta: dep + 83, cost: 300 });
    const b = addDeadhead(g, { crewIds: crew.slice(3), from: 'LIS', to: 'MAD', std: dep + 7, sta: dep + 87, cost: 100 * (crew.length - 3) });
    d.deadheadIds.push(a.id, b.id);
    touchCrew(g);
    const ids = new Set(crew);
    retimeToTimetable(g);
    const left = d.deadheadIds.map((id) => g.flights[id]).filter((f) => !!f && f.kind === 'deadhead' && f.to === 'MAD');
    expect(left).toHaveLength(1);
    expect(new Set(left[0].crewIds)).toEqual(ids);
    expect(left[0].std).toBe(nextDeparture('LIS', 'MAD', dep + 3));
    expect(left[0].cost).toBe(300 + 100 * (crew.length - 3));
    // The other booking is gone from the game, not left as a stray ticket.
    expect(g.flights[a.id] && g.flights[b.id]).toBeFalsy();
  });

  it('bookings on different departures stay apart', () => {
    const g = newGame();
    const [a1] = Object.values(g.fleet);
    const t0 = Math.ceil(g.now / DAY) * DAY + 5 * DAY;
    const r = acceptOffer(g, legsOffer(g, [['LIS', 'LHR', t0 + 8 * 60], ['LHR', 'LIS', t0 + 12 * 60]]).id, [a1.id]);
    advanceTo(g, g.now + 1, new Set());
    const f0 = Object.values(g.flights).find((f) => f.contractId === (r.ok ? r.data!.contractId : '') && f.kind === 'revenue' && f.dutyId)!;
    const d = g.duties[f0.dutyId!];
    const crew = g.pairings[d.pairingId].slots.map((s) => s.crewId).filter((x): x is string => !!x);
    const d1 = nextDeparture('LIS', 'MAD', t0 + 2 * DAY + 6 * 60)!;
    const d2 = nextDeparture('LIS', 'MAD', d1 + 1)!;
    const a = addDeadhead(g, { crewIds: crew.slice(0, 2), from: 'LIS', to: 'MAD', std: d1, sta: d1 + 80, cost: 200 });
    const b = addDeadhead(g, { crewIds: crew.slice(2), from: 'LIS', to: 'MAD', std: d2, sta: d2 + 80, cost: 200 });
    d.deadheadIds.push(a.id, b.id);
    touchCrew(g);
    retimeToTimetable(g);
    expect(g.flights[a.id]).toBeTruthy();
    expect(g.flights[b.id]).toBeTruthy();
  });
});
