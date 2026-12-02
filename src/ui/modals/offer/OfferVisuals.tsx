// v0.27 (visuals over text) the offer dialog's small pictures (data in offerVisual.ts): the cancellation steps in the
// terms, an aircraft's passed checks as icon chips, its revenue split into costs and margin.

import {
  Armchair, BadgeCheck, BedDouble, CalendarCheck, Check, Key, KeyRound, LayoutGrid, Map as MapIcon, MapPin, Navigation, Palette, Plane, PlaneLanding, Route, ShieldAlert, Target, UserCheck, Users, Waves, Wrench,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import type { CheckId, FeasibilityCheck } from '../../../engine/contracts';
import { money } from '../../format';
import { cancelSteps, chipText, moneySplit } from './offerVisual';

const CHECK_ICON: Partial<Record<CheckId, ComponentType<{ className?: string; 'aria-hidden'?: boolean }>>> = {
  seats: Users, layout: LayoutGrid, cabinReq: Armchair, family: Plane, body: Plane, range: Route, runway: PlaneLanding, etops: Waves, approvals: BadgeCheck,
  availability: CalendarCheck, maintenance: Wrench, crew: Users, positioning: Navigation, lease: KeyRound, paint: Palette, restSeats: BedDouble, rest: BedDouble,
  mission: Target, warRisk: ShieldAlert, airspace: MapIcon, clientCrew: UserCheck, dryLease: Key, farBase: MapPin,
};

/** The cancellation scale as rising steps: the share of the price owed by how close to the job we cancel. */
export function CancelSteps({ scale, text }: { scale: [number, number][]; text: string }) {
  const steps = cancelSteps(scale);
  if (!steps.length) return <>—</>;
  return (
    <span className="v27-cancel" role="img" aria-label={text}>
      {steps.map((s) => (
        <span key={s.label} className="v27-cancel-c">
          <span className="v27-cancel-t"><span style={{ height: `${Math.max(6, s.pct)}%` }} /></span>
          <span className="v27-cancel-p num">{s.pct}%</span>
          <span className="v27-cancel-l">{s.label}</span>
        </span>
      ))}
    </span>
  );
}

/** Checks an aircraft passes, as small icon chips (the full line in each chip's title); `render` draws a chip's text. */
export function PassChips({ checks, render }: { checks: FeasibilityCheck[]; render?: (c: FeasibilityCheck) => ReactNode }) {
  if (!checks.length) return null;
  return (
    <div className="v27-pass" aria-label={`${checks.length} checks pass`}>
      {checks.map((c, i) => {
        const Ico = CHECK_ICON[c.id] ?? Check;
        return (
          <span key={`${c.id}-${i}`} className="v27-pass-c" title={c.label}>
            <Ico className="v27-pass-i" aria-hidden />
            {render ? render({ ...c, label: chipText(c.label) }) : chipText(c.label)}
          </span>
        );
      })}
    </div>
  );
}

/** Revenue as one bar: the costs part and the margin (or the loss past the revenue), the block hours beside it. */
export function MoneyBar({ revenue, costs, bh, note }: { revenue: number; costs: number; bh: number; note?: ReactNode }) {
  const s = moneySplit(revenue, costs);
  return (
    <div className="v27-money">
      <div className="v27-money-bar" role="img" aria-label={`Revenue ${money(revenue)}, costs ${money(costs)}, margin ${money(revenue - costs)}`}>
        <span className="cost" style={{ width: `${s.cost * 100}%` }} />
        {s.margin > 0 && <span className="margin" style={{ width: `${s.margin * 100}%` }} />}
        {s.loss > 0 && <span className="loss" style={{ width: `${s.loss * 100}%` }} />}
      </div>
      <div className="v27-money-keys tiny">
        <span className="v27-key"><i className="k-cost" />Costs <b className="num">{money(costs)}</b></span>
        <span className="v27-key"><i className={revenue >= costs ? 'k-margin' : 'k-loss'} />{revenue >= costs ? 'Margin' : 'Loss'} <b className="num">{money(Math.abs(revenue - costs))}</b></span>
        <span className="v27-key">Revenue <b className="num">{money(revenue)}</b></span>
        <span className="v27-key dim">{Math.round(bh)} BH{note}</span>
      </div>
    </div>
  );
}
