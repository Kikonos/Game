// Debug round (Dec 2026). Two ways crew sat inside a rest or a standby the planner no longer saw:
// - bot seed 6 --base=PRG: a ticket home SAW–PRG at 08:00 booked at midnight as Chiara Costa's hotel standby 00:00–12:00
//   began (seed 4 --routes: a ticket LIS–BCN at 15:00 booked at 07:10 inside Diogo Oliveira's 05:00–15:00 home standby).
//   fitStandby only looked at windows still to come: the running one stayed uncalled with the ticket inside it.
// - bot seed 7 --policy=3,80,6: 6E5001 DOH–DEL, the ride home straight on after Catarina Sousa's duty, was held at the
//   gate and moved 14 h later; she rode it 8:20 after the duty was logged off, 11:10 being due.

import { describe, expect, it } from 'vitest';
import { addDeadhead, addFlight, ownFlightNo } from '../core/entities';
import { DAY, dayStart } from '../core/time';
import type { CrewMember, GameState } from '../core/types';
import { addAircraft, newGame } from '../contracts/testkit';
import { fitStandby } from './dayPlan';
import { settleRides } from './roster';
import { noteRiders, touchCrew } from './timeline';

const H = 60;

function idle(g: GameState, at?: string): CrewMember {
  const c = Object.values(g.crew).find((x) => x.role === 'CC' && x.status === 'available')!;
  if (at) {
    c.loc = at;
    c.awaySince = g.now - DAY;
  }
  c.restUntil = g.now - 60;
  delete c.standby;
  touchCrew(g);
  return c;
}

describe('work given inside a standby window already under way', () => {
  it('is a call-out from it (hotel standby at the station, ticket home later in the window)', () => {
    const g = newGame(21);
    const c = idle(g, 'MAD');
    const from = g.now - 30;
    c.standby = [{ from, to: from + 12 * H, kind: 'hotel', at: 'MAD' }];
    addDeadhead(g, { crewIds: [c.id], from: 'MAD', to: c.base, std: g.now + 8 * H, sta: g.now + 9 * H + 10, cost: 0 });
    touchCrew(g);
    fitStandby(g, [c.id]);
    const w = (c.standby ?? []).find((x) => x.from === from);
    expect(w, 'the running window stays on record').toBeDefined();
    expect(w!.calledAt).toBe(g.now);
  });

  it('a home standby is called for a ticket out leaving before its end', () => {
    const g = newGame(21);
    const c = idle(g);
    const from = g.now - 2 * H;
    c.standby = [{ from, to: from + 10 * H }];
    addDeadhead(g, { crewIds: [c.id], from: c.base, to: 'BCN', std: from + 10 * H, sta: from + 11 * H + 45, cost: 0 });
    touchCrew(g);
    fitStandby(g, [c.id]);
    expect(c.standby?.find((x) => x.from === from)?.calledAt).toBe(g.now);
  });

  it('a window with no work in it or its rest stays uncalled', () => {
    const g = newGame(21);
    const c = idle(g);
    const from = g.now - 2 * H;
    c.standby = [{ from, to: from + 10 * H }];
    addDeadhead(g, { crewIds: [c.id], from: c.base, to: 'BCN', std: from + 2 * DAY, sta: from + 2 * DAY + 105, cost: 0 });
    touchCrew(g);
    fitStandby(g, [c.id]);
    expect(c.standby?.find((x) => x.from === from)?.calledAt).toBeUndefined();
  });
});

describe('a ride on our own flight leaving inside its riders\' rest', () => {
  function ride(g: GameState, std: number) {
    const ac = addAircraft(g, 'a320ceo');
    return addFlight(g, { no: ownFlightNo(g), aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'MAD', to: 'LIS', std, sta: std + 80, pax: 120 });
  }

  it('resting riders off duty come off it and are re-planned', () => {
    const g = newGame(21);
    const c = idle(g, 'MAD');
    const f = ride(g, dayStart(g.now) + DAY + 19 * H);
    c.status = 'resting';
    c.restUntil = f.std + 4 * H;
    f.riders = [c.id];
    noteRiders(g, f);
    touchCrew(g);
    settleRides(g);
    expect(f.riders ?? []).not.toContain(c.id);
  });

  it('riders rested by then keep their seat', () => {
    const g = newGame(21);
    const c = idle(g, 'MAD');
    const f = ride(g, dayStart(g.now) + DAY + 19 * H);
    c.restUntil = f.std - 2 * H;
    f.riders = [c.id];
    noteRiders(g, f);
    touchCrew(g);
    settleRides(g);
    expect(f.riders ?? []).toContain(c.id);
  });
});
