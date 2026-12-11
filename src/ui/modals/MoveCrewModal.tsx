// v0.28.4 Move crew to another type in one step (the player: "I have too many first officers on 737, and I wanted to
// convert 5 into the 777"). From, rank, to and how many on top; the game proposes who (crew who asked first, then the
// most senior); coverage meters for both types now, during and after; the classes on a small week Gantt with the
// training centre's other classes; cost and bond. One confirm books them all (crew/convertMany.ts bookMove).

import { ArrowRight, ArrowRightLeft, Check, GraduationCap, Hand, AlertTriangle } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { RatingFamily } from '../../data/acmiTypes';
import { DAY, toDate, toLocal } from '../../engine/core/time';
import type { GameState, Role } from '../../engine/core/types';
import {
  bookMove, centreUse, conversionEarliest, crewName, defaultMove, familyLabel, MOVE, MOVE_ROLES, moveFamilies, moveProposal, moveSources, type MoveCoverage, type MoveProposal,
} from '../../engine/crew';
import { Modal, Seg, Stepper } from '../components/ui';
import { Help } from '../components/Help';
import { money } from '../format';
import { baseDay, needsConfirm } from '../screens/screenLogic';
import { store, useGame } from '../store';
import { lockOf } from '../../engine/scenario';
import { LockNote } from '../components/Locked';

const CHIP_DAYS = 56;
const ROLE_SHORT: Record<Role, string> = { CPT: 'Captains', FO: 'First officers', PUR: 'Pursers', CC: 'Cabin crew' };
const ROLE_ONE: Record<Role, string> = { CPT: 'captain', FO: 'first officer', PUR: 'purser', CC: 'cabin crew' };
const ROLE_PL: Record<Role, string> = { CPT: 'captains', FO: 'first officers', PUR: 'pursers', CC: 'cabin crew' };
const who = (n: number, r: Role) => `${n} ${n === 1 ? ROLE_ONE[r] : ROLE_PL[r]}`;
/** '16 Jun' on the home-base calendar. */
const short = (g: GameState, t: number) => toDate(toLocal(g.company.homeBase, t)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** A type's crew of the rank against the need: now, then after the move (bar, need tick, numbers). */
export function Cover({ label, c, out }: { label: string; c: MoveCoverage; out: boolean }) {
  const max = Math.max(1, c.now, c.after, c.during, c.need) * 1.12;
  const tone = (v: number) => (c.need && v < c.need ? (v < c.need * 0.8 ? 'bad' : 'warn') : 'good');
  const low = out && c.during < c.need && c.during < c.after;
  return (
    <div className={`mv-cover ${tone(c.after)}`}>
      <div className="row between gap-8">
        <b className="ellipsis">{label}</b>
        <span className="num nowrap"><span className="muted">{c.now}</span> <ArrowRight className="mv-arrow" /> <b className={tone(c.after)}>{c.after}</b> <span className="tiny muted">of {c.need}</span></span>
      </div>
      <div className="mv-meter" role="img" aria-label={`${label}: ${c.now} now, ${c.after} after, ${c.need} needed`}>
        <span className="mv-m-now" style={{ width: `${(c.now / max) * 100}%` }} />
        <span className={`mv-m-after ${tone(c.after)}`} style={{ width: `${(c.after / max) * 100}%` }} />
        {low && <span className="mv-m-during" style={{ left: `${(c.during / max) * 100}%` }} />}
        {c.need > 0 && <span className="mv-m-need" style={{ left: `${(c.need / max) * 100}%` }} />}
      </div>
      <span className="tiny muted">{c.need ? (c.after >= c.need ? `${c.after - c.need} spare after` : `${c.need - c.after} short after`) : 'No need yet'}{low ? ` · ${c.during} in the course weeks` : ''}</span>
    </div>
  );
}

/** The classes as waves on a week grid, with the training centre's other classes and a load row. */
function Gantt({ g, p }: { g: GameState; p: MoveProposal }) {
  const rows = useMemo(() => centreUse(g, p), [g, p]);
  if (!rows.length) return null;
  const base = g.company.homeBase;
  const first = Math.min(...rows.map((r) => r.start));
  // Weeks from the Monday on or before the first start.
  const d0 = toDate(toLocal(base, first + 12 * 60));
  const w0 = first - ((d0.getUTCDay() + 6) % 7) * DAY;
  const last = Math.max(...rows.map((r) => r.end));
  const weeks = Math.min(26, Math.max(6, Math.ceil((last - w0) / (7 * DAY))));
  const span = weeks * 7 * DAY;
  const x = (t: number) => `${Math.max(0, Math.min(100, ((t - w0) / span) * 100))}%`;
  const w = (a: number, b: number) => `${Math.max(1.2, ((Math.min(b, w0 + span) - Math.max(a, w0)) / span) * 100)}%`;
  const load = Array.from({ length: weeks }, (_, i) => {
    const a = w0 + i * 7 * DAY;
    const on = rows.filter((r) => r.start < a + 7 * DAY && r.end > a);
    return { all: on.length, mine: on.filter((r) => r.mine).length };
  });
  const peak = Math.max(1, ...load.map((l) => l.all));
  const shown = rows.filter((r) => r.mine || r.group === p.plan.classes[0]?.group).slice(0, 8);
  const hidden = rows.length - shown.length;
  // At most 4 dates across the track (it is narrow on an iPad).
  const every = Math.max(1, Math.ceil(weeks / 4));
  return (
    <div className="mv-gantt" aria-label="Training centre">
      <div className="mv-g-head">
        <span />
        <div className="mv-g-track">
          {Array.from({ length: weeks }, (_, i) => (i % every === 0 ? <span key={i} className="mv-g-wk tiny dim" style={{ left: x(w0 + i * 7 * DAY) }}>{short(g, w0 + i * 7 * DAY + 12 * 60)}</span> : null))}
        </div>
      </div>
      {shown.map((r) => {
        const k = r.mine ? p.plan.classes.find((c) => c.no === r.no) : undefined;
        return (
          <div key={`${r.no}:${r.mine}`} className={`mv-g-row ${r.mine ? 'mine' : ''}`}>
            <span className="tiny ellipsis mv-g-lbl">{r.no} <span className="dim">{r.n}</span></span>
            <div className="mv-g-track">
              {Array.from({ length: weeks }, (_, i) => <span key={i} className="mv-g-grid" style={{ left: x(w0 + i * 7 * DAY) }} />)}
              <span className={`mv-g-bar ${r.group} ${r.mine ? 'mine' : ''}`} style={{ left: x(r.start), width: w(r.start, r.end) }} title={`${r.no} · ${baseDay(g, r.start)} to ${baseDay(g, r.end - 1)}`}>
                {k?.phases.map((ph) => <span key={ph.label} className="cv-phase" style={{ width: `${((ph.to - ph.from) / (k.end - k.start)) * 100}%` }} />)}
              </span>
            </div>
          </div>
        );
      })}
      <div className="mv-g-row mv-g-load">
        <span className="tiny dim mv-g-lbl">Centre</span>
        <div className="mv-g-track">
          {load.map((l, i) => (
            <span key={i} className="mv-g-cell" style={{ left: x(w0 + i * 7 * DAY), width: `${100 / weeks}%` }} title={`${l.all} class${l.all === 1 ? '' : 'es'} running`}>
              <span className="mv-g-fill" style={{ height: `${(l.all / peak) * 100}%` }}>{l.mine > 0 && <span className="mv-g-mine" style={{ height: `${(l.mine / l.all) * 100}%` }} />}</span>
            </span>
          ))}
        </div>
      </div>
      {hidden > 0 && <span className="tiny dim">and {hidden} other class{hidden === 1 ? '' : 'es'} in these weeks</span>}
    </div>
  );
}

export function MoveCrewModal({ hint }: { hint?: { family: RatingFamily; role: Role } }) {
  const g = useGame();
  const earliest = conversionEarliest(g);
  const [init] = useState(() => defaultMove(g, hint));
  const fleet = useMemo(() => moveFamilies(g), [g]);
  const [role, setRole] = useState<Role>(init?.role ?? hint?.role ?? 'FO');
  const [from, setFrom] = useState<RatingFamily | null>(init?.from ?? null);
  const [to, setTo] = useState<RatingFamily | null>(init?.to ?? null);
  const [n, setN] = useState(init?.n ?? 1);
  const [picks, setPicks] = useState<string[] | null>(null);
  const [start, setStart] = useState(earliest);
  const [all, setAll] = useState(false);
  const [review, setReview] = useState(false);
  const sources = useMemo(() => moveSources(g, role), [g, role]);
  const p = useMemo(() => (from && to && from !== to ? moveProposal(g, { from, role, to, n, start: Math.max(start, earliest), picks: picks ?? undefined }) : null), [g, from, to, role, n, start, earliest, picks, g.now]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => store.closeModal();
  const reset = () => { setPicks(null); setReview(false); };
  const pickRole = (r: Role) => {
    setRole(r);
    const d = defaultMove(g, to ? { family: to, role: r } : undefined);
    if (d && d.role === r) { setFrom(d.from); setTo(d.to); setN(d.n); } else { setFrom(moveSources(g, r)[0] ?? null); setN(1); }
    reset();
  };
  const pickFrom = (f: RatingFamily) => { setFrom(f); if (f === to) setTo(fleet.find((x) => x !== f) ?? null); reset(); };
  const pickTo = (f: RatingFamily) => { setTo(f); reset(); };
  const chosen = p?.chosen ?? [];
  const most = Math.min(MOVE.max, p?.candidates.length ?? 0);
  const count = picks ? picks.length : Math.min(n, most);
  const onCount = (v: number) => {
    if (picks && p) {
      const cur = p.candidates.filter((c) => picks.includes(c.id)).map((c) => c.id);
      const next = v > cur.length ? [...cur, ...p.candidates.filter((c) => !cur.includes(c.id)).slice(0, v - cur.length).map((c) => c.id)] : cur.slice(0, v);
      setPicks(next);
    }
    setN(v);
    setReview(false);
  };
  const toggle = (id: string) => {
    const cur = picks ?? chosen;
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    setPicks(next);
    setN(next.length);
    setReview(false);
  };
  const risky = !!p && needsConfirm(p.plan);
  const book = () => {
    if (!p || !from || !to) return;
    const res = store.act((gg) => bookMove(gg, { from, role, to, n, start: Math.max(start, earliest), picks: picks ?? undefined }));
    if (res.ok) close();
  };
  const lock = lockOf(g, 'training');
  const base = g.company.homeBase;
  const days = Array.from({ length: CHIP_DAYS }, (_, i) => earliest + i * DAY);
  const bid = new Set(p?.candidates.filter((c) => c.bid).map((c) => c.id) ?? []);
  const passed = new Set(p?.passedOver ?? []);
  const listed = p ? (all ? p.candidates.map((c) => c.id) : [...chosen, ...p.candidates.filter((c) => c.bid && !chosen.includes(c.id)).map((c) => c.id)]) : [];
  const more = p ? p.candidates.length - listed.length : 0;
  const year = (t: number) => toDate(toLocal(base, t)).getUTCFullYear();
  const L = (f: RatingFamily) => familyLabel(f);
  const nBid = chosen.filter((id) => bid.has(id)).length;

  return (
    <Modal size="wide" className="cv-modal mv-modal" title="Move crew to another type" icon={<ArrowRightLeft className="accent" />} onClose={close} footer={
      <>
        {review && risky ? <>
          <span className="grow small muted">Red warnings above. Check them first.</span>
          <button className="btn btn-danger" onClick={book} disabled={!p?.plan.ok}>Book anyway</button>
          <button className="btn btn-primary" onClick={() => setReview(false)} autoFocus>Go back</button>
        </> : <>
          <button className="btn" onClick={close}>Cancel</button>
          <span className="grow small muted ellipsis">{p && p.plan.classes.length && p.ready ? `${p.plan.classes.length} class${p.plan.classes.length === 1 ? '' : 'es'} · line-ready ${short(g, p.ready - 1)}` : ''}</span>
          <LockNote why={lock} />
          <button className="btn btn-primary" data-enter onClick={risky ? () => setReview(true) : book} disabled={!p || !p.plan.ok || !chosen.length || !!lock}>
            <GraduationCap /> {p && chosen.length ? `${risky ? 'Review & move' : 'Move'} ${chosen.length} · ${money(p.plan.cost)}` : 'Move'}
          </button>
        </>}
      </>
    }>
      {review && risky && p && (
        <div className="cv-confirm" role="alert">
          <b>Book anyway?</b>
          {p.plan.warnings.filter((x) => x.level === 'bad').map((x, i) => <div key={i} className="small bad row gap-8"><AlertTriangle className="sc-ico-s" /><span>{x.text}</span></div>)}
        </div>
      )}
      <section className="mv-route" aria-label="Move">
        <div className="mv-route-row">
          <Seg<Role> value={role} onChange={pickRole} options={MOVE_ROLES.map((r) => ({ value: r, label: r }))} />
          <span className="small muted mv-role-lbl">{ROLE_SHORT[role]}</span>
          <span className="grow" />
          <span className="upper dim">How many</span>
          <Stepper value={count} onChange={onCount} min={0} max={Math.max(most, count)} />
        </div>
        <div className="mv-route-row">
          <span className="upper dim mv-lbl">From</span>
          <div className="cv-chips">
            {sources.map((f) => <button key={f} className={`cv-chip mv-chip ${f === from ? 'on' : ''}`} onClick={() => pickFrom(f)} aria-pressed={f === from}><b>{L(f)}</b></button>)}
          </div>
          <ArrowRight className="mv-arrow-big" aria-hidden />
          <span className="upper dim mv-lbl">To</span>
          <div className="cv-chips">
            {fleet.filter((f) => f !== from).map((f) => <button key={f} className={`cv-chip mv-chip ${f === to ? 'on' : ''}`} onClick={() => pickTo(f)} aria-pressed={f === to}><b>{L(f)}</b></button>)}
          </div>
        </div>
      </section>
      {!p && <div className="small muted">{from && to ? 'Pick two different types.' : 'Pick the types to move from and to.'}</div>}
      {p && from && to && <>
        <div className="mv-covers">
          <Cover label={`${L(from)} ${role}`} c={p.source} out />
          <Cover label={`${L(to)} ${role}`} c={p.target} out={false} />
        </div>
        <div className="cv-cols">
          <div className="col gap-8" style={{ minWidth: 0 }}>
            <div className="row between">
              <span className="upper dim">Who goes ({chosen.length}) <Help title="Who the game proposes">
                <p>Crew who asked to move go first. Then the longest serving.</p>
                <p>Tap a name to take them off or add them.</p>
                <p>Passing over someone who asked, for a newer person, dents their morale a little.</p>
              </Help></span>
              {nBid > 0 && <span className="tiny mv-bid-key"><Hand className="sc-ico-s" /> asked to move</span>}
            </div>
            {!p.candidates.length && <div className="small muted">Nobody of this rank on the {L(from)} can go now.</div>}
            <div className="cv-people mv-people">
              {listed.map((id) => {
                const c = g.crew[id];
                const on = chosen.includes(id);
                const a = p.away[id];
                return (
                  <button key={id} className={`cv-person mv-person ${on ? 'on' : ''}`} onClick={() => toggle(id)} aria-pressed={on}>
                    <span className={`rb-check ${on ? 'on' : ''}`} aria-hidden>{on && <Check />}</span>
                    <span className="col cv-person-txt">
                      <span className="row gap-4"><span className={`sc-role r-${c.role}`}>{c.role}</span><b className="ellipsis">{c.last}, {c.first.charAt(0)}.</b>{bid.has(id) && <span className={`mv-bid ${passed.has(id) ? 'passed' : ''}`} title="Asked to move"><Hand /> Bid</span>}</span>
                      <span className="tiny muted ellipsis">Since {year(c.hired)}{a ? ` · off ${short(g, a.off)} · back ${short(g, a.back)}` : passed.has(id) ? ' · passed over' : ''}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {(more > 0 || all) && p.candidates.length > chosen.length && (
              <button className="btn btn-ghost btn-sm" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${p.candidates.length} who could go`}</button>
            )}
          </div>
          <div className="col gap-12 cv-right" style={{ minWidth: 0 }}>
            <div className="upper dim">First class starts</div>
            <div className="cv-days" role="group" aria-label="Start day">
              {days.map((t) => {
                const d = toDate(toLocal(base, t + 12 * 60));
                const on = Math.abs(t - start) < DAY / 2;
                return (
                  <button key={t} className={`cv-day ${d.getUTCDay() === 1 ? 'mon' : ''} ${on ? 'on' : ''}`} onClick={() => { setStart(t); setReview(false); }} aria-pressed={on}>
                    <span className="tiny">{d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</span>
                    <b>{d.getUTCDate()}</b>
                    <span className="tiny dim">{d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}</span>
                  </button>
                );
              })}
            </div>
            <div className="row between"><span className="upper dim">Classes</span><span className="tiny dim">{p.plan.classes.length ? `${short(g, p.plan.classes[0].start)} to ${short(g, (p.ready ?? p.plan.classes[0].end) - 1)}` : ''}</span></div>
            {p.plan.classes.length ? <Gantt g={g} p={p} /> : <div className="small muted">Nobody picked.</div>}
            <div className="cv-cost">
              {p.plan.classes.length > 0 && <div className="row between small"><span className="muted">{who(chosen.length, role)} × {money(p.plan.classes[0].costPerHead)}</span><b className="num">{money(p.plan.cost)}</b></div>}
              {p.bondMonths > 0 && <div className="row between small"><span className="muted">Bond <Help title="Training bond">They repay part of the course if they leave within {p.bondMonths} months.</Help></span><b>{p.bondMonths} months</b></div>}
              <div className="row between small"><span className="muted">Spare on the {L(from)}</span><b className={p.spare >= chosen.length ? 'good' : 'warn'}>{p.spare}</b></div>
              <div className="row between small"><span className="muted">Short on the {L(to)}</span><b className={p.short ? 'warn' : 'good'}>{p.short}</b></div>
            </div>
            {p.passedOver.length > 0 && <div className="small row gap-8 cv-warn warn"><Hand className="sc-ico-s" /><span>{p.passedOver.length} who asked {p.passedOver.length === 1 ? 'is' : 'are'} passed over. Small morale dent.</span></div>}
            {p.plan.warnings.map((x, i) => <div key={i} className={`small row gap-8 cv-warn ${x.level}`}><AlertTriangle className="sc-ico-s" /><span>{x.text}</span></div>)}
            {p.plan.skipped.length > 0 && <div className="tiny dim">{p.plan.skipped.map((s) => `${g.crew[s.crewId] ? crewName(g.crew[s.crewId]) : s.crewId}: ${s.why}`).join(' · ')}</div>}
          </div>
        </div>
      </>}
    </Modal>
  );
}
