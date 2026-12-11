// v0.29 the player's UU8040 (Réunion, 9 Aug 2030): a captain between two tours, his next tour leaving from where he
// was just over 3 days ahead, was sent home on a ticket that left two hours after that tour reported. Tours never drop
// a ticket home, so the trip read "João Martins is busy on another trip" until it was cancelled. Now a trip from where
// they are keeps them there unless there is time to go home, have a day there and fly back out rested; when they do
// go home, that trip gets its ticket back out from base.

import { describe, expect, it } from 'vitest';
import { acceptOffer } from '../contracts';
import { leased, legsOffer, newGame } from '../contracts/testkit';
import { addDeadhead } from '../core/entities';
import { DAY } from '../core/time';
import type { CrewMember, Flight, GameState, Pairing } from '../core/types';
import { advanceTo } from '../sim';
import { openDuties } from './check';
import { recheckPairing, sendStrandedHome } from './roster';
import { touchCrew } from './timeline';

const ticketsOf = (g: GameState, id: string): Flight[] =>
  Object.values(g.flights).filter((f) => f.status === 'scheduled' && (f.kind === 'deadhead' ? f.crewIds : f.riders ?? []).includes(id));

/** A LIS–PMI–LIS charter `hours` ahead; one FO's home is moved to Porto, so Lisbon is an outstation where they wait. */
function setup(hours: number): { g: GameState; c: CrewMember; p: Pairing; dep: string } {
  const g = newGame(21);
  const ac = leased(g);
  const t0 = Math.ceil(g.now / DAY) * DAY + 8 * 60;
  const t = t0 + hours * 60;
  const r = acceptOffer(g, legsOffer(g, [['LIS', 'PMI', t], ['PMI', 'LIS', t + 4 * 60]]).id, [ac.id]);
  expect(r.ok).toBe(true);
  advanceTo(g, g.now + 1, new Set());
  const leg = Object.values(g.flights).find((f) => f.contractId === (r.ok ? r.data?.contractId : '') && f.from === 'LIS' && f.to === 'PMI')!;
  const p = g.pairings[g.duties[leg.dutyId ?? '']?.pairingId ?? ''];
  expect(p, 'a crewed trip').toBeDefined();
  const c = g.crew[p.slots.find((s) => s.crewId && g.crew[s.crewId]?.role === 'FO')!.crewId!];
  const dep = g.flights[openDuties(g, p)[0].flightIds[0]].from;
  c.base = 'OPO';
  c.loc = dep;
  c.restUntil = g.now - 60;
  delete c.standby;
  touchCrew(g);
  return { g, c, p, dep };
}

describe('sent home before a trip from where they are (UU8040)', () => {
  it('stay on when the ticket home would leave too late to come back for it', () => {
    const { g, c, p, dep } = setup(4 * 24);
    expect(p.start - g.now).toBeGreaterThan(3 * DAY);
    // Resting until a few hours before it reports (the captain's ticket home waited for his recovery rest).
    c.restUntil = p.start - 3 * 60;
    touchCrew(g);
    sendStrandedHome(g);
    expect(ticketsOf(g, c.id).filter((f) => f.from === dep && f.to === c.base)).toEqual([]);
    expect(p.slots.some((s) => s.crewId === c.id)).toBe(true);
  });

  it('a ticket home already bought that leaves after the trip reports is dropped (an older save)', () => {
    const { g, c, p, dep } = setup(4 * 24);
    const t = addDeadhead(g, { crewIds: [c.id], from: dep, to: c.base, std: p.start + 60, sta: p.start + 120, cost: 0, contractId: null });
    t.why = 'Home after the trip';
    c.restUntil = p.start - 3 * 60;
    touchCrew(g);
    sendStrandedHome(g);
    expect(g.flights[t.id]?.status === 'scheduled' && g.flights[t.id].crewIds.includes(c.id)).toBe(false);
    expect(recheckPairing(g, p).illegal).not.toContain(c.id);
    expect(p.slots.some((s) => s.crewId === c.id)).toBe(true);
  });

  it('go home with a day there, and fly back out to it from base', () => {
    const { g, c, p, dep } = setup(8 * 24);
    sendStrandedHome(g);
    const mine = ticketsOf(g, c.id);
    const home = mine.find((f) => f.from === dep && f.to === c.base);
    expect(home, 'a ticket home').toBeDefined();
    expect(mine.some((f) => f.from === c.base && f.to === dep && f.std > home!.sta && f.sta <= p.start), 'a ticket back out').toBe(true);
    expect(recheckPairing(g, p).illegal).not.toContain(c.id);
  });
});
