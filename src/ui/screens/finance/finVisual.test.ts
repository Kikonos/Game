import { describe, expect, it } from 'vitest';
import { covenantMeters, profitSteps, receivableAging, repayBars, stepBars } from './finVisual';

const D = 24 * 60;

describe('profitSteps', () => {
  it('so far, with earned and after month end', () => {
    expect(profitSteps(514_000, 1_870_000, -55_000).map((s) => [s.id, s.value])).toEqual([['now', 514_000], ['earned', 2_384_000], ['after', -55_000]]);
  });
  it('drops the earned bar with nothing earned and the month-end bar when it changes nothing', () => {
    expect(profitSteps(100, 0, 100).map((s) => s.id)).toEqual(['now']);
    expect(profitSteps(100, 0, 40).map((s) => s.id)).toEqual(['now', 'after']);
  });
  it('bars share one zero line', () => {
    const b = stepBars(profitSteps(500, 0, -500));
    expect(b[0].zero).toBe(50);
    expect(b[0]).toMatchObject({ left: 50, width: 50 });
    expect(b[1]).toMatchObject({ left: 0, width: 50 });
    // all positive: zero at the left edge
    expect(stepBars(profitSteps(10, 30, 20)).map((x) => x.zero)).toEqual([0, 0, 0]);
  });
});

describe('receivableAging', () => {
  it('sorts unpaid invoices by how late they are', () => {
    const now = 100 * D;
    const r = (due: number, amount: number, paid: number | null = null) => ({ due: now + due * D, amount, paid });
    const b = receivableAging({ now, finance: { receivables: [r(20, 1), r(3, 2), r(-2, 4), r(-40, 8), r(-1, 16, 5)] } } as never);
    expect(b.map((x) => [x.id, x.amount, x.count])).toEqual([['later', 1, 1], ['week', 2, 1], ['late', 4, 1], ['late30', 8, 1]]);
  });
});

describe('covenantMeters', () => {
  it('cash cover and net debt, with the limit as a tick', () => {
    const [c, d] = covenantMeters({ liquid: 200, bill: 100, liquidity: true, netDebt: 300, debtCap: 150, leverage: false }, false, 0);
    expect(c).toMatchObject({ id: 'cover', ok: true });
    expect(c.fill).toBeCloseTo(200 / 240);
    expect(c.tick).toBeCloseTo(100 / 240);
    expect(d).toMatchObject({ id: 'debt', ok: false, value: 300, limit: 150 });
    expect(d.fill).toBeCloseTo(300 / 360);
  });
  it('a secured line shows the drawn balance against the borrowing base; a negative net debt fills nothing', () => {
    expect(covenantMeters({ liquid: 1, bill: 1, liquidity: true, netDebt: 0, debtCap: 50, leverage: true }, true, 40)[1]).toMatchObject({ id: 'security', value: 40, limit: 50 });
    expect(covenantMeters({ liquid: 1, bill: 1, liquidity: true, netDebt: -500, debtCap: 0, leverage: true }, false, 0)[1].fill).toBe(0);
  });
});

describe('repayBars', () => {
  it('in date order, each against the largest', () => {
    expect(repayBars([{ at: 20, amount: 50 }, { at: 10, amount: 100 }])).toEqual([{ at: 10, amount: 100, share: 1 }, { at: 20, amount: 50, share: 0.5 }]);
  });
});
