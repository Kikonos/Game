// Flight execution state machine (B3). DESIGN.md §5.5.
// Conventions: std/sta are the current schedule (delays move them through retimeFlight); `schedStd` keeps the
// original STD; `delay` is a hold at the gate not folded into std (crew wait, decision pending, a short delay to
// the last leg of a duty under way). A hold never lets a leg slip entirely into the past: contracts treats such
// legs as gone and plans a duplicate.

import { noteBooked } from './booked';
import { BAL } from '../core/balance';
import { cancelFlight, flightsOf, removeFlights, retimeFlight, subcharterFlights, touchFlights, touchStatus, touchTickets } from '../core/entities';
import { cashOnly, invoice, post } from '../core/ledger';
import { noteRouteSub, ROUTE_COST_CATS, routeCancelLoss, routeLegCost } from '../network/costs';
import { pushMessage } from '../core/messages';
import { blockMinutes, typeOf } from '../core/perf';
import { schedule } from '../core/queue';
import { chance, next, pick, range } from '../core/rng';
import { DAY, fmtDateTime, fmtDuration, fmtTime, monthKey, toDate } from '../core/time';
const city = (code: string): string => AIRPORT_BY_CODE[code]?.city ?? code;
import type { ActionResult, Aircraft, Contract, Duty, Flight, GameState, MaintenanceEvent, Message, MessageCat, Minute, Rival, SimEvent, WorldEvent } from '../core/types';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { distance } from '../core/geo';
import { noteLostLegs } from '../contracts/billing';
import { isSoft, route, routeMinutes } from '../contracts/plan';
import { farOutstation, relinkPositioning, ticketLead } from '../contracts/schedule';
import { ticketBlock } from './commercial';
import { applyDiscretion, boardCrew, crewControl, crewIssuesFor, dropStraySpares, flightCrewStatus, guardDuty, rerosterFrom, restPlan, seatRiders, crewSeatsBlocked, restSeatsBlocked, setClosedWaitHook, setRestDelayHook } from '../crew';
import { fdpLimitAt, standsBy } from '../crew/timeline';
import { dutyLegality } from '../crew/duties';
import { cue } from '../core/cues';
import { markTech, noteDispatch, techHit } from '../core/techLog';
import { etopsCheckChance, relFactors } from './etopsRel';
import { v09Stats } from '../crew/dayPlan';
import { confirmAlarm } from '../crew/selfCheck';
import { requestPause } from '../core/pause';
import { problemFor } from '../problems';
import { hurtProse } from '../problems/types';
import { noteIncident } from './company';
import { noApprovalAtGate } from './approvalGate';
import { deliveryWaitDay } from './delivery';
import { crewReadyAt, crewShortDecision, hasOpenDecision } from './events';
import { aogChance, isGrounded, missCheck, startAog } from './maintenance';
import { ageF, ageOf, bumpReliable, contractOf, isBaseLeg, isRevenue, stats, turnOf, usd } from './util';
import { bumpClient, forgiveDelay, LEVEL_NAME, levelOf, statsV08 } from '../contracts/relations';
import { cancelForceMajeure, closedAirport, closedAtDeparture, closedUntil, closureCause, payWarRisk, permitOf, rerouteAtDeparture, strandedAsk, strikeDelay, waitAtGate, whiteout } from './world';
import { isActive, noteHiredThem } from '../contracts/rivals';
import { atGate, curfewAtGate, delayCard, RUSH_MAX, rollEnRoute } from './disrupt';
import { clearOfCurfews, inCurfew } from '../core/curfew';
import { delayOf, excusedLate, latePenalty } from './latePolicy';
import { pmCostX, pmFactors } from './pm';
import { countPax } from './milestones';
import { passengerLetter } from './letters';
import { continentAt, localCharterOf, rivalById } from './localCharter';

/** v0.7.1: the problem ref and hurt snapshot of a message about legs lost or handed over (after the fact). */
function penaltyMeta(g: GameState, rev: Flight[], money: number): Pick<Message, 'problem' | 'hurt'> {
  const k = rev[0] ? contractOf(g, rev[0]) : undefined;
  const pax = rev.reduce((n, f) => n + (f.pax ?? 0), 0);
  return { problem: k ? { kind: 'penalty', ref: { kind: 'contract', id: k.id } } : undefined, hurt: { money, pax, delayMin: 0, level: money >= BAL.crewControl.hurtLowUsd || pax >= BAL.crewControl.hurtLowPax ? 'high' : money || pax ? 'low' : 'none' } };
}

// ---------- schedule changes ----------

// v0.12.1 delayOf lives in latePolicy.ts (with the late-leg rule); re-exported for the callers.
export { delayOf };

/** Original scheduled arrival (before ops delays). */
export const schedSta = (f: Flight): Minute => f.sta - (f.std - (f.schedStd ?? f.std));

/**
 * v0.9 round 5: an aircraft is never scheduled in two places at once. After a delay has rippled through the legs it
 * could follow by location (recover stops where the chain breaks: a wave of another programme the delayed trip now
 * overlaps), any scheduled leg still departing before the one before it has landed and turned moves behind it, in
 * departure order. The crew module reads duties from the flights, so a duty's legs stay in time order and its report
 * before its first departure (a crew-wait of a day over the next day's base waves flew a leg with its crew elsewhere).
 */
export function settleOverlaps(g: GameState, ac: Aircraft): number {
  const legs = flightsOf(g, ac.id).filter((x) => x.status === 'scheduled').sort((a, b) => a.std - b.std);
  const turn = turnOf(ac);
  let n = 0;
  let prev: Flight | undefined;
  const here = ac.flightId ? null : ac.at;
  let fromHere = false;
  // v0.27 where each job's legs now land (job|station → latest arrival), of the legs taken in order (not those left
  // at their time below): a job's leg out of a station never stays before its own inbound to it lands.
  const inbound = new Map<string, Minute>();
  const keep = (f: Flight) => {
    if (f.contractId) inbound.set(`${f.contractId}|${f.to}`, Math.max(inbound.get(`${f.contractId}|${f.to}`) ?? -Infinity, f.sta));
  };
  for (const f of legs) {
    if (!prev) {
      prev = f;
      fromHere = f.from === here;
      keep(f);
      continue;
    }
    // v0.12.1 the empty leg that takes the aircraft from where it stands, behind legs that leave from where it is not
    // (they wait for it at their gate): it leads, nothing pushes it behind them.
    if (!fromHere && here && f.from === here && f.kind === 'positioning') {
      prev = f;
      fromHere = true;
      keep(f);
      continue;
    }
    // v0.12.1 by place as well as time (seed 9: RIX–BUD pushed behind a landing at Varna; seed 2: four copies of one
    // LHR–LGW empty leg stacked end to end, the passengers' leg behind them). An empty leg that repeats the one before
    // it is a copy: relink removes it, it pushes nothing. Any other leg leaving from elsewhere waits for the empty
    // move relink puts in between (its block and two turns).
    const broken = prev.to !== f.from;
    if (broken && f.kind === 'positioning' && f.from === prev.from && f.to === prev.to) continue;
    const ready = prev.sta + turn + (broken ? emptyMoveMin(ac.typeId, prev.to, f.from) + turn : 0);
    if (f.std < ready) {
      // v0.23.2 (9H-VZH) never a passenger leg behind an empty move that does not lead to it, past the lateness it may
      // have (lateCap): it keeps its time and is given up at its own departure if the aircraft is still away. Pushed
      // behind the ferry's legs, Virgin's waves stood two days late in the middle of the night, and were flown so.
      // v0.27 (MLA routes bot, BM351/BM352) not when its own job's inbound to that station was moved past it: the
      // route's return then stood before its outbound landed (route-turn). It follows; given up at departure as before.
      const own = f.contractId ? inbound.get(`${f.contractId}|${f.from}`) : undefined;
      if (broken && isRevenue(f) && ready - (f.schedStd ?? f.std) - (f.lateOk ?? 0) > lateCap(g, f) && !(own !== undefined && own + turn > f.std)) continue;
      moveFlight(g, f, ready, 'Late inbound aircraft');
      n++;
    }
    prev = f;
    keep(f);
  }
  return n;
}

/** v0.12.1 the lateness each leg gained since `before` (a wait that is not ours, and its knock-on) is excused. */
export function excuseGrowth(before: Map<Flight, number>): void {
  for (const [x, was] of before) {
    const more = delayOf(x) - was;
    if (more > 0 && x.status === 'scheduled') x.excused = (x.excused ?? 0) + more;
  }
}

/** v0.12.1 block minutes of the empty move from → to (fuel stops included; the great-circle block without a route). Pure. */
function emptyMoveMin(typeId: string, from: string, to: string): number {
  const r = route(typeId, from, to);
  return r ? routeMinutes(r) : blockMinutes(typeId, from, to);
}

/**
 * v0.12.1 a leg moved `shift` minutes later by its own client (a favour asked, their late change): the schedule moves
 * with it, so the lateness is theirs: no delay penalty or compensation, not late for on-time or reliability. It reads
 * "Client's request (name)" on the flight card.
 */
export function clientMoved(f: Flight, shift: number, name: string): void {
  if (shift <= 0) return;
  f.schedStd = (f.schedStd ?? f.std) + shift;
  f.asked = { min: (f.asked?.min ?? 0) + shift, by: name };
  f.delayReason = `Client's request (${name})`;
}

/** Moves a scheduled leg to `std` (block kept), remembering the original STD. */
export function moveFlight(g: GameState, f: Flight, std: Minute, reason?: string): void {
  if (f.status !== 'scheduled') return;
  f.schedStd ??= f.std;
  f.delay = 0;
  if (reason) f.delayReason = reason;
  markTech(f, reason);
  retimeFlight(g, f, std, std + f.block);
}

/**
 * Holds a departure `min` minutes without re-planning (same event version). Once the leg could no longer arrive
 * on its schedule the hold is folded into std (a retime that pushes the later legs as far as turn minima need),
 * so it stays visible to the other modules.
 */
export function holdFlight(g: GameState, f: Flight, min: number): void {
  f.heldAt ??= g.now;
  if (f.sta <= g.now + min) return ripple(g, f, g.now + min);
  f.delay += min;
  schedule(g, g.now + min, 'flight.dep', f.id, f.ev);
  pushBehindHold(g, f);
  touchFlights(g);
}

/**
 * v0.30.1 (seed 2 CS-TIH, seed 3 CS-TBL) the aircraft's later legs that would now leave before the held leg lands
 * and turns move behind it (only as far as the turn needs, nothing dropped) when the first of them is an empty leg.
 * The held leg and its crew keep their schedule. Without it the empty leg home after a sub-chartered return stood
 * planned before the held inbound landed (its crew's report with it).
 */
function pushBehindHold(g: GameState, f: Flight): void {
  const ac = f.aircraftId ? g.fleet[f.aircraftId] : undefined;
  if (!ac) return;
  const all = flightsOf(g, ac.id).filter((x) => x.status === 'scheduled');
  const later = all.slice(all.indexOf(f) + 1);
  const ready = f.sta + f.delay + turnOf(ac);
  // A passenger leg after it (most often the next leg of the same duty) is retimed when the held leg lands, as before:
  // moved at every 30 min of a crew wait, its duty and the standby cover planned around it churned (seed 2, 5 Sep).
  if (!later.length || later[0].std >= ready || isRevenue(later[0])) return;
  applyHold(g, recover(g, ac, later, f.to, ready, f, false), 'Late inbound aircraft');
}

/** Re-queues a departure without touching the schedule (no revision bump, so nobody re-plans around it). */
function quietHold(g: GameState, f: Flight, min: number): void {
  f.heldAt ??= g.now;
  if (f.sta <= g.now + min) return ripple(g, f, g.now + min);
  f.delay += min;
  schedule(g, g.now + min, 'flight.dep', f.id, f.ev);
  pushBehindHold(g, f);
}

/** How long a departure has been held at the gate by ops (crew wait, decisions). */
const heldFor = (g: GameState, f: Flight) => (f.heldAt === undefined ? 0 : g.now - f.heldAt);

function plannedChecks(g: GameState, acId: string, from: Minute): MaintenanceEvent[] {
  return Object.values(g.maintenance)
    .filter((m) => m.aircraftId === acId && m.status === 'planned' && m.start >= from)
    .sort((a, b) => a.start - b.start);
}

/** How late (vs the original STD) a rotation may start before recovery drops it instead: base waves 6 h, trips 24 h. */
export function lateCap(g: GameState, f: Flight): number {
  if (!isRevenue(f)) return Infinity;
  if (isBaseLeg(g, f)) return BAL.holdMax;
  // v0.12.1 an evacuation or repatriation waits a day longer: late beats not at all for the people waiting.
  // v0.12.1 a world tour waits three days: its stops absorb a late leg, and dropping one ends the tour for its guests.
  const k = contractOf(g, f);
  if (k?.archetype === 'worldTour') return 3 * BAL.tripHoldMax;
  return waitsFirst(k) ? BAL.tripHoldMax + BAL.missionHoldExtra : BAL.tripHoldMax;
}

/** v0.12.1 work whose passengers would rather leave late than not at all: evacuations, repatriations, relief, medical. */
const WAIT_FIRST = new Set<string>(['evacuation', 'repatriation', 'humanitarian', 'medical']);
export const waitsFirst = (c: Contract | undefined): boolean => !!c && WAIT_FIRST.has(c.archetype);

/** Where the aircraft's crews are based for this leg: the client base of a base programme, else our home base. */
export function stationOf(g: GameState, f: Flight): string {
  const c = contractOf(g, f);
  return c?.pattern.kind === 'base' ? c.pattern.base : g.company.homeBase;
}

/** The leg that brought the aircraft where it is: airborne now, else the last one flown (legs fly in STD order). */
function lastFlown(g: GameState, ac: Aircraft): Flight | undefined {
  if (ac.flightId) return g.flights[ac.flightId];
  const legs = flightsOf(g, ac.id);
  for (let i = legs.length - 1; i >= 0; i--) if (legs[i].status === 'done') return legs[i];
  return undefined;
}

/** What recovery keeps or drops whole; `rev` is the revenue leg whose lateness decides (null: empty legs only). */
interface Unit {
  legs: Flight[];
  rev: Flight | null;
}

/**
 * The unit starting at `legs[i]`: the empty legs leading to the next revenue leg, that leg, and the revenue legs
 * of the same contract that continue it until the aircraft is back at its origin or its station (a base wave out
 * and back, a round trip, a tour). Pure.
 */
function unitAt(g: GameState, legs: Flight[], i: number): Unit {
  const out: Flight[] = [];
  let j = i;
  for (; j < legs.length && !isRevenue(legs[j]); j++) {
    if (out.length && legs[j].from !== out[out.length - 1].to) return { legs: out, rev: null };
    // v0.14.1 (CREW-2) nor are empty legs days apart one move: a ferry home on 27 Nov and the move out to the next job
    // on 10 Dec chained by airport, and the crew card on the ferry counted (and Cancel cancelled) that job's flights.
    if (out.length && legs[j].std - out[out.length - 1].sta > 2 * DAY) return { legs: out, rev: null };
    out.push(legs[j]);
  }
  if (j >= legs.length || (out.length && legs[j].from !== out[out.length - 1].to)) return { legs: out, rev: null };
  // v0.12.1 empty legs days before the revenue leg are no part of it (a positioning on 15 Nov read "498 passengers,
  // $80K penalty" for a trip on 19 Dec): they move, or wait, on their own.
  if (out.length && legs[j].std - out[out.length - 1].sta > 2 * DAY) return { legs: out, rev: null };
  const rev = legs[j];
  const station = stationOf(g, rev);
  out.push(rev);
  let at = rev.to;
  for (let k = j + 1; k < legs.length && at !== rev.from && at !== station && out.length < 12; k++) {
    const y = legs[k];
    if (!isRevenue(y) || y.from !== at || y.contractId !== rev.contractId) break;
    out.push(y);
    at = y.to;
  }
  return { legs: out, rev };
}

/** The unit a scheduled leg starts (itself and what goes with it). Pure. */
export function unitOf(g: GameState, ac: Aircraft, f: Flight): Flight[] {
  const legs = flightsOf(g, ac.id).filter((x) => x.status === 'scheduled');
  const i = legs.indexOf(f);
  return i < 0 ? [f] : unitAt(g, legs, i).legs;
}

/**
 * v0.14.1 (OPS-1) where recovery puts a leg the aircraft reaches at `ready`: its own time, or, pushed later, the first
 * departure after `ready` that leaves and lands outside the night curfews (S1027: BLU923 DUS–FNC rippled to 01:55 local
 * inside the Düsseldorf ban, the empty move into it then planned after it, the chain broken). Pure.
 */
const movedTo = (y: Flight, ready: Minute): Minute => (ready > y.std ? clearOfCurfews(y.from, y.to, ready, y.block) : y.std);

/** Minutes the unit's revenue leg would leave beyond `cap` when the aircraft is ready at `ready` (≤ 0: fine). Pure. */
function overCap(u: Unit, ready: Minute, turn: number, cap: number): number {
  if (!u.rev) return 0;
  let t = ready;
  for (const y of u.legs) {
    const std = movedTo(y, t);
    if (y === u.rev) return std - (y.schedStd ?? y.std) - (y.lateOk ?? 0) - cap;
    t = std + y.block + turn;
  }
  return 0;
}

export interface HoldPlan {
  moves: { f: Flight; std: Minute }[];
  cancels: Flight[];
  checks: { m: MaintenanceEvent; start: Minute }[];
  /** Planned checks the aircraft can no longer make (cancelled for re-planning). */
  dropChecks: MaintenanceEvent[];
}

/** How far past its booked start a planned check may slip behind a late aircraft before the slot is given up. */
const CHECK_SLIP = 2 * DAY;

/**
 * Recovery when the aircraft is ready at `at` from `ready`: legs move so each departs a turn after the previous
 * arrival, planned checks shift behind. A unit (wave, trip) whose revenue leg would leave later than its cap
 * (base 6 h, trip 24 h past its original STD) is dropped whole, and the units after it keep their times. Stops
 * where the chain breaks (an empty leg contracts still has to re-link). Pure.
 */
function recover(g: GameState, ac: Aircraft, legs: Flight[], at: string, ready: Minute, inbound: Flight | undefined, capped = true): HoldPlan {
  const turn = turnOf(ac);
  const plan: HoldPlan = { moves: [], cancels: [], checks: [], dropChecks: [] };
  // v0.7.1: a soft positioning leg the planner booked against stale anchors (a held leg hides behind an AOG's
  // maintenance node) can sit between a wave's out and back in departure order. Off the chain it is left to
  // relinkPositioning, never allowed to break the ripple between the legs around it.
  {
    const kept: Flight[] = [];
    let loc = at;
    for (const x of legs) {
      if (x.from !== loc && x.kind === 'positioning' && isSoft(g, x)) continue;
      kept.push(x);
      if (x.from === loc) loc = x.to;
    }
    legs = kept;
  }
  const checks = legs.length ? plannedChecks(g, ac.id, legs[0].std) : [];
  let ci = 0;
  let loc = at;
  // A check the aircraft would reach late moves behind it, up to two days past its booked start; beyond that, or
  // when the chain no longer leads there, the slot is given up (the planner re-books, the player is warned).
  const shiftChecks = (before: Minute) => {
    while (ci < checks.length && checks[ci].start < before) {
      const m = checks[ci++];
      if (m.start >= ready) {
        ready = Math.max(ready, m.end);
        continue;
      }
      if (m.at !== loc || ready - (m.bookedStart ?? m.start) > CHECK_SLIP) {
        plan.dropChecks.push(m);
        continue;
      }
      plan.checks.push({ m, start: ready });
      ready += m.end - m.start;
    }
  };
  for (let i = 0; i < legs.length; ) {
    const x = legs[i];
    shiftChecks(x.std);
    // v0.12.1 where the chain breaks (the aircraft is not where x leaves), the empty move relink puts in is counted
    // (its block and a turn), so the legs it can no longer reach are dropped now, as the card said (S1027: an AOG card
    // promised "4 legs cancelled", the answer cancelled none and the trip was cancelled at the gate a day later).
    if (x.from !== loc) {
      ready += emptyMoveMin(ac.typeId, loc, x.from) + turn;
      loc = x.from;
    }
    if (x.std >= ready && !x.delay) break;
    const u = unitAt(g, legs, i);
    // Away from the station, the leg continuing the one that brought the aircraft here (a wave's return, a tour)
    // brings the aircraft and its passengers home: it is never dropped for lateness.
    const cont = i === 0 && u.legs[0] === u.rev && x.from !== stationOf(g, x) && !!inbound && isRevenue(inbound) && inbound.to === x.from && inbound.contractId === x.contractId;
    if (capped && !cont && u.rev && overCap(u, ready, turn, lateCap(g, u.rev)) > 0) {
      // v0.14 the empty move out of a far outstation that leads to a dropped unit stays when the work after that unit
      // leaves from where the move goes (the next wave of the base it was flying to): only the unit's revenue legs are
      // dropped and the move goes on. Dropped with the wave, it was planned anew for the next one, new legs and no crew
      // each time (CS-TIF's ferry Manila–Riga, 12 copies in a month, each a "late change" crew alarm, the aircraft never
      // left). A move from a near station is still handed back (planned again as late as the next wave allows).
      const k = u.legs.indexOf(u.rev);
      const next = legs[i + u.legs.length];
      if (k > 0 && next && u.legs[k - 1].to === next.from && farOutstation(g, u.legs[0].from)) {
        plan.cancels.push(...u.legs.slice(k));
        for (const y of u.legs.slice(0, k)) {
          if (y !== x) shiftChecks(y.std);
          const std = movedTo(y, ready);
          plan.moves.push({ f: y, std });
          loc = y.to;
          ready = std + y.block + turn;
        }
        i += u.legs.length;
        continue;
      }
      plan.cancels.push(...u.legs);
      i += u.legs.length;
      continue;
    }
    for (const y of u.legs) {
      if (y !== x) shiftChecks(y.std);
      const std = movedTo(y, ready);
      plan.moves.push({ f: y, std });
      loc = y.to;
      ready = std + y.block + turn;
    }
    i += u.legs.length;
    if (plan.moves.length + plan.cancels.length >= 40) break;
  }
  shiftChecks(ready);
  return plan;
}

/** Recovery for the legs from `after` (excluding `skip`, taken as flown) with the aircraft ready at `at` from `ready`. Pure. */
export function planRecovery(g: GameState, ac: Aircraft, at: string, ready: Minute, after: Minute, skip?: Flight): HoldPlan {
  const legs = flightsOf(g, ac.id).filter((x) => x !== skip && x.status === 'scheduled' && x.std >= after);
  return recover(g, ac, legs, at, ready, skip ?? lastFlown(g, ac));
}

/** Recovery for these legs (in STD order) with the aircraft ready at `at` from `ready`, after `inbound`. Pure. */
export const planRecoveryOf = (g: GameState, ac: Aircraft, legs: Flight[], at: string, ready: Minute, inbound?: Flight): HoldPlan => recover(g, ac, legs, at, ready, inbound);

/** Waiting out a grounding until `readyAt` at `at` (AOG courier/team), from now. Pure. */
export const planHold = (g: GameState, ac: Aircraft, at: string, readyAt: Minute): HoldPlan => planRecovery(g, ac, at, readyAt, 0);

/**
 * v0.30 the legs a grounded aircraft keeps once `taken` go to another aircraft, a rival or are cancelled (the AOG
 * card's window, windowLegs, stops at 16 legs): they wait for the repair like the courier's legs. Pure.
 */
export function planHoldRest(g: GameState, ac: Aircraft, at: string, readyAt: Minute, taken: Flight[]): HoldPlan {
  const gone = new Set(taken.map((f) => f.id));
  const legs = flightsOf(g, ac.id).filter((x) => !gone.has(x.id) && x.status === 'scheduled');
  return recover(g, ac, legs, at, readyAt, lastFlown(g, ac));
}

function shiftCheck(g: GameState, m: MaintenanceEvent, start: Minute): void {
  const dur = m.end - m.start;
  m.start = start;
  m.end = start + dur;
  m.ev++;
  schedule(g, m.start, 'maint.start', m.id, m.ev);
}

// v0.12.1 (Goma) the world closure behind the hold or cancellation under way (underClosure), else null.
let fmCause: WorldEvent | null = null;
/** v0.12.1 (Goma) the closure under way, for messages: ' Force majeure (…): no compensation and no reliability hit.' */
const fmText = (e: WorldEvent, named = true) => ` Force majeure${named ? ` (${e.title})` : ''}: no compensation and no reliability hit.`;

/**
 * v0.12.1 (Goma, designer) runs `fn` with the closure that is the real cause for `f` (world.ts closureCause, or `e`):
 * legs cancelled meanwhile are force majeure (no compensation, no relation or reliability hit, off the MGH as
 * lostFmMin) and the lateness it adds to the aircraft's legs is excused. Without such a closure `fn` runs as usual.
 */
export function underClosure<T>(g: GameState, f: Flight, fn: () => T, e: WorldEvent | null = fmCause ?? closureCause(g, f)): T {
  if (!e) return fn();
  const was = fmCause;
  const before = new Map(f.aircraftId ? flightsOf(g, f.aircraftId).filter((x) => x.status === 'scheduled').map((x) => [x, delayOf(x)] as const) : []);
  fmCause = e;
  try {
    return fn();
  } finally {
    fmCause = was;
    if (!was) excuseGrowth(before);
  }
}

/**
 * Applies a recovery plan; dropped revenue legs are compensated and messaged once (with `subAc`, a crew wait:
 * sub-chartered instead when cheaper). Returns legs moved. v0.12.1 (Goma) under a closure: force majeure, no sub-charter.
 */
export function applyHold(g: GameState, plan: HoldPlan, reason: string, moveReason?: string, cancelReason = reason, subAc?: Aircraft): number {
  const fm = fmCause;
  if (subAc && !fm && subcharterInstead(g, subAc, plan.cancels, `${reason}: the aircraft can't make these on time.`, false)) plan.cancels = [];
  // v0.19 our own scheduled sectors: a rival flies them rather than refunding and compensating the passengers.
  if (!fm) plan.cancels = routeSubInstead(g, plan.cancels, `${reason}: the aircraft can't make these on time.`);
  const rev = plan.cancels.filter((f) => f.status === 'scheduled' && isRevenue(f));
  const pen = cancelLegs(g, plan.cancels, cancelReason, 0);
  if (rev.length) {
    const f = rev[0];
    const cap = lateCap(g, f) / 60;
    pushMessage(g, {
      tone: 'bad', cat: 'ops', title: `${rev.length} leg${rev.length > 1 ? 's' : ''} cancelled${fm ? ' (force majeure)' : ''}: ${f.no}${rev.length > 1 ? '…' : ''}`,
      body: `${fm ? fm.title : reason}: ${rev.map((x) => `${x.no} ${x.from}–${x.to}`).slice(0, 4).join(', ')}${rev.length > 4 ? '…' : ''} would leave more than ${cap} h late, so ${rev.length > 1 ? 'they were' : 'it was'} dropped to keep the rest of the schedule.${fm ? fmText(fm, false) : pen ? ` Compensation ${usd(pen)}.` : ''}`,
      ref: { kind: 'flight', id: f.id }, ...penaltyMeta(g, rev, pen),
    });
  }
  let n = 0;
  for (const { f, std } of plan.moves) {
    if (f.status !== 'scheduled') continue;
    if (std !== f.std) {
      moveFlight(g, f, std, moveReason ?? reason);
      n++;
    } else if (f.delay) {
      f.delay = 0;
      schedule(g, Math.max(g.now, f.std), 'flight.dep', f.id, f.ev);
    }
  }
  for (const { m, start } of plan.checks) if (m.status === 'planned') shiftCheck(g, m, start);
  for (const m of plan.dropChecks) if (m.status === 'planned') missCheck(g, m, `${reason}: the aircraft can't reach ${m.at} in time`);
  return n;
}

/**
 * Delays `f` to `std` and ripples to the aircraft's later legs and planned checks (turn minima kept). Ops delays
 * (`own`) put f's own unit under the lateness cap too, so a wave that would leave too late is dropped and the
 * next one keeps its time; a player's delay always moves f and only caps the legs after it. Returns later legs
 * moved (f may be cancelled: check its status).
 */
export function delayChain(g: GameState, f: Flight, std: Minute, reason: string, own = true, crewWait = false): number {
  const was = delayOf(f);
  const n = delayChain0(g, f, std, reason, own, crewWait);
  delayCues(g, f, was);
  return n;
}

/**
 * §S.3: a revenue leg crossing its contract's delay-penalty line (charter compensation, presidential standards) and
 * a leg held past 6 h (it may have to be cancelled) each chime once, as the delay crosses the line.
 */
function delayCues(g: GameState, f: Flight, was: number): void {
  if (f.status !== 'scheduled') return;
  const now = delayOf(f);
  if (was < 6 * 60 && now >= 6 * 60) cue('cancelRisk', { title: `${f.no} ${fmtDuration(now)} late: it may have to be cancelled`, body: `${f.from}–${f.to}. Open the flight to recover it.`, tone: 'bad', ref: { kind: 'flight', id: f.id } });
  else if (isRevenue(f)) {
    // v0.12.1 as the delay crosses the line the contract charges at (latePolicy: charter over 3 h, presidential
    // standards over 30 min) and only when it is ours: a world wait or ATC never chimes "delay penalty".
    const c = contractOf(g, f);
    if (!c) return;
    const line = c.requirements.standards === 'vip' ? 30 : 180;
    const exc = f.excused ?? 0;
    if (was - exc <= line && now - exc > line && latePenalty(c, f, now - exc).money > 0) cue('delayPenalty', { title: `${f.no} ${fmtDuration(now)} late: delay penalty`, body: `${c.title}: the client's delay terms apply.`, tone: 'warn', ref: { kind: 'flight', id: f.id } });
  }
}

function delayChain0(g: GameState, f: Flight, std: Minute, reason: string, own: boolean, crewWait: boolean): number {
  const ac = f.aircraftId ? g.fleet[f.aircraftId] : undefined;
  if (f.status !== 'scheduled') return 0;
  markTech(f, reason);
  std = Math.max(std, g.now);
  // v0.14.1 (OPS-1) a wait for crew, a delay the player or Crew Control picks and any empty leg's delay end outside
  // the night curfews at both ends (an empty DUS–MAN waited for crew until 02:20 local, inside the DUS ban). An ops
  // delay of a revenue leg is left to the gate, where the curfew card offers a rush, a diversion or a night stop.
  if (crewWait || !own || !isRevenue(f)) std = clearOfCurfews(f.from, f.to, std, f.block);
  if (!ac) {
    moveFlight(g, f, std, reason);
    return 0;
  }
  if (own && holdable(g, f, std)) {
    // Held at the gate: f keeps its schedule (and its crew), the legs after it ripple as usual.
    f.heldAt ??= g.now;
    f.delay = std - f.std;
    f.delayReason = reason;
    schedule(g, std, 'flight.dep', f.id, f.ev);
    touchFlights(g);
    const all = flightsOf(g, ac.id).filter((x) => x.status === 'scheduled');
    const later = all.slice(all.indexOf(f) + 1);
    const n = applyHold(g, recover(g, ac, later, f.to, std + f.block + turnOf(ac), f), reason, reason, `Recovery: ${reason}`, crewWait ? ac : undefined);
    settleOverlaps(g, ac);
    return n;
  }
  if (own) {
    const all = flightsOf(g, ac.id).filter((x) => x.status === 'scheduled');
    const legs = [f, ...all.slice(all.indexOf(f) + 1)];
    const plan = recover(g, ac, legs, f.from, std, lastFlown(g, ac));
    const mine = plan.moves.find((x) => x.f === f);
    // The first leg always takes the new time (a hold may sit on its std); the rest follow.
    if (mine) mine.std = std;
    const moved = applyHold(g, plan, reason, reason, `Recovery: ${reason}`, crewWait ? ac : undefined);
    settleOverlaps(g, ac);
    return Math.max(0, moved - (mine ? 1 : 0));
  }
  const from = f.std;
  moveFlight(g, f, std, reason);
  const n = applyHold(g, planRecovery(g, ac, f.to, f.sta + turnOf(ac), from, f), 'Schedule recovery', 'Late inbound aircraft');
  settleOverlaps(g, ac);
  return n;
}

/**
 * Workaround (crew module): retiming the last leg of a duty its crew has already reported for can release that
 * crew. An ops delay that keeps such a leg inside its own block and the duty inside its FDP limit is therefore a
 * hold at the gate, not a retime.
 */
function holdable(g: GameState, f: Flight, std: Minute): boolean {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  if (!d || d.report > g.now || d.flightIds[d.flightIds.length - 1] !== f.id) return false;
  const extra = std - (f.std + f.delay);
  return extra > 0 && std > g.now && std < f.sta && d.fdp + extra <= d.maxFdp + (d.discretion ?? 0);
}

/** Moves `f` to `std` (reason kept) and pushes the legs after it only as far as turn minima need; nothing is dropped. */
function ripple(g: GameState, f: Flight, std: Minute): void {
  const ac = f.aircraftId ? g.fleet[f.aircraftId] : undefined;
  if (!ac) return moveFlight(g, f, std);
  const all = flightsOf(g, ac.id).filter((x) => x.status === 'scheduled');
  const plan = recover(g, ac, [f, ...all.slice(all.indexOf(f) + 1)], f.from, std, lastFlown(g, ac), false);
  plan.moves = plan.moves.filter((x) => x.f !== f);
  moveFlight(g, f, std);
  applyHold(g, plan, 'Late inbound aircraft');
  settleOverlaps(g, ac);
}

// ---------- disruption plans (shared by the AOG and crew decisions) ----------

/**
 * Legs an aircraft can't fly before `readyAt` from `at`: every scheduled leg departing before it, plus the legs
 * that follow until the chain is back at `at` (so the rest of the schedule still connects). Capped at 16 legs.
 */
export function windowLegs(g: GameState, ac: Aircraft, at: string, readyAt: Minute): Flight[] {
  const out: Flight[] = [];
  let loc = at;
  for (const f of flightsOf(g, ac.id)) {
    if (f.status !== 'scheduled') continue;
    if (f.std >= readyAt && loc === at) break;
    if (f.std >= readyAt + 2 * DAY || out.length >= 16) break;
    out.push(f);
    loc = f.to;
  }
  return out;
}

/** Client compensation for cancelling these legs (contract perCancelledLeg on revenue legs). Pure. */
export function cancelCost(g: GameState, legs: Flight[]): number {
  let s = 0;
  for (const f of legs) {
    // v0.19 a route sector cancelled on the day: refunds and EU261 (network/costs.ts), not a contract penalty.
    if (f.sched) {
      s += routeCancelLoss(g, f);
      continue;
    }
    const c = contractOf(g, f);
    if (c && isRevenue(f)) s += c.penalties.perCancelledLeg;
  }
  return s;
}

/** Reliability follows performance: each revenue leg pulls it toward its outcome (on time 100, late 60, cancelled 0). */
export function legOutcome(g: GameState, outcome: number): void {
  const r = g.company.reputation.reliable;
  bumpReliable(g, (outcome - r) * BAL.reliableStep);
}

/**
 * Cancels legs with compensation; each revenue leg counts as a failed outcome (relation −2), and a player's
 * explicit cancel costs `repPerLeg` more per leg (at most 3 in total). Positioning legs are removed (contracts
 * re-plans empty legs from where the aircraft really is); ferries are cancelled. `agreed`: dropped with notice
 * under the contract (no compensation, no reliability or relation effect here). Returns the compensation paid.
 */
export function cancelLegs(g: GameState, legs: Flight[], reason: string, repPerLeg: number, agreed = false): number {
  // v0.7: a delivery ferry is never cancelled (it waits at the site instead).
  const live = legs.filter((f) => f.status === 'scheduled' && f.purpose !== 'delivery');
  if (!live.length) return 0;
  // v0.12.1 (Goma) a world closure is the cause (underClosure): force majeure, recorded as such (lostFmMin).
  if (fmCause && !agreed) {
    cancelForceMajeure(g, live, `Cancelled: ${fmCause.title}`);
    return 0;
  }
  // v0.19 route sectors pay their passengers in the network module (refunds, EU261), not here.
  const pen = agreed ? 0 : cancelCost(g, live.filter((f) => !f.sched));
  if (!agreed) noteLostLegs(g, live);
  let rev = 0;
  const empty: string[] = [];
  for (const f of live) {
    if (f.kind === 'positioning') {
      empty.push(f.id);
      continue;
    }
    cancelFlight(g, f, reason);
    if (isRevenue(f)) {
      rev++;
      if (agreed) continue;
      bumpClient(g, contractOf(g, f)?.clientId, BAL.v08.rel.cancelLeg, `Cancelled ${f.no}`);
      legOutcome(g, 0);
    }
  }
  if (empty.length) removeFlights(g, empty);
  if (pen) post(g, 'penalties', -pen);
  if (!agreed) stats(g).cancelled += rev;
  if (!agreed && rev > 0) v09Stats(g).lastCancel = g.now;
  if (rev && repPerLeg) bumpReliable(g, -Math.min(3, rev * repPerLeg));
  return pen;
}

/** Rival price for flying these legs: contract rate (wet) or pro-rata charter price, × factor. Pure. */
export function subcharterCost(g: GameState, legs: Flight[], factor: number): number {
  let s = 0;
  for (const f of legs) {
    if (!isRevenue(f)) continue;
    const c = contractOf(g, f);
    const bh = f.block / 60;
    // v0.19 our own route sector: the rival's wet rate and the fuel it now pays.
    if (f.sched) {
      const t = typeOf(f.aircraftId && g.fleet[f.aircraftId] ? g.fleet[f.aircraftId].typeId : 'b763');
      s += (t.rateBH * 1.15 + t.fuelTBH * g.market.fuelPrice) * bh * factor;
      continue;
    }
    if (c?.product.kind === 'wet') s += c.product.ratePerBH * bh * factor;
    else if (c?.product.kind === 'charter') s += (c.product.price * f.block * factor) / Math.max(f.block, c.planRevMin ?? f.block * 4);
    else s += typeOf(f.aircraftId && g.fleet[f.aircraftId] ? g.fleet[f.aircraftId].typeId : 'a320ceo').rateBH * bh * factor;
  }
  return Math.round(s);
}

/** A rival's price level (its priceFactor; 1 when unknown). */
export const rivalFactor = (g: GameState, rivalId: string): number => rivalById(g, rivalId)?.priceFactor ?? 1;

/** v0.8 rivals that can take legs of ours: active, never the contract's own client (a rival we fly for), same family when any. Pure. */
export function rivalsFor(g: GameState, typeId: string | null, legs: Flight[] = []): Rival[] {
  const c = legs.length ? contractOf(g, legs[0]) : undefined;
  const cl = c ? g.clients[c.clientId] : undefined;
  const ok = g.rivals.filter((r) => isActive(r) && (!c || (r.clientId !== c.clientId && r.id !== cl?.rivalId)));
  // v0.30.8 outside Europe the local charter market first: its own operators and any rival based on that continent
  // (was: the same European operators for a leg out of Sydney as out of Lisbon).
  const cont = continentAt(legs[0]?.from);
  const local = cont && cont !== 'EU' ? [...localCharterOf(cont), ...ok.filter((r) => continentAt(r.base) === cont)] : [];
  if (!typeId) return local.length ? local : ok;
  const fam = typeOf(typeId).family;
  const fits = (xs: Rival[]) => xs.filter((r) => r.fleet.some((x) => x.count > 0 && typeOf(x.typeId).family === fam));
  // The same family locally, else a body as big locally, else the same family anywhere, else anyone.
  const body = typeOf(typeId).body;
  const big = local.filter((r) => r.fleet.some((x) => x.count > 0 && typeOf(x.typeId).body === body));
  for (const xs of [fits(local), big, fits(ok)]) if (xs.length) return xs;
  return local.length ? local : ok;
}

/** v0.8 what a rival charges to position to the first leg and home from the last (ferry hours at 40 % of its type's rate). Pure. */
export function positioningCost(r: Rival, legs: Flight[], typeId: string): number {
  if (!legs.length || !AIRPORT_BY_CODE[r.base]) return 0;
  const km = distance(r.base, legs[0].from) + distance(legs[legs.length - 1].to, r.base);
  return Math.round(((km / 800) * typeOf(typeId).rateBH * 0.4) / 100) * 100;
}

/** Rival for a sub-charter: one flying the same family (never the contract's client), picked with the RNG among the 3 nearest the first leg. */
export function pickRival(g: GameState, typeId: string, legs: Flight[] = []): string {
  let pool = rivalsFor(g, typeId, legs);
  const from = legs[0]?.from;
  if (from && AIRPORT_BY_CODE[from]) {
    const d = (r: Rival) => (AIRPORT_BY_CODE[r.base] ? distance(r.base, from) : 1e9);
    pool = [...pool].sort((a, b) => d(a) - d(b) || a.id.localeCompare(b.id)).slice(0, 3);
  }
  return pool.length ? pick(g, pool).id : '';
}

/** Legs closer than this to departure can't be handed over any more (the rival needs to position). */
export const SUB_LEAD = 6 * 60;

/** v0.25 the rival's turn between our legs it flies. */
const SUB_TURN = 60;

/**
 * v0.25 (ops-sub-instant) when a rival can fly legs handed over now: never before now + SUB_LEAD, nor before its
 * aircraft can position from its base (2 h to get going plus the flight). The legs keep their order; one that would
 * leave earlier moves to that time, and the next ones keep at least a turn after it. Pure: the new STDs by leg id.
 */
export function subcharterTimes(g: GameState, legs: Flight[], rivalId: string): Map<string, Minute> {
  const out = new Map<string, Minute>();
  const rev = legs.filter((f) => f.status === 'scheduled' && f.purpose !== 'delivery' && isRevenue(f)).sort((a, b) => a.std - b.std);
  if (!rev.length) return out;
  const r = rivalById(g, rivalId);
  const typeId = rev[0].aircraftId && g.fleet[rev[0].aircraftId] ? g.fleet[rev[0].aircraftId].typeId : 'a320ceo';
  const pos = r && AIRPORT_BY_CODE[r.base] && AIRPORT_BY_CODE[rev[0].from] && r.base !== rev[0].from ? 120 + blockMinutes(typeId, r.base, rev[0].from) : 0;
  let t = g.now + Math.max(SUB_LEAD, pos);
  let at = rev[0].from;
  for (const f of rev) {
    if (f.from !== at && AIRPORT_BY_CODE[at] && AIRPORT_BY_CODE[f.from]) t += blockMinutes(typeId, at, f.from) + SUB_TURN;
    const std = Math.max(f.std, t);
    if (std > f.std) out.set(f.id, std);
    t = std + f.block + SUB_TURN;
    at = f.to;
  }
  return out;
}

/** v0.25 the chip for a hand-over that waits for the rival: 'First leg ~6h 10m late' (none when it keeps its time). Pure. */
export function subcharterLateChip(g: GameState, legs: Flight[], rivalId: string): string[] {
  const times = subcharterTimes(g, legs, rivalId);
  const first = [...legs].filter((f) => times.has(f.id)).sort((a, b) => a.std - b.std)[0];
  if (!first) return [];
  const late = times.get(first.id)! - (first.schedStd ?? first.std);
  return late > 15 ? [`First leg ~${fmtDuration(late)} late`] : [];
}

/** Hands revenue legs to a rival (still billed to our client), drops the empty legs; posts the cost. */
/** v0.30.4 `free`: a goodwill hand-over (a save repair): nothing paid, the client does not count it against us. */
export function subcharterLegs(g: GameState, legs: Flight[], rivalId: string, cost: number, out?: { hit?: SubHit }, free?: boolean): number {
  const live = legs.filter((f) => f.status === 'scheduled' && f.purpose !== 'delivery');
  // v0.19 a scheduled route's sectors: the rival's price counts in the route's own result.
  // (Final debug round: paid now; the route sectors' share is booked as each flies.)
  const pre = live.some((f) => f.sched) ? noteRouteSub(g, live, cost) : 0;
  const rev = live.filter(isRevenue);
  const empty = live.filter((f) => !isRevenue(f));
  // v0.7.2 the client notices (F3): reliability and relation, worse when hand-overs become a habit.
  const hit = subHit(g, rev);
  // v0.8 a prestige operator embarrasses us less with the client: relation × (1.5 − quality).
  const rival = rivalById(g, rivalId);
  if (rival) {
    const k = 1.5 - rival.quality;
    hit.relation = Math.round(hit.relation * k * 10) / 10;
    hit.byClient = hit.byClient.map(([id, d]) => [id, Math.round(d * k * 100) / 100]);
  }
  if (empty.length) removeFlights(g, empty.map((f) => f.id));
  // v0.25 (ops-sub-instant) the rival is not there yet: a leg due before it can be moves to when it can fly it. The
  // wait is ours (the client sees a late flight under our number), so the arrival counts it as our delay.
  const times = subcharterTimes(g, rev, rivalId);
  if (rev.length) subcharterFlights(g, rev.map((f) => f.id), rivalId || 'rival');
  for (const f of rev) {
    const std = times.get(f.id);
    if (std === undefined || f.status !== 'scheduled') continue;
    f.schedStd ??= f.std;
    f.delayReason = 'Sub-charter: the other operator positions its aircraft';
    retimeFlight(g, f, std, std + f.block);
  }
  if (free) {
    if (out) out.hit = { reliability: 0, relation: 0, text: '', byClient: [], capped: [] };
    return rev.length;
  }
  if (cost) post(g, 'subcharter', -(cost - pre));
  if (pre) cashOnly(g, -pre, 'bills');
  stats(g).subchartered += rev.length;
  if (rev.length) {
    bumpReliable(g, hit.reliability);
    stats(g).subHit = Math.round(((stats(g).subHit ?? 0) + hit.reliability) * 10) / 10;
    const name = rival?.name ?? 'a rival';
    for (const [clientId, d] of hit.byClient) bumpClient(g, clientId, d, `Handed flights to ${name}`);
    if (rival) noteHiredThem(g, rival.id, rev.length, g.clients[contractOf(g, rev[0])?.clientId ?? '']?.name ?? 'a client');
    const cap = (stats(g).subCap ??= []);
    for (const [clientId, v] of hit.capped) if (v) cap.push([g.now, clientId, v]);
    const log = (stats(g).subLog ??= []);
    for (const f of rev) {
      log.push(f.std);
      const c = contractOf(g, f);
      if (c) (c.subLegs ??= []).push(f.std);
    }
    pruneSubLog(g);
  }
  if (out) out.hit = hit;
  return rev.length;
}

/** v0.7.2 ' TUI notices: reliability −2.1.' for hand-over messages. */
export function noticeText(g: GameState, f: Flight | undefined, hit: SubHit | undefined): string {
  if (!hit || !hit.reliability) return '';
  const c = f ? contractOf(g, f) : undefined;
  const who = (c && g.clients[c.clientId]?.name) || 'The client';
  return ` ${who} notices: reliability ${fmtHit(hit.reliability)}.`;
}

/** v0.7.2 a hand-over's cost: reliability (≤ 0) and relation (≤ 0, per client), with the plain words. */
export interface SubHit { reliability: number; relation: number; text: string; byClient: [string, number][]; capped: [string, number][] }

const inWindow = (g: GameState, ts: Minute[] | undefined) => {
  const from = g.now - BAL.v072.sub.windowDays * DAY;
  let n = 0;
  for (const t of ts ?? []) if (t >= from) n++;
  return n;
};

/**
 * v0.7.2 F3: per revenue leg, in order, −base … −max reliability by the contract's share of its legs in the 90-day
 * window handed over (flown + still planned, so a fresh contract starts cheap) and the company's hand-overs in the last
 * 90 days (each leg counts for the next); at most capPerClient per client in capDays (splitting or bundling a hand-over
 * costs the same); relation −relationPerLeg a leg (at most relationCap per client). Pure.
 */
export function subHit(g: GameState, rev0: Flight[]): SubHit {
  // v0.19 our own scheduled flights handed to a rival: no penalty (the player's rule), only the price.
  const rev = rev0.filter((f) => !f.sched);
  const S = BAL.v072.sub;
  let n90 = inWindow(g, g.stats.subLog);
  const sub = new Map<string, number>();
  const planned = new Map<string, number>();
  const relBy = new Map<string, number>();
  const byClient = new Map<string, number>();
  for (const f of rev) {
    const c = contractOf(g, f);
    let share = 0;
    if (c) {
      const s90 = sub.get(c.id) ?? inWindow(g, c.subLegs);
      if (!planned.has(c.id)) planned.set(c.id, plannedLegs(g, c.id));
      const flown90 = (c.legsFlown ?? 0) * Math.min(1, (S.windowDays * DAY) / Math.max(DAY, g.now - c.start));
      share = s90 / Math.max(1, s90 + flown90 + planned.get(c.id)!);
      sub.set(c.id, s90 + 1);
      byClient.set(c.clientId, Math.max(-S.relationCap, (byClient.get(c.clientId) ?? 0) - S.relationPerLeg));
    }
    const k = Math.min(1, Math.max(0, (share - S.shareFrom) / S.shareSpan, (n90 - S.nFrom) / S.nSpan));
    const key = c?.clientId ?? '';
    relBy.set(key, (relBy.get(key) ?? 0) + S.base + (S.max - S.base) * k);
    n90++;
  }
  // per client: what is left of the cap after this client's hits in the last capDays
  const from = g.now - S.capDays * DAY;
  const capped: [string, number][] = [];
  let rel = 0;
  for (const [k, v] of relBy) {
    let used = 0;
    for (const [t, id, x] of g.stats.subCap ?? []) if (t >= from && id === k) used -= x;
    const take = Math.round(Math.min(v, Math.max(0, S.capPerClient - used)) * 10) / 10;
    capped.push([k, -take]);
    rel += take;
  }
  const reliability = -Math.round(rel * 10) / 10;
  const relation = [...byClient.values()].reduce((a, b) => a + b, 0);
  const text = !rev.length ? '' : reliability ? `reliability ${fmtHit(reliability)} · the client notices` : 'the client notices (reliability already hit this week)';
  return { reliability, relation, text, byClient: [...byClient], capped };
}

/** A contract's own revenue legs still scheduled in the next window (the share's denominator). */
function plannedLegs(g: GameState, contractId: string): number {
  const to = g.now + BAL.v072.sub.windowDays * DAY;
  let n = 0;
  for (const f of Object.values(g.flights)) if (f.contractId === contractId && f.status === 'scheduled' && f.aircraftId && f.std >= g.now && f.std <= to && isRevenue(f)) n++;
  return n;
}

/** '−2', '−0.6'. */
const fmtHit = (v: number) => `−${Math.abs(v) % 1 ? Math.abs(v).toFixed(1) : Math.abs(v)}`;

/** Drops sub-charter log entries older than the window (company and contracts). */
function pruneSubLog(g: GameState): void {
  const from = g.now - BAL.v072.sub.windowDays * DAY;
  if (g.stats.subLog) g.stats.subLog = g.stats.subLog.filter((t) => t >= from);
  const capFrom = g.now - BAL.v072.sub.capDays * DAY;
  if (g.stats.subCap) g.stats.subCap = g.stats.subCap.filter(([t]) => t >= capFrom);
  for (const c of Object.values(g.contracts)) if (c.subLegs?.length) c.subLegs = c.subLegs.filter((t) => t >= from);
}

// ---------- departure ----------

const OPS_REASONS = ['ATC slot', 'Weather at destination', 'Late ground handling', 'Late passengers', 'Catering', 'Fuelling', 'Airport congestion'];
/** v0.25 the small things of a day on the ramp, any time and anywhere. */
const CREW_LIFE_REASONS = ['Late passengers: one missing, bags offloaded', 'Wheelchair assistance late', 'Catering short-loaded', 'Refused boarding: a drunk passenger, bags offloaded'];
/** v0.25 winter at the northern bases (from 45°N, November to March) and summer storms (June to August). */
const WINTER_REASONS = ['Weather: de-icing, queue at the pad', 'Weather: snow clearance'];
const SUMMER_REASONS = ['Weather: thunderstorms on the route'];

/** v0.25 the delay reasons that fit the leg's airport and month (one pick from them, as before). Pure. */
export function opsReasons(from: string | undefined, t: Minute): string[] {
  const lat = (from && AIRPORT_BY_CODE[from]?.lat) || 0;
  const m = toDate(t).getUTCMonth() + 1;
  const winter = lat >= 45 && (m >= 11 || m <= 3);
  const summer = m >= 6 && m <= 8;
  return [...OPS_REASONS, ...CREW_LIFE_REASONS, ...(winter ? WINTER_REASONS : []), ...(summer ? SUMMER_REASONS : [])];
}
// v0.25 APU and bleed faults are dispatched under the MEL (Minimum Equipment List): a delay, not an AOG.
const TECH_REASONS = ['Technical: bleed fault (MEL dispatch)', 'Technical: brake temperature', 'Technical: pressurisation sensor', 'Technical: APU inoperative (MEL), ground power needed', 'Technical: cabin defect'];

function rollDelay(g: GameState, ac: Aircraft, f?: Flight): { min: number; reason: string } | null {
  if (chance(g, BAL.delayChance)) {
    const min = Math.min(BAL.delayCap, Math.max(5, Math.round(-BAL.delayMean * Math.log(1 - next(g)))));
    return { min, reason: pick(g, opsReasons(f?.from ?? ac.at, g.now)) };
  }
  // v0.19.4 the ETOPS twins' programmes (ops/etopsRel.ts): fewer defects at the gate.
  // v0.24 the preventive maintenance programme (ops/pm.ts): fewer defects at the gate.
  if (chance(g, BAL.techDelayChance * ageF(g, ac) * relFactors(g, ac).delay * pmFactors(g).delay)) {
    const min = Math.min(240, Math.max(15, Math.round(-BAL.techDelayMean * Math.log(1 - next(g)))));
    return { min, reason: pick(g, TECH_REASONS) };
  }
  // v0.19.4 the ETOPS dispatch standard of a twin of the ETOPS fleet (ops/etopsRel.ts): a pre-departure finding holds it.
  const pe = f && isRevenue(f) ? etopsCheckChance(g, ac) : 0;
  if (pe > 0 && chance(g, pe)) {
    const min = Math.min(240, Math.max(20, Math.round(-BAL.techDelayMean * Math.log(1 - next(g)))));
    return { min, reason: 'Technical: ETOPS pre-departure check' };
  }
  return null;
}

/** 'flight.dep' at std (+hold): sequence → readiness → grounding → crew → random delay (once) → AOG roll → off-blocks. */
export function onFlightDep(g: GameState, ev: SimEvent): void {
  const f = g.flights[ev.id];
  if (!f || f.ev !== ev.v || f.status !== 'scheduled' || !f.aircraftId) return;
  const ac = g.fleet[f.aircraftId];
  if (!ac) return;
  // Loop guard: other modules re-plan empty legs on every flight change; never spin at one instant.
  if (spinning(g, ac.id)) return quietHold(g, f, 30);
  // 0. Sequence: an earlier leg from where the aircraft is (held for crew or a decision) goes first.
  const here = ac.flightId ? g.flights[ac.flightId]?.to : ac.at;
  const prior = flightsOf(g, ac.id).find((x) => x !== f && x.status === 'scheduled' && x.from === here && (x.std < f.std || (x.std === f.std && x.sta < f.sta)));
  if (prior && f.from === here) return isRevenue(f) ? holdFlight(g, f, 30) : quietHold(g, f, 30);
  // An empty leg must not take the aircraft away from a revenue leg due here before it could be back.
  if (!isRevenue(f) && f.to !== f.from && f.from === here) {
    const back = f.sta + turnOf(ac) + blockMinutes(ac.typeId, f.to, f.from) + turnOf(ac);
    const due = flightsOf(g, ac.id).find((x) => x !== f && x.status === 'scheduled' && isRevenue(x) && x.std < back);
    // Moved behind it, the leg is soft again and contracts re-plans (or drops) it.
    if (due && due.from === f.from) return moveFlight(g, f, Math.max(due.sta + turnOf(ac), g.now + 90), 'Re-planned');
  }
  // 1. Aircraft readiness (on blocks here at least a turn ago).
  if (ac.status === 'aog' || ac.status === 'maintenance' || ac.status === 'delivering' || ac.status === 'leasedOut' || ac.flightId || ac.at !== f.from || turnReady(g, ac) > g.now) {
    notReady(g, f, ac);
    return;
  }
  // v0.8 world events: a closed airport holds the leg (force majeure, no lateness cap); a whiteout turns an ice leg back.
  const closed = closedAtDeparture(g, f);
  if (closed) {
    f.closedBy = closed.id;
    // v0.11 debug: a closure of more than the hour waits in one move (world.ts waitAtGate), not hourly holds.
    if (waitAtGate(g, f, closed)) return;
    return quietHold(g, f, 60);
  }
  if (whiteout(g, f)) return;
  // v0.12.1 around a closed zone (a leg planned since the day's pass), once.
  rerouteAtDeparture(g, f);
  // v0.12.1 an approval the leg needs (Widebody operations, ETOPS) not held now: it does not leave.
  if (noApprovalAtGate(g, f, ac)) return;
  // Grounded past the check tolerance: revenue legs stay on the ground; empty legs fly on a ferry permit.
  if (isRevenue(f) && isGrounded(g, ac)) {
    return dropUnit(g, ac, f, 'Aircraft grounded: check overdue', `${ac.reg} is grounded: a check is overdue (book it on the Fleet screen).`, 'tech');
  }
  // v0.14.1 (OPS-1) no leg leaves or lands inside a night curfew: a card for passenger legs, a later time for empty ones.
  if (curfewAtGate(g, f, ac)) return;
  // 2. Crew complete and legal (v0.6: optional extra crew not at the gate, or over a limit, stay behind).
  dropStraySpares(g, f);
  if (crewBlocked(g, f)) {
    crewProblem(g, f, ac);
    return;
  }
  // v0.11 Operations: a night curfew in reach, an ATC slot or a slow turnaround (cards through the director).
  if (atGate(g, f, ac)) return;
  // 3. Random delay, rolled once per flight (v0.8: an ATC strike on its countries first, not our fault).
  if (f.delayReason === undefined) {
    const st = strikeDelay(g, f);
    if (st) {
      delayChain(g, f, g.now + st.min, st.reason);
      const e = g.world?.events.find((x) => x.id === st.eventId);
      if (e) e.flightsHit = (e.flightsHit ?? 0) + 1;
      const v8 = statsV08(g);
      v8.strikeDelays = (v8.strikeDelays ?? 0) + 1;
      return;
    }
    const d = rollDelay(g, ac, f);
    // v0.11 a long ATC slot or a slow tight turn becomes a card in a busy spell (the same delay, a way to cut it).
    if (d && delayCard(g, f, ac, d)) return;
    if (d) {
      const n = delayChain(g, f, g.now + d.min, d.reason);
      if (d.min >= BAL.delayMessageMin && f.status === 'scheduled') {
        pushMessage(g, {
          tone: 'info', cat: 'ops', title: `${f.no} delayed ${fmtDuration(d.min)}`,
          body: `${d.reason}. ${f.from}–${f.to} now off blocks ${fmtTime(f.std + f.delay)} UTC${n ? `; ${n} later leg${n > 1 ? 's follow' : ' follows'}` : ''}.`,
          ref: { kind: 'flight', id: f.id },
        });
      }
      return;
    }
    f.delayReason = '';
  }
  // 4. AOG (its own roll; technical delays never become one).
  if (chance(g, aogChance(g, ac, f.from))) {
    techHit(f, 'AOG');
    startAog(g, ac, f);
    holdFlight(g, f, 30);
    return;
  }
  // 5. Gate holds can stretch the duty: the commander extends it within discretion, beyond that a fresh crew.
  if (fdpOver(g, f)) {
    crewProblem(g, f, ac);
    return;
  }
  clearRestMarks(g, f);
  depart(g, f, ac);
}

/**
 * v0.9 round 4: the reported duty f opens or continues as it stands at the gate now (the hold included): from the
 * crew's report to the last on-blocks if it left this minute. `rep` is the crew's effective report: the duty's, or,
 * when every seat went to a fresh crew at the gate (slot `from`), theirs, with the Table 2 limit at that report;
 * `full` is the day from the duty's own report (what the log and the gauges carry). Null before report / deadhead. Pure.
 */
export function liveDay(g: GameState, f: Flight): { fdp: number; max: number; full: number; rep: Minute } | null {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  if (!d || d.report > g.now || f.kind === 'deadhead') return null;
  const last = g.flights[d.flightIds[d.flightIds.length - 1]];
  if (!last) return null;
  const lastOn = g.now + Math.max(f.block, last.sta - f.std);
  const p = g.pairings[d.pairingId];
  let rep = Infinity;
  if (p) for (const s of p.slots) if (s.crewId && !s.above) rep = Math.min(rep, s.from !== undefined && s.from > d.report ? s.from : d.report);
  if (rep === Infinity) rep = d.report;
  const max = p && rep > d.report ? fdpLimitAt(g, p, d, f.from, rep).max : d.maxFdp;
  // v0.23.1 a later report time logged on the roster (crew/logLater.ts): the day on record runs from it.
  const adj = d.logged?.min ?? 0;
  return { fdp: lastOn - rep - (rep === d.report ? adj : 0), max, full: lastOn - d.report - adj, rep };
}

/** Minutes the live day (liveDay) runs over its limit before discretion (negative: within); null before report. */
export function liveOver(g: GameState, f: Flight): number | null {
  const x = liveDay(g, f);
  return x ? x.fdp - x.max : null;
}

/** True while the reported duty is over its limit on the clock now: a wait only lengthens it (crewProblem decides at once). */
function fdpClock(g: GameState, f: Flight): boolean {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const over = liveOver(g, f);
  return !!d && over !== null && over > (d.discretion ?? 0);
}

/**
 * Projected FDP of the duty f opens or continues (now + the rest of its legs) against its limit. Over the limit
 * without discretion used: the commander applies it (inbox note). Still over: the duty is marked illegal (true).
 */
function fdpOver(g: GameState, f: Flight): boolean {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const x = liveDay(g, f);
  if (!d || !x) return false;
  if (x.fdp <= x.max + (d.discretion ?? 0)) return false;
  if (!d.discretion) {
    // v0.9 only for the unforeseen (UPDATE-0.9.md §U.3): a day already too long at report becomes crew out of hours.
    const r = applyDiscretion(g, d.id, d.maxFdp + (x.fdp - x.max));
    if (r.ok) {
      pushMessage(g, {
        tone: 'info', cat: 'crew', title: `Commander's discretion on ${f.no}`,
        body: `Gate holds stretched the duty by ${fmtDuration(x.fdp - x.max)}; the commander extends it to finish ${f.from}–${g.flights[d.flightIds[d.flightIds.length - 1]]?.to ?? f.to}. The crew will want their rest.`,
        ref: { kind: 'flight', id: f.id },
      });
    }
    if (x.fdp <= x.max + (d.discretion ?? 0)) {
      // v0.9 round 4 (§U): the day as flown, so the log, the gauges and the (f)(5) report at release carry the hold
      // (a whole fresh crew's day is their own: the timeline reads it from their seats' `from`).
      if (x.rep === d.report) {
        d.fdp = x.full;
        d.legality = dutyLegality(d);
      }
      return false;
    }
  }
  d.fdp = x.full;
  d.legality = 'illegal';
  return true;
}

/**
 * v0.7.2 crew rest seats taken out of sale on a flight whose duty needs in-flight rest: passengers booked beyond
 * the sellable seats are offloaded once, at departure (compensation to penalties, one message with the card).
 */
export function offloadRestSeats(g: GameState, f: Flight, ac: Aircraft): void {
  const rest = restSeatsBlocked(g, f.id);
  // v0.10 crew beyond the jump seats (or the cockpit's observer seats) fly in passenger seats.
  const crew = crewSeatsBlocked(g, f.id);
  const blocked = rest + crew;
  if (!blocked || !isRevenue(f) || f.pax === undefined) return;
  const n = f.pax - (ac.cabin.total - blocked);
  if (n <= 0) return;
  f.pax -= n;
  const cost = n * BAL.v072.restSeats.offloadPerPax;
  post(g, 'penalties', -cost);
  const why = [
    rest ? `the duty needs in-flight rest and ${ac.reg} has no bunks: ${rest} seats are curtained off for the crew` : '',
    crew ? `${crew} crew fly in passenger seats (the crew seats are full)` : '',
  ].filter(Boolean).join('; ');
  pushMessage(g, {
    tone: 'bad', cat: 'ops', title: `${f.no}: ${n} passenger${n > 1 ? 's' : ''} offloaded for crew ${rest ? 'rest' : 'seats'}`,
    body: `${why.charAt(0).toUpperCase()}${why.slice(1)}. Compensation ${usd(cost)}.`,
    ref: { kind: 'flight', id: f.id }, problem: { kind: 'restSeats', ref: { kind: 'flight', id: f.id } }, hurt: { money: cost, pax: n, delayMin: 0, level: cost >= BAL.crewControl.hurtLowUsd ? 'high' : 'low' },
  });
}

/**
 * v0.14.1 (OPS-1) the wind never carries a leg into its destination's curfew: a leg the gate let go (it lands outside on
 * its block) that the wind would bring in early holds for the opening, and one it would bring in late flies faster (a
 * direct routing, a higher speed; a rushed leg its rush) to land by the last allowed minute. Seen: PRG–LHR due 23:29
 * landed 23:31 and 23:33, inside Heathrow's quota curfew, three weeks running. Pure.
 */
function curfewEta(g: GameState, f: Flight, eta: Minute): Minute {
  const late = g.now > (f.schedStd ?? f.std) + 5;
  if (!inCurfew(f.to, eta, late)) return eta;
  const credit = isRevenue(f) && f.ops === 'curfew' && !f.div ? RUSH_MAX : 0;
  const plan = g.now + Math.max(15, f.block - credit);
  if (inCurfew(f.to, plan, late)) return eta;
  // Early: the first minute it opens. Late: the last minute before it shuts (walked back from the planned landing).
  if (eta < plan) {
    let t = eta;
    for (let i = 0; i < 240 && inCurfew(f.to, t, late); i++) t++;
    return t;
  }
  let t = eta;
  for (let i = 0; i < 240 && inCurfew(f.to, t, late); i++) t--;
  return Math.max(g.now + 15, t);
}

function depart(g: GameState, f: Flight, ac: Aircraft): void {
  offloadRestSeats(g, f, ac);
  boardCrew(g, f);
  // v0.12.1 crew riding as passengers only in seats left once the passengers are aboard (the others are re-planned).
  seatRiders(g, f);
  f.status = 'enroute';
  f.atd = g.now;
  ac.flightId = f.id;
  ac.at = f.from;
  ac.status = 'flying';
  // v0.23.3 no longer where the player parked it.
  delete ac.parked;
  f.eta = curfewEta(g, f, g.now + Math.max(15, Math.round(f.block * (1 + range(g, -BAL.windNoise, BAL.windNoise)))));
  schedule(g, f.eta, 'flight.arr', f.id, f.ev);
  // v0.11 a weather closure, a medical event or a technical fault later in this flight (side stream, the director).
  rollEnRoute(g, f, ac);
  cue('flightDep', { title: `${f.no} departed ${AIRPORT_BY_CODE[f.from]?.city ?? f.from}`, body: `${g.fleet[f.aircraftId!]?.reg ?? ''} to ${AIRPORT_BY_CODE[f.to]?.city ?? f.to}`.trim(), tone: 'info', ref: { kind: 'flight', id: f.id } });
  const s = stats(g);
  s.departures++;
  noteDispatch(g, f);
  const duty = f.dutyId ? g.duties[f.dutyId] : undefined;
  if (duty?.legality === 'illegal') {
    s.illegalFlown++;
    noteIncident(g, 'illegalCrew', `${f.no} flew on a duty over its FDP`);
  }
  // Every crew member legal for the duty this leg opens (rest, recovery, location, status…).
  const crewIll = !!duty && duty.flightIds[0] === f.id && crewIssuesFor(g, duty).length > 0;
  if (crewIll) {
    s.illegalCrewFlown = (s.illegalCrewFlown ?? 0) + 1;
    if (duty!.legality !== 'illegal') noteIncident(g, 'illegalCrew', `${f.no} left with a crew member over a limit`);
  }
  departStats(g, f, ac, duty, !crewIll && duty?.legality !== 'illegal');
  // Charter clients are compensated for long delays (> 3 h). v0.8: a Trusted client forgives a few a month; presidential
  // standards notice anything over 30 min (× 3); our own late legs cost relation (−1, at most −4 a contract-month).
  const c = contractOf(g, f);
  if (c && isRevenue(f)) lateLeg(g, f, c);
  // v0.8 war-risk cover for the landing (re-billed to a wet client).
  payWarRisk(g, f);
  touchStatus(g, ac.id);
}

/** Keeps the last 14 month keys of a month record. */
function monthRec(rec: Record<number, [number, number]>, k: number): [number, number] {
  const r = (rec[k] ??= [0, 0]);
  const keys = Object.keys(rec).map(Number);
  if (keys.length > 14) for (const x of keys.sort((a, b) => a - b).slice(0, keys.length - 14)) delete rec[x];
  return r;
}

/**
 * v0.9 achievement counters at a departure (§14.1): revenue sectors in a row with a legal crew, crew coverage and
 * on-time departures by month, 747-400 revenue sectors, augmented duties leaving with a legal rest plan; the
 * "nothing cancelled" clock starts with the first revenue departure.
 */
function departStats(g: GameState, f: Flight, ac: Aircraft, duty: Duty | undefined, legal: boolean): void {
  const v = v09Stats(g);
  if (duty && duty.augment > 0 && duty.flightIds[0] === f.id && restPlan(g, duty.id)?.ok === true) v.restPlans = (v.restPlans ?? 0) + 1;
  if (!isRevenue(f)) return;
  // v0.9 round 4 (§5.7): only an illegal duty breaks the streak (a cancellation or sub-charter for crew resets it where it happens).
  v.legalStreak = legal ? v.legalStreak + 1 : 0;
  v.lastCancel ??= g.now;
  // v0.9 round 4: the "no check overdue" clock starts here too (maintenance.ts resets it while grounded).
  v.lastOverdue ??= g.now;
  const k = monthKey(g.now);
  monthRec(v.cover, k)[0]++;
  const ot = monthRec((v.onTimeM ??= {}), k);
  ot[0]++;
  if (delayOf(f) <= 15) ot[1]++;
  if (ac.typeId === 'b744') v.queenSectors = (v.queenSectors ?? 0) + 1;
}

/**
 * v0.8 (§1.3, §1.4, §2.3) a revenue leg leaving late by our fault: over 3 h, charter compensation and relation −1
 * (at most −4 a contract-month), unless a Trusted / Partner client forgives it (n a month); presidential standards:
 * over 30 min costs compensation × 3 and relation −3.
 */
function lateLeg(g: GameState, f: Flight, c: Contract): void {
  // v0.12.1 one rule (latePolicy.ts): a delay that is not ours (a world wait, ATC, weather, the client) costs nothing.
  const lateMin = excusedLate(f);
  const pen = latePenalty(c, f, lateMin);
  if (!pen.ours) return;
  const late = delayOf(f);
  const vip = c.requirements.standards === 'vip';
  // v0.12.1 (designer, UPDATE-0.8 §1.4) a Trusted / Partner client lets a small delay of ours go: 15 min to 3 h, n a
  // month (forgiven minutes count as excused, not held against us). Over 3 h they always charge and mind it (BLU886:
  // 22 h late, forgiven).
  if (!vip && lateMin > 15 && lateMin <= 180) {
    if (!forgiveDelay(g, c.clientId)) return;
    f.excused = (f.excused ?? 0) + lateMin;
    // v0.12.1 (review) and it counts as on time on their job (completion and the month score), so the perk matters.
    f.forgiven = true;
    pushMessage(g, { tone: 'info', cat: 'commercial', cue: null, title: `${g.clients[c.clientId]?.name ?? 'The client'} let it go`, body: `${f.no} left ${fmtDuration(late)} late; they forgave it (${LEVEL_NAME[levelOf(g, g.clients[c.clientId])]} client): it counts as on time.`, ref: { kind: 'flight', id: f.id } });
    return;
  }
  if (!pen.relation) return;
  if (pen.money) post(g, 'penalties', -pen.money);
  const k = monthKey(g.now);
  const used = c.lateHits && c.lateHits[0] === k ? c.lateHits[1] : 0;
  const d = vip ? pen.relation : Math.max(BAL.v08.rel.lateCap - used, pen.relation);
  if (d >= 0) return;
  c.lateHits = [k, used + d];
  bumpClient(g, c.clientId, d, `${f.no} left ${fmtDuration(late)} late`);
}

/**
 * This departure can't go: seats unfilled, its own duty is illegal, or (on the duty's first leg) a crew member is
 * over a limit for it (a later duty's problem is re-rostered from there).
 */
/**
 * v0.10.1 crew rostered on the duty f opens who are not at its departure airport (the gate's check; the roster's agrees).
 * v0.28.1 (17 Sep 2029 Chevron save, CS-TEC CVE1396 DLA–JNB held 21 h, 22 tries): never a set's reserve or a relief
 * pilot who stands by (standsBy, as the roster's own check since v0.27.2): they do not fly the leg. A reserve purser at
 * home in Lisbon held the ferry to Johannesburg at Douala for good.
 */
export function absentCrew(g: GameState, f: Flight): string[] {
  const dd = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = dd && dd.flightIds[0] === f.id ? g.pairings[dd.pairingId] : undefined;
  const out: string[] = [];
  if (p && dd) for (const s of p.slots) if (s.crewId && g.crew[s.crewId] && g.crew[s.crewId].loc !== f.from && !standsBy(g, p, dd, s.crewId)) out.push(s.crewId);
  return out;
}

export function crewBlocked(g: GameState, f: Flight): boolean {
  const cs = flightCrewStatus(g, f.id, { live: false });
  if (cs.level === 'missing') return true;
  // The duty's crew must be at its first departure airport (tickets in have landed by now).
  const dd = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = dd && dd.flightIds[0] === f.id ? g.pairings[dd.pairingId] : undefined;
  if (p && absentCrew(g, f).length) return true;
  if (p && dd && crewIssuesFor(g, dd).length) return true;
  // v0.9 §Y.1 the in-flight rest plan re-checked at departure: a delay after report can make it impossible.
  if (p && restFailed(g, f)) return true;
  if (cs.level !== 'illegal') return false;
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  return !d || d.legality === 'illegal';
}

const spin = new WeakMap<GameState, { t: Minute; ac: string; n: number }>();
/** More than 12 departure attempts for one aircraft at one minute: something keeps re-planning its legs. */
function spinning(g: GameState, acId: string): boolean {
  const s = spin.get(g);
  if (!s || s.t !== g.now || s.ac !== acId) {
    spin.set(g, { t: g.now, ac: acId, n: 1 });
    return false;
  }
  return ++s.n > 12;
}

/** When the aircraft has had its turn after the last on-blocks. */
function turnReady(g: GameState, ac: Aircraft): Minute {
  const prev = lastFlown(g, ac);
  return prev?.ata !== undefined ? prev.ata + turnOf(ac) : 0;
}

/** Aircraft not ready: wait for the running flight, the turn, the check or the AOG fix; hold while a decision is open. */
function notReady(g: GameState, f: Flight, ac: Aircraft): void {
  const cur = ac.flightId ? g.flights[ac.flightId] : undefined;
  const heading = cur ? cur.to : ac.at;
  if (!isRevenue(f)) {
    // An empty leg from somewhere the aircraft is not heading to is stale: a positioning leg goes back to
    // contracts (re-linked from the real position); a ferry waits a day for the leg that brings the aircraft in.
    if (heading !== f.from) {
      if (f.kind === 'positioning' || f.delay >= DAY) return void removeFlights(g, [f.id]);
      return quietHold(g, f, 120);
    }
    const ready = cur ? (cur.eta ?? cur.sta) + turnOf(ac) : ac.maintId ? (g.maintenance[ac.maintId]?.end ?? g.now) + 30 : Math.max(g.now + 15, turnReady(g, ac));
    return quietHold(g, f, Math.max(15, Math.min(120, ready - g.now)));
  }
  // Still turning round: a short hold at the gate (no retime: the crew's duty is under way).
  if (!cur && ac.at === f.from && ac.status === 'available' && turnReady(g, ac) > g.now) return holdFlight(g, f, turnReady(g, ac) - g.now);
  if (ac.status === 'aog' || ac.status === 'maintenance') {
    const m = ac.maintId ? g.maintenance[ac.maintId] : undefined;
    if (ac.status === 'aog' && hasOpenDecision(g, 'aog', ac.id)) return holdFlight(g, f, 30);
    delayChain(g, f, Math.max(g.now + 30, (m?.end ?? g.now) + 30), ac.status === 'aog' ? 'Aircraft unserviceable' : 'Maintenance overrun');
    return;
  }
  if (ac.status === 'delivering') {
    delayChain(g, f, Math.max(g.now + 60, ac.deliveredAt + 60), 'Aircraft not delivered');
    return;
  }
  if (cur) {
    // Heading elsewhere: leave room for an empty leg back (contracts plans it).
    const away = cur.to !== f.from ? blockMinutes(ac.typeId, cur.to, f.from) + turnOf(ac) : 0;
    delayChain(g, f, Math.max(g.now + 5, (cur.eta ?? cur.sta) + turnOf(ac) + away), 'Late inbound aircraft');
    return;
  }
  // Wrong airport: a scheduled leg into f.from brings it (follow that), else wait for re-planning, then give up.
  // v0.23.2 one the aircraft can fly: a leg into f.from from where it stands, or at the end of legs that lead on from
  // there. Any later leg into f.from counted (9H-VZH at Quito: "the next flight to London is VS7001 MXP–LHR").
  let inbound: Flight | undefined;
  {
    let loc = ac.at;
    for (const x of flightsOf(g, ac.id)) {
      if (x === f || x.status !== 'scheduled' || x.from !== loc) continue;
      if (x.std >= f.std + DAY) break;
      loc = x.to;
      if (loc === f.from) {
        inbound = x;
        break;
      }
    }
  }
  if (inbound) {
    const at = Math.max(g.now + 30, inbound.std + inbound.delay + inbound.block + turnOf(ac));
    if (at <= f.std + f.delay) return holdFlight(g, f, 30);
    const was = f.std + f.delay;
    delayChain(g, f, at, 'Late inbound aircraft');
    // v0.16.1 a move of hours behind the next flight in says so (s0429: BLU2049 moved 12 h behind BLU2050 without a word).
    if (f.status === 'scheduled' && f.std + f.delay - was >= 2 * 60) {
      pushMessage(g, {
        tone: 'warn', cat: 'ops', title: `${f.no} moved ${fmtDuration(f.std + f.delay - was)}: aircraft not at ${f.from}`,
        body: `${ac.reg} is at ${city(ac.at)}; the next flight to ${city(f.from)} is ${inbound.no} ${inbound.from}–${inbound.to}, landing ${fmtDateTime(inbound.std + inbound.delay + inbound.block)} UTC. ${f.no} now leaves ${fmtDateTime(f.std + f.delay)} UTC.`,
        ref: { kind: 'flight', id: f.id },
      });
    }
    return;
  }
  if (heldFor(g, f) < 180) return holdFlight(g, f, 30);
  dropUnit(g, ac, f, 'Aircraft out of position', `${ac.reg} is at ${ac.at}, not ${f.from}, and no flight brings it there in time.`, 'ops');
}

/**
 * Crew failure on `legs`: operations hand the revenue legs to a rival when that costs less than cancelling them
 * (compensation plus the fares lost; we still bill the client). True when sub-chartered.
 */
export function subcharterInstead(g: GameState, ac: Aircraft, legs: Flight[], why: string, reroster = true): boolean {
  const live = legs.filter((x) => x.status === 'scheduled');
  const rev = live.filter(isRevenue);
  if (!rev.length) return false;
  const rivalId = pickRival(g, ac.typeId, live);
  if (!rivalId) return false;
  const cost = subcharterCost(g, live, range(g, BAL.subcharterFactor[0], BAL.subcharterFactor[1]) * rivalFactor(g, rivalId));
  if (cost >= cancelCost(g, live) + subcharterCost(g, live, 1)) return false;
  const name = rivalById(g, rivalId)?.name ?? 'A rival operator';
  const out: { hit?: SubHit } = {};
  subcharterLegs(g, live, rivalId, cost, out);
  pushMessage(g, {
    tone: 'warn', cat: 'crew', title: `${rev[0].no} sub-chartered${rev.length > 1 ? ` with ${rev.length - 1} more` : ''}`,
    body: `${why} ${name} flies ${rev.map((x) => `${x.no} ${x.from}–${x.to}`).join(', ')} for us (${usd(cost)}); the client is billed as usual.${noticeText(g, rev[0], out.hit)}`,
    ref: { kind: 'flight', id: rev[0].id }, ...penaltyMeta(g, rev, cost),
  });
  if (reroster) rerosterFrom(g, ac.id, g.now);
  return true;
}

/**
 * v0.19 route sectors about to be dropped by operations: sub-chartered when a rival can fly them for less than the
 * refunds and EU261 (almost always). Returns the legs still to cancel (the others, and route sectors no rival takes).
 */
function routeSubInstead(g: GameState, legs: Flight[], why: string): Flight[] {
  const route = legs.filter((x) => x.sched && x.status === 'scheduled' && x.aircraftId && isRevenue(x));
  if (!route.length) return legs;
  const ac = g.fleet[route[0].aircraftId!];
  if (!ac) return legs;
  // The whole rotation's remaining sectors go together (the passengers' way home included).
  const rot = route[0].sched!.rotId;
  const all = flightsOf(g, ac.id).filter((x) => x.sched?.rotId === rot && x.status === 'scheduled');
  if (!subcharterInstead(g, ac, all, why, false)) return legs;
  const gone = new Set(all.map((x) => x.id));
  return legs.filter((x) => !gone.has(x.id));
}

/** Cancels the unit `f` starts (empty legs go back to contracts) with one message; the rest is re-rostered. */
function dropUnit(g: GameState, ac: Aircraft, f: Flight, reason: string, why: string, cat: MessageCat): void {
  // v0.19 our own scheduled sectors go to a rival instead (no refunds, no EU261).
  const legs = fmCause ? unitOf(g, ac, f) : routeSubInstead(g, unitOf(g, ac, f), why);
  if (!legs.length) {
    rerosterFrom(g, ac.id, g.now);
    return;
  }
  const rev = legs.filter(isRevenue);
  const fm = fmCause;
  const pen = cancelLegs(g, legs, reason, 0);
  if (rev.length) {
    pushMessage(g, {
      tone: 'bad', cat, title: `${rev[0].no} cancelled${rev.length > 1 ? ` with ${rev.length - 1} more` : ''}${fm ? ' (force majeure)' : ''}`,
      body: `${why} ${rev.map((x) => `${x.no} ${x.from}–${x.to}`).join(', ')} cancelled.${fm ? fmText(fm) : pen ? ` Compensation ${usd(pen)}.` : ''}`,
      ref: { kind: 'flight', id: rev[0].id }, ...penaltyMeta(g, rev, pen),
    });
  }
  rerosterFrom(g, ac.id, g.now);
}

/**
 * v0.14.1 (merge) a held world-tour leg given up: it and the empty legs into it are cancelled, the tour's later stops
 * stay (relinkPositioning plans the aircraft's move to the next one, crewed like any empty leg). Never the whole tour
 * for one stop the crew could not reach.
 */
function dropHeldLeg(g: GameState, ac: Aircraft, f: Flight, reason: string, why: string, cat: MessageCat): void {
  const legs = unitOf(g, ac, f).filter((x) => x === f || (x.std <= f.std && !isRevenue(x)));
  const fm = fmCause;
  const pen = cancelLegs(g, legs, reason, 0);
  const later = flightsOf(g, ac.id).filter((x) => x.status === 'scheduled' && x.contractId === f.contractId && x.std > f.std && isRevenue(x)).length;
  pushMessage(g, {
    tone: 'bad', cat, title: `${f.no} cancelled${fm ? ' (force majeure)' : ''}`,
    body: `${why} ${f.no} ${f.from}–${f.to} cancelled.${fm ? fmText(fm) : pen ? ` Compensation ${usd(pen)}.` : ''}${later ? ` The tour goes on: ${later} later leg${later > 1 ? 's' : ''} kept; the aircraft is moved to its next stop.` : ''}`,
    ref: { kind: 'flight', id: f.id }, ...penaltyMeta(g, [f], pen),
  });
  relinkPositioning(g, ac.id);
  rerosterFrom(g, ac.id, g.now);
}

/**
 * Crew incomplete or illegal: re-roster and wait up to BAL.crewWaitMin, then the crew-short decision. After a
 * "wait for crew" decision, at the station two more waits are tried (each under the lateness cap, so a wave that
 * would leave too late is dropped and the next keeps its time), then the wave is given up and the rest
 * re-rostered. Away from the station the leg brings the aircraft home: it keeps waiting for a rested or
 * positioned crew (cancelling it would strand the aircraft) and is only given up after two days.
 */
/**
 * v0.9 §Y.1 the reported augmented duty this leg opens, when its in-flight rest plan no longer works (null: fine).
 * v0.9 round 4: measured at the gate (a hold keeps the schedule and only grows `delay`: `restPlan` with `at`), and
 * step 2 first: a hold that only breaks the cabin crew's plan (it worked as planned) is covered by the commander's
 * discretion within its allowance (unforeseen, after report), with the usual note; beyond it the crew are out of hours.
 */
function restFailed(g: GameState, f: Flight): Duty | null {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  if (!d || d.augment === 0 || d.legacyRest || d.flightIds[0] !== f.id || d.report > g.now || d.done) return null;
  const at = Math.max(f.std + f.delay, g.now);
  const plan = restPlan(g, d.id, { at });
  if (!plan || plan.ok) return null;
  const shift = at - f.std;
  const cabinOnly = (plan.code === 'cabinFit' || plan.code === 'cabinClass') && restPlan(g, d.id, { at: f.std })?.ok === true;
  if (!cabinOnly) return d;
  if (d.discretion) return shift <= d.discretion ? null : d;
  const r = applyDiscretion(g, d.id, undefined, { cabinOver: shift });
  if (!r.ok) return d;
  const last = g.flights[d.flightIds[d.flightIds.length - 1]] ?? f;
  pushMessage(g, {
    tone: 'info', cat: 'crew', title: `Commander's discretion on ${f.no}`,
    body: `The ${fmtDuration(shift)} hold outran the cabin crew's rest plan; the commander extends their day to finish ${f.from}–${last.to}. The crew will want their rest.`,
    ref: { kind: 'flight', id: f.id },
  });
  return null;
}

/**
 * v0.9 §Y.1 the rest plan failed at the gate: the cabin crew are out of hours (limit 'inflightRest'), red at once
 * with the urgent alarm and the crewHours pause; the gate decision (fresh crew, delay, sub-charter, cancel) follows.
 */
function restOutOfHours(g: GameState, f: Flight, d: Duty): void {
  const p = g.pairings[d.pairingId];
  if (!p) return;
  for (const s of p.slots) if (s.crewId && (s.role === 'PUR' || s.role === 'CC')) s.ooh = { crewId: s.crewId, limit: 'inflightRest', over: 0, at: g.now, dutyId: d.id };
  if (f.crewAlert === 'red') return;
  f.crewAlert = 'red';
  // Alarm self-check: the rest plan read again on its own before the alarm and the pause.
  const v = confirmAlarm(g, 'rest', f, `CREW OUT OF HOURS: ${f.no} at the gate`);
  if (!v.confirmed) return;
  const v9 = (g.stats.v09 ??= { legalStreak: 0, cover: {}, slips: 0, oohRed: 0, oohAmber: 0, discretionUsed: 0, discretionRefused: 0, headHandled: 0, headMistakes: 0, jumboLoads: 0, lateGovPaid: 0, cOnTime: 0 });
  v9.oohRed++;
  const card = problemFor(g, { kind: 'crewHours', ref: { kind: 'flight', id: f.id } });
  pushMessage(g, {
    tone: 'bad', cat: 'crew', topic: 'crewHours', title: `CREW OUT OF HOURS: ${f.no} at the gate`,
    body: card ? `${card.what}. ${card.why} ${hurtProse(card)}.` : 'After the delay the in-flight rest plan no longer works: the cabin crew cannot all rest in this cruise.',
    ref: { kind: 'flight', id: f.id }, problem: { kind: 'crewHours', ref: { kind: 'flight', id: f.id } }, checked: v.evidence,
    ...(card ? { hurt: { money: card.hurt.money, pax: card.hurt.pax, delayMin: card.hurt.delayMin, level: card.hurt.level } } : {}),
  });
  requestPause('crewHours');
}

/** Clears the rest-plan marks of a duty whose plan works again (re-planned turns, a fresh crew). */
export function clearRestMarks(g: GameState, f: Flight): void {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  if (p) for (const s of p.slots) if (s.ooh?.limit === 'inflightRest') delete s.ooh;
}

/**
 * v0.9 round 3 diagnostics (bot `--whyheld`): called when a leg is first held for crew at departure ('held', before the
 * re-roster) and after that re-roster ('fixed' / 'still'). Never saved, never read by the engine.
 */
let heldHook: ((g: GameState, f: Flight, phase: 'held' | 'fixed' | 'still') => void) | null = null;
export function setHeldHook(fn: typeof heldHook): void {
  heldHook = fn;
}

function crewProblem(g: GameState, f: Flight, ac: Aircraft): void {
  // v0.9 round 4 (§Y.1): the rest-plan marks follow the plan at every attempt (a fresh crew or discretion clears them).
  const rd = restFailed(g, f);
  if (rd) restOutOfHours(g, f, rd);
  else clearRestMarks(g, f);
  if (!f.crewHeld) {
    f.crewHeld = true;
    f.heldAt ??= g.now;
    if (isRevenue(f)) {
      stats(g).uncovered++;
      monthRec(v09Stats(g).cover, monthKey(g.now))[1]++;
      heldHook?.(g, f, 'held');
    }
    // Crew over a limit come off the duty first (refilled when someone legal can take the seat).
    if (f.dutyId) guardDuty(g, f.dutyId);
    rerosterFrom(g, ac.id, g.now);
    const blocked = crewBlocked(g, f);
    if (isRevenue(f)) heldHook?.(g, f, blocked ? 'still' : 'fixed');
    if (!blocked) return holdFlight(g, f, 5);
  }
  if (!isRevenue(f)) return f.purpose === 'delivery' ? deliveryWait(g, f, ac) : emptyLegCrew(g, f, ac);
  // v0.9 round 4: a day over its limit on the clock grows with every minute at the gate (no re-roster shortens it):
  // the decision at once, while the commander's discretion can still cover the overrun.
  if (hasOpenDecision(g, 'crewShort', f.id) || (!fdpClock(g, f) && heldFor(g, f) < BAL.crewWaitMin)) return holdFlight(g, f, 30);
  if (f.crewDecided) {
    // v0.10.1 (BLU511) someone rostered is not at the departure airport: a new problem, not the one decided. They come
    // off the duty and the seat is refilled; with nobody to fill it the player decides again at once (the crew-short
    // card), never a string of 6-hour 'rescue crew' pushes with a crew member who can't get here.
    if (f.dutyId && absentCrew(g, f).length) {
      guardDuty(g, f.dutyId);
      rerosterFrom(g, ac.id, g.now);
      if (f.status !== 'scheduled') return;
      if (!crewBlocked(g, f)) return holdFlight(g, f, 5);
      delete f.crewDecided;
      f.crewTries = 0;
      return askCrewShort(g, f, ac);
    }
    const tries = (f.crewTries ?? 0) + 1;
    f.crewTries = tries;
    const away = f.from !== stationOf(g, f);
    // v0.12.1 (Goma) at an airport a closure keeps crew out of, the waits and the drop are force majeure.
    if (away ? delayOf(f) < 2 * DAY : tries <= 2) {
      underClosure(g, f, () => delayChain(g, f, Math.max(crewReadyAt(g, f, ac), g.now + Math.min(6, tries) * 60), away ? 'Waiting for a rescue crew' : 'Waiting for a legal crew', true, true));
      rerosterFrom(g, ac.id, g.now);
      return;
    }
    const why = `No legal crew after ${fmtDuration(heldFor(g, f))} on the ground:`;
    // v0.14.1 (merge) a world tour gives up only the stop it could not leave for: the rest of the tour stays (the
    // schedule re-plans the move to the next stop). Before, one held leg cancelled every stop to the end (seed 5).
    if (contractOf(g, f)?.archetype === 'worldTour') return underClosure(g, f, () => dropHeldLeg(g, ac, f, 'No legal crew', why, 'crew'));
    underClosure(g, f, () => (fmCause || !subcharterInstead(g, ac, unitOf(g, ac, f), why)) && dropUnit(g, ac, f, 'No legal crew', why, 'crew'));
    return;
  }
  askCrewShort(g, f, ac);
}

/**
 * The gate decision, and a 30-minute hold while it is open. Debug round (26 Oct 2026): a decision applied at once
 * (operations over the pacing budget, or Ops Control) has already retimed the leg for the crew it waits for; a hold on
 * top re-tried the departure 30 min later, before that crew could be there, so the leg dropped them as absent and asked
 * again, every half hour (Blue Airlines BLU404 LGW–LHR, 18 Aug 2027: 20 cards in 10 hours, the STD jumping back and forth).
 */
function askCrewShort(g: GameState, f: Flight, ac: Aircraft): void {
  const ev = f.ev;
  crewShortDecision(g, f, ac);
  if (f.status === 'scheduled' && (f.ev === ev || hasOpenDecision(g, 'crewShort', f.id))) holdFlight(g, f, 30);
}

/**
 * Empty legs need no decision: they wait for a crew (a standby set deadheads in; re-rostered against the new time)
 * under the lateness cap of the revenue leg they lead to. A chain whose duty is illegal as built (nobody has
 * reported yet) can't be crewed by waiting: after two tries the unit it serves is dropped. A positioning leg still
 * uncrewed after a day goes back to contracts; a ferry is cancelled.
 */
function emptyLegCrew(g: GameState, f: Flight, ac: Aircraft): void {
  const tries = (f.crewTries ?? 0) + 1;
  f.crewTries = tries;
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  if (d && d.legality === 'illegal' && d.report > g.now && tries > 2) {
    const why = 'No legal crew pairing can fly this trip as planned (duty too long for one crew):';
    if (subcharterInstead(g, ac, unitOf(g, ac, f), why)) return;
    return dropUnit(g, ac, f, 'No legal crew', why, 'crew');
  }
  // v0.14 out of a far outstation (Manila from Lisbon) the move is the aircraft's only way back: it waits for a crew
  // flown out (a long ticket and the rest after it, never a day at a time that no ticket can make), and it is never
  // handed back to contracts, which planned the same move anew, with new legs, no crew and a "late change" alarm
  // (CS-TIF at Manila for a month). Its later work is dropped as the wait passes it (sub-chartered when cheaper).
  const far = farOutstation(g, f.from);
  if (tries > 4 && delayOf(f) > DAY && !far) {
    if (f.kind === 'positioning') removeFlights(g, [f.id]);
    else cancelLegs(g, [f], 'No crew for the ferry', 0);
    return;
  }
  // v0.15.1 the wait is a departure the roster itself can crew (Crew Control's delay, tried on copies) when it has one;
  // the estimate (crewReadyAt) only without. On the estimate alone, AWL127 KTM–PVG was pushed on by 20 h at every
  // attempt for a week, Juneyao's Shanghai legs sub-chartered seven times ($190K), while the first officer it waited
  // for could only report a night's rest after the ticket the estimate did not count.
  const plan = crewControl(g, f.id, { previews: false, only: ['delay'], noCard: true })?.solutions.find((s) => s.id === 'delay');
  const sure = plan?.available && plan.newDeparture ? Math.max(plan.newDeparture, g.now + 60) : null;
  const ready = sure ?? crewReadyAt(g, f, ac);
  const est = far && ready - g.now >= DAY ? Math.max(ready, g.now + ticketLead(ac.typeId, ticketBlock(g.company.homeBase, f.from), true)) : Math.max(ready, g.now + tries * 120);
  // v0.15.1 an estimate the roster did not meet once is not trusted again every few hours: the second wait for the same
  // leg is at least half a day, the third and later a day, when the schedule re-plans the move for the job's crew. On the
  // estimate alone (a captain resting at New York the roster would never seat, JFK–BOG), the leg was held every 10 h for
  // five days and a pair of the client's Bogotá legs sub-chartered at each hold (seed 4, AWL133).
  const floor = tries >= 3 ? DAY : tries === 2 ? 12 * 60 : 0;
  const wait = sure ?? Math.max(est, g.now + floor);
  // v0.12.1 (Goma) an empty leg out of an airport a closure keeps crew out of: the jobs it drops are force majeure.
  underClosure(g, f, () => delayChain(g, f, wait, 'Waiting for crew', true, true));
  rerosterFrom(g, ac.id, g.now);
}

/**
 * v0.7: a delivery ferry is never cancelled. Without a legal crew it waits at the site a day at a time (the whole
 * chain moves 24 h, parking is charged daily) and the roster tries again; the 48 h warning was given earlier.
 */
function deliveryWait(g: GameState, f: Flight, ac: Aircraft): void {
  // Crew who reported for it stand down (rest at the site) and the trip is planned again for tomorrow: left 'on duty'
  // the trip would stay under way while its legs move a day at a time, and nobody could be added to it.
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  if (p && p.status === 'active' && !p.dutyIds.some((id) => g.duties[id]?.done)) {
    p.status = 'planned';
    for (const s of p.slots) {
      const c = s.crewId ? g.crew[s.crewId] : undefined;
      if (c?.status === 'onDuty') c.status = c.restUntil > g.now ? 'resting' : 'available';
    }
  }
  const chain = deliveryWaitDay(g, f, ac);
  for (const x of chain) {
    x.delay = 0;
    delete x.crewHeld;
    delete x.heldAt;
    delete x.crewTries;
  }
  // Work planned after the ferry moves behind it (a wave that would leave too late is dropped, as for any delay).
  const last = chain.reduce((a, b) => (b.sta > a.sta ? b : a), chain[0]);
  const behind = last && flightsOf(g, ac.id).find((x) => x.status === 'scheduled' && x.purpose !== 'delivery' && x.std >= f.std && x.std < last.sta + turnOf(ac));
  if (behind) delayChain(g, behind, last.sta + turnOf(ac), 'Delivery ferry delayed');
  rerosterFrom(g, ac.id, g.now);
}

// ---------- arrival ----------

/** Fuel, fees and catering fall on us on charter, ferry and non-billable positioning legs. */
export function paysFuel(g: GameState, f: Flight): boolean {
  if (f.kind === 'ferry') return true;
  const c = contractOf(g, f);
  if (!c || c.product.kind === 'charter') return true;
  if (c.product.kind === 'wet') return f.kind === 'positioning' && !c.product.positioningBillable;
  return false;
}

/**
 * v0.12.1 what one leg costs us to fly (pure): maintenance (after reserves), maintenance reserves (dry-leased in),
 * fuel and airport fees with catering (only when we pay them: paysFuel). `blockMin` is the block time (the arrival
 * passes the flown one; a forecast the planned f.block).
 */
export function legCostEstimate(g: GameState, f: Flight, ac: Aircraft, blockMin = f.block): { maint: number; reserves: number; fuel: number; fees: number } {
  // v0.19 a scheduled-route sector costs by its stations and passengers (network/costs.ts); the route lines (handling,
  // catering, passenger services, navigation, distribution) ride in `fees` here and are posted on their own lines.
  if (f.sched) {
    const rc = routeLegCost(g, f, ac, blockMin);
    return { maint: rc.maint, reserves: rc.reserves, fuel: rc.fuel, fees: rc.fees + rc.handling + rc.catering + rc.paxServices + rc.navCharges + rc.distribution };
  }
  const bh = blockMin / 60;
  const fh = Math.max(0, blockMin - 20) / 60;
  const t = typeOf(ac.typeId);
  const wide = t.body === 'wide' ? 1 : 0;
  const all = t.maintBH * (1 + BAL.maintAgeFactor * Math.max(0, ageOf(g, ac) - 12)) * bh;
  const reserves = ac.ownership.kind === 'dryLeaseIn' ? Math.min(all, ac.ownership.reservesPerFH * fh) : 0;
  const pays = paysFuel(g, f);
  return {
    // v0.24 the preventive maintenance programme's extra work and parts, ours (never the lessor's reserves).
    maint: all - reserves + all * pmCostX(g),
    reserves,
    fuel: pays ? t.fuelTBH * bh * g.market.fuelPrice : 0,
    fees: pays ? BAL.airportFees[wide] + (isRevenue(f) ? BAL.catering[wide] : 0) : 0,
  };
}

/** 'flight.arr': on-blocks; aircraft parked; hours and cycles; costs; on-time stats and reliability. */
export function onFlightArr(g: GameState, ev: SimEvent): void {
  const f = g.flights[ev.id];
  if (!f || f.ev !== ev.v) return;
  // Deadheads and sub-chartered legs (no aircraft): done on time; contracts bill, crew moves deadheaders.
  if (!f.aircraftId) {
    if (f.status !== 'scheduled') return;
    f.status = 'done';
    f.atd = f.std;
    f.ata = g.now;
    // v0.10.2 a rival flew our client's leg: dispatched on time when it left within 15 minutes of the schedule.
    if (f.operatedBy) noteDispatch(g, f);
    // v0.25 a leg that waited for the rival to position is late under our flight number: the contract's rule applies.
    const c = f.operatedBy && f.schedStd !== undefined && f.std > f.schedStd ? contractOf(g, f) : undefined;
    if (c && isRevenue(f)) lateLeg(g, f, c);
    touchTickets(g);
    return;
  }
  if (f.status !== 'enroute') return;
  const ac = g.fleet[f.aircraftId];
  f.status = 'done';
  f.ata = g.now;
  cue('flightArr', { title: `${f.no} landed in ${AIRPORT_BY_CODE[f.to]?.city ?? f.to}`, body: `${g.fleet[f.aircraftId]?.reg ?? ''} from ${AIRPORT_BY_CODE[f.from]?.city ?? f.from}`.trim(), tone: 'info', ref: { kind: 'flight', id: f.id } });
  if (AIRPORT_BY_CODE[f.to]?.ice) v09Stats(g).antarctic = (v09Stats(g).antarctic ?? 0) + 1;
  touchStatus(g, f.aircraftId);
  if (!ac) return;
  ac.flightId = null;
  ac.at = f.to;
  if (ac.status === 'flying') ac.status = 'available';
  // v0.23.3 the last leg of a move the player ordered: the aircraft stays here until it has work (no ferry home).
  if (f.pos && f.to === f.pos.to) ac.parked = f.to;
  const block = Math.max(0, g.now - (f.atd ?? f.std));
  const bh = block / 60;
  const fh = Math.max(0, block - 20) / 60;
  ac.hours += fh;
  ac.cycles += 1;
  // v0.7.2 daily block minutes, the last 90 days ("Which one?": the least used aircraft).
  const day = Math.floor(g.now / DAY);
  const bd = (ac.bhDays ??= []);
  if (bd.length && bd[bd.length - 1][0] === day) bd[bd.length - 1][1] += Math.round(block);
  else bd.push([day, Math.round(block)]);
  while (bd.length && bd[0][0] <= day - 90) bd.shift();
  // v0.24 the sold flying behind the 'booked' figure (ops/booked.ts).
  noteBooked(ac, f, block, g.now);
  ac.maint.fhSinceA += fh;
  ac.maint.fhSinceC += fh;
  // v0.24 the preventive maintenance programme fixes more at the night stop: fewer defects deferred.
  ac.maint.deferred = Math.min(1, ac.maint.deferred + 0.0005 * ageF(g, ac) * pmFactors(g).deferred);
  // Costs (v0.12.1 legCostEstimate: the same sums the cash forecast reads).
  const cost = legCostEstimate(g, f, ac, block);
  if (ac.ownership.kind === 'dryLeaseIn') post(g, 'reserves', -Math.round(cost.reserves));
  post(g, 'maintenance', -Math.round(cost.maint));
  if (paysFuel(g, f)) {
    post(g, 'fuel', -Math.round(cost.fuel));
    // v0.9 §Y.2 fuel at cost: a jumbo charter's revenue legs re-bill the actual burn to the client.
    // v0.12.1 accrued now (not deferred): the re-bill is revenue of the month it is flown, on the statement.
    const fc = contractOf(g, f);
    if (fc && fc.product.kind === 'charter' && fc.product.fuelAtCost && isRevenue(f)) {
      invoice(g, { clientId: fc.clientId, contractId: fc.id, desc: `Fuel re-billed: ${f.no}`, amount: Math.round(cost.fuel), cat: 'otherRevenue', dueDays: fc.payment.basis === 'arrears' ? fc.payment.dueDays : 7 });
    }
    if (f.sched) {
      // v0.19 the route lines on their own (network/costs.ts).
      const rc = routeLegCost(g, f, ac, block);
      post(g, 'airportFees', -Math.round(rc.fees));
      for (const [k, cat] of ROUTE_COST_CATS) post(g, cat, -Math.round(rc[k]));
    } else post(g, 'airportFees', -cost.fees);
  }
  g.finance.current.bh = Math.round((g.finance.current.bh + bh) * 100) / 100;
  // v0.12.1 one cabin crew short (ORO.CC.205(c)) covers the sector in hand only: the seat is required again for the
  // next leg (bot seed 4: LH2081 KGS–FRA flew back with 3 cabin crew and a full load).
  if (f.reducedCabin) cabinSeatBack(g, f, ac);
  // Stats and reliability (revenue legs).
  const s = stats(g);
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  if (d && d.augment > 0 && f.block >= 6 * 60) s.augmentedDuties++;
  if (f.block >= 16 * 60) s.ulrSectors++;
  if (isRevenue(f)) {
    s.legs++;
    // v0.25 r2 passengers for the milestones (a leg without a count: 85 % of the cabin, the game's usual estimate).
    countPax(g, f.pax ?? ac.cabin.total * 0.85);
    const onTime = g.now <= schedSta(f) + 15;
    if (onTime) s.onTime++;
    else s.delayed++;
    legOutcome(g, onTime ? 100 : 60);
    // v0.25 r2 now and then a passenger writes in (text only).
    passengerLetter(g, f, ac);
  }
}

/** v0.12.1 after a leg flown one cabin crew short: the seat it left empty is a required seat again (the roster fills it). */
function cabinSeatBack(g: GameState, f: Flight, ac: Aircraft): void {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  const s = p?.slots.find((x) => x.above && !x.crewId && x.role === 'CC');
  if (!s) return;
  delete s.above;
  rerosterFrom(g, ac.id, g.now);
}

// ---------- player action ----------

/** Delays a scheduled flight (e.g. holding for a late VIP) and ripples to the aircraft's following legs. */
export function delayFlight(g: GameState, flightId: string, minutes: number, reason: string): ActionResult {
  const f = g.flights[flightId];
  if (!f) return { ok: false, error: 'Flight not found' };
  if (f.status !== 'scheduled') return { ok: false, error: 'This flight has already left' };
  if (!f.aircraftId) return { ok: false, error: 'Not operated by our aircraft' };
  const m = Math.round(minutes);
  if (!(m >= 5 && m <= 24 * 60)) return { ok: false, error: 'Delay between 5 minutes and 24 hours' };
  const std = Math.max(f.std + f.delay, g.now) + m;
  // The player accepts this lateness: recovery's cap counts on top of it.
  f.lateOk = Math.max(f.lateOk ?? 0, std - (f.schedStd ?? f.std));
  const before = stats(g).cancelled;
  const was = Math.max(f.std + f.delay, g.now);
  const n = delayChain(g, f, std, reason || 'Held by operations', false);
  const dropped = stats(g).cancelled - before;
  // v0.14.1 a delay into a night curfew runs on to the first legal departure (delayChain): say so.
  const got = f.status === 'scheduled' ? f.std + f.delay - was : m;
  return { ok: true, msg: `${f.no} delayed ${fmtDuration(got)}${got > m ? ' (to the end of the night curfew)' : ''}${n ? `; ${n} later leg${n > 1 ? 's' : ''} moved` : ''}${dropped ? `; ${dropped} leg${dropped > 1 ? 's' : ''} cancelled` : ''}` };
}

// ---------- housekeeping ----------

/**
 * Daily: drop done/cancelled flights a week after on-blocks (crew tickets after two days), which keeps a big
 * fleet's save small; billing (contract use), stats and crew logs already hold what they need.
 */
export function pruneFlights(g: GameState): void {
  const ids: string[] = [];
  // v0.12.1 (review) each aircraft's last leg flown stays: it says how the aircraft got where it stands (permitOf: an
  // event's permit lets it out; S1027: CS-TCS's permit out of closed Goma lapsed when its inbound leg was pruned).
  const lastOf = new Map<string, Flight>();
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'done' || f.kind === 'deadhead' || !f.aircraftId) continue;
    const x = lastOf.get(f.aircraftId);
    if (!x || f.std > x.std || (f.std === x.std && f.id > x.id)) lastOf.set(f.aircraftId, f);
  }
  const keep = new Set(lastOf.values());
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'done' && f.status !== 'cancelled') continue;
    if (keep.has(f)) continue;
    if ((f.ata ?? f.sta) < g.now - (f.kind === 'deadhead' ? 2 : 7) * DAY) ids.push(f.id);
  }
  if (ids.length) removeFlights(g, ids);
}

// v0.9.1: a leg whose departure or arrival airport is still closed when it would leave waits for the reopening (3 h
// after it, as the player's "wait"), moved before its crew report: they stay at the hotel instead of on duty at the gate.
setClosedWaitHook((g, id) => {
  const f = g.flights[id];
  if (!f || f.status !== 'scheduled' || !f.aircraftId) return false;
  const own = permitOf(g, f);
  // v0.12.1 the destination is read at the landing, not the departure (BLU1117 FRA–PUJ, landing after Punta Cana
  // reopened, was held for nothing).
  const e = closedAirport(g, f.from, f.std, own) ?? closedAirport(g, f.to, f.std + f.block, own);
  if (!e) return false;
  const at = closedUntil(e) + 3 * 60;
  if (at <= f.std) return false;
  f.closedBy = e.id;
  // v0.12.1 never drops another job's legs without asking (waitAtGate's card): it waits for the answer instead.
  if (strandedAsk(g, f, e, at)) return false;
  // v0.12.1 the wait and its knock-on on the aircraft's later legs are not ours: excused (no delay penalty); (Goma)
  // a leg it drops past its cap is force majeure.
  underClosure(g, f, () => delayChain(g, f, at, `Waiting: ${e.title}`, false), e);
  return f.status === 'scheduled' && f.std >= at;
});

// v0.5.2: a crew short of rest after a late finish: the duty's first leg waits for them (crew.guardDuty).
setRestDelayHook((g, f, std) => {
  if (f.status !== 'scheduled' || std <= f.std) return false;
  const was = f.std;
  const n = delayChain(g, f, std, 'Crew rest');
  if (f.std + f.delay < std) return false;
  pushMessage(g, {
    tone: 'info', cat: 'ops', title: `${f.no} delayed ${fmtDuration(std - was)}`,
    body: `Crew rest: a late finish left the crew short of their minimum rest, so the report moves back. ${f.from}–${f.to} now off blocks ${fmtTime(std)} UTC${n ? `; ${n} later leg${n > 1 ? 's follow' : ' follows'}` : ''}.`,
    ref: { kind: 'flight', id: f.id },
  });
  return true;
});
