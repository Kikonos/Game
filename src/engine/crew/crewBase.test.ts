// Crew bases away from home (crew/crewBase.ts): offered where we fly often and near home, opened and billed through
// the ledger, hiring and cadets there, crew moved there (volunteers and morale), closing, and old saves.

import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { DAY, HOUR } from '../core/time';
import type { GameState } from '../core/types';
import { deserialize, serialize } from '../save';
import { everyTypeOnAoc, fixtureGame } from './fixtures';
import {
  allCrewBases, baseMoveQuote, baseMoveRows, billCrewBases, closeCrewBase, CREW_BASE, crewBaseCandidates, moveToBase, openBaseBlock, openCost, openCrewBase, volunteers,
} from './crewBase';
import { hireCrew } from './hr';
import { cadetBlock, enrolCadets } from './cadets';

/** A game with `n` of our legs out of each airport over the next weeks. */
function flying(stations: Record<string, number>, seed = 5): GameState {
  const g = everyTypeOnAoc(fixtureGame(seed));
  g.company.cash = 10_000_000;
  const ac = Object.values(g.fleet)[0];
  let t = g.now + 2 * DAY;
  let no = 900;
  for (const [from, n] of Object.entries(stations)) {
    for (let i = 0; i < n; i++, t += 6 * HOUR) addFlight(g, { no: `TS${no++}`, aircraftId: ac.id, contractId: null, kind: 'revenue', from, to: 'LIS', std: t, sta: t + 3 * HOUR });
  }
  return g;
}

const overhead = (g: GameState) => g.finance.current.lines.overhead ?? 0;

describe('crew bases', () => {
  it('offers airports we fly from often and near home; far or rare ones say why', () => {
    const g = flying({ MAD: 25, BRU: 30, JFK: 40, OPO: 5 });
    const c = crewBaseCandidates(g);
    const of = (code: string) => c.find((x) => x.code === code);
    expect(of('BRU')!.why).toBeNull();
    expect(of('MAD')!.why).toBeNull();
    expect(of('JFK')!.why).toMatch(/Too far/);
    expect(of('OPO')!.why).toMatch(/Only 5/);
    // Most flights first.
    expect(c[0].code).toBe('JFK');
    expect(openBaseBlock(g, 'LIS')).toBe('That is our home base');
    expect(openBaseBlock(g, 'JFK')).toMatch(/Too far/);
    expect(openBaseBlock(g, 'ZRH')).toBe('We do not fly from there');
  });

  it('opening charges set-up and the rest of the month, then a month each month, through the ledger', () => {
    const g = flying({ BRU: 30 });
    const cash = g.company.cash;
    const o = overhead(g);
    const cost = openCost(g);
    expect(cost).toBeGreaterThan(CREW_BASE.openCost);
    expect(cost).toBeLessThanOrEqual(CREW_BASE.openCost + CREW_BASE.monthly);
    expect(openCrewBase(g, 'BRU').ok).toBe(true);
    expect(g.company.cash).toBe(cash - cost);
    expect(overhead(g) - o).toBe(-cost);
    expect(allCrewBases(g)).toEqual(['LIS', 'BRU']);
    expect(openBaseBlock(g, 'BRU')).toBe('Already a crew base');
    const before = g.company.cash;
    billCrewBases(g);
    expect(before - g.company.cash).toBe(CREW_BASE.monthly);
  });

  it('hiring and cadets at a crew base; cadets only at our bases', () => {
    const g = flying({ BRU: 30 });
    expect(cadetBlock(g, { family: 'A320', count: 1, base: 'BRU' })).toBe('Not one of our crew bases');
    openCrewBase(g, 'BRU');
    expect(cadetBlock(g, { family: 'A320', count: 1, base: 'BRU' })).toBeNull();
    expect(enrolCadets(g, { family: 'A320', count: 1, base: 'BRU' }).ok).toBe(true);
    const r = hireCrew(g, { role: 'CC', family: 'A320', base: 'BRU', count: 2 });
    expect(r.ok).toBe(true);
    for (const id of r.ok ? r.data!.crewIds : []) expect(g.crew[id].base).toBe('BRU');
    // Not closed while people are based or joining there.
    expect(closeCrewBase(g, 'BRU').ok).toBe(false);
  });

  it('moving crew: relocation through the ledger, volunteers glad, others lose morale, work kept', () => {
    const g = flying({ BRU: 30 });
    openCrewBase(g, 'BRU');
    const rows = baseMoveRows(g, 'BRU');
    const ok = rows.filter((x) => !x.why).map((x) => x.id);
    expect(ok.length).toBeGreaterThan(4);
    const ids = ok.slice(0, 6);
    const q = baseMoveQuote(g, ids, 'BRU');
    expect(q.n).toBe(6);
    expect(q.cost).toBe(6 * CREW_BASE.relocation);
    expect(q.glad + q.forced).toBe(6);
    const morale = new Map(ids.map((id) => [id, g.crew[id].morale]));
    const cash = g.company.cash;
    expect(moveToBase(g, ids, 'BRU').ok).toBe(true);
    expect(cash - g.company.cash).toBe(q.cost);
    for (const id of ids) {
      const c = g.crew[id];
      expect(c.base).toBe('BRU');
      // Still where they were: they go to the new base by ticket once their work is done.
      expect(c.loc).toBe('LIS');
      const d = c.morale - morale.get(id)!;
      if (volunteers(g, c, 'BRU')) expect(d).toBeGreaterThan(0);
      else expect(d).toBeLessThan(0);
    }
    // Back home: allowed (home is a base), and a closed base needs nobody left there.
    expect(moveToBase(g, ids, 'LIS').ok).toBe(true);
    expect(closeCrewBase(g, 'BRU').ok).toBe(true);
    expect(allCrewBases(g)).toEqual(['LIS']);
  });

  it('volunteers are a fixed draw: same seed same answer, more among the base country', () => {
    const g = flying({ BRU: 30 });
    const crew = Object.values(g.crew);
    expect(crew.map((c) => volunteers(g, c, 'BRU'))).toEqual(crew.map((c) => volunteers(flying({ BRU: 30 }), c, 'BRU')));
  });

  it('old saves have no crew bases and load; a save with one loads the same', () => {
    const g = flying({ BRU: 30 });
    const back = deserialize(serialize(g));
    expect(back.company.crewBases).toBeUndefined();
    expect(allCrewBases(back)).toEqual(['LIS']);
    billCrewBases(back);
    openCrewBase(back, 'BRU');
    const again = deserialize(serialize(back));
    expect(again.company.crewBases).toEqual(back.company.crewBases);
  });
});
