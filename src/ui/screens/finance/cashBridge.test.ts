import { describe, expect, it } from 'vitest';
import { cashOnly, post } from '../../../engine/core/ledger';
import { DAY } from '../../../engine/core/time';
import { fixtureGame } from '../../../engine/crew/fixtures';
import { demoFlights } from '../../../engine/dev';
import { advanceTo } from '../../../engine/sim';
import { bridgeBars, bridgeViews, monthBridge, sinceStartBridge } from './cashBridge';

describe('v0.27.5 the Finance cash chart (28 Feb 2029 Chevron: "where did the money come from?")', () => {
  it('every dollar that moves in a month is in one of its bars: start + bars = the cash at its end', () => {
    const g = fixtureGame(5);
    demoFlights(g, undefined, 4, 'revenue');
    const m0 = g.finance.current.month;
    for (let i = 0; i < 40 && g.finance.history.filter((m) => m.month > m0).length < 2 && !g.gameOver; i++) advanceTo(g, g.now + 5 * DAY, new Set());
    const months = [...g.finance.history.filter((m) => m.month > m0), g.finance.current];
    expect(months.length).toBeGreaterThanOrEqual(2);
    for (const m of months) {
      const end = m === g.finance.current ? g.company.cash : m.cashEnd;
      const sum = Object.values(m.cash ?? {}).reduce((s, v) => s + (v ?? 0), 0);
      expect(Math.abs(m.cashStart + sum - end)).toBeLessThan(1);
      expect(monthBridge(m, end, { current: false }).some((s) => s.id === 'other')).toBe(false);
    }
    const closed = months[0];
    expect(closed.cash?.bills ?? 0).toBeLessThan(0);
  });

  it('money in and out land in their own bars, and what an older month cannot split shows as Other', () => {
    const g = fixtureGame(5);
    const st = g.finance.current;
    const c0 = g.company.cash;
    post(g, 'salaries', -300_000);
    cashOnly(g, 900_000, 'clients');
    cashOnly(g, 2_000_000, 'investor');
    const steps = monthBridge(st, g.company.cash, { current: true, due: 1_200_000 });
    expect(steps.map((s) => s.id)).toEqual(['start', 'clients', 'bills', 'investor', 'now', 'due', 'after']);
    expect(steps.find((s) => s.id === 'now')!.to).toBe(c0 + 2_600_000);
    expect(steps.find((s) => s.id === 'after')!.to).toBe(c0 + 1_400_000);
    // A month from before v0.27.5: no split at all, everything is Other.
    const old = monthBridge({ month: st.month, cashStart: 1_000_000 }, 1_500_000, { current: false });
    expect(old.map((s) => [s.id, s.value])).toEqual([['start', 1_000_000], ['other', 500_000], ['now', 1_500_000]]);
  });

  it('since you started: the starting cash, the losses, then the money that is not profit (the 28 Feb save)', () => {
    const fin = {
      history: [{ month: 100, lines: { acmiRevenue: 1_000_000, salaries: -2_000_000 }, bh: 0, cashStart: 3_000_000, cashEnd: 2_000_000, closed: true }],
      current: { month: 101, lines: { acmiRevenue: 500_000, rent: -300_000 }, bh: 0, cashStart: 2_000_000, cashEnd: 2_000_000, closed: false },
    };
    const s = sinceStartBridge(fin, 9_000_000);
    expect(s.map((x) => [x.id, x.value])).toEqual([['start', 3_000_000], ['profit', -800_000], ['notProfit', 6_800_000], ['now', 9_000_000]]);
    expect(s[1].label).toBe('All losses');
    expect(bridgeViews(fin)).toEqual(['month', 'all']);
  });

  it('bars share one axis with zero on it, inside the track', () => {
    const steps = monthBridge({ month: 100, cashStart: -1_000_000, cash: { clients: 4_000_000, bills: -1_000_000 } }, 2_000_000, { current: true, due: 3_000_000 });
    const bars = bridgeBars(steps);
    for (const b of bars) {
      expect(b.left).toBeGreaterThanOrEqual(0);
      expect(b.left + b.width).toBeLessThanOrEqual(100.0001);
      expect(b.zero).toBeCloseTo(bars[0].zero);
    }
    expect(bars[0].zero).toBeGreaterThan(0);
  });
});
