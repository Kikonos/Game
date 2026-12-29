// v0.30.8 fatigue calls, deferred defects, service and the safety office; the client cabin share scaled per aircraft.
import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { DAY } from '../core/time';
import type { Contract } from '../core/types';
import { fixtureGame } from '../crew/fixtures';
import { dailySickness, FATIGUE_CALL } from '../crew/hr';
import { scaleClientCabin } from '../crew/clientCrew';
import { moraleShock } from '../crew/morale';
import { DEFECT, defectService, defectsHour, fixDefectNow } from './defects';
import { CATERING, cateringOf, serviceStars } from './service';
import { drillCurrent, fileReport, incidentDamp, riskIndex, riskMult, runCampaign, runDrill, safetyOf } from './safety';

describe('v0.30.8 client cabin crew follows the aircraft (bmy7r3yjs8tr4)', () => {
  it('four of six becomes about eleven of sixteen on an A380', () => {
    const cc = { n: 4, of: 6, leads: false } as never;
    const s = scaleClientCabin(cc, 16) as { n: number; of: number };
    expect(s.of).toBe(16);
    expect(s.n).toBe(11);
  });
});

describe('v0.30.8 safety office', () => {
  it('reports raise the risk index, a campaign halves its kind', () => {
    const g = fixtureGame(3);
    expect(riskIndex(g)).toBe(0);
    for (let i = 0; i < 6; i++) fileReport(g, 'fatigue', 'x');
    const r = riskIndex(g);
    expect(r).toBeGreaterThan(0);
    expect(riskMult(g)).toBeGreaterThan(0.8);
    g.company.cash = 1e7;
    expect(runCampaign(g, 'fatigue').ok).toBe(true);
    expect(riskIndex(g)).toBeLessThan(r);
    expect(runCampaign(g, 'fatigue').ok).toBe(false);
  });

  it('a drill covers a year and halves incident damage', () => {
    const g = fixtureGame(3);
    g.company.cash = 1e7;
    expect(incidentDamp(g)).toBe(1);
    expect(runDrill(g).ok).toBe(true);
    expect(drillCurrent(g)).toBe(true);
    expect(incidentDamp(g)).toBe(0.5);
    g.now += 366 * DAY;
    expect(drillCurrent(g)).toBe(false);
  });

  it('peer support softens a morale blow', () => {
    const g = fixtureGame(3);
    const c = Object.values(g.crew)[0];
    c.morale = 70;
    moraleShock(g, c, 'roster' as never, -10);
    const plain = 70 - c.morale;
    c.morale = 70;
    safetyOf(g).peer = true;
    moraleShock(g, c, 'roster' as never, -10);
    expect(70 - c.morale).toBeLessThan(plain);
  });
});

describe('v0.30.8 fatigue calls', () => {
  it('tired crew call in fatigued, not held on their sick record, and the office gets a report', () => {
    const g = fixtureGame(3);
    for (const c of Object.values(g.crew)) c.fatigue = 100;
    for (let d = 0; d < 10; d++) { dailySickness(g); g.now += DAY; }
    const tired = Object.values(g.crew).filter((c) => (c.blocks ?? []).some((b) => b.fatigue));
    expect(tired.length).toBeGreaterThan(0);
    expect(tired.every((c) => c.fatigue <= FATIGUE_CALL.after)).toBe(true);
    expect((g.safety?.reports ?? []).some((r) => r.kind === 'fatigue')).toBe(true);
  });

  it('rested crew never call in fatigued', () => {
    const g = fixtureGame(3);
    for (const c of Object.values(g.crew)) c.fatigue = 10;
    for (let d = 0; d < 10; d++) { dailySickness(g); g.now += DAY; }
    expect(Object.values(g.crew).some((c) => (c.blocks ?? []).some((b) => b.fatigue))).toBe(false);
  });
});

describe('v0.30.8 deferred defects', () => {
  it('lower the service, fix at home, rushed when due', () => {
    const g = fixtureGame(3);
    const ac = Object.values(g.fleet)[0];
    ac.at = g.company.homeBase;
    ac.defects = [{ id: 'd1', item: 'ife', cat: 'D', found: g.now, due: g.now + 120 * DAY, at: ac.at }];
    expect(defectService(ac)).toBeGreaterThan(0);
    const cash = g.company.cash;
    expect(fixDefectNow(g, ac.id, 'd1').ok).toBe(true);
    expect(ac.defects).toBeUndefined();
    expect(g.company.cash).toBeLessThan(cash);
    ac.defects = [{ id: 'd2', item: 'apu', cat: 'C', found: g.now - 10 * DAY, due: g.now - 1, at: ac.at }];
    expect(defectsHour(g, () => false)).toBe(1);
    expect(ac.defects).toBeUndefined();
    expect((g.safety?.reports ?? []).some((r) => r.kind === 'defect')).toBe(true);
  });

  it('a booked fix waits for 6 h on the ground', () => {
    const g = fixtureGame(3);
    const ac = Object.values(g.fleet)[0];
    ac.at = g.company.homeBase;
    addFlight(g, { no: 'AW1', aircraftId: ac.id, contractId: null, kind: 'revenue', from: ac.at, to: 'FAO', std: g.now + 60, sta: g.now + 150, pax: 100 });
    ac.defects = [{ id: 'd3', item: 'lav', cat: 'C', found: g.now, due: g.now + 10 * DAY, at: ac.at, fixNext: true }];
    expect(defectsHour(g, () => false)).toBe(0);
    expect(fixDefectNow(g, ac.id, 'd3').ok).toBe(false);
    expect(DEFECT.fixGroundMin).toBe(360);
  });
});

describe('v0.30.8 service', () => {
  it('catering only on our charters, stars from scores', () => {
    const k = { product: { kind: 'wet' }, catering: 'premium' } as unknown as Contract;
    expect(cateringOf(k)).toBe('basic');
    const ch = { product: { kind: 'charter' }, catering: 'premium' } as unknown as Contract;
    expect(cateringOf(ch)).toBe('premium');
    expect(CATERING.premium.service).toBeGreaterThan(CATERING.standard.service);
    expect(serviceStars(0)).toBe(2.5);
    expect(serviceStars(1)).toBe(5);
    expect(serviceStars(-1)).toBe(0);
  });
});
