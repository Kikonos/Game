// Records round: a crew member's record card (engine/crew/record.ts). The grade as a big coloured letter, small bars
// (on time, sick, discretion, service for cabin crew only, checks), a warning on file. The person sheet adds 'Warn' (a
// reason, then the next level); the crew of the month dialog shows the card small. Explanations behind the '?'.
// v0.29.1: no letter until enough is on file (a ring fills toward it: 'New' for a recent hire), bars with nothing on
// file read '–' and stay grey, each bar's colour follows what it did to the score.

import '../../styles/acmi/records.css';
import { ClipboardCheck, Clock, HeartHandshake, Hourglass, MessageSquareWarning, Thermometer } from 'lucide-react';
import { useState, type ComponentType } from 'react';
import { BAL } from '../../engine/core/balance';
import { fmtDate } from '../../engine/core/time';
import type { CrewMember, GameState } from '../../engine/core/types';
import { giveWarning, recordOf, WARN_LABEL, warningOf, type CrewRecord, type Grade, type RecordParts } from '../../engine/crew/record';
import { Help } from './Help';
import { store } from '../store';

export const GRADE_TONE: Record<Grade, string> = { A: 'good', B: 'accent', C: 'warn', D: 'bad' };

/** A bar's colour from the points it moved the score: up is good, about none is neutral, down warns. */
const tone = (pts: number) => (pts >= 1 ? 'good' : pts > -2 ? 'mid' : pts > -8 ? 'warn' : 'bad');
const serviceWord = (pts: number) => (pts >= 6 ? 'Great' : pts >= 1 ? 'Good' : pts > -4 ? 'Fair' : 'Poor');

interface BarDef { key: keyof RecordParts; label: string; Icon: ComponentType<{ className?: string }>; value: (r: CrewRecord) => string; has: (r: CrewRecord) => boolean; cabinOnly?: boolean }
const BARS: BarDef[] = [
  { key: 'onTime', label: 'On time', Icon: Clock, value: (r) => (r.onTimeShare === null ? '–' : `${Math.round(r.onTimeShare * 100)}%`), has: (r) => r.legs > 0 },
  { key: 'sick', label: 'Sick', Icon: Thermometer, value: (r) => `${r.sickDays} d`, has: (r) => r.activeMonths > 0 || r.sickSpells > 0 },
  { key: 'discretion', label: 'Discretion', Icon: Hourglass, value: (r) => `${r.discretion}×`, has: (r) => r.legs > 0 || r.discretion > 0 },
  { key: 'service', label: 'Service', Icon: HeartHandshake, value: (r) => (r.serviceLegs ? serviceWord(r.points.service) : '–'), has: (r) => r.serviceLegs > 0, cabinOnly: true },
  { key: 'checks', label: 'Checks', Icon: ClipboardCheck, value: (r) => (r.checkFails ? `${r.checkFails} failed` : r.checkLapsed ? 'Lapsed' : r.checkPasses ? 'Passed' : '–'), has: (r) => r.checkFails + r.checkPasses + r.checkLapsed > 0 },
];

/** The big letter. */
export function GradeMark({ grade, size = 'big' }: { grade: Grade; size?: 'big' | 'small' | 'tiny' }) {
  return <span className={`rec-grade ${GRADE_TONE[grade]} ${size}`} aria-label={`Grade ${grade}`}>{grade}</span>;
}

/** How far a record is toward a grade (0–1): legs and months on file against BAL.records.rated. Pure. */
export const ratedProgress = (r: CrewRecord): number =>
  r.rated ? 1 : Math.min(1, r.legs / BAL.records.rated.legs, r.activeMonths / BAL.records.rated.months);

/** No grade yet: a ring filling toward one, 'New' for a recent hire. */
export function PendingMark({ r, size = 'big' }: { r: CrewRecord; size?: 'big' | 'small' }) {
  const p = ratedProgress(r);
  const R = 15.5;
  const C = 2 * Math.PI * R;
  return (
    <span className={`rec-grade rec-pending ${size}`} aria-label={r.status === 'new' ? 'New, no grade yet' : 'Not enough data for a grade'}>
      <svg viewBox="0 0 36 36" className="rec-ring" aria-hidden>
        <circle cx="18" cy="18" r={R} className="rec-ring-bg" />
        <circle cx="18" cy="18" r={R} className="rec-ring-fg" strokeDasharray={`${(p * C).toFixed(2)} ${C.toFixed(2)}`} transform="rotate(-90 18 18)" />
      </svg>
      <span className="rec-pending-t">{r.status === 'new' ? 'New' : '–'}</span>
    </span>
  );
}

/** The grade when there is one, else the ring. */
export function RecordMark({ r, size = 'big' }: { r: CrewRecord; size?: 'big' | 'small' }) {
  return r.rated ? <GradeMark grade={r.grade} size={size} /> : <PendingMark r={r} size={size} />;
}

/** The bars of a record (no service bar for pilots). */
export function RecordBars({ r, compact }: { r: CrewRecord; compact?: boolean }) {
  return (
    <div className={`rec-bars ${compact ? 'compact' : ''}`}>
      {BARS.filter((b) => !(b.cabinOnly && r.pilot)).map(({ key, label, Icon, value, has }) => {
        const on = has(r);
        return (
          <div key={key} className={`rec-bar ${on ? '' : 'none'}`} title={label}>
            <Icon className="rec-ico" />
            {!compact && <span className="rec-lbl">{label}</span>}
            <div className={`bar thin ${on ? tone(r.points[key]) : 'off'}`}><span style={{ width: on ? `${Math.max(4, r.parts[key] * 100)}%` : '0%' }} /></div>
            <span className="rec-val num">{on ? value(r) : '–'}</span>
          </div>
        );
      })}
    </div>
  );
}

const REASONS = ['Sick days', 'Late for report', 'Discretion', 'Service', 'Conduct'];

/** The record card on the person sheet: grade, bars, the warning on file and the Warn action. */
export function RecordCard({ g, c }: { g: GameState; c: CrewMember }) {
  const r = recordOf(g, c.id);
  const w = warningOf(c, g.now);
  const [warning, setWarning] = useState(false);
  const [why, setWhy] = useState('');
  const next = (Math.min(3, w.level + 1)) as 1 | 2 | 3;
  const give = () => {
    const res = store.act((gg) => giveWarning(gg, c.id, why));
    if (res.ok) {
      setWarning(false);
      setWhy('');
    }
  };
  return (
    <div className="rec-card">
      <div className="rec-top">
        <RecordMark r={r} />
        <div className="grow col gap-4" style={{ minWidth: 0 }}>
          <div className="row gap-8">
            <b>Record</b>
            {r.rated
              ? <span className="small dim num">{r.score}/100 · 12 months</span>
              : <span className="small dim num">{r.status === 'new' ? 'New' : 'Not enough data'} · {Math.min(r.legs, BAL.records.rated.legs)}/{BAL.records.rated.legs} legs</span>}
            <span className="grow" />
            <Help title="Crew record">
              <p>The last 12 months.</p>
              <p>A grade needs {BAL.records.rated.legs} legs over {BAL.records.rated.months} months. Until then the ring fills up.</p>
              <p>An ordinary clean record is a B. Only what is on file moves it.</p>
              <p><b>On time:</b> legs that left on time.<br /><b>Sick:</b> sick days. Many short spells weigh most.<br /><b>Discretion:</b> duties the captain extended.<br /><b>Service:</b> passenger feedback. Cabin crew only.<br /><b>Checks:</b> sim, line and safety checks. Pilots weigh more.</p>
              <p>Late roster changes they took lift it a little. A warning on file lowers it.</p>
              <p>A from {BAL.records.grades.A}, B from {BAL.records.grades.B}, C from {BAL.records.grades.C}.</p>
              <p><b>Warnings:</b> a talk, then written, then final. Each costs a little morale. A clean 12 months clears it.</p>
            </Help>
          </div>
          <RecordBars r={r} />
        </div>
      </div>
      <div className="row gap-8 wrap rec-foot">
        {r.lateChanges > 0 && <span className="chip sc-chip good">Took {r.lateChanges} late change{r.lateChanges === 1 ? '' : 's'}</span>}
        {w.level > 0 && <span className={`chip sc-chip ${w.level === 3 ? 'bad' : 'warn'}`}><MessageSquareWarning className="rec-chip-ico" />{WARN_LABEL[w.level as 1 | 2 | 3]} · {w.why}</span>}
        {w.level > 0 && w.clears !== null && <span className="tiny dim">clears {fmtDate(w.clears)}</span>}
        <span className="grow" />
        {!c.notice && w.level < 3 && !warning && <button className="btn btn-sm btn-ghost" onClick={() => setWarning(true)}><MessageSquareWarning /> Warn</button>}
      </div>
      {warning && (
        <div className="rec-warn">
          <div className="row gap-4 wrap">
            {REASONS.map((x) => <button key={x} className={`chip sc-chip rec-reason ${why === x ? 'on' : ''}`} aria-pressed={why === x} onClick={() => setWhy(x)}>{x}</button>)}
          </div>
          <div className="row gap-8 wrap">
            <span className="chip sc-chip bad">Morale −{Math.abs(BAL.records.warn.morale[next - 1])}</span>
            <span className="grow" />
            <button className="btn btn-sm btn-ghost" onClick={() => { setWarning(false); setWhy(''); }}>Cancel</button>
            <button className="btn btn-sm btn-primary" disabled={!why} onClick={give}>{next === 1 ? 'Give a talk' : `Give ${WARN_LABEL[next].toLowerCase()}`}</button>
          </div>
        </div>
      )}
    </div>
  );
}
