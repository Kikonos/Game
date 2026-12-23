// Manual roster adjustment (BRIEF "Player decisions"): who holds each seat of a duty's trip, legality warnings,
// and changes (replace, add an extra, take off, swap with someone on another trip, release a lock). Illegal
// choices are shown red with reasons and need a second tap ("assign anyway"); they stay flagged on the schedule.
// Engine: crew/rosterActions.ts (dutyCrew, dutyCandidates, dutyLegality, assignCrew, unassignCrew, swapCrew, unlockCrew).

import { RankMark } from '../components/RankMark';
import { clientCrewOf, crewAlertKind, dutyPilotsLine, rosterHorizon, rosterOutLine, slipOfFlight } from '../../engine/crew';
import { releaseText } from '../../engine/crew/rosterActions';
import { ClientCrewRow } from './v08Bits';
import { ArrowLeftRight, BedDouble, ChevronDown, ChevronLeft, ChevronRight, Lock, LockOpen, Plus, Repeat, UserMinus, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { flightsRev } from '../../engine/core/entities';
import { seatLabel } from '../../engine/core/perf';
import { BAL } from '../../engine/core/balance';
import { fmtDateTime, fmtTime } from '../../engine/core/time';
import type { Duty, GameState, Role } from '../../engine/core/types';
import {
  assignCrew, crewGauges, crewRev, dutyCandidates, dutyCrew, dutyLegality, dutyOf, fdpWhy, restPlan, restPlanForFlight, restVerdict, rosterOf, setDutyAugment, swapCrew, unassignCrew, unlockCrew,
  type DutyCandidate, type DutyCrewView, type RosterSlotView,
} from '../../engine/crew';
import { problemAt } from '../../engine/problems';
import { Modal, Seg, Toggle } from '../components/ui';
import { RestTimeline } from '../components/RestTimeline';
import { FlightTypeChip } from '../components/FlightType';
import { GaugeRow } from '../components/Gauge';
import { ProblemCardView } from '../components/ProblemCard';
import { ReasonLine } from '../components/ReasonIcon';
import { Term } from '../components/Term';
import { Help } from '../components/Help';
import { flightType } from '../../engine/ops';
import { money } from '../format';
import { Dot } from '../screens/common';
import { contractColor } from '../screens/palette';
import { ROLE_LABEL, ROLES } from '../screens/screenLogic';
import { LogLaterHelp } from './CrewControlModal';
import { store, useGame } from '../store';

const LEVEL_TONE = { legal: 'good', tight: 'warn', illegal: 'bad' } as const;
const LEVEL_LABEL = { legal: 'Legal', tight: 'Tight', illegal: 'Illegal' } as const;
const PAGE = 30;
/** v0.22 behind the '?' by the legality headline (it used to be a line under the seats). */
const LOCK_NOTE = 'Seats you set are locked: the rolling re-plan keeps them, flagged red if they become illegal. Tap the open lock to hand a seat back to the auto-roster.';
/** v0.22 on the 'Fly it with 4 pilots' word, under the glossary's meaning of an augmented crew. */
const FOUR_NOTE = 'A 4th pilot allows a longer day and more rest each. Two pilots rest at a time, in pairs, 90 min and 2 h: that may fit where 3 pilots resting one by one do not.';

/** 'LIS–CDG–LIS' for a duty's operated legs; 'deadhead' when the crew only rides on tickets. */
export function dutyRoute(g: GameState, dutyId: string): string {
  const d = g.duties[dutyId];
  if (!d) return '';
  const fl = d.flightIds.map((id) => g.flights[id]).filter(Boolean);
  if (!fl.length) return d.deadheadIds.length ? 'deadhead' : 'standby';
  return [fl[0].from, ...fl.map((f) => f.to)].join('–');
}

/** The other trip a candidate flies at the same time (for a swap), if exactly one overlaps this trip. */

/** Bug 1108b: seats listed flight crew first, then cabin crew. */
const SEAT_GROUP: Role[] = ['CPT', 'FO', 'PUR', 'CC'];
function overlapDuty(g: GameState, v: DutyCrewView, crewId: string): string | null {
  const ds = v.dutyIds.map((id) => g.duties[id]).filter((d) => d && !d.done);
  if (!ds.length) return null;
  const from = Math.min(...ds.map((d) => d.report));
  const to = Math.max(...ds.map((d) => d.release));
  const other = rosterOf(g, crewId, from, to).filter((d) => d.pairingId !== v.pairingId && !d.done);
  const pairings = new Set(other.map((d) => d.pairingId));
  return pairings.size === 1 ? other[0].id : null;
}

interface Pick {
  /** Seat being changed (null: add a crew member above the complement). */
  seat: RosterSlotView | null;
  role: Role;
}

/** v0.7.1 §7: the three gauges that matter for a seat (day length, rest, 28-day flying) under the name. */
function SeatGauges({ g, crewId, dutyId }: { g: GameState; crewId: string; dutyId: string }) {
  const specs = crewGauges(g, crewId, dutyId).filter((x) => x.id === 'fdp' || x.id === 'rest' || x.id === 'block28d');
  if (!specs.length) return null;
  return <div className="sc-seat-gauges"><GaugeRow specs={specs} /></div>;
}

function Seat({ s, busy, later, onChange, onRemove, onUnlock }: { s: RosterSlotView; busy: boolean; later: boolean; onChange: () => void; onRemove: () => void; onUnlock: () => void }) {
  // v0.6: a seat above the legal minimum (extra crew setting) is optional: amber when empty, never red.
  const tone = s.crewId ? (s.level ? LEVEL_TONE[s.level] : 'off') : later ? 'off' : s.above ? 'warn' : 'bad';
  return (
    <div className={`sc-seat ${s.crewId ? '' : later ? 'open' : s.above ? 'open above' : 'vacant'} ${s.level ?? ''}`}>
      <span className={`sc-role r-${s.role}`}>{seatLabel(s.role, (s.crewId && store.game?.crew[s.crewId]?.role) || s.role)}</span>
      <span className="grow col sc-seat-who">
        <span className="row gap-8">
          <Dot tone={tone} />
          {s.crewId ? (
            <>
              <button className="sc-seat-name ellipsis" onClick={() => store.openPerson(s.crewId!)}>{s.name}</button>
              {store.game?.crew[s.crewId] && <RankMark role={store.game.crew[s.crewId].role} />}
            </>
          ) : (
            <b className={later ? 'muted' : s.above ? 'warn' : 'bad'}>{later ? 'Open seat' : s.reserve ? 'Reserve seat open' : s.above ? 'Extra seat open' : 'Empty seat'}</b>
          )}
        </span>
        <span className="small muted row gap-8">
          {s.crewId ? <span className={s.level ? LEVEL_TONE[s.level] : ''}>{s.level ? LEVEL_LABEL[s.level] : 'Flown'}</span> : <span>{s.above ? `Optional ${ROLE_LABEL[s.role].toLowerCase()}` : `${ROLE_LABEL[s.role]} needed`}</span>}
          {s.above && (s.reserve
            ? <span className="chip sc-chip sc-chip-extra" data-tip="Far base reserve: on hotel standby at the station while this crew flies; takes a seat if someone falls sick">Reserve</span>
            : <span className="chip sc-chip sc-chip-extra" data-tip="Above the legal minimum: optional, never blocks the departure">Extra</span>)}
          {s.extra && !s.above && <span className="chip sc-chip">added</span>}
          {s.standby && !s.reserve && <span className="chip sc-chip sc-chip-extra" data-tip="A relief pilot for the set's long days: no in-flight rest on this one, so on hotel standby at the station">Standby this day</span>}
          {s.guest && <span className="chip sc-chip sc-chip-extra" data-tip="Not one of this set: flies these duties for it, then goes back to their own roster">Covering</span>}
          {s.locked && <span className="row gap-4 accent"><Lock className="sc-ico-s" />set by you</span>}
        </span>
      </span>
      {s.locked && s.crewId && (
        <button className="btn btn-ghost btn-icon" onClick={onUnlock} disabled={busy} aria-label="Let the auto-roster change this seat" data-tip="Let the auto-roster change this seat again"><LockOpen /></button>
      )}
      {s.crewId && (
        <button className="btn btn-ghost btn-icon" onClick={onRemove} disabled={busy} aria-label={`Take ${s.name} off`}><UserMinus /></button>
      )}
      <button className="btn" onClick={onChange} disabled={busy}>{s.crewId ? 'Change' : 'Assign'}</button>
    </div>
  );
}

function Candidate({ c, confirm, swapWith, onTap, seat }: { c: DutyCandidate; confirm: boolean; swapWith: boolean; onTap: () => void; seat: Role }) {
  return (
    <button className={`sc-cand ${c.level} ${confirm ? 'confirm' : ''}`} onClick={onTap}>
      <Dot tone={LEVEL_TONE[c.level]} />
      <span className="grow col sc-cand-main">
        <span className="row gap-8">
          <b className="ellipsis">{c.name}</b>
          <RankMark role={c.role} />
          <span className={`sc-role r-${c.role}`}>{seatLabel(seat, c.role)}</span>
          {c.onPairing && <span className="chip sc-chip">on this trip</span>}
        </span>
        <span className="small muted ellipsis">
          at {c.loc} · {c.block28dH} h block in 28 d{c.ticket > 0 ? ` · ticket ${money(c.ticket)}` : ''}
        </span>
        {c.travel && <span className="small muted sc-cand-why">{c.travel}</span>}
        {/* v0.7.1 §6: one reason per person with its icon; the full list behind a tap. */}
        {c.reason ? <ReasonLine reason={c.reason} tone={c.level === 'illegal' ? 'bad' : 'warn'} /> : c.reasons.length > 0 && <span className={`small sc-cand-why ${LEVEL_TONE[c.level]}`}>{c.reasons.slice(0, 2).join(' · ')}</span>}
        {confirm && (
          <span className="small bad sc-cand-confirm">
            {swapWith ? 'Tap again to swap them between the two trips.' : 'Tap again to assign anyway. The duty stays flagged red until you fix it.'}
          </span>
        )}
      </span>
      {swapWith && <ArrowLeftRight className="sc-ico-s dim" />}
    </button>
  );
}

function Picker({ g, v, pick, setPick, back }: { g: GameState; v: DutyCrewView; pick: Pick; setPick: (p: Pick) => void; back: () => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const rev = flightsRev(g);
  const crev = crewRev(g);
  const holder = pick.seat?.crewId ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => dutyCandidates(g, v.dutyId, pick.role).filter((c) => c.crewId !== holder), [g, v.dutyId, pick.role, holder, rev, crev, g.now]);
  const shown = all ? list : list.slice(0, PAGE);
  const tap = (c: DutyCandidate) => {
    const swapDuty = holder && c.codes.includes('overlap') ? overlapDuty(g, v, c.crewId) : null;
    if (c.level === 'illegal' && confirm !== c.crewId) return setConfirm(c.crewId);
    const res = swapDuty
      ? store.act((gg) => swapCrew(gg, v.dutyId, holder!, swapDuty, c.crewId, { force: c.level === 'illegal' && !c.codes.every((x) => x === 'overlap') }))
      : store.act((gg) => assignCrew(gg, v.dutyId, c.crewId, pick.role, { replace: holder ?? undefined, force: c.level === 'illegal' }));
    if (res.ok) back();
    else setConfirm(null);
  };
  return (
    <div className="col gap-12">
      <div className="row gap-8 wrap">
        <button className="btn btn-ghost" onClick={back}><ChevronLeft /> Seats</button>
        <span className="grow small muted">
          {pick.seat?.crewId ? <>Replace <b>{pick.seat.name}</b> ({pick.role})</> : pick.seat ? <>Fill the empty {pick.role} seat</> : <>Add a crew member above the complement</>}
        </span>
        {!pick.seat && (
          <div className="sc-seg-wrap"><Seg<Role> value={pick.role} onChange={(role) => setPick({ ...pick, role })} options={ROLES.map((r) => ({ value: r, label: r }))} /></div>
        )}
      </div>
      {!list.length && <div className="small muted sc-pad">Nobody rated on this type can take a {pick.role} seat. Hire or train crew from the Crew tab.</div>}
      <div className="col">
        {shown.filter((c) => !c.asFo).map((c) => (
          <Candidate key={c.crewId} c={c} seat={pick.role} confirm={confirm === c.crewId} swapWith={!!holder && c.codes.includes('overlap') && !!overlapDuty(g, v, c.crewId)} onTap={() => tap(c)} />
        ))}
      </div>
      {/* v0.7.2 §2: captains for an FO seat in their own group, after the FOs (pay stays; morale dips past twice a month). */}
      {shown.some((c) => c.asFo) && (
        <div className="col">
          <div className="upper dim sc-asfo-head"><Term id="asFo" extra="Morale dips past twice a month for the same captain.">Captain flying as {pick.role}</Term></div>
          {shown.filter((c) => c.asFo).map((c) => (
            <Candidate key={c.crewId} c={c} seat={pick.role} confirm={confirm === c.crewId} swapWith={!!holder && c.codes.includes('overlap') && !!overlapDuty(g, v, c.crewId)} onTap={() => tap(c)} />
          ))}
        </div>
      )}
      {list.length > shown.length && <button className="btn btn-ghost" onClick={() => setAll(true)}>Show all {list.length}</button>}
    </div>
  );
}

const hm = (m: number) => `${Math.floor(Math.max(0, m) / 60)}:${String(Math.round(Math.max(0, m) % 60)).padStart(2, '0')}`;

const hmm = (m: number) => `${Math.floor(Math.max(0, m) / 60)}:${String(Math.round(Math.max(0, m) % 60)).padStart(2, '0')}`;

/**
 * v0.7.3 whether 'Fly it with 4 pilots' can work (what setDutyAugment checks: the duty's own 4-pilot rest plan; a
 * duty planned before the rest rules always can), else why not in lower-case words. Pure.
 */
export function canFour(g: GameState, dutyId: string): { ok: boolean; why: string | null } {
  const d = g.duties[dutyId];
  if (!d || d.done) return { ok: false, why: null };
  const p = restPlan(g, d.id, { augment: 2 });
  if (!p) return { ok: false, why: 'there is no in-flight rest on this aircraft' };
  if (p.ok || d.legacyRest) return { ok: true, why: null };
  if (p.code === 'tooShort') {
    // Pilots are awake again wakeMin before the top of descent: the window to sleep, not the cruise.
    const wake = BAL.v073.rest.wakeMin;
    const longest = p.cruise.reduce((m, c) => Math.max(m, c.to - c.from), 0);
    const landing = (p.why ?? '').includes('landing pilots');
    return { ok: false, why: `the longest cruise on this duty is ${hmm(longest)}, so ${hmm(longest - wake)} to sleep (pilots wake ${wake} min before descent); the ${landing ? 'landing pilots need 2 h' : 'pilots need 90 min'} in a row` };
  }
  const w = p.why ?? 'no rest plan fits';
  return { ok: false, why: w.charAt(0).toLowerCase() + w.slice(1) };
}

/**
 * v0.7.3 §2.6 item 5: 'Day length 15:20 of 16:00 · Why 16:00?' expanding the engine's reasons (fdpWhy), the rest
 * plan behind one tap (the static timeline) and 'Fly it with 4 pilots' where 3 are planned or the cruise is too short.
 */
function DayLength({ g, dutyId, ac }: { g: GameState; dutyId: string; ac?: string }) {
  const [open, setOpen] = useState(false);
  const [rest, setRest] = useState(false);
  const d = g.duties[dutyId];
  const crev = crewRev(g);
  const rev = flightsRev(g);
  const why = useMemo(() => fdpWhy(g, dutyId), [g, dutyId, rev, crev, g.now]); // eslint-disable-line react-hooks/exhaustive-deps
  const c4 = useMemo(() => canFour(g, dutyId), [g, dutyId, rev, crev]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return null;
  const plan = d.flightIds[0] ? restPlanForFlight(g, d.flightIds[0]) : null;
  const verdict = restVerdict(plan);
  const limit = d.maxFdp + (d.discretion ?? 0);
  const four = d.forceAug === 2;
  const reported = d.report <= g.now;
  // Offered only where it can work (canFour); otherwise one muted line says why not.
  // v0.30.6 also on a 2-pilot day close to its limit (within an hour): before, only once it was over.
  const want4 = !d.done && (d.augment === 1 || four || plan?.code === 'tooShort' || (d.augment === 0 && d.fdp > limit - 60));
  const offer4 = want4 && (four || c4.ok);
  const no4 = want4 && !offer4 && !reported && c4.why ? `Even 4 pilots can’t rest: ${c4.why}.` : null;
  const mode = why?.mode;
  const modeLabel = mode === 'aug1' ? '3 pilots' : mode === 'aug2' ? '4 pilots' : mode === 'ext' ? 'Extension' : mode === 'basic' ? 'No rest' : null;
  return (
    <div className="col gap-8">
      <span className="small muted row gap-8 wrap">
        <span><Term id="fdp">Day length</Term> <b className="num">{hm(d.fdp)}</b> of <b className="num">{hm(d.discretion ? d.maxFdp : limit)}</b>{d.discretion ? <> + {hm(d.discretion)} <Term id="discretion">discretion</Term></> : null}</span>
        {why && <button className="dm-why-btn" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide why' : `Why ${hm(limit)}?`}</button>}
        <span>· {d.sectors} sector{d.sectors === 1 ? '' : 's'} · {2 + d.augment} pilots{d.augment ? ` (${dutyPilotsLine(g, d)})` : ''}{d.ext ? ' · planned extension' : ''}{d.split ? ' · split duty' : ''}{ac ? ` · ${ac}` : ''}</span>
      </span>
      {open && why && (
        <div className="dm-why small">
          <span>{why.why.replace(/^Why [^?]*\? /, '')}</span>
          {why.cabin && <span>{why.cabin}</span>}
          <span className="dm-why-opts">
            {why.options.map((o) => <span key={o.label} className={`chip sc-chip ${o.label === modeLabel ? 'on' : ''}`}>{o.label} {o.max === null ? '—' : hm(o.max)}</span>)}
          </span>
          {why.notes.map((n, i) => <span key={i} className={i === why.notes.length - 1 ? 'dim' : 'muted'}>{n}</span>)}
        </div>
      )}
      {plan && verdict && (
        <>
          <button className="dm-rest-toggle" onClick={() => setRest(!rest)} aria-expanded={rest}>
            <BedDouble />
            <span className="grow small"><Term id="inflightRest">In-flight rest</Term> plan</span>
            <span className={`badge ${verdict.tone}`}>{verdict.text}</span>
            {rest ? <ChevronDown /> : <ChevronRight />}
          </button>
          {rest && (
            <div className="col gap-8">
              {!plan.ok && plan.why && <span className="small bad">{plan.why}.</span>}
              {plan.cruise.length > 0 && <RestTimeline g={g} plan={plan} />}
            </div>
          )}
        </>
      )}
      {offer4 && (
        <div className="dm-aug">
          <span className="col grow">
            <b className="small"><Term id="augmented" extra={FOUR_NOTE}>Fly it with 4 pilots</Term></b>
            <span className="small muted">{reported ? 'The crew have reported: no change now.' : four ? 'The roster finds the 4th pilot' : 'Costs a 4th pilot’s pay and hotel'}</span>
          </span>
          {!reported && <Toggle on={four} onChange={(v) => store.act((gg) => setDutyAugment(gg, d.id, v ? 2 : null))} label="Fly it with 4 pilots" />}
        </div>
      )}
      {no4 && <span className="small muted">{no4}</span>}
    </div>
  );
}

const names = (l: string[]) => (l.length ? (l.length > 2 ? `${l.slice(0, 2).join(', ')} and ${l.length - 2} more` : l.join(' and ')) : 'the other crew');

/** v0.9 §W.3 a duty that starts or ends at a crew change: 'Takes over at Istanbul from …' / 'Hands over at Istanbul to …'. */
function SlipLine({ g, d }: { g: GameState; d: Duty }) {
  if (!d.slipAt) return null;
  const fl = d.flightIds.map((x) => g.flights[x]).filter(Boolean);
  const startsThere = fl[0]?.from === d.slipAt;
  const sv = slipOfFlight(g, (startsThere ? fl[0] : fl[fl.length - 1])!.id);
  if (!sv) return null;
  const text = startsThere ? `Takes over at ${sv.atName} from ${names(sv.outCrew.names)}` : `Hands over at ${sv.atName} to ${names(sv.inCrew.names)}`;
  return <span className="small v9-slip"><Repeat className="sc-ico-s accent" /><Term id="slipCrew">{text}</Term></span>;
}

export function DutyModal({ id }: { id: string }) {
  const g = useGame();
  const [pick, setPick] = useState<Pick | null>(null);
  const [forceOff, setForceOff] = useState<string | null>(null);
  const rev = flightsRev(g);
  const crev = crewRev(g);
  const v = useMemo(() => dutyCrew(g, id), [g, id, rev, crev, g.now]); // eslint-disable-line react-hooks/exhaustive-deps
  const legal = useMemo(() => (v ? dutyLegality(g, v.dutyId) : null), [g, v, rev, crev, g.now]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => store.closeModal();
  const d = dutyOf(g, id);
  if (!v || !d || !legal) {
    return (
      <Modal title="Crew" icon={<Users className="accent" />} onClose={close}>
        <p className="muted">This flight has no duty yet: crew are rostered up to 14 days ahead, and flights flown by a rival or already landed have none.</p>
      </Modal>
    );
  }
  const ac = v.aircraftId ? g.fleet[v.aircraftId] : undefined;
  const first = g.flights[d.flightIds[0]];
  // the work this duty flies (a trip's pairing can start on an earlier contract)
  const cid = d.flightIds.map((x) => g.flights[x]?.contractId).find(Boolean) ?? v.contractId;
  const c = cid ? g.contracts[cid] : undefined;
  const open = v.dutyIds.map((x) => g.duties[x]).filter((x) => x && !x.done);
  const busy = v.inProgress;
  const route = dutyRoute(g, d.id);
  // v0.8 mixed crew: the client's cabin crew as grey rows after our seats.
  // (only on duties that carry passengers: a ferry flies pilots only).
  const clientCrew = d.flightIds.some((x) => g.flights[x]?.kind === 'revenue' || g.flights[x]?.kind === 'techstop') ? clientCrewOf(g, d.id) : null;
  const later = d.report > rosterHorizon(g) && v.slots.every((x) => !x.crewId);
  // v0.7.1 §4: the same four-line card as the flight sheet and the Inbox, with Crew Control for a shortage.
  const card = first && !later ? problemAt(g, { kind: 'flight', id: first.id }) : null;
  const short = card && (card.subject.kind === 'crewShort' || card.subject.kind === 'crewIllegal' || card.subject.kind === 'ferryUncrewed' || card.subject.kind === 'crewHours');
  const remove = (s: RosterSlotView) => {
    if (!s.crewId) return;
    const optional = s.extra || s.above;
    if (!optional && forceOff !== s.crewId) return setForceOff(s.crewId);
    store.act((gg) => unassignCrew(gg, v.dutyId, s.crewId!, { force: !optional }));
    setForceOff(null);
  };
  return (
    <Modal size="wide" className="sc-duty-modal" title={<span className="row gap-12 wrap"><span>Crew · {route}</span>{short && card && !pick && <span className={`cs-banner ${card.severity}`}>{first && crewAlertKind(g, first.id) === 'hours' ? 'CREW OUT OF HOURS' : 'CREW SHORTAGE'}</span>}</span>} icon={<Users className="accent" />} onClose={close} footer={
      pick ? undefined : (
        <>
          <button className="btn" onClick={() => setPick({ seat: null, role: 'CC' })} disabled={busy}><Plus /> Add crew member</button>
          <span className="grow" />
          <button className="btn btn-primary" onClick={close}>Done</button>
        </>
      )
    }>
      <div className="col gap-12">
        {card && !pick && (
          <div className="dm-card">
            <ProblemCardView card={card} g={g} hideActions>
              {short && first && <button className="btn btn-primary" onClick={() => store.openModal({ kind: 'crewControl', flightId: first.id })}><Users /> Crew Control</button>}
            </ProblemCardView>
          </div>
        )}
        <div className="sc-duty-head">
          <div className="col gap-4" style={{ minWidth: 0 }}>
            <span className="small muted">
              Report {fmtDateTime(d.report)} UTC{first ? ` (${fmtTime(d.report, first.from)} at ${first.from})` : ''} · release {releaseText(d.report, d.release)} UTC
              {/* v0.23.1 a later report time logged on the roster (crew/logLater.ts): the fact, with its '?'. */}
              {d.logged && <> · <span className="warn">roster shows {fmtTime(d.report + d.logged.min)} (+{d.logged.min} min)</span> <LogLaterHelp /></>}
            </span>
            <DayLength g={g} dutyId={d.id} ac={ac?.reg} />
            <SlipLine g={g} d={d} />
            <span className="small dim">
              {v.kind === 'tour' ? 'Deployment tour' : 'Trip'} of {open.length} dut{open.length === 1 ? 'y' : 'ies'} still to fly: a change applies to all of them.
            </span>
          </div>
          {c && <span className="chip sc-chip sc-kchip" style={{ ['--kc' as string]: contractColor(c.color) }} title={c.title}><span className="sc-kdot" /><span className="ellipsis">{c.title}</span></span>}
        </div>
        <div className="sc-legs" aria-label="Legs of this duty">
          {d.flightIds.map((id) => g.flights[id]).filter((f) => f && f.status !== 'cancelled').map((f) => (
            <div key={f.id} className="sc-leg-row small">
              <span className="mono">{f.no}</span>
              <span className="mono">{f.from}–{f.to}</span>
              <span className="dim num">{fmtTime(f.atd ?? f.std)}–{fmtTime(f.ata ?? f.sta)} UTC</span>
              <FlightTypeChip type={flightType(g, f)} />
            </div>
          ))}
        </div>
        {later ? (
          <div className="sc-legal later">
            <div className="row gap-8"><Dot tone="off" /><b>Not rostered yet</b><Help title="Seats you set">{LOCK_NOTE} You can pick crew before the roster is out.</Help></div>
            <div className="small muted">Planned with the monthly roster ({rosterOutLine(g, d.report)})</div>
          </div>
        ) : (
        <div className={`sc-legal ${legal.level}`}>
          <div className="row gap-8"><Dot tone={LEVEL_TONE[legal.level]} /><b>{legal.level === 'legal' ? 'Legal: every seat filled, all limits kept' : legal.level === 'tight' ? 'Legal but tight' : 'Illegal: this duty cannot fly as rostered'}</b><Help title="Seats you set">{LOCK_NOTE}</Help></div>
          {legal.warnings.slice(0, 5).map((w, i) => (
            <div key={i} className={`small row gap-8 ${LEVEL_TONE[w.level]}`}><Dot tone={LEVEL_TONE[w.level]} /><span>{w.text}</span></div>
          ))}
          {legal.warnings.length > 5 && <div className="tiny dim">… {legal.warnings.length - 5} more</div>}
        </div>
        )}
        {busy && <div className="small warn">A duty of this trip is under way. You can change the crew after it releases.</div>}
        {pick ? (
          <Picker g={g} v={v} pick={pick} setPick={setPick} back={() => setPick(null)} />
        ) : (
          <div className="col">
            {/* Bug 1108b: flight crew on top, cabin crew under (a reserve or extra seat sits with its group). */}
            {[...v.slots].sort((a, b) => SEAT_GROUP.indexOf(a.role) - SEAT_GROUP.indexOf(b.role) || a.index - b.index).map((s) => (
              <div key={`${s.index}-${s.crewId ?? 'empty'}`} className="col gap-4">
                <Seat s={s} busy={busy} later={later} onChange={() => setPick({ seat: s, role: s.role })} onRemove={() => remove(s)} onUnlock={() => s.crewId && store.act((gg) => unlockCrew(gg, v.dutyId, s.crewId!), { toastOk: false })} />
                {s.crewId && !later && <SeatGauges g={g} crewId={s.crewId} dutyId={v.dutyId} />}
                {forceOff && forceOff === s.crewId && (
                  <div className="sc-force row gap-8">
                    <span className="small bad grow">{g.company.policies.autoRoster
                      ? `The ${s.role} seat is required. Take ${s.name ?? 'them'} off? The auto-roster puts someone else in the seat; if nobody legal is free it stays empty and the flight is flagged red.`
                      : `The ${s.role} seat is required. Leave it empty? The flight is flagged red until you fill it.`}</span>
                    <button className="btn" onClick={() => setForceOff(null)}>Keep</button>
                    <button className="btn btn-danger" onClick={() => remove(s)}>{g.company.policies.autoRoster ? 'Take off' : 'Leave empty'}</button>
                  </div>
                )}
              </div>
            ))}
            {clientCrew && <ClientCrewRow label={`${clientCrew.label} · not rostered by us`} roles={clientCrew.roles} />}
          </div>
        )}
      </div>
    </Modal>
  );
}
