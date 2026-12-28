// v0.30.7 the team acts more on its own, within the player's limits: the crew desk hires to one monthly limit, holds
// when sets are spare and asks before a package; Ops Control sub-charters within a cost limit.

import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { pushDecision } from '../core/messages';
import { clearPause } from '../core/pause';
import { blockMinutes } from '../core/perf';
import { DAY } from '../core/time';
import type { GameState, HeadId } from '../core/types';
import { buildDuties } from '../crew/duties';
import { addCrew, fixtureContract, fixtureGame } from '../crew/fixtures';
import { autoRoster, releaseCrew, setFlightsCrew } from '../crew/roster';
import { crewPlan } from '../crew/sets';
import { acceptProposal, hireHead, monthlyHeads, setHeadRules, surplusSets, unlockHead } from './heads';
import { rollingRoster } from '../../test/rolling';

rollingRoster();

function hire(g: GameState, id: HeadId): void {
  unlockHead(g, id);
  expect(hireHead(g, id, 2).ok).toBe(true);
  g.heads![id].hired!.skill = 1;
}

describe('v0.30.7 the crew desk', () => {
  it('a surplus is spare sets past a quarter of the need (at least 2)', () => {
    expect(surplusSets({ setsNeeded: 9, setsComplete: 16 })).toBe(4);
    expect(surplusSets({ setsNeeded: 9, setsComplete: 12 })).toBe(0);
    expect(surplusSets({ setsNeeded: 4, setsComplete: 6 })).toBe(0);
    expect(surplusSets({ setsNeeded: 4, setsComplete: 7 })).toBe(1);
  });

  it('hires no more than the monthly limit across every family', () => {
    const g = fixtureGame(7);
    g.company.cash = 50_000_000;
    for (const c of Object.values(g.crew)) delete g.crew[c.id];
    hire(g, 'crewDesk');
    setHeadRules(g, 'crewDesk', { autoHire: true, hireMax: 3 });
    expect(crewPlan(g).some((p) => p.setsComplete < p.setsNeeded)).toBe(true);
    monthlyHeads(g);
    expect(Object.values(g.crew).filter((c) => c.status === 'joining').length).toBeLessThanOrEqual(4); // 3 and a possible slip
    expect(Object.values(g.crew).length).toBeGreaterThan(0);
  });

  it('spare crew: no hire, a package proposal the player decides on', () => {
    const g = fixtureGame(8);
    g.company.cash = 50_000_000;
    const p0 = crewPlan(g)[0];
    const per: Record<string, number> = {};
    for (const r of p0.roles) per[r.role] = Math.ceil(r.perSet * (p0.setsNeeded + 10));
    addCrew(g, per);
    for (const c of Object.values(g.crew)) c.hired = g.now - 400 * DAY;
    hire(g, 'crewDesk');
    setHeadRules(g, 'crewDesk', { autoHire: true });
    const p = crewPlan(g)[0];
    expect(surplusSets(p)).toBeGreaterThan(0);
    const n0 = Object.keys(g.crew).length;
    monthlyHeads(g);
    expect(Object.keys(g.crew).length).toBe(n0);
    const prop = g.heads!.crewDesk.proposals.find((x) => x.kind === 'trim');
    expect(prop).toBeDefined();
    expect(prop!.text).toMatch(/spare sets\. Offer a package to up to \d+/);
    // Nobody leaves until the player accepts.
    expect(Object.values(g.crew).some((c) => c.notice)).toBe(false);
    const r = acceptProposal(g, 'crewDesk', prop!.id);
    expect(r.ok).toBe(true);
    expect(Object.values(g.crew).some((c) => c.notice?.kind === 'package')).toBe(true);
  });
});

describe('v0.30.7 Ops Control sub-charters within its limit', () => {
  function shortTrip(seed: number) {
    const g = fixtureGame(seed);
    const acId = Object.keys(g.fleet)[0];
    const ac = g.fleet[acId];
    ac.at = 'LIS';
    const std = Math.ceil((g.now + 90) / 5) * 5;
    const b = blockMinutes(ac.typeId, 'LIS', 'FNC');
    const k = fixtureContract(g, { pattern: { kind: 'legs', legs: [] }, aircraftIds: [acId], start: std - DAY, end: std + 2 * DAY, product: { kind: 'charter', price: 120_000, depositPct: 0.3, balanceDaysBefore: 7, fuelEscalation: false } });
    const f = addFlight(g, { no: 'AW970', aircraftId: acId, contractId: k.id, kind: 'revenue', from: 'LIS', to: 'FNC', std, sta: std + b, pax: 170 });
    addFlight(g, { no: 'AW971', aircraftId: acId, contractId: k.id, kind: 'revenue', from: 'FNC', to: 'LIS', std: std + b + 50, sta: std + 2 * b + 50, pax: 160 });
    buildDuties(g, acId, g.now, g.now + 5 * DAY);
    for (const id of addCrew(g, { CPT: 1, FO: 1, PUR: 1, CC: 3 })) g.crew[id].off = [];
    autoRoster(g);
    const d = g.duties[g.flights[f.id].dutyId!];
    const p = g.pairings[d.pairingId];
    for (const s of [...p.slots]) if (s.crewId && (s.role === 'CPT' || s.role === 'FO')) { g.crew[s.crewId].status = 'sick'; releaseCrew(g, p, s.crewId); }
    setFlightsCrew(g, p);
    // No pilot anywhere: no legal crew within the delay limit.
    for (const c of Object.values(g.crew)) if (c.role === 'CPT' || c.role === 'FO') c.status = 'sick';
    hire(g, 'opsControl');
    clearPause();
    return { g, f };
  }
  const ask = (g: GameState, flightId: string, subCost: number) => pushDecision(g, {
    kind: 'crewShort', title: 'Crew short', body: '', defaultOption: 'subcharter', expires: g.now + 60, ref: { kind: 'flight', id: flightId }, data: { flightId, subCost },
    options: [{ id: 'delay', label: 'Wait', desc: '' }, { id: 'subcharter', label: 'Sub', desc: '' }, { id: 'cancel', label: 'Cancel', desc: '' }],
  });

  it('at $0 (the default) the call stays with the player', () => {
    const { g, f } = shortTrip(91);
    const n0 = g.decisions.length;
    ask(g, f.id, 40_000);
    expect(g.decisions.length).toBe(n0 + 1);
  });

  it('above the limit it stays with the player; within it Ops Control sub-charters and says so', () => {
    const { g, f } = shortTrip(92);
    setHeadRules(g, 'opsControl', { subMax: 30_000 });
    const n0 = g.decisions.length;
    ask(g, f.id, 40_000);
    expect(g.decisions.length).toBe(n0 + 1);
    setHeadRules(g, 'opsControl', { subMax: 50_000 });
    ask(g, f.id, 40_000);
    expect(g.decisions.length).toBe(n0 + 1);
    expect(g.messages[0].title).toBe('Ops Control sub-chartered AW970');
    expect(g.heads!.opsControl.handled).toBe(1);
  });
});
