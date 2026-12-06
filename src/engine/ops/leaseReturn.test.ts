// v0.7 lease returns (UPDATE-0.7.md §F6.6): the 120-day notice, extensions, the return ferry and check, return costs.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { addFlight, removeFlights } from '../core/entities';
import { DAY, fmtDayRel, monthKey, monthStart } from '../core/time';
import type { Aircraft, GameState } from '../core/types';
import { leased, newGame, run } from '../contracts/testkit';
import { resolveDecision } from './events';
import { chooseLease, dailyLeases, earlyReturnQuote, leaseView, returnEarly, returnQuote } from './leaseReturn';
import { leastUsed } from './sale';
import { missCheck } from './maintenance';
import { onLeaseEnd } from './market';
import { fixedCosts } from './finance';

const MONTH = 30.44 * DAY;
const line = (g: GameState, cat: 'leaseReturn') => [g.finance.current, ...g.finance.history].reduce((s, st) => s + (st.lines[cat] ?? 0), 0);

/** The startup lease, ending `days` from now (the lessor redelivers at Shannon). */
function ending(seed: number, days: number): { g: GameState; ac: Aircraft } {
  const g = newGame(seed);
  const ac = leased(g);
  if (ac.ownership.kind !== 'dryLeaseIn') throw new Error('no lease');
  ac.ownership.leaseEnd = g.now + days * DAY;
  ac.ownership.returnSite = 'SNN';
  ac.ownership.deposit = 456_000;
  ac.ownership.noticeGiven = false;
  return { g, ac };
}

describe('the lease notice', () => {
  // v0.17: the v0.16 extension factors (0.97 / 0.92); the v0.17 tightness factor is tested in leaseReturn017.test.ts.
  beforeAll(() => { (BAL.v017 as { on: boolean }).on = false; });
  afterAll(() => { (BAL.v017 as { on: boolean }).on = true; });
  it('120 days before the end: one decision (extend 12 by default, extend 36, return) with live quotes; the default extends at × 0.97 × index', () => {
    const { g, ac } = ending(3, 125);
    dailyLeases(g);
    expect(g.decisions.filter((d) => d.kind === 'leaseEnd')).toHaveLength(0);
    g.now += 6 * DAY;
    dailyLeases(g);
    dailyLeases(g);
    const ds = g.decisions.filter((d) => d.kind === 'leaseEnd');
    expect(ds).toHaveLength(1);
    const d = ds[0];
    // v0.12.1 (D13) the end date, 120 days out, names its year when it falls in another year.
    expect(d.title).toBe(`Lease of ${ac.reg} ends ${fmtDayRel((ac.ownership as { leaseEnd: number }).leaseEnd, g.now)}`);
    expect(fmtDayRel(g.now + 400 * DAY, g.now)).toMatch(/\d{4}$/);
    expect(d.defaultOption).toBe('extend12');
    expect(d.options.map((o) => o.id)).toEqual(['extend12', 'extend36', 'return']);
    expect(d.expires).toBe(g.now + 14 * DAY);
    // −3% / −8% at a market index of 1 (the index moves the rent too).
    expect(d.body).toMatch(/^AerCap offers 12 months at \$\d+K \([−+]\d+%\) or 36 months at \$\d+K \([−+]\d+%\)\. Returning costs about \$.* at Shannon/);
    const v = leaseView(g, ac.id)!;
    expect(v.decisionId).toBe(d.id);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    const rent0 = own.rentPerMonth;
    const end0 = own.leaseEnd;
    expect(resolveDecision(g, d.id, 'extend12').ok).toBe(true);
    // v0.14.1 (M3) the new rent from the old lease end; until then the old one.
    expect(own.rentPerMonth).toBe(rent0);
    expect(own.nextRent).toEqual({ from: end0, rent: Math.round((rent0 * 0.97 * g.market.narrowIndex) / 1000) * 1000, index: g.market.narrowIndex });
    expect(own.leaseEnd).toBe(Math.round(end0 + 12 * MONTH));
    expect(own.noticeGiven).toBe(false);
    expect(g.stats.leaseExtensions).toBe(1);
    expect(g.decisions.filter((x) => x.kind === 'leaseEnd')).toHaveLength(0);
    expect(g.queue.some((e) => e.type === 'lease.end' && e.id === ac.id && e.t === own.leaseEnd)).toBe(true);
  });
});

describe('return quote', () => {
  it('check by body, half-life beyond 50% of the C interval (× 0.5), cabin back as delivered, white repaint unless white; deposit separate', () => {
    const { g, ac } = ending(4, 200);
    ac.maint.fhSinceC = 0.8 * BAL.cCheckFH.narrow;
    ac.maint.lastC = g.now;
    const q = returnQuote(g, ac.id)!;
    const half = Math.round(((0.8 - 0.5) * BAL.checkCost.C[0] * 0.5) / 1000) * 1000;
    expect(q.lines).toEqual([
      { label: 'Return check', amount: 180_000 },
      { label: 'Half-life compensation', amount: half },
      { label: 'Strip and white repaint', amount: 180_000 },
    ]);
    expect(q).toMatchObject({ site: 'SNN', deposit: 456_000, checkDays: 7, total: 360_000 + half });
    expect(q.ferry.map((l) => `${l.from}-${l.to}`)).toEqual(['LIS-SNN']);
    // White and refitted: no repaint, the cabin goes back.
    ac.livery = 'white';
    ac.cabin = { j: 12, w: 0, y: 156, total: 168, label: '12J/156Y', layout: 'two-class' };
    const q2 = returnQuote(g, ac.id)!;
    expect(q2.lines.map((l) => l.label)).toEqual(['Return check', 'Half-life compensation', 'Cabin back to all-economy']);
    expect(q2.lines[2].amount).toBe(30_000); // v0.7.4 a quick reconfiguration back to 180Y
    expect(returnQuote(g, Object.values(g.fleet).find((a) => a.ownership.kind === 'owned')!.id)).toBeNull();
  });
});

describe('return quote over a long lease', () => {
  // v0.17: the v0.16 extension factors (0.97 / 0.92); the v0.17 tightness factor is tested in leaseReturn017.test.ts.
  beforeAll(() => { (BAL.v017 as { on: boolean }).on = false; });
  afterAll(() => { (BAL.v017 as { on: boolean }).on = true; });
  it('a 54-month A320 lease: the C-checks during the lease reset the half-life share, so the return lands in $0.3–1.2M', () => {
    const { g, ac } = ending(4, Math.round(54 * 30.44));
    ac.maint.lastC = g.now - 150 * DAY;
    ac.maint.fhSinceC = 1_200;
    const q = returnQuote(g, ac.id)!;
    expect(q.total).toBeGreaterThanOrEqual(300_000);
    expect(q.total).toBeLessThanOrEqual(1_200_000);
    // Lease end just before the second C-check is due: close to a full interval used, never above it.
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    own.leaseEnd = ac.maint.lastC + 2 * 24 * MONTH - 10 * DAY;
    const half = returnQuote(g, ac.id)!.lines.find((l) => l.label === 'Half-life compensation')!.amount;
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThanOrEqual(0.5 * BAL.checkCost.C[0] * 0.5);
  });

  it('extensions move the rent by the market index since signing, not by the index again', () => {
    const { g, ac } = ending(4, 100);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    own.index = 1.15;
    g.market.narrowIndex = 1.15;
    const rent0 = own.rentPerMonth;
    expect(leaseView(g, ac.id)!.options[0].rent).toBe(Math.round((rent0 * 0.97) / 1000) * 1000);
    expect(chooseLease(g, ac.id, 'extend12').ok).toBe(true);
    expect(own.index).toBe(1.15);
  });
});

describe('returning the aircraft', () => {
  it('books a ferry and a check ending at the lease end; costs at the start; deposit back and the aircraft gone at the end', () => {
    const { g, ac } = ending(5, 40);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    const r = chooseLease(g, ac.id, 'return');
    if (!r.ok) throw new Error(r.error);
    const ret = ac.returning!;
    const m = g.maintenance[ret.maintId];
    expect(m).toMatchObject({ kind: 'return', at: 'SNN', leaseReturn: true, end: own.leaseEnd, start: own.leaseEnd - 7 * DAY });
    expect(ret.ferryIds.length).toBe(1);
    expect(g.flights[ret.ferryIds[0]]).toMatchObject({ kind: 'ferry', purpose: 'return', from: 'LIS', to: 'SNN' });
    expect(g.messages[0].title).toBe(`Lease return booked: ${ac.reg}`);
    expect(chooseLease(g, ac.id, 'return').ok).toBe(false);
    const quote = ret.quote;
    const cash0 = g.company.cash;
    run(g, m.start + 60);
    expect(m.status).toBe('inWork');
    expect(line(g, 'leaseReturn')).toBe(-quote);
    run(g, m.end + 60);
    expect(g.fleet[ac.id]).toBeUndefined();
    expect(g.stats.leaseReturns).toBe(1);
    const msg = g.messages.find((x) => x.title === `${ac.reg} returned to AerCap`)!;
    expect(msg.body).toMatch(/^Redelivered at Shannon after a 7-day return check\. Return costs \$.*Deposit \$456K refunded\./);
    expect(line(g, 'leaseReturn')).toBe(-quote);
    // The deposit came back (other cash flows aside, cash rose by at least most of it at the end).
    expect(g.company.cash).toBeGreaterThan(cash0 - quote - 3_000_000);
  });

  it('refuses a return that clashes with flights; extending later unbooks a planned return', () => {
    const { g, ac } = ending(6, 60);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    const f = addFlight(g, { no: 'T1', aircraftId: ac.id, contractId: null, kind: 'ferry', from: 'LIS', to: 'FAO', std: own.leaseEnd - 3 * DAY, sta: own.leaseEnd - 3 * DAY + 60 });
    const bad = chooseLease(g, ac.id, 'return');
    expect(bad.ok ? '' : bad.error).toMatch(/^Clashes with 1 flight from .*: move them first$/);
    removeFlights(g, [f.id]);
    const r = chooseLease(g, ac.id, 'return');
    if (!r.ok) throw new Error(r.error);
    const m = g.maintenance[ac.returning!.maintId];
    expect(chooseLease(g, ac.id, 'extend36').ok).toBe(true);
    expect(ac.returning).toBeUndefined();
    expect(m.status).toBe('cancelled');
  });
});

describe('v0.7.2 returning a lease early', () => {
  it('fee = max(3, half the months left) × rent; 30 days notice; the default end is the first free day after it', () => {
    const { g, ac } = ending(3, 400);
    if (ac.ownership.kind !== 'dryLeaseIn') throw new Error('no lease');
    const rent = ac.ownership.rentPerMonth;
    const q = earlyReturnQuote(g, ac.id);
    expect(q.ok).toBe(true);
    expect(q.end).toBeGreaterThanOrEqual(g.now + 30 * DAY);
    const months = (ac.ownership.leaseEnd - q.end) / MONTH;
    expect(q.fee).toBe(Math.round((Math.max(3, 0.5 * months) * rent) / 1000) * 1000);
    expect(q.net).toBe(q.rentSaved + q.deposit - q.fee - q.returnCosts.total);
    expect(earlyReturnQuote(g, ac.id, g.now + 10 * DAY).ok).toBe(false);
    // Under 90 days left: the normal return.
    const short = ending(3, 80);
    expect(earlyReturnQuote(short.g, short.ac.id).why).toMatch(/normal return/);
  });

  it('books the return check ending on the new date; the fee is posted when it starts; the aircraft leaves at the end', () => {
    const { g, ac } = ending(4, 400);
    const q = earlyReturnQuote(g, ac.id);
    const r = returnEarly(g, ac.id, q.end);
    if (!r.ok) throw new Error(r.error);
    expect(ac.ownership.kind === 'dryLeaseIn' && ac.ownership.leaseEnd).toBe(q.end);
    expect(ac.returning?.earlyFee).toBe(q.fee);
    expect(g.stats.earlyReturns).toBe(1);
    const m = g.maintenance[ac.returning!.maintId];
    run(g, m.start + 60);
    expect(line(g, 'leaseReturn')).toBe(-(m.cost + q.fee));
    run(g, m.end + 60);
    expect(g.fleet[ac.id]).toBeUndefined();
  });

  it('signed work after the ferry out blocks it and is named', () => {
    const { g, ac } = ending(5, 400);
    const t = g.now + 40 * DAY;
    addFlight(g, { no: 'AW9', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'FAO', std: t, sta: t + 60 });
    const q = earlyReturnQuote(g, ac.id, g.now + 35 * DAY);
    expect(q.ok).toBe(false);
    expect(q.blockers[0]).toMatch(/^Other flights: 1 leg after/);
    expect(earlyReturnQuote(g, ac.id).end).toBeGreaterThan(t);
  });
});

describe('v0.7.2 which one? (least used)', () => {
  it('orders by block hours a day over the last 90 days, lowest first', () => {
    const g = newGame(3);
    const [a, b] = Object.values(g.fleet);
    const today = Math.floor(g.now / DAY);
    a.bhDays = [[today - 10, 600], [today - 5, 600]];
    b.bhDays = [[today - 10, 60]];
    a.deliveredAt = b.deliveredAt = g.now - 200 * DAY;
    a.bhSince = b.bhSince = today - 200;
    const rows = leastUsed(g, 'any');
    expect(rows.map((x) => x.aircraftId)).toEqual([b.id, a.id]);
    expect(rows[1].bh90).toBe(20);
    expect(leastUsed(g, 'leased').every((x) => g.fleet[x.aircraftId].ownership.kind === 'dryLeaseIn')).toBe(true);
    // Entries older than 90 days do not count.
    b.bhDays = [[today - 120, 6000]];
    expect(leastUsed(g, 'any').find((x) => x.aircraftId === b.id)!.bh90).toBe(0);
  });

  it('idle most of 90 days then busy for 6 ranks as little used; fresh tracking is not enough history', () => {
    const g = newGame(3);
    const [a, b] = Object.values(g.fleet);
    const today = Math.floor(g.now / DAY);
    a.deliveredAt = b.deliveredAt = g.now - 200 * DAY;
    a.bhSince = b.bhSince = today - 200;
    a.bhDays = Array.from({ length: 6 }, (_, i) => [today - i, 360] as [number, number]); // 36 BH in the last 6 days
    b.bhDays = Array.from({ length: 90 }, (_, i) => [today - i, 300] as [number, number]); // 450 BH over 90 days
    const rows = leastUsed(g, 'any');
    expect(rows[0].aircraftId).toBe(a.id);
    expect(rows[0].days).toBe(90);
    // An older save loaded today: no history yet, so nothing is named as least used.
    a.bhSince = b.bhSince = today;
    expect(leastUsed(g, 'any').every((x) => !x.enough)).toBe(true);
  });
});

describe('v0.12.1 a return that falls through', () => {
  it('an early return whose check is missed: the lease end goes back, the rent runs again in full, no fee', () => {
    const { g, ac } = ending(4, 400);
    if (ac.ownership.kind !== 'dryLeaseIn') throw new Error('no lease');
    const was = ac.ownership.leaseEnd;
    const rent = ac.ownership.rentPerMonth;
    const q = earlyReturnQuote(g, ac.id);
    if (!returnEarly(g, ac.id, q.end).ok) throw new Error('not booked');
    expect(ac.returning?.wasEnd).toBe(was);
    const m = g.maintenance[ac.returning!.maintId];
    run(g, m.start - 2 * DAY);
    missCheck(g, m, 'test: it could not get there');
    run(g, q.end + 45 * DAY);
    expect(g.fleet[ac.id]).toBeDefined();
    expect(ac.ownership.leaseEnd).toBe(was);
    expect(line(g, 'leaseReturn')).toBe(0);
    // A month after the early date: the full rent, not $0.
    const k = monthKey(q.end) + 1;
    expect(g.finance.history.find((st) => st.month === k)?.lines.rent).toBe(-rent);
    expect(g.messages.some((x) => x.title === `Lease return slipped: ${ac.reg}` && x.body.includes('early return is off'))).toBe(true);
  });
  it('a normal return whose check is missed: the lease-end choice comes again, and at the end it is never handed back free', () => {
    const { g, ac } = ending(3, 40);
    if (ac.ownership.kind !== 'dryLeaseIn') throw new Error('no lease');
    ac.ownership.noticeGiven = true;
    g.decisions.length = 0;
    if (!chooseLease(g, ac.id, 'return').ok) throw new Error('not booked');
    const m = g.maintenance[ac.returning!.maintId];
    run(g, m.start - 3 * DAY);
    missCheck(g, m, 'test: the ferry fell through');
    dailyLeases(g);
    expect(ac.returning).toBeUndefined();
    expect(ac.ownership.noticeGiven).toBe(false);
    // The next day's pass asks again.
    dailyLeases(g);
    expect(ac.ownership.noticeGiven).toBe(true);
    expect(g.decisions.some((d) => d.kind === 'leaseEnd' && d.data?.aircraftId === ac.id)).toBe(true);
    // Nobody answers and the decision is dropped: at the end it rolls on a month at +10%, still ours.
    g.decisions.length = 0;
    const rent = ac.ownership.rentPerMonth;
    const end = ac.ownership.leaseEnd;
    g.now = end;
    onLeaseEnd(g, { t: end, kind: 'lease.end', id: ac.id } as never);
    expect(g.fleet[ac.id]).toBeDefined();
    expect(ac.ownership.rentPerMonth).toBe(Math.round(rent * 1.1));
    expect(ac.ownership.leaseEnd).toBeGreaterThan(end);
    expect(ac.ownership.noticeGiven).toBe(false);
  });
  it('an aircraft still with us after its lease end pays holdover rent (+10%), never $0', () => {
    const { g, ac } = ending(3, 400);
    if (ac.ownership.kind !== 'dryLeaseIn') throw new Error('no lease');
    const k = monthKey(g.now) + 2;
    ac.ownership.leaseEnd = g.now - DAY;
    expect(fixedCosts(g, k).rent).toBeGreaterThanOrEqual(Math.round(ac.ownership.rentPerMonth * 1.1) - 1);
  });
});

describe('v0.14.1 lease money (M1, M3, M6)', () => {
  it('M1 a return with the C-check due and not done pays for the check; one booked before the return restarts the clock', () => {
    const { g, ac } = ending(4, 200);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    const interval = 24 * MONTH;
    ac.maint.fhSinceC = 0;
    const halfAt = (f: number) => {
      ac.maint.lastC = own.leaseEnd - f * interval;
      const q = returnQuote(g, ac.id)!;
      return { half: q.lines.find((l) => l.label === 'Half-life compensation')?.amount ?? 0, check: q.lines.find((l) => l.label === 'C-check due before the return')?.amount ?? 0, total: q.total };
    };
    const at99 = halfAt(0.99);
    expect(at99.half).toBeGreaterThan(0);
    expect(at99.check).toBe(0);
    // Past 100 % (inside the overdue tolerance): never cheaper than at 99 % (was $0 half-life, the check skipped).
    for (const f of [1.01, 1.05, 1.09]) {
      const q = halfAt(f);
      expect(q.check).toBe(Math.round(BAL.checkCost.C[0] * (1 - BAL.cReserveCover)));
      expect(q.half).toBe(0);
      expect(q.total).toBeGreaterThan(at99.total);
    }
    // A C-check booked to end before the return restarts the clock: a small share, no check line.
    ac.maint.lastC = own.leaseEnd - 1.05 * interval;
    g.maintenance['mx-c'] = { id: 'mx-c', aircraftId: ac.id, kind: 'C', at: 'LIS', start: own.leaseEnd - 60 * DAY, end: own.leaseEnd - 46 * DAY, cost: 350_000, status: 'planned', planned: true, ev: 0 } as never;
    const q = returnQuote(g, ac.id)!;
    expect(q.lines.map((l) => l.label)).not.toContain('C-check due before the return');
    expect(q.lines.map((l) => l.label)).not.toContain('Half-life compensation');
  });

  it('M3 an extension agreed 100 days ahead bills the old rent until the old end, the new one after', () => {
    const { g, ac } = ending(4, 100);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    g.market.narrowIndex = 1.2;
    const rent0 = own.rentPerMonth;
    const end0 = own.leaseEnd;
    const k = monthKey(g.now);
    const before = fixedCosts(g, k).rent;
    const before1 = fixedCosts(g, k + 1).rent;
    expect(chooseLease(g, ac.id, 'extend12').ok).toBe(true);
    const rent1 = own.nextRent!.rent;
    expect(rent1).toBeGreaterThan(rent0);
    // This month and the months before the old end: unchanged (was the new rent at once).
    expect(fixedCosts(g, k).rent).toBe(before);
    expect(fixedCosts(g, k + 1).rent).toBe(before1);
    // The month of the old end: split at it; after it: the new rent.
    const kEnd = monthKey(end0);
    const a = monthStart(kEnd), b = monthStart(kEnd + 1);
    const split = rent0 * ((end0 - a) / (b - a)) + rent1 * ((b - end0) / (b - a));
    expect(Math.abs(fixedCosts(g, kEnd).rent - split)).toBeLessThanOrEqual(1);
    expect(fixedCosts(g, kEnd + 1).rent).toBe(rent1);
    // At the old end it takes over, with the month still billed at both.
    g.now = end0 + DAY;
    dailyLeases(g);
    expect(own.rentPerMonth).toBe(rent1);
    expect(own.nextRent).toBeUndefined();
    expect(Math.abs(fixedCosts(g, kEnd).rent - split)).toBeLessThanOrEqual(1);
    // One extension at a time.
    expect(chooseLease(g, ac.id, 'extend12').ok).toBe(true);
    expect(chooseLease(g, ac.id, 'extend36').ok).toBe(false);
  });

  it('M3 the +10 % roll at the lease end runs from that day, not over the whole month', () => {
    const { g, ac } = ending(3, 20);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    const rent0 = own.rentPerMonth;
    const end = own.leaseEnd;
    g.now = end;
    onLeaseEnd(g, { t: end, kind: 'lease.end', id: ac.id } as never);
    const k = monthKey(end);
    const a = monthStart(k), b = monthStart(k + 1);
    const want = rent0 * ((end - a) / (b - a)) + Math.round(rent0 * 1.1) * ((b - end) / (b - a));
    expect(Math.abs(fixedCosts(g, k).rent - want)).toBeLessThanOrEqual(1);
  });

  it('M6 an extension never goes under the type\'s rent floor (an old A330-200: $150K)', () => {
    const { g, ac } = ending(4, 100);
    const own = ac.ownership as Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;
    ac.typeId = 'a332';
    own.rentPerMonth = 110_000;
    own.index = 1;
    g.market.wideIndex = 1;
    const v = leaseView(g, ac.id)!;
    expect(v.options[0].rent).toBe(150_000);
    expect(v.options[1].rent).toBe(150_000);
  });
});
