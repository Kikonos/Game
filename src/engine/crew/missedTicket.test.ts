// v0.10.1 BLU511 (player save, 16 Aug 2027): an FO taken off one trip kept the ticket out to her next one, bought from
// where the first trip would have left her (Düsseldorf). She was in Lisbon, so she never boarded it, but the roster still
// read her as landed at the next trip's departure (Antalya): the flight sheet said "Crew legal", the re-roster kept her
// in the seat and the gate, which reads where she really is, held the leg for 34 h of 'Waiting for a rescue crew'.

import { describe, expect, it } from 'vitest';
import { acceptOffer } from '../contracts';
import { leased, dubBase, newGame, run } from '../contracts/testkit';
import { addDeadhead, touchTickets } from '../core/entities';
import { DAY } from '../core/time';
import type { Flight, GameState, Pairing } from '../core/types';
import { problemAt } from '../problems';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import { planCrew } from './check';
import { flightCrewStatus } from './roster';
import { segsOf, touchCrew } from './timeline';

/** A Dublin base (v0.12.1: was Hamburg, whose night ban now trims the third wave; crews fly out from Lisbon on airline tickets); the day before the second tour's ticket out. */
function scenario(): { g: GameState; p: Pairing; fo: string; ticket: Flight; f0: Flight } {
  const g = newGame(21);
  const ac = leased(g);
  // v0.25 r2 60 days: sized on its duty-days the base's sets all ride out on the positioning flight; the second tours
  // fly out on airline tickets (was 30 days, a fourth set's tour from the fifth day).
  const o = dubBase(g, g.now + 3 * DAY, 60);
  o.broker = undefined;
  const r = acceptOffer(g, o.id, [ac.id]);
  if (!r.ok) throw new Error(r.error);
  advanceTo(g, g.contracts[r.data!.contractId].start - DAY, new Set());
  for (let k = 0; k < 50; k++, advanceTo(g, g.now + DAY, new Set())) {
    // The first planned trip whose FO flies out on an airline ticket; she is booked apart from the others (as a crew member
    // added to a set later is), the case of the player's save.
    for (const p of Object.values(g.pairings).sort((a, b) => a.start - b.start)) {
      const d = g.duties[p.dutyIds[0]];
      const fo = p.slots.find((s) => s.role === 'FO')?.crewId;
      const group = d.deadheadIds.map((id) => g.flights[id]).find((t) => t && t.kind === 'deadhead' && t.status === 'scheduled' && t.std > g.now + 60 && fo && t.crewIds.includes(fo)
        // v0.26 a ticket out from home with her at home (the game's draws moved with the payment odds: the first such trip
        // was another).
        && t.from === g.company.homeBase && g.crew[fo].loc === g.company.homeBase);
      if (p.status !== 'planned' || !fo || !group) continue;
      let ticket = group;
      if (group.crewIds.length > 1) {
        group.crewIds = group.crewIds.filter((id) => id !== fo);
        ticket = addDeadhead(g, { crewIds: [fo], from: group.from, to: group.to, std: group.std, sta: group.sta, cost: 0, contractId: group.contractId });
        d.deadheadIds.push(ticket.id);
        touchTickets(g);
        touchCrew(g);
      }
      return { g, p, fo, ticket, f0: g.flights[d.flightIds[0]] };
    }
  }
  throw new Error('no trip with a ticket out');
}

describe('v0.10.1 a ticket out the crew member never boards', () => {
  it('the roster sees a ticket out of an airport the crew member will not be at, and re-plans her before the trip', () => {
    const { g, p, fo, ticket, f0 } = scenario();
    const c = g.crew[fo];
    expect(c.loc).toBe('LIS');
    // The stale ticket: out of Düsseldorf, where a trip she was taken off would have left her.
    ticket.from = 'DUS';
    touchTickets(g);
    touchCrew(g);
    const plan = planCrew(g, c, p, segsOf(g, c, p.id), true);
    expect(plan.level).toBe('illegal');
    expect(plan.issues.map((i) => i.text)).toContain(`At LIS, not DUS for the ticket to ${f0.from}`);
    // Played on: the trip's first leg leaves with everyone really at its departure; no rescue-crew holds.
    run(g, f0.std + 6 * 60);
    expect(f0.status).not.toBe('scheduled');
    expect(f0.delayReason ?? '').not.toMatch(/rescue crew/);
    expect(f0.crewTries ?? 0).toBeLessThanOrEqual(2);
    // She flew out on a ticket from Lisbon, or someone else took the seat.
    if (f0.crewIds.includes(fo)) expect(Object.values(g.flights).some((t) => t.kind === 'deadhead' && t.status === 'done' && t.from === 'LIS' && t.to === f0.from && t.crewIds.includes(fo))).toBe(true);
  });

  it('a save from before the fix (flown ticket still listing her, the gate waiting on her): repaired on load, raised at once, never a rescue-crew loop', () => {
    const { g, p, fo, ticket, f0 } = scenario();
    // Up to the trip's first departure, played normally; then the 0.10 state: she never flew the ticket (still in
    // Lisbon) but it still lists her, and the gate already holds the leg on a decision to wait for her.
    run(g, f0.std - 30);
    expect(ticket.status).toBe('done');
    const c = g.crew[fo];
    c.loc = 'LIS';
    if (!ticket.crewIds.includes(fo)) ticket.crewIds.push(fo);
    expect(p.slots.some((s) => s.crewId === fo)).toBe(true);
    f0.crewHeld = true;
    f0.heldAt = g.now - 60;
    f0.crewDecided = true;
    f0.crewTries = 7;
    // (A save from before the repair ran: v0.27.4 runs it once per save, crew/index.ts.)
    delete g.stats.missedOnLoad;
    const h = deserialize(serialize(g));
    const t2 = h.flights[ticket.id];
    const f = h.flights[f0.id];
    expect(t2.crewIds).not.toContain(fo);
    expect(f.crewDecided).toBeUndefined();
    expect(f.crewTries).toBeUndefined();
    // The flight sheet: illegal, with where she is (not "Crew legal").
    expect(flightCrewStatus(h, f.id).level).toBe('illegal');
    const card = problemAt(h, { kind: 'flight', id: f.id });
    expect(card?.why).toMatch(/^FO .+ is in Lisbon, not Dublin\.$/);
    run(h, f.std + 12 * 60);
    expect(f.delayReason ?? '').not.toMatch(/rescue crew/);
    expect(f.crewTries ?? 0).toBeLessThanOrEqual(2);
    if (f.status === 'enroute' || f.status === 'done') expect(f.crewIds).not.toContain(fo);
  });

  it('at the gate, a crew member not at the departure airport comes off at once (refilled, or the crew-short decision), never a 6-hour push', () => {
    const { g, fo, ticket, f0 } = scenario();
    run(g, f0.std - 30);
    const c = g.crew[fo];
    c.loc = 'LIS';
    if (!ticket.crewIds.includes(fo)) ticket.crewIds.push(fo);
    f0.crewHeld = true;
    f0.heldAt = g.now - 60;
    f0.crewDecided = true;
    f0.crewTries = 1;
    run(g, f0.std + 90);
    // v0.28.1 a weather ATC slot can move the departure itself (the game's draws moved): wait it out, crew are not why.
    if (f0.atd === undefined && f0.std > g.now - 90 && /ATC slot/.test(f0.delayReason ?? '')) run(g, f0.std + 90);
    expect(f0.delayReason ?? '').not.toMatch(/rescue crew/);
    // Off the trip (its duty may be gone too: the player's answer, or its default after the hour, can cancel the legs).
    expect(f0.crewIds).not.toContain(fo);
    const d = f0.dutyId ? g.duties[f0.dutyId] : undefined;
    expect(d ? (g.pairings[d.pairingId]?.slots.some((s) => s.crewId === fo) ?? false) : false).toBe(false);
    // Refilled at the gate and away within the hour, or the player was asked at the gate (the crew-short card).
    const asked = g.decisions.some((x) => x.kind === 'crewShort' && x.ref?.id === f0.id) || g.messages.some((m) => m.ref?.id === f0.id && /Crew short/.test(m.title));
    if (f0.atd !== undefined) expect(f0.atd).toBeLessThan(f0.std + 60);
    else expect(asked).toBe(true);
  });
});
