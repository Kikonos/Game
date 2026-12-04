// v0.27.2 the player (bmx88nc3j55xw): "An easier way to bulk train captains in category C airports." One dialog: pick
// the airport and the type, every captain not yet qualified is listed and ticked, each with the free simulator day
// they would take; one button books them all (crew/hr.ts bookAirportQuals). From Crew › Planning (a type's card) and
// Crew › Select (the chosen people).

import { Check, GraduationCap, Mountain } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { RatingFamily } from '../../data/acmiTypes';
import { CAT_C, CAT_C_QUAL } from '../../data/catC';
import { fmtDay } from '../../engine/core/time';
import { airportQualPlan, bookAirportQuals, crewRev, familyWord } from '../../engine/crew';
import { catCCity, catCOfPattern, catCWhy, qualifiedCaptains } from '../../engine/crew/airportQual';
import { typeOf } from '../../engine/core/perf';
import { lockOf } from '../../engine/scenario';
import { Modal, Seg } from '../components/ui';
import { Help } from '../components/Help';
import { LockNote } from '../components/Locked';
import { money } from '../format';
import { store, useGame, type ModalSpec } from '../store';

export function AirportQualModal({ code: code0, family: fam0, crewIds, back }: { code?: string; family?: RatingFamily; crewIds?: string[]; back?: ModalSpec }) {
  const g = useGame();
  const close = () => (back ? store.openModal(back) : store.closeModal());
  // The types we fly with captains on them; the airports our work goes to first.
  const fams = useMemo(() => [...new Set(Object.values(g.fleet).map((a) => typeOf(a.typeId).family))], [g.fleet]);
  const work = new Set(Object.values(g.contracts).filter((k) => k.status === 'active' || k.status === 'signed').flatMap((k) => catCOfPattern(k.pattern)));
  const codes = Object.keys(CAT_C).sort((a, b) => Number(work.has(b)) - Number(work.has(a)));
  const [code, setCode] = useState(code0 && codes.includes(code0) ? code0 : codes[0]);
  const [family, setFamily] = useState<RatingFamily | 'all'>(fam0 ?? (crewIds ? 'all' : fams[0] ?? 'all'));
  const rows = useMemo(() => airportQualPlan(g, code, family === 'all' ? undefined : family).filter((r) => !crewIds || crewIds.includes(r.crewId)).sort((a, b) => Number(a.day === null) - Number(b.day === null)), [g, code, family, crewIds, crewRev(g), g.training.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = rows.filter((r) => r.day !== null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const picked = ready.filter((r) => !off.has(r.crewId));
  const all = Object.values(g.crew).filter((c) => c.role === 'CPT' && !c.notice && (family === 'all' || c.ratings.includes(family)));
  const have = qualifiedCaptains(g, code, family === 'all' ? undefined : family).length;
  const booked = g.training.filter((t) => t.kind === 'airport' && t.airport === code && all.some((c) => c.id === t.crewId)).length;
  const cost = picked.length * CAT_C_QUAL.cost;
  const lock = lockOf(g, 'training');
  const pct = (n: number) => `${all.length ? (n / all.length) * 100 : 0}%`;
  const flip = (id: string) => {
    const s = new Set(off);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setOff(s);
  };
  const go = () => {
    const r = store.act((gg) => bookAirportQuals(gg, code, picked.map((x) => x.crewId)));
    if (r.ok) close();
  };
  return (
    <Modal title="Airport training · Category C" icon={<Mountain className="accent" />} onClose={close} footer={
      <>
        <button className="btn" onClick={close}>Cancel</button>
        <span className="grow" />
        <button className="btn btn-primary" onClick={go} disabled={!picked.length || !!lock || g.company.cash < cost}><GraduationCap /> {picked.length ? `Book ${picked.length} captain${picked.length > 1 ? 's' : ''} · ${money(cost)}` : 'Nobody to book'}</button>
      </>
    }>
      <div className="col gap-12">
        <LockNote why={lock} />
        <div className="cv-chips aq-airports">
          {codes.map((x) => (
            <button key={x} className={`cv-chip ${x === code ? 'on' : ''}`} onClick={() => { setCode(x); setOff(new Set()); }} aria-pressed={x === code}>
              <b>{catCCity(x)}</b>{work.has(x) && <span className="tiny accent"> · our work</span>}
            </button>
          ))}
        </div>
        <div className="small muted">{catCCity(code)}: {catCWhy(code)} <Help title="Category C airports">
          <p>Some airports need a special briefing and a simulator session before a captain flies there. EASA calls them Category C.</p>
          <p>One day each, about {money(CAT_C_QUAL.cost)}. The roster only puts qualified captains on those flights.</p>
          <p>Each captain takes a free day at home in the next two weeks.</p>
        </Help></div>
        {!crewIds && fams.length > 1 && (
          <Seg<RatingFamily | 'all'> value={family} onChange={(v) => { setFamily(v); setOff(new Set()); }} options={[...fams.map((f) => ({ value: f as RatingFamily | 'all', label: familyWord(f) })), { value: 'all', label: 'All types' }]} />
        )}
        {/* Qualified, booked and these picks against all the captains. */}
        <div className="aq-meter" role="img" aria-label={`${have} of ${all.length} captains qualified, ${booked} booked, ${picked.length} picked`}>
          <span className="aq-have" style={{ width: pct(have) }} />
          <span className="aq-booked" style={{ width: pct(booked) }} />
          <span className="aq-pick" style={{ width: pct(picked.length) }} />
        </div>
        <div className="row gap-12 wrap small">
          <span className="row gap-4"><i className="aq-k aq-have" />Qualified <b className="num">{have}</b></span>
          {booked > 0 && <span className="row gap-4"><i className="aq-k aq-booked" />Booked <b className="num">{booked}</b></span>}
          <span className="row gap-4"><i className="aq-k aq-pick" />Picked <b className="num">{picked.length}</b></span>
          <span className="muted">of {all.length} captains</span>
        </div>
        {ready.length > 1 && (
          <div className="row gap-8">
            <button className="btn btn-sm" onClick={() => setOff(new Set())}><Check /> All</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setOff(new Set(ready.map((r) => r.crewId)))}>None</button>
          </div>
        )}
        {!rows.length && <div className="small good row gap-4"><Check className="sc-ico-s" /> Every captain here is qualified or booked for {catCCity(code)}.</div>}
        <div className="kp-people">
          {rows.map((r) => {
            const c = g.crew[r.crewId];
            const on = r.day !== null && !off.has(r.crewId);
            return (
              <button key={r.crewId} className={`kp-person aq-person ${r.day === null ? 'skipped' : on ? 'on' : ''}`} onClick={() => r.day !== null && flip(r.crewId)} disabled={r.day === null} aria-pressed={on}>
                <span className={`aq-box ${on ? 'on' : ''}`}>{on && <Check />}</span>
                <span className="col grow" style={{ minWidth: 0, textAlign: 'left' }}>
                  <b className="ellipsis">{c.last}, {c.first.charAt(0)}.</b>
                  <span className="tiny muted ellipsis">{r.day !== null ? `Simulator ${fmtDay(r.day)} · ${c.ratings.map(familyWord).join(', ')}` : r.why}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
