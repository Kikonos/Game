// v0.29.1 staff numbers (player report bmxkb2ckscu3t): in order of joining, repaired on an older save's load, the next
// one for a new hire, never reused, and found by the People search with or without leading zeros.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { deserialize, serialize } from '../save';
import { filterCrew, NO_FILTER } from '../../ui/screens/screenLogic';
import { everyTypeOnAoc, fixtureGame } from './fixtures';
import { hireCrew } from './hr';
import { fmtStaffNo, matchStaffNo, staffNumbersOnLoad } from './staffNo';

const byNo = (g: GameState) => Object.values(g.crew).sort((a, b) => a.staffNo! - b.staffNo!);

describe('staff numbers', () => {
  it('a new game numbers its crew 1, 2, 3… in order of hire date', () => {
    const g = fixtureGame(3);
    const list = byNo(g);
    expect(list.map((c) => c.staffNo)).toEqual(list.map((_, i) => i + 1));
    for (let i = 1; i < list.length; i++) expect(list[i].hired).toBeGreaterThanOrEqual(list[i - 1].hired);
    expect(g.stats.staffNo).toBe(list.length);
  });

  it('an older save without them gets them on load: by hire date, ties by id, the same on every load', () => {
    const g0 = fixtureGame(4);
    const ids = Object.keys(g0.crew).sort();
    // Two hired the same minute (the tie goes by id), one hired first of all.
    g0.crew[ids[3]].hired = g0.crew[ids[1]].hired = g0.now - 500 * DAY;
    g0.crew[ids[5]].hired = g0.now - 9000 * DAY;
    const file = JSON.parse(serialize(g0)) as { state: GameState };
    for (const c of Object.values(file.state.crew)) delete c.staffNo;
    delete file.state.stats.staffNo;
    const g = deserialize(JSON.stringify(file));
    const list = byNo(g);
    expect(list.map((c) => c.staffNo)).toEqual(list.map((_, i) => i + 1));
    expect(list[0].id).toBe(ids[5]);
    for (let i = 1; i < list.length; i++) {
      const [a, b] = [list[i - 1], list[i]];
      expect(a.hired < b.hired || (a.hired === b.hired && a.id < b.id)).toBe(true);
    }
    expect(g.crew[ids[1]].staffNo! + 1).toBe(g.crew[ids[3]].staffNo);
    // A second load changes nothing.
    const again = deserialize(serialize(g));
    for (const c of Object.values(g.crew)) expect(again.crew[c.id].staffNo).toBe(c.staffNo);
    // A save from the older build loads the same each time (deterministic).
    const g2 = deserialize(JSON.stringify(file));
    for (const c of Object.values(g.crew)) expect(g2.crew[c.id].staffNo).toBe(c.staffNo);
  });

  it('a new hire gets the next number; a leaver\'s number is never given again', () => {
    const g = everyTypeOnAoc(fixtureGame(3));
    g.company.cash = 50_000_000;
    const top = Math.max(...Object.values(g.crew).map((c) => c.staffNo!));
    const r = hireCrew(g, { role: 'CC', family: 'A320', base: g.company.homeBase, count: 2 });
    expect(r.ok).toBe(true);
    const [a, b] = r.ok ? r.data!.crewIds : [];
    expect(g.crew[a].staffNo).toBe(top + 1);
    expect(g.crew[b].staffNo).toBe(top + 2);
    // The newest one leaves: the next hire does not get their number back.
    delete g.crew[b];
    const r2 = hireCrew(g, { role: 'CC', family: 'A320', base: g.company.homeBase, count: 1 });
    expect(r2.ok && g.crew[r2.data!.crewIds[0]].staffNo).toBe(top + 3);
    // And the load repair keeps counting from there.
    const c = g.crew[a];
    delete c.staffNo;
    staffNumbersOnLoad(g);
    expect(c.staffNo).toBe(top + 4);
  });

  it('shown with leading zeros; the People search finds a number typed either way', () => {
    const g = fixtureGame(3);
    const c = byNo(g)[6];
    expect(fmtStaffNo(7)).toBe('00007');
    expect(fmtStaffNo(12345)).toBe('12345');
    expect(matchStaffNo(c, '7')).toBe(true);
    expect(matchStaffNo(c, '00007')).toBe(true);
    expect(matchStaffNo(c, '#7')).toBe(true);
    expect(matchStaffNo(c, '70')).toBe(false);
    expect(matchStaffNo(c, 'seven')).toBe(false);
    const all = Object.values(g.crew);
    for (const q of ['7', '00007', ' 0007 ']) expect(filterCrew(all, { ...NO_FILTER, q }).map((x) => x.id)).toEqual([c.id]);
    // Names still work.
    expect(filterCrew(all, { ...NO_FILTER, q: c.last }).map((x) => x.id)).toContain(c.id);
  });
});
