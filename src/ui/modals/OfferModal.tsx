// Offer review (B5): terms, schedule and effects on the left; per-aircraft feasibility (traffic lights,
// positioning, crew capacity, profit) on the right; Decline / Counter / Accept. DESIGN.md §6.3.

import { askSublease, SchedulePortal } from './OfferPortal';
import { clashTrips, freeUpOf, subleaseGroups } from './offerPortalLogic';
import { BedDouble, CalendarRange, Check, ChevronRight, CircleSlash, Handshake, LineChart, Palette, Scale, Sofa, Swords, Users, X } from 'lucide-react';
import { offerPrestigeLines } from '../../engine/contracts/prestige';
import { ClientStars } from '../components/ClientStars';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Term } from '../components/Term';
import { Help } from '../components/Help';
import { SummerChip } from '../components/SummerChip';
import { EXTRA_CREW_NOTE } from '../notes';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { flag } from '../../data/countries';
import { artFor, layoutMeets } from '../../data/acmiTypes';
import {
  acceptOffer, askingPrice, brokerCut, cabinQuote, cabinTarget, counterOffer, counterView, declineOffer, isTenderOffer, deportationCleanHit, feasibilityAll, leadDays, markOfferSeen, offerClientLine, offerCompetition,
  offerRestLine, paintQuote, paintTermsText, termsProduct, tourBizPct, tourCrew, tourSight, tourStops, type FeasibilityReport, typeMisfit,
} from '../../engine/contracts';
import { TourMap } from '../map/TourMap';
import { RouteMap } from '../map/RouteMap';
import { cabinCount, mixedCrewFlavour, mixedCrewText, scaleClientCabin } from '../../engine/crew';
import { problemFor } from '../../engine/problems';
import { LevelPill } from '../screens/Clients';
import { dryMoney, ourCabin } from '../screens/v08Logic';
import { SeatStrip } from './v08Bits';
import { clientCode, clientLivery, clientTitles, restRefitOptions } from '../../engine/ops';
import { AircraftArt } from '../components/AircraftArt';
import { flightsRev } from '../../engine/core/entities';
import { typeOf } from '../../engine/core/perf';
import { DAY, fmtDate, fmtDay, fmtDayRange, fmtDuration, fmtTime, joinDays } from '../../engine/core/time';
import type { ContractOffer, CrewExtra, GameState } from '../../engine/core/types';
import { BAL } from '../../engine/core/balance';
import { extraCabinMax, offerExtra } from '../../engine/crew';
import { blockMinutes, cabinCrewSeats, cabinMinimum } from '../../engine/core/perf';
import { fitShift, shiftRange, type CounterView, type NegTerms } from '../../engine/contracts';
import { ProblemCardView } from '../components/ProblemCard';
import { Modal, Stepper, Toggle } from '../components/ui';
import { money } from '../format';
import { RouteConflicts } from './RouteConflicts';
import { cancelTiers } from './contractSheetLogic';
import type { RouteChoice } from '../../engine/network/types';
import { ArchIcon, Chips, Dot, KV } from '../screens/common';
import { fuelLine } from '../screens/screenLogic';
import { DepositPicker } from './offer/DepositPicker';
import { NegotiationSheet, negFmt, negMinStep, negPrice } from './offer/Negotiation';
import { OfferVerdictBox } from './offer/Verdict';
import { bestByRank, offerVerdict, sortChecks, topBlocker } from '../../engine/contracts/blockers';
import { shapeOf } from '../../engine/contracts/shape';
import { OriginTag, ShapeTags } from '../components/ShapeTags';
import { DurationStrip } from '../components/DurationStrip';
import { offerOrigin } from '../../engine/commercial';
import { depositNorm } from '../../engine/finance';
import { archLabel, counterSteps, expiryLabel, offerCrewLine, pctLabel, reqChips, riskChips, routeSummary, offerDays, v09Chips, type Chip } from '../screens/screenLogic';
import { analystView } from '../../engine/ops';
import { HintButton, ScreenHint } from '../components/ScreenHint';
import { store, useGame } from '../store';
import { offerLock } from '../../engine/scenario';
import { LockNote } from '../components/Locked';
import { SpecsLink } from '../specs/SpecsLink';
import { MoneyBar } from './offer/OfferVisuals';

const LEVEL_TONE = { ok: 'good', warn: 'warn', no: 'bad' } as const;
const usd = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;

export function effectChips(o: Pick<ContractOffer, 'effects'>): Chip[] {
  const e = o.effects;
  const out: Chip[] = [];
  const add = (v: number | undefined, label: string) => {
    if (v) out.push({ label: `${label} ${v > 0 ? '+' : '−'}${Math.abs(v)}`, tone: v > 0 ? 'good' : 'bad' });
  };
  add(e.reliable, 'Reliable');
  add(e.clean, 'Clean');
  add(e.morale, 'Crew morale');
  return out;
}

const MONTH_DAYS = 30.44;

function Terms({ g, o, deposit, onDeposit }: { g: GameState; o: ContractOffer; /** v0.16 the deposit picked (null: the offer's) and its setter (none: fixed) */ deposit?: number | null; onDeposit?: (pct: number) => void }) {
  const p = o.product;
  // v0.16 review: the picker starts at the client's usual deposit (engine/finance depositNorm) and that is what a plain
  // accept signs with (the offer's own 30 % read "lower chance they accept" on every tour operator's charter by default).
  const depositPct = p.kind === 'charter' ? deposit ?? o.depositAsk?.pct ?? (onDeposit ? depositNorm(g, o.clientId) : p.depositPct) : 0;
  const rows: [ReactNode, ReactNode][] = [];
  const lead = leadDays(g, o.start);
  const pay = o.payment;
  const days = (o.end - o.start) / DAY;
  if (p.kind === 'wet') {
    // Jobs shorter than a month: the guarantee for the term, as the blurb and the active card state it.
    const mgh = days < 28
      ? `≈ ${Math.round((p.mghPerMonth * days) / MONTH_DAYS)} BH for this job per aircraft (${Math.round(p.mghPerMonth / MONTH_DAYS)} BH a day)`
      : `${p.mghPerMonth} BH / month per aircraft`;
    rows.push(['Rate', `${usd(p.ratePerBH)} per block hour`], ['Minimum guarantee', mgh]);
    rows.push(['Above MGH', `${Math.round(p.excessRate * 100)}% of the rate`], ['Short-cycle fee', usd(p.cycleFee)]);
    rows.push(['Positioning', p.positioningBillable ? 'Billable at the rate' : 'At our cost']);
  } else if (p.kind === 'charter') {
    rows.push(['Price', `${usd(p.price)} all-in`]);
    // Arrears charters (governments) are invoiced after the job: no deposit, no balance.
    if (pay.basis !== 'arrears') {
      if (depositPct > 0) rows.push(['Deposit', `${Math.round(depositPct * 100)}% on signing`]);
      const n = p.balanceDaysBefore;
      rows.push(['Balance', lead > n ? `${n} days before each trip` : days <= n ? 'At signing' : `At signing for trips in the next ${n} days, then ${n} days before each trip`]);
    }
  } else rows.push(['Rent', `${usd(p.rentPerMonth)} / month`], ['Reserves', `${usd(p.reservesPerFH)} / FH`]);
  // v0.16 (G) who pays the fuel, on every kind of offer (the rule is ops/flights.ts paysFuel).
  rows.push(['Fuel', fuelLine(p)]);
  const [d0, d1] = offerDays(o);
  rows.push(['Dates', `${joinDays(fmtDate(d0), fmtDate(d1))}${o.pattern.kind === 'base' ? ` (${o.pattern.base} local)` : ''}`], ['Lead time', lead <= 0 ? 'Starts now' : `${lead} day${lead === 1 ? '' : 's'}`]);
  // A dry lease bills no block hours (rent and reserves only).
  rows.push(['Estimate', p.kind === 'dry' ? money(o.estValue) : `Billable ≈ ${Math.round(o.estBH)} BH · ${money(o.estValue)}`]);
  const arrears = p.kind === 'charter' ? 'Invoiced after the job' : 'Monthly in arrears';
  // v0.15.1 a charter is paid before it flies (the deposit and the balances above); it read 'On completion'.
  rows.push(['Payment', `${pay.basis === 'advance' ? 'In advance' : pay.basis === 'arrears' ? arrears : 'Deposit and balances before the trips'}, net ${pay.dueDays} days`]);
  // v0.27.1 the player prefers the plain cancellation line here (the v0.27 step bars are gone).
  rows.push(['If we cancel', cancelTiers(o.penalties.cancelScale)]);
  if (o.penalties.perCancelledLeg) rows.push(['Per cancelled leg', usd(o.penalties.perCancelledLeg)]);
  return (
    <>
      <KV rows={rows} />
      {/* v0.16 the deposit as a negotiation lever (ui/modals/offer/DepositPicker.tsx, lane finance). */}
      <DepositPicker g={g} o={o} value={depositPct} onChange={onDeposit ?? (() => undefined)} fixed={!onDeposit} />
    </>
  );
}

/** v0.24 also the signed contract's sheet (ContractModal). */
/** v0.28.1 typeId: the aircraft that would fly it, so each leg shows its flight time (player report). */
export function Programme({ o, typeId }: { o: Pick<ContractOffer, 'pattern'>; typeId?: string | null }) {
  const p = o.pattern;
  if (p.kind === 'base') {
    const waves = p.waves.map((w) => `${String(Math.floor(w / 60)).padStart(2, '0')}:${String(w % 60).padStart(2, '0')}`).join(', ');
    return (
      <KV rows={[
        ['Base', `${p.base} · ${AIRPORT_BY_CODE[p.base]?.city ?? ''}`],
        ['Destinations', p.dests.join(', ')],
        ['Daily waves', `${waves} local`],
        ['Programme', `≈ ${Math.round(p.targetBH)} BH / month`],
        ['Maintenance night', `every ${p.maintEvery} days`],
      ]} />
    );
  }
  const legs = [...p.legs].sort((a, b) => a.dep - b.dep);
  return (
    <div className="sc-legs">
      {legs.slice(0, 10).map((l, i) => (
        <div key={i} className="sc-leg">
          <span className="dim">{fmtDay(l.dep)}</span>
          <span className="mono">{l.flightNo}</span>
          <span className="mono">{l.from} → {l.to}{typeId && <span className="dim sc-leg-bt"> · {fmtDuration(blockMinutes(typeId, l.from, l.to), true)}</span>}</span>
          <span className="num">{fmtTime(l.dep)} UTC <span className="dim">({fmtTime(l.dep, l.from)} local)</span></span>
          <span className="dim right">{l.pax ? `${l.pax} pax` : ''}</span>
        </div>
      ))}
      {legs.length > 10 && <div className="small dim">… {legs.length - 10} more legs</div>}
    </div>
  );
}

/** Client paint request: their livery on our aircraft, the terms, and paint on/off with its price effect. */
function PaintTermsCard({ g, o, typeId, on, onToggle, fmtP }: { g: GameState; o: ContractOffer; typeId: string; on: boolean; onToggle: (v: boolean) => void; fmtP: (v: number) => string }) {
  const t = o.paint!;
  const cl = g.clients[o.clientId];
  const quote = paintQuote(o, true);
  const offPrice = askingPrice(paintQuote(o, false));
  const share = t.clientShare >= 1 ? 'They pay the paint and the repaint after' : t.clientShare > 0 ? `They pay ${Math.round(t.clientShare * 100)}% of the paint and repaint` : `We pay; the rate is ${Math.round((t.bonusPct ?? 0) * 100)}% higher for it`;
  const ours = quote.cost - quote.reimbursed;
  return (
    <div className={`sc-paint-card ${t.required ? 'required' : ''}`}>
      <div className="row gap-8 between">
        <span className="row gap-8"><Palette className="sc-ico-s accent" /><b>Their livery on our aircraft</b></span>
        <span className={`badge ${t.required ? 'warn' : 'info'}`}>{t.required ? 'Required' : 'Optional'}</span>
      </div>
      <div className="sc-paint-art">
        {cl && <AircraftArt typeId={typeId} livery={clientLivery(cl, t.kind)} code={clientCode(cl)} name={clientTitles(cl)} detail="full" />}
      </div>
      <KV rows={[
        ['Work', t.kind === 'full' ? `Full repaint · ${t.days} days in a paint shop` : `Decals on white · ${t.days} day${t.days > 1 ? 's' : ''}`],
        ['Per aircraft', `${money(t.cost)} paint + ${money(t.stripCost)} back to ours`],
        ['Who pays', `${share}${ours > 0 ? ` · our share ${money(ours)}` : ''}`],
      ]} />
      <div className="set-row sc-paint-toggle">
        <div>
          <b>Paint it in their colours</b>
          <div className="tiny dim">
            {on ? `Accept at ${fmtP(askingPrice(o))}. It flies the whole contract in their livery.`
              : t.required ? `They require it. A counter without paint: they may walk away, or cut the ${o.product.kind === 'wet' ? 'rate' : 'price'} ${Math.round(t.declinePct * 100)}% more.`
              : `Without it: ${fmtP(offPrice)} (−${Math.round(t.declinePct * 100)}%${t.bonusPct ? ` and no +${Math.round(t.bonusPct * 100)}% paint bonus` : ''}).`}
          </div>
        </div>
        <Toggle on={on} onChange={onToggle} label="Paint in client livery" />
      </div>
    </div>
  );
}

/** v0.7.4 client cabin request: the layout they want, the quick reconfiguration before the start, who pays, on/off when optional. */
function CabinTermsCard({ g, o, aircraftId, on, onToggle, fmtP }: { g: GameState; o: ContractOffer; aircraftId: string | null; on: boolean; onToggle: (v: boolean) => void; fmtP: (v: number) => string }) {
  const t = o.cabin!;
  const ac = aircraftId ? g.fleet[aircraftId] : undefined;
  // v0.28.3 any cabin with more than one class meets a two-class ask (its own layout then stands).
  const has = !!ac && layoutMeets(ac.cabin.layout, [t.layout]);
  const target = ac ? (has ? ac.cabin : cabinTarget(ac.typeId, t.layout)) : null;
  const q = ac ? cabinQuote(t, ac.typeId, ac.cabin.layout) : null;
  const ours = q ? q.cost + q.back - q.reimbursed : 0;
  const offPrice = askingPrice({ product: termsProduct(o, { cabin: false }) });
  const words = t.layout === 'two-class' ? 'Business and economy (two-class)' : t.layout === 'all-economy' ? 'All economy' : t.layout;
  return (
    <div className={`sc-paint-card ${t.required ? 'required' : ''}`}>
      <div className="row gap-8 between">
        <span className="row gap-8"><Sofa className="sc-ico-s accent" /><b><Term id="clientCabin">Their cabin</Term> for the contract</b></span>
        <span className={`badge ${t.required ? 'warn' : 'info'}`}>{t.required ? 'Required' : 'Optional'}</span>
      </div>
      <KV rows={[
        ['Cabin', `${words}${target ? ` · ${target.label}` : ''}${ac ? (has || (target && ac.cabin.label === target.label) ? ` · ${ac.reg} already has it` : ` · ${ac.reg} is ${ac.cabin.label} now`) : ''}`],
        ['Work', q && q.days ? `Quick reconfiguration · ${q.days * 24} h in our hangar before the start${t.revert ? '; put back after' : ''}` : q ? 'Nothing to change' : `Quick reconfiguration · about ${t.days * 24} h`],
        ['Who pays', `${t.clientShare >= 1 ? 'They pay all of it' : 'They pay half'}${t.revert ? ' (also putting it back)' : ''}${q && q.cost ? ` · ${money(q.cost + q.back)}${ours > 0 ? `, our share ${money(ours)}` : ''}` : ''}`],
      ]} />
      {!t.required && (
        <div className="set-row sc-paint-toggle">
          <div>
            <b>Fit their cabin</b>
            <div className="tiny dim">{on ? `Accept at ${fmtP(askingPrice(o))}.` : `Without it: ${fmtP(offPrice)} (−${Math.round(t.declinePct * 100)}%).`}</div>
          </div>
          <Toggle on={on} onChange={onToggle} label="Fit the client's cabin" />
        </div>
      )}
    </div>
  );
}

/** v0.10 the chosen aircraft's cabin crew minimum and crew seats, in one line (crew beyond the seats take passenger seats). */
function crewSeatsNote(g: GameState, aircraftId: string | null, req: number): string | undefined {
  const ac = aircraftId ? g.fleet[aircraftId] : undefined;
  if (!ac) return undefined;
  const min = cabinMinimum(ac.typeId, ac.cabin.total), seats = cabinCrewSeats(ac.typeId);
  const over = min + req - seats;
  return `${ac.reg}: ${min} cabin crew minimum for ${ac.cabin.total} seats, ${seats} crew seats${over > 0 ? `; ${over} crew in passenger seats` : ''}.`;
}

/** v0.6: extra crew for this contract (default: the aircraft's or the company's) and the client's paid option. */
function ExtraCrewCard({ o, x, onChange, fmtP, asking, max, seatsNote }: { o: ContractOffer; x: CrewExtra; onChange: (x: CrewExtra) => void; fmtP: (v: number) => string; asking: number; max: number; seatsNote?: string }) {
  const req = o.requirements.extraCabin;
  const paid = o.requirements.extraCabinPaid;
  const on = !!paid && x.cabin >= paid.n;
  return (
    <div className={`sc-extra-card ${on ? 'paid' : ''}`}>
      <div className="row between gap-8">
        <span className="col"><b className="row gap-6" style={{ alignItems: 'center' }}>Extra cabin crew <Help title="Extra crew">{EXTRA_CREW_NOTE.map((t) => <p key={t}>{t}</p>)}</Help></b>{(req || seatsNote) ? <span className="tiny dim">{[req ? `The client requires +${req}.` : '', seatsNote ?? ''].filter(Boolean).join(' ')}</span> : null}</span>
        <Stepper value={x.cabin} min={req} max={Math.max(req, max, paid && x.cabin >= paid.n ? x.cabin : 0)} onChange={(v) => onChange({ cabin: v, pilot: x.pilot })} format={(v) => `+${v}`} />
      </div>
      <div className="row between gap-8">
        <b className="small">Spare pilot</b>
        <Toggle on={!!x.pilot} onChange={(v) => onChange({ cabin: x.cabin, pilot: v ? 1 : 0 })} label="Spare pilot" />
      </div>
      {paid && (
        <div className="row between gap-8 sc-extra-paid">
          <span className="col">
            <b className="small">Fly +{paid.n} cabin crew · client pays +{pctLabel(paid.pct)} (+{o.product.kind === 'wet' ? `${fmtP(Math.round(asking * paid.pct))}` : money(asking * paid.pct)})</b>
            {/* v0.9 §V: off, the bold line, the offer text and its chip already give the rate. */}
            {on && <span className="tiny dim">{`Accept at ${fmtP(asking * (1 + paid.pct))}. The contract keeps at least ${paid.n} extra cabin crew.`}</span>}
          </span>
          <Toggle on={on} onChange={(v) => onChange({ cabin: v ? Math.max(x.cabin, paid.n) : Math.max(req, Math.min(x.cabin, paid.n - 1)), pilot: x.pilot })} label="Client-paid extra cabin crew" />
        </div>
      )}
    </div>
  );
}

function posLine(r: FeasibilityReport): string {
  const legs = r.positionIn;
  if (!legs.length) return 'On site, no positioning';
  const min = legs.reduce((s, l) => s + l.sta - l.std, 0);
  return `+${fmtDuration(min, true)} positioning from ${legs[0].from}${legs.length > 1 ? ` (${legs.length - 1} stop)` : ''}`;
}

/** v0.16.4 the aircraft left off the picker, and why: 'Not offered: CS-TTL (A330-200). The client wants a narrowbody.' */
function misfitLine(g: GameState, rs: FeasibilityReport[], client?: string): string {
  const regs = rs.map((r) => (g.fleet[r.aircraftId] ? `${g.fleet[r.aircraftId].reg} (${typeOf(g.fleet[r.aircraftId].typeId).name})` : r.aircraftId));
  const why = [...new Set(rs.map((r) => r.checks.find((c) => c.level === 'no' && (c.id === 'body' || c.id === 'family'))?.label.split(';')[0].replace(/^The client/, client ?? 'The client')).filter(Boolean))];
  return `Not offered: ${regs.join(', ')}. ${why.join('. ')}.`;
}

function AircraftRow({ g, r, on, onPick, billBH, lift = 1, offerId, long, portal, shift, onShift }: { g: GameState; r: FeasibilityReport; on: boolean; onPick: () => void; billBH: number; lift?: number; offerId: string; long: boolean; portal?: ReactNode; shift?: number | null; onShift?: () => void }) {
  const ac = g.fleet[r.aircraftId];
  if (!ac) return null;
  // v0.6: the client-paid extra crew lifts the price (as on the Accept button); the extra crew's cost is already in estCost.
  const revenue = r.estRevenue * lift;
  const margin = r.estMargin + revenue - r.estRevenue;
  const profit = r.estProfit !== undefined ? r.estProfit + revenue - r.estRevenue : undefined;
  const crew = offerCrewLine(r, g.offers[offerId]?.product.kind === 'dry');
  // An aircraft that can't take the job leads with why (e.g. busy on another contract), not a positioning plan.
  // v0.18 the most important reason first (contracts/blockers.ts): an approval or the wrong aircraft before busy days.
  const block = r.level === 'no' ? topBlocker(r) ?? undefined : undefined;
  // v0.7.3 §2.6 item 6: the rest line on every aircraft of a long job (✓ / needs a 4th pilot / needs a refit), and on
  // any job where it is not simply OK.
  const rest = r.checks.find((c) => c.id === 'rest');
  // Round 4 (§V): not repeated in the row head while the open row shows the same check.
  const restShown = rest && rest !== block && !on && (long || rest.level !== 'ok') ? rest : undefined;
  // v0.9 §V a route this type can't fly has no runway or ETOPS verdict ('Runways fine (shortest 9,999 m)', 'No ETOPS needed'): hide them.
  const unflyable = r.checks.some((c) => (c.level === 'no' && (c.id === 'range' || c.id === 'runway')) || (c.id === 'runway' && /\b9,999 m\b/.test(c.label)));
  const openRest = (c: FeasibilityReport['checks'][number]) => store.openModal({ kind: 'refit', aircraftId: r.aircraftId, offerId, section: 'rest', restOption: c.action?.kind === 'restRefit' ? c.action.option : undefined });
  return (
    <div className={`sc-feas ${on ? 'on' : ''} ${r.level}`}>
      <button className="sc-feas-head" onClick={onPick} aria-expanded={on}>
        <Dot tone={LEVEL_TONE[r.level]} />
        <span className="col gap-4 grow">
          <span className="row gap-8"><b className="mono">{ac.reg}</b><span className="small muted">{typeOf(ac.typeId).short} · {ac.cabin.label}</span></span>
          {block ? <span className="small bad ellipsis">{block.label}</span> : <span className="small muted ellipsis">{posLine(r)}</span>}
          {/* Round 4 (§V): a blocked aircraft leads with its blocker; its crew line ('not checked') says nothing more. */}
          {!block && <span className={`small ${crew.tone}`}>{crew.text}</span>}
          {restShown && <span className={`small of-rest ${LEVEL_TONE[restShown.level]}`}><BedDouble />{restShown.label}</span>}
        </span>
        <span className="right">
          <b className={`num ${block ? 'dim' : margin >= 0 ? 'good' : 'bad'}`}>{money(margin)}</b>
          <span className="tiny dim">margin</span>
        </span>
      </button>
      {/* v0.28.2 (player, Sal wet lease) it misses only on timing and a few days' move makes it fit: ask for new dates. */}
      {shift && onShift && (
        <button className="of-shift" onClick={onShift} title="Ask the client to move the job so this aircraft fits">
          <CalendarRange /><span className="grow">Fits if moved {Math.abs(shift)} day{Math.abs(shift) === 1 ? '' : 's'} {shift > 0 ? 'later' : 'earlier'}</span><b>Negotiate</b><ChevronRight />
        </button>
      )}
      {portal}
      {on && (
        <div className="sc-feas-checks">
          {/* v0.27.1 the player prefers every check as a plain line with its red / amber / green dot (no icon chips here). */}
          {sortChecks(r.checks, r).filter((c) => !(unflyable && c.level === 'ok' && (c.id === 'runway' || (c.id === 'etops' && c.label === 'No ETOPS needed')))).map((c, i) => (
            <div key={`${c.id}-${i}`} className="sc-check">
              <Dot tone={LEVEL_TONE[c.level]} />
              <span className="grow"><span>{SLIP_RE.test(c.label) ? <Term id="slipCrew">{c.label}</Term> : c.label}</span>{/* v0.26 review (REVIEW-ui 6): a long explanation sits behind '?'; a short note stays on the line. */}{c.detail && (c.detail.length > 70 ? <> <Help title={c.label}>{c.detail}</Help></> : <span className="small muted"> · {c.detail}</span>)}</span>
              {/* v0.13.1 (player) no Sub-lease buttons on the Busy line: the timeline above and WHAT YOU CAN DO offer them. */}
              {c.action?.kind === 'refit' && <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'refit', aircraftId: r.aircraftId, layout: c.action!.layout, offerId })}>Plan refit…</button>}
              {/* v0.7.3 §2.9: the cheapest crew rest refit that makes the job legal; the seats check offers the section too. */}
              {c.action?.kind === 'restRefit' && <button className="btn btn-sm" onClick={() => openRest(c)}>Plan a refit…</button>}
              {/* v0.14.1 a check due before or inside the job: book it here. */}
              {c.id === 'maintenance' && c.level !== 'ok' && <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'check', aircraftId: r.aircraftId, checkKind: /C-check/.test(c.label) ? 'C' : 'A' })}>{/C-check/.test(c.label) ? 'Plan C-check…' : 'Book A-check…'}</button>}
              {!c.action && c.level !== 'ok' && (c.id === 'restSeats' || c.id === 'rest') && restRefitOptions(g, r.aircraftId).some((x) => x.ok) && <button className="btn btn-sm" onClick={() => openRest(c)}>Crew rest refits…</button>}
            </div>
          ))}
          {r.techStops.length > 0 && <div className="small muted">Fuel stops: {r.techStops.join(', ')}</div>}
          {/* v0.18 the aircraft's spec sheet (ui/specs). */}
          <div className="row"><SpecsLink subject={{ kind: 'aircraft', id: r.aircraftId }} label={`${ac.reg} specs`} /></div>
          <MoneyBar revenue={revenue} costs={r.estCost} bh={r.estBH} note={(lift > 1 || r.estBH - billBH > 0.5) && <> <Help title="Revenue and block hours">{lift > 1 && <p>Revenue includes the client-paid extra crew: +{money(revenue - r.estRevenue)}.</p>}{r.estBH - billBH > 0.5 && <p>{Math.round(r.estBH)} BH flown, {Math.round(r.estBH - billBH)} of them positioning and empty legs.</p>}</Help></>} />
          {/* v0.25 fully loaded: the margin above leaves out the lease and the crew's pay (paid anyway). */}
          {r.estProfit !== undefined && <div className="small row gap-6" style={{ alignItems: 'center' }}><span className={profit! >= 0 ? '' : 'bad-t'}>Profit after lease and crew about {money(profit!)}</span><MarginHelp /></div>}
          {/* Round 4 (§V): the crew check line above already says the shortage; no footer repeats it. */}
        </div>
      )}
    </div>
  );
}

/**
 * v0.12 'Sub-lease N trips…' for the trips of this aircraft in the way of the job that another operator can fly
 * (one button per contract: one hand-over each). Nothing when none can be handed over.
 */
function SubleaseButtons({ g, r, offerId, long }: { g: GameState; r: FeasibilityReport; offerId: string; long?: boolean }) {
  const groups = subleaseGroups(clashTrips(g, r)).slice(0, 3);
  if (!groups.length) return null;
  const reg = g.fleet[r.aircraftId]?.reg ?? '';
  return (
    <>
      {groups.map((x) => (
        <button key={x.contractId} className="btn btn-sm v12-sublease" title="Another operator flies it for us; the client still pays us (a sub-charter)" onClick={() => askSublease(offerId, x.contractId, x.flightIds)}>
          <Handshake /> {long ? `Sub-lease ${reg}'s ${x.trips.length > 1 ? `${x.trips.length} clashing trips` : 'clashing trip'}${groups.length > 1 ? ` (${g.contracts[x.contractId]?.title ?? ''})` : ''}…` : `Sub-lease ${x.trips.length > 1 ? `${x.trips.length} trips` : 'the trip'}…`}
        </button>
      ))}
    </>
  );
}

// ---------- v0.8 blocks (UPDATE-0.8.md §1.8, §2, §3.3, §6.4, §7.2) ----------

/** The client block: level pill, the perks that apply to this offer, the way to the next level; Unhappy: the card. */
function ClientBlock({ g, o }: { g: GameState; o: ContractOffer }) {
  const line = offerClientLine(g, o.id);
  const cl = g.clients[o.clientId];
  if (!line || !cl) return null;
  const card = line.level === 'unhappy' ? problemFor(g, { kind: 'clientUnhappy', ref: { kind: 'client', id: cl.id } }) : null;
  return (
    <div className="v8-box v8-client-block">
      <div className="row gap-8 between">
        <span className="row gap-8" style={{ minWidth: 0 }}><Users className="sc-ico-s accent" /><b className="ellipsis">{cl.name}</b><LevelPill level={line.level} /></span>
        <button className="btn btn-ghost btn-sm" onClick={() => store.openModal({ kind: 'client', clientId: cl.id })}>Client <ChevronRight /></button>
      </div>
      {line.lines.length > 0 && <ul className="v8-lines">{line.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
      <div className="small dim">{line.progress}</div>
      <PrestigeLines g={g} o={o} />
      {card && <ProblemCardView card={card} g={g} hideActions />}
    </div>
  );
}

/** v0.16 the client's prestige level: its rate part, a stretch note and what a national carrier or a major checks. */
function PrestigeLines({ g, o }: { g: GameState; o: ContractOffer }) {
  const p = offerPrestigeLines(g, o.id);
  if (!p) return null;
  return (
    <div className="col gap-4 small">
      <div className="row gap-8 wrap">
        <span className="pr-pill"><ClientStars n={p.stars} size={11} /> {p.name}</span>
        {p.stretch && <span className="badge pr-stretch">Stretch offer: a taste of what's to come</span>}
        {o.reach && <span className="badge pr-stretch">Out of reach today: a taste of progression</span>}
        {p.pay && <span className="muted">{p.pay}</span>}
      </div>
      {p.checks.length > 0 && (
        <>
          <div className="dim">They check before they sign:</div>
          <ul className="pr-checks">{p.checks.map((c) => <li key={c.line}><span className={c.ok ? 'ok' : 'no'}>{c.ok ? '✓' : '✗'}</span><span>{c.line}</span></li>)}</ul>
        </>
      )}
    </div>
  );
}

/** 'Avion Express (Low fares) is also quoting; they usually decide fast.' Never the exact time. */
function CompetitionLine({ g, o }: { g: GameState; o: ContractOffer }) {
  const c = offerCompetition(g, o.id);
  if (!c.text) return null;
  const tone = o.firstRefusal ? 'good' : c.level === 'strong' ? 'warn' : 'muted';
  return (
    <div className={`v8-comp small ${tone}`}>
      <Swords className="sc-ico-s" /><span className="grow">{c.text}</span>
      {c.rivalId && <button className="btn btn-ghost btn-sm" onClick={() => store.openModal({ kind: 'rival', rivalId: c.rivalId! })}>Rival <ChevronRight /></button>}
    </div>
  );
}

/** Deportation: the moral panel (well paid; crews and reputation pay too). No extra confirm. */
function MoralPanel({ o }: { o: ContractOffer }) {
  const hit = deportationCleanHit(o);
  const D = BAL.v08.deport;
  return (
    <div className="v8-panel v8-moral">
      <div className="row gap-8"><Scale className="sc-ico-s warn" /><b>A moral choice</b></div>
      <ul className="v8-lines">
        <li>Well paid: +{Math.round(BAL.premium.deportation * 100)} %.</li>
        <li>Crews dislike it: morale −{Math.abs(D.morale)} for everyone who flies it; crew under {D.refuseBelow} morale refuse.</li>
        <li>The press may notice: clean −{Math.abs(D.cleanPerLeg)} a flight (this one: about −{Math.abs(hit)}).</li>
        <li>Clients who care (sports clubs, corporate and aid clients) will call less while clean is under 60.</li>
      </ul>
    </div>
  );
}

/** Hajj: the two phases (the gap around the Day of Arafah is free) and the empty legs. */
function HajjPanel({ o }: { o: ContractOffer }) {
  const t = o.terms ?? [];
  const legs = o.pattern.kind === 'legs' ? o.pattern.legs : [];
  const empty = legs.filter((l) => !l.pax).length;
  return (
    <div className="v8-panel">
      <b>Hajj airlift</b>
      {t.length >= 2 && <div className="small">In: {fmtDayRange(t[0][0], t[0][1])} · home: {fmtDayRange(t[1][0], t[1][1])}. The days around the <Term id="arafah">Day of Arafah</Term> are free.</div>}
      <div className="small muted">{empty ? `${empty} of ${legs.length} legs fly empty` : 'Every other leg flies empty'}; the client pays those hours too. Max-seat cabin, no alcohol on board.</div>
    </div>
  );
}

/** Dry lease: ferry out · lease · ferry back (static), the money, their hours on our airframe, and the card. */
function DryPanel({ g, o, aircraftId }: { g: GameState; o: ContractOffer; aircraftId?: string }) {
  const m = dryMoney(o);
  if (!m || !o.dry) return null;
  const card = problemFor(g, { kind: 'dryLeaseInfo', ref: { kind: 'offer', id: o.id } });
  const site = AIRPORT_BY_CODE[o.dry.site]?.city ?? o.dry.site;
  return (
    <div className="v8-panel">
      <b>Dry lease: aircraft only</b>
      <div className="v8-dry-line" role="img" aria-label="Ferry out, lease, ferry back">
        <span className="v8-dry-seg ferry">Ferry out</span>
        <span className="v8-dry-seg lease">{m.months} months at {site}</span>
        <span className="v8-dry-seg ferry">Ferry back</span>
      </div>
      <div className="row between tiny dim"><span>{fmtDay(o.start)}</span><span>{fmtDay(o.end)}</span></div>
      <KV rows={[
        ['Rent', `${money(m.rent / m.months)} × ${m.months} months = ${money(m.rent)}`],
        ['Reserves', `${usd((o.product as { reservesPerFH: number }).reservesPerFH)} per FH × about ${m.fh.toLocaleString('en-US')} FH = ${money(m.reserves)}`],
        ['Deposit', `${money(m.deposit)} in at signing, back at the return less any damage`],
        ...(m.consent ? [['Lessor consent', `${money(m.consent)} at signing (sub-lease)`] as [string, string]] : []),
        ['Their hours', `About ${m.fh.toLocaleString('en-US')} FH on our airframe; line and A-checks are theirs, the C-check stays ours`],
        ...(o.dry.paint ? [['Paint', `In their colours (${o.dry.paint === 'full' ? 'full repaint' : 'decals'}), at their cost`] as [string, string]] : []),
      ]} />
      <div className="small muted">Our pilots fly the delivery and the return ferries (we pay that fuel); no crew from us during the lease.</div>
      {aircraftId && g.fleet[aircraftId] && <div className="row"><SpecsLink subject={{ kind: 'aircraft', id: aircraftId }} label={`${g.fleet[aircraftId].reg} specs`} /></div>}
      {card && <ProblemCardView card={card} g={g} hideActions />}
    </div>
  );
}

/** Mixed crew: one square per cabin seat (ours with roles, theirs grey), the sentence and the flavour. */
function MixedPanel({ g, o, aircraftId }: { g: GameState; o: ContractOffer; aircraftId?: string }) {
  const ac = aircraftId ? g.fleet[aircraftId] : undefined;
  const cc0 = o.requirements.clientCabin;
  const cc = cc0 && ac ? scaleClientCabin(cc0, cabinCount(ac.typeId, ac.cabin.total)) : cc0;
  const text = mixedCrewText(g, o.id, aircraftId);
  if (!cc || !text) return null;
  const name = g.clients[o.clientId]?.name ?? 'Client';
  return (
    <div className="v8-panel">
      <b>Mixed cabin crew</b>
      <SeatStrip ours={ourCabin(cc)} theirs={cc.leads ? ['PUR', ...Array.from({ length: cc.n - 1 }, () => 'CC' as const)] : Array.from({ length: cc.n }, () => 'CC' as const)} client={name} />
      <div className="small">{text}</div>
      {mixedCrewFlavour(g, o.id).map((l) => <div key={l} className="small dim">{l}</div>)}
    </div>
  );
}

/**
 * v0.12.1 a world tour: the route on a world map, the stops with their nights, the days away, the one crew that flies
 * it (on the chosen aircraft) and the cabin it needs, with what its business seats add to the price.
 */
function TourPanel({ g, o, aircraftId }: { g: GameState; o: ContractOffer; aircraftId?: string }) {
  if (o.pattern.kind !== 'legs') return null;
  const legs = [...o.pattern.legs].sort((a, b) => a.dep - b.dep);
  const stops = tourStops(legs);
  const gw = legs[0]?.from ?? '';
  const days = Math.round((o.end - o.start) / DAY);
  const ac = aircraftId ? g.fleet[aircraftId] : undefined;
  const crew = aircraftId ? tourCrew(g, o.id, aircraftId) : null;
  const biz = ac ? tourBizPct(o.archetype, ac.cabin.j) : 0;
  const city = (c: string) => AIRPORT_BY_CODE[c]?.city ?? c;
  const home = legs[legs.length - 1];
  return (
    <div className="v8-panel tour-panel">
      <b>Around the world in {days} days</b>
      <TourMap gateway={gw} stops={stops} />
      <div className="row gap-4 wrap tour-stops">
        {stops.map((x) => <span key={x.code} className="chip sc-chip">{tourSight(x.code)} · {x.nights} night{x.nights === 1 ? '' : 's'}</span>)}
      </div>
      <KV rows={[
        ['Route', `From ${city(gw)} ${fmtDay(legs[0].dep)}, ${stops.length} stops, home ${fmtDay(home.dep)}`],
        ['Crew', crew ? `One crew all the way: ${crew.pilots} pilots and ${crew.cabin} cabin crew (${crew.extra} extra for the service)` : `One crew all the way: augmented, ${o.requirements.extraCabin} extra cabin crew for the service`],
        ['Cabin', `Any widebody with business seats${ac ? `: ${ac.reg} has ${ac.cabin.j} J${biz ? `, +${Math.round(biz * 100)} % on the price` : ''}` : ''}`],
        ['Stops', 'Hotels at every stop; the days ashore are the crew’s rest'],
      ]} />
    </div>
  );
}

/** Whether the offer has an archetype panel (its 'mission' line is then in the panel's words). */
const hasPanel = (o: ContractOffer) => o.product.kind === 'dry' || o.archetype === 'deportation' || o.archetype === 'hajj' || o.archetype === 'worldTour' || !!o.requirements.clientCabin?.n;

/** The archetype panel that applies (a mixed cabin can come on top of a Hajj airlift). */
function ArchPanel({ g, o, aircraftId }: { g: GameState; o: ContractOffer; aircraftId?: string }) {
  if (o.product.kind === 'dry') return <DryPanel g={g} o={o} aircraftId={aircraftId} />;
  if (o.archetype === 'worldTour') return <TourPanel g={g} o={o} aircraftId={aircraftId} />;
  if (o.archetype === 'deportation') return <MoralPanel o={o} />;
  const mixed = o.requirements.clientCabin?.n ? <MixedPanel g={g} o={o} aircraftId={aircraftId} /> : null;
  if (o.archetype === 'hajj') return <>{<HajjPanel o={o} />}{mixed}</>;
  return mixed;
}

/** v0.5.2 counter state in the footer: pending (clock paused, reply time), refused, met halfway or accepted. */
function CounterStatus({ g, o, cv, fmtP }: { g: GameState; o: ContractOffer; cv: CounterView; fmtP: (v: number) => string }) {
  const client = g.clients[o.clientId]?.name ?? 'The client';
  const when = (t: number) => `${fmtDay(t)} ${fmtTime(t)} UTC`;
  const by = `Accept by ${when(o.expires)}${cv.again ? ', counter again' : ''} or let it go.`;
  const [head, sub, tone] =
    cv.state === 'pending'
      ? [`${cv.round > 1 ? `Round ${cv.round}` : 'Counter'} ${fmtP(cv.price)} sent`, `${client} replies by ${when(cv.replyBy ?? g.now)}. The offer's clock is paused until then.`, 'accent']
      : cv.state === 'halfway'
        ? [`${client} met us partway: ${fmtP(cv.asking)}`, `We asked ${fmtP(cv.price)}. ${by}`, 'warn']
        : cv.state === 'condition'
          ? [`${client}: yes, with a condition`, `${fmtP(cv.asking)} on their terms. ${by}`, 'warn']
          : cv.state === 'threat'
            ? [`${client}: ${fmtP(cv.asking)} or ${o.counter?.threat ?? 'a rival'} gets it`, `Match it by ${when(o.expires)} or let it go: a counter now is a no.`, 'bad']
            : cv.state === 'refused'
              ? [`Counter ${fmtP(cv.price)} refused`, `${fmtP(cv.asking)} stands until ${when(o.expires)}.${cv.again ? ' Asking as much again risks a walk-away.' : ''}`, 'muted']
              : cv.state === 'walked'
                ? [`${client} walked away`, 'They took another operator.', 'bad']
                : [`Counter ${fmtP(cv.price)} accepted`, 'The contract is signed.', 'good'];
  return (
    <span className={`col sc-counter-state ${cv.state}`}>
      <b className={`small ${tone}`}>{head}</b>
      <span className="tiny muted">{sub}</span>
    </span>
  );
}

/** The blurb without the paint and cabin lines (they have their own cards). */
const blurbOf = (o: ContractOffer) => {
  let b = o.blurb;
  if (o.paint) b = b.replace(paintTermsText(o.paint), '');
  // Only the cabin sentence (cabinTermsText: one sentence, no inner full stop); later lines stay.
  if (o.cabin) b = b.replace(/ They want (an all-economy|a two-class|a three-class|a four-class|a VIP) cabin[^.]*\./, '');
  return b.trim();
};

const SLIP_RE = /^Crew change at /;

/** v0.25 what the margin leaves out, behind a '?'. */
function MarginHelp() {
  return (
    <Help title="Margin and profit">
      <p>The margin is what the job earns over its own costs: fuel, airport fees, maintenance, catering, crew travel, hotels and per diem.</p>
      <p>The aircraft lease and the crew's salaries are paid whether it flies or not, so the margin leaves them out. The profit takes them off for the days the job ties the aircraft up.</p>
    </Help>
  );
}

/**
 * v0.9 §5.5 the commercial analyst's block (hired and on): score, verdict lines and 'Use $1.24M', which sets the counter
 * to the nearest step at or above the suggestion.
 */
function AnalystBlock({ g, offerId, fmtP, steps, lift, onUse }: { g: GameState; offerId: string; fmtP: (v: number) => string; steps: number[]; lift: number; onUse?: (step: number) => void }) {
  const hour = Math.floor(g.now / 60);
  const av = useMemo(() => analystView(g, offerId), [g, offerId, hour]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!av) return null;
  const k = av.counter !== null ? steps.findIndex((x) => x >= av.counter! - 1) : -1;
  const step = av.counter === null || av.verdict !== 'counter' ? null : (k < 0 ? steps.length : k + 1);
  const tone = av.verdict === 'pass' ? 'bad' : av.verdict === 'take' ? 'good' : av.verdict === 'busy' ? 'off' : 'warn';
  // The verdict names the price the button fills (snapped to a counter step, paid cabin included).
  const use = step !== null ? fmtP(steps[step - 1] * lift) : null;
  const lines = use ? av.lines.map((l, i) => (i ? l : l.replace(/^Counter at [^:]+:/, `Counter at ${use}:`))) : av.lines;
  return (
    <div className="v8-box v9-analyst">
      <div className="row gap-8">
        <LineChart className="sc-ico-s accent" />
        <b className="grow">Analyst · {av.name}</b>
        <span className={`v9-score ${tone}`}>{av.verdict === 'busy' ? '—' : av.score}</span>
      </div>
      {lines.map((l, i) => <span key={i} className={`small ${i ? 'muted' : ''}`}>{l}</span>)}
      {av.profit !== undefined && <span className="small muted row gap-6" style={{ alignItems: 'center' }}>Profit after lease and crew about {money(av.profit)}<MarginHelp /></span>}
      {step !== null && onUse && <button className="btn btn-sm v9-use" onClick={() => onUse(step)}>Use {use}</button>}
    </div>
  );
}

export function OfferModal({ offerId, neg }: { offerId: string; neg?: boolean }) {
  const g = useGame();
  const o = g.offers[offerId];
  const rev = flightsRev(g);
  const [paintOn, setPaintOn] = useState(true);
  const [cabinOn, setCabinOn] = useState(true);
  const [extra, setExtra] = useState<CrewExtra | null>(null);
  // v0.16 the deposit asked on a charter (null: the offer's own); fixed once a counter carried one.
  const [deposit, setDeposit] = useState<number | null>(null);
  // v0.12.1 met halfway: the price holds for the terms we countered with (paint, cabin), so those are fixed.
  // v0.26 any client proposal on the table (partway, a condition, a rival's deadline), and every round after the first.
  const met = o?.counter && o.status === 'open' && (o.counter.result === 'halfway' || o.counter.table) ? o.counter : null;
  // v0.26 the negotiation sheet: open, and the terms we trade besides the price.
  // v0.26 round 2 (UI review #11) 'Counter again' in the reply pop-up opens the dialog with the sheet open.
  const [negOpen, setNegOpen] = useState(!!neg);
  const negRef = useRef<HTMLDivElement>(null);
  const [terms, setTerms] = useState<NegTerms>({});
  const paint = !!o?.paint && (met ? met.paint !== false : paintOn);
  const cabin = !!o?.cabin && (met ? met.cabin !== false || o.cabin.required : cabinOn || o.cabin.required);
  const reports = useMemo(() => (o ? feasibilityAll(g, o.id, { paint, cabin, crewExtra: extra ?? undefined }) : []), [g, o, rev, g.now, paint, cabin, extra]); // eslint-disable-line react-hooks/exhaustive-deps
  // Paint off on a required offer: only a counter is possible, so its 'paint' row does not block the pick.
  const blocked = (r: FeasibilityReport) => r.checks.some((c) => c.level === 'no' && !(c.id === 'paint' && !paint));
  // v0.16.4 (Luxair, player report) only the aircraft the client would take are offered: a type it did not ask for
  // (an A330 for an A320-size base, a 737 where it wants the A320 family) is one quiet line under the list instead.
  const shown = reports.filter((r) => !typeMisfit(r));
  const notShown = reports.filter(typeMisfit);
  // v0.18 none can take it: the one closest to it (busy before needs work before impossible; contracts/blockers.ts).
  const best = shown.find((r) => !blocked(r)) ?? bestByRank(shown) ?? shown[0];
  // v0.28.2 the aircraft that miss only on timing: the smallest move of the dates that makes each fit (null: none).
  const movable = !!o && (o.status === 'open') && !o.counter && !!shiftRange(g, o);
  const shiftFits = useMemo(() => {
    const out: Record<string, number | null> = {};
    if (!o || !movable) return out;
    for (const r of shown) if (blocked(r)) out[r.aircraftId] = fitShift(g, o.id, r.aircraftId, { paint, cabin }, r);
    return out;
  }, [reports, movable]); // eslint-disable-line react-hooks/exhaustive-deps
  const [pick, setPick] = useState<string | null>(null);
  const [step, setStep] = useState(2);
  // v0.19 what to do with our scheduled rotations on the chosen aircraft (empty: the engine takes the cheapest).
  const [routeChoices, setRouteChoices] = useState<Record<string, RouteChoice>>({});
  // v0.8: opened = seen (a rival win is then announced in the Inbox).
  useEffect(() => {
    if (store.game?.offers[offerId] && !store.game.offers[offerId].seen) store.update((gg) => markOfferSeen(gg, offerId));
  }, [offerId]);
  // v0.26 round 2 (UI review #2) the sheet opens in view: on a phone or an iPad it sat a screen below the fold.
  useEffect(() => {
    if (!negOpen) return;
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const t = setTimeout(() => negRef.current?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' }), 30);
    return () => clearTimeout(t);
  }, [negOpen]);
  if (!o) return null;
  const sel = shown.find((r) => r.aircraftId === (pick ?? best?.aircraftId));
  const cl = g.clients[o.clientId];
  const live = o.status === 'open' || o.status === 'countered';
  const countered = o.status === 'countered';
  const cv = counterView(g, o.id);
  const asking = askingPrice(!met && ((o.paint && !paint) || (o.cabin && !cabin)) ? { product: termsProduct(o, { paint, cabin }) } : o);
  const mustPaint = !!o.paint?.required && !paint;
  const steps = counterSteps(asking, o.product.kind === 'wet');
  // v0.26 round 2 (UI review #12) one price format in the whole dialog: the sheet, the footer and the status line.
  const fmtP = negFmt(o, (v: number) => (o.product.kind === 'wet' ? `${usd(v)}/BH` : o.product.kind === 'dry' ? `${money(v)}/month` : money(v, 2)));
  // v0.6: extra crew for this contract; the client's paid option raises the price when met (applied at signing).
  const crewed = o.product.kind !== 'dry';
  const x = extra ?? offerExtra(g, sel?.aircraftId ?? null, o.requirements);
  const paid = o.requirements.extraCabinPaid;
  // v0.12.1 a world tour's business-seat bonus on the chosen aircraft (applied at signing, as the paid crew's lift).
  const bizLift = 1 + tourBizPct(o.archetype, sel && g.fleet[sel.aircraftId] ? g.fleet[sel.aircraftId].cabin.j : 0);
  const lift = (crewed && paid && x.cabin >= paid.n ? 1 + paid.pct : 1) * bizLift;
  const opts = { paint, cabin, crewExtra: crewed ? x : undefined, ...(o.product.kind === 'charter' && !o.counter ? { depositPct: deposit ?? depositNorm(g, o.clientId) } : {}) };
  // v0.14.1 a won tender is signed at our bid: no counter.
  const tenderWon = isTenderOffer(g, o.id);
  // v0.15 a scenario's market rules (an offer of another kind of work that reached the desk anyway).
  const scenLock = offerLock(g, o);
  // v0.26 every round's steps are on the round-one asking price; a later round asks more than their offer.
  const negBase = o.counter?.base ?? asking;
  const again = !!cv?.again && live && !countered && !tenderWon && !scenLock;
  const negStep = again ? Math.max(step, negMinStep(o, negBase)) : step;
  const price = negPrice(o, negBase, negStep);
  const selShift = sel ? shiftFits[sel.aircraftId] ?? null : null;
  const canCounter = (live && !countered && !o.counter && !tenderWon && !!sel && (!blocked(sel) || selShift !== null) && !scenLock) || again;
  const sheet = negOpen && canCounter;
  const canAccept = live && !countered && !!sel && !blocked(sel) && !mustPaint && !scenLock;
  // v0.18 the verdict (contracts/blockers.ts): the chosen aircraft's most important reason, the rest folded beneath;
  // with none of ours the kind the client asked for, the reason on the ones left off.
  const verdict = live ? offerVerdict(g, shown.length ? shown : reports, sel?.aircraftId ?? null) : null;
  // v0.20.1 (bmwbb036sdk6l) the trips in the way handed over or moved: does the job then fit? Only then the buttons.
  const freeUp = verdict?.rank === 2 ? freeUpOf(g, o.id, verdict.report, opts) : null;
  const busyFix = verdict?.rank === 2 && freeUp?.fits && subleaseGroups(clashTrips(g, verdict.report)).length ? <SubleaseButtons g={g} r={verdict.report} offerId={o.id} long /> : null;
  // v0.7.3 §2.9: what a long job needs ('Longest day 15:40 · needs 3 pilots + bunks, or 4 pilots + business seats').
  const restLine = offerRestLine(g, o.id);

  const accept = () => {
    if (!sel) return;
    const rc = Object.keys(routeChoices).length ? { routeChoices } : {};
    const res = store.act((gg) => acceptOffer(gg, o.id, [sel.aircraftId], { ...opts, ...rc } as typeof opts));
    if (res.ok) {
      store.closeModal();
      if (store.nav.tab === 'contracts' && res.data) store.navigate('contracts', { view: 'active', sel: { kind: 'contract', id: res.data.contractId } });
    }
  };
  const counter = () => {
    const ids = again ? o.counter?.aircraftIds ?? [] : sel ? [sel.aircraftId] : [];
    if (!ids.length) return;
    const res = store.act((gg) => counterOffer(gg, o.id, price, ids, { ...opts, terms }));
    if (res.ok) {
      setNegOpen(false);
      store.closeModal();
    }
  };
  const openSheet = (s0?: number) => {
    if (s0 !== undefined) setStep(s0);
    else if (again) setStep(negMinStep(o, negBase));
    if (again && o.counter?.terms) setTerms(o.counter.terms);
    // v0.28.2 an aircraft that fits only on new dates: the sheet opens with that move.
    else if (!again && sel && blocked(sel) && selShift !== null && !terms.shift) {
      setTerms({ ...terms, shift: selShift });
      if (s0 === undefined) setStep(0);
    }
    setNegOpen(true);
  };
  // v0.28.2 asking for new dates alone: at the asking price (the move is the ask).
  const askShift = (id: string, d: number) => {
    setPick(id);
    setStep(0);
    setTerms({ ...terms, shift: d });
    setNegOpen(true);
  };
  const decline = () => {
    store.act((gg) => declineOffer(gg, o.id), { toastOk: false });
    store.closeModal();
  };

  return (
    <Modal size="xwide" className="sc-offer-modal" icon={<ArchIcon a={o.archetype} />} title={<>{o.title}<HintButton id="offer" align="left" /></>} onClose={() => store.closeModal()} footer={
      <div className="sc-offer-foot">
        <button className="btn btn-ghost" onClick={decline} disabled={!live}><X /> Decline</button>
        <span className="grow" />
        {cv && !sheet && <CounterStatus g={g} o={o} cv={cv} fmtP={fmtP} />}
        {tenderWon && !cv && <span className="small muted">Won in their tender: signed at our bid</span>}
        {sheet ? (
          <span className="row gap-8 sc-counter">
            <button className="btn btn-ghost" onClick={() => setNegOpen(false)}>Back</button>
            <button className="btn" onClick={counter}><Handshake /> Send {fmtP(price * lift)}</button>
          </span>
        ) : (!tenderWon && (!cv || again)) && (
          <button className="btn" onClick={() => openSheet()} disabled={!canCounter}><Handshake /> {again ? 'Counter again' : 'Negotiate'}</button>
        )}
        {scenLock && <LockNote why={scenLock} />}
        <button className="btn btn-primary" onClick={accept} disabled={!canAccept} title={mustPaint ? 'The client requires their livery: counter instead' : scenLock ?? (!canAccept && verdict && verdict.rank <= 2 ? verdict.headline : undefined)}>{!canAccept && verdict?.rank === 0 && !scenLock ? <><CircleSlash /> Not possible</> : <><Check /> Accept {fmtP(asking * lift)}</>}</button>
      </div>
    }>
      <ScreenHint id="offer" />
      <div className="sc-offer-cols">
        <div className="sc-offer-left col gap-12">
          <div className="row gap-8 wrap">
            <span className="upper dim">{archLabel(o)}</span>
            {o.urgency !== 'normal' && <span className={`badge ${o.urgency === 'urgent' ? 'bad' : 'warn'}`}>{o.urgency === 'urgent' ? 'Urgent' : 'Short notice'}</span>}
            {o.exotic && <span className="badge info" title="An overseas rotation with a stop and a crew change on the way; it pays more">Far route</span>}
            {/* v0.27 a 'rest of summer' lease: the sun and its weeks; why the client is short of lift behind the '?'. */}
            {o.summer && <><SummerChip s={o.summer} /><Help title="Rest of summer">An airline short of aircraft in the peak wet-leases one, with crew, for 4 to 8 weeks at a week or two's notice: a late delivery, a grounded type, a pilot shortage or a sold-out programme. Here: {o.summer.cause}. Paid at the summer ACMI block-hour rate.</Help></>}
            {/* v0.20.1 won in a tender or worked from a lead; the story behind its '?'. */}
            <OriginTag v={offerOrigin(g, o)} help />
            {cv?.state === 'pending' ? (
              <span className="small accent">Clock paused · reply by {fmtDay(cv.replyBy ?? g.now)} {fmtTime(cv.replyBy ?? g.now)} UTC</span>
            ) : (
              <span className="small muted">{expiryLabel(g.now, o.expires)}</span>
            )}
          </div>
          <div>
            <b>{cl ? `${flag(cl.country)} ${cl.name}` : 'Client'}</b>
            {o.broker && <span className="chip sc-chip sc-broker">via {o.broker} ({+(brokerCut(o) * 100).toFixed(1)}%)</span>}
            <div className="of-shape-head">{routeSummary(o.pattern) && <span className="small muted mono">{routeSummary(o.pattern)}</span>}<ShapeTags s={shapeOf(o)} /></div>
            {/* v0.20.1 how long the job runs, at a glance: the months ahead with its days filled in, then days and months. */}
            <DurationStrip now={g.now} first={offerDays(o)[0]} last={o.pattern.kind === 'base' ? offerDays(o)[1] : Math.max(o.start, o.end - 1)} className="of-dur" />
          </div>
          {/* v0.18 what stands between us and this job, the most important reason first; no four-line card here. */}
          <OfferVerdictBox g={g} v={verdict} offerId={o.id} busyFix={busyFix} freeUp={freeUp} />
          {/* v0.19 our scheduled flights on the chosen aircraft: swap, sub-charter, move or cancel each (§H.2). */}
          {live && sel && g.network && <RouteConflicts g={g} aircraftId={sel.aircraftId} from={o.start - 720} to={o.end + 720} value={routeChoices} onChange={setRouteChoices} earns={o.estValue} />}
          <p className="muted sc-blurb">{blurbOf(o)}</p>
          <Chips chips={[...v09Chips(o), ...reqChips(o.requirements, o.pattern, { shape: true, g }), ...riskChips(o.risk, cl), ...effectChips(o)]} />
          {(sheet || (o.counter && live)) && <div ref={negRef} className="neg-anchor"><NegotiationSheet g={g} o={o} base={negBase} step={negStep} setStep={setStep} terms={terms} setTerms={setTerms} fmtP={fmtP} lift={lift} editable={sheet} aircraftId={again ? o.counter?.aircraftIds?.[0] : sel?.aircraftId} fitOpts={{ paint, cabin }} /></div>}
          <AnalystBlock g={g} offerId={o.id} fmtP={fmtP} steps={steps} lift={lift} onUse={live && !countered && !o.counter && !tenderWon ? openSheet : undefined} />
          {live && <CompetitionLine g={g} o={o} />}
          <ArchPanel g={g} o={o} aircraftId={sel?.aircraftId} />
          {sel && !hasPanel(o) && (() => {
            const mission = sel.checks.find((c) => c.id === 'mission');
            return mission ? <div className={`small v8-mission ${LEVEL_TONE[mission.level]}`}><Dot tone={LEVEL_TONE[mission.level]} /><span>{mission.label}{mission.detail ? ` · ${mission.detail}` : ''}</span></div> : null;
          })()}
          {o.paint && <PaintTermsCard g={g} o={o} typeId={sel && g.fleet[sel.aircraftId] ? artFor(g.fleet[sel.aircraftId].typeId, g.fleet[sel.aircraftId].variant) : 'a320ceo'} on={paint} onToggle={met ? () => {} : setPaintOn} fmtP={fmtP} />}
          {o.cabin && <CabinTermsCard g={g} o={o} aircraftId={sel?.aircraftId ?? null} on={cabin} onToggle={met ? () => {} : setCabinOn} fmtP={fmtP} />}
          {crewed && <ExtraCrewCard o={o} x={x} onChange={setExtra} fmtP={fmtP} asking={asking} max={extraCabinMax(g, sel?.aircraftId ?? null, o.requirements.extraCabin)} seatsNote={crewSeatsNote(g, sel?.aircraftId ?? null, o.requirements.extraCabin)} />}
          <div className="upper dim">Terms</div>
          <Terms g={g} o={o} deposit={deposit} onDeposit={live && !o.counter && o.product.kind === 'charter' ? setDeposit : undefined} />
          <ClientBlock g={g} o={o} />
          {/* A dry lease has no programme of ours: the dry panel shows ferry out · lease · ferry back. */}
          {o.product.kind !== 'dry' && <>
            <div className="upper dim">Programme</div>
            {/* v0.30.9 the routes on a small map (a world tour has its own). */}
            {o.archetype !== 'worldTour' && <RouteMap pattern={o.pattern} />}
            {restLine && <div className="small of-rest"><BedDouble /><span>{restLine}</span></div>}
            <Programme o={o} typeId={sel ? g.fleet[sel.aircraftId]?.typeId : null} />
          </>}
        </div>
        <div className="sc-offer-right col gap-8">
          {/* v0.22 how to read the schedules under the aircraft: behind the '?' (it was a paragraph above them). */}
          <div className="upper dim row gap-6" style={{ alignItems: 'center' }}>Choose an aircraft{reports.length > 0 && o.product.kind !== 'dry' && <Help title="The schedule under each aircraft">
            <p>Under each aircraft, its schedule around this job, every flight on its own.</p>
            <p>This job's flights are dashed outlines (not booked yet), or one shaded block while it has no flights yet. Red outlines are in the way.</p>
            <p>Tap a trip to move it to another aircraft or sub-lease it, or hold and drag it onto another aircraft.</p>
          </Help>}</div>
          {!reports.length && <div className="small muted">No aircraft in the fleet.</div>}
          {reports.length > 0 && !shown.length && <div className="small muted">None of our aircraft is what {cl?.name ?? 'the client'} asked for.</div>}
          {shown.map((r) => (
            <AircraftRow key={r.aircraftId} g={g} r={r} on={sel?.aircraftId === r.aircraftId} onPick={() => setPick(r.aircraftId)} billBH={o.estBH} lift={lift / bizLift} offerId={o.id} long={!!restLine}
              shift={shiftFits[r.aircraftId]} onShift={canCounter || (live && !countered && !o.counter && !tenderWon && !scenLock) ? () => askShift(r.aircraftId, shiftFits[r.aircraftId]!) : undefined}
              portal={o.product.kind !== 'dry' ? <SchedulePortal g={g} o={o} aircraftId={r.aircraftId} candidates={shown.map((x) => x.aircraftId)} report={r} open={sel?.aircraftId === r.aircraftId} /> : undefined} />
          ))}
          {notShown.length > 0 && <div className="tiny dim of-misfit">{misfitLine(g, notShown, cl?.name)}</div>}
        </div>
      </div>
    </Modal>
  );
}
