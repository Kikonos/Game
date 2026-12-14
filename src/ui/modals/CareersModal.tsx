// Careers round: the seniority list (Crew › People › Careers) and the Upgrade dialog (engine/crew/career.ts).
// Seniority list: pilots or cabin, by type, everyone of the rank by seniority, with an hours bar against the line to
// move up, the record grade and a tag (next up, in the course, waiting, retry date). Upgrade: as Move crew, pick the
// type and how many, the game proposes the most senior eligible, a tap swaps people. Both ranks' meters now and
// after, the command course phases and pass chance, the vacancy chain and the cost against hiring from outside.

import '../../styles/acmi/careers.css';
import { AlertTriangle, ArrowRight, ArrowUp, CalendarClock, Check, ChevronsUp, Hourglass, Medal, UserPlus } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../../engine/core/balance';
import { DAY, fmtDate } from '../../engine/core/time';
import type { CrewMember, GameState, Role } from '../../engine/core/types';
import {
  bookUpgrades, careerLadder, careerPull, careerWait, courseLeaveLine, courseStartLine, groupOf, inUpgradeCourse, seniorityOf, upgradeCheck, defaultUpgrade, familyLabel, minHoursFor, staffingAssign, UP_FROM, UP_TO, UPGRADE_MAX, upgradeFamilies, upgradePhases, upgradeProposal,
  type CareerGroup, type LadderRow, type UpgradeProposal,
} from '../../engine/crew';
import { lockOf } from '../../engine/scenario';
import { Modal, Seg, Stepper } from '../components/ui';
import { Help } from '../components/Help';
import { GradeMark } from '../components/RecordCard';
import { LockNote } from '../components/Locked';
import { money } from '../format';
import { store, useGame } from '../store';
import { Cover } from './MoveCrewModal';

const RANK: Record<Role, string> = { CPT: 'Captains', FO: 'First officers', PUR: 'Pursers', CC: 'Cabin crew' };
const ONE: Record<Role, string> = { CPT: 'captain', FO: 'first officer', PUR: 'purser', CC: 'cabin crew' };
const PHASE_ICON: Record<string, string> = { ground: 'cr-ph-ground', sim: 'cr-ph-sim', line: 'cr-ph-line', check: 'cr-ph-check' };
/** '21 Jul' (the year left off). */
const dm = (t: number) => fmtDate(t).replace(/ \d{4}$/, '');
const hrs = (h: number) => `${Math.round(h).toLocaleString('en-US')} h`;
const pct = (p: number) => `${Math.round(p * 100)}%`;
const short = (c: { first: string; last: string }) => `${c.last}, ${c.first.charAt(0)}.`;
const passTone = (p: number) => (p >= 0.9 ? 'good' : p >= 0.75 ? 'accent' : p >= 0.65 ? 'warn' : 'bad');

/** Hours against the line to move up (the tick at the middle of the bar). */
export function HoursBar({ hours, role }: { hours: number; role: Role }) {
  const min = minHoursFor(role);
  const max = min * 2;
  const over = hours >= min;
  return (
    <span className="cr-hours" title={`${hrs(hours)} of ${hrs(min)}`}>
      <span className={`cr-h-fill ${over ? 'over' : ''}`} style={{ width: `${Math.min(100, (hours / max) * 100)}%` }} />
      <span className="cr-h-tick" />
    </span>
  );
}

/** The person's tag on the ladder. */
function Tag({ r }: { r: LadderRow }) {
  if (r.course && r.course.start > store.exact) return <span className="cr-tag info"><CalendarClock /> Booked · {dm(r.course.start)}</span>;
  if (r.course) return <span className="cr-tag info"><ChevronsUp /> {r.course.phase ?? 'Course'} · {fmtDate(r.course.end - 1)}</span>;
  if (r.next) return <span className="cr-tag accent"><ArrowUp /> Next up</span>;
  if (r.wait && r.wait.beyond > 0) return <span className={`cr-tag ${r.wait.outside ? 'bad' : 'warn'}`}><Hourglass /> Waiting {Math.round(r.wait.months)} mo</span>;
  const k = r.check.key;
  if (r.check.ok) return <span className="cr-tag good"><Check /> Ready</span>;
  if (k === 'grade' || k === 'warning') return <span className="cr-tag bad">{r.check.why}</span>;
  if (k === 'hours' || k === 'rank') return null;
  return <span className="cr-tag dim">{r.check.why}</span>;
}

/** A rank's crew against the need on a type: a small meter. */
function RankMeter({ label, have, need }: { label: string; have: number; need: number }) {
  const max = Math.max(1, have, need) * 1.1;
  const tone = need && have < need ? (have < need * 0.9 ? 'bad' : 'warn') : 'good';
  return (
    <div className={`cr-rank ${tone}`}>
      <div className="row between gap-8"><b className="small">{label}</b><span className="num small"><b className={tone}>{have}</b> <span className="tiny muted">of {need}</span></span></div>
      <div className="mv-meter"><span className={`mv-m-after ${tone}`} style={{ width: `${(have / max) * 100}%` }} />{need > 0 && <span className="mv-m-need" style={{ left: `${(need / max) * 100}%` }} />}</div>
    </div>
  );
}

function GroupFamily({ group, family, fams, onGroup, onFamily, children }: { group: CareerGroup; family: RatingFamily | null; fams: RatingFamily[]; onGroup: (g: CareerGroup) => void; onFamily: (f: RatingFamily) => void; children?: ReactNode }) {
  return (
    <div className="mv-route-row">
      <Seg<CareerGroup> value={group} onChange={onGroup} options={[{ value: 'pilot', label: <>FO <ArrowUp className="cr-seg-ico" /> CPT</> }, { value: 'cabin', label: <>CC <ArrowUp className="cr-seg-ico" /> PUR</> }]} />
      <div className="cv-chips cr-fams">
        {fams.map((f) => <button key={f} className={`cv-chip mv-chip ${f === family ? 'on' : ''}`} onClick={() => onFamily(f)} aria-pressed={f === family}><b>{familyLabel(f)}</b></button>)}
      </div>
      {children}
    </div>
  );
}

// ---------- the seniority list ----------

export function CareersModal({ group: g0, family: f0 }: { group?: CareerGroup; family?: RatingFamily }) {
  const g = useGame();
  const [group, setGroup] = useState<CareerGroup>(g0 ?? 'pilot');
  const fams = useMemo(() => upgradeFamilies(g, group), [g, group]);
  const [family, setFamily] = useState<RatingFamily | null>(f0 ?? upgradeFamilies(g, g0 ?? 'pilot')[0] ?? null);
  const [upper, setUpper] = useState(false);
  const fam = family && fams.includes(family) ? family : fams[0] ?? null;
  const role = upper ? UP_TO[group] : UP_FROM[group];
  const day = Math.floor(g.now / DAY);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => (fam ? careerLadder(g, group, fam, role) : []), [g, group, fam, role, day]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lines = useMemo(() => staffingAssign(g).lines, [g, day]);
  const line = (r: Role) => lines.find((l) => l.family === fam && l.role === r);
  const lo = upper ? [] : rows;
  const ready = lo.filter((r) => r.check.ok).length;
  const waiting = lo.filter((r) => r.wait && r.wait.beyond > 0).length;
  const inCourse = lo.filter((r) => r.course).length;
  const lock = lockOf(g, 'training');
  const pickGroup = (x: CareerGroup) => { setGroup(x); setFamily(upgradeFamilies(g, x)[0] ?? null); setUpper(false); };
  const up = UP_TO[group];
  const lowR = UP_FROM[group];
  return (
    <Modal size="wide" className="mv-modal cr-modal" title="Careers" icon={<Medal className="accent" />} onClose={() => store.closeModal()} footer={
      <>
        <button className="btn" onClick={() => store.closeModal()}>Close</button>
        <span className="grow" />
        <LockNote why={lock} />
        <button className="btn btn-primary" disabled={!fam || !!lock} onClick={() => fam && store.openModal({ kind: 'upgrade', group, family: fam })}><ChevronsUp /> Upgrade</button>
      </>
    }>
      <section className="mv-route" aria-label="Ladder">
        <GroupFamily group={group} family={fam} fams={fams} onGroup={pickGroup} onFamily={(f) => { setFamily(f); }} />
      </section>
      {!fam && <div className="small muted">Nobody of this rank yet.</div>}
      {fam && (
        <>
          <div className="cr-ladder" aria-label="The ladder on this type">
            <RankMeter label={RANK[up]} have={line(up)?.have ?? 0} need={line(up)?.need ?? 0} />
            <div className="cr-steps">
              <span className="cr-step good" title="Ready to move up now"><ArrowUp /><b className="num">{upper ? '–' : ready}</b><span className="tiny">ready</span></span>
              <span className="cr-step info" title="In the course now"><ChevronsUp /><b className="num">{upper ? '–' : inCourse}</b><span className="tiny">in course</span></span>
              <span className={`cr-step ${waiting ? 'warn' : 'dim'}`} title="Waiting more than a year"><Hourglass /><b className="num">{upper ? '–' : waiting}</b><span className="tiny">waiting</span></span>
            </div>
            <RankMeter label={RANK[lowR]} have={line(lowR)?.have ?? 0} need={line(lowR)?.need ?? 0} />
          </div>
          <div className="row between gap-8 cr-list-head">
            <Seg<'low' | 'up'> value={upper ? 'up' : 'low'} onChange={(v) => setUpper(v === 'up')} options={[{ value: 'low', label: RANK[lowR] }, { value: 'up', label: RANK[up] }]} />
            <span className="tiny muted row gap-4">
              <span className="cr-key-tick" /> {hrs(minHoursFor(lowR))}
              <Help title="Seniority">
                <p>Each person has a number in their group by hire date. Number 1 joined first.</p>
                <p>To move up: {hrs(BAL.commandUpgrade.minHours)} for a first officer, {hrs(BAL.career.purserMinHours)} for cabin crew. Grade A to C. No final warning.</p>
                <p>Next up is the most senior who is ready. Skipping them hurts their morale.</p>
                <p>A first officer ready for more than {BAL.career.wait.graceMonths} months with no upgrade on the type loses morale bit by bit. Hiring captains from outside makes it worse.</p>
              </Help>
            </span>
          </div>
          <div className="cr-list" role="list">
            {rows.map((r) => {
              const c = g.crew[r.id];
              return (
                <button key={r.id} role="listitem" className={`cr-row ${r.next ? 'next' : ''} ${!r.check.ok && r.check.key !== 'busy' && r.check.key !== 'course' && r.check.key !== 'rank' ? 'dim-row' : ''}`} onClick={() => store.openPerson(r.id)}>
                  <span className="cr-sen num">#{r.sen}</span>
                  <span className={`sc-role r-${c.role}`}>{c.role}</span>
                  <b className="ellipsis cr-name">{short(c)}</b>
                  <GradeMark grade={r.grade} size="tiny" />
                  <HoursBar hours={r.hours} role={UP_FROM[group]} />
                  <span className="tiny muted num cr-hnum">{Math.round(r.hours / 100) / 10}k</span>
                  <span className="cr-tagcell"><Tag r={r} /></span>
                </button>
              );
            })}
            {!rows.length && <div className="small muted sc-pad">Nobody of this rank on the {familyLabel(fam)}.</div>}
          </div>
        </>
      )}
    </Modal>
  );
}

// ---------- the upgrade dialog ----------

function Phases({ p }: { p: UpgradeProposal }) {
  const ph = upgradePhases(0, BAL.commandUpgrade.days * DAY);
  const total = BAL.commandUpgrade.days * DAY;
  return (
    <div className="cr-phases" aria-label="Command course">
      <div className="cr-ph-bar">
        {ph.map((x) => <span key={x.key} className={`cr-ph ${PHASE_ICON[x.key]}`} style={{ width: `${((x.to - x.from) / total) * 100}%` }} />)}
      </div>
      <div className="cr-ph-lbls">
        {ph.map((x) => (
          <span key={x.key} className="tiny row gap-4">
            <span className={`cr-ph-dot ${PHASE_ICON[x.key]}`} /><b>{x.label}</b><span className="dim">{Math.round((x.to - x.from) / DAY)} d</span>
          </span>
        ))}
      </div>
      {p.chosen.length > 0 && (
        <div className="cr-pass">
          <span className="small muted">Pass chance</span>
          <span className="cr-pass-bar"><span className={passTone(p.pass)} style={{ width: `${p.pass * 100}%` }} /></span>
          <b className={`num ${passTone(p.pass)}`}>{pct(p.pass)}</b>
          <Help title="The final check">
            <p>The chance follows their record. About {pct(BAL.career.pass.atC)} at grade C, {pct(BAL.career.pass.atA)} at grade A.</p>
            <p>A fail sends them back to first officer. They can try again after {BAL.career.retryMonths} months.</p>
          </Help>
        </div>
      )}
    </div>
  );
}

/** The vacancy chain: each move up frees a seat below; hire to refill it or not. And the cost against hiring outside. */
function Chain({ p }: { p: UpgradeProposal }) {
  const k = p.chosen.length;
  if (!k) return null;
  const inside = p.cost + p.refill.cost;
  const outside = p.outside.cost;
  const max = Math.max(1, inside, outside);
  const save = outside - inside;
  const sooner = p.outside.ready !== null ? Math.round((p.outside.ready - p.ready) / DAY) : 0;
  return (
    <div className="cr-chain">
      <div className="cr-chain-row" aria-label="Vacancy chain">
        <span className="cr-node"><span className={`sc-role r-${p.from}`}>{p.from}</span><b className="num">{k}</b></span>
        <ArrowRight className="cr-chain-ico" />
        <span className="cr-node up"><span className={`sc-role r-${p.to}`}>{p.to}</span><b className="num">+{k}</b></span>
      </div>
      <div className="cr-chain-row">
        <span className="cr-node"><span className="small">{k} {p.from} seat{k === 1 ? '' : 's'} free</span></span>
        <ArrowRight className="cr-chain-ico" />
        {p.refill.n > 0
          ? <span className="cr-node hire"><UserPlus className="sc-ico-s" /><span className="small">Hire {p.refill.n} {p.refill.n === 1 ? ONE[p.from] : RANK[p.from].toLowerCase()} · {money(p.refill.cost)}</span></span>
          : <span className="cr-node ok"><Check className="sc-ico-s" /><span className="small">Spare crew cover it</span></span>}
      </div>
      <div className="cr-cmp">
        <div className="cr-cmp-row">
          <span className="small">Upgrade</span>
          <span className="cr-cmp-bar"><span className="in" style={{ width: `${(inside / max) * 100}%` }} /></span>
          <b className="num small">{money(inside)}</b>
          <span className="tiny dim nowrap">{dm(p.ready - 1)}</span>
        </div>
        <div className="cr-cmp-row">
          <span className="small">Hire {k} outside</span>
          <span className="cr-cmp-bar"><span className="out" style={{ width: `${(outside / max) * 100}%` }} /></span>
          <b className="num small">{money(outside)}</b>
          <span className="tiny dim nowrap">{p.outside.ready !== null ? dm(p.outside.ready) : ''}</span>
        </div>
        <div className="row between small">
          <span className={save >= 0 ? 'good' : 'muted'}>{save >= 0 ? `Saves ${money(save)}` : `Costs ${money(-save)} more`}{sooner > 0 ? ` · ${sooner} days sooner` : sooner < 0 ? ` · ${-sooner} days later` : ''}</span>
          <Help title="Upgrade or hire">
            <p>Upgrade: the course for each, plus hiring {RANK[p.from].toLowerCase()} if the seats they leave are needed.</p>
            <p>Hire outside: rated {RANK[p.to].toLowerCase()} from the market, with an agency fee once the month's pool is used.</p>
            <p>Pay rise {money(p.payRise)} a month each. Hiring {RANK[p.to].toLowerCase()} from outside also hurts {RANK[p.from].toLowerCase()} waiting to move up.</p>
          </Help>
        </div>
      </div>
    </div>
  );
}

export function UpgradeModal({ group: g0, family: f0, picks: p0 }: { group?: CareerGroup; family?: RatingFamily; picks?: string[] }) {
  const g = useGame();
  const [init] = useState(() => defaultUpgrade(g, g0 ?? 'pilot', f0));
  const [group, setGroup] = useState<CareerGroup>(init?.group ?? g0 ?? 'pilot');
  const fams = useMemo(() => upgradeFamilies(g, group), [g, group]);
  const [family, setFamily] = useState<RatingFamily | null>(init?.family ?? f0 ?? null);
  const [n, setN] = useState(p0?.length ?? init?.n ?? 1);
  const [picks, setPicks] = useState<string[] | null>(p0 ?? null);
  const [all, setAll] = useState(false);
  const p = useMemo(() => (family ? upgradeProposal(g, { group, family, n, picks: picks ?? undefined }) : null), [g, group, family, n, picks]);
  const close = () => store.closeModal();
  const pickGroup = (x: CareerGroup) => {
    setGroup(x);
    const d = defaultUpgrade(g, x);
    setFamily(d?.family ?? upgradeFamilies(g, x)[0] ?? null);
    setN(d?.n ?? 1);
    setPicks(null);
  };
  const pickFamily = (f: RatingFamily) => { setFamily(f); setPicks(null); const d = defaultUpgrade(g, group, f); setN(d?.n ?? 1); };
  const free = p ? p.candidates.filter((c) => !c.busy) : [];
  const most = Math.min(UPGRADE_MAX, free.length);
  const chosen = p?.chosen ?? [];
  const count = chosen.length;
  const onCount = (v: number) => {
    if (picks && p) {
      const cur = free.filter((c) => picks.includes(c.id)).map((c) => c.id);
      setPicks(v > cur.length ? [...cur, ...free.filter((c) => !cur.includes(c.id)).slice(0, v - cur.length).map((c) => c.id)] : cur.slice(0, v));
    }
    setN(v);
  };
  const toggle = (id: string) => {
    const cur = picks ?? chosen;
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    setPicks(next);
    setN(next.length);
  };
  const book = () => {
    if (!p || !family) return;
    const res = store.act((gg) => bookUpgrades(gg, { group, family, n, picks: picks ?? undefined }));
    if (res.ok) close();
  };
  const lock = lockOf(g, 'training');
  const skipped = new Set(p?.skipped ?? []);
  // The free ones by seniority (the chosen and the next few); those busy now only with Show all.
  const lastChosen = Math.max(-1, ...free.map((c, i) => (chosen.includes(c.id) ? i : -1)));
  const listed = p ? (all ? p.candidates : free.slice(0, Math.max(lastChosen + 4, 8))) : [];
  const pilot = group === 'pilot';
  const cash = g.company.cash < (p?.cost ?? 0);
  return (
    <Modal size="wide" className="cv-modal mv-modal cr-modal" title="Upgrade" icon={<ChevronsUp className="accent" />} onClose={close} footer={
      <>
        <button className="btn" onClick={close}>Cancel</button>
        <span className="grow small muted ellipsis">{p && count ? `Back on the line ${fmtDate(p.ready - 1)}` : ''}</span>
        <LockNote why={lock} />
        <button className="btn btn-primary" data-enter onClick={book} disabled={!p || !count || !!lock || cash}>
          <ChevronsUp /> {p && count ? `Upgrade ${count} · ${money(p.cost)}` : 'Upgrade'}
        </button>
      </>
    }>
      <section className="mv-route" aria-label="Upgrade">
        <GroupFamily group={group} family={family} fams={fams} onGroup={pickGroup} onFamily={pickFamily}>
          <span className="grow" />
          <span className="upper dim">How many</span>
          <Stepper value={count} onChange={onCount} min={0} max={Math.max(most, count)} />
        </GroupFamily>
      </section>
      {!p && <div className="small muted">Pick a type.</div>}
      {p && family && (
        <>
          <div className="mv-covers">
            <Cover label={`${familyLabel(family)} ${p.to}`} c={p.upper} out={false} />
            <Cover label={`${familyLabel(family)} ${p.from}`} c={p.lower} out />
          </div>
          <div className="cv-cols">
            <div className="col gap-8" style={{ minWidth: 0 }}>
              <div className="row between">
                <span className="upper dim">Who moves up ({count}) <Help title="Who the game proposes">
                  <p>The most senior who are ready go first.</p>
                  <p>Tap a name to take them off or add them.</p>
                  <p>Skipping someone more senior hurts their morale a little.</p>
                </Help></span>
                <span className="tiny dim">{free.length} ready</span>
              </div>
              {!p.candidates.length && <div className="small muted">Nobody on the {familyLabel(family)} is ready to move up.</div>}
              <div className="cv-people mv-people">
                {listed.map((x) => {
                  const c = g.crew[x.id];
                  const on = chosen.includes(x.id);
                  const sk = skipped.has(x.id);
                  return (
                    <button key={x.id} className={`cv-person mv-person cr-person ${on ? 'on' : ''} ${x.busy ? 'skipped' : ''}`} onClick={() => !x.busy && toggle(x.id)} aria-pressed={on} disabled={x.busy}>
                      <span className={`rb-check ${on ? 'on' : ''}`} aria-hidden>{on && <Check />}</span>
                      <span className="cr-sen num">#{x.sen}</span>
                      <span className="col cv-person-txt">
                        <span className="row gap-4"><b className="ellipsis">{short(c)}</b><GradeMark grade={x.grade} size="tiny" />{sk && <span className="cr-tag warn">Skipped</span>}</span>
                        <span className="tiny muted ellipsis">{hrs(x.hours)}{x.busy ? ` · ${x.why}` : ''}{on && p.windows[x.id]?.after ? <span className="accent"> · {courseStartLine(g, p.windows[x.id])}</span> : null}</span>
                      </span>
                      {pilot && <span className={`cr-pct num small ${passTone(x.pass)}`} title="Pass chance">{pct(x.pass)}</span>}
                    </button>
                  );
                })}
              </div>
              {p.candidates.length > listed.length && <button className="btn btn-ghost btn-sm" onClick={() => setAll(true)}>Show all {p.candidates.length}</button>}
            </div>
            <div className="col gap-12 cv-right" style={{ minWidth: 0 }}>
              <div className="row between"><span className="upper dim">{pilot ? 'Command course' : 'Purser course'}</span><span className="tiny dim">{p.days} days · {money(p.costEach)} each</span></div>
              {pilot ? <Phases p={p} /> : <div className="small muted">Safety, first aid and leading the cabin. Everyone passes.</div>}
              <div className="upper dim">Seat chain</div>
              <Chain p={p} />
              {chosen.flatMap((id) => (p.windows[id]?.leave ?? []).map((b) => (
                <div key={`${id}:${b.from}`} className="small row gap-8 cv-warn warn"><CalendarClock className="sc-ico-s" /><span>{short(g.crew[id])} {courseLeaveLine(g, b).replace(/^On/, 'on')}</span></div>
              )))}
              {chosen.some((id) => p.windows[id]?.leave.length) && <div className="tiny muted">Most move their leave to right after the course. <Help title="Courses over leave">
                <p>Someone on approved leave in the course dates is offered the course and encouraged to take it.</p>
                <p>Most say yes. Their leave moves to right after the course, same days.</p>
                <p>A few keep their leave. The course then starts after it.</p>
              </Help></div>}
              {p.skipped.length > 0 && <div className="small row gap-8 cv-warn warn"><AlertTriangle className="sc-ico-s" /><span>{p.skipped.length} more senior skipped. Their morale drops.</span></div>}
              {cash && <div className="small row gap-8 cv-warn bad"><AlertTriangle className="sc-ico-s" /><span>Not enough cash.</span></div>}
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}

// ---------- the person sheet's career line ----------

/** Seniority, the hours bar to the next rank, a tag; the career pull explained behind the '?'. */
export function CareerLine({ g, c }: { g: GameState; c: CrewMember }) {
  if (c.notice || c.status === 'joining') return null;
  const s = seniorityOf(g, c.id);
  if (!s) return null;
  const group = groupOf(c.role);
  const up = c.role === UP_FROM[group];
  const x = up ? upgradeCheck(g, c) : null;
  const w = careerWait(g, c);
  const pull = careerPull(g, c);
  const course = inUpgradeCourse(g, c.id);
  const tag = course
    ? course.start > g.now ? <span className="cr-tag info"><CalendarClock /> Course from {dm(course.start)}</span> : <span className="cr-tag info"><ChevronsUp /> In the course</span>
    : !x ? null
    : w && w.beyond > 0 ? <span className={`cr-tag ${w.outside ? 'bad' : 'warn'}`}><Hourglass /> Waiting {Math.round(w.months)} mo</span>
    : x.ok ? <span className="cr-tag good"><Check /> Ready</span>
    : x.key === 'hours' ? <span className="cr-tag dim">{x.why}</span>
    : <span className={`cr-tag ${x.key === 'grade' || x.key === 'warning' ? 'bad' : 'dim'}`}>{x.why}</span>;
  return (
    <div className="cr-line small">
      <span className="muted">Seniority</span>
      <b className="num">#{s.n}</b>
      <span className="dim">of {s.of}</span>
      {up && <HoursBar hours={c.totalHours} role={c.role} />}
      {tag}
      <Help title="Career">
        <p>Number {s.n} of {s.of} {group === 'pilot' ? 'pilots' : 'cabin crew'} by hire date.</p>
        {up && <p>Moves up at {hrs(minHoursFor(c.role))} with grade A to C and no final warning.</p>}
        {w && <p>Ready for about {Math.round(w.months)} months. After {BAL.career.wait.graceMonths} months with no upgrade on the type, morale slips a little each day{w.outside ? ', faster while captains are hired from outside' : ''}.</p>}
        {pull.drift < 0 && <p>Now {pull.drift.toFixed(2)} a day. Resign risk ×{pull.resignX.toFixed(2)}. An upgrade on their type stops it.</p>}
      </Help>
      <span className="grow" />
      <button className="btn btn-ghost btn-sm" onClick={() => store.openModal({ kind: 'careers', group, family: c.ratings[0] })}><Medal /> Ladder</button>
    </div>
  );
}
