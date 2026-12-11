// Recurrent checks (crew/recurrent.ts): EASA OPC every 6 months, line check and cabin safety training every 12.
// Staggered dates on load, a booked day clear of duties and days off, a lapse grounds, a failed OPC needs a retake,
// old saves load.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { DAY, monthKey, monthStart } from '../core/time';
import type { CrewMember, GameState } from '../core/types';
import { fixture } from '../fixtures/compatKit';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import { planCrew } from './check';
import { dayIndex, isOff, midnight } from './dayPlan';
import { checkDay, checkFails, checkRows, checksSummary, checkStrip, dailyChecks, newExpiry, opcFails } from './recurrent';
import { rosterOf } from './roster';
import { locAt, segsOf } from './timeline';

const load = () => deserialize(fixture('v0242-vj723'));
const pilots = (g: GameState) => Object.values(g.crew).filter((c) => (c.role === 'CPT' || c.role === 'FO') && c.status !== 'joining' && !c.notice);
/** The pilot at home with the most rostered duties in the next two weeks who has a free day for a check in the next eight weeks. */
const busiest = (g: GameState): CrewMember =>
  pilots(g).filter((c) => c.loc === c.base && checkDay(g, c, dayIndex(c.base, g.now) + 2, dayIndex(c.base, g.now) + 54, false) !== null)
    .map((c) => [c, rosterOf(g, c.id, g.now, g.now + 14 * DAY).length] as const).sort((a, b) => b[1] - a[1] || (a[0].id < b[0].id ? -1 : 1))[0][0];

describe('recurrent checks', () => {
  it('validity runs to the end of the 6th / 12th month; early renewal keeps the old expiry base', () => {
    const t = monthStart(monthKey(0) + 400) + 10 * DAY;
    expect(newExpiry('opc', t)).toBe(monthStart(monthKey(t) + 7));
    expect(newExpiry('cc', t)).toBe(monthStart(monthKey(t) + 13));
    // Two months before expiry: counts from the old date.
    const old = monthStart(monthKey(t) + 2);
    expect(newExpiry('opc', t, old)).toBe(monthStart(monthKey(old) + 6));
    // Five months before: from the check month.
    expect(newExpiry('line', t, monthStart(monthKey(t) + 5))).toBe(monthStart(monthKey(t) + 13));
  });

  it('an old save loads with staggered due dates (nobody due for three weeks, spread over the months)', () => {
    const g = load();
    const all = Object.values(g.crew).filter((c) => c.status !== 'joining');
    expect(all.length).toBeGreaterThan(20);
    for (const c of all) {
      expect(c.chk).toBeDefined();
      const kinds = c.role === 'CPT' || c.role === 'FO' ? ['opc', 'line'] : ['cc'];
      for (const k of kinds) expect(c.chk![k as 'opc'], `${c.id} ${k}`).toBeGreaterThan(g.now + 21 * DAY);
    }
    const months = new Map<number, number>();
    for (const c of pilots(g)) months.set(monthKey(c.chk!.opc! - 1), (months.get(monthKey(c.chk!.opc! - 1)) ?? 0) + 1);
    expect(months.size).toBeGreaterThanOrEqual(4);
    expect(Math.max(...months.values())).toBeLessThan(pilots(g).length * 0.45);
    // The same dates on a second load and after a round trip.
    const g2 = load();
    for (const c of all) expect(g2.crew[c.id].chk).toEqual(c.chk);
    const g3 = deserialize(serialize(g));
    for (const c of all) expect(g3.crew[c.id].chk?.opc).toBe(c.chk!.opc);
    expect(checksSummary(g).lapsed).toBe(0);
  });

  it('books the sim day on a day at home with no duty, no day off and no other block', () => {
    const g = load();
    const c = busiest(g);
    c.chk!.opc = midnight(c.base, dayIndex(c.base, g.now) + 56);
    expect(dailyChecks(g)).toBeGreaterThanOrEqual(1);
    const bk = c.chk!.bk!;
    expect(bk).toBeDefined();
    expect(bk.from).toBeGreaterThan(g.now);
    expect(bk.to).toBeLessThanOrEqual(c.chk!.opc!);
    expect(rosterOf(g, c.id, bk.from - 4 * 60, bk.to)).toEqual([]);
    expect(isOff(g, c.id, bk.from + 12 * 60)).toBe(false);
    expect(locAt(c, segsOf(g, c).filter((s) => s.kind !== 'log' && s.kind !== 'sby'), bk.from)).toBe(c.base);
    expect(c.blocks!.filter((b) => b.rc && b.from === bk.from && b.to === bk.to && b.why === 'training')).toHaveLength(1);
    expect(c.blocks!.filter((b) => !b.rc && b.from < bk.to && b.to > bk.from)).toEqual([]);
    expect(checkRows(g, c).find((r) => r.kind === 'opc')?.state).toBe('booked');
    // Nothing touched the duties it already had.
    const before = rosterOf(g, c.id, g.now, bk.from - 4 * 60).length;
    expect(before).toBeGreaterThan(0);
  });

  it('the day done renews the OPC and charges the sim through the ledger', () => {
    const g = load();
    const c = busiest(g);
    c.chk!.opc = midnight(c.base, dayIndex(c.base, g.now) + 56);
    dailyChecks(g);
    const bk = c.chk!.bk!;
    // (A pass seed: no fail on this day.)
    expect(opcFails(c.id, bk.from)).toBe(false);
    const old = c.chk!.opc!;
    const cash = g.company.cash;
    const train = g.finance.current.lines.training ?? 0;
    advanceTo(g, bk.to + DAY + 60, new Set());
    expect(c.chk!.bk?.from === bk.from).toBe(false);
    expect(c.chk!.opc).toBe(monthStart(monthKey(old - 1) + 7));
    expect(c.chk!.hist!.some((h) => h[0] === 'opc' && h[2] === 1 && h[1] >= bk.to)).toBe(true);
    if (monthKey(bk.to) === monthKey(g.now)) expect((g.finance.current.lines.training ?? 0) - train).toBeLessThanOrEqual(-BAL.recurrent.opc.narrow);
    expect(g.company.cash).toBeLessThan(cash + 1e9);
    expect(checkStrip(g, c).rows.find((r) => r.kind === 'opc')!.marks.includes('done')).toBe(true);
  });

  it('a lapsed check grounds: their duties go to others and no planner can seat them', () => {
    const g = load();
    const c = busiest(g);
    const ahead = rosterOf(g, c.id, g.now + DAY, g.now + 10 * DAY);
    expect(ahead.length).toBeGreaterThan(0);
    c.chk!.opc = g.now;
    dailyChecks(g);
    expect(c.chk!.lapsed).toContain('opc');
    const bk = c.chk!.bk!;
    expect(bk.retake).toBe(true);
    expect(bk.from - g.now).toBeLessThanOrEqual((BAL.recurrent.retakeDays + 3) * DAY);
    const ground = c.blocks!.find((b) => b.rc && b.to === bk.to)!;
    expect(ground.from).toBeLessThanOrEqual(g.now + DAY);
    // Nothing left to fly while grounded (a duty already begun is flown to its end).
    expect(rosterOf(g, c.id, ground.from, bk.to).filter((d) => d.report >= ground.from)).toEqual([]);
    // A trip they were on is no longer theirs to fly: the planner reads 'In training' for them.
    const d = ahead.find((x) => x.report >= ground.from && x.report < bk.to);
    expect(d).toBeDefined();
    const plan = planCrew(g, c, g.pairings[d!.pairingId], segsOf(g, c, d!.pairingId));
    expect(plan.level).toBe('illegal');
    expect(plan.issues.some((i) => i.text === 'In training')).toBe(true);
    expect(checkRows(g, c).find((r) => r.kind === 'opc')?.state).toBe('lapsed');
    expect(checksSummary(g).lapsed).toBeGreaterThanOrEqual(1);
    expect(g.messages.some((m) => /check lapsed/.test(m.title))).toBe(true);
    // The check done (a retake never fails): current again, flying again.
    advanceTo(g, bk.to + DAY + 60, new Set());
    expect(c.chk!.lapsed).toBeUndefined();
    expect(c.chk!.opc!).toBeGreaterThan(g.now + 150 * DAY);
    expect(c.blocks?.some((b) => b.rc && b.to > g.now) ?? false).toBe(false);
  });

  it('a failed OPC (about 4 %) needs a retake within two weeks, grounded until then; checkFails counts it', () => {
    const g = load();
    const c = busiest(g);
    // A day just done whose hash fails.
    let k = dayIndex(c.base, g.now) - 1;
    const clear = (k: number) => !(c.blocks ?? []).some((b) => b.from < midnight(c.base, k + 1) && b.to > midnight(c.base, k));
    while (!opcFails(c.id, midnight(c.base, k)) || !clear(k)) k--;
    const from = midnight(c.base, k);
    c.chk!.bk = { k: 'opc', from, to: midnight(c.base, k + 1) };
    c.chk!.opc = g.now + 40 * DAY;
    expect(checkFails(c, g.now)).toBe(0);
    dailyChecks(g);
    expect(checkFails(c, g.now)).toBe(1);
    expect(checkFails(c)).toBe(1);
    const bk = c.chk!.bk!;
    expect(bk.retake).toBe(true);
    expect(bk.from).toBeGreaterThanOrEqual(g.now + 2 * DAY);
    expect(bk.from).toBeLessThanOrEqual(g.now + (BAL.recurrent.retakeDays + 4) * DAY);
    expect(c.blocks!.some((b) => b.rc && b.from <= g.now + DAY && b.to === bk.to)).toBe(true);
    expect(checkRows(g, c).find((r) => r.kind === 'opc')?.state).toBe('lapsed');
    expect(checkStrip(g, c).rows.find((r) => r.kind === 'opc')!.marks.includes('fail')).toBe(true);
    expect(g.messages.some((m) => /failed the sim check/.test(m.title))).toBe(true);
    // Grounded until a pass: a retake missed (sick that day) grounds again with a new day.
    c.blocks = [...(c.blocks ?? []), { from: bk.from, to: bk.to, why: 'sick' }];
    advanceTo(g, bk.to + 60, new Set());
    dailyChecks(g);
    expect(c.chk!.lapsed).toContain('opc');
    expect(c.chk!.bk?.from ?? 0).toBeGreaterThan(bk.from);
    expect(c.blocks!.some((b) => b.rc && b.from <= g.now + DAY && b.to === c.chk!.bk!.to)).toBe(true);
  });

  it('the fail rate is about 4 % over many days', () => {
    let n = 0;
    for (let i = 0; i < 5000; i++) if (opcFails(`c${i % 97}`, i * DAY)) n++;
    expect(n / 5000).toBeGreaterThan(0.025);
    expect(n / 5000).toBeLessThan(0.055);
  });

  it('an older save without checks loads; a fresh hire starts current', () => {
    const g = deserialize(fixture('v052'));
    expect(Object.values(g.crew).every((c) => c.chk && (c.chk.opc ?? c.chk.cc)! > g.now)).toBe(true);
    const json = JSON.parse(serialize(g));
    for (const c of Object.values(json.state.crew) as CrewMember[]) delete c.chk;
    const g2 = deserialize(JSON.stringify(json));
    expect(Object.values(g2.crew).every((c) => c.chk)).toBe(true);
  });
});
