// v0.29.1 (player's KQ2000, Nairobi, 5 Sep 2030): a first officer sent on the command course in the middle of a tour
// left the trip 28 h later one first officer short. The alarm named a colleague's day off and stopped there: it never
// said the course was the cause, nor what to do. Now the trip carries the late change (Flight.crewLost 'course') and a
// day off nobody can be asked to work ends with the way out (delay or sub-charter).

import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { blockMinutes } from '../core/perf';
import { DAY, monthKey } from '../core/time';
import { dayIndex } from './dayPlan';
import type { GameState } from '../core/types';
import { crewShortCard, lateChangeNote } from './control';
import { buildDuties } from './duties';
import { everyTypeOnAoc, fixtureContract, fixtureGame } from './fixtures';
import { trainCrew } from './hr';
import { autoRoster, flightCrewStatus } from './roster';
import { touchCrew } from './timeline';

const H = 60;

/**
 * A DUS–FNC trip `out` days out, crewed by the roster; every other pilot on leave (`other`: one of those first
 * officers). Courses round: a course now waits for a trip under way or reporting within a day, so the course here is
 * booked before a trip two days out (the rare path that still re-crews a trip).
 */
function trip(out = 2): { g: GameState; flightId: string; fo: string; other: string } {
  const g = everyTypeOnAoc(fixtureGame(5));
  const ac = Object.values(g.fleet)[0];
  ac.at = 'DUS';
  const std = Math.floor(g.now / DAY) * DAY + out * DAY + 17 * H;
  const b = blockMinutes(ac.typeId, 'DUS', 'FNC');
  const k = fixtureContract(g, { pattern: { kind: 'legs', legs: [] }, aircraftIds: [ac.id], start: std - out * DAY, end: std + 2 * DAY, product: { kind: 'charter', price: 120_000, depositPct: 0.3, balanceDaysBefore: 7, fuelEscalation: false }, penalties: { cancelScale: [], perDelay: 2_500, perCancelledLeg: 15_000 } });
  const f = addFlight(g, { no: 'AW816', aircraftId: ac.id, contractId: k.id, kind: 'revenue', from: 'DUS', to: 'FNC', std, sta: std + b, pax: 170 });
  addFlight(g, { no: 'AW817', aircraftId: ac.id, contractId: k.id, kind: 'revenue', from: 'FNC', to: 'DUS', std: std + b + 50, sta: std + 2 * b + 50, pax: 160 });
  buildDuties(g, ac.id, g.now, g.now + 8 * DAY);
  autoRoster(g);
  const slots = g.pairings[g.duties[f.dutyId!].pairingId].slots;
  const fo = slots.find((s) => s.role === 'FO' && s.crewId)!.crewId!;
  const aboard = new Set(slots.map((s) => s.crewId));
  const off = Object.values(g.crew).filter((c) => (c.role === 'CPT' || c.role === 'FO') && !aboard.has(c.id));
  for (const c of off) {
    c.blocks = [{ from: g.now - DAY, to: g.now + 20 * DAY, why: 'leave' }];
    c.status = 'leave';
  }
  g.crew[fo].totalHours = 6_000;
  touchCrew(g);
  return { g, flightId: f.id, fo, other: off.find((c) => c.role === 'FO')!.id };
}

describe('a trip left short by a course', () => {
  it('reads as a late change: who went on which course, and when', () => {
    const { g, flightId, fo } = trip();
    expect(flightCrewStatus(g, flightId, { live: false }).level).not.toBe('missing');
    const r = trainCrew(g, fo, 'command', g.crew[fo].ratings[0]);
    expect(r.ok).toBe(true);
    const f = g.flights[flightId];
    expect(flightCrewStatus(g, flightId, { live: false }).level).toBe('missing');
    expect(f.crewLost).toMatchObject({ crewId: fo, why: 'course', t: g.now });
    const c = g.crew[fo];
    expect(lateChangeNote(g, f)).toMatch(new RegExp(`^Late change: ${c.first} ${c.last} went on the command course on .+\\. $`));
  });

  it('a day off nobody can be asked to work ends with the way out', () => {
    const { g, flightId, fo, other } = trip();
    trainCrew(g, fo, 'command', g.crew[fo].ratings[0]);
    // The other first officer is home on a day off that day, and already worked one this month (the player's save read
    // "cannot be asked to work it: they already worked a day off this month." and stopped there).
    const o = g.crew[other];
    o.blocks = [];
    o.status = 'available';
    const day = dayIndex(o.base, g.flights[flightId].std);
    o.off = Array.from({ length: 41 }, (_, i) => day - 20 + i);
    o.boughtOff = [monthKey(g.now)];
    touchCrew(g);
    const why = crewShortCard(g, flightId)?.why ?? '';
    expect(why).toMatch(/is on a day off .+: none of them can be asked to work it \(once a month each, and never below the legal days off\)\. Delay or sub-charter it in Crew Control\.$/);
  });
});
