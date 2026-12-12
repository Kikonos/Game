// v0.29.1 (player's CS-TEB, 26 Aug 2030): a long empty move LHE–PNH–UPG–BNE–AKL to the Air New Zealand base. An hour
// before LHE–PNH left it became fixed, so the rest of the move was read from Phnom Penh, where the planner's own route
// goes over Darwin. PNH–UPG–BNE–AKL read as an orphan and was re-made as PNH–DRW–BNE–AKL 8 h before it left, crewless:
// the tour crew waiting at Makassar were stranded, the move slipped two days and the Auckland flights ran short (the
// alarms on CVE1729, NZ2000 and NZ741). The rest of a move planned from further back is the planner's move too.

import { describe, expect, it } from 'vitest';
import { addFlight, flightsOf, ownFlightNo } from '../core/entities';
import { blockMinutes, etopsCap } from '../core/perf';
import { DAY } from '../core/time';
import type { Flight, GameState } from '../core/types';
import { buildDuties } from '../crew/duties';
import { addCrew } from '../crew/fixtures';
import { autoRoster } from '../crew/roster';
import { advanceTo } from '../sim';
import { route } from './plan';
import { relinkPositioning } from './schedule';
import { addAircraft, newGame } from './testkit';

const H = 60;

/** A 737-900ER (the player's type) at Lahore with a job out of Auckland in 5 days: the planner's empty move there, crewed. */
function setup() {
  const g = newGame(44);
  g.company.approvals.push('etops120');
  const ac = addAircraft(g, 'b739');
  ac.at = 'LHE';
  addCrew(g, { CPT: 8, FO: 8, PUR: 4, CC: 16 }, 'B737');
  const std = Math.floor(g.now / DAY) * DAY + 5 * DAY + 12 * H;
  addFlight(g, { no: ownFlightNo(g), aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'AKL', to: 'SYD', std, sta: std + blockMinutes(ac.typeId, 'AKL', 'SYD'), pax: 150 });
  relinkPositioning(g, ac.id);
  buildDuties(g, ac.id, g.now, g.now + 12 * DAY);
  autoRoster(g, {});
  return { g, ac };
}
const moveOf = (g: GameState, acId: string): Flight[] => flightsOf(g, acId).filter((f) => f.kind === 'positioning' && f.status === 'scheduled').sort((a, b) => a.std - b.std);
const path = (fl: Flight[]): string => [fl[0]?.from, ...fl.map((f) => f.to)].join('-');

describe('v0.29.1 the rest of an empty move once its first leg is fixed', () => {
  it('the planner routes Lahore–Auckland over Makassar, but Phnom Penh–Auckland over Darwin', () => {
    const { g, ac } = setup();
    const cap = etopsCap(g.company.approvals, ac.typeId);
    const from = (a: string) => [a, ...route(ac.typeId, a, 'AKL', cap, Math.floor(g.now / DAY))!.map((l) => l.to)].join('-');
    expect(from('LHE')).toMatch(/^LHE-PNH-UPG-/);
    expect(from('PNH')).toMatch(/^PNH-DRW-/);
    expect(path(moveOf(g, ac.id))).toBe(from('LHE'));
    expect(moveOf(g, ac.id)[1].crewIds.length).toBeGreaterThan(0);
  });

  it('is kept, legs and ids, when LHE–PNH is an hour from leaving', () => {
    const { g, ac } = setup();
    const before = moveOf(g, ac.id);
    const ids = before.map((f) => f.id).join(',');
    // An hour before it leaves the first leg is no longer soft (plan.ts SOFT_AFTER).
    g.now = before[0].std - 30;
    expect(relinkPositioning(g, ac.id)).toEqual([]);
    expect(moveOf(g, ac.id).map((f) => f.id).join(',')).toBe(ids);
  });

  it('is still kept, crew and all, as the game flies the first leg to Phnom Penh', () => {
    const { g, ac } = setup();
    const before = moveOf(g, ac.id);
    const crew = before[1].crewIds.join(',');
    advanceTo(g, before[0].sta + 30, new Set());
    expect(g.flights[before[0].id].status).toBe('done');
    const rest = moveOf(g, ac.id);
    expect(rest.map((f) => f.id).join(',')).toBe(before.slice(1).map((f) => f.id).join(','));
    expect(path(rest)).toMatch(/^PNH-UPG-/);
    expect(rest[0].crewIds.join(',')).toBe(crew);
  });
});
