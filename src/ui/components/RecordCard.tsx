// Records round: a crew member's record card (engine/crew/record.ts). The grade as a big coloured letter, five small
// bars (on time, sick, discretion, service, checks), a warning on file. The person sheet adds 'Warn' (a reason, then
// the next level); the crew of the month dialog shows the card small. Explanations behind the '?'.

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

const tone = (v: number) => (v >= 0.75 ? 'good' : v >= 0.45 ? 'warn' : 'bad');
const serviceWord = (v: number) => (v >= 0.8 ? 'Great' : v >= 0.6 ? 'Good' : v >= 0.4 ? 'Fair' : 'Poor');

interface BarDef { key: keyof RecordParts; label: string; Icon: ComponentType<{ className?: string }>; value: (r: CrewRecord) => string }
const BARS: BarDef[] = [
  { key: 'onTime', label: 'On time', Icon: Clock, value: (r) => (r.onTimeShare === null ? '–' : `${Math.round(r.onTimeShare * 100)}%`) },
  { key: 'sick', label: 'Sick', Icon: Thermometer, value: (r) => `${r.sickDays} d` },
  { key: 'discretion', label: 'Discretion', Icon: Hourglass, value: (r) => `${r.discretion}×` },
  { key: 'service', label: 'Service', Icon: HeartHandshake, value: (r) => (r.serviceLegs ? serviceWord(r.parts.service) : '–') },
  { key: 'checks', label: 'Checks', Icon: ClipboardCheck, value: (r) => (r.checkFails ? `${r.checkFails} failed` : 'OK') },
];

/** The big letter. */
export function GradeMark({ grade, size = 'big' }: { grade: Grade; size?: 'big' | 'small' | 'tiny' }) {
  return <span className={`rec-grade ${GRADE_TONE[grade]} ${size}`} aria-label={`Grade ${grade}`}>{grade}</span>;
}

/** The five bars of a record. */
export function RecordBars({ r, compact }: { r: CrewRecord; compact?: boolean }) {
  return (
    <div className={`rec-bars ${compact ? 'compact' : ''}`}>
      {BARS.map(({ key, label, Icon, value }) => (
        <div key={key} className="rec-bar" title={label}>
          <Icon className="rec-ico" />
          {!compact && <span className="rec-lbl">{label}</span>}
          <div className={`bar thin ${tone(r.parts[key])}`}><span style={{ width: `${Math.max(4, r.parts[key] * 100)}%` }} /></div>
          <span className="rec-val num">{value(r)}</span>
        </div>
      ))}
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
        <GradeMark grade={r.grade} />
        <div className="grow col gap-4" style={{ minWidth: 0 }}>
          <div className="row gap-8">
            <b>Record</b>
            <span className="small dim num">{r.score}/100 · 12 months</span>
            <span className="grow" />
            <Help title="Crew record">
              <p>The last 12 months.</p>
              <p><b>On time:</b> legs that left on time.<br /><b>Sick:</b> sick days. Many short spells weigh most.<br /><b>Discretion:</b> duties the captain extended.<br /><b>Service:</b> how the cabin did on board.<br /><b>Checks:</b> checks failed.</p>
              <p>Late roster changes they took lift it a little.</p>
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
