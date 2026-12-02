// v0.27 (visuals over text) the pure chart data behind Finance's small pictures: the profit steps on the Profit tile,
// the receivables by how late they are, the credit line's two covenants as meters, the bank's repayments as bars.
// UI only: reads numbers the engine already gives, decides nothing.

import type { GameState } from '../../../engine/core/types';

/** One step of the month's profit: so far, with the wet-lease revenue earned but not yet invoiced, after month end. */
export interface ProfitStep { id: 'now' | 'earned' | 'after'; label: string; value: number }

/**
 * The Profit tile's three bars. `earned` 0 drops the middle one; the month-end bar shows only when the month-end costs
 * change the picture (a cost at least 0.5 away from the bar before it).
 */
export function profitSteps(profit: number, earned: number, afterMonthEnd: number): ProfitStep[] {
  const out: ProfitStep[] = [{ id: 'now', label: 'So far', value: profit }];
  if (earned > 0) out.push({ id: 'earned', label: '+ earned', value: profit + earned });
  if (Math.abs(afterMonthEnd - out[out.length - 1].value) >= 0.5) out.push({ id: 'after', label: 'Month end', value: afterMonthEnd });
  return out;
}

/** Bar geometry of profit steps around one zero line: left offset and width in % of the track, both 0..100. */
export function stepBars(steps: ProfitStep[]): { left: number; width: number; zero: number }[] {
  const lo = Math.min(0, ...steps.map((s) => s.value));
  const hi = Math.max(0, ...steps.map((s) => s.value));
  const span = hi - lo || 1;
  const zero = ((0 - lo) / span) * 100;
  return steps.map((s) => {
    const x = ((s.value - lo) / span) * 100;
    return { left: Math.min(zero, x), width: Math.abs(x - zero), zero };
  });
}

export type AgingId = 'later' | 'week' | 'late' | 'late30';

/** Unpaid invoices by when they are due: later than a week, within a week, overdue, over 30 days overdue. */
export interface AgingBucket { id: AgingId; label: string; amount: number; count: number }

const DAY_MIN = 24 * 60;

export function receivableAging(g: Pick<GameState, 'now'> & { finance: Pick<GameState['finance'], 'receivables'> }): AgingBucket[] {
  const b: Record<AgingId, AgingBucket> = {
    later: { id: 'later', label: 'Later', amount: 0, count: 0 },
    week: { id: 'week', label: 'This week', amount: 0, count: 0 },
    late: { id: 'late', label: 'Late', amount: 0, count: 0 },
    late30: { id: 'late30', label: '30 d+ late', amount: 0, count: 0 },
  };
  for (const r of g.finance.receivables) {
    if (r.paid !== null) continue;
    const late = g.now - r.due;
    const id: AgingId = late >= 30 * DAY_MIN ? 'late30' : late > 0 ? 'late' : -late <= 7 * DAY_MIN ? 'week' : 'later';
    b[id].amount += r.amount;
    b[id].count++;
  }
  return [b.later, b.week, b.late, b.late30];
}

/** A covenant as a meter: the value against its limit, which side is good, and whether it holds. */
export interface CovenantMeter { id: 'cover' | 'debt' | 'security'; label: string; value: number; limit: number; ok: boolean; /** fill share 0..1 of the track */ fill: number; /** the limit's tick 0..1 */ tick: number }

/**
 * The credit line's covenants (engine/finance covenantCheck) as two meters on one scale each: cash cover is good at or
 * above its bill; net debt (or a secured line's drawn balance) good at or under its cap. The track runs to the larger
 * of the two numbers plus a fifth, so both the fill and the tick show.
 */
export function covenantMeters(cov: { liquid: number; bill: number; liquidity: boolean; netDebt: number; debtCap: number; leverage: boolean }, secured: boolean, drawn: number): CovenantMeter[] {
  const meter = (id: CovenantMeter['id'], label: string, value: number, limit: number, ok: boolean): CovenantMeter => {
    const top = Math.max(Math.abs(value), Math.abs(limit), 1) * 1.2;
    const clamp = (x: number) => Math.max(0, Math.min(1, x / top));
    return { id, label, value, limit, ok, fill: clamp(value), tick: clamp(limit) };
  };
  return [
    meter('cover', 'Cash cover', cov.liquid, cov.bill, cov.liquidity),
    secured ? meter('security', 'Security', drawn, cov.debtCap, cov.leverage) : meter('debt', 'Net debt', cov.netDebt, cov.debtCap, cov.leverage),
  ];
}

/** The bank's repayments as bars: each one's share of the largest (0..1). */
export function repayBars(repay: { at: number; amount: number }[]): { at: number; amount: number; share: number }[] {
  const max = Math.max(1, ...repay.map((r) => r.amount));
  return [...repay].sort((a, b) => a.at - b.at).map((r) => ({ ...r, share: r.amount / max }));
}
