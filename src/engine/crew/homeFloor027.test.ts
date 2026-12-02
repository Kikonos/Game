// v0.27 (FINAL3 F1) Crew › Planning asked to hire while crew sat idle. The home floor (sets an aircraft at home keeps,
// whatever it flies) is now by type and season, a rank short by no more than its idle crew is not hired for, and the
// card's gauge shows needed, have and idle.

import { describe, expect, it } from 'vitest';
import { fromUTC } from '../core/time';
import { addCrew, fixtureGame } from './fixtures';
import { crewPlan, homeFloor, HOME_FLOOR, setsForHome } from './sets';
import { crewUtilisation, hireHold, planGauge, UTIL_TYPICAL } from './utilisation';
import { rollingRoster } from '../../test/rolling';

rollingRoster();

describe('the home floor by type and season', () => {
  it('a narrowbody keeps 5 sets in the busy months and 4 in the quiet ones; a widebody 4 and 3', () => {
    expect(HOME_FLOOR.narrow).toEqual({ busy: 5, quiet: 4 });
    expect(homeFloor('a320ceo', fromUTC(2027, 7, 15))).toBe(5);
    expect(homeFloor('a320ceo', fromUTC(2027, 11, 15))).toBe(4);
    expect(homeFloor('a320ceo', fromUTC(2028, 1, 10))).toBe(4);
    expect(homeFloor('b763', fromUTC(2027, 7, 15))).toBe(4);
    expect(homeFloor('b763', fromUTC(2027, 12, 1))).toBe(3);
    // Hires take 30–60 days to join: from February the floor is back for the spring (and in October already none lower).
    expect(homeFloor('a320ceo', fromUTC(2028, 2, 10))).toBe(5);
    expect(homeFloor('a320ceo', fromUTC(2027, 10, 20))).toBe(5);
    // An unknown type reads as a narrowbody.
    expect(homeFloor(undefined, fromUTC(2027, 7, 1))).toBe(5);
  });

  it('the flying still raises it; the floor is its lower bound', () => {
    expect(setsForHome(undefined, 4)).toBe(4);
    expect(setsForHome({ duties: 10, bh: 40 }, 4)).toBe(4);
    expect(setsForHome({ duties: 80, bh: 300 }, 4)).toBe(7);
    expect(setsForHome(undefined)).toBe(5);
  });

  it('Planning asks for fewer sets for a fleet at home in the quiet months', () => {
    const g = fixtureGame();
    const p = crewPlan(g)[0];
    expect(p.setsNeeded).toBe(5 * p.aircraft);
    g.now = fromUTC(2027, 11, 20);
    const q = crewPlan(g)[0];
    expect(q.setsNeeded).toBe(4 * q.aircraft);
  });
});

describe('idle crew count before a hire', () => {
  it('a rank short by no more than its idle crew is held, whatever it flies on average', () => {
    const g = fixtureGame();
    const u = crewUtilisation(g);
    const cc = u.people.filter((x) => x.role === 'CC' && !x.away);
    expect(cc.length).toBeGreaterThan(5);
    // Most of the cabin crew fly 60 h in 28 days (the rank is busy on average); the rest sit idle with nothing rostered.
    const busy = cc.slice(0, Math.ceil(cc.length * 0.8));
    for (const x of cc) Object.assign(x, busy.includes(x) ? { d28: 60, idle: false, free: false } : { d28: UTIL_TYPICAL.idle28 - 1, idle: true, free: true });
    const left = cc.length - busy.length;
    expect(left).toBeGreaterThan(0);
    const busyU = u;
    expect(hireHold(g, 'A320', 'CC', busyU)).toBeNull();
    expect(hireHold(g, 'A320', 'CC', busyU, left)).not.toBeNull();
    expect(hireHold(g, 'A320', 'CC', busyU, left + 1)).toBeNull();
  });

  it('the gauge: needed, have now and with the joiners, idle people and their sets worth', () => {
    const g = fixtureGame();
    addCrew(g, { CC: 2 }, 'A320');
    const p = crewPlan(g)[0];
    const x = planGauge(g, p);
    expect(x.need).toBe(p.setsNeeded);
    expect(x.have).toBe(p.setsComplete);
    expect(x.now).toBe(p.setsNow);
    expect(x.idle).toBeLessThanOrEqual(x.atWork);
    expect(x.idleSets).toBeLessThanOrEqual(x.now);
  });
});
