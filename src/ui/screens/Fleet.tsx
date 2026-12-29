// Fleet (B5): aircraft cards (art, ownership, hours, A/C-check bars with Plan check, AOG risk). v0.7: a
// Fleet · Market switch (the scarce aircraft market, Market.tsx); cards add the delivery, the lease end
// (extend or return) and the cabin with refits. DESIGN.md §6.3, UPDATE-0.7.md §F6.7, §F7.5.

import { leavingSoon } from '../../engine/ops/leaving';
import { BookedPill } from '../components/Booked';
import { BadgeDollarSign, BedDouble, CalendarRange, FileBadge, HelpCircle, Lock, Palette, Pencil, Plane, Sofa, TimerOff, Undo2, Wrench, X } from 'lucide-react';
import { useEffect, useState, useRef } from 'react';
import { FinanceButtons } from './fleet/FinanceButtons';
import { artFor } from '../../data/acmiTypes';
import { enginesOf, variantOf } from '../../data/variants';
import { MRO_STATIONS } from '../../data/market';
import { cabinCrewSeats, cabinMinimum, typeOf } from '../../engine/core/perf';
import { DAY, fmtDate, fmtDay, fmtDayRange, fmtDayRel, yearOf } from '../../engine/core/time';
import type { Aircraft, CrewExtra, GameState, LiveryRef, MaintenanceEvent } from '../../engine/core/types';
import { crewAlertKind, crewExtraQuote, extraCabinMax, restOf, setCrewExtra, shortFlights } from '../../engine/crew';
import { cancelCheck, checkStatus, deliveryStatus, exRegLine, reregOf, dryLeaseOf, etopsLine, leastUsed, type LeastUsedRow, leaseView, NAME_MAX, paintStatus, renameAircraft, restRefitOptions, setAircraftLivery } from '../../engine/ops';
import { problemAt } from '../../engine/problems';
import { mapLivery } from '../map/mapLogic';
import { AircraftArt } from '../components/AircraftArt';
import { Why } from '../components/Why';
import { restRows } from '../components/RestLines';
import { Bar, Empty, Seg, Stepper, Toggle } from '../components/ui';
import { Help } from '../components/Help';
import { DefectChips } from '../components/DefectChips';
import { useSwipe } from '../useSwipe';
import { aircraftProfit } from '../qol';
import { bookDefectFix } from '../../engine/ops/defects';
import { EXTRA_CREW_NOTE } from '../notes';
import { money, moneyDelta } from '../format';
import { spanLabel } from './screenLogic';
import { store, useGame } from '../store';
import { KV, ScreenHead, useRenderCount } from './common';
import { MarketView } from './Market';
import { inductionStep } from '../../engine/leasing';
import { spotLine, transitionLine } from './market/marketLogic';
import { capFirst, hangarWord, layoutLabel, limitTone, unseenOffers } from './screenLogic';
import { ScreenHint } from '../components/ScreenHint';
import { HangarView, hangarRows } from './Hangar';
import { lockOf } from '../../engine/scenario';
import { LockNote, lockedProps } from '../components/Locked';
import { SpecsLink } from '../specs/SpecsLink';

const STATUS: Record<Aircraft['status'], [string, string]> = {
  available: ['On ground', 'good'], flying: ['Flying', 'info'], maintenance: ['In check', 'warn'], aog: ['AOG', 'bad'],
  delivering: ['Delivering', 'accent'], stored: ['Stored', ''], leasedOut: ['Leased out', ''],
};

function safeCheck(g: GameState, ac: Aircraft) {
  try {
    return checkStatus(g, ac);
  } catch {
    return null;
  }
}

function CheckBar({ label, used, due, hoursLeft, next, onPlan, aircraftId }: { label: string; used: number; due: number; hoursLeft: number; next: string | null; onPlan: () => void; aircraftId: string }) {
  const tone = limitTone(used);
  const mx = useGame().maintenance;
  const nm = next ? mx[next] : undefined;
  return (
    <div className="sc-check-bar">
      <div className="row between small">
        <span className="row gap-8"><b>{label}</b> <span className="muted">{nm ? `booked ${fmtDay(nm.start)} at ${nm.at}` : `due ${fmtDay(due)}`}</span>{tone !== 'good' && !nm && <Why refs={{ kind: 'aircraft', id: aircraftId }} tone={tone} label={`${label}: why?`} />}</span>
        <span className="num dim">{Math.max(0, Math.round(hoursLeft))} FH left</span>
      </div>
      <div className="row gap-8">
        <div className={`bar grow ${tone}`}><span style={{ width: `${Math.min(100, used * 100)}%` }} /></div>
        <button className="btn btn-sm" onClick={onPlan}>{next ? 'Change' : 'Plan'}</button>
      </div>
    </div>
  );
}

type RefKind = 'company' | 'white' | 'custom';

/** Livery row: Company · All white · Custom (+ Edit), or why it is locked (client paint on or booked). */
function LiveryRow({ g, ac, out }: { g: GameState; ac: Aircraft; out?: boolean }) {
  const st = paintStatus(g, ac.id);
  const ref = ac.livery ?? 'company';
  const kind: RefKind = typeof ref === 'object' ? 'custom' : ref;
  const edit = () => store.openModal({ kind: 'livery', target: { aircraftId: ac.id } });
  const pick = (k: RefKind) => {
    if (k === kind) return;
    const next: LiveryRef = k === 'custom' ? { custom: structuredClone(g.company.livery) } : k;
    if (store.act((gg) => setAircraftLivery(gg, ac.id, next), { toastOk: false }).ok && k === 'custom') edit();
  };
  if (st.locked) {
    return (
      <div className="sc-ac-livery locked">
        <Lock className="sc-ico-s warn" />
        <span className="small grow">{st.why}</span>
        <button className="btn btn-sm" onClick={edit}><Palette /> View</button>
      </div>
    );
  }
  // Leased out: the lessee's paint rule applies; nothing to switch.
  if (out) return null;
  return (
    <div className="sc-ac-livery">
      <span className="upper dim">Livery</span>
      <Seg<RefKind> value={kind} onChange={pick} options={[{ value: 'company', label: 'Company' }, { value: 'white', label: 'All white' }, { value: 'custom', label: 'Custom' }]} />
      <button className="btn btn-sm" onClick={edit} aria-label={`Edit ${ac.reg} livery`}><Palette /> Edit</button>
    </div>
  );
}

/** v0.6: extra crew above the legal minimum on this aircraft (unset = company default), with the cost quote. */
function CrewExtraRow({ g, ac }: { g: GameState; ac: Aircraft }) {
  const x = ac.crewExtra ?? { cabin: g.company.policies.extraCabin, pilot: 0 as const };
  const q = crewExtraQuote(g, ac.id, x);
  // v0.10 no more optional cabin crew than the crew seats take
  const xMax = extraCabinMax(g, ac.id);
  const set = (v: CrewExtra | null) => store.act((gg) => setCrewExtra(gg, { aircraftId: ac.id }, v), { toastOk: false });
  const extra = x.cabin + x.pilot;
  const what = [x.cabin ? `+${x.cabin} cabin` : '', x.pilot ? 'spare pilot' : ''].filter(Boolean).join(' + ');
  return (
    <div className="sc-ac-crew">
      <div className="row between small">
        <span><span className="upper dim">Crew</span> <Help title="Extra crew">{EXTRA_CREW_NOTE.map((t) => <p key={t}>{t}</p>)}</Help> <span className="muted">Legal minimum {q.minimum.pilots} pilots + {q.minimum.cabin} cabin · {cabinCrewSeats(ac.typeId)} cabin crew seats</span></span>
        {ac.crewExtra ? <button className="btn btn-sm btn-ghost" onClick={() => set(null)}>Reset</button> : <span className="tiny dim">company default</span>}
      </div>
      {/* v0.30.8 the reinforced presets of a cabin manual (+25 %, +50 % on the minimum) and one square per cabin crew. */}
      <div className="row gap-8 wrap">
        <Seg<number> value={Math.min(x.cabin, xMax)} onChange={(v) => set({ cabin: v, pilot: x.pilot })} options={[...new Map([['Minimum', 0], ['+25 %', Math.min(xMax, Math.ceil(q.minimum.cabin * 0.25))], ['+50 %', Math.min(xMax, Math.ceil(q.minimum.cabin * 0.5))]] as [string, number][]).entries()].filter(([, v], i, a) => a.findIndex(([, w]) => w === v) === i).map(([label, value]) => ({ value, label }))} />
        <span className="crew-squares" aria-label={`${q.minimum.cabin} minimum and ${x.cabin} extra cabin crew`}>
          {Array.from({ length: q.minimum.cabin }, (_, i) => <i key={`m${i}`} className="sq min" />)}
          {Array.from({ length: Math.min(x.cabin, xMax) }, (_, i) => <i key={`x${i}`} className="sq extra" />)}
        </span>
      </div>
      <div className="row gap-12 wrap">
        <span className="row gap-8"><span className="small">Extra cabin</span><Stepper value={Math.min(x.cabin, xMax)} min={0} max={xMax} onChange={(v) => set({ cabin: v, pilot: x.pilot })} /></span>
        <span className="row gap-8"><span className="small">Spare pilot</span><Toggle on={!!x.pilot} onChange={(v) => set({ cabin: x.cabin, pilot: v ? 1 : 0 })} label="Spare pilot" /></span>
      </div>
      <div className="tiny muted">{extra ? `${what} → +${q.extraPeople} people over ${Math.round(q.extraPeople / Math.max(1, extra))} crew sets · ≈ ${money(q.perMonth)}/month · Morale +${q.service > 0 ? ` · Service ${q.service >= 0.4 ? '++' : '+'}` : ''}` : 'No extra crew'}</div>
    </div>
  );
}

/** v0.7.2 §6.3 'Which one?': the one-line answer on the least used aircraft, with what to do about it. */
function LeastUsedLine({ g, ac, least, onClose }: { g: GameState; ac: Aircraft; least: LeastUsedRow; onClose: () => void }) {
  const lease = ac.ownership.kind === 'dryLeaseIn';
  const lock = lockOf(g, 'fleet');
  return (
    <div className="fl-which">
      <div className="col grow" style={{ minWidth: 0 }}>
        <b className="small">The least used: {Math.round(least.bh90)} BH since {fmtDay((Math.floor(g.now / DAY) - least.days + 1) * DAY)} ({least.perDay.toFixed(1)} a day)</b>
        <span className="small muted">{lease ? 'Leased: handing it back early saves rent, for a fee.' : 'Owned: selling it brings cash in; signed work must be moved first.'}</span>
      </div>
      {lease
        ? <button className={`btn btn-sm ${lock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'lease', aircraftId: ac.id, tab: 'early' })} {...lockedProps(lock)}><Undo2 /> Return early…</button>
        : <button className={`btn btn-sm ${lock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'sell', aircraftId: ac.id })} {...lockedProps(lock)}><BadgeDollarSign /> Sell…</button>}
      <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="Close"><X /></button>
    </div>
  );
}

/** v0.7.3 the crew rest refit a maintenance event fits, in a few words ('lower-deck crew rest module'). */
export const REST_FIT_LABEL: Record<NonNullable<MaintenanceEvent['restFit']>, string> = {
  curtainJ: 'Curtained business seats', recliners: 'Crew rest recliners', removeRecliners: 'Crew rest recliners removed',
  ldmcr: 'Crew bunks (pilots and cabin crew)', fcrc: 'Crew bunks (pilots and cabin crew)', overhead: 'Crew bunks (pilots and cabin crew)',
};

/** v0.8 a dry lease out: 'to TAAG until 30 Apr · 412 FH flown by them · next C-check after return'. */
function DryLeaseRow({ g, acId }: { g: GameState; acId: string }) {
  const v = dryLeaseOf(g, acId);
  if (!v) return null;
  const when = v.phase === 'signed' || v.phase === 'delivering' ? `delivery ${fmtDay(v.out[0])}, back ${fmtDayRel(v.lease[1], g.now)}` : `until ${fmtDayRel(v.lease[1], g.now)} · ${v.fhSoFar.toLocaleString('en-US')} FH flown by them`;
  // v0.18.1 (player's report: the leased-out card looked empty) how far the lease has run, and what it brings in.
  const run = Math.max(0, Math.min(1, (g.now - v.lease[0]) / Math.max(1, v.lease[1] - v.lease[0])));
  const on = v.phase === 'leased' || v.phase === 'returning';
  return (
    <button className="fl-row small v8-fleet-lease fl-dry" onClick={() => store.openModal({ kind: 'sheet', refs: [{ kind: 'contract', id: v.contractId }] })}>
      <span className="upper dim">Dry lease</span>
      <span className="col grow gap-4" style={{ minWidth: 0 }}>
        <span>to {v.lessee} · {when}</span>
        {on && <span className="fl-dry-run"><Bar value={run} size="thin" /><span className="tiny dim nowrap">{fmtDayRange(v.lease[0], v.lease[1])}</span></span>}
        <span className="dim">{money(v.rent)}/month to us{v.reservesPerFH ? ` + ${money(v.reservesPerFH)}/FH reserves` : ''} · {v.cCheck}</span>
      </span>
    </button>
  );
}

/** v0.30.9 profit per month, the last 6 (green above the line, red below); tap: Finance. */
function ProfitBars({ g, ac }: { g: GameState; ac: Aircraft }) {
  const xs = aircraftProfit(g, ac);
  if (xs.every((v) => v === 0)) return null;
  const top = Math.max(1, ...xs.map(Math.abs));
  const sum = xs.reduce((a, b) => a + b, 0);
  return (
    <button className="pf-bars" onClick={() => store.navigate('finance')} title="Profit per month, last 6 months" aria-label={`Profit last 6 months ${money(sum)}`}>
      <span className="pf-plot" aria-hidden>
        {xs.map((v, i) => <i key={i} title={money(v)}><b className={v >= 0 ? 'up' : 'dn'} style={{ height: `${Math.max(3, (Math.abs(v) / top) * 50)}%` }} /></i>)}
      </span>
      <span className="col pf-sum"><b className={`num small ${sum >= 0 ? 'good' : 'bad'}`}>{moneyDelta(sum)}</b><span className="tiny dim">6 months</span></span>
    </button>
  );
}

/** v0.30.9 the aircraft beside this one in the fleet list, selected and scrolled to. */
function swipeAircraft(g: GameState, id: string, dir: 1 | -1): void {
  // The order on screen (the list's own sort).
  const ids = [...document.querySelectorAll<HTMLElement>('.sc-ac[data-ac]')].map((e) => e.dataset.ac!).filter((x) => !!g.fleet[x]);
  const i = ids.indexOf(id);
  const next = ids[(i + dir + ids.length) % ids.length];
  if (!next || next === id) return;
  store.select({ kind: 'aircraft', id: next });
  document.querySelector(`.sc-ac[data-ac="${next}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function AircraftCard({ g, ac, sel, least, onLeastClose }: { g: GameState; ac: Aircraft; sel: boolean; least?: LeastUsedRow; onLeastClose: () => void }) {
  const t = typeOf(ac.typeId);
  const cs = safeCheck(g, ac);
  const [label0, tone] = STATUS[ac.status];
  // v0.8 fix pack: a cabin refit reads 'In refit', not 'In check'.
  const label = ac.status === 'maintenance' ? capFirst(hangarWord(g, ac)) : label0;
  const o = ac.ownership;
  const fleetLock = lockOf(g, 'fleet');
  const own: [string, string][] = o.kind === 'owned'
    ? [['Owned', `book value ${money(o.bookValue)}`]]
    : [['Lease', `${money(o.rentPerMonth)}/month`]];
  const ds = deliveryStatus(g, ac.id);
  // v0.30.9 a swipe on the card moves to the next or previous aircraft (touch).
  const cardRef = useRef<HTMLDivElement>(null);
  useSwipe(cardRef, (d) => swipeAircraft(g, ac.id, d === 'left' ? 1 : -1));
  // v0.17 (§N.1) 'Transition at Shannon: transition check · ready 14 Mar (UTC) · 15 Mar local'; 'Back to TUI fly 31 Mar'.
  const step = ac.induction && ac.status === 'delivering' ? inductionStep(ac.induction, g.now) : 'done';
  const trans = step !== 'done' ? transitionLine(ac, step) : null;
  const spot = spotLine(ac);
  const plan = (kind: 'A' | 'C') => store.openModal({ kind: 'check', aircraftId: ac.id, checkKind: kind, replace: (kind === 'A' ? cs?.nextA : cs?.nextC) ?? undefined });
  const lv = mapLivery(g, ac);
  // v0.8: leased out dry, the lessee flies, maintains (line and A-checks) and crews it.
  const out = ac.status === 'leasedOut';
  const lessee = out ? dryLeaseOf(g, ac.id)?.lessee ?? 'the lessee' : '';
  // v0.7.1 §3.12 / §10: the crew-shortage row and a WHY? beside a red/amber status (AOG, grounded, stuck delivery).
  const short = shortFlights(g).find((x) => g.flights[x.flightId]?.aircraftId === ac.id);
  const sf = short ? g.flights[short.flightId] : undefined;
  // v0.26 a new registration booked; Re-register… while it is ours to fly.
  const rr = reregOf(g, ac.id);
  const canRereg = !rr && !out && ac.status !== 'delivering';
  const acProblem = (ac.status === 'aog' || ac.status === 'delivering' || cs?.grounded) ? problemAt(g, { kind: 'aircraft', id: ac.id }) : null;
  return (
    <div ref={cardRef} className={`card sc-ac ${sel ? 'selected' : ''}`} data-ac={ac.id}>
      <div className="sc-ac-top">
        <div className="sc-ac-art"><AircraftArt typeId={artFor(ac.typeId, ac.variant)} livery={lv.livery} code={lv.code} name={lv.name} reg={ac.reg} acName={ac.name} /></div>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row gap-8">
            <b className="mono sc-ac-reg">{ac.reg}</b>
            <AcNameEdit ac={ac} />
            <span className="sc-status-why"><span className={`badge ${tone}`}>{label}</span>{acProblem && <Why refs={{ kind: 'aircraft', id: ac.id }} tone={acProblem.severity === 'red' ? 'bad' : 'warn'} className="inline" />}</span>
            {!out && cs && cs.risk >= 0.5 && <span className={`badge ${cs.risk >= 0.9 ? 'bad' : 'warn'}`} data-tip="Chance of a technical fault grows with deferred defects and overdue checks">AOG risk</span>}
          </div>
          <div className="small muted ellipsis">{t.name} · {ac.cabin.label} · {yearOf(g.now) - ac.builtYear} years{ac.exRegs?.length ? ` · ${exRegLine(ac)}` : ''}</div>
          {/* v0.24 sold flying, last 30 days; a tap: the periods back and ahead. */}
          {!out && ac.status !== 'stored' && <div className="v24-booked-row"><BookedPill g={g} ids={[ac.id]} title={`${ac.reg} booked`} /></div>}
        </div>
      </div>
      {least && <LeastUsedLine g={g} ac={ac} least={least} onClose={onLeastClose} />}
      {/* v0.17 the lease transition (records, check, paint, acceptance) before the handover; a short-term aircraft's return. */}
      {trans ? (
        <div className="fl-row small"><span className="upper dim">Transition</span><span className="grow">{trans}</span><button className="btn btn-sm" onClick={() => store.navigate('fleet', { view: 'market', sel: { kind: 'aircraft', id: ac.id } })}>Details</button></div>
      ) : ds && ds.phase !== 'home' && <div className={`fl-row small ${ds.phase === 'waiting' ? 'warn' : ''}`}><span className="upper dim">Delivery</span><span>{ds.text}</span></div>}
      {spot && <div className="fl-row small"><span className="upper dim">Short-term</span><span>{spot}</span></div>}
      <DryLeaseRow g={g} acId={ac.id} />
      {sf && short && (
        <div className="fl-row small cs-fleet">
          {crewAlertKind(g, sf.id) === 'hours'
            ? <span className={`cs-banner ${short.stage} row gap-4`}><TimerOff className="sc-ico-s" aria-hidden />CREW OUT OF HOURS</span>
            : <span className={`cs-banner ${short.stage}`}>CREW SHORTAGE</span>}
          <span className="ellipsis"><span className="mono">{sf.no}</span> {sf.from}→{sf.to} in {spanLabel(Math.max(0, sf.std - g.now))}</span>
          <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'crewControl', flightId: sf.id })}>Crew Control</button>
        </div>
      )}
      <LiveryRow g={g} ac={ac} out={out} />
      {rr?.rereg && (
        <div className="fl-row small rr-row">
          <span className="upper dim nowrap">New marks</span>
          <span className="grow ellipsis"><b className="mono">{rr.rereg.to}</b> {rr.kind === 'paint' ? `· ${rr.at} ${fmtDay(rr.start)}` : `· with the ${rr.kind}-check ${fmtDay(rr.start)}`}{rr.status === 'inWork' ? ' · in work' : ''}</span>
          <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'rereg', aircraftId: ac.id })}>Details</button>
        </div>
      )}
      <LeaseRow g={g} ac={ac} />
      <CabinRow g={g} ac={ac} out={out} />
      <KV rows={[
        ...own,
        ['At', ac.status === 'delivering' ? (ds ? `handover at ${ds.site} ${fmtDay(ds.handover)}` : `arrives ${fmtDate(ac.deliveredAt)}`) : ac.at],
        ['Hours / cycles', `${Math.round(ac.hours).toLocaleString('en-US')} / ${Math.round(ac.cycles).toLocaleString('en-US')}`],
        ['ETOPS', etopsLine(g, ac.typeId)],
        // v0.10 the airframe's engines (and the A321neo's exit layout, which sets its seat limit)
        ['Engines', enginesOf(ac.typeId, ac.variant)],
        ...(variantOf(ac.typeId, ac.variant)?.maxSeats ? [['Exits', `${variantOf(ac.typeId, ac.variant)!.label} · up to ${variantOf(ac.typeId, ac.variant)!.maxSeats} seats`] as [string, string]] : []),
        // v0.7.3 §2.6 item 1: pilots' and cabin crew's rest (every type) and the longest day it allows.
        ...restRows(g, restOf(g, ac.id), ac.typeId),
      ]} />
      {!out && <CrewExtraRow g={g} ac={ac} />}
      {!out && <DefectChips g={g} ac={ac} />}
      {!out && <ProfitBars g={g} ac={ac} />}
      {cs ? (
        <div className="col gap-8">
          {out ? <div className="fl-row small"><span className="upper dim nowrap">A-check</span><span className="muted">Line and A-checks by {lessee} during the lease; no crew from us</span></div>
            : <CheckBar label="A-check" used={cs.aUsed} due={cs.aDue} hoursLeft={cs.aHoursLeft} next={cs.nextA} onPlan={() => plan('A')} aircraftId={ac.id} />}
          <CheckBar label="C-check" used={cs.cUsed} due={cs.cDue} hoursLeft={cs.cHoursLeft} next={cs.nextC} onPlan={() => plan('C')} aircraftId={ac.id} />
          {cs.grounded && <div className="small bad">Past the check tolerance: grounded until the check is done.</div>}
        </div>
      ) : (
        <div className="small muted">Maintenance status unavailable.</div>
      )}
      {ac.sale && (
        <div className="fl-row small fl-sale"><span className="upper dim">Sold</span><span className="grow">to {ac.sale.buyer} for {money(ac.sale.price)} · handover {fmtDay(ac.sale.closes)}</span><button className="btn btn-sm" onClick={() => store.openModal({ kind: 'sell', aircraftId: ac.id })}>Sale…</button></div>
      )}
      {/* v0.18.1 (player's report: "Return early barely fits the box") where to look in one even row; what to do with the
          aircraft (sell, hand back early, borrow against it, sell and lease back) in a second one. */}
      <div className="fl-actions fl-nav">
        <button className="btn" onClick={() => store.navigate('schedule', { sel: { kind: 'aircraft', id: ac.id } })}><CalendarRange /> Schedule</button>
        <button className="btn" onClick={() => store.navigate('map', { sel: { kind: 'aircraft', id: ac.id } })}><Plane /> On map</button>
        {/* v0.18 the aircraft spec sheet (ui/specs). */}
        <SpecsLink subject={{ kind: 'aircraft', id: ac.id }} className="fl-specs" />
      </div>
      {/* v0.16 borrow against it, sell and lease back (ui/screens/fleet/FinanceButtons.tsx), with the sale or early return. */}
      <FinanceButtons g={g} ac={ac} lead={
        // v0.7.2 §6: sell what we own; hand a lease back early (90+ days left). v0.17.2 also with a return booked, until its check starts.
        o.kind === 'owned' && !ac.sale && ac.status !== 'delivering'
          ? <button className={`btn ${fleetLock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'sell', aircraftId: ac.id })} {...lockedProps(fleetLock)}><BadgeDollarSign /> Sell…</button>
          : o.kind === 'dryLeaseIn' && !returnInWork(g, ac) && ac.status !== 'delivering' && (ac.returning?.wasEnd ?? o.leaseEnd) - g.now >= 90 * DAY
            ? <button className={`btn ${fleetLock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'lease', aircraftId: ac.id, tab: 'early' })} {...lockedProps(fleetLock)}><Undo2 /> Return early…</button>
            : null
      } tail={canRereg ? <button className={`btn ${fleetLock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'rereg', aircraftId: ac.id })} {...lockedProps(fleetLock)}><FileBadge /> Re-register…</button> : undefined} />
      {/* v0.15 a scenario's fixed fleet: the buttons stay, disabled, with the reason. */}
      <LockNote why={fleetLock} className="mt-8" />
    </div>
  );
}

const station = (code: string) => MRO_STATIONS.find((x) => x.code === code);
/** v0.17.2 the lease return's check has started (the lease choice can no longer change). */
const returnInWork = (g: GameState, ac: Aircraft) => !!ac.returning && g.maintenance[ac.returning.maintId]?.status === 'inWork';

/** v0.7: lessor, lease end and return site; within 180 days 'Extend or return…'; a booked return's ferry and check. */
function LeaseRow({ g, ac }: { g: GameState; ac: Aircraft }) {
  const lv = leaseView(g, ac.id);
  if (!lv) return null;
  const ret = lv.options.find((x) => x.id === 'return');
  const m = lv.returning ? g.maintenance[lv.returning.maintId] : undefined;
  const f0 = lv.returning?.ferryIds.map((id) => g.flights[id]).find((f) => f && f.status === 'scheduled');
  const soon = lv.daysLeft <= 180 || !!lv.returning || !!lv.decisionId;
  return (
    <div className="fl-row fl-lease">
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="small"><span className="upper dim">Lease</span> {lv.lessor} until {fmtDate(lv.ends)} · return at {lv.returnSite}{ret?.cost ? ` · ≈ ${money(ret.cost)}` : ''}</span>
        {lv.returning && m && <span className="small warn">{lv.returning.wasEnd !== undefined ? `Early return (fee ${money(lv.returning.earlyFee ?? 0)}) · ` : ''}{f0 ? `Return ferry ${fmtDayRel(f0.std, g.now)} · ` : ''}return check {lv.returning.site} {fmtDayRel(m.start, g.now)}–{fmtDayRel(m.end, g.now)}{m.status === 'inWork' ? ' · in work' : ''}</span>}
        {!lv.returning && lv.decisionId && <span className="small warn">The lessor wants an answer: extend or return</span>}
      </div>
      {soon && <button className={`btn btn-sm ${lockOf(g, 'fleet') ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'lease', aircraftId: ac.id })} {...lockedProps(lockOf(g, 'fleet'))}>{lv.returning ? 'Change…' : 'Extend or return…'}</button>}
    </div>
  );
}

/** v0.7: the cabin (layout, seats, cabin crew minimum), Refit…, and a planned or running refit (cancel while planned). */
function CabinRow({ g, ac, out }: { g: GameState; ac: Aircraft; out?: boolean }) {
  const m = Object.values(g.maintenance).find((x) => x.aircraftId === ac.id && x.kind === 'refit' && (x.status === 'planned' || x.status === 'inWork'));
  const st = m ? station(m.at) : undefined;
  const cancel = () => m && store.openModal({
    kind: 'confirm', keep: 'Keep it', title: 'Cancel this refit?', confirm: 'Cancel the refit', danger: true,
    body: `${ac.reg} stays ${ac.cabin.label}. Free before the work starts; its ferry to ${m.at} is removed.`,
    onConfirm: () => store.act((gg) => cancelCheck(gg, m.id)),
  });
  // v0.27.2 a lease return booked for later leaves time for a refit (cabin.ts says when it would clash).
  const busy = ac.status === 'delivering' || leavingSoon(g, ac);
  const rest = restRefitOptions(g, ac.id).length > 0;
  // v0.15 a scenario without refits.
  const lock = lockOf(g, 'refits');
  return (
    <div className="fl-row fl-cabin">
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="small"><span className="upper dim">Cabin</span> <b>{ac.cabin.label}</b> {layoutLabel(ac.cabin.layout)} · crew minimum {cabinMinimum(ac.typeId, ac.cabin.total)} cabin</span>
        {m?.refit && <span className="small accent">{m.restFit ? `${REST_FIT_LABEL[m.restFit]}${m.restFit === 'removeRecliners' ? '' : ' fitted'}` : m.refit.restSeats !== undefined ? (m.refit.restSeats ? 'Crew rest seats fitted' : 'Crew rest seats removed') : `${m.clientCabin ? 'Client cabin: ' : ''}${m.end - m.start <= 3 * DAY ? 'Quick reconfiguration' : 'Refit'} to ${m.refit.cabin.label}`} at {st?.city ?? m.at} {fmtDayRange(m.start, m.end)}{m.status === 'inWork' ? ' · in work' : ''}</span>}
      </div>
      {m ? (m.status === 'planned' && <button className="btn btn-sm" onClick={cancel}>Cancel refit</button>)
        : !out && <span className="row gap-8">
          {/* v0.7.3 §2.6 item 1: straight to the refit modal's crew rest section when there is anything to fit. */}
          {rest && <button className={`btn btn-sm fl-rest-btn ${lock ? 'locked' : ''}`} disabled={busy} onClick={() => store.openModal({ kind: 'refit', aircraftId: ac.id, section: 'rest' })} {...lockedProps(lock)}><BedDouble /> Crew rest…</button>}
          <button className={`btn btn-sm ${lock ? 'locked' : ''}`} disabled={busy} onClick={() => store.openModal({ kind: 'refit', aircraftId: ac.id })} {...lockedProps(lock)}><Sofa /> Refit…</button>
        </span>}
    </div>
  );
}

type FleetView = 'fleet' | 'market';
/** v0.12 how the fleet is shown: the cards, or the hangar line-up (to scale). */
type FleetLook = 'cards' | 'hangar';

/** v0.12 the last look chosen, a per-viewer convenience (browser storage may be missing or blocked: cards). */
const LOOK_KEY = 'bh:fleetLook';
const readLook = (): FleetLook => {
  try { return localStorage.getItem(LOOK_KEY) === 'hangar' ? 'hangar' : 'cards'; } catch { return 'cards'; }
};
const writeLook = (v: FleetLook) => {
  try { if (v === 'hangar') localStorage.setItem(LOOK_KEY, v); else localStorage.removeItem(LOOK_KEY); } catch { /* not stored */ }
};

export function FleetScreen() {
  useRenderCount('fleet');
  const g = useGame();
  const nav = store.nav;
  const sel = nav.sel?.kind === 'aircraft' ? nav.sel.id : null;
  const fleet = Object.values(g.fleet);
  const offers = g.market.aircraft.filter((o) => o.expires > g.now);
  const view: FleetView = nav.view === 'market' ? 'market' : 'fleet';
  const mkSel = nav.sel?.kind === 'market' ? nav.sel.id : null;
  const fresh = view === 'market' ? 0 : unseenOffers(offers.map((o) => o.id));
  const setView = (v: FleetView) => store.navigate('fleet', { view: v === 'fleet' && readLook() === 'hangar' ? 'hangar' : v });
  // v0.12 Cards · Hangar: a deep link to a card (sel) shows the cards; otherwise the last look chosen.
  const look: FleetLook = view === 'market' ? 'cards' : nav.view === 'hangar' || (nav.view !== 'fleet' && nav.view !== 'check' && !sel && readLook() === 'hangar') ? 'hangar' : 'cards';
  const setLook = (v: FleetLook) => { writeLook(v); store.navigate('fleet', { view: v === 'hangar' ? 'hangar' : 'fleet' }); };
  const hangar = look === 'hangar' ? hangarRows(g) : null;

  // Deep links: navigate('fleet', {sel, view: 'check'}) opens check planning; a selected card scrolls into view.
  useEffect(() => {
    if (!sel) return;
    document.querySelector(`.sc-ac[data-ac="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
    if (nav.view === 'check' && g.fleet[sel]) {
      store.navigate('fleet', { sel: nav.sel });
      store.openModal({ kind: 'check', aircraftId: sel });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, nav.view]);

  // v0.7.2 §6.3 'Which one?': the least used aircraft over 90 days (leases first: they cost rent).
  const [which, setWhich] = useState(false);
  const leased = leastUsed(g, 'leased');
  const least = which ? (leased[0] ?? leastUsed(g, 'any')[0]) : undefined;
  const pickLeast = () => {
    const l = leased[0] ?? leastUsed(g, 'any')[0];
    setWhich(true);
    if (l) store.navigate('fleet', { sel: { kind: 'aircraft', id: l.aircraftId } });
  };
  const monthly = fleet.reduce((s, a) => s + (a.ownership.kind === 'dryLeaseIn' ? a.ownership.rentPerMonth : 0), 0);
  return (
    <div className="screen sc-fleet">
      <ScreenHead hint="fleet" title={view === 'market' ? 'Aircraft market' : 'Fleet'} sub={view === 'market' ? `${offers.length} open offer${offers.length === 1 ? '' : 's'} · cash ${money(g.company.cash)}` : <span className="v24-fleet-sub"><span className="ellipsis">{fleet.length} aircraft · rent {money(monthly)}/month</span>{fleet.length > 0 && <BookedPill g={g} title="Fleet booked" />}</span>}>
        {view === 'fleet' && fleet.length > 0 && <Seg<FleetLook> value={look} onChange={setLook} options={[{ value: 'cards', label: 'Cards' }, { value: 'hangar', label: 'Hangar' }]} />}
        {/* v0.30.9 every open MEL item booked for its next night stop in one tap. */}
        {view === 'fleet' && fleet.some((a) => a.defects?.some((d) => !d.fixNext)) && <button className="btn" onClick={() => store.act((gg) => { let n = 0; for (const a of Object.values(gg.fleet)) for (const d of a.defects ?? []) if (!d.fixNext && bookDefectFix(gg, a.id, d.id).ok) n++; return { ok: true, msg: `${n} fix${n === 1 ? '' : 'es'} booked` }; })}><Wrench /> Book all fixes</button>}
        {view === 'fleet' && look === 'cards' && fleet.length > 1 && <button className="btn" onClick={pickLeast} aria-label="Which one? Show the least used aircraft"><HelpCircle /> Which one?</button>}
        <Seg<FleetView> value={view} onChange={setView} options={[
          { value: 'fleet', label: 'Fleet' },
          { value: 'market', label: <span className="row gap-4">Market ({offers.length}){fresh > 0 && <span className="fl-dot" aria-label={`${fresh} new`} />}</span> },
        ]} />
      </ScreenHead>
      <ScreenHint id="fleet" />
      {view === 'market' ? <MarketView g={g} sel={mkSel} selRef={nav.sel} /> : !fleet.length ? (
        <Empty icon={<Wrench />} title="No aircraft">Lease one from the Market.</Empty>
      ) : hangar ? <HangarView rows={hangar.rows} k={hangar.key} /> : (
        <div className="sc-ac-grid">{fleet.map((ac) => <AircraftCard key={ac.id} g={g} ac={ac} sel={sel === ac.id} least={least?.aircraftId === ac.id ? least : undefined} onLeastClose={() => setWhich(false)} />)}</div>
      )}
    </div>
  );
}

/** v0.10.2 the aircraft's name beside its registration ('CS-TQM · Vasco da Gama'), renamed in place (the registration
 *  stays as registered). */
function AcNameEdit({ ac }: { ac: Aircraft }) {
  const [edit, setEdit] = useState<string | null>(null);
  const save = () => {
    if (edit !== null && edit.trim() !== (ac.name ?? '')) store.act((gg) => renameAircraft(gg, ac.id, edit), { toastOk: false });
    setEdit(null);
  };
  if (edit !== null) {
    return (
      <input
        className="input sm sc-ac-name-in" value={edit} maxLength={NAME_MAX} placeholder="Name" autoFocus autoCorrect="off" autoComplete="off" spellCheck={false} aria-label={`Name of ${ac.reg}`}
        onChange={(e) => setEdit(e.target.value.slice(0, NAME_MAX))} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); setEdit(null); } }}
      />
    );
  }
  return (
    <span className="sc-ac-name row gap-4" style={{ minWidth: 0 }}>
      {ac.name && <span className="ellipsis">· {ac.name}</span>}
      <button type="button" className="btn btn-ghost btn-icon btn-xs sc-ac-name-btn" onClick={() => setEdit(ac.name ?? '')} aria-label={ac.name ? `Rename ${ac.reg}` : `Name ${ac.reg}`} data-tip={ac.name ? 'Rename' : 'Give it a name'}><Pencil /></button>
    </span>
  );
}
