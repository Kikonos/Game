// Finance (B5): KPIs, monthly statement (current month + last 5 closed), 90-day cash forecast and
// receivables by due date. DESIGN.md §6.3.

import { Banknote, Clock, Landmark, Share, Ticket, TrendingUp, Wallet, X } from 'lucide-react';
import { sharePnl } from '../pnlImage';
import { lazy, memo, Suspense, useMemo, useState } from 'react';
import { statementTotals } from '../../engine/core/ledger';
import { DAY, fmtDay, fmtMonth } from '../../engine/core/time';
import type { GameState } from '../../engine/core/types';
import { cashForecast, daysOverdue } from '../../engine/ops';
import { factorQuote } from '../../engine/finance';
import { Receipt } from 'lucide-react';
import { problemAt } from '../../engine/problems';
import { BarChart, PairBars } from '../components/charts';
import { ProblemCardView } from '../components/ProblemCard';
import { Why } from '../components/Why';
import { Card, Kpi } from '../components/ui';
import { Help } from '../components/Help';
import { MONTH_BOOKING_NOTE } from '../notes';
import { money } from '../format';
import { store, useGame } from '../store';
import { Dot, ScreenHead, useRenderCount } from './common';
import { earnedUnbilled, showLossMonth, statementView } from './screenLogic';
import { type MonthPoint, monthSeries, seriesKey } from './financeCharts';
import { ScreenHint } from '../components/ScreenHint';
import { monthEndCosts } from '../shell/cashRate';
import { Financing } from './finance/Financing';
import { DebtPanel } from './finance/DebtPanel';
import { AgingBar, CashSpark, ProfitSteps } from './finance/FinVisuals';
import { CashBridge } from './finance/CashBridge';
import { profitSteps, receivableAging } from './finance/finVisual';

/** v0.27 the Profit tile's '?': what its three bars are. */
const PROFIT_NOTE = 'So far: revenue minus costs booked this month. + earned: with the wet-lease revenue already earned, invoiced at month end. Month end: after rent, insurance, overhead and salaries, booked on the 1st.';

// v0.20 Finance at a glance (verdict, donuts, per block hour, tips, the cash line): its own chunk.
const Glance = lazy(() => import('./finance/Glance'));

const tone = (v: number) => (v < 0 ? 'bad' : v > 0 ? 'good' : '');

function Statement({ g, earned }: { g: GameState; earned: number }) {
  const { months, rows } = statementView(g.finance.current, g.finance.history, 5);
  const totals = months.map((m) => statementTotals(m.lines));
  const cell = (v: number) => (Math.abs(v) < 0.5 ? <span className="dim">—</span> : money(v));
  return (
    <div className="table-wrap">
      <table className="table sc-statement">
        <thead>
          <tr>
            <th>Line</th>
            {months.map((m, i) => <th key={m.month} className="num">{fmtMonth(m.month)}{i === 0 ? ' (so far)' : ''}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.filter((r) => r.revenue).map((r) => (
            <tr key={r.cat}><td>{r.label}</td>{r.values.map((v, i) => <td key={i} className="num">{cell(v)}</td>)}</tr>
          ))}
          <tr className="sc-total"><td>Revenue</td>{totals.map((t, i) => <td key={i} className="num">{money(t.revenue)}</td>)}</tr>
          {rows.filter((r) => !r.revenue).map((r) => (
            <tr key={r.cat}><td>{r.label}</td>{r.values.map((v, i) => <td key={i} className="num">{cell(v)}</td>)}</tr>
          ))}
          <tr className="sc-total"><td>Costs</td>{totals.map((t, i) => <td key={i} className="num">{money(t.costs)}</td>)}</tr>
          <tr className="sc-total sc-profit"><td>Profit</td>{totals.map((t, i) => <td key={i} className={`num ${tone(t.profit)}`}>{money(t.profit)}</td>)}</tr>
          {earned > 0 && <tr><td className="dim">Wet lease earned, invoiced at month end (est.)</td>{months.map((m, i) => <td key={m.month} className="num dim">{i === 0 ? money(earned) : ''}</td>)}</tr>}
          <tr><td className="dim">Block hours</td>{months.map((m) => <td key={m.month} className="num dim">{Math.round(m.bh).toLocaleString('en-US')}</td>)}</tr>
        </tbody>
      </table>
    </div>
  );
}

/** v0.12 a series swatch with its name and this month's value (the legend and the direct label in one). */
function Key({ color, name, value }: { color: string; name: string; value: string }) {
  return <span className="row gap-4 small fin-key"><span className="fin-key-sw" style={{ background: color }} aria-hidden /><span className="muted">{name}</span><b className="num">{value}</b></span>;
}

/**
 * v0.12 the last 12 months: revenue and costs as paired bars on one axis. v0.20: the profit of each month as its own
 * small bar chart beside it (the cash line moved to At a glance). Drawn from a key that changes at most daily (and on
 * a month's close), so the clock running never redraws them.
 */
const MonthCharts = memo(function MonthCharts({ pts }: { pts: MonthPoint[]; k: string }) {
  const labels = pts.map((p) => (p.current ? `${fmtMonth(p.month)} so far` : fmtMonth(p.month)));
  const last = pts[pts.length - 1];
  return (
    <div className="sc-fin-cols fin-months mt-16">
      <Card title="Revenue and costs" sub={pts.length > 1 ? `last ${pts.length} months` : 'this month'} actions={
        <span className="row gap-12 wrap fin-keys">
          <Key color="var(--series-1)" name="Revenue" value={money(last.revenue)} />
          <Key color="var(--series-2)" name="Costs" value={money(last.costs)} />
        </span>
      }>
        <PairBars height={190} labels={labels} a={{ name: 'Revenue', color: 'var(--series-1)', values: pts.map((p) => p.revenue) }} b={{ name: 'Costs', color: 'var(--series-2)', values: pts.map((p) => p.costs) }} format={(v) => money(v)} />
      </Card>
      <Card title="Profit each month" sub="revenue minus costs">
        <BarChart height={190} labels={labels} values={pts.map((p) => p.revenue - p.costs)} pos="var(--good)" neg="var(--bad)" name="Profit" format={(v) => money(v)} />
      </Card>
    </div>
  );
}, (a, b) => a.k === b.k);

function Receivables({ g }: { g: GameState }) {
  const open = g.finance.receivables.filter((r) => r.paid === null).sort((a, b) => a.due - b.due);
  // v0.9 round 4: credit control's note points at its receivable.
  const sel = store.nav.sel?.kind === 'receivable' ? store.nav.sel.id : null;
  if (!open.length) return <div className="small muted sc-pad">No unpaid invoices.</div>;
  return (
    <div className="sc-list">
      {open.slice(0, 30).map((r) => {
        const cl = g.clients[r.clientId];
        const late = g.now - r.due;
        // v0.7.1 §14: a WHY? on an invoice the engine calls a problem (30 days late).
        const prob = late > 0 && r.contractId ? problemAt(g, { kind: 'contract', id: r.contractId }) : null;
        const fq = r.factor || r.factored ? null : factorQuote(g, r.id, true);
        return (
          <div key={r.id} className={`sc-list-row sc-recv ${late > 0 ? 'late' : ''} ${r.id === sel ? 'on' : ''}`} onClick={() => r.contractId && store.navigate('contracts', { view: 'active', sel: { kind: 'contract', id: r.contractId } })}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row gap-8">{prob && <Why refs={{ kind: 'contract', id: r.contractId! }} tone={prob.severity === 'red' ? 'bad' : 'warn'} />}<b className="ellipsis">{cl?.name ?? (r.clientId ? 'Client' : 'Passenger')}</b>{cl?.kind === 'government' && <span className="chip sc-chip">Government</span>}{r.factored && <span className="chip sc-chip">Sold to the bank</span>}{r.factor?.boughtBack && <span className="chip sc-chip warn">Bought back</span>}</div>
              <div className="small muted ellipsis">{r.desc} · issued {fmtDay(r.issued)}</div>
            </div>
            <div className="right nowrap">
              <b className="num">{money(r.amount)}</b>
              <div className={`tiny ${late > 0 ? 'warn' : 'dim'}`}>{late > 0 ? (daysOverdue(g, r) >= 1 ? `${daysOverdue(g, r)} d overdue` : 'overdue today') : `due ${fmtDay(r.due)}`}</div>
              {/* v0.16 sell it to the bank (engine/finance factoring): the balance comes when the client pays. */}
              {r.factor && !r.factor.boughtBack ? <div className="tiny muted">{money(r.factor.advance)} advanced</div>
                : fq && !fq.why && <button className="btn btn-sm fin-sell" onClick={(e) => { e.stopPropagation(); store.openModal({ kind: 'financing', what: 'factor', id: r.id }); }}><Receipt /> Sell</button>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function FinanceScreen() {
  useRenderCount('finance');
  const g = useGame();
  const cur = statementTotals(g.finance.current.lines);
  const open = g.finance.receivables.filter((r) => r.paid === null);
  const outstanding = open.reduce((s, r) => s + r.amount, 0);
  const overdue = open.filter((r) => r.due < g.now).reduce((s, r) => s + r.amount, 0);
  const day = Math.floor(g.now / DAY);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fc = useMemo(() => {
    try {
      return cashForecast(g, 90);
    } catch {
      return [];
    }
  }, [g, day]); // eslint-disable-line react-hooks/exhaustive-deps
  // Debug round: from the cash now (the forecast's first day already holds today's receipts: 'low $3.24M' under $3.18M).
  const low = fc.reduce((m, p) => Math.min(m, p.cash), g.company.cash);
  // v0.12 12-month charts: rebuilt once a day (and when a month closes), never on each clock tick.
  const months = useMemo(() => monthSeries(g.finance, g.company.cash), [g, day, g.finance.history.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const monthsKey = seriesKey(months);
  // Wet leases invoice at month end; show what is already earned so mid-month profit is not misleading.
  const earned = earnedUnbilled(g);
  const dueOnFirst = monthEndCosts(g);
  const afterMonthEnd = cur.profit + earned - dueOnFirst;
  // v0.7.1 §14: the cash card on top with the date it bites; a losing month is one calm line (only while this month
  // is losing too, or after two in a row), which the player can put away. The full card stays behind Explain in the Inbox.
  const cash = problemAt(g, { kind: 'cash', id: 'cash' });
  const unearned = Math.round(Object.values(g.network?.routes ?? {}).reduce((a, r) => a + (r.unearned ?? 0), 0));
  const loss = problemAt(g, { kind: 'statement', id: String(g.finance.current.month) });
  const [lossHidden, setLossHidden] = useState<string | null>(null);
  const aging = useMemo(() => receivableAging(g), [g, day, open.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const showLoss = loss && loss.subject.kind === 'lossMonth' && showLossMonth(g) && lossHidden !== loss.subject.ref.id;
  return (
    <div className="screen sc-finance">
      <ScreenHead hint="finance" title="Finance" sub={`${fmtMonth(g.finance.current.month)} so far`}>
        {/* v0.30.9 last month's P&L as a picture (share sheet or a PNG). */}
        {g.finance.history.length > 0 && <button className="btn" onClick={() => { const st = g.finance.history[g.finance.history.length - 1]; void sharePnl(g, st).then((r) => r === 'saved' && store.toast('good', 'Picture saved', `${fmtMonth(st.month)} P&L`)); }} title="Share last month as a picture"><Share /> {fmtMonth(g.finance.history[g.finance.history.length - 1].month)}</button>}
      </ScreenHead>
      <ScreenHint id="finance" />
      {cash && <div className="fin-card"><ProblemCardView card={cash} g={g} /></div>}
      {showLoss && (
        <div className="fin-loss">
          <Dot tone="warn" />
          <span className="grow fin-loss-t"><b>{loss.what}</b> <Help title={loss.what}>{loss.why}</Help></span>
          {/* v0.14.1 (UI-6) only when too little work is what lost the month (one-off costs: the statement is below). */}
          {loss.actions[0]?.id === 'findWork' && <button className="btn btn-sm" onClick={() => store.navigate('contracts')}>Find work</button>}
          <button className="btn btn-ghost btn-icon" onClick={() => setLossHidden(loss.subject.ref.id)} aria-label="Put this away"><X /></button>
        </div>
      )}
      {/* v0.20 At a glance (ui/screens/finance/Glance.tsx), lazy: a quiet placeholder of its height while it loads. */}
      <Suspense fallback={<div className="gl-wait" aria-hidden />}>
        <Glance g={g} forecast={fc} />
      </Suspense>
      {/* v0.27 (visuals over text) each tile a picture: the cash ahead as a line, revenue invoiced and earned, the
          profit's steps to month end, the unpaid invoices by lateness; the words behind '?'. */}
      <div className="sc-kpis mt-16 v27-kpis">
        <Kpi label="Cash" icon={<Wallet />} value={<span className={g.company.cash < 0 ? 'bad' : ''}>{money(g.company.cash)}</span>} sub={<>
          {fc.length ? <CashSpark values={[g.company.cash, ...fc.map((p) => p.cash)]} low={low} /> : null}
          {/* v0.19 scheduled routes: ticket cash taken for flights not flown yet (refunded if a flight is cancelled). */}
          {unearned > 0 && <span className="v27-chip"><Ticket aria-hidden /><b className="num">{money(unearned)}</b><Help title="Tickets sold, not yet flown">Ticket cash taken for flights still to fly. It is refunded if a flight is cancelled.</Help></span>}
        </>} />
        <Kpi label="Revenue" icon={<TrendingUp />} value={money(cur.revenue)} sub={earned > 0 ? <>
          <span className="v27-split" role="img" aria-label={`${money(cur.revenue)} invoiced, ${money(earned)} earned, invoiced at month end`}>
            <span style={{ flexGrow: Math.max(0, cur.revenue) }} /><span className="earned" style={{ flexGrow: earned }} />
          </span>
          <span className="good nowrap">+{money(earned)} earned <Help title="Earned, not yet invoiced">Wet leases are invoiced at month end. This is what they have already earned this month.</Help></span>
        </> : 'invoiced this month'} />
        <Kpi label="Costs" icon={<Banknote />} value={money(cur.costs)} sub="this month" />
        <Kpi className="fin-profit" label={<>Profit <Help title="Profit this month">{PROFIT_NOTE}</Help></>} icon={<Landmark />} value={<span className={tone(cur.profit)}>{money(cur.profit)}</span>}>
          <ProfitSteps steps={profitSteps(cur.profit, earned, afterMonthEnd)} />
        </Kpi>
        <Kpi label="Receivables" icon={<Clock />} value={money(outstanding)} sub={<>
          <AgingBar buckets={aging} compact />
          {overdue > 0 ? <span className="warn">{money(overdue)} late</span> : 'none late'}
        </>} />
      </div>
      {/* v0.27.5 where the cash came from: this month, last month, since the start (ui/screens/finance/CashBridge.tsx). */}
      <CashBridge g={g} due={dueOnFirst} />
      <MonthCharts pts={months} k={monthsKey} />
      <Card title="Receivables" sub={`${open.length} unpaid · ${money(outstanding)}`} bodyClass="flush" className="mt-16">
        <AgingBar buckets={aging} />
        <Receivables g={g} />
      </Card>
      {/* v0.16.3 the ways out of debt, while cash is below zero or a way out still runs (ui/screens/finance/DebtPanel.tsx). */}
      <DebtPanel g={g} focus={store.nav.view === 'debt'} />
      {/* v0.16 the bank: credit line, loans, leaseback, factoring, interest on cash (ui/screens/finance/Financing.tsx). */}
      <Financing g={g} />
      <Card title={<>Statement <Help title="How a month is booked">{MONTH_BOOKING_NOTE.map((t) => <p key={t}>{t}</p>)}</Help></>} className="mt-16">
        <Statement g={g} earned={earned} />
      </Card>
    </div>
  );
}
