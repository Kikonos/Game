// Cadet academy (crew/cadets.ts): sponsor pilot cadets with no hours through selection, ATPL theory, flight school
// and a type rating; they join as first officers with a training bond. Pick the type, how many and their base; the
// stages show as a pipeline strip with dates and cost; the cadets in training below with their progress.

import { GraduationCap, School } from 'lucide-react';
import { useState } from 'react';
import type { RatingFamily } from '../../data/acmiTypes';
import { toDate, toLocal } from '../../engine/core/time';
import type { Cadet, GameState } from '../../engine/core/types';
import { allCrewBases, CADET, cadetBlock, cadetFamilies, cadetProgress, cadetQuote, cadetSalary, cadetStageNow, enrolCadets, familyLabel } from '../../engine/crew';
import { crewTypeBlock } from '../../engine/leasing';
import { Modal, Stepper } from '../components/ui';
import { Help } from '../components/Help';
import { money } from '../format';
import { store, useGame } from '../store';
import { lockOf } from '../../engine/scenario';
import { LockNote } from '../components/Locked';

/** 'Mar 2028' on the home-base calendar. */
const month = (g: GameState, t: number) => toDate(toLocal(g.company.homeBase, t)).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }).replace('Sept', 'Sep');
/** '4 Mar 28'. */
const day = (g: GameState, t: number) => toDate(toLocal(g.company.homeBase, t)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace('Sept', 'Sep');

const HOW = `About 17 months from the assessment day to the line, as airline cadet schemes run it. Each stage is paid to the school when it starts, so nothing more is paid for a cadet who leaves. About one in seven leave, most at selection. They join with about 250 hours on a junior first officer pay step for ${CADET.stepMonths} months, and a ${CADET.bondYears} year bond: fewer resign, and one who does repays what is left of the training.`;

const STAGE_TONE = ['cd-s0', 'cd-s1', 'cd-s2', 'cd-s3'];

function Pipeline({ g, count }: { g: GameState; count: number }) {
  const q = cadetQuote(g, count);
  const total = q.joinAt - q.stages[0].from;
  return (
    <div className="cd-pipe" role="img" aria-label={`Stages: ${q.stages.map((s) => `${s.label} to ${month(g, s.to)}, ${money(s.cost)}`).join(', ')}. Join ${month(g, q.joinAt)}.`}>
      <div className="cd-pipe-bar">
        {q.stages.map((s, i) => (
          <div key={s.kind} className={`cd-seg ${STAGE_TONE[i]}`} style={{ flexGrow: (s.to - s.from) / total }}>
            <b className="ellipsis">{s.label}</b>
            <span className="tiny num ellipsis">{money(s.cost)}</span>
          </div>
        ))}
        <div className="cd-join"><GraduationCap /> <span className="tiny">FO</span></div>
      </div>
      <div className="cd-pipe-dates tiny muted num">
        {q.stages.map((s) => <span key={s.kind} style={{ flexGrow: (s.to - s.from) / total }}>{month(g, s.from)}</span>)}
        <span className="cd-pipe-end">{month(g, q.joinAt)}</span>
      </div>
    </div>
  );
}

function CadetRow({ g, k }: { g: GameState; k: Cadet }) {
  const st = cadetStageNow(k);
  const p = cadetProgress(g, k);
  const end = k.ends[k.ends.length - 1];
  const state = k.joined !== undefined ? 'joined' : k.dropped ? 'dropped' : 'on';
  return (
    <div className={`cd-row ${state}`}>
      <div className="col cd-who">
        <b className="ellipsis">{k.last}, {k.first}</b>
        <span className="tiny muted ellipsis">{familyLabel(k.family)} · {k.base}</span>
      </div>
      <div className="col cd-prog">
        <div className="cd-bar" aria-label={`${Math.round(p * 100)}% done`}>
          <span style={{ width: `${p * 100}%` }} />
          {k.ends.slice(0, -1).map((t, i) => <i key={i} style={{ left: `${((t - k.intake) / Math.max(1, end - k.intake)) * 100}%` }} />)}
        </div>
        <span className="tiny muted ellipsis">
          {state === 'joined' ? `Joined ${day(g, k.joined!)}` : state === 'dropped' ? `Left in ${CADET.stages[k.dropped!.stage].label.toLowerCase()}` : `${st.label} · joins ${month(g, end)}`}
        </span>
      </div>
      <span className="num small cd-paid">{money(k.paid)}</span>
    </div>
  );
}

export function CadetModal() {
  const g = useGame();
  const fams = cadetFamilies(g);
  const bases = allCrewBases(g);
  const [family, setFamily] = useState<RatingFamily>(fams[0] ?? 'A320');
  const [count, setCount] = useState(4);
  const [base, setBase] = useState(g.company.homeBase);
  const q = cadetQuote(g, count);
  const why = cadetBlock(g, { family, count, base });
  const pay = cadetSalary(g, family);
  const list = [...(g.cadets ?? [])].sort((a, b) => (a.joined !== undefined ? 1 : 0) - (b.joined !== undefined ? 1 : 0) || (a.dropped ? 1 : 0) - (b.dropped ? 1 : 0) || a.ends[3] - b.ends[3] || a.last.localeCompare(b.last));
  const training = list.filter((k) => !k.dropped && k.joined === undefined).length;
  const sponsor = () => {
    const r = store.act((gg) => enrolCadets(gg, { family, count, base }));
    if (r.ok) setCount(Math.min(count, CADET.maxIntake));
  };
  return (
    <Modal title={<>Cadet academy <Help title="Cadet academy">{HOW}</Help></>} icon={<School className="accent" />} size="wide" className="cd-modal" onClose={() => store.closeModal()} footer={
      <>
        <button className="btn" onClick={() => store.closeModal()}>Close</button>
        <button className="btn btn-primary" data-enter onClick={sponsor} disabled={!!why}><School /> Sponsor {count} · {money(q.now)} now</button>
      </>
    }>
      <div className="col gap-12">
        <LockNote why={lockOf(g, 'hiring', { count })} />
        <div className="cd-pick">
          <div className="field cd-types">
            <label>Type rating</label>
            <div className="hm-ticks" role="group" aria-label="Type rating">
              {fams.slice(0, 6).map((f) => (
                <button key={f} className={`chip hm-tick ${f === family ? 'on' : ''}`} aria-pressed={f === family} disabled={!!crewTypeBlock(g, f)} onClick={() => setFamily(f)}>{familyLabel(f)}</button>
              ))}
            </div>
          </div>
          <div className="field"><label>Cadets</label><Stepper value={count} min={1} max={CADET.maxIntake} onChange={setCount} /></div>
          {bases.length > 1 && (
            <div className="field">
              <label>Base</label>
              <select className="select" value={base} onChange={(e) => setBase(e.target.value)}>
                {bases.map((b) => <option key={b} value={b}>{b}{b === g.company.homeBase ? ' (home)' : ''}</option>)}
              </select>
            </div>
          )}
        </div>
        <Pipeline g={g} count={count} />
        <div className="cd-facts">
          <span className="chip"><b className="num">{money(q.total)}</b> in all</span>
          <span className="chip"><b className="num">≈ {q.expected}</b> of {count} join</span>
          <span className="chip">FO pay <b className="num">{money(pay.junior)}</b> → {money(pay.full)}</span>
          <span className="chip">Bond <b className="num">{CADET.bondYears}</b> yr</span>
        </div>
        {why && why !== 'Not enough cash' ? <div className="small warn">{why}.</div> : why ? <div className="small warn">Not enough cash for the first stage.</div> : null}
        <div className="cd-list card">
          <div className="row between cd-list-head"><b>In training</b><span className="small muted num">{training}</span></div>
          {list.length ? list.map((k) => <CadetRow key={k.id} g={g} k={k} />) : <div className="small muted sc-pad">No cadets yet.</div>}
        </div>
      </div>
    </Modal>
  );
}
