// Crew planning round (the player: "somewhere where I can see planned/scheduled/current upgrades or moves and the
// ability to cancel them"): Crew › Plans. Everything booked or under way for crew (crew/plans.ts), grouped by kind:
// who, what, from → to, the dates and a meter of how far along it is (ticks at its phases). Chips filter by kind and
// status. Each row has Cancel: a small box by the button says what it costs (money back, money spent, morale) and
// what happens to the person, then calls it off through the engine.

import '../../styles/acmi/crewui.css';
import { ArrowRight, CalendarCheck, CalendarClock, ChevronDown, ChevronsUp, ClipboardCheck, GraduationCap, ListChecks, MapPin, Mountain, PlayCircle, School, X, type LucideIcon } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { DAY, fmtDay } from '../../engine/core/time';
import type { GameState } from '../../engine/core/types';
import { cancelPlan, crewPlans, crewRev, planCancelQuote, type PlanRow, type PlanStatus } from '../../engine/crew';
import { Help } from '../components/Help';
import { PopBox, usePopover } from '../components/Term';
import { money } from '../format';
import { store } from '../store';
import { groupOf, KIND_ORDER, type PlanGroup, planRowsShown, STATUS_WORD } from './crewPlansLogic';

const GROUP: Record<PlanGroup, { label: string; icon: LucideIcon }> = {
  upgrade: { label: 'Upgrades', icon: ChevronsUp },
  class: { label: 'Type changes', icon: GraduationCap },
  base: { label: 'Base moves', icon: MapPin },
  cadets: { label: 'Cadets', icon: School },
  airport: { label: 'Airport training', icon: Mountain },
  check: { label: 'Checks', icon: ClipboardCheck },
};
const STATUS_ICON: Record<PlanStatus, LucideIcon> = { planned: CalendarClock, booked: CalendarCheck, underway: PlayCircle };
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
  const S = STATUS_ICON[r.status];
  return (
    <div className={`pl-row ${r.attention ? 'attn' : ''}`}>
      <span className={`pl-st ${r.status}`} title={STATUS_WORD[r.status]} aria-label={STATUS_WORD[r.status]}><S /></span>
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
      <div className="pl-tools">
        <div className="pl-stats" role="group" aria-label="Status">
          {(['underway', 'booked', 'planned'] as PlanStatus[]).map((s) => {
            const n = count(kind, s);
            const S = STATUS_ICON[s];
            return (
              <button key={s} className={`pl-stat ${s} ${status === s ? 'on' : ''}`} onClick={() => setStatus(status === s ? 'all' : s)} aria-pressed={status === s} disabled={!n && status !== s}>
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
          <Help title="Plans">
            <p>Upgrades, type changes, base moves, cadets and checks, booked or under way.</p>
            <p>Cancel shows what you get back and what it does to the person first.</p>
          </Help>
        </div>
      </div>
      {!rows.length && <div className="card pl-empty small muted"><CalendarClock /> Nothing booked for crew. Upgrades, classes, base moves and cadets show here.</div>}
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

