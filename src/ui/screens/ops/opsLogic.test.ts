// v0.27.4 the Ops screen's wall cards (opsLogic.ts): what the OCC and MCC show, read from a running game.
import { describe, expect, it } from 'vitest';
import { acceptOffer } from '../../../engine/contracts';
import { hamBase, newGame, owned, run } from '../../../engine/contracts/testkit';
import { DAY } from '../../../engine/core/time';
import type { GameState } from '../../../engine/core/types';
import {
  acState, baseRows, checkRows, CREW_BUCKETS, crewPulse, departures, fleetHubs, fleetRows, findings, hangarWork, spendByMonth, wallStats, worldRows,
} from './opsLogic';

/** A game a few days into a HAM season base. */
function flying(): GameState {
  const g = newGame();
  const o = hamBase(g, g.now + 3 * DAY, 40);
  expect(acceptOffer(g, o.id, [owned(g).id]).ok).toBe(true);
  run(g, g.now + 6 * DAY + 9 * 60);
  return g;
}

describe('OCC wall', () => {
  const g = flying();
  it('counts every aircraft in service once, by what it is doing', () => {
    const w = wallStats(g);
    expect(w.air + w.ground + w.check + w.aog).toBe(w.fleet);
    expect(w.fleet).toBe(Object.values(g.fleet).filter((a) => acState(g, a) !== 'away').length);
    expect(w.onTime).toBeLessThanOrEqual(w.landed);
  });
  it('lists the fleet AOG first, then by registration (each aircraft keeps its line)', () => {
    const rows = fleetRows(g);
    expect(rows.length).toBe(wallStats(g).fleet);
    for (let i = 1; i < rows.length; i++) {
      const [a, b] = [rows[i - 1], rows[i]];
      if (a.state !== 'aog' && b.state !== 'aog') expect(a.reg < b.reg).toBe(true);
      if (b.state === 'aog') expect(a.state).toBe('aog');
    }
    for (const r of rows) if (r.progress !== null) expect(r.progress).toBeGreaterThanOrEqual(0), expect(r.progress).toBeLessThanOrEqual(1);
    const based = rows.find((r) => r.id === owned(g).id)!;
    expect(based.next).not.toBeNull();
  });
  it('shows the departures board in time order within the window, the base legs among them', () => {
    const rows = departures(g, 24, 50);
    expect(rows.length).toBeGreaterThan(0);
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1].t).toBeLessThanOrEqual(rows[i].t);
    for (const r of rows) expect(r.t).toBeGreaterThanOrEqual(g.now - 30), expect(r.t).toBeLessThanOrEqual(g.now + 24 * 60);
    expect(rows.some((r) => r.from === 'HAM' || r.to === 'HAM')).toBe(true);
  });
  it('puts every crew member in exactly one bucket and lists who is out with a return date', () => {
    const p = crewPulse(g);
    const sum = CREW_BUCKETS.reduce((s, b) => s + p.pilots[b] + p.cabin[b], 0);
    expect(sum).toBe(Object.keys(g.crew).length);
    expect(p.out.length).toBe(CREW_BUCKETS.filter((b) => b === 'sick' || b === 'leave' || b === 'training').reduce((s, b) => s + p.pilots[b] + p.cabin[b], 0));
    for (let i = 1; i < p.out.length; i++) expect(p.out[i - 1].until ?? Infinity).toBeLessThanOrEqual(p.out[i].until ?? Infinity);
  });
  it('shows the crew base with its crew on station and the next change ahead', () => {
    const rows = baseRows(g);
    expect(rows.map((r) => r.base)).toContain('HAM');
    const ham = rows.find((r) => r.base === 'HAM')!;
    expect(ham.crew).toBeGreaterThan(0);
    if (ham.change !== null) expect(ham.change).toBeGreaterThan(g.now);
  });
  it('drops a base whose job was cancelled', () => {
    const g2 = flying();
    for (const k of Object.values(g2.contracts)) k.status = 'cancelled';
    expect(baseRows(g2)).toEqual([]);
  });
  it('lists only live or near world events', () => {
    for (const r of worldRows(g)) expect(r.end).toBeGreaterThan(g.now), expect(r.start).toBeLessThanOrEqual(g.now + 2 * DAY);
  });
});

describe('MCC', () => {
  const g = flying();
  it('has a check row per aircraft, most used first, and the booked check when there is one', () => {
    const rows = checkRows(g);
    expect(rows.length).toBe(Object.values(g.fleet).filter((a) => a.status !== 'delivering' && a.status !== 'stored').length);
    const u = (r: (typeof rows)[number]) => Math.max(r.nextA ? 0 : r.aUsed, r.nextC ? 0 : r.cUsed);
    for (let i = 1; i < rows.length; i++) expect(u(rows[i - 1])).toBeGreaterThanOrEqual(u(rows[i]));
    for (const r of rows) {
      expect(r.defects).toBeGreaterThanOrEqual(0);
      expect(r.defects).toBeLessThanOrEqual(1);
      if (r.nextA) expect(r.nextA.kind).toBe('A');
      if (r.nextC) expect(r.nextC.kind).toBe('C');
    }
  });
  it('splits hangar work into in work now and booked ahead, in order', () => {
    const { now, ahead } = hangarWork(g, 365);
    for (const m of now) expect(m.status).toBe('inWork');
    for (const m of ahead) expect(m.status).toBe('planned'), expect(m.start).toBeLessThan(g.now + 365 * DAY);
    for (let i = 1; i < ahead.length; i++) expect(ahead[i - 1].start).toBeLessThanOrEqual(ahead[i].start);
  });
  it('reads maintenance spend from the ledger, this month last', () => {
    const s = spendByMonth(g, 6);
    expect(s[s.length - 1].month).toBe(g.finance.current.month);
    for (const m of s) expect(m.checks).toBeGreaterThanOrEqual(0), expect(m.line).toBeGreaterThanOrEqual(0);
    expect(s[s.length - 1].line).toBe(Math.max(0, -(g.finance.current.lines.maintenance ?? 0)));
  });
  it('lists technical failures newest first, within the window', () => {
    const g2 = flying();
    const ac = owned(g2).id;
    g2.stats.techFails = [
      { t: g2.now - 100 * DAY, ac, no: 'AW1', cause: 'aog' },
      { t: g2.now - 2 * DAY, ac, no: 'AW2', cause: 'defect', late: 40 },
      { t: g2.now - DAY, ac, no: 'AW3', cause: 'aog' },
    ];
    const f = findings(g2, 90);
    expect(f.map((x) => x.no)).toEqual(['AW3', 'AW2']);
    expect(f[0].late).toBeNull();
    expect(f[1].late).toBe(40);
  });
  it('lists the C-check shops for the fleet types, cheapest first, each once', () => {
    const hubs = fleetHubs(g);
    expect(hubs.length).toBeGreaterThan(0);
    expect(new Set(hubs.map((h) => h.code)).size).toBe(hubs.length);
    for (let i = 1; i < hubs.length; i++) expect(hubs[i - 1].price).toBeLessThanOrEqual(hubs[i].price);
  });
});
