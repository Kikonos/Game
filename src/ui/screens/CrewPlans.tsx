// Crew planning round (the player: "somewhere where I can see planned/scheduled/current upgrades or moves and the
// ability to cancel them"): Crew › Plans. Everything booked or under way for crew (crew/plans.ts), grouped by kind:
// who, what, from → to, the dates and a meter of how far along it is (ticks at its phases). Chips filter by kind and
// status. Each row has Cancel: a small box by the button says what it costs (money back, money spent, morale) and
// what happens to the person, then calls it off through the engine.

import '../../styles/acmi/crewui.css';
import { AlertTriangle, ArrowRight, ArrowRightLeft, Medal, Banknote, CalendarX, Users, CalendarCheck, CalendarClock, ChevronDown, ChevronsUp, ClipboardCheck, ConciergeBell, GraduationCap, ListChecks, Luggage, Mountain, Plane, PlayCircle, School, Star, UserPlus, X, type LucideIcon } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { DAY, fmtDay } from '../../engine/core/time';
import type { GameState } from '../../engine/core/types';
import { cadetsTraining, cancelPlan, conversionClasses, crewPlans, crewRev, planCancelQuote, type PlanRow, type PlanStatus } from '../../engine/crew';
import { Help } from '../components/Help';
import { PopBox, usePopover } from '../components/Term';
import { money } from '../format';
import { lockOf } from '../../engine/scenario';
import { store } from '../store';
import { groupOf, KIND_ORDER, type PlanGroup, planRowsShown, STATUS_TIP, STATUS_WORD } from './crewPlansLogic';
import { trainingDash } from './trainingDash';

const GROUP: Record<PlanGroup, { label: string; icon: LucideIcon }> = {
  upgrade: { label: 'Upgrades', icon: ChevronsUp },
  class: { label: 'Type changes', icon: GraduationCap },
  hire: { label: 'New hires', icon: UserPlus },
  base: { label: 'Base moves', icon: Luggage },
  cadets: { label: 'Cadets', icon: School },
  airport: { label: 'Airport training', icon: Mountain },
  check: { label: 'Checks', icon: ClipboardCheck },
};
const STATUS_ICON: Record<PlanStatus, LucideIcon> = { planned: CalendarClock, booked: CalendarCheck, underway: PlayCircle };

/**
 * v0.30.4 the player: "Converting pilots should get their own icon, same for converting flight attendants, and the
 * others should be obvious." The row's icon says what it is (its colour says under way, booked or to book).
 */
function rowIcon(r: PlanRow): { icon: LucideIcon; word: string } {
  switch (r.kind) {
    case 'class':
    case 'next':
      return r.group === 'cabin' ? { icon: ConciergeBell, word: 'Cabin crew type change' } : { icon: Plane, word: 'Pilot type change' };
    case 'upgrade': return { icon: ChevronsUp, word: 'Command upgrade' };
    case 'purser': return { icon: Star, word: 'Purser course' };
    case 'hire': return r.group === 'cabin' ? { icon: ConciergeBell, word: 'New cabin crew' } : { icon: UserPlus, word: 'New pilots' };
    case 'base': return { icon: Luggage, word: 'Base move' };
    case 'cadets': return { icon: School, word: 'Cadets' };
    case 'airport': return { icon: Mountain, word: 'Airport training' };
    case 'check': return { icon: ClipboardCheck, word: 'Check' };
  }
}
const FOLD = 6;

/** 12 Sep, or 12 Sep → 23 Oct. */
function span(r: PlanRow): string {
  if (r.kind === 'base') return `since ${fmtDay(r.start)}`;
  if (r.kind === 'next') return `from ${fmtDay(r.start)}`;
  const a = fmtDay(r.start);
  const b = fmtDay(r.end - 1);
  return a === b ? a : `${a} → ${b}`;
}

function Meter({ r }: { r: PlanRow }) {
  const days = r.status === 'underway' && r.end > r.start ? Math.max(0, Math.ceil((r.end - store.exact) / DAY)) : null;
  return (
    <span className={`pl-meter ${r.status}`} aria-label={`${Math.round(r.progress * 100)}% done`}>
      <span className="pl-bar">
        <span className="pl-fill" style={{ width: `${Math.round(r.progress * 100)}%` }} />
        {(r.ticks ?? []).map((t, i) => <span key={i} className="pl-tick" style={{ left: `${t * 100}%` }} />)}
      </span>
      <span className="tiny muted pl-phase ellipsis">{r.phase ?? STATUS_WORD[r.status]}{days !== null && r.kind !== 'base' ? ` · ${days} d left` : ''}</span>
    </span>
  );
}

/** The Cancel button and its box: what calling it off costs and does, then Keep or the verb. */
function CancelBox({ g, r }: { g: GameState; r: PlanRow }) {
  const [open, toggle, close] = usePopover();
  const ref = useRef<HTMLButtonElement>(null);
  const q = open ? planCancelQuote(g, r.id) : null;
  return (
    <>
      <button ref={ref} className="btn btn-ghost btn-sm pl-cancel" onClick={toggle} aria-expanded={open} aria-label={`Cancel: ${r.what}, ${r.who}`}>
        <X /><span className="pl-cancel-l">Cancel</span>
      </button>
      {open && ref.current && q && (
        <PopBox anchor={ref.current} onClose={close} label="Cancel" className="pl-pop">
          <b>{r.what} · {r.who}</b>
          {q.block ? (
            <div className="small warn">{q.block}</div>
          ) : (
            <>
              <div className="pl-cost">
                <span className={`pl-tile ${q.refund ? 'good' : 'off'}`}><b className="num">{money(q.refund)}</b><span className="tiny">back</span></span>
                <span className={`pl-tile ${q.lost ? 'bad' : 'off'}`}><b className="num">{money(q.lost)}</b><span className="tiny">spent</span></span>
                {q.saved > 0 && <span className="pl-tile good"><b className="num">{money(q.saved)}</b><span className="tiny">not paid</span></span>}
                <span className={`pl-tile ${q.morale < 0 ? 'bad' : q.morale > 0 ? 'good' : 'off'}`}><b className="num">{q.morale > 0 ? '+' : ''}{q.morale}</b><span className="tiny">morale</span></span>
              </div>
              {q.lines.map((l) => <div key={l} className="small">{l}</div>)}
            </>
          )}
          <div className="row gap-8 pl-pop-act">
            <button className="btn btn-sm" onClick={close}>Keep</button>
            {!q.block && (
              <button className="btn btn-sm btn-danger" onClick={() => { close(); store.act((gg) => cancelPlan(gg, r.id), { toastOk: true }); }}>{q.verb}</button>
            )}
          </div>
        </PopBox>
      )}
    </>
  );
}

function PlanItem({ g, r }: { g: GameState; r: PlanRow }) {
  const tap = () => (r.crewId ? store.openPerson(r.crewId) : r.kind === 'class' ? store.openModal({ kind: 'classes' }) : r.kind === 'cadets' ? store.openModal({ kind: 'cadets' }) : r.kind === 'next' && r.family ? store.openModal({ kind: 'classPlan', family: r.family }) : undefined);
  const { icon: S, word } = rowIcon(r);
  return (
    <div className={`pl-row ${r.attention ? 'attn' : ''}`}>
      <span className={`pl-st ${r.status}`} title={`${word} · ${STATUS_WORD[r.status]}`} aria-label={`${word}, ${STATUS_WORD[r.status]}`}><S /><i className="pl-dot" aria-hidden /></span>
      <button className="pl-who" onClick={tap}>
        <span className="row gap-6 pl-who-top">
          {r.role && r.people === 1 && <span className={`sc-role r-${r.role}`}>{r.role}</span>}
          <b className="ellipsis">{r.who}</b>
        </span>
        <span className="tiny muted ellipsis">{r.what}{r.attention ? <span className="warn"> · {r.attention}</span> : null}</span>
      </button>
      <span className="pl-ft">
        {r.from || r.to ? (
          <span className="pl-chips">{r.from && <span className="pl-chip">{r.from}</span>}{r.from && r.to && <ArrowRight className="pl-arrow" />}{r.to && <span className="pl-chip to">{r.to}</span>}</span>
        ) : null}
        <span className="tiny muted pl-dates nowrap">{span(r)}</span>
      </span>
      <Meter r={r} />
      <CancelBox g={g} r={r} />
    </div>
  );
}


/** Crew › Training: the department's live numbers on top (people in training, starts, checks, spend, a 12-week load). */
function TrainingBoard({ g, rows }: { g: GameState; rows: PlanRow[] }) {
  const d = trainingDash(g, rows);
  const top = Math.max(1, ...d.weeks);
  const running = conversionClasses(g).filter((k) => k.status === 'running').length;
  const cadets = cadetsTraining(g).length;
  const trainLock = lockOf(g, 'training');
  return (
    <div className="card tr-dash">
      <div className="tr-tiles">
        <div className="tr-tile">
          <span className="tr-ring" style={{ ['--p' as string]: `${Math.min(100, Math.round(d.share * 100))}` }}><Users /></span>
          <span><b className="num tr-big">{d.inNow}</b><span className="tiny muted">in training now</span><span className="tiny muted">{d.pilotsIn} pilots · {d.cabinIn} cabin · {Math.round(d.share * 100)}% of crew</span></span>
        </div>
        <div className="tr-tile"><PlayCircle className="tr-ico good" /><span><b className="num tr-big">{d.starting}</b><span className="tiny muted">start in 30 d</span></span></div>
        <div className="tr-tile"><GraduationCap className="tr-ico" /><span><b className="num tr-big">{d.finishing}</b><span className="tiny muted">finish in 30 d</span></span></div>
        <div className={`tr-tile ${d.lapsed ? 'bad' : d.due > d.booked ? 'warn' : ''}`}>
          <ClipboardCheck className="tr-ico" />
          <span><b className="num tr-big">{d.due}</b><span className="tiny muted">checks due · {d.booked} booked</span>{d.lapsed > 0 && <span className="tiny bad"><CalendarX className="tr-mini" /> {d.lapsed} lapsed</span>}{d.fails > 0 && <span className="tiny warn"><AlertTriangle className="tr-mini" /> {d.fails} failed in 12 mo</span>}</span>
        </div>
        <div className="tr-tile"><Banknote className="tr-ico" /><span><b className="num tr-big">{money(d.spendMonth)}</b><span className="tiny muted">this month · {money(d.spendYear)} in 12 mo</span></span></div>
      </div>
      <div className="tr-tools">
        <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'classes' })}><GraduationCap /> Classes{running ? ` · ${running} running` : ''}</button>
        <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'careers' })}><Medal /> Upgrades</button>
        <button className={`btn btn-sm ${trainLock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'moveCrew' })} disabled={!!trainLock}><ArrowRightLeft /> Move crew</button>
        <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'cadets' })}><School /> Cadets{cadets ? ` · ${cadets}` : ''}</button>
      </div>
      <div className="tr-load" aria-label="People in training, next 12 weeks">
        {d.weeks.map((n, i) => (
          <span key={i} className="tr-bar" title={`Week ${i + 1}: ${n}`}>
            <span className={`tr-fill ${i === 0 ? 'now' : ''}`} style={{ height: `${(n / top) * 100}%` }} />
            <span className="tiny muted num">{n || ''}</span>
          </span>
        ))}
        <span className="tiny muted tr-load-l">Next 12 weeks</span>
        <Help title="Training">
          <p>Your training department: courses, classes, upgrades, checks and cadets.</p>
          <p>The bars show how many people are off the line each week.</p>
        </Help>
      </div>
    </div>
  );
}

export function PlansView({ g }: { g: GameState }) {
  const day = Math.floor(g.now / DAY);
  const hour = Math.floor(g.now / 60);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => crewPlans(g), [g, hour, day, crewRev(g), g.training.length, Object.keys(g.classes ?? {}).length, (g.cadets ?? []).length]);
  const [kind, setKind] = useState<PlanGroup | 'all'>('all');
  const [status, setStatus] = useState<PlanStatus | 'all'>('all');
  const [open, setOpen] = useState<Set<PlanGroup>>(() => new Set());
  const groups = KIND_ORDER.filter((k) => rows.some((r) => groupOf(r.kind) === k));
  const count = (k: PlanGroup | 'all', s: PlanStatus | 'all') => rows.filter((r) => (k === 'all' || groupOf(r.kind) === k) && (s === 'all' || r.status === s)).length;
  const shown = rows.filter((r) => (kind === 'all' || groupOf(r.kind) === kind) && (status === 'all' || r.status === status));
  const by = (k: PlanGroup) => shown.filter((r) => groupOf(r.kind) === k);
  return (
    <div className="pl-view">
      <TrainingBoard g={g} rows={rows} />
      <div className="pl-tools">
        <div className="pl-stats" role="group" aria-label="Status">
          {(['underway', 'booked', 'planned'] as PlanStatus[]).map((s) => {
            const n = count(kind, s);
            const S = STATUS_ICON[s];
            return (
              <button key={s} className={`pl-stat ${s} ${status === s ? 'on' : ''}`} onClick={() => setStatus(status === s ? 'all' : s)} aria-pressed={status === s} disabled={!n && status !== s} data-tip={STATUS_TIP[s]}>
                <S /><b className="num">{n}</b><span className="tiny">{STATUS_WORD[s]}</span>
              </button>
            );
          })}
        </div>
        <div className="pl-kinds" role="group" aria-label="Kind">
          <button className={`chip pl-kind ${kind === 'all' ? 'on' : ''}`} onClick={() => setKind('all')} aria-pressed={kind === 'all'}><ListChecks /> All <span className="num">{count('all', status)}</span></button>
          {groups.map((k) => {
            const I = GROUP[k].icon;
            return <button key={k} className={`chip pl-kind ${kind === k ? 'on' : ''}`} onClick={() => setKind(kind === k ? 'all' : k)} aria-pressed={kind === k}><I /> {GROUP[k].label} <span className="num">{count(k, status)}</span></button>;
          })}
          <Help title="Training">
            <p>Upgrades, type changes, base moves, cadets and checks.</p>
            {(['underway', 'booked', 'planned'] as PlanStatus[]).map((s) => <p key={s}><b>{STATUS_WORD[s]}</b>: {STATUS_TIP[s]}</p>)}
            <p>Crew in a class or course count in Planning for the fleet and rank they will fly.</p>
            <p>Cancel shows what you get back and what it does to the person first.</p>
          </Help>
        </div>
      </div>
      {!rows.length && <div className="card pl-empty small muted"><CalendarClock /> Nothing booked. Upgrades, classes, checks, moves and cadets show here.</div>}
      {rows.length > 0 && !shown.length && <div className="small muted pl-empty-f">Nothing here with these filters.</div>}
      {groups.map((k) => {
        const list = by(k);
        if (!list.length) return null;
        const I = GROUP[k].icon;
        const all = open.has(k) || kind === k;
        const { rows: vis, more } = planRowsShown(list, all, FOLD);
        return (
          <section key={k} className="pl-group">
            <div className="pl-group-h"><I /><b>{GROUP[k].label}</b><span className="num muted">{list.length}</span><StatusStrip rows={list} /></div>
            <div className="card pl-list">
              {vis.map((r) => <PlanItem key={r.id} g={g} r={r} />)}
              {more > 0 && <button className="btn btn-ghost btn-sm pl-more" onClick={() => setOpen(new Set([...open, k]))}><ChevronDown /> {more} more</button>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** A thin stacked bar: under way, booked, planned. */
function StatusStrip({ rows }: { rows: PlanRow[] }) {
  const n = rows.length || 1;
  const part = (s: PlanStatus) => rows.filter((r) => r.status === s).length / n;
  return (
    <span className="pl-strip" aria-hidden>
      {(['underway', 'booked', 'planned'] as PlanStatus[]).map((s) => part(s) > 0 && <span key={s} className={s} style={{ width: `${part(s) * 100}%` }} />)}
    </span>
  );
}

