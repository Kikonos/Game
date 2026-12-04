// Maintenance planning, checks and AOG (B3). DESIGN.md §5.6.

import { leavesBy } from './leaving';
import { v09Stats } from '../crew/dayPlan';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { BAL } from '../core/balance';
import { relFactors } from './etopsRel';
import { checkStretch } from '../finance/distress';
import { addFlight, flightsOf, nextId, removeFlights, retimeFlight, touchFlights } from '../core/entities';
import { C_HUBS, cHubAt, type CHub } from '../../data/mro';
import { AOG_FAULTS } from '../../data/opsData';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { cardMeta, checkCard, noSlotCard, refitMissedCard } from '../problems';
import { blockMinutes, typeOf } from '../core/perf';
import { requestPause } from '../core/pause';
import { schedule } from '../core/queue';
import { int, pick, range } from '../core/rng';
import { DAY, fmtDate, fmtDateTime, fmtDay, fmtDayRel, fmtTime, toDate, fmtDayRange } from '../core/time';
import type { ActionResult, Aircraft, Cabin, Flight, GameState, MaintenanceEvent, MaintKind, Minute, ReregJob, SimEvent } from '../core/types';
import { clamp } from '../core/util';
import { planPositioning } from '../contracts';
import { crewFree, ticketLead } from '../contracts/schedule';
import { ticketBlock } from './commercial';
import { anchorsOf, type Anchor } from '../contracts/plan';
import { rerosterFrom } from '../crew';
import { noteIncident } from './company';
import { aogDecision } from './events';
import { onPaintEnd } from './paint';
import { endRereg } from './rereg';
import { cancelLegs } from './flights';
import { bookCCheck } from './cHub';
import { ageOf, contractOf, isRevenue, stats, usd } from './util';
import { bumpClient } from '../contracts/relations';
import { pmFactors } from './pm';
import { netHooks } from '../core/netHooks';

export interface CheckStatus {
  /** A-check: flight hours remaining and due date (FH limit reached by planned flying, or the calendar, whichever first). */
  aHoursLeft: number;
  aDue: Minute;
  /** C-check calendar due date and FH remaining. */
  cDue: Minute;
  cHoursLeft: number;
  /** Next planned events. */
  nextA: string | null;
  nextC: string | null;
  /** 0–1 AOG risk indicator for the UI. */
  risk: number;
  /** Share of the A and C intervals used (0–1+). */
  aUsed: number;
  cUsed: number;
  /** Past the 10% tolerance: departures are cancelled until the check is done. */
  grounded: boolean;
}

const MONTH = 30.44 * DAY;
const cLimitFH = (ac: Aircraft) => (typeOf(ac.typeId).body === 'wide' ? BAL.cCheckFH.wide : BAL.cCheckFH.narrow);
/** What a check costs us: a C-check is mostly paid out of maintenance reserves (leased) or the per-BH provision (owned). */
/** v0.14 a type's gross C-check cost (its own `cCheck`, else BAL.checkCost.C by body). Pure. */
export const cCheckGross = (typeId: string): number => typeOf(typeId).cCheck ?? BAL.checkCost.C[typeOf(typeId).body === 'wide' ? 1 : 0];
/** A check's price; v0.12.1 an A-check `at` an airport other than `home` costs +20 % (line engineers sent out). */
export const checkCostOf = (ac: Aircraft, kind: 'A' | 'C', at?: string, home?: string) =>
  Math.round((kind === 'C' ? cCheckGross(ac.typeId) * (1 - BAL.cReserveCover) : BAL.checkCost.A[typeOf(ac.typeId).body === 'wide' ? 1 : 0]) * (kind === 'A' && at && home && at !== home ? 1 + BAL.v09.heads.maint.outstation : 1));
export const durationOf = (ac: Aircraft, kind: 'A' | 'C') => (kind === 'A' ? typeOf(ac.typeId).aCheckHours * 60 : typeOf(ac.typeId).cCheckDays * DAY);

export function nextPlanned(g: GameState, acId: string, kind: MaintKind): MaintenanceEvent | undefined {
  let best: MaintenanceEvent | undefined;
  for (const m of Object.values(g.maintenance)) {
    if (m.aircraftId !== acId || m.kind !== kind || (m.status !== 'planned' && m.status !== 'inWork')) continue;
    if (m.status === 'planned' && m.end <= g.now) continue; // stale: never started and already over
    if (!best || m.start < best.start) best = m;
  }
  return best;
}

/** When the A-check falls due: FH limit reached by the planned legs (extrapolated past the schedule), or the calendar. */
function aDueOf(g: GameState, ac: Aircraft): Minute {
  const lim = typeOf(ac.typeId).aCheckFH;
  const cal = ac.maint.lastA + BAL.aCheckDays * DAY;
  let fh = ac.maint.fhSinceA;
  if (fh >= lim) return Math.min(cal, g.now);
  let last = g.now;
  let flown = 0;
  for (const f of flightsOf(g, ac.id)) {
    if (f.status !== 'scheduled' && f.status !== 'enroute') continue;
    if (f.std >= cal) return cal;
    const h = Math.max(0, f.block - 20) / 60;
    if (fh + h >= lim) return Math.min(cal, f.std);
    fh += h;
    flown += h;
    last = f.sta;
  }
  const days = (last - g.now) / DAY;
  if (days < 3 || flown <= 0) return cal;
  return Math.min(cal, Math.round(last + ((lim - fh) / (flown / days)) * DAY));
}

/** Check status for the Fleet screen and planning. Pure. */
export function checkStatus(g: GameState, ac: Aircraft): CheckStatus {
  const t = typeOf(ac.typeId);
  const m = ac.maint;
  const aUsed = Math.max(m.fhSinceA / t.aCheckFH, (g.now - m.lastA) / (BAL.aCheckDays * DAY));
  const cCal = m.lastC + t.cCheckMonths * MONTH;
  const cUsed = Math.max(m.fhSinceC / cLimitFH(ac), (g.now - m.lastC) / (t.cCheckMonths * MONTH));
  const tol = 1 + BAL.overdueTolerance;
  return {
    aHoursLeft: Math.round(t.aCheckFH - m.fhSinceA),
    aDue: aDueOf(g, ac),
    cDue: Math.round(cCal),
    cHoursLeft: Math.round(cLimitFH(ac) - m.fhSinceC),
    nextA: nextPlanned(g, ac.id, 'A')?.id ?? null,
    nextC: nextPlanned(g, ac.id, 'C')?.id ?? null,
    risk: clamp(aogChance(g, ac, ac.at) / (BAL.aogBase * 12), 0, 1),
    aUsed,
    cUsed,
    grounded: aUsed > tol || cUsed > tol,
  };
}

/** Share of the A/C-check interval used by time t, counting the aircraft's scheduled and airborne legs until then. Pure. */
export function checkUsedAt(g: GameState, ac: Aircraft, kind: 'A' | 'C', t: Minute): { used: number; fh: number; limitFH: number; calUsed: number; fhUsed: number } {
  const ty = typeOf(ac.typeId);
  const m = ac.maint;
  let fh = kind === 'A' ? m.fhSinceA : m.fhSinceC;
  for (const f of flightsOf(g, ac.id)) {
    if (f.status !== 'scheduled' && f.status !== 'enroute') continue;
    const end = Math.min(f.eta ?? f.sta, t);
    if (end > f.std) fh += (end - f.std) / 60;
  }
  const limitFH = kind === 'A' ? ty.aCheckFH : cLimitFH(ac);
  const cal = kind === 'A' ? (t - m.lastA) / (BAL.aCheckDays * DAY) : (t - m.lastC) / (ty.cCheckMonths * MONTH);
  // v0.12.1 both shares: the dialog says which one drives it (calendar or flight hours).
  return { used: Math.max(fh / limitFH, cal), fh: Math.round(fh), limitFH: Math.round(limitFH), calUsed: cal, fhUsed: fh / limitFH };
}

/** Past the overdue tolerance on either check (ferry flights to the check are still allowed). */
export function isGrounded(g: GameState, ac: Aircraft): boolean {
  const t = typeOf(ac.typeId);
  const m = ac.maint;
  const tol = 1 + BAL.overdueTolerance;
  return m.fhSinceA > t.aCheckFH * tol || g.now - m.lastA > BAL.aCheckDays * DAY * tol || m.fhSinceC > cLimitFH(ac) * tol || g.now - m.lastC > t.cCheckMonths * MONTH * tol;
}

/** Our engineers are at home base and at the base of a running base programme the aircraft flies. */
export function engineersAt(g: GameState, acId: string, airport: string): boolean {
  if (airport === g.company.homeBase) return true;
  for (const c of Object.values(g.contracts)) {
    if ((c.status === 'active' || c.status === 'signed') && c.pattern.kind === 'base' && c.pattern.base === airport && c.aircraftIds.includes(acId)) return true;
  }
  return false;
}

/** AOG probability for the next departure: base × (1 + age/10) × (1 + aogDeferredX × deferred) × outstation 1.5 × the type's AOG factor. Pure. */
export function aogChance(g: GameState, ac: Aircraft, airport: string): number {
  // v0.19.4 the ETOPS twins' programmes (ops/etopsRel.ts): fewer AOGs, and none likelier away from base with the spares pool.
  const rf = relFactors(g, ac);
  const out = engineersAt(g, ac.id, airport) || rf.noOutstation ? 1 : BAL.aogOutstation;
  // v0.24 × the preventive maintenance programme's factor (ops/pm.ts).
  return BAL.aogBase * (1 + ageOf(g, ac) / 10) * (1 + BAL.aogDeferredX * ac.maint.deferred) * out * (typeOf(ac.typeId).aogMult ?? 1) * rf.aog * pmFactors(g).aog;
}

/**
 * A-checks at home base, at the station of a base programme (the client's line maintenance; the aircraft's own
 * when given) or any major airport (size ≥ 4); v0.7.2 C-checks at the family's MRO hubs only.
 */
export function checkAirportOk(g: GameState, kind: 'A' | 'C', at: string, aircraftId?: string): boolean {
  // v0.7.2 C-checks at the type family's MRO hubs (data/mro.ts); a booking already made at base stays valid.
  if (kind === 'C') {
    const ac = aircraftId ? g.fleet[aircraftId] : undefined;
    return !!ac && !!cHubAt(typeOf(ac.typeId).family, at);
  }
  if (at === g.company.homeBase) return true;
  if ((AIRPORT_BY_CODE[at]?.size ?? 0) >= 4) return true;
  return Object.values(g.contracts).some((c) => (c.status === 'active' || c.status === 'signed') && c.pattern.kind === 'base' && c.pattern.base === at && (!aircraftId || c.aircraftIds.includes(aircraftId)));
}

/** Wet base-programme revenue legs we may drop for a check: ≥ 12 h notice, no penalty, MGH unaffected. */
function droppableForCheck(g: GameState, f: Flight): boolean {
  const c = contractOf(g, f);
  return f.status === 'scheduled' && isRevenue(f) && c?.product.kind === 'wet' && c.pattern.kind === 'base' && f.std >= g.now + BAL.maintNotice;
}

/** Where the aircraft will be at time t (last arrival before t), from its legs and checks. */
function locationAt(g: GameState, ac: Aircraft, t: Minute): { at: string; free: Minute } {
  let at = ac.at;
  let free = g.now;
  if (ac.flightId) {
    const f = g.flights[ac.flightId];
    if (f) {
      at = f.to;
      free = f.eta ?? f.sta;
    }
  }
  for (const f of flightsOf(g, ac.id)) {
    if (f.status !== 'scheduled' || f.sta > t) continue;
    if (f.sta >= free) {
      at = f.to;
      free = f.sta;
    }
  }
  return { at, free };
}

/**
 * Books a check at an airport from `start` (blocks the aircraft). Flights in the way must be cleared first, except
 * with `dropLegs` (auto-planner): wet base-programme legs with ≥ 12 h notice are cancelled (no penalty, relation −2).
 * A ferry is booked when the aircraft would be elsewhere (B1 planPositioning).
 */
/**
 * v0.17.2 when the C-check share reaches `limit` (1 = due, 1 + tolerance = grounded), counting the scheduled legs:
 * the first day it does, within two years. Pure.
 */
export function cDueAt(g: GameState, ac: Aircraft, limit = 1): Minute {
  if (checkUsedAt(g, ac, 'C', g.now).used >= limit) return g.now;
  let lo = g.now;
  let hi = g.now + 2 * 365 * DAY;
  if (checkUsedAt(g, ac, 'C', hi).used < limit) return hi;
  while (hi - lo > 60) {
    const mid = Math.floor((lo + hi) / 2);
    if (checkUsedAt(g, ac, 'C', mid).used >= limit) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** v0.17.2 a leased aircraft going back whose C-check falls due before its return check starts (it may take one first). */
export function cDueBeforeReturn(g: GameState, ac: Aircraft): boolean {
  const m = ac.returning ? g.maintenance[ac.returning.maintId] : undefined;
  return !!m && m.status === 'planned' && !nextPlanned(g, ac.id, 'C') && cDueAt(g, ac) < m.start;
}

/**
 * v0.7.2 why an aircraft takes no new checks or refits: sold (until the handover) or going back to its lessor.
 * v0.17.2 `kind` 'C': a lease return whose C-check falls due before the return check takes one (CheckModal weighs it
 * against flying on to the return and parking it).
 */
export function disposalWhy(g: GameState, ac: Aircraft, kind?: 'C', until?: Minute): string | null {
  if (ac.sale) return `Sold to ${ac.sale.buyer}: hands over ${fmtDay(ac.sale.closes)}`;
  // v0.27.2 work done well before a lease return booked for later (a refit ending 30 days or more before it).
  if (ac.returning && until !== undefined && !leavesBy(g, ac, until + 30 * DAY)) return null;
  if (ac.returning) {
    if (kind === 'C' && cDueBeforeReturn(g, ac)) return null;
    const m = g.maintenance[ac.returning.maintId];
    return `Going back to the lessor${m ? `: return check from ${fmtDayRel(m.start, g.now)}${kind === 'C' ? ', before the C-check is due' : ''}` : ''}`;
  }
  return null;
}

export function scheduleCheck(
  g: GameState, aircraftId: string, kind: MaintKind, start: Minute, at: string,
  opts: {
    dropLegs?: boolean; auto?: boolean; /** v0.5.1 client paint at a paint shop (paint.ts books it and posts the message). */ paint?: { contractId: string; phase: 'in' | 'out'; days: number; cost: number };
    /** v0.7 cabin refit at an MRO station (cabin.ts books it and posts the message); v0.7.2 restSeats: crew rest seats at the end. */ refit?: { cabin: Cabin; days: number; cost: number; restSeats?: number };
    /** v0.7 lease return check at the return site (leaseReturn.ts books it); `end` fixes the end (the lease end). */ leaseReturn?: { days: number; cost: number };
    /** v0.7.2 a C-check at an MRO hub (cHub.ts books it, the ferry home and the message). */ hub?: CHub;
    /** v0.7.2 an overdue check forced while grounded (allowed on a sold or returning aircraft). */ forced?: boolean;
    /** v0.7.2.2 a booked check moved along the timeline (maintMove.ts): same airport (an older booking stays valid there), no message (the caller posts one). */ moved?: boolean;
    /** r3-fix route flights up to here also leave the aircraft (a hub C-check's ferry home). */ releaseTo?: Minute;
    /** v0.26 new registration marks painted on where the aircraft stands (rereg.ts books it and posts the message). */ rereg?: { days: number; cost: number; job: ReregJob };
  } = {},
): ActionResult<{ maintId: string }> {
  const ac = g.fleet[aircraftId];
  if (!ac) return { ok: false, error: 'Aircraft not found' };
  const sp = kind === 'paint' ? opts.paint ?? opts.rereg : kind === 'refit' ? opts.refit : kind === 'return' ? opts.leaseReturn : undefined;
  const pt = sp;
  if (kind !== 'A' && kind !== 'C' && !pt) return { ok: false, error: 'Only A- and C-checks can be booked' };
  if (ac.status === 'delivering' || ac.status === 'stored' || ac.status === 'leasedOut') return { ok: false, error: `${ac.reg} is not on the AOC` };
  // v0.7.2 no C-check or refit on an aircraft that is leaving (the sale price already allows for the check).
  const leaving = (kind === 'C' || kind === 'refit') && !opts.auto && !opts.forced ? disposalWhy(g, ac, kind === 'C' ? 'C' : undefined, kind === 'refit' && opts.refit ? Math.max(start, g.now) + opts.refit.days * DAY : undefined) : null;
  if (leaving) return { ok: false, error: leaving };
  // v0.19.2 (player's CS-TCS) no paint shop once the aircraft has gone (a return check started or a sale handed over),
  // and no client strip for one going back to its lessor: its return check strips it and paints it white.
  if (kind === 'paint' && opts.paint && (ac.returning || ac.sale)) {
    const rm = ac.returning ? g.maintenance[ac.returning.maintId] : undefined;
    const exit = rm ? rm.start : ac.sale ? ac.sale.closes : Infinity;
    if (ac.returning && opts.paint.phase === 'out' && leavesBy(g, ac, Math.max(start, g.now) + 60 * DAY)) return { ok: false, error: `${ac.reg} goes back to the lessor: the return check repaints it` };
    if (Math.max(start, g.now) + opts.paint.days * DAY > exit) return { ok: false, error: `${ac.reg} leaves the fleet ${fmtDay(exit)}` };
  }
  if (!AIRPORT_BY_CODE[at]) return { ok: false, error: 'Unknown airport' };
  if (!pt && !opts.moved && !checkAirportOk(g, kind as 'A' | 'C', at, ac.id)) return { ok: false, error: kind === 'C' ? `C-checks are done at an MRO hub for the ${typeOf(ac.typeId).short}` : 'A-checks need the home base, a deployment base or a major airport' };
  if (!pt && nextPlanned(g, ac.id, kind)) return { ok: false, error: `${ac.reg} already has a ${kind}-check booked` };
  start = Math.round(Math.max(start, g.now));
  const end = start + (pt ? pt.days * DAY : durationOf(ac, kind as 'A' | 'C'));
  const turn = typeOf(ac.typeId).turnMin;
  const clash0 = flightsOf(g, ac.id).filter((f) => (f.status === 'scheduled' || f.status === 'enroute') && f.std < Math.max(end, opts.releaseTo ?? 0) + 30 && (f.eta ?? f.sta) > start - 30);
  // r3-fix a C-check takes its aircraft's route rotations off it (another aircraft or a sub-charter flies them).
  const routeOff = kind === 'C' ? clash0.filter((f) => routeFree(g, f)) : [];
  const clash = clash0.filter((f) => !routeOff.includes(f) && f.std < end + 30);
  const hard = clash.filter((f) => f.kind !== 'positioning');
  if (hard.some((f) => f.status === 'enroute')) return { ok: false, error: `${ac.reg} is flying then` };
  if (hard.length && !(opts.dropLegs && hard.every((f) => droppableForCheck(g, f)))) {
    return { ok: false, error: `Clashes with ${hard.length} flight${hard.length > 1 ? 's' : ''} (${hard[0].no} ${fmtDateTime(hard[0].std)})` };
  }
  const other = Object.values(g.maintenance).find((m) => m.aircraftId === ac.id && (m.status === 'planned' || m.status === 'inWork') && m.start < end && m.end > start);
  if (other) return { ok: false, error: `Overlaps the ${other.kind} event ${fmtDay(other.start)}` };
  // A base programme's days beyond the generated schedule are committed too (its maintenance nights aren't known yet).
  const base = Object.values(g.contracts).find((c) => (c.status === 'signed' || c.status === 'active') && c.pattern.kind === 'base' && c.aircraftIds.includes(ac.id) && c.generatedUntil < c.pattern.to && Math.max(c.generatedUntil, c.pattern.from) < end && c.pattern.to > start);
  if (base) return { ok: false, error: `Clashes with ${base.title} (${fmtDayRange(base.start, base.end)})` };
  // Reachability before touching anything.
  const before = clash.length ? Math.min(start, ...clash.map((f) => f.std)) : start;
  const loc = locationAt(g, ac, before - 1);
  const needFerry = loc.at !== at;
  if (needFerry && loc.free + turn + blockMinutes(ac.typeId, loc.at, at) + 30 > start) return { ok: false, error: `${ac.reg} can't reach ${at} by then` };
  const drop = hard.filter((f) => f.status === 'scheduled');
  if (needFerry && drop.length) return { ok: false, error: `Clashes with ${drop.length} flight${drop.length > 1 ? 's' : ''} (${drop[0].no} ${fmtDateTime(drop[0].std)})` };
  const soft = clash.filter((f) => f.kind === 'positioning' && f.status === 'scheduled');
  const released = routeOff.length && netHooks.releaseRoutes ? netHooks.releaseRoutes(g, routeOff) : [];
  const m: MaintenanceEvent = {
    id: nextId(g, 'mx'), aircraftId: ac.id, kind, at, start, end, cost: pt ? pt.cost : checkCostOf(ac, kind as 'A' | 'C', at, g.company.homeBase), status: 'planned', planned: true, ev: 0, booked: g.now, bookedStart: start,
  };
  if (opts.paint && kind === 'paint') m.paint = { phase: opts.paint.phase, contractId: opts.paint.contractId };
  else if (opts.rereg && kind === 'paint') m.rereg = structuredClone(opts.rereg.job);
  if (opts.refit && kind === 'refit') m.refit = { cabin: { ...opts.refit.cabin }, ...(opts.refit.restSeats !== undefined ? { restSeats: opts.refit.restSeats } : {}) };
  if (opts.leaseReturn && kind === 'return') m.leaseReturn = true;
  if (opts.hub && kind === 'C') {
    m.hub = { code: opts.hub.code, name: opts.hub.name, price: opts.hub.price };
    m.cost = Math.round(m.cost * opts.hub.price);
  }
  g.maintenance[m.id] = m;
  if (needFerry) {
    // The ferry is planned against the check (an anchor now); without one the slot can't be reached.
    if (soft.length) removeFlights(g, soft.map((f) => f.id));
    const legs = planPositioning(g, ac.id, at, start, 'ferry', null, true);
    if (!legs?.length) {
      delete g.maintenance[m.id];
      touchFlights(g);
      return { ok: false, error: `No ferry slot gets ${ac.reg} to ${at} by then` };
    }
    m.ferryIds = legs.map((f) => f.id);
    // v0.7: why the empty leg flies (labels, map, ticket purpose).
    if (kind === 'refit' || kind === 'return') for (const f of legs) f.purpose = kind;
    if (m.hub) for (const f of legs) f.purpose = 'check';
    // Crew the ferry now (a set may have to position for it), not at its departure.
    rerosterFrom(g, ac.id, g.now);
  } else {
    // Clear the way: soft empty legs go back to contracts; base legs dropped with notice (relation −1 each).
    for (const f of drop) bumpClient(g, contractOf(g, f)?.clientId, -1, `Dropped ${f.no} for our ${kind}-check`);
    if (drop.length) cancelLegs(g, drop, `${kind}-check`, 0, true);
    if (soft.length) removeFlights(g, soft.map((f) => f.id));
  }
  schedule(g, start, 'maint.start', m.id, m.ev);
  touchFlights(g);
  if (released.length) netHooks.coverRoutes?.(g, released, ac.reg, start, end);
  if (pt || opts.moved) return { ok: true, msg: `${m.rereg ? 'New marks' : kind === 'paint' ? 'Paint shop' : kind === 'refit' ? 'Cabin shop' : 'Return check'} at ${AIRPORT_BY_CODE[at]?.city ?? at}`, data: { maintId: m.id } };
  // v0.7.2 hub C-checks: cHub.ts posts the one message (with the ferries and tickets).
  if (m.hub) return { ok: true, msg: `C-check at ${m.hub.name}`, data: { maintId: m.id } };
  const where = AIRPORT_BY_CODE[at]?.city ?? at;
  const msg = `${kind}-check for ${ac.reg} at ${where}, ${fmtDateTime(start)}–${fmtDateTime(end)} UTC${drop.length ? ` (${drop.length} leg${drop.length > 1 ? 's' : ''} dropped with notice)` : ''}`;
  pushMessage(g, { tone: 'info', cat: 'tech', title: `${kind}-check booked: ${ac.reg}`, body: `${msg}.${opts.auto ? ' Planned automatically.' : ''}`, ref: { kind: 'maint', id: m.id } });
  return { ok: true, msg, data: { maintId: m.id } };
}

/** A planned check the aircraft can't make: the slot is given up (ferries removed) and the planner re-books it. */
export function missCheck(g: GameState, m: MaintenanceEvent, why: string): void {
  if (m.status !== 'planned') return;
  m.status = 'cancelled';
  m.ev++;
  const ferries = [...(m.ferryIds ?? []), ...(m.homeIds ?? [])].filter((id) => g.flights[id]?.status === 'scheduled');
  if (ferries.length) removeFlights(g, ferries);
  touchFlights(g);
  const ac = g.fleet[m.aircraftId];
  pushMessage(g, {
    tone: 'warn', cat: 'tech', title: `${m.rereg && m.kind === 'paint' ? `New marks ${m.rereg.to}` : m.kind === 'paint' ? 'Paint-shop slot' : m.kind === 'refit' ? 'Cabin refit slot' : m.kind === 'return' ? 'Lease return check' : `${m.kind}-check`} missed: ${ac?.reg ?? m.aircraftId}`,
    body: m.rereg && m.kind === 'paint' ? `${why}. It stays ${m.rereg.from}: book the new marks again (nothing was charged).` : `${why}. The check needs a new slot${m.kind === 'A' && g.company.policies.autoMaintenance ? ': operations will re-plan it' : ''}.${m.rereg ? ` The new marks ${m.rereg.to} are called off: book them again.` : ''}`, ref: { kind: 'aircraft', id: m.aircraftId },
    ...cardMeta(m.rereg ? null : m.kind === 'refit' ? refitMissedCard(g, m.id) : ac ? checkCard(g, ac.id) : null),
  });
}

export function cancelCheck(g: GameState, maintId: string): ActionResult {
  const m = g.maintenance[maintId];
  if (!m) return { ok: false, error: 'Check not found' };
  if (m.status !== 'planned') return { ok: false, error: m.status === 'inWork' ? 'The check is already in work' : 'Not a planned check' };
  if (m.kind === 'AOG') return { ok: false, error: 'An AOG repair cannot be cancelled' };
  if (m.kind === 'paint' && !m.rereg) return { ok: false, error: 'Client paint is part of the contract' };
  if (m.kind === 'return') return { ok: false, error: 'Change the lease choice instead' };
  m.status = 'cancelled';
  m.ev++;
  const ferries = [...(m.ferryIds ?? []), ...(m.homeIds ?? [])].filter((id) => g.flights[id]?.status === 'scheduled');
  if (ferries.length) removeFlights(g, ferries);
  touchFlights(g);
  return { ok: true, msg: m.rereg && m.kind === 'paint' ? `${m.rereg.to} called off: it stays ${m.rereg.from}` : m.kind === 'refit' ? 'Refit cancelled' : `${m.kind}-check cancelled${m.rereg ? `; it stays ${m.rereg.from}` : ''}` };
}

/**
 * v0.7.2.2: the ferry out to each booked check still leaves from where the aircraft really is before it. When the work
 * before it changed (a trip moved to another aircraft, a check moved along the timeline), a ferry chain that now
 * starts somewhere the aircraft won't be is re-planned from its last commitment (or dropped when it is already at
 * the check's airport); a ferry that can't be re-planned is left as it was. Crew and tickets follow through the
 * usual settle. Returns how many checks were re-planned.
 */
export function relinkCheckFerries(g: GameState, aircraftId: string): number {
  const ac = g.fleet[aircraftId];
  if (!ac) return 0;
  let n = 0;
  for (const m of Object.values(g.maintenance)) {
    if (m.aircraftId !== aircraftId || m.status !== 'planned' || !m.ferryIds?.length || m.start <= g.now) continue;
    const legs = m.ferryIds.map((id) => g.flights[id]).filter((f): f is Flight => !!f && f.status !== 'cancelled').sort((a, b) => a.std - b.std);
    if (!legs.length || legs.some((f) => f.status !== 'scheduled') || legs[0].std <= g.now + 60) continue;
    const ids = new Set(legs.map((f) => f.id));
    let prev: Anchor | null = null;
    for (const a of anchorsOf(g, aircraftId)) if (!(a.kind === 'flight' && ids.has(a.id)) && a.std < legs[0].std && (!prev || a.sta > prev.sta)) prev = a;
    const at = prev ? prev.to : ac.at;
    if (at === legs[0].from) continue;
    const keep = legs.map((f) => ({ no: f.no, from: f.from, to: f.to, std: f.std, sta: f.sta, purpose: f.purpose }));
    removeFlights(g, [...ids]);
    if (at === m.at) {
      m.ferryIds = [];
      n++;
      continue;
    }
    const fresh = planPositioning(g, aircraftId, m.at, m.start, 'ferry', null, true);
    if (fresh?.length) {
      for (const f of fresh) if (keep[0].purpose) f.purpose = keep[0].purpose;
      m.ferryIds = fresh.map((f) => f.id);
      n++;
    } else {
      m.ferryIds = keep.map((l) => {
        const f = addFlight(g, { no: l.no, aircraftId, contractId: null, kind: 'ferry', from: l.from, to: l.to, std: l.std, sta: l.sta });
        if (l.purpose) f.purpose = l.purpose;
        return f.id;
      });
    }
  }
  if (n) touchFlights(g);
  return n;
}

// ---------- planning ----------

interface Gap {
  from: Minute;
  to: Minute;
  at: string;
}

/** Ground gaps of an aircraft in [from, until): between legs, checks and the not-yet-generated tail of base programmes. */
export function groundGaps(g: GameState, ac: Aircraft, from: Minute, until: Minute, routesFree = false): Gap[] {
  type Busy = { s: Minute; e: Minute; from: string; to: string };
  const busy: Busy[] = [];
  for (const f of flightsOf(g, ac.id)) {
    if (f.status !== 'scheduled' && f.status !== 'enroute') continue;
    // r3-fix a C-check window: route flights can go to another aircraft or a sub-charter (network/release.ts).
    if (routesFree && routeFree(g, f)) continue;
    busy.push({ s: f.status === 'enroute' ? (f.atd ?? f.std) : f.std, e: f.status === 'enroute' ? (f.eta ?? f.sta) : f.sta, from: f.from, to: f.to });
  }
  for (const m of Object.values(g.maintenance)) {
    if (m.aircraftId === ac.id && (m.status === 'planned' || m.status === 'inWork')) busy.push({ s: m.start, e: m.end, from: m.at, to: m.at });
  }
  for (const c of Object.values(g.contracts)) {
    if ((c.status !== 'signed' && c.status !== 'active') || c.pattern.kind !== 'base' || !c.aircraftIds.includes(ac.id)) continue;
    if (c.generatedUntil < c.pattern.to) busy.push({ s: Math.max(c.generatedUntil, c.pattern.from), e: c.pattern.to, from: c.pattern.base, to: c.pattern.base });
  }
  busy.sort((a, b) => a.s - b.s || a.e - b.e);
  const out: Gap[] = [];
  let t = Math.max(from, ac.deliveredAt);
  let at = ac.at;
  for (const b of busy) {
    if (b.e <= t) {
      at = b.to;
      continue;
    }
    if (b.s > t && t < until) out.push({ from: t, to: Math.min(b.s, until), at });
    t = Math.max(t, b.e);
    at = b.to;
  }
  if (t < until) out.push({ from: t, to: until, at });
  return out;
}

/** Books the A-check into the first ground gap before it falls due (home/major airport, else a ferry home). */
/** Books an A-check in a ground gap before `due` (v0.9 `noDrop`: never by dropping legs, the maintenance planner). */
export function planA(g: GameState, ac: Aircraft, due: Minute, noDrop = false): boolean {
  const dur = durationOf(ac, 'A');
  const t = typeOf(ac.typeId);
  const home = g.company.homeBase;
  const gaps = groundGaps(g, ac, g.now + 30, due);
  for (const gp of gaps) {
    if (!checkAirportOk(g, 'A', gp.at, ac.id)) continue;
    const buf = gp.at === home ? 60 : 120;
    const start = gp.from + 30;
    if (start + dur + buf - 30 > gp.to) continue;
    const r = scheduleCheck(g, ac.id, 'A', start, gp.at, { auto: true });
    if (!r.ok) continue;
    // v0.9 round 4 (§5.3): a line A-check away from home costs +20 % (v0.12.1 priced in scheduleCheck, for every booking).
    return true;
  }
  for (const gp of gaps) {
    if (checkAirportOk(g, 'A', gp.at, ac.id)) continue;
    const out = blockMinutes(ac.typeId, gp.at, home);
    // The ferry leaves no sooner than a crew can be positioned for it: v0.25 an airline ticket's lead to that airport
    // (schedule.ts crewFree, as ops/position.ts), not a flat 9 h (9H-XBG at Terceira: an A-check at Malta the same
    // afternoon, a ferry no crew could reach, a red crew alarm and the check a day late).
    // An airline's timetable and a rest on arrival come first: the far-ticket lead (a day and a half from Malta to
    // Terceira) unless the gap starts later than that anyway.
    const crewAt = Math.max(crewFree(g, ac.id, gp.at, Math.max(gp.from, g.now + BAL.ferryLeadMin)), g.now + ticketLead(ac.typeId, ticketBlock(home, gp.at), true));
    const start = crewAt + t.turnMin + out + 30;
    if (start + dur + 60 + t.turnMin + out <= gp.to && scheduleCheck(g, ac.id, 'A', start, home, { auto: true }).ok) return true;
  }
  if (noDrop) return false;
  // No gap: drop one base-programme wave (out and back) with notice to make a night at an eligible base.
  const legs = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled');
  for (let i = 0; i < legs.length; i++) {
    const x = legs[i];
    if (x.std >= due) break;
    if (!droppableForCheck(g, x) || !checkAirportOk(g, 'A', x.from, ac.id)) continue;
    let j = i;
    while (j + 1 < legs.length && legs[j].to !== x.from && droppableForCheck(g, legs[j + 1])) j++;
    if (legs[j].to !== x.from) continue;
    const prevEnd = i > 0 ? legs[i - 1].sta : g.now;
    const nextStart = j + 1 < legs.length ? legs[j + 1].std : Infinity;
    const start = Math.max(prevEnd + 30, x.std - 6 * 60, g.now + BAL.maintNotice);
    if (start + dur + 90 > nextStart || start + dur > due) continue;
    if (scheduleCheck(g, ac.id, 'A', start, x.from, { auto: true, dropLegs: true }).ok) return true;
  }
  return false;
}

/** First gap of at least the C-check length before `due`, preferring November–March. */
export function suggestC(g: GameState, ac: Aircraft, due: Minute): Gap | null {
  const need = durationOf(ac, 'C') + DAY;
  const gaps = groundGaps(g, ac, g.now + DAY, due, true).filter((x) => x.to - x.from >= need);
  const winter = gaps.find((x) => {
    const m = toDate(x.from).getUTCMonth();
    return m >= 10 || m <= 2;
  });
  return winter ?? gaps[0] ?? null;
}

/** Finished or cancelled maintenance records are kept for half a year (Gantt and history), then dropped. */
function pruneMaintenance(g: GameState): void {
  for (const m of Object.values(g.maintenance)) if ((m.status === 'done' || m.status === 'cancelled') && m.end < g.now - 180 * DAY) delete g.maintenance[m.id];
}

/** Daily: auto-plan A-checks (policy), C-check warnings at 90/60/30 days, forced checks for grounded aircraft. */
export function planChecks(g: GameState): void {
  pruneMaintenance(g);
  for (const ac of Object.values(g.fleet)) {
    if (ac.status === 'delivering' || ac.status === 'stored' || ac.status === 'leasedOut') continue;
    const st = checkStatus(g, ac);
    // A-check.
    // v0.16.3 checks stretched towards the tolerance while the company digs out of debt (finance/distress.ts): planned
    // later, due later (never past the 10 % the authority allows).
    const stretch = checkStretch(g);
    const aDue = st.aDue + Math.round((stretch.dueX - 1) * BAL.aCheckDays * DAY);
    if (!st.nextA && (st.aUsed >= stretch.planAt || aDue - g.now <= BAL.planAheadDays * DAY)) {
      const booked = g.company.policies.autoMaintenance && planA(g, ac, Math.max(aDue, g.now + DAY));
      if (!booked && st.aDue - g.now <= 7 * DAY && (ac.maint.aWarned ?? 0) < g.now - 3 * DAY) {
        ac.maint.aWarned = g.now;
        pushMessage(g, {
          tone: 'warn', cat: 'tech', title: `A-check due: ${ac.reg}`,
          body: `Due ${fmtDate(st.aDue)} (${Math.max(0, st.aHoursLeft)} FH left)${g.company.policies.autoMaintenance ? ' and no ground slot is free' : ''}. Book it on the Fleet screen or free the aircraft for a night.`,
          ref: { kind: 'aircraft', id: ac.id }, ...cardMeta(checkCard(g, ac.id) ?? noSlotCard(g, ac.id)),
        });
      }
    }
    // C-check warnings (never auto-booked).
    if (!st.nextC) {
      // One message per threshold crossed (90, 60, 30 days): the tightest one reached, once.
      const days = Math.floor((st.cDue - g.now) / DAY);
      const w = Math.min(...BAL.cWarnDays.filter((x) => days <= x));
      if (Number.isFinite(w) && (ac.maint.cWarned ?? Infinity) > w) {
        ac.maint.cWarned = w;
        const s = suggestC(g, ac, st.cDue);
        const dur = typeOf(ac.typeId).cCheckDays;
        pushMessage(g, {
          tone: w <= 30 ? 'bad' : 'warn', cat: 'tech', title: `C-check due in ${Math.max(0, days)} days: ${ac.reg}`,
          body: `${dur} days at an MRO hub (${C_HUBS[typeOf(ac.typeId).family].map((h) => h.city).join(' or ')}), due ${fmtDate(st.cDue)}. ${s ? `Free window: ${fmtDayRange(s.from, s.to)}${s.to - s.from > 60 * DAY ? ' (open)' : ''}.` : 'No free window yet: plan around your contracts.'} Winter checks cost no summer revenue.`,
          ref: { kind: 'aircraft', id: ac.id }, ...cardMeta(checkCard(g, ac.id)),
        });
      }
    }
    if (st.grounded) v09Stats(g).lastOverdue = g.now;
    if (st.grounded && ac.status === 'available' && !ac.flightId) forceCheck(g, ac, st);
  }
}

/** Grounded past tolerance: book the overdue check at once (here if possible, else at home after a ferry). */
function forceCheck(g: GameState, ac: Aircraft, st: CheckStatus): void {
  const kind: 'A' | 'C' = st.cUsed > 1 + BAL.overdueTolerance ? 'C' : 'A';
  if (nextPlanned(g, ac.id, kind)) return;
  // v0.7.2 an overdue C-check goes to the nearest hub for the family (a ferry permit).
  const hubs = C_HUBS[typeOf(ac.typeId).family];
  const near = [...hubs].sort((a, b) => blockMinutes(ac.typeId, ac.at, a.code) - blockMinutes(ac.typeId, ac.at, b.code))[0];
  const at = checkAirportOk(g, kind, ac.at, ac.id) ? ac.at : kind === 'C' && near ? near.code : g.company.homeBase;
  const dur = durationOf(ac, kind);
  const start = g.now + (at === ac.at ? 60 : BAL.ferryLeadMin + typeOf(ac.typeId).turnMin + blockMinutes(ac.typeId, ac.at, at));
  const all = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled' && f.std < start + dur + 60);
  // r3-fix route rotations go to another aircraft or a sub-charter, not cancelled on the day with EU261.
  const routeOff = all.filter((f) => routeFree(g, f));
  const released = routeOff.length && netHooks.releaseRoutes ? netHooks.releaseRoutes(g, routeOff) : [];
  const legs = all.filter((f) => !routeOff.includes(f));
  if (legs.length) cancelLegs(g, legs, `${ac.reg} grounded`, 0);
  const r = kind === 'C' && cHubAt(typeOf(ac.typeId).family, at) ? bookCCheck(g, ac.id, at, start, true) : scheduleCheck(g, ac.id, kind, start, at, { forced: true });
  if (released.length) netHooks.coverRoutes?.(g, released, ac.reg, start, start + dur);
  if (r.ok) pushMessage(g, { tone: 'bad', cat: 'tech', title: `${ac.reg} grounded for its ${kind}-check`, body: `The check was overdue. ${legs.length ? `${legs.length} legs cancelled.` : 'No legs cancelled.'}${released.length ? ` ${released.length} route round trip${released.length === 1 ? '' : 's'} moved off it.` : ''}`, ref: { kind: 'aircraft', id: ac.id }, problem: { kind: 'grounded', ref: { kind: 'aircraft', id: ac.id } }, hurt: { money: 0, pax: 0, delayMin: 0, level: legs.length ? 'high' : 'low' } });
}

// ---------- events ----------

let maintStartHook: ((g: GameState, m: MaintenanceEvent) => void) | null = null;
/** v0.7.3 a crew rest refit added to a C-check is fitted when the check ends (cabin.ts onRestFitEnd). */
let restFitHook: ((g: GameState, m: MaintenanceEvent) => void) | null = null;
export function setRestFitHook(f: (g: GameState, m: MaintenanceEvent) => void): void {
  restFitHook = f;
}
/** Route flights an aircraft can hand over in a window (for C-check windows and booking). Pure. */
export function routeFree(g: GameState, f: Flight): boolean {
  return !!netHooks.routeFree?.(g, f);
}
let maintEndHook: ((g: GameState, m: MaintenanceEvent) => void) | null = null;
/** v0.7: cabin.ts (refit end) and leaseReturn.ts (return check start and end) hook in here. */
export function setMaintHooks(start: (g: GameState, m: MaintenanceEvent) => void, end: (g: GameState, m: MaintenanceEvent) => void): void {
  const s0 = maintStartHook;
  const e0 = maintEndHook;
  maintStartHook = (g, m) => {
    s0?.(g, m);
    start(g, m);
  };
  maintEndHook = (g, m) => {
    e0?.(g, m);
    end(g, m);
  };
}

/** 'maint.start': the aircraft goes into the hangar (waits for a late arrival or an AOG fix first). */
export function onMaintStart(g: GameState, ev: SimEvent): void {
  const m = g.maintenance[ev.id];
  if (!m || m.ev !== ev.v || m.status !== 'planned') return;
  const ac = g.fleet[m.aircraftId];
  if (!ac) return;
  let ready = g.now;
  if (ac.flightId) {
    const f = g.flights[ac.flightId];
    ready = f ? (f.eta ?? f.sta) + 30 : g.now + 60;
  } else if (ac.status === 'aog' || ac.status === 'maintenance') {
    const cur = ac.maintId ? g.maintenance[ac.maintId] : undefined;
    ready = cur && cur.end > g.now ? cur.end : g.now + 60;
  } else if (ac.at !== m.at) {
    // Not there: wait for the leg that brings it in; with none (or two days past the booked start) give the slot
    // up for the planner.
    const inbound = flightsOf(g, ac.id).find((f) => f.status === 'scheduled' && f.to === m.at && f.std < g.now + DAY);
    if (g.now - (m.bookedStart ?? m.start) > 2 * DAY || !inbound) return missCheck(g, m, `${ac.reg} is at ${ac.at}, not ${m.at}`);
    ready = Math.max(g.now + 30, inbound.std + inbound.delay + inbound.block + 30);
  }
  if (ready > g.now) {
    const dur = m.end - m.start;
    m.start = ready;
    m.end = ready + dur;
    m.ev++;
    schedule(g, m.start, 'maint.start', m.id, m.ev);
    retimeHome(g, m);
    touchFlights(g);
    return;
  }
  m.status = 'inWork';
  ac.status = 'maintenance';
  ac.maintId = m.id;
  // v0.9 round 4: "on time" is judged at induction (the calendar keeps running during the check).
  if (m.kind === 'C') m.onTime = checkStatus(g, ac).cUsed <= 1;
  // v0.7: a refit is paid when the work starts (return costs: leaseReturn.ts).
  if (m.kind === 'refit') post(g, 'refit', -m.cost);
  if (m.kind === 'return') maintStartHook?.(g, m);
  schedule(g, m.end, 'maint.end', m.id, m.ev);
  touchFlights(g);
}

/** 'maint.end': counters reset, cost posted, back in service. */
export function onMaintEnd(g: GameState, ev: SimEvent): void {
  const m = g.maintenance[ev.id];
  if (!m || m.ev !== ev.v || m.status !== 'inWork') return;
  m.status = 'done';
  const ac = g.fleet[m.aircraftId];
  if (m.kind === 'refit' || m.kind === 'return') {
    if (ac && ac.maintId === m.id) ac.maintId = null;
    if (ac && (ac.status === 'maintenance' || ac.status === 'aog')) ac.status = 'available';
    touchFlights(g);
    maintEndHook?.(g, m);
    return;
  }
  if (m.kind === 'paint') {
    // v0.5.1: client paint-in / strip (paint.ts: cost, livery, invoice, message). v0.26 new registration marks (rereg.ts).
    if (m.rereg) endRereg(g, m);
    else onPaintEnd(g, m);
    if (ac && ac.maintId === m.id) ac.maintId = null;
    if (ac && (ac.status === 'maintenance' || ac.status === 'aog')) ac.status = 'available';
    touchFlights(g);
    return;
  }
  if (m.kind === 'AOG') post(g, 'maintenance', -m.cost);
  else post(g, 'checks', -m.cost);
  touchFlights(g);
  if (!ac) return;
  const mc = ac.maint;
  // v0.9 achievements: a C-check finished inside its interval; the first AOG away from base fixed without
  // handing a leg to another operator meanwhile.
  const v = v09Stats(g);
  if (m.kind === 'C' && (m.onTime ?? checkStatus(g, ac).cUsed <= 1)) v.cOnTime++;
  if (m.kind === 'AOG' && m.at !== g.company.homeBase && !(g.stats.subLog ?? []).some((t) => t >= m.start - 6 * 60 && t <= g.now + DAY)) v.outstationFix = (v.outstationFix ?? 0) + 1;
  if (m.kind === 'A' || m.kind === 'C') {
    mc.fhSinceA = 0;
    mc.lastA = g.now;
    mc.deferred *= 0.3;
    delete mc.aWarned;
  }
  if (m.kind === 'C') {
    mc.fhSinceC = 0;
    mc.lastC = g.now;
    mc.deferred = 0;
    delete mc.cWarned;
  }
  if (m.kind === 'AOG') mc.deferred *= 0.7;
  if (ac.maintId === m.id) ac.maintId = null;
  if (ac.status === 'maintenance' || ac.status === 'aog') ac.status = 'available';
  if (m.kind === 'C' && m.restFit) restFitHook?.(g, m);
  // v0.26 new registration marks put on during the check.
  if (m.rereg) endRereg(g, m);
  pushMessage(g, {
    tone: m.kind === 'AOG' ? 'good' : 'info', cat: 'tech',
    title: m.kind === 'AOG' || m.kind === 'line' ? `${ac.reg} back in service` : `${m.kind}-check done: ${ac.reg}`,
    body: m.kind === 'AOG' ? `${m.cause ?? 'Fault'} fixed at ${m.at}. Repair ${usd(m.cost)}.` : m.kind === 'line' ? `${m.cause ?? 'Line maintenance'}: done at ${m.at}.` : `${ac.reg} is released to service at ${m.hub ? m.hub.name : m.at}. ${usd(m.cost)}.${homeText(g, m)}`,
    ref: { kind: 'aircraft', id: ac.id },
  });
}

/** v0.7.2 the ferry home after a hub C-check leaves BAL.v072.cHub.homeAfterMin after the check ends (retimed when it moves). */
function retimeHome(g: GameState, m: MaintenanceEvent): void {
  const legs = (m.homeIds ?? []).map((id) => g.flights[id]).filter((f): f is Flight => f?.status === 'scheduled');
  if (!legs.length) return;
  const shift = m.end + BAL.v072.cHub.homeAfterMin - legs[0].std;
  if (shift <= 0) return;
  for (const f of legs) retimeFlight(g, f, f.std + shift, f.sta + shift);
}

const homeText = (g: GameState, m: MaintenanceEvent) => {
  const f = m.homeIds?.map((id) => g.flights[id]).find((x) => x?.status === 'scheduled');
  return f ? ` Ferrying home ${fmtDay(f.std)} ${fmtTime(f.std)} UTC.` : '';
};

// ---------- AOG ----------


/** AOG at departure: the aircraft is grounded at the gate, the clock pauses and the recovery decision opens. */
export function startAog(g: GameState, ac: Aircraft, f: Flight): void {
  // v0.19.4 the ETOPS reliability programme's spares and engineer on call: fixed away as fast as at home.
  const out = !engineersAt(g, ac.id, f.from) && !relFactors(g, ac).noOutstation;
  // v0.25 the fault first, then its own repair time and cost (the same three rolls as before): a tyre is hours, a
  // tug's damage days. Away from our engineers it takes longer, less so at a big airport with spares pools and MROs.
  const fault = pick(g, AOG_FAULTS);
  const big = (AIRPORT_BY_CODE[f.from]?.size ?? 0) >= 3;
  const away = out ? (big ? 1 + (BAL.aogOutstation - 1) * fault.bigStationFactor : BAL.aogOutstation) : 1;
  const hours = int(g, fault.hours[0], fault.hours[1]) * away;
  const m: MaintenanceEvent = {
    id: nextId(g, 'mx'), aircraftId: ac.id, kind: 'AOG', at: f.from, start: g.now, end: g.now + Math.round(hours * 60),
    cost: Math.round(range(g, fault.cost[0], fault.cost[1]) / 100) * 100, status: 'inWork', planned: false, cause: fault.cause, ev: 0,
  };
  g.maintenance[m.id] = m;
  ac.status = 'aog';
  ac.maintId = m.id;
  schedule(g, m.end, 'maint.end', m.id, m.ev);
  stats(g).aogs++;
  noteIncident(g, 'aog');
  requestPause('aog');
  aogDecision(g, ac, f, m);
  touchFlights(g);
}

/** Changes an AOG repair's end (AOG team flown in). */
export function setAogEnd(g: GameState, m: MaintenanceEvent, end: Minute): void {
  m.end = Math.max(g.now + 30, end);
  m.ev++;
  schedule(g, m.end, 'maint.end', m.id, m.ev);
}
