// Exits round: Crew › Pay. The pay scales (pilots by years served, the cabin on one flat rate each since the courses
// round), the union and its talks, and the four ways out compared.

import { Banknote, DoorOpen } from 'lucide-react';
import { BAL } from '../../engine/core/balance';
import type { GameState } from '../../engine/core/types';
import { unionPayroll } from '../../engine/crew';
import { ExitCompare, PayScaleTable, UnionCard } from '../components/ExitsPay';
import { Help } from '../components/Help';
import { store } from '../store';

const k = (v: number) => (v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M` : `$${Math.round(v / 1000)}K`);

export function PayView({ g }: { g: GameState }) {
  const E = BAL.exits;
  return (
    <div className="xp-pay">
      <section className="card cu-card" aria-label="Pay scales">
        <div className="lv-head">
          <Banknote className="sc-ico" aria-hidden />
          <h3>Pay scales</h3>
          <span className="sub small muted">USD a month · payroll {k(unionPayroll(g))}</span>
          <span className="grow" />
          <Help title="Pay scales">
            <p>Pilots: pay rises with years served. Each step starts on the hire date's anniversary and is paid from the next month. New hires start on the first step.</p>
            <p>Cabin crew and pursers: one flat rate each, as at most ACMI airlines. The only cabin pay difference is purser or not.</p>
            <p>Union deals raise every step and rate. Nobody's pay goes down: pay above the scale is kept until the scale passes it.</p>
            <p>The bar under each step: how many people are on it.</p>
          </Help>
        </div>
        <PayScaleTable g={g} />
      </section>
      <UnionCard g={g} />
      <section className="card cu-card xp-wide" aria-label="Ways out">
        <div className="lv-head">
          <DoorOpen className="sc-ico" aria-hidden />
          <h3>Ways out</h3>
          <span className="sub small muted">a cabin crew member, 2 years</span>
          <span className="grow" />
          <Help title="Ways out">
            <p><b>Probation:</b> the first {Math.round(E.probation.days / 30)} months. A week's notice, nothing to pay.</p>
            <p><b>Dismissal:</b> only after a final warning. {E.dismissal.noticeDays} days, half a month's pay. A poor record lifts the team, a good one worries it.</p>
            <p><b>Redundancy:</b> crew beyond what the flying needs, newest first. {E.redundancy.daysPerYear} days' pay a year served.</p>
            <p><b>Package:</b> offered to a group. Some take it. Statutory pay plus extra months, no morale cost.</p>
            <p>Each person's own numbers are on their card.</p>
          </Help>
        </div>
        <ExitCompare />
        <div className="row gap-8 wrap">
          <span className="tiny muted grow">Redundancy and packages act on a type and rank with a surplus.</span>
          <button className="btn btn-sm" onClick={() => store.navigate('crew', { view: 'use' })}>See the surplus</button>
        </div>
      </section>
    </div>
  );
}
