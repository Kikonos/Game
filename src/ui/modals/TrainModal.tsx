// Training (B5, v0.6): type conversion (the bulk ConvertModal for this one person: same rules and prices),
// command upgrade or purser course for one crew member (crew.trainCrew).

import { ArrowRight, GraduationCap } from 'lucide-react';
import { useState } from 'react';
import { BAL } from '../../engine/core/balance';
import { DAY, dayStart, fmtDate } from '../../engine/core/time';
import type { TrainingKind } from '../../engine/core/types';
import { classOf, courseLeaveLine, courseStartLine, courseWindow, crewName, minHoursFor, passChanceOf, trainCrew, upgradeCheck } from '../../engine/crew';
import { Modal, Seg } from '../components/ui';
import { Help } from '../components/Help';
import { money } from '../format';
import { KV } from '../screens/common';
import { ROLE_LABEL } from '../screens/screenLogic';
import { store, useGame } from '../store';
import { lockOf } from '../../engine/scenario';
import { LockNote } from '../components/Locked';
import { CAT_C, CAT_C_QUAL } from '../../data/catC';
import { catCCity, catCOfPattern, catCWhy } from '../../engine/crew/airportQual';

type Kind = 'convert' | 'remove' | Extract<TrainingKind, 'command' | 'sccm' | 'airport'>;
const KIND_LABEL: Record<Kind, string> = { convert: 'Type conversion…', command: 'Command upgrade', sccm: 'Purser course', remove: 'Remove a type…', airport: 'Airport (Cat C)' };

export function TrainModal({ crewId }: { crewId: string }) {
  const g = useGame();
  const c = g.crew[crewId];
  const kinds: Kind[] = ['convert'];
  if (c?.role === 'FO') kinds.push('command');
  if (c?.role === 'CC') kinds.push('sccm');
  // v0.26 a captain: a Category C airport qualification (briefing and a simulator day).
  const cats = Object.keys(CAT_C).filter((code) => !c?.airports?.includes(code) && !g.training.some((t) => t.crewId === c?.id && t.kind === 'airport' && t.airport === code));
  if (c?.role === 'CPT' && cats.length) kinds.push('airport');
  // The airport first that our work flies to.
  const work = new Set(Object.values(g.contracts).filter((k) => k.status === 'active' || k.status === 'signed').flatMap((k) => catCOfPattern(k.pattern)));
  const [airport, setAirport] = useState<string>(() => cats.find((x) => work.has(x)) ?? cats[0] ?? 'FNC');
  // v0.23 cabin crew on two or three types can give one up (a place free for another type).
  if (c && (c.role === 'CC' || c.role === 'PUR') && c.ratings.length > 1) kinds.push('remove');
  const [kind, setKind] = useState<Kind>('convert');
  if (!c) return null;
  const k = classOf(g, c.id);
  const q = kind === 'airport' ? CAT_C_QUAL : kind === 'command' ? { days: BAL.commandUpgrade.days, cost: BAL.commandUpgrade.cost } : { days: BAL.sccmCourse.days, cost: BAL.sccmCourse.cost };
  const convert = () => store.openModal({ kind: 'convert', crewIds: [c.id] });
  const remove = () => store.openModal({ kind: 'removeRating', crewIds: [c.id], back: { kind: 'person', crewId: c.id } });
  // Careers round: a command upgrade or purser course goes through the Upgrade dialog (seniority, phases, pass chance).
  const upgrade = () => store.openModal({ kind: 'upgrade', group: kind === 'command' ? 'pilot' : 'cabin', family: c.ratings[0], picks: [c.id] });
  const up = kind === 'command' || kind === 'sccm' ? upgradeCheck(g, c) : null;
  // Courses round: the dates it will really use (after the current trip, around annual leave).
  const w = kind === 'command' || kind === 'sccm' || kind === 'airport' ? courseWindow(g, c, kind, q.days) : null;
  const train = () => {
    const res = store.act((gg) => trainCrew(gg, c.id, kind as TrainingKind, c.ratings[0] ?? 'A320', kind === 'airport' ? airport : undefined));
    if (res.ok) store.closeModal();
  };
  return (
    <Modal title={`Train ${crewName(c)}`} icon={<GraduationCap className="accent" />} onClose={() => store.closeModal()} footer={
      <>
        <button className="btn" onClick={() => store.closeModal()}>Cancel</button>
        {kind === 'remove'
          ? <button className="btn btn-primary" onClick={remove}><ArrowRight /> Choose the type</button>
          : kind === 'convert'
          ? <button className="btn btn-primary" onClick={convert} disabled={!!lockOf(g, 'training')}><ArrowRight /> Plan the conversion</button>
          : up ? <button className="btn btn-primary" onClick={upgrade} disabled={!up.ok || !!lockOf(g, 'training')}><ArrowRight /> Plan the upgrade</button>
          : <button className="btn btn-primary" onClick={train} disabled={g.company.cash < q.cost || !!lockOf(g, 'training')}><GraduationCap /> Start for {money(q.cost)}</button>}
      </>
    }>
      <div className="col gap-16">
        <LockNote why={lockOf(g, 'training')} />
        <div className="small muted">{ROLE_LABEL[c.role]} · rated {c.ratings.join(', ') || 'none'} · {Math.round(c.totalHours).toLocaleString('en-US')} h</div>
        {k && <div className="small warn">Booked on {k.no} ({fmtDate(k.start)} – {fmtDate(k.end - 1)}). Cancel it from the classes chip on the Crew screen.</div>}
        {kinds.length > 1 && <div className="sc-seg-wrap"><Seg<Kind> value={kind} onChange={setKind} options={kinds.map((x) => ({ value: x, label: KIND_LABEL[x] }))} /></div>}
        {kind === 'remove' ? (
          <div className="small muted">Holds {c.ratings.length} of 3 types <Help title="Removing a type">
            <p>Cabin crew hold up to 3 types. Removing one frees a place for another.</p>
            <p>It costs nothing. To fly that type again they take its course again.</p>
          </Help></div>
        ) : kind === 'convert' ? (
          <div className="small muted">Pilots about 6 weeks · cabin crew about 8 days <Help title="Type conversion">
            <p>A type conversion puts this person in a class on the new type, with the same rules and prices as a bulk conversion.</p>
            <p>Between the A320 and the A330 it is a CCQ: about {BAL.conv.pilotCcqDays} days for pilots, {BAL.conv.cabinCcqDays} for cabin crew, and they keep the old type.</p>
            <p>To convert several people at once, use Select on the Crew screen.</p>
          </Help></div>
        ) : kind === 'airport' ? (
          <>
            <div className="sc-seg-wrap"><Seg<string> value={airport} onChange={setAirport} options={cats.map((x) => ({ value: x, label: catCCity(x) }))} /></div>
            <div className="small muted">{catCCity(airport)}: {catCWhy(airport)} <Help title="Category C airports">
              <p>Some airports need more than the usual briefing: mountains, wind shear, a short or very high runway. EASA calls them Category C (ORO.FC.105).</p>
              <p>Before a captain flies there, they get a briefing and a simulator session for that airport. The roster only puts qualified captains on those flights.</p>
              <p>Qualified: {c.airports?.length ? c.airports.map(catCCity).join(', ') : 'none yet'}.</p>
            </Help></div>
            <KV rows={[
              ['Simulator day', fmtDate(w?.start ?? dayStart(g.now) + DAY)],
              ['Cost', money(q.cost)],
            ]} />
            {w?.after && <div className="small accent">{courseStartLine(g, w)}</div>}
            <div className="small dim">Rostered duties that day are re-crewed automatically.</div>
          </>
        ) : (
          <>
            <KV rows={[
              ['Course', `${q.days} days`],
              ['Starts', w && w.start > g.now ? fmtDate(w.start) : 'Today'],
              ['Back on the line', fmtDate(w?.end ?? dayStart(g.now) + q.days * DAY)],
              ['Cost', money(q.cost)],
              ...(kind === 'command' ? [['Pass chance', `${Math.round(passChanceOf(g, c.id) * 100)}%`] as [string, string]] : []),
            ]} />
            {up && !up.ok && <div className="small warn">{up.key === 'hours' ? `Needs ${minHoursFor(c.role).toLocaleString('en-US')} h` : up.why}</div>}
            {w?.after && <div className="small accent">{courseStartLine(g, w)}</div>}
            {w?.leave.map((b) => <div key={b.from} className="small warn">{courseLeaveLine(g, b)}</div>)}
            <div className="small dim">Rostered duties in the course window are re-crewed automatically.</div>
          </>
        )}
      </div>
    </Modal>
  );
}
