// v0.27 (visuals over text) Finance's small pictures (data from finVisual.ts): the Profit tile's steps, the cash
// forecast's sparkline, the receivables by lateness, the credit line's covenant meters and the bank's repayments.

import { fmtDay } from '../../../engine/core/time';
import { Sparkline } from '../../components/charts';
import { money } from '../../format';
import { type AgingBucket, type CovenantMeter, type ProfitStep, repayBars, stepBars } from './finVisual';

const AGING_COLOR: Record<AgingBucket['id'], string> = { later: 'var(--good)', week: 'var(--info)', late: 'var(--warn)', late30: 'var(--bad)' };

/** The month's profit in up to three bars on one zero line: so far, with earned revenue, after month-end costs. */
export function ProfitSteps({ steps }: { steps: ProfitStep[] }) {
  const geo = stepBars(steps);
  return (
    <div className="v27-steps" role="img" aria-label={steps.map((s) => `${s.label} ${money(s.value)}`).join(', ')}>
      {steps.map((s, i) => (
        <div key={s.id} className="v27-step">
          <span className="v27-step-l">{s.label}</span>
          <span className="v27-step-t">
            <span className="v27-step-zero" style={{ left: `${geo[i].zero}%` }} />
            <span className={`v27-step-b ${s.value < 0 ? 'bad' : 'good'} ${s.id}`} style={{ left: `${geo[i].left}%`, width: `${Math.max(geo[i].width, 1.5)}%` }} />
          </span>
          <b className={`num v27-step-v ${s.value < 0 ? 'bad' : ''}`}>{money(s.value)}</b>
        </div>
      ))}
    </div>
  );
}

/** The next 90 days of cash as a small line, with its low point named. */
export function CashSpark({ values, low }: { values: number[]; low: number }) {
  if (values.length < 2) return null;
  return (
    <span className="v27-spark">
      <Sparkline values={values} color={low < 0 ? 'var(--bad)' : 'var(--accent)'} width={92} height={26} />
      <span className={`tiny ${low < 0 ? 'bad' : 'muted'}`}>low <b className="num">{money(low)}</b></span>
    </span>
  );
}

/** Unpaid invoices by lateness: one stacked bar, a colour key with the amounts. */
export function AgingBar({ buckets, compact }: { buckets: AgingBucket[]; compact?: boolean }) {
  const total = buckets.reduce((s, b) => s + b.amount, 0);
  if (total <= 0) return null;
  const shown = buckets.filter((b) => b.amount > 0);
  return (
    <div className={`v27-aging ${compact ? 'compact' : ''}`}>
      <div className="v27-aging-bar" role="img" aria-label={shown.map((b) => `${b.label} ${money(b.amount)}`).join(', ')}>
        {shown.map((b) => <span key={b.id} style={{ flexGrow: b.amount, background: AGING_COLOR[b.id] }} title={`${b.label}: ${money(b.amount)} (${b.count})`} />)}
      </div>
      {!compact && (
        <div className="v27-aging-keys">
          {shown.map((b) => <span key={b.id} className="v27-key"><i style={{ background: AGING_COLOR[b.id] }} />{b.label} <b className="num">{money(b.amount)}</b></span>)}
        </div>
      )}
    </div>
  );
}

/** A covenant: its value against the limit's tick, green while it holds, red when broken. */
export function CovenantMeters({ meters }: { meters: CovenantMeter[] }) {
  return (
    <div className="v27-covs">
      {meters.map((m) => (
        <div key={m.id} className={`v27-cov ${m.ok ? 'ok' : 'broken'}`} role="img" aria-label={`${m.label}: ${money(m.value)} against ${money(m.limit)}, ${m.ok ? 'holds today' : 'broken today'}`}>
          <div className="v27-cov-top"><span className="v27-cov-l">{m.label}</span><span className={`v27-cov-tag ${m.ok ? 'good' : 'bad'}`}>{m.ok ? 'OK today' : 'Broken today'}</span></div>
          <div className="v27-cov-track">
            <span className="v27-cov-fill" style={{ width: `${m.fill * 100}%` }} />
            <span className="v27-cov-tick" style={{ left: `${m.tick * 100}%` }} />
          </div>
          <div className="v27-cov-nums tiny"><span className="num">{money(m.value)}</span><span className="dim num">{m.id === 'cover' ? 'need' : 'cap'} {money(m.limit)}</span></div>
        </div>
      ))}
    </div>
  );
}

/** The bank's repayments: one small bar a month end, its amount and date. */
export function RepayBars({ repay }: { repay: { at: number; amount: number }[] }) {
  const bars = repayBars(repay);
  if (!bars.length) return null;
  return (
    <div className="v27-repay" role="img" aria-label={`Repayments: ${bars.map((b) => `${money(b.amount)} on ${fmtDay(b.at)}`).join(', ')}`}>
      <span className="upper dim v27-repay-h">Repayments</span>
      {bars.map((b) => (
        <div key={b.at} className="v27-repay-c">
          <span className="num tiny">{money(b.amount)}</span>
          <span className="v27-repay-t"><span style={{ height: `${Math.max(8, b.share * 100)}%` }} /></span>
          <span className="tiny dim nowrap">{fmtDay(b.at)}</span>
        </div>
      ))}
    </div>
  );
}
