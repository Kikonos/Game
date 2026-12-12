// bmxkazb4aet70 (the player: "what are these warnings about? I ignore them and nothing happens. Also the Crew planning
// says the sets are completed and just fine"): the busy-month heads-up (crew/forecast.ts) and Crew › Planning
// (crew/sets.ts) must read a crew station the same way. The heads-up counted every set a base ever had for the whole
// month (sets stood down still flew in it) and charged tour crew the home roster's packing on top of their own reserve,
// so a fleet on stations with its sets complete was told it needed dozens more cabin crew.

import { describe, expect, it } from 'vitest';
import { typeOf } from '../core/perf';
import { DAY, daysInMonth, fromUTC, monthKey, monthStart } from '../core/time';
import type { Deployment, GameState } from '../core/types';
import { addCrew, fixtureContract, fixtureGame } from './fixtures';
import { PEAK, peakForecast, tourFill, workDays } from './forecast';
import { crewPlan, roundUpRoles } from './sets';
import { touchCrew } from './timeline';

const OCT = monthKey(fromUTC(2027, 10, 1));

/** One aircraft on a crew station through October with `sets` sets, those from `down` on stood down on `downAt`. */
function station(sets: number, down: number, downAt: number): { g: GameState; dep: Deployment } {
  const g = fixtureGame(41);
  for (const id of Object.keys(g.crew)) delete g.crew[id];
  const [ac, ...rest] = Object.values(g.fleet);
  for (const a of rest) delete g.fleet[a.id];
  for (const id of Object.keys(g.flights)) delete g.flights[id];
  const start = monthStart(OCT) - 40 * DAY;
  const end = monthStart(OCT + 2);
  const k = fixtureContract(g, { aircraftIds: [ac.id], start, end, pattern: { kind: 'base', base: 'BRU', dests: ['BCN'], from: start, to: end, targetBH: 220, waves: [360], prefix: 'NB', maintEvery: 7 } });
  const setEnd: Record<number, number> = {};
  for (let s = down; s < sets; s++) setEnd[s] = downAt;
  const dep: Deployment = { id: 'dp1', contractId: k.id, aircraftId: ac.id, base: 'BRU', start, end, setsOnStation: sets, pairingIds: [], setEnd };
  g.deployments[dep.id] = dep;
  g.now = monthStart(OCT) - 30 * DAY;
  return { g, dep };
}

/** Crew exactly as Planning asks for (its Round up to the sets needed), with no leave or courses on the books. */
function crewAsPlanned(g: GameState): void {
  const p = crewPlan(g)[0];
  const roles = roundUpRoles(p, p.setsNeeded);
  addCrew(g, Object.fromEntries(roles.map((r) => [r.role, r.count])), p.family);
  for (const c of Object.values(g.crew)) delete c.blocks;
  touchCrew(g);
}

describe('bmxkazb4aet70: the heads-up and Planning agree on a crew station', () => {
  it('a set stood down counts only until it goes', () => {
    const { g } = station(5, 3, monthStart(OCT) + 10 * DAY);
    const ac = Object.values(g.fleet)[0];
    const fam = typeOf(ac.typeId).family;
    const w = workDays(g, monthStart(OCT), monthStart(OCT + 1)).get(fam)!;
    const dim = daysInMonth(OCT);
    // Set-days in October: 3 sets all month, 2 more for its first 10 days.
    const setDays = 3 * dim + 2 * 10;
    const perSetDay = w.CPT / setDays;
    // The same work as one set all month, to the crew-day (a captain per set).
    const one = workDays({ ...g, deployments: { dp1: { ...g.deployments.dp1, setsOnStation: 1, setEnd: {} } } }, monthStart(OCT), monthStart(OCT + 1)).get(fam)!;
    expect(perSetDay).toBeCloseTo(one.CPT / dim, 6);
    // A tour wastes only its change-over days: no home roster packing on top.
    expect(tourFill(g)).toBeCloseTo((g.company.policies.rotationWeeks * 7) / (g.company.policies.rotationWeeks * 7 + PEAK.changeDays), 6);
  });

  it('sets complete in Planning: no heads-up for the station, sets stood down or not', () => {
    for (const [sets, down] of [[4, 4], [6, 4]] as const) {
      const { g } = station(sets, down, monthStart(OCT) - 5 * DAY);
      crewAsPlanned(g);
      const p = crewPlan(g)[0];
      expect(p.setsComplete, `${sets} sets, ${down} staying: Planning complete`).toBeGreaterThanOrEqual(p.setsNeeded);
      const gaps = peakForecast(g).gaps.filter((x) => x.family === p.family);
      expect(gaps, `${sets} sets, ${down} staying: no heads-up`).toEqual([]);
    }
  });

  it('still warns when the station really is short (a set of cabin crew gone)', () => {
    const { g } = station(4, 4, 0);
    crewAsPlanned(g);
    const p = crewPlan(g)[0];
    const cc = Object.values(g.crew).filter((c) => c.role === 'CC');
    const per = Math.ceil(p.roles.find((r) => r.role === 'CC')!.perSet);
    for (const c of cc.slice(0, per + 2)) delete g.crew[c.id];
    touchCrew(g);
    expect(crewPlan(g)[0].setsComplete).toBeLessThan(crewPlan(g)[0].setsNeeded);
    expect(peakForecast(g).gaps.some((x) => x.family === p.family && x.role === 'CC')).toBe(true);
  });
});
