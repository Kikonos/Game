// Rotations round (Nov 2026), bot seed 1: a change undone by atomic() put back a ticket it had deleted, but the deadhead
// index had already dropped its id, so the crew read as holding no ticket home until a reload. The roster kept their
// tour's ticket out from Nantes and the day planner put a hotel standby there while they were home in Lisbon (and a
// game played on in memory no longer matched the same game saved and loaded).

import { describe, expect, it } from 'vitest';
import { newGame } from '../contracts/testkit';
import { addDeadhead, deadheadFlights, markFlightsChanged, pendingFlightChanges, takeFlightChanges } from '../core/entities';
import { demoFlights } from '../dev';
import { cancelLegs } from '../ops/flights';
import { settle } from '../sim';
import { autoRoster } from '.';
import { fixtureGame } from './fixtures';
import { DAY } from '../core/time';
import { atomic } from './atomic';
import { crewIx, touchCrew } from './timeline';

describe('atomic() undo and the ticket index', () => {
  it('a ticket deleted inside an undone change is a ticket again afterwards', () => {
    const g = newGame(21);
    const c = Object.values(g.crew).find((x) => x.status === 'available')!;
    const f = addDeadhead(g, { crewIds: [c.id], from: 'NTE', to: c.base, std: g.now + DAY, sta: g.now + DAY + 115, cost: 0 });
    touchCrew(g);
    expect((crewIx(g).tickets.get(c.id) ?? []).map((x) => x.id)).toContain(f.id);
    atomic(g, 'test', () => false, () => {
      delete g.flights[f.id];
      deadheadFlights(g); // the index notices it is gone
      return false;
    }, () => true);
    expect(g.flights[f.id]).toBeDefined();
    touchCrew(g);
    expect(deadheadFlights(g).map((x) => x.id)).toContain(f.id);
    expect((crewIx(g).tickets.get(c.id) ?? []).map((x) => x.id)).toContain(f.id);
  });
});

// v0.27 (MLA routes study, AWL641 MLA–EVN–ISB): the player's Delay cancelled the trip's legs (over the late cap), then
// a refused crew fix (atomic, put back) ran the roster sync on the live game and took the change marks with it. The
// state came back without them: the trip stayed rostered, its duty 'released' at Islamabad and five crew in Malta
// flew home from there on the trip's ticket (teleport ×5).
describe('atomic() undo keeps the flight change marks', () => {
  it('a mark pending before an undone change is pending after it', () => {
    const g = fixtureGame(5);
    const acId = Object.keys(g.fleet)[0];
    takeFlightChanges(g);
    markFlightsChanged(g, acId, g.now + 90);
    atomic(g, 'test', () => false, () => {
      expect(takeFlightChanges(g).get(acId)).toBe(g.now + 90);
      return false;
    }, () => true);
    expect(pendingFlightChanges(g).get(acId)).toBe(g.now + 90);
  });

  it("a trip whose legs were cancelled leaves the roster at the next settle, though a refused fix ran the sync in between", () => {
    const g = fixtureGame(5);
    demoFlights(g, undefined, 6, 'revenue');
    autoRoster(g);
    settle(g);
    const p = Object.values(g.pairings).find((x) => x.status === 'planned' && x.start > g.now + DAY && x.slots.every((s) => s.crewId))!;
    expect(p).toBeDefined();
    const legs = p.dutyIds.flatMap((id) => g.duties[id].flightIds).map((id) => g.flights[id]);
    cancelLegs(g, legs, 'Crew shortage', 0);
    // A fix the roster then refuses: the sync runs inside it and the state is put back.
    atomic(g, 'test', () => false, () => {
      settle(g);
      expect(g.pairings[p.id]).toBeUndefined();
      return false;
    }, () => true);
    expect(g.pairings[p.id]).toBeDefined();
    settle(g);
    expect(g.pairings[p.id]).toBeUndefined();
  });
});
