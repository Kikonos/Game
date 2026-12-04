// v0.27.2 the player (bmx88nc3j55xw): "An easier way to bulk train captains in category C airports." airportQualPlan
// lists every captain not yet qualified or booked, each with a free simulator day; bookAirportQuals books the chosen ones
// in one go, through the ledger, with one Inbox note.

import { describe, expect, it } from 'vitest';
import { CAT_C_QUAL } from '../../data/catC';
import { newGame } from '../contracts/testkit';
import { airportQualPlan, bookAirportQuals } from './hr';

describe('bulk Category C airport training (v0.27.2)', () => {
  it('lists the captains, books them all, then lists nobody', () => {
    const g = newGame(3);
    const rows = airportQualPlan(g, 'FNC');
    const caps = Object.values(g.crew).filter((c) => c.role === 'CPT' && !c.notice);
    expect(rows.length).toBe(caps.length);
    expect(rows.every((r) => g.crew[r.crewId].role === 'CPT')).toBe(true);
    const ready = rows.filter((r) => r.day !== null);
    expect(ready.length).toBeGreaterThan(1);
    const cash = g.company.cash;
    const msgs = g.messages.length;
    const r = bookAirportQuals(g, 'FNC', ready.map((x) => x.crewId));
    expect(r.ok).toBe(true);
    const booked = g.training.filter((t) => t.kind === 'airport' && t.airport === 'FNC');
    expect(booked.length).toBe(ready.length);
    for (const x of ready) expect(booked.find((t) => t.crewId === x.crewId)?.start).toBe(x.day);
    expect(cash - g.company.cash).toBeLessThanOrEqual(ready.length * CAT_C_QUAL.cost);
    expect(g.messages.length).toBe(msgs + 1);
    expect(airportQualPlan(g, 'FNC').filter((x) => x.day !== null)).toHaveLength(0);
    expect(bookAirportQuals(g, 'FNC', ready.map((x) => x.crewId)).ok).toBe(false);
  });

  it('books only the ticked captains, and nothing for a normal airport', () => {
    const g = newGame(3);
    const ready = airportQualPlan(g, 'INN').filter((r) => r.day !== null);
    expect(bookAirportQuals(g, 'INN', [ready[0].crewId]).ok).toBe(true);
    expect(g.training.filter((t) => t.kind === 'airport' && t.airport === 'INN').map((t) => t.crewId)).toEqual([ready[0].crewId]);
    expect(airportQualPlan(g, 'LIS')).toEqual([]);
  });

  it('a family keeps only the captains rated on it', () => {
    const g = newGame(3);
    const fam = Object.values(g.crew).find((c) => c.role === 'CPT')!.ratings[0];
    expect(airportQualPlan(g, 'FNC', fam).every((r) => g.crew[r.crewId].ratings.includes(fam))).toBe(true);
  });
});
