// v0.27.5 (28 Feb 2029 Chevron: "why do I have so much money? Where did the money come from?") the Finance cash
// chart: from the cash at a month's start to the cash now, one bar for each place money came from or went, then the
// month-end bills still to go out. "Since you started": the starting cash, the profit of every month, and the money
// that is not profit (an investor, the bank, deposits, invoices still unpaid). Pure: reads the statements only.

import { statementTotals } from '../../../engine/core/ledger';
import { fmtMonth } from '../../../engine/core/time';
import type { CashKind, Finance, MonthStatement } from '../../../engine/core/types';

export type BridgeId = 'start' | CashKind | 'profit' | 'notProfit' | 'now' | 'due' | 'after';

export interface BridgeStep {
  id: BridgeId;
  label: string;
  /** The change (a bar between two levels) or, for a total, the level itself. */
  value: number;
  from: number;
  to: number;
  /** A level drawn from zero (start, now, after the 1st). */
  total?: boolean;
  /** Not happened yet (the bills due on the 1st). */
  ahead?: boolean;
}

export type BridgeView = 'month' | 'last' | 'all';

const KIND_ORDER: CashKind[] = ['clients', 'bills', 'investor', 'bank', 'aircraft', 'other'];
export const KIND_LABEL: Record<CashKind, string> = {
  clients: 'Paid by clients',
  bills: 'Bills paid',
  investor: 'Investor',
  bank: 'Bank',
  aircraft: 'Aircraft, deposits',
  other: 'Other',
};

/** Smaller than this is not worth a bar. */
const TINY = 500;

/**
 * One month: its start, the money in and out by kind, the cash at its end (this month: now). Money a month before
 * v0.27.5 cannot split goes to "Other". `due` (this month only): the month-end bill still to go out on the 1st.
 */
export function monthBridge(st: Pick<MonthStatement, 'month' | 'cashStart' | 'cash'>, cashEnd: number, opts: { current: boolean; due?: number }): BridgeStep[] {
  const out: BridgeStep[] = [{ id: 'start', label: `Start of ${fmtMonth(st.month).split(' ')[0]}`, value: st.cashStart, from: 0, to: st.cashStart, total: true }];
  const tracked = KIND_ORDER.reduce((s, k) => s + (st.cash?.[k] ?? 0), 0);
  let level = st.cashStart;
  for (const k of KIND_ORDER) {
    const v = (st.cash?.[k] ?? 0) + (k === 'other' ? cashEnd - st.cashStart - tracked : 0);
    if (Math.abs(v) < TINY) continue;
    out.push({ id: k, label: KIND_LABEL[k], value: v, from: level, to: level + v });
    level += v;
  }
  out.push({ id: 'now', label: opts.current ? 'Cash now' : `End of ${fmtMonth(st.month).split(' ')[0]}`, value: cashEnd, from: 0, to: cashEnd, total: true });
  const due = opts.current ? Math.round(opts.due ?? 0) : 0;
  if (due >= TINY) {
    out.push({ id: 'due', label: 'Bills on the 1st', value: -due, from: cashEnd, to: cashEnd - due, ahead: true });
    out.push({ id: 'after', label: 'After the 1st', value: cashEnd - due, from: 0, to: cashEnd - due, total: true, ahead: true });
  }
  return out;
}

/** Since the first month: the starting cash, every month's profit, the money that is not profit, the cash now. */
export function sinceStartBridge(fin: Pick<Finance, 'current' | 'history'>, cashNow: number): BridgeStep[] {
  const months = [...fin.history.filter((m) => m.month < fin.current.month), fin.current].sort((a, b) => a.month - b.month);
  const start = months[0].cashStart;
  const profit = months.reduce((s, m) => s + statementTotals(m.lines).profit, 0);
  const rest = cashNow - start - profit;
  const out: BridgeStep[] = [{ id: 'start', label: `Start ${fmtMonth(months[0].month, true)}`, value: start, from: 0, to: start, total: true }];
  out.push({ id: 'profit', label: profit < 0 ? 'All losses' : 'All profit', value: profit, from: start, to: start + profit });
  if (Math.abs(rest) >= TINY) out.push({ id: 'notProfit', label: 'Not profit', value: rest, from: start + profit, to: cashNow });
  out.push({ id: 'now', label: 'Cash now', value: cashNow, from: 0, to: cashNow, total: true });
  return out;
}

/** The views there is something to show for: last month only once it closed with its cash split (v0.27.5 on). */
export function bridgeViews(fin: Pick<Finance, 'current' | 'history'>): BridgeView[] {
  const last = lastClosed(fin);
  return ['month', ...(last?.cash ? ['last' as const] : []), ...(fin.history.length ? ['all' as const] : [])];
}

export const lastClosed = (fin: Pick<Finance, 'current' | 'history'>): MonthStatement | undefined =>
  fin.history.filter((m) => m.month < fin.current.month).sort((a, b) => b.month - a.month)[0];

/** Bar geometry on one axis (zero included): left and width in % of the track, and where zero is. */
export function bridgeBars(steps: BridgeStep[]): { left: number; width: number; zero: number }[] {
  const lo = Math.min(0, ...steps.flatMap((s) => [s.from, s.to]));
  const hi = Math.max(0, ...steps.flatMap((s) => [s.from, s.to]));
  const span = hi - lo || 1;
  const x = (v: number) => ((v - lo) / span) * 100;
  return steps.map((s) => ({ left: Math.min(x(s.from), x(s.to)), width: Math.abs(x(s.to) - x(s.from)), zero: x(0) }));
}
