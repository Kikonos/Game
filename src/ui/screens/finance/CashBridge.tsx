// v0.27.5 (28 Feb 2029 Chevron: "why do I have so much money? Where did the money come from?") Finance's cash chart:
// one bar for each place cash came from or went, from the month's start to the cash now, then the bills due on the
// 1st. "Since you started": the starting cash, the profit of every month, the money that is not profit. Data: cashBridge.ts.

import { useState } from 'react';
import type { GameState } from '../../../engine/core/types';
import { Help } from '../../components/Help';
import { Card, Seg } from '../../components/ui';
import { money } from '../../format';
import { type BridgeStep, type BridgeView, bridgeBars, bridgeViews, lastClosed, monthBridge, sinceStartBridge } from './cashBridge';

const NOTE: Record<BridgeView, string[]> = {
  month: [
    'Clients pay their invoices about a month after the work. So cash is highest just before the month-end bills.',
    'Bills on the 1st: rent, salaries, insurance and overhead for this month. They go out when the month ends.',
  ],
  last: ['Where last month\'s cash came from and went.'],
  all: [
    'Profit is revenue minus costs, month by month.',
    'Not profit: money from an investor, loans and the credit line, lease deposits paid or returned, and invoices still unpaid.',
  ],
};

const tone = (s: BridgeStep) => (s.total ? (s.to < 0 ? 'bad' : 'total') : s.value < 0 ? 'out' : 'in');

export function CashBridge({ g, due }: { g: GameState; due: number }) {
  const views = bridgeViews(g.finance);
  const [pick, setPick] = useState<BridgeView>('month');
  const view = views.includes(pick) ? pick : 'month';
  const last = lastClosed(g.finance);
  const steps = view === 'all' ? sinceStartBridge(g.finance, g.company.cash)
    : view === 'last' && last ? monthBridge(last, last.cashEnd, { current: false })
      : monthBridge(g.finance.current, g.company.cash, { current: true, due });
  const bars = bridgeBars(steps);
  return (
    <Card className="mt-16 cb-card" title={<>Where the cash came from <Help title="Where the cash came from">{NOTE[view].map((t) => <p key={t}>{t}</p>)}</Help></>} actions={views.length > 1 && (
      <Seg<BridgeView> value={view} onChange={setPick} options={views.map((v) => ({ value: v, label: v === 'month' ? 'This month' : v === 'last' ? 'Last month' : 'Since start' }))} />
    )}>
      <div className="cb" role="img" aria-label={steps.map((s) => `${s.label} ${money(s.value)}`).join(', ')}>
        {steps.map((s, i) => (
          <div key={s.id} className={`cb-row ${s.total ? 'is-total' : ''} ${s.ahead ? 'is-ahead' : ''}`}>
            <span className="cb-l">{s.label}</span>
            <span className="cb-t">
              <span className="cb-zero" style={{ left: `${bars[i].zero}%` }} />
              <span className={`cb-b ${tone(s)}`} style={{ left: `${bars[i].left}%`, width: `${Math.max(bars[i].width, 0.8)}%` }} />
            </span>
            <b className={`num cb-v ${s.total ? (s.to < 0 ? 'bad' : '') : s.value < 0 ? 'bad' : 'good'}`}>{!s.total && s.value > 0 ? '+' : ''}{money(s.value)}</b>
          </div>
        ))}
      </div>
    </Card>
  );
}
