// v0.26 lane routeac: the aircraft the player chose for a series is the first choice for its rotations (the player's
// Chevron save, 2 Aug 2028: Lisbon–Casablanca chose CS-TTB, a 757-300 with business, yet CS-TSM, CS-TTA and GetJet
// flew it while CS-TTB sat idle in Lisbon).

import { readFileSync } from 'node:fs';
import LZString from 'lz-string';
import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import { candidates, downgradeShare, setSeries, subcharterRotation } from '.';
import { offTail, reclaimTail, subCapJ, TAIL_LOCK_MIN } from './tail';
import { onSectorDep } from './revenue';
import type { Route } from './types';

const raw = () => LZString.decompressFromBase64(readFileSync(new URL('../fixtures/save-v0242-chevron-routeac.lz.txt', import.meta.url), 'utf8'))!;
/** The save as the player had it (no load repairs that move flights): the module repairs switched off for the read. */
const rawState = (): GameState => JSON.parse(raw()).state as GameState;
const TTB = 'a7nx';
const cmn = (g: GameState): Route => g.network!.routes.rt2;
const ahead = (g: GameState, r: Route) => r.rotations.filter((x) => x.dep > g.now && x.status === 'flights');
const onOther = (g: GameState, r: Route) => ahead(g, r).filter((x) => x.aircraftId !== TTB);

describe('v0.26 the series chosen aircraft', () => {
  it('the save as exported: 44 Casablanca round trips CS-TTB is free for fly on others (the bug)', () => {
    const g = rawState();
    const r = cmn(g);
    expect(r.series[0].tail).toBe(TTB);
    const free = onOther(g, r).filter((x) => x.dep > g.now + TAIL_LOCK_MIN);
    expect(free.length).toBeGreaterThan(40);
    expect(free.some((x) => x.aircraftId === 'a2')).toBe(true); // CS-TSM, a 737 with no business
    expect(free.some((x) => x.operatedBy === 'rv4y')).toBe(true); // GetJet
  });

  it('on load the series goes back to CS-TTB wherever it is free; each one left says why', () => {
    const g = deserialize(raw());
    const r = cmn(g);
    const left = onOther(g, r);
    expect(ahead(g, r).filter((x) => x.aircraftId === TTB).length).toBeGreaterThan(100);
    expect(left.length).toBeLessThanOrEqual(6);
    for (const x of left) {
      const o = offTail(g, r, x)!;
      expect(o).not.toBeNull();
      expect(o.code).not.toBe('free');
      expect(o.why.length).toBeGreaterThan(10);
    }
    // 4 Aug: CS-TTB flies the evacuation job (N'Djamena–Cairo); 8 Sep: LIS–OXB needs it and no other aircraft is free.
    // The GetJet sub-charters of 7 and 8 Aug (under a week, no business cabin) are taken back: the cabin sold first.
    const codes = left.map((x) => offTail(g, r, x)!.code);
    expect(codes).toContain('job');
    expect(codes).toContain('route');
    expect(left.every((x) => x.dep < g.now + 3 * DAY || x.dep > g.now + 30 * DAY)).toBe(true);
    // The seats on sale follow CS-TTB's cabin (24J/219Y, not the old 16J/184Y).
    const back = ahead(g, r).filter((x) => x.aircraftId === TTB && x.dep > g.now + 14 * DAY);
    expect(back.every((x) => x.sectors.every((s) => s.capJ === 24 && s.capY === 219))).toBe(true);
    // Nothing more to do on a second pass (idempotent), and the save round-trips unchanged.
    expect(reclaimTail(g, r)).toBe(0);
    const g2 = deserialize(serialize(g));
    expect(onOther(g2, cmn(g2)).map((x) => x.id)).toEqual(left.map((x) => x.id));
  });

  it('is deterministic: two loads give the same game', () => {
    const a = deserialize(raw());
    const b = deserialize(raw());
    const state = (x: GameState) => JSON.stringify(JSON.parse(serialize(x)).state);
    expect(state(a)).toBe(state(b));
  });

  it('taking back a sub-charter refunds its price less the fee, through the ledger', () => {
    const g0 = rawState();
    const subs = onOther(g0, cmn(g0)).filter((x) => x.operatedBy && x.dep > g0.now + 14 * DAY);
    const paid = subs.reduce((a, x) => a + x.sectors.reduce((b, s) => b + (s.subCost ?? 0), 0), 0);
    expect(paid).toBeGreaterThan(0);
    const cash0 = g0.company.cash;
    const g = deserialize(raw());
    expect(g.company.cash).toBeGreaterThan(cash0 + paid * 0.8);
    expect(Number.isFinite(g.company.cash)).toBe(true);
  });

  it('a week of play: the series stays on CS-TTB, no business passenger on CS-TSM or CS-TTA', () => {
    const g = deserialize(raw());
    advanceTo(g, g.now + 7 * DAY, new Set());
    const r = cmn(g);
    expect(ahead(g, r).filter((x) => x.aircraftId === 'a2' || x.aircraftId === 'a44j')).toEqual([]);
    for (const x of onOther(g, r)) expect(offTail(g, r, x)?.code).not.toBe('free');
  });

  it('choosing another aircraft moves the rotations to it at once', () => {
    const g = deserialize(raw());
    const r = cmn(g);
    // CS-TTA (a 757-200, all economy) chosen instead: the series type follows, the rotations go to it where it is free.
    const err = setSeries(g, r.id, { ...r.series[0], typeId: 'b752', layout: 'all-economy', tail: 'a44j' });
    expect(err).toBeNull();
    const far = ahead(g, r).filter((x) => x.dep > g.now + 3 * DAY);
    expect(far.filter((x) => x.aircraftId === 'a44j').length).toBeGreaterThan(far.length / 2);
  });

  it('the planner after the chosen one: business seats for business passengers, and not another series chosen aircraft', () => {
    const g = deserialize(raw());
    const r = cmn(g);
    const rot = r.rotations.find((x) => x.status === 'planned' && x.dep > g.now + 130 * DAY)!;
    rot.sectors.forEach((s) => (s.bookedJ = 10));
    // CS-TTB busy: a 737 (no business) ranks after any aircraft with business, which here is none; the 757-200 and the
    // 737s rank on type, then use. Another series choosing CS-TTA puts it after the others.
    const oxb = g.network!.routes.rt1;
    oxb.series[0].tail = 'a44j';
    g.fleet[TTB].status = 'stored';
    const list = candidates(g, r, rot);
    expect(list).not.toContain(TTB);
    expect(list.length).toBeGreaterThan(1);
    expect(list[list.length - 1]).toBe('a44j');
    // An aircraft with business seats for the 10 sold comes first.
    const other = list.find((x) => x !== 'a44j')!;
    g.fleet[other].cabin = { ...g.fleet[other].cabin, j: 12, y: g.fleet[other].cabin.y - 12 };
    const last = list.filter((x) => x !== other).slice(-1)[0];
    g.fleet[last].cabin = { ...g.fleet[last].cabin, j: 12, y: g.fleet[last].cabin.y - 12 };
    const again = candidates(g, r, rot);
    expect(new Set(again.slice(0, 2))).toEqual(new Set([other, last]));
  });

  it('a rotation the player moved by hand stays where they put it, until the series is saved with its aircraft again', () => {
    const g = rawState() as GameState;
    const r0 = cmn(g);
    const mine = r0.rotations.find((x) => x.status === 'flights' && x.aircraftId === 'a2' && x.dep > g.now + 20 * DAY)!;
    mine.kept = g.now;
    const g2 = deserialize(JSON.stringify({ format: 'contrail-acmi-save', meta: {}, state: g }));
    const r = cmn(g2);
    const rot = r.rotations.find((x) => x.id === mine.id)!;
    expect(rot.aircraftId).toBe('a2');
    expect(offTail(g2, r, rot)?.code).toBe('kept');
    expect(setSeries(g2, r.id, { ...r.series[0] })).toBeNull();
    expect(rot.kept).toBeUndefined();
    expect(rot.aircraftId).toBe(TTB);
  });

  it('EU261 Art. 10: a downgrade on a route under 1,500 km refunds 30 % of the fare', () => {
    const g = deserialize(raw());
    expect(downgradeShare(cmn(g))).toBe(0.3);
  });

  it('a narrowbody sub-charter has no business cabin: the business passengers are downgraded at departure', () => {
    const g = deserialize(raw());
    const r = cmn(g);
    const rot = r.rotations.find((x) => x.status === 'planned' && x.dep > g.now + 130 * DAY)!;
    rot.sectors.forEach((s) => { s.bookedJ = 8; s.bookedY = 100; });
    // (v0.26: with business sold a premium operator is picked first; this one is an all-economy narrowbody operator.)
    const plain = g.rivals.filter((x) => x.personality !== 'premium' && x.fleet.some((f) => f.typeId === r.series[0].typeId || f.typeId.startsWith('a32') || f.typeId.startsWith('b73'))).sort((a, b) => a.priceFactor - b.priceFactor)[0];
    expect(subcharterRotation(g, r, rot, plain.id)).toBeGreaterThan(0);
    expect(subCapJ(g, rot)).toBe(0);
    const before = g.network!.stats.downgrades;
    const f = g.flights[rot.sectors[0].flightId!];
    onSectorDep(g, f, rot, 0);
    expect(g.network!.stats.downgrades).toBe(before + 1);
    expect(rot.sectors[0].flownJ ?? 0).toBe(0);
  });
});

describe('v0.26 a small retime moves departures in place (route edit, LIS–CMN 15 minutes)', () => {
  it('no cancellations, sub-charters fly at the new time, passengers told, no refunds, the route barely touched', async () => {
    const { editDraft, quoteRouteEdit, applyRouteEdit } = await import('./edit');
    const g = deserialize(raw());
    const route = Object.values(g.network!.routes).find((r) => r.series.length && r.rotations.some((x) => x.sectors.some((s) => s.to === 'CMN')))!;
    const subs = route.rotations.filter((x) => x.operatedBy && (x.status === 'planned' || x.status === 'flights') && x.dep > g.now + 3 * DAY);
    const d = editDraft(g, route.id)!;
    d.series[0] = { ...d.series[0], out: d.series[0].out + 15 };
    const q = quoteRouteEdit(g, route.id, d);
    expect(q.ok).toBe(true);
    expect(q.cancelled).toBe(0);
    expect(q.refunds).toBe(0);
    expect(q.added).toBe(0);
    expect(q.moved).toBeGreaterThan(100);
    expect(q.cost).toBeLessThan(20_000);
    const rep = route.reputation;
    const cash = g.company.cash;
    const deps = new Map(subs.map((x) => [x.id, x.dep] as const));
    expect(applyRouteEdit(g, route.id, d)).toBeNull();
    const r = g.network!.routes[route.id];
    expect(r.reputation).toBeGreaterThan(rep - 0.2);
    expect(cash - g.company.cash).toBeLessThan(20_000);
    for (const x of r.rotations.filter((y) => deps.has(y.id))) {
      expect(x.status === 'planned' || x.status === 'flights').toBe(true);
      expect(x.operatedBy).toBeTruthy();
      expect(x.dep - deps.get(x.id)!).toBe(15);
    }
    // A move of more than an hour still follows the change rules (it costs at short notice).
    const g2 = deserialize(raw());
    const d2 = editDraft(g2, route.id)!;
    d2.series[0] = { ...d2.series[0], out: d2.series[0].out + 90 };
    expect(quoteRouteEdit(g2, route.id, d2).cost).toBeGreaterThan(q.cost);
  }, 120_000);
});

describe('v0.26 a sub-charter with business seats sold goes to an operator with a business cabin', () => {
  it('a narrowbody two-class rotation with business booked: a premium operator, and its business passengers keep the cabin', async () => {
    const { subRival, jSold } = await import('./timetable');
    const { subCapJ } = await import('./tail');
    const g = deserialize(raw());
    const r = cmn(g);
    const s = r.series[0];
    const rot = r.rotations.find((x) => x.status === 'planned' || x.status === 'flights');
    const premium = g.rivals.filter((x) => x.status !== 'ceased' && x.personality === 'premium' && x.fleet.some((f) => f.typeId && /^(b7|a3)/.test(f.typeId)));
    const cheap = subRival(g, s.typeId, false)!;
    expect(cheap).toBeTruthy();
    if (!rot || !premium.length) return;
    rot.sectors[0].bookedJ = Math.max(1, rot.sectors[0].bookedJ);
    expect(jSold(r, rot)).toBe(s.layout !== 'all-economy');
    const rv = subRival(g, s.typeId, true)!;
    const rival = g.rivals.find((x) => x.id === rv)!;
    expect(rival.personality === 'premium' || g.rivals.every((x) => x.personality !== 'premium')).toBe(true);
    const fake = { ...rot, operatedBy: rv };
    expect(subCapJ(g, fake)).toBeGreaterThan(0);
    expect(subCapJ(g, { ...rot, operatedBy: cheap })).toBe(g.rivals.find((x) => x.id === cheap)!.personality === 'premium' ? subCapJ(g, fake) : 0);
  });
});
