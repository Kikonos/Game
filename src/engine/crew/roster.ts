// Auto-roster, change sync and disruption APIs (B2). DESIGN.md §4.2, §5.3.

import { fileReport } from '../ops/safetyLog';
import type { RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { addDeadhead, deadheadFlights, flightsOf, flightsRev, markFlightsChanged, removeFlights, retimeFlight, touchTickets } from '../core/entities';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { requestPause } from '../core/pause';
import { canFill, complement, isPilot, typeOf } from '../core/perf';
import { DAY, fmtDateTime, fmtDay, fmtTime, monthKey } from '../core/time';
import { flightNoAt, isDeparture, nextDeparture, prevDeparture } from '../ops/commercial';
import type { ActionResult, CrewMember, CrewSlot, Duty, Flight, GameState, Legality, Minute, Pairing, Role } from '../core/types';
import { acceptable, COVER_AHEAD, crewIds, crewIssuesFor, crewKey, mergeSegs, openDuties, otherTrip, overForAnyone, planCrew, type CrewPlan } from './check';
import { deletePairing, dropGoneCrew, dutyLegality, emptyDuty, longLead, TOUR_STAGGER, noteCrewOkWhy, unboardGone, planAircraft, queueDuty, refreshPairing, setCrewOkHook, setCrewTakeHook, setCrewTrailOkHook, setDropBuyBackHook, setReleaseHook, setRetickHook, splitPairing, splitUnderWay, syncDuty } from './duties';
import { crewName } from './generate';
import { callIfOnStandby, dropStandby, standbyFor, callFromStandby } from './standby';
import { applyBuyBack, buyBackFor, buyBackMode, undoBuyBack, type BuyBack } from './buyBack';
import { dayIndex, dayLabel, fitStandby, rosterHorizon, midnight, monthFloorIssue, offDaysHit, offMovable, offSwappable, takeOffDays, takesPublishedOff, v09Stats as v09StatsOf } from './dayPlan';
import { infoOf } from './outOfHours';
import { setOffTourHook } from './leave';
import { confirmAlarm } from './selfCheck';
import { restMarked } from './restMarks';
import { lateChange, moraleShock, nextReport } from './morale';
import { cabinFdpCap, DISCRETION, evalSegs, levelOf, LIMITS, TICKET_CONNECT, minRest, mkSeg, posRestNeed, recoveryAnchor, tzDeltaH, worst, type LegalityIssue, type Seg } from './rules';
import { cabinOwnReport, emptyLegsOnly, planRest, restCabinN, restLegs, restOf, restPlan } from './restPlan';
import { aboard, aboveEmpty, cabinEarly, block28, crewCount, crewIx, crewRev, requiredEmpty, ctxOf, dhBlock, droppableHome, dutySegs, extCutAt, freshReport, locAt, noteRiders, OUT_CONNECT, outExtra, outMerges, outStillFits, passengers, planHome, planOut, posSeg, revenueRide, rideCheckIn, rideHomeFrom, ridesHome, rideLegIds, rideRoom, rideSeats, segsOf, segsTagOf, standsBy, slotAfter, snapDeparture, ticketSlotOk, takeLostRides, takeSkippedFull, ticketPrice, touchCrew, touchCrewState, typeIdOf, withoutTickets } from './timeline';
import { changeHome, deploymentOf, guestOn, homeOf, tourDay, tourHolding, tourHomePlan, tourSpan } from './tours';
import { plainWhy } from './reasons';
import { previewCopy } from './atomic';
import { isolatePauses } from '../core/pause';
import { isAnnual, leaveBackPlan, leaveBackTaken, leaveHomePlan, leaveHomeTrip, leaveHorizon, leaveTicketsOf, LEAVE_BACK_BUFFER, LEAVE_BACK_GAP } from './leaveTrips';

export { buildDuties } from './duties';

export interface RosterResult {
  /** Slots filled. */
  assigned: number;
  /** Flights still missing crew. */
  uncovered: string[];
  deadheads: number;
  /** Ticket + hotel cost committed. */
  cost: number;
}

export const emptyResult = (): RosterResult => ({ assigned: 0, uncovered: [], deadheads: 0, cost: 0 });

const SLOT_ORDER: Role[] = ['CPT', 'FO', 'PUR', 'CC'];

/** On wet leases the client buys crew tickets and hotels (RESEARCH §2.2). */
export function clientPaysCrewTravel(g: GameState, p: Pairing | undefined): boolean {
  const c = p?.contractId ? g.contracts[p.contractId] : undefined;
  return c?.product.kind === 'wet';
}

// ---------- crew on pairings ----------

/** Operating crew on the pairing's flights still to fly. */
export function setFlightsCrew(g: GameState, p: Pairing): void {
  // (Bug 1108b: a far base's reserve, and a tour's relief pilots on a plain day, stand by at the station: not operating.)
  const all = p.slots.filter((s) => s.crewId).map((s) => s.crewId!);
  for (const d of openDuties(g, p)) {
    const ids = all.filter((id) => !standsBy(g, p, d, id));
    for (const fid of d.flightIds) {
      const f = g.flights[fid];
      if (f && f.status === 'scheduled') {
        f.crewIds = [...ids];
        f.dutyId = d.id;
      }
    }
  }
}

/** Operating crew of a flight from its duty's pairing (written at off-blocks so arrivals move the right crew). */
export function boardCrew(g: GameState, f: Flight): void {
  if (f.kind === 'deadhead' || !f.dutyId) return;
  const d = g.duties[f.dutyId];
  const p = d ? g.pairings[d.pairingId] : undefined;
  if (!p || !d) return;
  const ids = p.slots.filter((s) => s.crewId && !standsBy(g, p, d, s.crewId)).map((s) => s.crewId!);
  if (ids.join() !== f.crewIds.join()) f.crewIds = ids;
}

type TicketLike = { from: string; to: string; std: Minute; sta: Minute; rideId?: string; leaveTrip?: 'home' | 'back' };

/** Buys a ticket for a group and attaches it to a duty; cost posted to 'deadhead' unless the client pays. */
function buyTicket(g: GameState, p: Pairing, d: Duty, crewIds: string[], t: TicketLike, res: RosterResult, why?: string): Flight | null {
  // v0.7.1: a chartered jet already booked for these crew (planCrew used it as their ride out): nothing to buy.
  const booked = (t as Partial<Flight>).id ? g.flights[(t as Partial<Flight>).id!] : undefined;
  if (booked && booked.charter && booked.status === 'scheduled') {
    if (!d.deadheadIds.includes(booked.id)) d.deadheadIds.push(booked.id);
    return booked;
  }
  const ride = t.rideId ? g.flights[t.rideId] : undefined;
  if (ride && ride.status === 'scheduled') {
    // v0.12.1 as many as there are seats free ride our flight (a revenue leg's passengers come first); the others fly
    // on the airline ticket the plan would have bought without the ride (or another of our flights with seats).
    const on = new Set(ride.riders ?? []);
    let room = rideRoom(g, ride);
    const seated = crewIds.filter((id) => on.has(id) || (room-- > 0));
    const left = crewIds.filter((id) => !seated.includes(id));
    if (seated.length) {
      ride.riders = [...new Set([...(ride.riders ?? []), ...seated])];
      noteRiders(g, ride);
      if (!d.deadheadIds.includes(ride.id)) d.deadheadIds.push(ride.id);
      touchTickets(g);
    }
    if (!left.length) return ride;
    const out = ride.to === (g.flights[d.flightIds[0]]?.from ?? d.restAt) && ride.sta <= d.report;
    const alt = out ? planOut(g, p, d, ride.from) : planHome(d, ride.to, cabinEarly(g, p, d));
    const f = buyTicket(g, p, d, left, alt, res, why);
    return seated.length ? ride : f;
  }
  const cost = clientPaysCrewTravel(g, p) ? 0 : ticketPrice(t.from, t.to) * crewIds.length;
  // v0.12.1 never a ticket already gone: an illegal plan's fallback ticket (a swap bought 'TP 311 LIS–GOM, lands 26 Oct
  // 15:15' on 27 Oct) leaves at the first hour it can still be checked in for.
  let late = Math.max(0, Math.ceil((g.now + BAL.deadheadCheckIn) / 60) * 60 - t.std);
  // v0.12.1 a ticket home waits for a seat that exists: no closed airport, no landing in a night curfew.
  // Rotations round: and a departure of the route's timetable with seats; one passed over as full is named.
  let note = '';
  if (t.std < d.release && !isDeparture(t.from, t.to, t.std + late)) {
    // A ticket out planned off the timetable (a fallback plan): the last departure before it that can still be checked
    // in for, else no seat.
    const before = prevDeparture(t.from, t.to, t.std + late);
    if (before === null || before < g.now + BAL.deadheadCheckIn || before + (t.sta - t.std) > d.report - OUT_CONNECT) return null;
    late = before - t.std;
  }
  if (t.std >= d.release || !isDeparture(t.from, t.to, t.std + late)) {
    // v0.12.1 (review) no seat at all (a closure past SLOT_AHEAD): nothing is bought; the crew wait at the hotel and
    // the daily run home (sendStrandedHome) buys one once a seat exists.
    const at = slotAfter(g, t.from, t.to, t.std + late, t.sta - t.std);
    if (at === null) {
      if (process.env.DBG_TICKET) console.log('DBG no seat', t.from, t.to, fmtDateTime(t.std + late), 'now', fmtDateTime(g.now));
      return null;
    }
    const full = takeSkippedFull(t.from, t.to, at);
    if (full !== null) note = `${flightNoAt(t.from, t.to, full)} ${fmtTime(full)} full: booked on the next departure`;
    late = at - t.std;
  }
  const whyText = [why, note].filter(Boolean).join('. ');
  // Rotations round: crew of one trip on the same departure travel on one booking (the player's save: nine on one
  // ticket and one on another for the same leg; six single tickets LIS–HAM at the same hour).
  const same = d.deadheadIds.map((id) => g.flights[id]).find((x) => !!x && x.kind === 'deadhead' && x.status === 'scheduled' && !x.charter && x.from === t.from && x.to === t.to && x.std === t.std + late && x.crewIds.length + crewIds.length <= 20);
  if (same) {
    for (const id of crewIds) if (!same.crewIds.includes(id)) same.crewIds.push(id);
    same.cost = (same.cost ?? 0) + cost;
    if (whyText && same.why !== whyText) same.why = same.why ? `${same.why}; ${whyText}` : whyText;
    touchTickets(g);
    leaveAfterTicket(g, crewIds, same);
    if (cost) post(g, 'deadhead', -cost);
    res.deadheads++;
    res.cost += cost;
    return same;
  }
  const f = addDeadhead(g, { crewIds, from: t.from, to: t.to, std: t.std + late, sta: t.sta + late, cost, contractId: p.contractId });
  if (whyText) f.why = whyText;
  leaveAfterTicket(g, crewIds, f);
  if (cost) post(g, 'deadhead', -cost);
  d.deadheadIds.push(f.id);
  res.deadheads++;
  res.cost += cost;
  return f;
}

/** Local days a block covers (a day counts when the block holds 6 h of it: dayPlan's blockOn). */
function blockDays(base: string, from: Minute, to: Minute): number {
  let n = 0;
  for (let k = Math.floor(from / DAY) - 1; k <= Math.floor(to / DAY) + 1; k++) {
    const a = midnight(base, k);
    if (from < a + DAY - 6 * 60 && to > a + 6 * 60) n++;
  }
  return n;
}

/**
 * Crew-planning round (26 Oct 2026): annual leave (or a course) starts once the crew member is home. A ticket home
 * that lands after the start of a leave not yet begun (the rest after a late landing, or the 36 h recovery at the hotel,
 * comes first: positioning is duty) moves the start of that leave to the landing, the leave keeping its days (seeds
 * 2-5 and the player's save: crew flew home on a deadhead on the first morning of their leave).
 */
export function leaveAfterTicket(g: GameState, crewIds: Iterable<string>, t: { std: Minute; sta: Minute; to: string; leaveTrip?: 'home' | 'back' }): void {
  for (const id of crewIds) {
    const c = g.crew[id];
    // A leave not begun (or beginning this minute) that a ticket home lands inside. (A ticket on to a trip across the
    // start of a leave is the roster's to refuse, never a reason to move the leave.)
    // v0.19.3 (annual leave) only a ticket that left before it: one leaving inside it is travel on a leave day (the
    // leave keeps its dates), and the leave's own trips never move it.
    const hit = (b: NonNullable<CrewMember['blocks']>[number]) =>
      (b.why === 'leave' || b.why === 'training') && b.from >= g.now && b.from < t.sta && b.to > t.sta && t.to === c.base && !t.leaveTrip && !(isAnnual(b) && t.std >= b.from);
    if (!c?.blocks?.some(hit)) continue;
    c.blocks = c.blocks.map((b) => {
      if (!hit(b)) return b;
      // Leftover-breach round: the block a resignation leaves behind (from the last day on) is the notice itself: it
      // ends when they land home (invariant seed 5: crew on notice, left at an outstation, flew home hours after it).
      if (c.notice && b.why === 'leave' && b.from === c.notice.leaves) {
        c.notice = { ...c.notice, leaves: t.sta };
        return { ...b, from: t.sta };
      }
      // (A course keeps its dates: only its start waits for them.)
      const days = blockDays(c.base, b.from, b.to);
      const x = { ...b, from: t.sta };
      if (b.why === 'leave') while (blockDays(c.base, x.from, x.to) < days) x.to += DAY;
      return x;
    });
    touchCrew(g);
  }
}

/** Every ticket still to fly, as above (a ticket moved by any other path; daily, after the stranded crew go home). */
export function leaveAfterTickets(g: GameState): void {
  for (const f of deadheadFlights(g)) if (f.status === 'scheduled' && f.crewIds.length && f.sta > g.now) leaveAfterTicket(g, f.crewIds, f);
}

/**
 * Takes a crew member off a ticket or a ride. True when the flight no longer carries any of our crew as
 * passengers (a commercial ticket left empty is cancelled; our own leg flies on without riders).
 */
/** Rotations round, dev/audit hook: a crew member taken off a ticket not yet flown, and why (scripts/ticketlog.ts). */
let dropSpy: ((g: GameState, f: Flight, crewId: string, why: string) => void) | null = null;
export function setDropSpy(f: typeof dropSpy): void {
  dropSpy = f;
}
let dropWhy = 'dropped';
function unboard(g: GameState, f: Flight, crewId: string): boolean {
  if (dropSpy && f.std > g.now) dropSpy(g, f, crewId, dropWhy);
  if (f.kind === 'deadhead') {
    f.crewIds = f.crewIds.filter((x) => x !== crewId);
    // An unused ticket is simply dropped (its cost is sunk): no cancelled tickets piling up in the save.
    if (!f.crewIds.length) {
      removeFlights(g, [f.id]);
      forgetTicket(g, f.id);
    } else touchTickets(g);
    return !f.crewIds.length;
  }
  f.riders = (f.riders ?? []).filter((x) => x !== crewId);
  if (!f.riders.length) delete f.riders;
  touchTickets(g);
  return !f.riders;
}

/**
 * Debug round (Dec 2026): a ticket dropped is gone from every duty that listed it. The crew index's ticket → duty map
 * does not know a ticket bought earlier in the same roster run (fillAll keeps the index as it was), so a ticket home
 * bought for one trip and dropped by the next (CrewPlan.drop) stayed on its duty (Hajj Airlift at its start: 'duty dugg
 * lists missing ticket fny', eight duties).
 */
function forgetTicket(g: GameState, fid: string): void {
  for (const d of Object.values(g.duties)) if (d.deadheadIds.includes(fid)) d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
}

/**
 * v0.27 one booking per departure: a ticket of a duty that leaves on the same airline departure as another of that
 * duty's tickets (a set member added later, a ticket re-timed or moved onto the set's last duty) joins that booking,
 * the older one: its crew and cost are added, nothing is bought or refunded (seed 21: set 4 at Copenhagen home on two
 * bookings of the same flight, three on each). Returns the booking kept.
 */
function joinBooking(g: GameState, d: Duty, f: Flight): Flight {
  if (f.kind !== 'deadhead' || f.charter || f.status !== 'scheduled' || !d.deadheadIds.includes(f.id)) return f;
  const x = d.deadheadIds.map((id) => g.flights[id]).find((o) => !!o && o !== f && o.kind === 'deadhead' && !o.charter && o.status === 'scheduled'
    && o.from === f.from && o.to === f.to && o.std === f.std && o.sta === f.sta && o.leaveTrip === f.leaveTrip && o.contractId === f.contractId
    && new Set([...o.crewIds, ...f.crewIds]).size <= 20);
  if (!x) return f;
  const [keep, gone] = x.id < f.id ? [x, f] : [f, x];
  for (const id of gone.crewIds) if (!keep.crewIds.includes(id)) keep.crewIds.push(id);
  keep.cost = (keep.cost ?? 0) + (gone.cost ?? 0);
  const whys = [...(keep.why ?? '').split('; '), ...(gone.why ?? '').split('; ')].filter(Boolean);
  if (whys.length) keep.why = [...new Set(whys)].join('; ');
  d.deadheadIds = d.deadheadIds.filter((id) => id !== gone.id);
  removeFlights(g, [gone.id]);
  touchCrew(g);
  return keep;
}

/** v0.27 joinBooking for each of a duty's tickets. */
function joinBookings(g: GameState, d: Duty): void {
  for (const id of [...d.deadheadIds]) {
    const f = g.flights[id];
    if (f && d.deadheadIds.includes(id)) joinBooking(g, d, f);
  }
}

/** Takes crew off tickets home their new trip makes unnecessary (CrewPlan.drop; a ticket left empty is cancelled). */
function dropPlanned(g: GameState, crewId: string, ids: string[]): void {
  for (const fid of ids) {
    const f = g.flights[fid];
    // A ticket or ride left with none of our crew comes off every duty that listed it (forgetTicket).
    if (f && f.status === 'scheduled' && aboard(f, crewId) && unboard(g, f, crewId)) forgetTicket(g, fid);
  }
}

/**
 * Crew planning round: a crew member's own tickets to `to` not yet flown that belong to no trip (the ticket to a new
 * crew base, sendHome) are dropped, as when a base move is called off. Returns how many.
 */
export function dropTicketsTo(g: GameState, crewId: string, to: string): number {
  const ix = crewIx(g);
  const ids = (ix.tickets.get(crewId) ?? []).filter((f) => f.status === 'scheduled' && f.std > g.now && f.to === to && aboard(f, crewId) && !ix.ticketDuty.get(f.id)).map((f) => f.id);
  dropPlanned(g, crewId, ids);
  return ids.length;
}

/** Groups the planned tickets of newly assigned crew (one ticket per group travelling together). */
export function buyTickets(g: GameState, p: Pairing, plans: Map<string, CrewPlan>, res: RosterResult): void {
  const duties = openDuties(g, p);
  for (const [id, plan] of plans) if (plan.drop) dropPlanned(g, id, plan.drop);
  // v0.22.1 a side trip from a tour station: the seat remembers the station they go back to (crew/tours.ts homeOf).
  for (const [id, plan] of plans) {
    const seat = p.slots.find((s) => s.crewId === id);
    if (seat && plan.backTo) seat.backTo = plan.backTo;
    else if (seat && plan.segs.length) delete seat.backTo;
    // v0.23 ... and whether they hold it as a guest (this part's duties only) or as a member of the set.
    if (seat && plan.segs.length) seatAs(seat, plan);
  }
  if (!duties.length) return;
  const first = duties[0];
  const last = duties[duties.length - 1];
  const groups = new Map<string, { d: Duty; t: TicketLike; ids: string[]; why: string }>();
  for (const [id, plan] of plans) {
    for (const [t, d] of [[plan.out, first], [plan.home, last]] as const) {
      if (!t) continue;
      const k = `${d.id}:${t.from}:${t.to}:${t.std}:${t.rideId ?? ''}`;
      const gr = groups.get(k) ?? { d, t, ids: [], why: ticketWhy(g, p, id, t === plan.out, t) };
      gr.ids.push(id);
      groups.set(k, gr);
    }
  }
  for (const gr of groups.values()) buyTicket(g, p, gr.d, gr.ids, gr.t, res, gr.why);
  // v0.19.3 crew back from an annual leave begun away: their trip back out on its last day (not duty, not the trip's).
  const back = [...plans].filter(([, x]) => !!x.leaveBack).map(([id]) => id);
  if (back.length) leaveTrips(g, back);
  // v0.12.1 later trips whose ticket out this one leaves wrong are re-ticketed from where the crew will be (read on the
  // timeline with this trip in it).
  if ([...plans.values()].some((x) => x.retick?.length)) touchCrew(g);
  for (const [id, plan] of plans) {
    const c = g.crew[id];
    for (const qid of plan.retick ?? []) {
      const q = g.pairings[qid];
      // (Else that trip is re-checked now: the roster re-crews it while there is time.)
      if (c && q && q.status === 'planned' && !retick(g, q, c) && q.aircraftId && recheckPairing(g, q).level === 'illegal' && g.company.policies.autoRoster) rerosterFrom(g, q.aircraftId, g.now);
    }
  }
}

/** v0.23 the seat's kind follows the plan its holder was accepted on: a guest (CrewPlan.guest) or a member of the set. */
function seatAs(seat: CrewSlot, plan: CrewPlan): void {
  if (plan.guest) seat.guest = true;
  else delete seat.guest;
}

/** v0.6: the crew member whose own absence (sickness, course, leaving) is being rostered around: no late-change hit. */
let ownRelease: string | null = null;

/**
 * v0.23.1 cabin crew giving a type up at the end of a booked course (a class's `drop`): per person, the day before the
 * class starts. They are not rostered on that type for a trip that ends later (their trips on it went back to the
 * roster at booking). Empty for most games.
 */
export function droppingAt(g: GameState, family: RatingFamily): Map<string, Minute> | null {
  let out: Map<string, Minute> | null = null;
  for (const k of Object.values(g.classes ?? {})) {
    if ((k.status !== 'planned' && k.status !== 'running') || !k.drop) continue;
    for (const [id, f] of Object.entries(k.drop)) if (f === family) (out ??= new Map()).set(id, k.start - DAY);
  }
  return out;
}

/** True when `c` gives `family` up at a course before the trip [.., end) ends (droppingAt). */
const goingOff = (drops: Map<string, Minute> | null, c: CrewMember, end: Minute): boolean => !!drops && drops.has(c.id) && end > drops.get(c.id)!;

/**
 * v0.23.1 a cabin crew member's trips on a type from `from` on go back to the roster (a type they give up at the end of
 * a course: conversion.ts), the seats re-crewed. Returns the trips touched.
 */
export function releaseTrips(g: GameState, crewId: string, family: RatingFamily, from: Minute, why: string): number {
  const hit = (crewIx(g).pairingsOf.get(crewId) ?? []).filter((p) => p.status !== 'done' && p.status !== 'broken' && p.start >= from && p.aircraftId && typeOf(typeIdOf(g, p)).family === family);
  if (!hit.length) return 0;
  for (const p of hit) releaseCrew(g, p, crewId, why);
  fillAll(g, hit, emptyResult(), new Set([crewId]));
  for (const p of hit) if (g.pairings[p.id]) recheckPairing(g, p);
  return hit.length;
}

/**
 * Rotations round: what a crew ticket is for, in plain words (Flight.why): a tour's own change, a replacement for someone
 * who left a seat early (the seat remembers whom and why: CrewSlot.left), or a trip's own positioning.
 */
function ticketWhy(g: GameState, p: Pairing, crewId: string, out: boolean, t?: TicketLike): string {
  const seat = p.slots.find((s) => s.crewId === crewId);
  const left = seat?.left && seat.left.crewId !== crewId ? seat.left : undefined;
  const who = left ? g.crew[left.crewId] : undefined;
  if (out && left) return `Replaces ${who ? crewName(who) : 'a crew member'}: ${left.why}`;
  const dep = p.deploymentId ? g.deployments[p.deploymentId] : undefined;
  // Bug 1108b: home for a leave or a course (it starts within two days of landing), or back out after one.
  const c = g.crew[crewId];
  // (v0.19.3 never 'Home for annual leave': a leave that begins away has its own trip home on its first day.)
  const blk = t && c?.blocks?.find((b) => (b.why === 'training' || (out && b.why === 'leave')) && (out ? b.to <= t.std && b.to > t.std - 7 * DAY : b.from >= t.sta - DAY && b.from < t.sta + 2 * DAY));
  if (blk) {
    const what = blk.why === 'training' ? 'a course' : blk.annual ? 'annual leave' : 'leave';
    const where = p.tour ? `set ${p.tour.set + 1}${dep ? ` at ${dep.base}` : ''}` : 'the next trip';
    return out ? `Back to ${where} after ${what}` : `Home for ${what} from ${fmtDay(blk.from + 720)}`;
  }
  // v0.23 a guest covering a duty or two of the set: said so (they are not the set's tour out or home).
  if (p.tour && seat?.guest) return out ? `Covers a seat of set ${p.tour.set + 1}${dep ? ` at ${dep.base}` : ''}` : seat.backTo && t && t.to === seat.backTo ? `Back to their own set at ${seat.backTo}` : `Home after covering set ${p.tour.set + 1}${dep ? ` at ${dep.base}` : ''}`;
  if (p.tour) return `${out ? 'Tour out' : 'Tour home'}: set ${p.tour.set + 1}${dep ? ` at ${dep.base}` : ''}`;
  // v0.22.1 a side trip flown from a tour station: the way back to the set there.
  if (!out && t && seat?.backTo && t.to === seat.backTo) return `Back to the set at ${seat.backTo} after the trip`;
  return out ? 'Trip out' : 'Trip home';
}

/** v0.25 who had an early-home note this minute (one line per person). v0.26 per game: a second game in the same
 *  page (a preview copy, a test running two games side by side) never hides a note of the first. */
const notedBy = new WeakMap<GameState, { at: Minute; ids: Set<string> }>();

/**
 * Rotations round: a tour's crew member going home before the rotation ends is told plainly in the Inbox. v0.25 a burst
 * (the Malteser save, 3 Aug 2027: seven notes in one minute, 'Block 28d 102:07 > 100:00') is one note per set: an unread
 * note for the same set this minute takes the name ('Set 2 at RUH: 7 crew go home early' / 'Caruana, Rossi and Vella:
 * over 100 block hours in 28 days.'), the reason in plain words. The note is read back from its own text, so a game
 * loaded in that minute merges alike.
 */
export function earlyHomeNote(g: GameState, c: CrewMember, set: string, why: string, tail: string): void {
  // v0.25 one line per person: taken off two parts of the set's trip in the same minute is still one name.
  let nb = notedBy.get(g);
  if (!nb || nb.at !== g.now) notedBy.set(g, (nb = { at: g.now, ids: new Set() }));
  if (nb.ids.has(`${c.id}|${set}`)) return;
  nb.ids.add(`${c.id}|${set}`);
  const name = crewName(c);
  const suffix = `. ${set}, ${tail}`;
  const prev = g.messages.find((m) => m.t === g.now && !m.read && m.cat === 'crew' && / go(es)? home early$/.test(m.title) && m.body.endsWith(suffix));
  if (!prev) {
    pushMessage(g, { tone: 'info', cat: 'crew', cue: 'message', title: `${name} goes home early`, body: `${why}${suffix}`, ref: { kind: 'crew', id: c.id } });
    return;
  }
  const head = prev.body.slice(0, -suffix.length);
  const one = / goes home early$/.exec(prev.title) ? prev.title.replace(/ goes home early$/, '') : null;
  const entries: { names: string[]; why: string }[] = one
    ? [{ names: [one], why: head }]
    : head.split('; ').map((x) => {
      const k = x.indexOf(': ');
      return { names: x.slice(0, k).split(/, | and /), why: x.slice(k + 2) };
    });
  const low = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);
  const same = entries.find((e) => low(e.why) === low(why));
  if (same) same.names.push(name);
  else entries.push({ names: [name], why });
  const list = (n: string[]) => (n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n[0]);
  const n = entries.reduce((a, e) => a + e.names.length, 0);
  prev.title = `${set}: ${n} crew go home early`;
  prev.body = `${entries.map((e) => `${list(e.names)}: ${low(e.why)}`).join('; ')}${suffix}`;
  delete prev.ref;
}

/** v0.25 early-home notes held while a re-roster runs (null: none runs, a note is written at once). */
let heldHome: { crewId: string; depId: string; set: number; from: Minute; args: [string, string, string] }[] | null = null;

/**
 * v0.25 the held early-home notes once the re-roster is done: written only for crew who no longer fly any duty of
 * their set's tour from where they were taken off (the Malteser save: 'Set 3 at DEL: 7 crew go home early' while all
 * seven flew on out of DEL until the tour ended). Those who stay keep no reason for a ticket home.
 */
function flushEarlyHome(g: GameState, held: NonNullable<typeof heldHome>): void {
  for (const h of held) {
    const c = g.crew[h.crewId];
    if (!c) continue;
    const stays = (crewIx(g).pairingsOf.get(c.id) ?? []).some((q) => q.status !== 'done' && q.status !== 'broken' && q.tour?.set === h.set
      && q.deploymentId === h.depId && !guestOn(q, c.id) && q.slots.some((s) => s.crewId === c.id) && openDuties(g, q).some((d) => d.report >= h.from));
    if (!stays) earlyHomeNote(g, c, ...h.args);
    else if (c.homeWhy?.at === g.now) delete c.homeWhy;
  }
}

/** v0.25 runs `fn` (a re-roster) with the early-home notes held to its end (flushEarlyHome); nested runs join the outer. */
export function holdEarlyHome<T>(g: GameState, fn: () => T): T {
  if (heldHome) return fn();
  heldHome = [];
  let ok = false;
  try {
    const r = fn();
    ok = true;
    return r;
  } finally {
    const held = heldHome;
    heldHome = null;
    if (ok) flushEarlyHome(g, held);
  }
}

/** Takes a crew member off a pairing: slot, flights still to fly and unused tickets (cancelled when empty). */
export function releaseCrew(g: GameState, p: Pairing, crewId: string, whyRaw?: string): void {
  // v0.25 the reason in plain words wherever it is shown (the seat, the ticket home, the Inbox).
  const why = whyRaw === undefined ? undefined : plainWhy(whyRaw);
  if (crewId !== ownRelease && p.slots.some((s) => s.crewId === crewId)) lateChange(g, crewId, nextReport(g, p));
  const wasGuest = guestOn(p, crewId);
  for (const s of p.slots) {
    if (s.crewId !== crewId) continue;
    // v0.12.1 a day off bought for this seat and not worked yet comes back, unpaid.
    if (s.buyBack && g.crew[crewId]) undoBuyBack(g, g.crew[crewId], s);
    s.crewId = null;
    delete s.locked;
    delete s.from;
    delete s.backTo;
    delete s.guest;
    // Rotations round: the seat remembers who left it and why (the replacement's ticket and the inbox say so).
    if (why) s.left = { crewId, why, at: g.now };
    else delete s.left;
  }
  // Rotations round: away from base, the reason travels with them to the ticket home (sendHome), and a tour's crew
  // member going home before the rotation ends is told plainly in the Inbox ("Castro goes home early: …").
  const cm = g.crew[crewId];
  if (why && cm && cm.loc !== cm.base) {
    cm.homeWhy = { why, at: g.now };
    const dep = deploymentOf(g, p);
    const span = tourSpan(g, p);
    const td = tourDay(g, p);
    if (dep && span && td && !wasGuest && cm.loc === dep.base && span.to - g.now > 2 * DAY && why !== 'Leaving the company') {
      const args: [string, string, string] = [`Set ${p.tour!.set + 1} at ${dep.base}`, why, `day ${td.day} of ${td.of}; the set was due home ${fmtDateTime(span.to)}.`];
      // v0.25 inside a re-roster the note waits for its end: a crew member taken off only a split-off part of the trip
      // and put back on it (or on another part of the tour) stays on station and does not go home.
      if (heldHome) heldHome.push({ crewId, depId: dep.id, set: p.tour!.set, from: openDuties(g, p)[0]?.report ?? g.now, args });
      else earlyHomeNote(g, cm, ...args);
    }
  }
  // An extra seat exists only while someone holds it.
  if (p.slots.some((s) => s.extra && !s.crewId)) p.slots = p.slots.filter((s) => !(s.extra && !s.crewId));
  for (const id of p.dutyIds) {
    const d = g.duties[id];
    if (!d || d.done) continue;
    for (const fid of d.flightIds) {
      const f = g.flights[fid];
      if (f && f.status === 'scheduled') f.crewIds = f.crewIds.filter((x) => x !== crewId);
    }
  }
  dropWhy = `released: ${why ?? 'no reason given'}`;
  dropTickets(g, p, crewId);
  dropWhy = 'dropped';
  const c = g.crew[crewId];
  // v0.12.1 a loose ticket (no duty holds it) out of a station they are not at goes too, before the way home is
  // planned: it was the ticket home of a trip cut short elsewhere.
  if (c && c.status !== 'onDuty') for (const f of [...(crewIx(g).tickets.get(crewId) ?? [])]) {
    if (f.kind === 'deadhead' && f.status === 'scheduled' && f.std > g.now && f.from !== c.loc && !f.leaveTrip && !crewIx(g).ticketDuty.has(f.id) && aboard(f, crewId)) unboard(g, f, crewId);
  }
  touchCrew(g);
  if (c && p.status === 'active') sendHome(g, c, p);
}

/**
 * A crewed duty moved: its tickets home leave check-in time after the new release, and tickets out still arriving
 * after the new report leave earlier when there is time (else the re-check flags the crew and they are re-planned).
 */
function retimeTickets(g: GameState, p: Pairing, d: Duty, moved: Set<string>): void {
  const dep = g.flights[d.flightIds[0]]?.from ?? d.restAt;
  for (const fid of d.deadheadIds) {
    const f = g.flights[fid];
    if (!f || f.status !== 'scheduled' || f.kind !== 'deadhead') continue;
    let std = f.std;
    // Home tickets leave after report; tickets out leave before it.
    if (f.std > d.report) {
      if (f.from === d.restAt && f.std < d.release + 30) std = snapDeparture(f.from, f.to, Math.ceil((d.release + 60) / 60) * 60);
      else if (f.from === d.restAt && f.std - d.release >= 600) {
        // v0.5.2: a ticket home after rest (planHome) leaves once the rest is over again: a later release
        // would otherwise put its check-in inside the rest and the whole crew off the duty at the gate.
        const rest = minRest({ dutyMin: d.release - d.report + cabinEarly(g, p), atHome: false, augmented: d.augment > 0, tzShift: tzDeltaH(f.to, f.from, d.release), extended: !!d.ext });
        const need = snapDeparture(f.from, f.to, Math.ceil((d.release + rest + BAL.deadheadCheckIn) / 60) * 60);
        if (f.std < need) std = need;
      }
    } else if (f.to === dep && f.std > g.now && (f.sta > d.report || !outStillFits(g, p, d, f.from, f.std, f.block))) {
      // Too late for the report, or (v0.11 debug: the duty moved later) so early that the wait at the gate takes the
      // ticket and the duty past one FDP: re-planned.
      const t = planOut(g, p, d, f.from);
      // (A re-plan for the FDP only when the new ticket fits: else the booked one stays and the 2 h check decides.)
      // Rotations round: and only onto a timetable departure (a fallback plan is not one).
      if (!t.rideId && t.std - BAL.deadheadCheckIn >= g.now && isDeparture(f.from, f.to, t.std) && (f.sta > d.report || outStillFits(g, p, d, f.from, t.std, t.sta - t.std))) std = t.std;
    }
    if (std === f.std) continue;
    retimeFlight(g, f, std, std + f.block);
    leaveAfterTicket(g, f.crewIds, f);
    for (const id of f.crewIds) moved.add(id);
  }
  // v0.27 two of its tickets now on one departure: one booking.
  joinBookings(g, d);
  touchCrew(g);
}

/** Crew whose duty or tickets moved: their next trip is re-checked (rest, location) and re-rostered when broken. */
function recheckLater(g: GameState, crewIds: Set<string>, after: Pairing): void {
  const acs = new Set<string>();
  const seen = new Set<Pairing>();
  for (const id of crewIds) {
    let next: Pairing | null = null;
    for (const q of crewIx(g).pairingsOf.get(id) ?? []) {
      if (q === after || q.start <= after.start || q.status !== 'planned' || !q.aircraftId || !inHorizon(g, q.start)) continue;
      if (!next || q.start < next.start) next = q;
    }
    if (!next || seen.has(next)) continue;
    seen.add(next);
    if (recheckPairing(g, next).level === 'illegal') acs.add(next.aircraftId!);
  }
  for (const ac of acs) if (g.company.policies.autoRoster) rerosterFrom(g, ac, g.now);
}

/** Crew whose whereabouts changed outside a trip (a ticket they never boarded): their next trip is re-checked. */
export function recheckNext(g: GameState, crewIds: string[], also?: Pairing): void {
  const acs = new Set<string>();
  for (const id of crewIds) {
    let next: Pairing | null = null;
    for (const q of crewIx(g).pairingsOf.get(id) ?? []) {
      if (q.status !== 'planned' || !q.aircraftId || q.start < g.now) continue;
      if (!next || q.start < next.start) next = q;
    }
    if (next && recheckPairing(g, next).level === 'illegal' && inHorizon(g, next.start)) acs.add(next.aircraftId!);
  }
  // v0.10.1 the trip the missed ticket was taking them to, even one already started or reporting (BLU511): its first
  // leg still to fly is re-crewed or re-ticketed now, not found out at the gate.
  const d0 = also ? openDuties(g, also)[0] : undefined;
  if (also?.aircraftId && d0 && g.flights[d0.flightIds[0]]?.status === 'scheduled' && recheckPairing(g, also).level === 'illegal') acs.add(also.aircraftId);
  if (g.company.policies.autoRoster) for (const ac of acs) rerosterFrom(g, ac, g.now);
}

/** Takes a crew member off the pairing's tickets not yet flown (a ticket left empty is cancelled). */
function dropTickets(g: GameState, p: Pairing, crewId: string, keep?: string, keep2?: string): void {
  for (const id of p.dutyIds) {
    const d = g.duties[id];
    if (!d || d.done) continue;
    for (const fid of [...d.deadheadIds]) {
      const f = g.flights[fid];
      if (!f || fid === keep || fid === keep2 || f.status !== 'scheduled' || !aboard(f, crewId)) continue;
      // v0.12.1 a ticket that has left (it stays 'scheduled' until it lands) carries them on: they are aboard.
      if (f.kind === 'deadhead' && f.std <= g.now) {
        // v0.12.1 (review) one out to where the trip no longer starts (its first legs sub-chartered while they flew) is
        // theirs alone now, a loose ticket: their timeline lands them there and the plan goes on from it (seed 1: crew
        // on PER–SGN got a PER–MAA ticket and a hotel standby in Perth while they were landing in Saigon).
        const dep = g.flights[d.flightIds[0]]?.from ?? d.restAt;
        if (f.sta <= d.report && f.to !== dep) d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
        continue;
      }
      if (unboard(g, f, crewId)) d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
    }
  }
}

/**
 * Re-plans a crew member's positioning on p from where they really are (after a retime, or a duty added in front
 * of the trip, left the old tickets unworkable). True when the crew member is acceptable again with new tickets.
 */
function retick(g: GameState, p: Pairing, c: CrewMember): boolean {
  // v0.14.1 (CREW-6) in the air on their ticket out, landing at the trip's departure before it reports: that ticket
  // gets them there; only the way home is re-planned. Planned afresh, a second ticket out was bought from the city
  // they had just left (it still read as where they were), and the re-check then took the whole crew off the trip
  // ('At CMN, not LIS for the ticket to CMN') while they slept at the departure (bot seed 7, AT1060).
  const first = openDuties(g, p)[0];
  const dep = first ? g.flights[first.flightIds[0]]?.from ?? first.restAt : undefined;
  const air = (crewIx(g).tickets.get(c.id) ?? []).find((f) => f.status === 'scheduled' && f.std <= g.now && f.sta > g.now && aboard(f, c.id));
  // v0.23.1 ... or landed already on it, the ticket joining the day (it lands too close to the report to rest): it is
  // part of the duty, and the rest before the ticket home counts it. Planned afresh it was left out, so a short delay
  // moved the ticket home EARLIER into the rest and the departure check then took a legal crew member off the flight
  // (bot seed 2, DK983: 'Rest 10:46 < 12:14').
  const landed = first && !air ? first.deadheadIds.map((id) => g.flights[id]).find((f) => !!f && f.kind === 'deadhead' && f.status === 'done' && f.to === dep && aboard(f, c.id) && f.sta <= first.report && outMerges(f, first.report)) : undefined;
  if (first && landed) {
    rehome(g, p, new Set([c.id]));
    return acceptable(g, planCrew(g, c, p, segsOf(g, c, p.id), true));
  }
  if (first && air && air.to === dep && air.sta <= first.report) {
    rehome(g, p, new Set([c.id]));
    return acceptable(g, planCrew(g, c, p, segsOf(g, c, p.id), true));
  }
  const plan = planCrew(g, c, p, segsOf(g, c, p.id));
  if (!acceptable(g, plan)) return false;
  // Rotations round: a ticket home that only moves (a tour grew: same route, a later day) is re-timed, never thrown away
  // and bought again (the player's save: 1,026 of 1,409 tickets were bought and dropped, their cost sunk).
  const movedHome = plan.home && !plan.home.rideId ? moveHome(g, p, c, plan.home) : null;
  // A ticket out that still works for the trip as it stands is kept as booked; one that no longer fits moves with the plan.
  // v0.19.4 fix: "as it stands" includes where it starts: a ticket to the old first departure is no ticket out once the
  // trip's first duty went (seed 2: CS-TIH's empty legs VNO–MAD–BVC dropped when a new job re-planned the aircraft, the
  // trip now starting at Boa Vista; the LIS–VNO ticket was kept on every re-check, so the crew stayed on it, flagged
  // 'At VNO, not BVC', flew out to Vilnius for nothing and home again, past their 168 h recovery rest).
  const d0 = openDuties(g, p)[0];
  const dep0 = d0 ? g.flights[d0.flightIds[0]]?.from ?? d0.restAt : undefined;
  const heldOut = d0 ? d0.deadheadIds.map((id) => g.flights[id]).find((f) => !!f && f.kind === 'deadhead' && f.status === 'scheduled' && !f.charter && f.to === dep0 && f.std > g.now + BAL.deadheadCheckIn && f.sta <= d0.report && aboard(f, c.id) && outStillFits(g, p, d0, f.from, f.std, f.sta - f.std) && f.from === locAt(c, segsOf(g, c, p.id), f.std) && outRested(g, c, p, f)) : undefined;
  const movedOut = heldOut ? heldOut.id : plan.out && !plan.out.rideId && !(plan.out as Partial<Flight>).id ? moveHome(g, p, c, plan.out, true) : null;
  dropWhy = 'retick';
  dropTickets(g, p, c.id, movedHome ?? undefined, movedOut ?? undefined);
  dropWhy = 'dropped';
  buyTickets(g, p, new Map([[c.id, { ...plan, home: movedHome ? null : plan.home, out: movedOut ? null : plan.out }]]), emptyResult());
  touchCrew(g);
  fitStandby(g, [c.id]);
  return true;
}

/**
 * Debug round (Dec 2026, bot seed 3): a ticket out kept as booked checks in after the rest owed for the work before it.
 * A late release moved Raquel Díaz's ticket home JED–LIS to the next day's seat (landing 03:30) and her ticket on to
 * Hamburg at 08:00 was kept: 3:30 rest after a 10:30 duty, where the trip's check read 'Rest 3:30 < 10:30'.
 */
function outRested(g: GameState, c: CrewMember, p: Pairing, f: Flight): boolean {
  const start = f.std - BAL.deadheadCheckIn;
  let pv: Seg | null = null;
  for (const x of segsOf(g, c, p.id)) if (x.ticketId !== f.id && x.start < start && x.end <= start + 1 && (!pv || x.end > pv.end)) pv = x;
  if (!pv) return start >= c.restUntil;
  if (pv.kind === 'log') return start >= Math.max(pv.end + (pv.rest || 0), c.restUntil) - 1;
  return start >= pv.end + posRestNeed(pv, pv.rest, c.base) - 1;
}

/**
 * v0.27.4 the player ("closing: we all went home together on our own aircraft"): at a base whose crews change together,
 * a tour member booked home on an airline while our own empty leg now takes the aircraft home on the change day or at
 * the base's close (ridesHome offers it first) is planned again (retick), onto it when that is legal. Daily.
 */
export function rideHomeTogether(g: GameState): void {
  for (const dep of Object.values(g.deployments)) {
    if (dep.end + DAY < g.now || dep.start > g.now + DAY) continue;
    for (const id of dep.pairingIds) {
      const p = g.pairings[id];
      if (!p?.tour || p.status === 'done' || p.status === 'broken') continue;
      const chg = changeHome(g, p);
      if (chg === undefined || chg > g.now + 3 * DAY) continue;
      const duties = openDuties(g, p);
      const last = duties[duties.length - 1];
      if (!last) continue;
      for (const sl of p.slots) {
        const c = sl.crewId ? g.crew[sl.crewId] : undefined;
        if (!c || sl.guest) continue;
        const t = last.deadheadIds.map((x) => g.flights[x]).find((f) => !!f && f.kind === 'deadhead' && f.status === 'scheduled' && !f.charter && f.from === last.restAt && f.std > g.now + BAL.deadheadCheckIn && aboard(f, c.id));
        if (!t) continue;
        const r = ridesHome(g, last, t.to, { from: t.from, to: t.to, std: t.std, sta: t.sta }, cabinEarly(g, p), 1, chg)[0];
        if (!r?.rideId || revenueRide(g.flights[r.rideId])) continue;
        retick(g, p, c);
      }
    }
  }
}

/** v0.25 moving ticket f to [std, sta] breaks no limit for crew member `id` that their timeline keeps now. */
export function shiftOk(g: GameState, f: Flight, id: string, std: Minute, sta: Minute): boolean {
  const o = g.crew[id];
  if (!o) return true;
  // Debug round (bot seed 5 --aug, 1 Feb 2028): a set's ticket out moved a night earlier for a later trip, into two cabin
  // crew's recurrent check day at home (their sick, leave and training days are blocks, not segs, so the limits below
  // never saw them): they rode it out while in training. A move into a block it was clear of is no legal move.
  const hit = (a: Minute, z: Minute) => (o.blocks ?? []).filter((b) => b.why !== 'joining' && b.from < z && b.to > a);
  const was0 = new Set(hit(f.std, f.sta));
  if (hit(std, sta).some((b) => !was0.has(b))) return false;
  const segs = segsOf(g, o);
  const seg = segs.find((x) => x.ticketId === f.id && x.kind === 'pos');
  let moved: Seg[];
  if (seg) moved = segs.map((x) => (x === seg ? { ...x, start: x.start + std - f.std, end: x.end + sta - f.sta } : x)).sort((a, b) => a.start - b.start);
  else {
    // v0.25 r3 fix: a ticket out that lands close to the report is part of its duty's seg (no 'pos' seg of its own), so
    // a move was never checked (bot seed 3 MAD: a captain's re-plan moved the set's ticket out from the day of the trip
    // to six days earlier and took the FO past his 168 h recovery rest). Moved away from that duty it is a ride of its
    // own: checked as one (the duty's seg kept as it is, so this only ever finds more).
    if (!aboard(f, id)) return true;
    const ride = posSeg({ ...f, std, sta }, o);
    if (segs.some((x) => x.start < ride.end && x.end > ride.start)) return true;
    moved = mergeSegs(segs, [ride]);
  }
  const ctx = ctxOf(g, o);
  // (Being somewhere else than the trip's start is what the move mends: only the other limits count.)
  const bad = (s: Seg[]) => new Set(evalSegs(ctx, s).filter((i) => i.level === 'illegal' && i.code !== 'location').map((i) => `${i.code} ${i.dutyId ?? ''}`));
  const was = bad(segs);
  return [...bad(moved)].every((k) => was.has(k));
}

/**
 * Rotations round: c's booked ticket on p (an airline ticket not yet left, same route as the new plan, everyone aboard it
 * seated on p) is moved to the new plan's time and onto the trip's last duty (`out`: its first duty, a ticket out). The
 * crew's standby is fitted again around a moved ticket. The ticket's id when it was moved or kept, else null.
 */
function moveHome(g: GameState, p: Pairing, c: CrewMember, home: TicketLike, out = false): string | null {
  const duties = openDuties(g, p);
  const last = duties[duties.length - 1];
  const target = out ? duties[0] : last;
  if (!target) return null;
  for (const d of duties) {
    for (const fid of d.deadheadIds) {
      const f = g.flights[fid];
      if (!f || f.kind !== 'deadhead' || f.status !== 'scheduled' || f.charter || f.std <= g.now + BAL.deadheadCheckIn || !aboard(f, c.id)) continue;
      if ((out ? f.sta > d.report : f.sta <= d.report) || f.from !== home.from || f.to !== home.to) continue;
      if (!f.crewIds.every((id) => p.slots.some((s) => s.crewId === id))) continue;
      // v0.25 a ticket shared with the rest of the set moves only when it moves legally for each of them (bot seed 11: a
      // tour grew by a day, a pilot's re-plan moved the set's ticket out three days earlier and took a cabin crew member
      // past her 168 h recovery rest and a captain 6 h after his standby). Else this one gets a ticket of their own.
      if (f.std !== home.std && f.crewIds.some((id) => id !== c.id && !shiftOk(g, f, id, home.std, home.sta))) return null;
      if (f.std !== home.std) {
        retimeFlight(g, f, home.std, home.sta);
        fitStandby(g, f.crewIds);
      }
      if (d !== target) {
        d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
        target.deadheadIds.push(fid);
      }
      // v0.27 onto the departure another booking of the set's already takes: one booking.
      const kept = joinBooking(g, target, f);
      leaveAfterTicket(g, kept.crewIds, kept);
      return kept.id;
    }
  }
  return null;
}

/**
 * v0.12.1 crew who lost their seat on our own passenger flight (cancelled, handed to another operator, or its seats
 * filled: more passengers, crew in passenger seats, rest seats curtained off) come off it and are re-planned at once:
 * their trip re-ticketed (an airline ticket, or another of our flights with seats), else re-checked so the roster
 * re-crews it or Crew Control raises it; crew on a ride home with no trip behind it get a ticket home.
 */
function lostRide(g: GameState, fid: string, ids: string[]): void {
  const f = g.flights[fid];
  const still = new Set(f && f.status !== 'cancelled' ? f.riders ?? [] : []);
  const lost = new Set(ids);
  let p: Pairing | undefined;
  const trips = new Map<string, Pairing>();
  for (const d of Object.values(g.duties)) {
    if (!d.deadheadIds.includes(fid)) continue;
    const q = g.pairings[d.pairingId];
    // The duty keeps the ride only while some of its crew still ride it.
    if (!q || !q.slots.some((x) => x.crewId && still.has(x.crewId))) d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
    if (!q || d.done) continue;
    for (const x of q.slots) if (x.crewId && lost.has(x.crewId)) trips.set(x.crewId, (p = q));
  }
  touchTickets(g);
  touchCrew(g);
  const stuck: string[] = [];
  for (const id of ids) {
    const c = g.crew[id];
    const q = trips.get(id);
    if (!c) continue;
    if (q) {
      if (!retick(g, q, c)) stuck.push(id);
    } else if (!(crewIx(g).tickets.get(id) ?? []).some((t) => t.status === 'scheduled' || t.status === 'enroute')) {
      sendHome(g, c);
      stuck.push(id);
    }
  }
  if (stuck.length) recheckNext(g, stuck, p);
}

/** v0.12.1 riders over the seats free on our flight `f` (rideSeats): the last to board come off. Their ids. */
function overSeats(g: GameState, f: Flight): string[] {
  const n = f.riders?.length ?? 0;
  if (!n || f.kind === 'deadhead') return [];
  const keep = Math.max(0, rideSeats(g, f));
  if (n <= keep) return [];
  const off = f.riders!.slice(keep);
  f.riders = f.riders!.slice(0, keep);
  if (!f.riders.length) delete f.riders;
  return off;
}

/** v0.12.1 a ride gone (its leg removed or cancelled) comes off every duty that listed it. */
function forgetRide(g: GameState, fid: string): void {
  let n = 0;
  for (const d of Object.values(g.duties)) {
    if (!d.deadheadIds.includes(fid)) continue;
    d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
    n++;
  }
  if (n) touchCrew(g);
}

/**
 * v0.12.1 open duties drop tickets already gone from the flight list (a flown ticket out is pruned two days after it
 * lands; a duty whose report kept slipping still listed it: S1027 'duty duqdx lists missing ticket f1gl0').
 */
export function forgetGoneTickets(g: GameState): void {
  let n = 0;
  for (const d of Object.values(g.duties)) {
    if (d.done || !d.deadheadIds.length || d.deadheadIds.every((id) => g.flights[id])) continue;
    d.deadheadIds = d.deadheadIds.filter((id) => g.flights[id]);
    n++;
  }
  if (n) touchCrew(g);
}

/**
 * v0.12.1 (EV-S01, D18) a closure has started or grown: airline tickets still to fly into or out of the shut airport
 * (`shut`: closed at the ticket's departure or landing) are dropped and the trips re-planned on seats that exist (the
 * ticket check reads closures), else re-checked so the roster re-crews them or Crew Control raises them. A ticket
 * home with no trip behind it is bought again. Called by world.ts through crew control's hook.
 */
export function closureTickets(g: GameState, shut: (code: string, t: Minute) => boolean): number {
  const ix = crewIx(g);
  const hit = deadheadFlights(g).filter((f) => f.status === 'scheduled' && f.std > g.now && f.crewIds.length && (shut(f.from, f.std) || shut(f.to, f.sta)));
  if (!hit.length) return 0;
  const trips = new Map<string, Pairing | undefined>();
  for (const f of hit) {
    const d = g.duties[ix.ticketDuty.get(f.id) ?? ''];
    const q = d && !d.done ? g.pairings[d.pairingId] : undefined;
    for (const id of f.crewIds) if (!trips.has(id) || q) trips.set(id, q);
  }
  for (const f of hit) {
    const d = g.duties[ix.ticketDuty.get(f.id) ?? ''];
    for (const id of [...f.crewIds]) if (g.flights[f.id]) unboard(g, f, id);
    if (d) d.deadheadIds = d.deadheadIds.filter((x) => x !== f.id);
  }
  touchTickets(g);
  touchCrew(g);
  const stuck: string[] = [];
  let p: Pairing | undefined;
  for (const [id, q] of trips) {
    const c = g.crew[id];
    if (!c) continue;
    if (q && (q.status === 'planned' || q.status === 'active')) {
      if (!retick(g, q, c)) stuck.push(id), (p = q);
    } else sendHome(g, c);
  }
  if (stuck.length) recheckNext(g, stuck, p);
  // v0.12.1 (review) a dropped ticket other duties listed too (crew of two trips on one booking) leaves none of them
  // pointing at it (S1118 at load: 'duty du1rmr lists missing ticket f1sig').
  forgetGoneTickets(g);
  return hit.length;
}

/**
 * v0.12.1 (review) settle (after any flight change): a trip a day off was bought for that no longer touches the bought
 * days (retimed to another day, legs dropped) gives the day back unpaid (undoBuyBack), unless other work now takes it;
 * a day given in return that work now falls on moves to another free day (no morale: it was agreed). S1027: Miguel
 * Costa's 28 Oct was bought for BLU943, the trip moved to the 29th and he worked the 31st, the day given back for it.
 */
export function recheckBuyBacks(g: GameState): void {
  const touches = (c: CrewMember, k: number, x: Seg) => offDaysHit({ ...c, off: [k] }, x.start, x.end).length > 0;
  for (const p of Object.values(g.pairings)) {
    if (p.status === 'done' || !p.slots.some((s) => s.buyBack)) continue;
    for (const s of p.slots) {
      const c = s.crewId ? g.crew[s.crewId] : undefined;
      if (!s.buyBack || !c) continue;
      const today = dayIndex(c.base, g.now);
      const work = segsOf(g, c).filter((x) => (x.kind === 'duty' || x.kind === 'pos') && x.end > g.now);
      const mine = work.filter((x) => x.dutyId && g.duties[x.dutyId]?.pairingId === p.id);
      // Not reported yet for it: the work it was bought for is still ahead.
      if (mine.some((x) => x.start <= g.now)) continue;
      const days = s.buyBack.days.filter((k) => k >= today);
      if (days.length && !days.some((k) => mine.some((x) => touches(c, k, x)))) {
        if (!days.some((k) => work.some((x) => touches(c, k, x)))) {
          undoBuyBack(g, c, s);
          continue;
        }
      }
      // A day given back that work now falls on: moved to another free day, the record following.
      const hit = work.filter((x) => s.buyBack!.repay.some((k) => k > today && (c.off ?? []).includes(k) && touches(c, k, x)));
      if (!hit.length) continue;
      const moves = takeOffDays(g, c, hit, 'bought');
      if (!moves.length) continue;
      const to = new Map(moves);
      s.buyBack.repay = s.buyBack.repay.flatMap((k) => (to.has(k) ? (to.get(k) === null ? [] : [to.get(k)!]) : [k]));
      pushMessage(g, { cue: null, tone: 'info', cat: 'crew', title: `${crewName(c)}'s day off moves`, body: `A trip now falls on ${moves.map(([k]) => dayLabel(k)).join(' and ')}, the day given back for the one they work: ${moves.some(([, t]) => t !== null) ? `off on ${moves.filter(([, t]) => t !== null).map(([, t]) => dayLabel(t!)).join(' and ')} instead` : 'owed a day off'}.` });
    }
  }
}

/** v0.12.1 settle (after any flight change): rides lost (leg cancelled or gone) or over the seats free are re-planned. */
export function settleRides(g: GameState): void {
  for (const [fid, ids] of takeLostRides(g)) {
    const f = g.flights[fid];
    // An empty leg cancelled or removed (relinked positioning: often flown again under a new id) is left to the next
    // re-check of its riders' trips, as before v0.12.1; a passenger flight cancelled is re-planned now.
    if (!f || !revenueRide(f)) {
      // v0.12.1 its duties no longer list it (both saves: 'duty du1jfo lists missing ticket f10t3', a positioning leg
      // the relink removed with ten crew riding it).
      if (!f || f.status === 'cancelled') {
        // v0.17.2 riders on their way home on it (no open trip lists the ride: their trip is flown) get a way home now
        // (another of our flights, else a ticket), not at the next daily run.
        // A cancelled leg the trip still flying rode home on (it leaves from where the duty ends, after it): its riders'
        // way home is re-planned with the trip, as on a passenger flight.
        const open = new Set<string>();
        const tripHome = new Set<string>();
        for (const d of Object.values(g.duties)) {
          if (d.done || !d.deadheadIds.includes(fid)) continue;
          const home = !!f && f.from === d.restAt && f.std >= d.release - 60;
          for (const x of g.pairings[d.pairingId]?.slots ?? []) if (x.crewId) (home ? tripHome : open).add(x.crewId);
        }
        const gone = ids.filter((id) => !open.has(id) && !tripHome.has(id));
        if (f && tripHome.size) lostRide(g, fid, ids.filter((id) => tripHome.has(id)));
        forgetRide(g, fid);
        for (const id of gone) {
          const c = g.crew[id];
          if (c && c.status !== 'onDuty' && !(crewIx(g).tickets.get(id) ?? []).some((t) => t.id !== fid && (t.status === 'scheduled' || t.status === 'enroute'))) sendHome(g, c);
        }
      }
      continue;
    }
    delete f.riders;
    lostRide(g, fid, ids);
  }
  for (const fid of rideLegIds(g)) {
    const f = g.flights[fid];
    if (!f || f.status !== 'scheduled') continue;
    const off = overSeats(g, f);
    if (off.length) lostRide(g, fid, off);
  }
  for (const fid of rideLegIds(g)) {
    const f = g.flights[fid];
    if (!f || f.status !== 'scheduled' || f.std <= g.now) continue;
    const late = restingRiders(g, f);
    if (!late.length) continue;
    f.riders = f.riders!.filter((id) => !late.includes(id));
    if (!f.riders.length) delete f.riders;
    lostRide(g, fid, late);
  }
}

/**
 * Debug round (Dec 2026, bot seed 7 --policy=3,80,6): riders off duty whose rest is not over when our flight leaves. The
 * ride straight on after a released duty is logged with it (its rest counts from the ride's landing), so it leaves inside
 * that rest; one that slipped past STRAIGHT_ON is no longer part of that day. 6E5001 DOH–DEL, Catarina Sousa's ride home
 * at 05:35, was held at the gate and moved to 19:25: she rode it 8:20 after the duty was logged off, 11:10 being due.
 * They come off and are re-planned (a later trip's ride or ticket, else home) once rested.
 */
function restingRiders(g: GameState, f: Flight): string[] {
  const out: string[] = [];
  for (const id of f.riders ?? []) {
    const c = g.crew[id];
    if (!c || c.status === 'onDuty' || c.restUntil <= f.std) continue;
    let straight = false;
    for (const d of Object.values(g.duties)) if (d.done && d.deadheadIds.includes(f.id) && f.std - d.release <= STRAIGHT_ON && g.pairings[d.pairingId]?.slots.some((x) => x.crewId === id)) straight = true;
    if (!straight) out.push(id);
  }
  return out;
}

/** v0.12.1 at departure: riders beyond the seats left once the passengers are aboard stay behind and are re-planned. */
export function seatRiders(g: GameState, f: Flight): void {
  // Debug round (Dec 2026, the player's save cur.json): riders not at the departure miss it and are re-planned. Rui
  // Martins rode CVE1380 BRU–LIS at 19:55 straight on after TB4023 DJE–BRU, which was still in the air (landed 20:06):
  // he was aboard both at once and the duty's way home was never rebooked.
  const missed = (f.riders ?? []).filter((id) => !g.crew[id] || elsewhere(g, id, f));
  if (missed.length) {
    f.riders = f.riders!.filter((id) => !missed.includes(id));
    if (!f.riders.length) delete f.riders;
    lostRide(g, f.id, missed.filter((id) => g.crew[id]));
  }
  const off = overSeats(g, f);
  if (off.length) lostRide(g, f.id, off);
}

/**
 * v0.30.6 a route sector's passengers are counted at departure after the riders were seated (network 'flight.dep'):
 * the riders beyond the seats left come off and are re-planned (Chevron: 32 crew rode CVE363 with 21 seats free).
 */
export function trimRiders(g: GameState, f: Flight): void {
  const off = overSeats(g, f);
  if (off.length) lostRide(g, f.id, off);
}

/** Crew member `id` is not at `f`'s departure now: on another flight in the air, or elsewhere. */
function elsewhere(g: GameState, id: string, f: Flight): boolean {
  for (const x of Object.values(g.flights)) if (x.id !== f.id && x.status === 'enroute' && (x.crewIds.includes(id) || !!x.riders?.includes(id))) return true;
  return g.crew[id].loc !== f.from;
}

/** v0.12.1 the longest crew wait at an outstation for a trip from there, when the hotel beats two tickets. */
const STAY_AWAY_MAX = 3 * DAY;

/**
 * v0.12.1 a ticket (or a ride) out of where the crew are, for a later trip, keeps them there only when that trip leaves
 * soon after they are rested: within STAY_MAX, or within STAY_AWAY_MAX when the hotel nights cost less than the ticket
 * home and the one back out (stayOn's test). A trip days ahead does not: they go home and fly back out (S1027: a captain
 * sat 11 days in Frankfurt, an FO 13, held by the out-ticket bought from there for their next trip).
 */
function waitsAway(g: GameState, c: CrewMember, q: Pairing, t: Minute, ready: Minute): boolean {
  const gap = t - ready;
  if (gap <= STAY_MAX) return true;
  const night = BAL.hotelPerNight[g.company.policies.hotelTier] ?? BAL.hotelPerNight[4];
  const d0 = openDuties(g, q)[0];
  const dep = (d0 && g.flights[d0.flightIds[0]]?.from) ?? c.loc;
  return gap <= STAY_AWAY_MAX && Math.ceil(gap / DAY) * night < ticketPrice(c.loc, c.base) + ticketPrice(c.base, dep);
}

/** A crew member left away from base without a plan gets a ticket home after rest. */
function sendHome(g: GameState, c: CrewMember, p?: Pairing, force = false): void {
  if (c.loc === c.base) {
    delete c.homeWhy;
    return;
  }
  // Rotations round: a deployment tour's crew stay on station (days off at the hotel) until the rotation ends, unless
  // they were taken off it for a reason (homeWhy) or must be home for a leave (force).
  if (!force && !c.homeWhy && tourHolding(g, c)) return;
  const ix = crewIx(g);
  const segs = segsOf(g, c);
  // Checked in once rested: after the last duty (restUntil) and (v0.11 debug) after a standby already begun, whose
  // rest restUntil does not hold (a hotel standby until 15:00 had its crew checking in for the ticket home 9 h later).
  let ready = Math.max(g.now, c.restUntil);
  for (const x of segs) if (x.kind !== 'log' && x.start < g.now) ready = Math.max(ready, x.end + x.rest);
  // The first ticket (or ride) they hold from where they are, or one already under way.
  const held = (ix.tickets.get(c.id) ?? []).filter((f) => f.status === 'scheduled' && (f.from === c.loc || f.std <= g.now)).sort((a, b) => a.std - b.std);
  const next = held[0];
  if (next && next.std <= g.now) return;
  const q = next ? g.pairings[g.duties[ix.ticketDuty.get(next.id) ?? '']?.pairingId ?? ''] : undefined;
  // A later trip's ticket (out to it, or its own way home after it).
  const ahead = q?.status === 'planned' && q.start > g.now ? q : undefined;
  // v0.12.1 a ticket or ride home already held is never bought twice (a released duty's ticket home was bought again at
  // release: a second fare and the leave pushed back). Forced, only an earlier one is bought, and the later one dropped.
  const homeHeld = next && !ahead && next.to === c.base ? [next] : [];
  // v0.25 r2 (crew-awaychain) ... unless it is days off and waiting for it would keep them away past the rotation (a
  // leave's ticket home three weeks after their tour ended: a purser and a cabin crew member sat 26 days at the Riyadh
  // hotel with nothing to fly). They go home now; the later ticket is dropped below.
  const R = g.company.policies.rotationWeeks * 7 * DAY;
  const longWait = homeHeld.length > 0 && homeHeld[0].std - ready > DAY && homeHeld[0].sta - (c.awaySince ?? g.now) > R + TOUR_STAGGER * DAY;
  if (homeHeld.length && !force && !longWait) return;
  // A ticket from where they are takes them on; v0.12.1 one for a trip days ahead does not: they go home first, and
  // that trip is ticketed from base.
  if (!force && next && !homeHeld.length && (!ahead || (ahead.tour && !guestOn(ahead, c.id)) || waitsAway(g, c, ahead, Math.min(next.std - BAL.deadheadCheckIn, ahead.start), ready))) return;
  const later = !force && next ? ahead : undefined;
  if (!force && (ix.pairingsOf.get(c.id) ?? []).some((x) => x.status === 'active' || (x.status === 'planned' && x.start < g.now + 3 * DAY))) return;
  if (later) {
    dropTickets(g, later, c.id);
    touchCrew(g);
    sendHome(g, c, p, true);
    if (!retick(g, later, c)) recheckNext(g, [c.id]);
    return;
  }
  // v0.29 (the player's UU8040, Réunion) their next trip leaves from where they are, more than 3 days ahead: no
  // ticket out holds them, and they went home on a ticket that left after that trip reported (a captain between two
  // tours, booked RUN–LIS for 03:00 on the day his new tour reported at 01:00). Tours never drop a ticket home, so
  // the trip stood 'busy on another trip' until it was cancelled.
  const fromHere = force ? undefined : tripFromHere(g, c);
  const blk = dhBlock(c.loc, c.base);
  const ctx = ctxOf(g, c);
  const ci = BAL.deadheadCheckIn;
  let std = Math.ceil((ready + ci) / 60) * 60;
  // Crew-planning round: positioning is duty (ORO.FTL.210): a ticket home that would run past the 7, 14 or 28-day duty
  // limit waits at the hotel until it fits. (Bot seed 5: an FO sent home before his leave after six long days in Riyadh;
  // the 01:00 flight home made it 65:31 of duty in 7 days.)
  // Debug round (17 Dec 2026): a standby running now that the check-in falls inside is called for the ticket
  // (crew/dayPlan.ts fitStandby): it counts until the check-in. Read with the ticket overlapping it, the window was
  // dropped (only a duty is a call-out in standbyView): the player's Gustavo Castro at Réunion, booked RUN–LIS inside
  // his hotel standby, 60:10 of duty in 7 days.
  const before = (t: Minute) => segs.filter((x) => x.start < t - ci).map((x) => (x.kind === 'sby' && !x.fresh && x.start <= g.now && x.end > t - ci ? { ...x, end: t - ci, rest: 0 } : x));
  const cumOk = (t: Minute) =>
    !evalSegs(ctx, [...before(t), posSeg({ from: c.loc, to: c.base, std: t, sta: t + blk }, c, true)])
      .some((i) => i.level === 'illegal' && (i.code === 'duty7d' || i.code === 'duty14d' || i.code === 'duty28d'));
  if (!cumOk(std)) {
    for (let t = std + 60; t < std + 4 * DAY; t += 60) {
      if (!cumOk(t)) continue;
      std = t;
      break;
    }
  }
  // v0.9 fix: a ticket home landing past the 168 h since the last recovery rest (positioning is duty) waits for that
  // recovery at the hotel first (36 h with 2 local nights, 60 h after 4 disruptive duties: ORO.FTL.235(d)).
  // v0.18.2 fix: judged without the standby still to come (as rebookLooseTickets: it gives way, fitStandby re-fits it
  // after the ticket). Was: the tour's hotel standby after its days off cut every free stretch short of the 60 h a
  // disruptive week needs, no recovery was found within 4 days and the ticket kept its illegal hour (bot seed 2: a
  // Düsseldorf set flown home on its day off, 176 h since the last recovery rest). None found: nothing is booked
  // (they wait at the hotel; the daily run tries again), never a ticket past the 168 h.
  const rsegs = segs.filter((x) => !(x.kind === 'sby' && x.start > g.now));
  const recOk = (t: Minute) => t + blk <= recoveryAnchor(ctx, rsegs, t - ci) + LIMITS.recoveryEvery;
  const afterRecovery = (from: Minute): Minute | null => {
    for (let t = from; t < from + 6 * DAY; t += 60) if (recoveryAnchor(ctx, rsegs, t - ci) >= t - ci) return t;
    return null;
  };
  if (!recOk(std)) {
    const t = afterRecovery(std);
    if (t === null) return;
    std = t;
  }
  // v0.12.1 only a seat that exists (no closed airport, no landing in a night curfew).
  // v0.12.1 (review) none at all: nothing bought, they wait at the hotel (the daily run tries again).
  let seat = slotAfter(g, c.loc, c.base, std, blk);
  if (seat === null) return;
  // v0.14 the first seat can be hours later than the hour checked (no departures in the night): judged again on the
  // 168 h, and past it the recovery is taken at the hotel first (bot seed 1: Pablo López's ticket home was checked
  // for 01:00 and booked for the 04:00 seat, landing 170:25 after his last recovery rest).
  if (seat !== std && !recOk(seat)) {
    const t = afterRecovery(seat);
    seat = t === null ? null : slotAfter(g, c.loc, c.base, t, blk);
    if (seat === null) return;
  }
  // Debug round (17 Dec 2026): ... and on the 7/14/28-day duty (Gustavo Castro: checked for the 01:00, whose check-in
  // left out the hotel standby running from 00:00, and booked on the 03:00, which cuts into it). Past the limit, a later
  // seat that keeps it, or none (the daily run tries again).
  if (seat !== std && !cumOk(seat)) {
    let t = seat + 60;
    while (t < seat + 4 * DAY && !cumOk(t)) t += 60;
    seat = slotAfter(g, c.loc, c.base, t, blk);
    if (seat === null || !cumOk(seat) || !recOk(seat)) return;
  }
  std = seat;
  // ... they go home only with a day there and time to fly back out and rest before it reports. Else they stay.
  if (fromHere && std + blk + DAY + ci + dhBlock(c.base, c.loc) + HOME_AND_BACK_REST > fromHere.start) return;
  // v0.12.1 forced (home before a leave): the ticket home they hold stands unless this one leaves at least an hour sooner.
  if (homeHeld.some((f) => f.std <= std + 60)) return;
  if (homeHeld.length) dropPlanned(g, c.id, homeHeld.map((f) => f.id));
  // v0.12.1 our own flight home with a seat free (no ticket), leaving from then to half a day later, when it keeps the
  // same limits (7/14/28-day duty, the 168 h recovery).
  const ride = rideHomeFrom(g, c.loc, c.base, std, (f) => {
    const t = f.std;
    // (Never later than the ticket into a leave, a course or the last day.)
    if (f.sta > std + blk && c.blocks?.some((b) => b.from >= g.now && b.from < f.sta)) return false;
    if (!evalSegs(ctx, [...before(t), posSeg({ from: c.loc, to: c.base, std: t, sta: f.sta }, c, true)]).every((i) => i.level !== 'illegal' || (i.code !== 'duty7d' && i.code !== 'duty14d' && i.code !== 'duty28d'))) return false;
    return f.sta <= recoveryAnchor(ctx, rsegs, t - ci) + LIMITS.recoveryEvery;
  });
  if (ride) {
    // v0.14.1 (merge) never twice on one ride (a second entry read as 'never boarded' on landing: bot seed 2, Bruno
    // Silva rode EI4022 home to Lisbon and came off its passenger list as if he had missed it).
    ride.riders = [...new Set([...(ride.riders ?? []), c.id])];
    noteRiders(g, ride);
    touchTickets(g);
    leaveAfterTicket(g, [c.id], ride);
    touchCrew(g);
    fitStandby(g, [c.id]);
    backOut(g, c, fromHere);
    return;
  }
  const cost = clientPaysCrewTravel(g, p) ? 0 : ticketPrice(c.loc, c.base);
  const contractId = p?.contractId ?? null;
  // Crew going home together share one booking (one flight per group, DESIGN §3.5).
  const group = Object.values(g.flights).find((f) => f.kind === 'deadhead' && f.status === 'scheduled' && f.from === c.loc && f.to === c.base && f.std === std && f.contractId === contractId && !f.leaveTrip && !ix.ticketDuty.has(f.id));
  // Rotations round: the ticket says why they go home (an early release's reason, else 'home after the trip'), and names
  // a departure passed over as full.
  const fullAt = takeSkippedFull(c.loc, c.base, std);
  const why = `${c.homeWhy && c.homeWhy.at >= g.now - 3 * DAY ? c.homeWhy.why : 'Home after the trip'}${fullAt !== null ? `. ${flightNoAt(c.loc, c.base, fullAt)} ${fmtTime(fullAt)} full: booked on the next departure` : ''}`;
  delete c.homeWhy;
  if (group) {
    group.crewIds.push(c.id);
    group.cost = (group.cost ?? 0) + cost;
    if (group.why && group.why !== why) group.why = `${group.why}; ${crewName(c)}: ${why}`;
    touchTickets(g);
  } else addDeadhead(g, { crewIds: [c.id], from: c.loc, to: c.base, std, sta: std + blk, cost, contractId }).why = why;
  leaveAfterTicket(g, [c.id], { std, sta: std + blk, to: c.base });
  if (cost) post(g, 'deadhead', -cost);
  touchCrew(g);
  // Leftover-breach round: standby planned where the ticket takes them away from (a hotel standby at the outstation),
  // or too soon after it for the rest it needs, is re-fitted: dropped, or kept as reserve when that is legal. Invariant
  // seed 1: cabin crew sent home MAD → LIS at 02:00 kept their hotel standby at Madrid from 04:00 (0:50 after landing).
  fitStandby(g, [c.id]);
  // v0.25 a later ticket out of base (held from an earlier plan) that the ticket home lands too late for.
  unclashTickets(g, [c.id]);
  backOut(g, c, fromHere);
}

/** v0.29 the rest after a ticket back out before the trip reports (the most a ride across 4+ time zones asks). */
const HOME_AND_BACK_REST = 14 * 60;

/** v0.29 the crew member's next planned trip that leaves from where they are now (no ticket takes them to it). */
function tripFromHere(g: GameState, c: CrewMember): Pairing | undefined {
  let best: Pairing | undefined;
  for (const q of crewIx(g).pairingsOf.get(c.id) ?? []) {
    if (q.status !== 'planned' || q.start <= g.now || (best && best.start <= q.start)) continue;
    const d0 = openDuties(g, q)[0];
    const dep = d0 ? g.flights[d0.flightIds[0]]?.from ?? d0.restAt : undefined;
    if (dep === c.loc) best = q;
  }
  return best;
}

/** v0.29 tickets home of their own (no trip's) that land too late to fly back out for their next trip from here. */
function lateHome(g: GameState, c: CrewMember, q: Pairing): Flight[] {
  const ix = crewIx(g);
  const back = BAL.deadheadCheckIn + dhBlock(c.base, c.loc) + HOME_AND_BACK_REST;
  return (ix.tickets.get(c.id) ?? []).filter((f) => f.kind === 'deadhead' && f.status === 'scheduled' && f.from === c.loc && f.to === c.base
    && f.std - BAL.deadheadCheckIn > g.now && !f.leaveTrip && !ix.ticketDuty.has(f.id) && f.sta + DAY + back > q.start);
}

/** v0.29 drops lateHome's tickets (they stay for the trip). True when any went. */
function dropLateHome(g: GameState, c: CrewMember): boolean {
  if (c.blocks?.some((b) => b.to > g.now && b.from < g.now + 3 * DAY)) return false;
  const q = tripFromHere(g, c);
  const late = q ? lateHome(g, c, q) : [];
  if (!late.length) return false;
  dropPlanned(g, c.id, late.map((f) => f.id));
  return true;
}

/** v0.29 sent home before their next trip from where they were: that trip gets its ticket back out from base. */
function backOut(g: GameState, c: CrewMember, q: Pairing | undefined): void {
  if (!q || !g.pairings[q.id] || q.status !== 'planned') return;
  if (!retick(g, q, c)) recheckNext(g, [c.id]);
}

/**
 * v0.25 two tickets of one crew member that do not connect: the second checks in before the first lands plus the
 * connection time (TICKET_CONNECT). Bot seed 3 (Madrid): a captain's trip ended at Athens instead of Madrid, his ticket
 * home landed 09:40 and his ticket on to the set at Nimes left Madrid at 10:00; bot seed 9: a ticket back to the set at
 * Amsterdam moved to the next day and landed 35 min before the ticket out to the Monterrey set. Mended per person:
 * - the first only takes them to the second (no trip of its own, not a ticket home): both go, and they fly from where
 *   they are straight to where the second was going;
 * - else the second goes and is bought again from where the first lands.
 * A second ticket that belongs to a planned trip is planned again with that trip (retick), else the next trip is
 * re-checked (the roster re-crews it when that fails). `only`: these crew members. Returns those mended.
 */
export function unclashTickets(g: GameState, only?: Iterable<string>): string[] {
  const ci = BAL.deadheadCheckIn;
  const mended: string[] = [];
  const ids = only ? [...only] : [...crewIx(g).tickets.keys()];
  for (const id of ids) {
    const c = g.crew[id];
    if (!c) continue;
    const ix = crewIx(g);
    const tk = (ix.tickets.get(id) ?? []).filter((f) => f.status === 'scheduled' && f.sta > g.now && aboard(f, id)).sort((a, b) => a.std - b.std || a.sta - b.sta);
    for (let i = 1; i < tk.length; i++) {
      const a = tk[i - 1];
      const b = tk[i];
      if (b.std - ci >= a.sta + TICKET_CONNECT || b.std - ci <= g.now || b.leaveTrip || b.kind !== 'deadhead') continue;
      const tripOf = (f: Flight) => g.pairings[g.duties[ix.ticketDuty.get(f.id) ?? '']?.pairingId ?? ''];
      const qa = tripOf(a);
      const qb = tripOf(b);
      const db = g.duties[ix.ticketDuty.get(b.id) ?? ''];
      // The first ticket is mended away only when nothing else needs it: not under way, not a trip's still to fly, not
      // a leave's, and it lands where the second leaves (a ticket home only for the second to leave half a day later).
      const free = a.kind === 'deadhead' && a.std - ci > g.now && !a.leaveTrip && a.to === b.from && (a.to !== c.base || b.std - a.sta < 12 * 60) && !(qa && qa.status !== 'done' && qa !== qb);
      const from = free ? a.from : a.to;
      const earliest = free ? Math.max(a.std, g.now + ci) : a.sta + ci + TICKET_CONNECT;
      const why = b.why;
      dropWhy = 'tickets clash';
      if (free) dropPlanned(g, id, [a.id]);
      dropPlanned(g, id, [b.id]);
      dropWhy = 'dropped';
      touchCrew(g);
      if (qb?.status === 'planned') {
        if (!retick(g, qb, c)) recheckNext(g, [id]);
      } else {
        // A ticket no planned trip holds (the way back to a set after a side trip): bought again from `from`.
        if (from !== b.to) {
          const blk = dhBlock(from, b.to);
          const std = slotAfter(g, from, b.to, earliest, blk);
          if (std !== null) {
            const cost = ticketPrice(from, b.to);
            const f = addDeadhead(g, { crewIds: [id], from, to: b.to, std, sta: std + blk, cost, contractId: b.contractId });
            if (why) f.why = why;
            db?.deadheadIds.push(f.id);
            leaveAfterTicket(g, [id], f);
            if (cost) post(g, 'deadhead', -cost);
          }
        }
        touchCrew(g);
        fitStandby(g, [id]);
        recheckNext(g, [id]);
      }
      mended.push(id);
      break;
    }
  }
  return mended;
}

/**
 * v0.9.1 (§R.19): a stand-alone ticket (no duty holds it: a sub-charter or cancellation took the trip's last duty, the
 * crew keep their ticket home) counts on the 168 h like any positioning, and nothing re-checked it: seed 2's crew sat
 * 23 h at the hotel after their last duty and the ticket home landed 171 h after their last recovery rest. One that
 * would land past it (with RECOVERY_KEEP_POS in hand) is moved: to the first seat once the crew's rest is over when that
 * lands in time, else after the recovery rest at the hotel (as sendHome plans one). `only`: these crew members.
 */
export function rebookLooseTickets(g: GameState, only?: Set<string>): void {
  const ci = BAL.deadheadCheckIn;
  const ix = crewIx(g);
  for (const f of [...deadheadFlights(g)]) {
    // (A leave trip is no duty: travel on a leave day, off the 168 h.)
    if (f.status !== 'scheduled' || f.std - ci <= g.now || ix.ticketDuty.has(f.id) || f.leaveTrip) continue;
    const moves = new Map<number, string[]>();
    for (const cid of f.crewIds) {
      const c = g.crew[cid];
      if (!c || (only && !only.has(cid))) continue;
      // Standby not started yet gives way (it is re-fitted after the rebooking).
      const segs = segsOf(g, c).filter((x) => x.ticketId !== f.id && !(x.kind === 'sby' && x.start > g.now));
      const ctx = ctxOf(g, c);
      const blk = f.sta - f.std;
      const fits = (std: Minute) => std + blk + RECOVERY_KEEP_POS <= recoveryAnchor(ctx, segs, std - ci) + LIMITS.recoveryEvery;
      if (fits(f.std)) continue;
      // Bot seed 8 (Aug 2027): positioning is duty (ORO.FTL.210), so the new seat keeps the 7, 14 and 28-day duty
      // limits too, as sendHome's does. Was: a captain's ticket home before his leave, moved a day earlier for the
      // 168 h after six days in Riyadh, made it 62:10 of duty in 7 days.
      const cumOk = (std: Minute) =>
        !evalSegs(ctx, [...segs.filter((x) => x.start < std - ci), posSeg({ from: f.from, to: f.to, std, sta: std + blk }, c, true)])
          .some((i) => i.level === 'illegal' && (i.code === 'duty7d' || i.code === 'duty14d' || i.code === 'duty28d'));
      const ok = (std: Minute) => fits(std) && cumOk(std);
      // Save round (Dec 2026, the player's Francisco Almeida): rested means after the work before this ticket too, not
      // only c.restUntil (the rest before a duty still under way). Moved at midnight while he flew SYD–AKL, his ticket
      // home left Auckland at 10:00, 7:11 after his release where 14 h were due (11 h from Lisbon's clock).
      let ready = Math.max(g.now + ci, c.restUntil);
      for (const x of segs) if (x.kind !== 'log' && x.start < f.std - ci) ready = Math.max(ready, x.end + x.rest);
      let std = Math.ceil((ready + 60) / 60) * 60;
      const afterRecovery = (from: Minute): Minute => {
        for (let t = from; t < from + 4 * DAY; t += 60) if (recoveryAnchor(ctx, segs, t - ci) >= t - ci && cumOk(t)) return t;
        return 0;
      };
      if (std >= f.std || !ok(std)) std = afterRecovery(f.std);
      // v0.14 only a seat that exists (as sendHome), judged again on the 168 h when it is later than the hour checked.
      let seat = std ? slotAfter(g, f.from, f.to, std, blk) : null;
      if (seat !== null && seat !== std && !ok(seat)) {
        const t = afterRecovery(seat);
        seat = t ? slotAfter(g, f.from, f.to, t, blk) : null;
      }
      // (The seat they hold already: nothing to move, no second fare.)
      if (seat !== null && seat !== f.std) moves.set(seat, [...(moves.get(seat) ?? []), cid]);
    }
    for (const [std, ids] of moves) {
      const { from, to, contractId } = f;
      const blk = f.sta - f.std;
      const each = (f.cost ?? 0) / Math.max(1, f.crewIds.length);
      for (const cid of ids) unboard(g, f, cid);
      addDeadhead(g, { crewIds: ids, from, to, std, sta: std + blk, cost: Math.round(each * ids.length), contractId });
      leaveAfterTicket(g, ids, { std, sta: std + blk, to });
      if (each) post(g, 'deadhead', -Math.round(each * ids.length));
      touchCrew(g);
      fitStandby(g, ids);
    }
  }
}
/** v0.9.1: what a moved ticket keeps in hand on the 168 h (rules.ts RECOVERY_KEEP: a delay on the day). */
const RECOVERY_KEEP_POS = 60;

/**
 * Daily: crewed trips and tours with a duty reporting in the next week are re-checked (a ticket moved, a crew
 * member stranded elsewhere, a recovery or rest a delay ate); broken ones are re-rostered while there is still
 * time to position someone (a tour under way is split before the duty its crew can't fly).
 */
export function recheckSoon(g: GameState): void {
  rebookLooseTickets(g);
  const acs = new Set<string>();
  for (const p of Object.values(g.pairings)) {
    if (!p.aircraftId || crewCount(p) === 0) continue;
    if (p.status === 'planned') {
      if (p.start < g.now || p.start > g.now + 7 * DAY) continue;
    } else if (p.status === 'active') {
      const next = openDuties(g, p).find((d) => d.report > g.now);
      if (!next || next.report > g.now + 7 * DAY) continue;
    } else continue;
    if (recheckPairing(g, p).level === 'illegal') acs.add(p.aircraftId);
  }
  for (const ac of acs) rerosterFrom(g, ac, g.now);
}

/**
 * After a duty is logged (actual times can differ from the plan): the crew's trip and their next trips are
 * re-checked at once, and an aircraft whose crew can no longer fly a later duty is re-rostered.
 */
export function recheckAfterRelease(g: GameState, p: Pairing): void {
  rebookHomeForRecovery(g, p);
  const acs = new Set<string>();
  const ids = p.slots.filter((s) => s.crewId).map((s) => s.crewId!);
  // Crew-planning round: released away from base with a leave starting within two days and nothing taking them home
  // first: home now, after their rest (the leave then starts when they land). Invariant seed 1: a duty ended in
  // Düsseldorf at 16:30, leave began at 23:00 with the captain still there, and he flew home on its second day.
  for (const id of ids) {
    const c = g.crew[id];
    if (c && c.loc !== c.base && leaveAway(g, c)) {
      sendHome(g, c, p, true);
      recheckNext(g, [c.id]);
    }
  }
  rebookLooseTickets(g, new Set(ids));
  if (openDuties(g, p).length && p.aircraftId && recheckPairing(g, p).level === 'illegal' && p.illegalFrom !== undefined) acs.add(p.aircraftId);
  for (const ac of laterBroken(g, ids, p)) acs.add(ac);
  if (g.company.policies.autoRoster) for (const ac of acs) rerosterFrom(g, ac, g.now);
}

/**
 * v0.9 round 3: a duty released late can leave the ticket after it past the 168 h: the free time before the ticket is
 * no longer a recovery rest (60 h after 4 disruptive duties: 59 h 40 m after a 70 min delay, ORO.FTL.235(d)), and a
 * loose ticket is no duty's to re-plan, so it was flown (bot seeds 7 and 9: 217–218 h between recovery rests). The
 * crew aboard wait for that recovery at the hotel and the ticket is rebooked after it, as sendHome plans one.
 */
function rebookHomeForRecovery(g: GameState, p: Pairing): void {
  const ci = BAL.deadheadCheckIn;
  for (const id of p.dutyIds) {
    const d = g.duties[id];
    if (!d?.done || d.release < g.now - 12 * 60) continue;
    for (const fid of [...d.deadheadIds]) {
      const f = g.flights[fid];
      if (!f || f.kind !== 'deadhead' || f.status !== 'scheduled' || f.std < d.release || f.std - ci <= g.now) continue;
      const late: string[] = [];
      let std = f.std;
      for (const cid of f.crewIds) {
        const c = g.crew[cid];
        if (!c) continue;
        // Standby not started yet gives way (it is re-fitted after the rebooking).
        const segs = segsOf(g, c).filter((x) => x.ticketId !== f.id && !(x.kind === 'sby' && x.start > g.now));
        const ctx = ctxOf(g, c);
        if (f.sta <= recoveryAnchor(ctx, segs, f.std - ci) + LIMITS.recoveryEvery) continue;
        for (let t = f.std; t < f.std + 4 * DAY; t += 60) {
          if (recoveryAnchor(ctx, segs, t - ci) < t - ci) continue;
          std = Math.max(std, t);
          late.push(cid);
          break;
        }
      }
      if (!late.length || std === f.std) continue;
      for (const cid of late) unboard(g, f, cid);
      if (!g.flights[fid]) d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
      buyTicket(g, p, d, late, { from: f.from, to: f.to, std, sta: std + (f.sta - f.std) }, emptyResult());
      touchCrew(g);
      fitStandby(g, late);
    }
  }
}

/** A ticket checking in at most this long after release takes the crew straight on (part of the duty, no rest). */
const STRAIGHT_ON = 3 * 60;

/**
 * Crew-planning round (26 Oct 2026): the duty was released later than planned (its last leg landed late). Its tickets
 * after it are re-read against the real release, as crew control would: a ticket straight on that the crew can no
 * longer check in for, or one booked for after the rest that now leaves before that rest is over (positioning is
 * duty: ORO.FTL.235 rest comes first), is rebooked onto the first seat that works: straight on when the duty still
 * allows it (planHome), else once the rest is over. Commander's discretion never shortens that rest. (Player's save:
 * crew landed late at Rhodes and their ticket home left 9:16 later, 10:00 due; seed 1, 9:19 at Riga.)
 * Called at release, before the duty is logged, so the log and the rest read the ticket the crew will really take.
 */
export function rebookAfterLateRelease(g: GameState, p: Pairing, d: Duty): void {
  const ci = BAL.deadheadCheckIn;
  for (const fid of [...d.deadheadIds]) {
    const f = g.flights[fid];
    // (One that left already, its crew still on duty, was never boarded: rebooked too.)
    if (!f || f.status !== 'scheduled' || f.std <= d.report || f.from !== d.restAt) continue;
    // (v0.12.1 the next leg of the aircraft they brought in: no check-in, they stay aboard.)
    const wait = f.std - (f.kind === 'deadhead' ? ci : rideCheckIn(g, f, d)) - d.release;
    if (wait >= 0 && wait <= STRAIGHT_ON) continue;
    const ends = new Map<string, Minute>();
    // v0.12.1 riders on our own flight home too (it leaves when it leaves: those who cannot take it get a ticket).
    for (const cid of passengers(f)) {
      if (f.kind !== 'deadhead' && !p.slots.some((x) => x.crewId === cid)) continue;
      const c = g.crew[cid];
      if (!c) continue;
      let out: Flight | null = null;
      for (const oid of d.deadheadIds) {
        const o = g.flights[oid];
        if (o && o.status !== 'cancelled' && o.sta <= d.report && aboard(o, cid)) out = o;
      }
      const seg = dutySegs(g, c, p, d, out, null).find((x) => x.kind === 'duty');
      // (A planned extension's rest: +2 h after when the crew member took +2 h before, as the release logs it.)
      const end = Math.max(c.restUntil, seg ? seg.end + seg.rest - (d.ext ? extCutAt(c, seg.start) : 0) : d.release);
      if (wait < 0 || f.std - ci < end) ends.set(cid, end);
    }
    if (!ends.size) continue;
    const blk = f.kind === 'deadhead' ? f.sta - f.std : dhBlock(f.from, f.to);
    // Straight on again only for crew who missed a ticket straight on; one booked for after the rest stays after it.
    const t = wait < 0 ? planHome(d, f.to, cabinEarly(g, p, d)) : null;
    const straight = t && t.std - ci - d.release <= STRAIGHT_ON ? t.std : null;
    const groups = new Map<Minute, string[]>();
    for (const [cid, end] of ends) {
      const std = straight ?? snapDeparture(f.from, f.to, Math.ceil((end + ci) / 60) * 60);
      groups.set(std, [...(groups.get(std) ?? []), cid]);
    }
    for (const [std, ids] of groups) {
      if (std === f.std && f.kind === 'deadhead') continue;
      for (const cid of ids) unboard(g, f, cid);
      if (!g.flights[fid] || (f.kind !== 'deadhead' && !p.slots.some((x) => x.crewId && f.riders?.includes(x.crewId)))) d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
      buyTicket(g, p, d, ids, { from: f.from, to: f.to, std, sta: std + blk }, emptyResult());
      fitStandby(g, ids);
    }
    touchCrew(g);
  }
}

/** Longest stay at an outstation between two trips that beats flying home and straight back out. */
const STAY_MAX = 30 * 60;

/**
 * Daily (v0.5.2): crew holding a ticket home from X and a ticket straight back out to X for their next trip,
 * reporting within STAY_MAX of the release, stay at the hotel instead (DESIGN §5.3): both tickets are dropped
 * (bought ones are sunk) when the hotel nights cost less than the two tickets and the timeline stays as legal.
 * Not around a tour (its crews rotate through base). Returns the crew who stayed.
 */
export function stayOn(g: GameState): string[] {
  const night = BAL.hotelPerNight[g.company.policies.hotelTier] ?? BAL.hotelPerNight[4];
  const live = (id: string | undefined) => {
    const f = id ? g.flights[id] : undefined;
    return !!f && f.kind === 'deadhead' && f.status === 'scheduled' && f.std - BAL.deadheadCheckIn > g.now && !f.leaveTrip;
  };
  const tour = (x: Seg | undefined) => !!x?.dutyId && !!g.pairings[g.duties[x.dutyId]?.pairingId ?? '']?.tour;
  const ticketed = new Set<string>();
  for (const f of deadheadFlights(g)) if (live(f.id)) for (const id of f.crewIds) ticketed.add(id);
  const stayed: string[] = [];
  for (const c of Object.values(g.crew)) {
    if (!ticketed.has(c.id)) continue;
    const all = segsOf(g, c);
    const segs = all.filter((x) => x.kind !== 'log');
    for (let i = 0; i < segs.length; i++) {
      const a = segs[i];
      // The ticket home: merged into the duty, or a positioning seg right after it.
      let home: string | undefined;
      let from = 0;
      let st = '';
      let prev: Seg | undefined;
      if (a.kind === 'duty' && a.home?.id && a.at === c.base) [home, from, st, prev] = [a.home.id, a.home.release, a.home.from, a];
      else if (a.kind === 'pos' && a.ticketId && a.at === c.base && segs[i - 1]?.kind === 'duty') [home, from, st, prev] = [a.ticketId, segs[i - 1].end, a.from ?? '', segs[i - 1]];
      if (!home || !live(home) || !st || st === c.base || tour(prev)) continue;
      // The ticket back out: merged into the next duty, or a positioning seg right before it.
      const b = segs[i + 1];
      let out: string | undefined;
      let to = 0;
      let next: Seg | undefined;
      if (b?.kind === 'duty' && b.out?.id && b.out.to === st) [out, to, next] = [b.out.id, b.out.start, b];
      else if (b?.kind === 'pos' && b.ticketId && b.at === st && segs[i + 2]?.kind === 'duty') [out, to, next] = [b.ticketId, segs[i + 2].start, segs[i + 2]];
      if (!out || !live(out) || tour(next) || to <= from || to - from > STAY_MAX) continue;
      if (Math.ceil((to - from) / DAY) * night >= ticketPrice(st, c.base) + ticketPrice(c.base, st)) continue;
      const ctx = ctxOf(g, c);
      const bad = (s: Seg[]) => evalSegs(ctx, s).filter((x) => x.level === 'illegal').length;
      if (bad(withoutTickets(all, [home, out])) > bad(all)) continue;
      dropPlanned(g, c.id, [home, out]);
      stayed.push(c.id);
      break;
    }
  }
  if (stayed.length) touchCrew(g);
  return stayed;
}

/**
 * Rotations round, on load: tickets booked by an older build at any hour move onto the route's timetable when the crew
 * still connect legally (a ticket out: the last departure before the old time, else the next one landing in time; a ticket
 * home or a loose one: the next departure within half a day). Flown tickets, charters and rides stay as they are.
 */
export function retimeToTimetable(g: GameState): number {
  let n = 0;
  const ix = crewIx(g);
  for (const f of [...deadheadFlights(g)]) {
    if (f.status !== 'scheduled' || f.charter || f.leaveTrip || f.std <= g.now + 2 * 60 || f.from === f.to || isDeparture(f.from, f.to, f.std)) continue;
    const blk = f.sta - f.std;
    const d = g.duties[ix.ticketDuty.get(f.id) ?? ''];
    const p = d ? g.pairings[d.pairingId] : undefined;
    let std: Minute | null = null;
    if (d && p && f.sta <= d.report) {
      const lo = g.now + BAL.deadheadCheckIn;
      const before = prevDeparture(f.from, f.to, f.std);
      if (before !== null && before >= lo && outStillFits(g, p, d, f.from, before, blk)) std = before;
      else {
        const after = nextDeparture(f.from, f.to, f.std);
        if (after !== null && after + blk <= d.report - OUT_CONNECT && outStillFits(g, p, d, f.from, after, blk)) std = after;
      }
    } else {
      const after = nextDeparture(f.from, f.to, f.std);
      if (after !== null && after - f.std <= 12 * 60) std = after;
    }
    if (std === null || std === f.std) continue;
    retimeFlight(g, f, std, std + blk);
    const kept = d ? joinBooking(g, d, f) : f;
    leaveAfterTicket(g, kept.crewIds, kept);
    n++;
  }
  if (n) touchCrew(g);
  return n;
}

/** Daily: crew left away from base with no trip ahead and no ticket go home (after a split or a dissolved trip). */
export function sendStrandedHome(g: GameState): void {
  const away = Object.values(g.crew).filter((c) => c.loc !== c.base && c.status !== 'onDuty');
  if (!away.length) return;
  const riding = new Set<string>();
  for (const f of Object.values(g.flights)) if (f.status === 'enroute') for (const id of passengers(f)) riding.add(id);
  // v0.29 a ticket home bought before the fix below (UU8040) that leaves too late to come back for their next trip
  // from where they are: dropped, so that trip is theirs again.
  const kept = away.filter((c) => !riding.has(c.id) && dropLateHome(g, c));
  if (kept.length) {
    touchCrew(g);
    recheckNext(g, kept.map((c) => c.id));
  }
  for (const c of away) {
    if (riding.has(c.id)) continue;
    if (leaveAway(g, c) && !(leaveTrips(g, [c.id]).length && !leaveAway(g, c))) {
      // Crew-planning round: leave starts at home. Crew left at an outstation with no work before their leave (a trip
      // that ended there, a later trip from there planned across the leave) go home first; the trip after the leave
      // is re-planned from home. (Seed 3: an FO sat out a ten-day leave in Hamburg and flew home in the middle of it.)
      sendHome(g, c, undefined, true);
      recheckNext(g, [c.id]);
    } else sendHome(g, c);
  }
}

/**
 * Bug 1108b (the player's Carolina Almeida: "She's taking her leave at MNL? She should have deadheaded to Lisbon and
 * come back if needed"): annual leave starts and ends at home base. Daily and on load: crew whose trip or tour part ends
 * away from base with a leave or course next (before any other work, in the next 35 days) get that trip's ticket home
 * after its last duty now (planCrew plans it so: crew/check.ts leaveBefore; inside the schedule horizon, where every
 * duty before the leave is known), so the roster and the calendar show the
 * way home; a later part of the tour from that station is ticketed out again after the leave, or re-crewed. Crew with
 * no work before the leave keep going home two days before it (sendStrandedHome, homeBeforeLeave). Returns the crew
 * re-ticketed.
 */
export function homeForLeave(g: GameState): string[] {
  const done: string[] = [];
  // (Inside the schedule horizon: every duty before the leave is known.)
  const until = g.now + (BAL.scheduleHorizonDays - 1) * DAY;
  // v0.19.3 courses only: annual leave that begins away starts with its own trip home (leaveTrips).
  for (const c of Object.values(g.crew)) {
    if (!c.blocks?.some((b) => b.why === 'training' && b.from > g.now && b.from < until)) continue;
    const blocks = c.blocks.filter((b) => b.why === 'training' && b.from > g.now && b.from < until).sort((a, b) => a.from - b.from);
    for (const b of blocks) {
      // The last work before the leave (standby gives way to the ticket home).
      let last: Seg | undefined;
      for (const x of segsOf(g, c)) {
        if (x.kind === 'log' || x.kind === 'sby' || x.end <= g.now) continue;
        if (x.start >= b.from) break;
        last = x;
      }
      if (!last || last.kind !== 'duty' || !last.dutyId || !last.at || last.at === c.base) continue;
      const d = g.duties[last.dutyId];
      const p = d ? g.pairings[d.pairingId] : undefined;
      if (!d || !p || d.done || p.status === 'done' || p.status === 'broken' || !p.slots.some((s) => s.crewId === c.id)) continue;
      const open = openDuties(g, p);
      if (open[open.length - 1]?.id !== d.id || open[0].report <= g.now) continue;
      if (retick(g, p, c)) done.push(c.id);
      break;
    }
  }
  if (done.length) touchCrew(g);
  return done;
}

/**
 * v0.19.3 Leave from away (the player: "they can deadhead home on the first day of leave and deadhead back on the last
 * day of leave. That's how we used to do it at Getjet. That way it doesn't affect the rostering."). Daily, when a trip
 * after a leave is crewed, and for crew away whose leave is hours off (or after the load repair): for annual leave inside the schedule horizon that begins away from base, a ticket
 * home on its first day; when the next duty after it leaves from a station away from base (within LEAVE_BACK_GAP of its
 * end), a ticket back out there on its last day (a ticket out a trip already holds for it is replaced by that one).
 * Travel on a leave day: no duty, no rest (crew/leaveTrips.ts). One that no longer fits (the plan around it moved) is
 * dropped and booked again; one for a leave no longer there goes. Returns the crew whose tickets changed.
 */
export function leaveTrips(g: GameState, only?: Iterable<string>): string[] {
  const until = leaveHorizon(g);
  const done = new Set<string>();
  const ids = only ? [...only] : null;
  // Tickets of a leave that moved or went (declined, withdrawn, re-planned), not left yet.
  for (const f of [...deadheadFlights(g)]) {
    if (!f.leaveTrip || f.status !== 'scheduled' || f.std - BAL.deadheadCheckIn <= g.now) continue;
    for (const id of [...f.crewIds]) {
      if (ids && !ids.includes(id)) continue;
      const c = g.crew[id];
      if (c?.blocks?.some((b) => isAnnual(b) && f.std >= b.from - DAY && f.std < b.to + DAY)) continue;
      dropPlanned(g, id, [f.id]);
      done.add(id);
    }
  }
  for (const c of ids ? ids.map((id) => g.crew[id]).filter((x): x is CrewMember => !!x) : Object.values(g.crew)) {
    if (c.status === 'joining' || !c.blocks?.some((b) => isAnnual(b) && b.to > g.now && b.from < until)) continue;
    for (const b of c.blocks.filter((x) => isAnnual(x) && x.to > g.now && x.from < until).sort((x, y) => x.from - y.from)) {
      if (leaveHome(g, c, b)) done.add(c.id);
      if (b.to - DAY < until && leaveBack(g, c, b)) done.add(c.id);
    }
  }
  if (done.size) {
    touchCrew(g);
    fitStandby(g, done);
  }
  return [...done];
}

type LeaveBlock = NonNullable<CrewMember['blocks']>[number];
/** A ticket not checked in yet (it can still be dropped). */
const notLeft = (g: GameState, f: Flight) => f.status === 'scheduled' && f.std - BAL.deadheadCheckIn > g.now;

/** v0.19.3 the trip home on the first day of leave b, when it begins away. True when tickets changed. */
function leaveHome(g: GameState, c: CrewMember, b: LeaveBlock): boolean {
  let changed = false;
  // Flown home already (its ticket dropped two days after landing), or on the way back out: nothing more.
  const trip = leaveHomeTrip(g, c, b);
  if ((trip && !trip.ticket) || (b.from <= g.now && leaveBackTaken(g, c, b))) return false;
  let held: Flight | undefined;
  for (const f of leaveTicketsOf(g, c, b, 'home')) {
    if (held || !notLeft(g, f)) {
      held ??= f;
      continue;
    }
    // Still right: they will be where it leaves from, and it leaves inside the leave.
    const at = locAt(c, withoutTickets(segsOf(g, c), [f.id]), f.std - BAL.deadheadCheckIn);
    if (at === f.from && f.std >= b.from) held = f;
    else {
      dropPlanned(g, c.id, [f.id]);
      changed = true;
    }
  }
  if (held) return changed;
  const ix = crewIx(g);
  let from: string;
  let notBefore = g.now;
  if (b.from <= g.now) {
    // Begun: from where they are, unless travelling or working now.
    if (c.loc === c.base || c.status === 'onDuty' || (ix.tickets.get(c.id) ?? []).some((f) => f.status === 'scheduled' && f.std - BAL.deadheadCheckIn <= g.now && f.sta > g.now)) return changed;
    from = c.loc;
  } else {
    const segs = segsOf(g, c);
    // On the way somewhere across its start (a duty, a ticket that left before it: the leave waits for the landing).
    if (segs.some((s) => s.kind !== 'log' && s.kind !== 'sby' && !s.leave && s.start < b.from && s.end > b.from)) return changed;
    from = locAt(c, segs, b.from);
    for (const s of segs) if (s.kind !== 'sby' && !s.leave && s.start < b.from) notBefore = Math.max(notBefore, s.end);
  }
  if (!from || from === c.base) return changed;
  // Tickets home from there inside the leave: one of their own, loose, on its first day is the leave's trip home; the
  // others are no longer needed (a tour's way home at its period's end).
  const inside = (ix.tickets.get(c.id) ?? []).filter((f) => f.kind === 'deadhead' && !f.leaveTrip && notLeft(g, f) && f.from === from && f.to === c.base && f.std >= b.from && f.std < b.to);
  const own = inside.find((f) => f.crewIds.length === 1 && !f.charter && !ix.ticketDuty.has(f.id) && dayIndex(c.base, f.std) === dayIndex(c.base, Math.max(b.from, g.now)) && f.std - BAL.deadheadCheckIn >= notBefore);
  const plan = own ? null : leaveHomePlan(g, c, b, from, notBefore);
  if (!own && !plan) return changed;
  const extra = inside.filter((f) => f !== own).map((f) => f.id);
  if (extra.length) dropPlanned(g, c.id, extra);
  if (own) {
    own.leaveTrip = 'home';
    own.why = `Annual leave from ${fmtDay(b.from + 720)}: home to ${c.base} on its first day`;
    touchTickets(g);
    touchCrew(g);
    return true;
  }
  if (!plan) return changed;
  bookLeaveTrip(g, c, plan, `Annual leave from ${fmtDay(b.from + 720)}: home to ${c.base} on its first day`);
  return true;
}

/** v0.19.3 the trip back out on the last day of leave b to the station of the next duty. True when tickets changed. */
function leaveBack(g: GameState, c: CrewMember, b: LeaveBlock): boolean {
  // (The trip home booked or flown: a flown ticket leaves the flights two days after it lands.)
  const home = leaveHomeTrip(g, c, b);
  const have = leaveTicketsOf(g, c, b, 'back');
  // Flown back already (its ticket dropped two days after landing): nothing more.
  if (!have.length && leaveBackTaken(g, c, b)) return false;
  let changed = false;
  let want: { to: string; latest: Minute; replace?: string } | null = null;
  const segs = withoutTickets(segsOf(g, c), have.map((f) => f.id));
  if (home) {
    const next = segs.find((s) => s.kind !== 'log' && s.kind !== 'sby' && !s.leave && s.start >= home.sta);
    // (A tour's next duty, whenever it comes: the set lives on station. v0.22.1 only where it does: the tour's period
    // under way when the leave ends, and the trip back landing at the deployment's own station; Pedro Sousa was flown to
    // the slip station eight days before a tour period not yet begun, and home again eight hours later.)
    const place = (x: Seg): string => (x.kind === 'duty' ? (x.out?.id ? x.out.to : x.from) : x.ticketId && x.from === c.base ? x.at : x.from) ?? '';
    const tourOf = (x: Seg | undefined, at: string) => {
      const q = x?.dutyId ? g.pairings[g.duties[x.dutyId]?.pairingId ?? ''] : undefined;
      const span = q ? tourSpan(g, q) : null;
      const dep = q ? deploymentOf(g, q) : undefined;
      return !!span && !!dep && span.from <= b.to && dep.base === at;
    };
    const soon = (x: Seg) => x.start < b.to + LEAVE_BACK_GAP || tourOf(x, place(x)) || tourOf(segs.find((y) => y.kind === 'duty' && y.start >= x.end), place(x));
    if (next && next.start >= b.to - DAY && soon(next)) {
      const d = next.dutyId ? g.duties[next.dutyId] : undefined;
      if (next.kind === 'duty' && next.out?.id && next.out.to !== c.base && d) {
        // A ticket out merged into the duty's day: the trip back on the last day replaces it.
        if (g.flights[next.out.id] && notLeft(g, g.flights[next.out.id])) want = { to: next.out.to, latest: d.report - LEAVE_BACK_BUFFER, replace: next.out.id };
      } else if (next.kind === 'duty' && next.from && next.from !== c.base) want = { to: next.from, latest: next.start - LEAVE_BACK_BUFFER };
      else if (next.kind === 'pos' && next.ticketId && next.from === c.base && next.at !== c.base) {
        // A ticket out to the next duty (the trip's own): the trip back on the last day replaces it.
        const f = g.flights[next.ticketId];
        const after = segs.find((s) => s.kind === 'duty' && s.start >= next.end);
        if (f && notLeft(g, f) && after && after.from === next.at) want = { to: next.at, latest: after.start - LEAVE_BACK_BUFFER, replace: f.id };
      } else if (next.kind === 'pos' && next.from && next.from !== c.base) want = { to: next.from, latest: next.start - LEAVE_BACK_BUFFER };
    }
  }
  // With no way back, tickets still to leave from where the leave took them home from are no longer theirs to fly (a
  // tour's way home at its period's end): they will be home.
  if (home && !want) {
    const ix = crewIx(g);
    const stale = (ix.tickets.get(c.id) ?? []).filter((f) => f.kind === 'deadhead' && !f.leaveTrip && notLeft(g, f) && f.std >= home.sta && f.from === home.from && f.to === c.base && (g.duties[ix.ticketDuty.get(f.id) ?? '']?.release ?? -Infinity) <= home.sta);
    if (stale.length) {
      dropPlanned(g, c.id, stale.map((f) => f.id));
      changed = true;
    }
  }
  let kept = false;
  for (const f of have) {
    if (!notLeft(g, f)) {
      kept = true;
      continue;
    }
    if (!kept && want && f.to === want.to && f.sta <= want.latest && f.std < b.to) kept = true;
    else {
      dropPlanned(g, c.id, [f.id]);
      changed = true;
    }
  }
  if (kept || !want) return changed;
  const plan = leaveBackPlan(g, c, b, want.to, want.latest);
  if (!plan) return changed;
  if (want.replace) dropPlanned(g, c.id, [want.replace]);
  bookLeaveTrip(g, c, plan, `Annual leave ends ${fmtDay(b.to - DAY + 720)}: back to ${want.to} on its last day`);
  return true;
}

/**
 * v0.19.3 load repair: a trip home before an annual leave (bug 1108b: planned after a tour part's last duty, weeks
 * before the tour's end) becomes the leave's own trip home on its first day, where that is safe: the ticket has not
 * left, the tour runs on into the leave, nothing else is planned before the leave, a seat home exists on its first day
 * and the timeline is no less legal; home standby planned in between becomes hotel standby at the station. The trip back
 * out after the leave follows (leaveTrips). Past and flown legs are never touched. Returns the crew changed.
 */
/**
 * v0.19.5 (BLU2266 BKK–BRU) a trip not yet begun that starts away from base with a long move of empty legs (longLead)
 * before its first passenger duty: the empty duties become a pilots-only trip of their own (as crew/duties.ts buildTrips
 * now cuts them). Its pilots
 * keep both parts; the cabin crew come off the empty legs and their ticket out, and are ticketed (re-checked) to where
 * the passengers board instead. Older saves had the whole cabin flown out to the empty leg; with a seat still open it
 * showed "Crew missing" on a leg that needs only its pilots. Returns the trips split.
 */
export function splitLeadingEmpty(g: GameState): string[] {
  const done: string[] = [];
  const home = g.company.homeBase;
  const acs = new Set<string>();
  for (const p of Object.values(g.pairings)) {
    if (p.status !== 'planned' || p.deploymentId || p.tour || !p.aircraftId) continue;
    const ds = openDuties(g, p);
    if (ds.length < 2 || ds[0].report <= g.now || g.flights[ds[0].flightIds[0]]?.from === home) continue;
    if (ds[0].deadheadIds.some((id) => { const t = g.flights[id]; return !!t && t.status !== 'cancelled' && t.std - BAL.deadheadCheckIn <= g.now; })) continue;
    let h = 0;
    while (h < ds.length && emptyDuty(g, ds[h])) h++;
    if (h === 0 || h === ds.length || !longLead(g, ds.slice(0, h))) continue;
    if (!splitPairing(g, p, ds[h].report)) continue;
    done.push(p.id);
    acs.add(p.aircraftId);
  }
  for (const ac of acs) {
    if (g.company.policies.autoRoster) rerosterFrom(g, ac, g.now);
    else for (const q of crewIx(g).byAircraft.get(ac) ?? []) if (q.status === 'planned' && crewCount(q)) recheckPairing(g, q);
  }
  return done;
}

export function repairLeaveTrips(g: GameState): string[] {
  const done: string[] = [];
  const ix = crewIx(g);
  for (const c of Object.values(g.crew)) {
    const leaves = c.blocks?.filter((b) => isAnnual(b) && b.from > g.now);
    if (!leaves?.length) continue;
    for (const t of [...(ix.tickets.get(c.id) ?? [])]) {
      if (t.kind !== 'deadhead' || t.leaveTrip || t.charter || !notLeft(g, t) || t.to !== c.base || t.from === c.base || !t.crewIds.includes(c.id)) continue;
      const b = leaves.find((x) => t.sta <= x.from && t.std >= x.from - 10 * DAY);
      const d = b ? g.duties[ix.ticketDuty.get(t.id) ?? ''] : undefined;
      const p = d ? g.pairings[d.pairingId] : undefined;
      const span = p ? tourSpan(g, p) : null;
      if (!b || !d || !p || !span || span.to <= b.from || !/^Home for annual leave/.test(t.why ?? '')) continue;
      const segs = segsOf(g, c);
      const without = withoutTickets(segs, [t.id]);
      if (without.some((x) => x.kind !== 'log' && x.kind !== 'sby' && x.start >= d.release && x.start < b.from)) continue;
      const plan = leaveHomePlan(g, c, b, t.from, d.release);
      if (!plan) continue;
      const ctx = ctxOf(g, c);
      const bad = (x: Seg[]) => evalSegs(ctx, x).filter((i) => i.level === 'illegal').length;
      if (bad(mergeSegs(without, [posSeg(plan, c)])) > bad(segs)) continue;
      dropPlanned(g, c.id, [t.id]);
      // Home standby planned for the days between becomes hotel standby where they now stay.
      if (c.standby?.some((w) => w.from >= d.release && w.from < b.from && (w.kind ?? 'home') === 'home' && w.calledAt === undefined)) {
        c.standby = c.standby.map((w) => {
          if (w.from < d.release || w.from >= b.from || (w.kind ?? 'home') !== 'home' || w.calledAt !== undefined) return w;
          const { shift: _shift, ...rest } = w;
          return { ...rest, kind: 'hotel' as const, at: t.from };
        });
      }
      done.push(c.id);
      break;
    }
  }
  if (done.length) {
    touchCrew(g);
    touchCrewState(g);
    leaveTrips(g, done);
  }
  return done;
}

/** v0.19.3 books a leave trip for one crew member: an airline ticket (the company's cost), loose (no duty holds it). */
function bookLeaveTrip(g: GameState, c: CrewMember, t: TicketLike, why: string): Flight {
  const cost = ticketPrice(t.from, t.to);
  const f = addDeadhead(g, { crewIds: [c.id], from: t.from, to: t.to, std: t.std, sta: t.sta, cost, contractId: null });
  f.leaveTrip = t.leaveTrip ?? 'home';
  f.why = why;
  const st = (g.stats.leave ??= { asked: 0, approved: 0, declined: 0, peak: 0, share: 0, byYou: 0, withdrawn: 0 });
  if (f.leaveTrip === 'home') st.tripsHome = (st.tripsHome ?? 0) + 1;
  else st.tripsBack = (st.tripsBack ?? 0) + 1;
  if (cost) post(g, 'deadhead', -cost);
  touchCrew(g);
  return f;
}

/**
 * Leftover-breach round, hourly: crew away whose leave (or course, or last day) starts within the next 3 hours with no
 * work before it and no way home yet go home now (the leave then starts when they land). The daily run's check can come
 * too early (a duty before the leave, re-planned away later that night) and the next one too late.
 */
export function homeBeforeLeave(g: GameState): void {
  let riding: Set<string> | null = null;
  for (const c of Object.values(g.crew)) {
    if (c.loc === c.base || c.status === 'onDuty' || !c.blocks?.some((b) => (b.why === 'leave' || b.why === 'training') && b.from >= g.now && b.from <= g.now + 3 * 60)) continue;
    if (!riding) {
      riding = new Set<string>();
      for (const f of Object.values(g.flights)) if (f.status === 'enroute') for (const id of passengers(f)) riding.add(id);
    }
    if (riding.has(c.id) || !leaveAway(g, c)) continue;
    // v0.19.3 annual leave: its trip home on its first day, when there is a seat (else home now, as before).
    if (leaveTrips(g, [c.id]).length && !leaveAway(g, c)) continue;
    sendHome(g, c, undefined, true);
    recheckNext(g, [c.id]);
  }
}

/**
 * Away from base, a leave (or a course) starting within two days, no work before it and no ticket home landing in time.
 * Leftover-breach round: a notice ending within two days counts too (home by the last day; its block is a 'leave'); and
 * a leave starting this very minute (the run at its start: the leave then starts on landing). Invariant seed 1: the day
 * before, a duty at Prague held a cabin crew member there; re-planned away at 02:30, the next run found her leave begun
 * and a ticket out of Prague for a trip after it kept her there for 5 days of it.
 */
function leaveAway(g: GameState, c: CrewMember): boolean {
  const b = c.blocks?.find((x) => (x.why === 'leave' || x.why === 'training') && x.from >= g.now && x.from < g.now + 2 * DAY);
  if (!b) return false;
  // v0.19.3 annual leave with its own trip home on its first day: they stay until then.
  if (isAnnual(b) && leaveTicketsOf(g, c, b, 'home').length) return false;
  for (const x of segsOf(g, c)) {
    if (x.end <= g.now || x.start >= b.from) continue;
    // v0.12.1 a released duty's ticket home still to land (merged into its log entry) takes them home.
    if (x.kind === 'log') {
      if (x.at === c.base) return false;
      continue;
    }
    if (x.kind === 'duty' || (x.kind === 'pos' && x.at === c.base)) return false;
  }
  // v0.12.1 so does any ticket or ride home they hold, landing before the leave.
  return !(crewIx(g).tickets.get(c.id) ?? []).some((f) => f.to === c.base && f.sta <= b.from && (f.from === c.loc || f.std <= g.now));
}

/** Removes a duty from its pairing; its tickets move to the pairing's new first/last duty. */
function detachDuty(g: GameState, p: Pairing, d: Duty): void {
  p.dutyIds = p.dutyIds.filter((x) => x !== d.id);
  const rest = openDuties(g, p);
  for (const fid of d.deadheadIds) {
    const f = g.flights[fid];
    if (!f) continue;
    // The trip's last duty went: before anyone reported its tickets go too; under way the crew keep their
    // ticket home (loose, it still shapes their timeline).
    if (!rest.length) {
      // v0.14.1 a ride on one of our own legs (crew home as passengers) is never removed with the trip: only its crew
      // come off it. Removed as a ticket, the leg itself went (bot seed 5: EI4000 DUB–LIS deleted with a positioning
      // trip a relink re-timed, its own duty left listing a missing flight).
      if (p.status === 'planned' && f.status === 'scheduled' && f.std > g.now) {
        if (f.kind === 'deadhead') removeFlights(g, [f.id]);
        else for (const id of [...passengers(f)]) if (p.slots.some((x) => x.crewId === id)) unboard(g, f, id);
      }
      // v0.12.1 only one leaving where they are (or where the leg in the air lands): a ticket home from a station the
      // cancelled leg never reached is dropped (S1118: ten crew at Lisbon kept a VRA–LIS ticket).
      else if (f.status === 'scheduled' && f.std > g.now) {
        const air = d.flightIds.map((id) => g.flights[id]).find((x) => x?.status === 'enroute');
        for (const id of passengers(f)) {
          const c = g.crew[id];
          if (c && f.from !== c.loc && f.from !== air?.to) unboard(g, f, id);
        }
      }
      continue;
    }
    const target = f.sta <= d.report ? rest[0] : rest[rest.length - 1];
    target.deadheadIds.push(fid);
    joinBooking(g, target, f);
  }
  for (const fid of d.flightIds) {
    const f = g.flights[fid];
    if (f && f.dutyId === d.id) {
      f.dutyId = null;
      if (f.status === 'scheduled') f.crewIds = [];
    }
  }
  delete g.duties[d.id];
  // Leftover-breach round: the trip's last open duty gone with every other one flown: the trip is over (as when its last
  // duty releases), so leaving the company later never finds it 'active' with them in a seat (widebody bot seed 1: a
  // tour's last duty re-planned away after its last release kept the tour active and its seats held a week on).
  if (p.status === 'active' && p.dutyIds.length && p.dutyIds.every((id) => !g.duties[id] || g.duties[id].done)) p.status = 'done';
  touchCrew(g);
}

function dissolve(g: GameState, p: Pairing): void {
  for (const s of p.slots) if (s.crewId) releaseCrew(g, p, s.crewId, 'Trip dissolved');
  deletePairing(g, p);
  touchCrew(g);
}

/**
 * Worst of the duty limits and every assigned crew member's legality (stored on the pairing, with `illegalFrom`:
 * the report of the first duty a crew member can't fly). `priorOnly` ignores the crew's later planned work (their
 * log stays), so a conflict frees the crew from the later pairing (re-roster order).
 */
export function recheckPairing(g: GameState, p: Pairing, priorOnly = false): { level: Legality; illegal: string[]; from: Map<string, Minute>; issue: Map<string, LegalityIssue> } {
  let level: Legality = 'legal';
  const open = openDuties(g, p);
  for (const d of open) level = worst(level, d.legality);
  const illegal: string[] = [];
  /** Per illegal crew member: report of the first duty they can't fly, and the issue there. */
  const from = new Map<string, Minute>();
  const issue = new Map<string, LegalityIssue>();
  const own = new Set(p.dutyIds);
  let first = Infinity;
  for (const s of p.slots) {
    if (!s.crewId) continue;
    const c = g.crew[s.crewId];
    if (!c) continue;
    const base = segsOf(g, c, p.id);
    // (v0.25 work already begun or over is history, never 'later work': a tour's hotel standby days since its start count.)
    const plan = planCrew(g, c, p, priorOnly ? base.filter((x) => x.kind === 'log' || x.start < p.start || x.start <= g.now) : base, true);
    // This pairing's own issues (a later trip's problem is flagged on that trip when it is checked; a loose
    // ticket's, without a duty, is no trip's).
    const mine = plan.issues.filter((i) => i.code !== 'fdp' && !!i.dutyId && own.has(i.dutyId));
    const crewLevel = levelOf(mine);
    if (crewLevel === 'illegal') {
      let t = Infinity;
      for (const i of mine) {
        if (i.level !== 'illegal') continue;
        const r = g.duties[i.dutyId!]?.report ?? open[0]?.report ?? 0;
        if (r < t || !issue.has(c.id)) issue.set(c.id, i);
        t = Math.min(t, r);
      }
      from.set(c.id, t);
      illegal.push(c.id);
      first = Math.min(first, t);
    }
    level = worst(level, crewLevel);
  }
  p.legality = level;
  if (first < Infinity) p.illegalFrom = first;
  else delete p.illegalFrom;
  return { level, illegal, from, issue };
}

/**
 * v0.9 crew out of hours (UPDATE-0.9.md §T.2): an empty seat of p remembers who reached which limit until it is
 * refilled (fillPairing clears it). Nothing for an issue that is no limit (place, rating, status).
 */
function markOoh(g: GameState, p: Pairing, crewId: string, issue: LegalityIssue): void {
  const x = infoOf(g, crewId, issue);
  const role = g.crew[crewId]?.role;
  const slot = p.slots.find((z) => !z.crewId && !z.above && !z.ooh && z.role === role) ?? p.slots.find((z) => !z.crewId && !z.above && !z.ooh);
  if (slot && x) slot.ooh = { crewId, limit: x.limit, over: x.overMin, at: g.now };
}

/** Pairings of the crew's later trips (after p) that are now illegal for them; their aircraft need a re-roster. */
function laterBroken(g: GameState, crewIds: string[], p: Pairing): Set<string> {
  const acs = new Set<string>();
  const seen = new Set<Pairing>();
  for (const id of crewIds) {
    for (const q of crewIx(g).pairingsOf.get(id) ?? []) {
      if (q === p || seen.has(q) || q.start <= p.start || q.status !== 'planned' || !q.aircraftId) continue;
      seen.add(q);
      if (recheckPairing(g, q).level === 'illegal') acs.add(q.aircraftId);
    }
  }
  return acs;
}

/** Longest report slip for a crew still resting (ops move the legs; beyond it the seat is refilled or left short). */
const REST_SLIP = 3 * 60;

let restDelayHook: ((g: GameState, f: Flight, std: Minute) => boolean) | null = null;
/** Ops registers how a duty's first leg is delayed for crew rest (ops/flights.ts delayChain). */
export function setRestDelayHook(f: (g: GameState, f: Flight, std: Minute) => boolean): void {
  restDelayHook = f;
}

let closedWaitHook: ((g: GameState, flightId: string) => boolean) | null = null;
/**
 * v0.9.1 ops registers (ops/flights.ts): before the crew are called in, a first leg out of (or into) an airport still
 * closed at its departure moves to the reopening; true when it moved (the duty re-forms and re-queues its report).
 */
export function setClosedWaitHook(f: (g: GameState, flightId: string) => boolean): void {
  closedWaitHook = f;
}
export const closedWait = (g: GameState, flightId: string): boolean => !!closedWaitHook && closedWaitHook(g, flightId);

/**
 * A duty not yet reported whose full crew is held up only by rest still running (restUntil past the report, by
 * at most REST_SLIP): its first leg is delayed so the report falls when the rest ends, and the duty re-measured.
 * True when the legs moved.
 */
function slipForRest(g: GameState, d: Duty, ids: string[]): boolean {
  const p = g.pairings[d.pairingId];
  const f = g.flights[d.flightIds[0]];
  if (!restDelayHook || !p?.aircraftId || d.report <= g.now || !f || f.status !== 'scheduled' || requiredEmpty(p)) return false;
  let slip = 0;
  for (const id of ids) {
    const c = g.crew[id];
    // v0.14.1 (merge) against their own report: cabin crew report earlier than the pilots (a purser resting to 07:52
    // for an 08:00 report reports at 07:15, so she was never 'held up only by rest' and the seat was refilled).
    const own = d.report - (c && (c.role === 'PUR' || c.role === 'CC') ? cabinEarly(g, p, d) : 0);
    if (!c || c.status === 'onDuty' || c.restUntil <= own) return false;
    slip = Math.max(slip, c.restUntil - own);
  }
  slip = Math.ceil(slip / 5) * 5;
  if (slip > REST_SLIP || !restDelayHook(g, f, f.std + slip)) return false;
  onFlightsChanged(g, p.aircraftId, g.now);
  return true;
}

/** v0.14.1 (merge) the world tour (a held job) a trip flies for, positioning to it included; null for any other. */
function heldJobOf(g: GameState, p: Pairing): string | null {
  for (const id of p.dutyIds) for (const fid of g.duties[id]?.flightIds ?? []) {
    const k = g.contracts[g.flights[fid]?.contractId ?? ''];
    if (k?.pattern.kind === 'legs' && k.pattern.hold) return k.id;
  }
  return null;
}

/** 'Rest 9:52 < 10:00', 'Rest before next duty 9:52 < 10:00': the minutes missing; null for any other issue. */
function restShort(i: LegalityIssue | undefined): number | null {
  const m = i?.code === 'rest' ? /(\d+):(\d\d) < (\d+):(\d\d)$/.exec(i.text) : null;
  return m ? +m[3] * 60 + +m[4] - (+m[1] * 60 + +m[2]) : null;
}

/** A world tour waits up to a day for its own crew's rest: one crew all the way round is the job. */
const TOUR_REST_SLIP = DAY;
/** Crew alarm round (Nov 2026): a trip's next day waits this long at most for its own crew's rest (minutes). */
const TRIP_REST_SLIP = 60;
let tourSlipping = false;

/**
 * v0.14.1 (merge, world tour seeds 5 and 13) a held job's next duty, not yet reported, whose crew are illegal only for
 * the rest before it: its first leg moves by the rest missing (at most TOUR_REST_SLIP), never the crew off the tour.
 * Before, a positioning leg landing an hour late left the cabin crew at Paris 8 min short of rest (9:52 < 10:00): all
 * eleven came off, went home on a ticket, and the tour sat 48 h at the gate for a crew nobody had, then was cancelled
 * whole. True when the legs moved (the trip is re-checked through the re-sync).
 */
function slipTourForRest(g: GameState, p: Pairing, firstOpen: Duty, ids: string[], issue: Map<string, LegalityIssue>, under: boolean): boolean {
  // Crew alarm round (Nov 2026, the player's VY1040): any trip, under way or not. The crew of a Barcelona trip finished
  // its first day 4 minutes short of the rest before the second (Rest 11:28 < 11:32): all seven came off, the second day
  // was split off and a red alarm said it needed a whole crew 12 h before departure. The duty every issue names (one
  // duty of this trip, not reported yet) waits for its own crew instead: up to TRIP_REST_SLIP for a trip, REST_SLIP for a
  // deployment tour, a day for a held job.
  let d: Duty | undefined;
  let slip = 0;
  for (const id of ids) {
    const i = issue.get(id);
    const short = restShort(i);
    const x = i?.dutyId ? g.duties[i.dutyId] : undefined;
    if (short === null || !x || x.pairingId !== p.id || (d && d !== x)) return false;
    d = x;
    slip = Math.max(slip, short);
  }
  if (!d || (under && d === firstOpen)) return false;
  const f = g.flights[d.flightIds[0]];
  const held = heldJobOf(g, p);
  // (A tour or a held job under way keeps its own handling, keepTourCrew: as before, they wait only before they report.)
  if ((held || p.tour) && under) return false;
  if (tourSlipping || !restDelayHook || !p.aircraftId || d.report <= g.now || !f || f.status !== 'scheduled') return false;
  const cap = held ? TOUR_REST_SLIP : p.tour ? REST_SLIP : TRIP_REST_SLIP;
  slip = Math.ceil(slip / 5) * 5 + 5;
  // A trip's waits add up from its own schedule: never more than the cap in all (a wait that did not cure it is not repeated).
  const before = held || p.tour ? 0 : Math.max(0, f.std - (f.schedStd ?? f.std));
  if (slip <= 0 || slip + before > cap) return false;
  tourSlipping = true;
  try {
    if (!restDelayHook(g, f, f.std + slip)) return false;
    onFlightsChanged(g, p.aircraftId, g.now);
  } finally {
    tourSlipping = false;
  }
  return true;
}

/**
 * v0.25 the mirror of earlyHome for a ticket OUT: crew short only of the rest before the airline ticket out to the trip's
 * first duty (their last duty released a few minutes late) move to the route's next departure after their rest. When
 * that one lands too late for the report, the trip's first leg waits for them (up to REST_SLIP, as slipForRest). Hunter
 * save m42: FR2045 landed 2 min late, the Dublin crew's 12:00 ticket to Nantes left them 9:58 of rest for 10:00, all five
 * came off V7892 and it was cancelled ($30K). A shared booking moves for everyone aboard, and only when all of them are
 * on this trip and short of that rest alone. 'moved': the ticket moved and the trip still reports on time (`kept`);
 * 'slipped': the first leg waits too (the trip is re-synced: the caller re-checks it later); null: nothing done.
 */
function laterOut(g: GameState, p: Pairing, d: Duty, ids: string[], issue: Map<string, LegalityIssue>): { kept: Set<string>; slipped: boolean } | null {
  const ci = BAL.deadheadCheckIn;
  const f0 = g.flights[d.flightIds[0]];
  const dep = f0?.from ?? d.restAt;
  if (!f0 || f0.status !== 'scheduled' || !p.aircraftId || d.report <= g.now) return null;
  const restOnly = (id: string) => issue.get(id)?.code === 'rest' && issue.get(id)?.dutyId === d.id && ids.includes(id);
  const t = d.deadheadIds.map((x) => g.flights[x]).find((f) => !!f && f.kind === 'deadhead' && f.status === 'scheduled' && !f.charter && f.to === dep && f.sta <= d.report && f.std - ci > g.now && f.crewIds.some(restOnly));
  if (!t || !t.crewIds.every((x) => restOnly(x) && p.slots.some((s) => s.crewId === x))) return null;
  const blk = t.sta - t.std;
  const ready = Math.max(...t.crewIds.map((x) => g.crew[x]?.restUntil ?? 0));
  const std = nextDeparture(t.from, t.to, Math.max(t.std + 1, ready + ci), 2);
  if (std === null || std > t.std + 6 * 60 || !ticketSlotOk(g, t.from, t.to, std, std + blk)) return null;
  const slip = Math.max(0, Math.ceil((std + blk + OUT_CONNECT - d.report) / 5) * 5);
  if (slip > REST_SLIP || (slip && (!restDelayHook || tourSlipping))) return null;
  const was = t.std;
  retimeFlight(g, t, std, std + blk);
  if (slip) {
    tourSlipping = true;
    try {
      if (!restDelayHook!(g, f0, f0.std + slip)) {
        retimeFlight(g, t, was, was + blk);
        return null;
      }
    } finally {
      tourSlipping = false;
    }
  }
  leaveAfterTicket(g, t.crewIds, t);
  fitStandby(g, t.crewIds);
  touchCrew(g);
  if (slip) onFlightsChanged(g, p.aircraftId, g.now);
  return { kept: new Set(t.crewIds), slipped: slip > 0 };
}

/** Rotations round: limits a rest or a day off cures; the crew member stays on station for the rest of the tour. */
const TRANSIENT = new Set(['rest', 'recovery', 'duty7d', 'duty14d', 'duty28d', 'block28d', 'daysOff', 'fdp']);

/**
 * Rotations round: the crew members `ids` of tour p are illegal for one or two of its duties alone, for a limit the days
 * around cure (TRANSIENT): those duties are detached (the deployment's chaining gives them to another set on station, or
 * they fly as a trip from base) and the crew keep the rest of the tour. False when anyone is illegal for more, or for a
 * reason that stands (sick, leave, elsewhere, rating): the caller splits and re-crews as before. The duties detached are
 * never ones already reported.
 */
function keepTourCrew(g: GameState, p: Pairing, ids: string[], issue: Map<string, LegalityIssue>, under: boolean): boolean {
  const open = openDuties(g, p);
  const bad = new Set<string>();
  for (const id of ids) {
    const c = g.crew[id];
    if (!c) return false;
    const plan = planCrew(g, c, p, segsOf(g, c, p.id), true);
    const ill = plan.issues.filter((i) => i.level === 'illegal' && i.code !== 'fdp');
    if (!ill.length) continue;
    for (const i of ill) {
      if (!TRANSIENT.has(i.code) || !i.dutyId || !p.dutyIds.includes(i.dutyId)) return false;
      const d = g.duties[i.dutyId];
      if (!d || d.report <= g.now) return false;
      bad.add(i.dutyId);
    }
    if (issue.get(id)?.code && !TRANSIENT.has(issue.get(id)!.code)) return false;
  }
  if (!bad.size || bad.size > 2 || bad.size >= open.length) return false;
  if (under && open[0] && bad.has(open[0].id)) return false;
  // Everyone keeps the tour without those duties?
  const probe: Pairing = { ...p, dutyIds: p.dutyIds.filter((id) => !bad.has(id)) };
  for (const id of ids) {
    const c = g.crew[id]!;
    if (!acceptable(g, planCrew(g, c, probe, segsOf(g, c, p.id), true))) return false;
  }
  for (const id of bad) {
    const d = g.duties[id];
    if (d) detachDuty(g, p, d);
  }
  if (!p.dutyIds.length) dissolve(g, p);
  else {
    for (const id of refreshPairing(g, p)) releaseCrew(g, p, id, 'Seat dropped: smaller complement');
    setFlightsCrew(g, p);
  }
  touchCrew(g);
  return true;
}

/**
 * v0.23.1 crew in `bad` short of rest on the trip's last duty whose airline ticket home leaves before the rest that day
 * needs (planHome, a ticket out joining the day counted) get that ticket moved to after the rest (rehome). True when
 * any was moved.
 */
function earlyHome(g: GameState, d: Duty, bad: { crewId: string; issue: LegalityIssue }[]): boolean {
  const p = g.pairings[d.pairingId];
  const duties = p ? openDuties(g, p) : [];
  if (!p || p.tour || duties[duties.length - 1] !== d) return false;
  const ids = new Set<string>();
  for (const b of bad) {
    const c = g.crew[b.crewId];
    if (b.issue.code !== 'rest' || !c) continue;
    const t = d.deadheadIds.map((id) => g.flights[id]).find((f) => !!f && f.kind === 'deadhead' && f.status === 'scheduled' && !f.charter && f.from === d.restAt && f.std >= d.release && f.std - BAL.deadheadCheckIn > g.now && aboard(f, c.id));
    if (!t) continue;
    const out = duties[0].deadheadIds.map((id) => g.flights[id]).find((f) => !!f && f.status !== 'cancelled' && aboard(f, c.id) && f.sta <= duties[0].report) ?? null;
    if (planHome(d, t.to, cabinEarly(g, p) + outExtra(out, duties), 0, c.base).std > t.std) ids.add(c.id);
  }
  if (!ids.size) return false;
  rehome(g, p, ids);
  return true;
}

/**
 * Last line before a duty (2 h before report, and at the gate): no crew member may fly it over a limit. Crew with
 * a crew-level issue are re-rostered (their later trips give way first, then this aircraft is re-planned); anyone
 * still illegal comes off the duty (the trip is split there) and the seat is refilled, else it stays empty and
 * ops raise the crew-short decision at departure. True when the duty's crew is clean.
 */
export function guardDuty(g: GameState, dutyId: string): boolean {
  let d = g.duties[dutyId];
  if (!d || d.done) return true;
  // v0.7.3 an augmented duty whose rest plan no longer works (the aircraft's facilities changed) is re-planned at the
  // next settle (onFlightsChanged → syncDuty → pickPlan), never flown as planned.
  const p00 = g.pairings[d.pairingId];
  if (d.augment > 0 && !d.legacyRest && d.report > g.now && p00?.aircraftId && restPlan(g, d.id)?.ok === false) {
    d.flightsEv = -1;
    markFlightsChanged(g, p00.aircraftId, d.report);
  }
  const found = crewIssuesFor(g, d);
  if (!found.length) return true;
  const p0 = g.pairings[d.pairingId];
  const acs = laterBroken(g, found.map((b) => b.crewId), p0);
  if (p0.aircraftId) acs.add(p0.aircraftId);
  for (const ac of acs) rerosterFrom(g, ac, g.now);
  d = g.duties[dutyId];
  let short = 0;
  if (d && !d.done && g.pairings[d.pairingId]) {
    let bad = crewIssuesFor(g, d);
    // v0.23.1 short only of the rest before their ticket home (booked too early for the day as it now runs): the ticket
    // moves to after the rest, nobody comes off the flight for it (bot seed 2, DK785: a 7-minute delay sub-chartered it).
    if (bad.some((b) => b.issue.code === 'rest') && earlyHome(g, d, bad)) {
      d = g.duties[dutyId];
      bad = d && !d.done ? crewIssuesFor(g, d) : [];
    }
    // v0.5.2: nobody to swap, but the crew are only short of rest (a late finish the day before): the duty
    // reports when their rest ends (its legs move up to REST_SLIP later) rather than flying uncovered.
    if (bad.length && slipForRest(g, d, bad.map((b) => b.crewId))) {
      d = g.duties[dutyId];
      bad = d && !d.done ? crewIssuesFor(g, d) : [];
    }
    if (d && bad.length) {
      const p = g.pairings[d.pairingId];
      const q = openDuties(g, p)[0] === d ? p : splitPairing(g, p, d.report) ?? p;
      for (const b of bad) releaseCrew(g, q, b.crewId, b.issue.text);
      if (q !== p) setFlightsCrew(g, p);
      fillAll(g, [q], emptyResult(), new Set(bad.map((b) => b.crewId)));
      setFlightsCrew(g, q);
      recheckPairing(g, q);
    }
    short = g.pairings[d.pairingId]?.slots.filter((s) => !s.crewId && !s.above).length ?? 0;
    // v0.9 crew out of hours (UPDATE-0.9.md §T.2): an empty seat remembers who reached which limit until refilled.
    const q = g.pairings[d.pairingId];
    if (q && short) {
      for (const b of found) if (!q.slots.some((x) => x.crewId === b.crewId)) markOoh(g, q, b.crewId, b.issue);
    }
  }
  const off = found.filter((b) => !(d && g.pairings[d.pairingId]?.slots.some((s) => s.crewId === b.crewId)));
  // v0.9 round 4 (§T): taken off for a legal limit is crew out of hours (its own kind, icon and pause), not a shortage.
  const hours = off.some((b) => infoOf(g, b.crewId, b.issue) !== null);
  // Alarm self-check: a seat left empty pauses (and carries its card) only when the check confirms it: the people taken
  // off judged on their own, the duty re-measured, the planner's fix tried in a dry run.
  const fid0 = (d ?? g.duties[dutyId])?.flightIds[0];
  const f0 = fid0 ? g.flights[fid0] : undefined;
  let checked: string[] | undefined;
  let alarm = short > 0;
  if (short && f0) {
    const v = confirmAlarm(g, 'takenOff', f0, `${off.length === 1 ? 'Crew member' : `${off.length} crew`} taken off ${f0.no}`, off.map((b) => ({ crewId: b.crewId, code: b.issue.code })), { fix: false });
    if (v.confirmed) checked = v.evidence;
    else alarm = false;
  }
  if (off.length) {
    const fid = (d ?? g.duties[dutyId])?.flightIds[0];
    const f = fid ? g.flights[fid] : undefined;
    const what = f ? `${f.no} ${f.from}–${f.to} ${fmtDateTime(f.std)}` : 'the duty';
    const red = !!f && alarm && hours && f.std - g.now <= BAL.crewControl.redH * 60;
    pushMessage(g, {
      tone: short ? 'warn' : 'info', cat: 'crew', ...(red ? { topic: 'crewHours' as const } : {}),
      // The ladder's own red message carries the alarm; this one chimes as routine news.
      cue: 'message',
      title: `${off.length === 1 ? 'Crew member' : `${off.length} crew`} taken off ${f?.no ?? 'a duty'}`,
      body: `${off.map((b) => crewName(g.crew[b.crewId])).join(', ')}: ${off[0].issue.text}. ${short ? `No legal replacement for ${short} seat${short > 1 ? 's' : ''} on ${what} yet.` : `Replaced on ${what}.`}`,
      ref: f ? { kind: 'flight', id: f.id } : undefined,
      ...(alarm && f ? { problem: { kind: hours ? 'crewHours' as const : 'crewShort' as const, ref: { kind: 'flight' as const, id: f.id } }, hurt: { money: 0, pax: f.pax ?? 0, delayMin: 0, level: (f.pax ?? 0) >= BAL.crewControl.hurtLowPax ? 'high' as const : 'low' as const } } : {}),
      ...(checked ? { checked } : {}),
    });
  }
  if (alarm) requestPause(hours ? 'crewHours' : 'crewShortage');
  touchCrew(g);
  return !d || (!short && !crewIssuesFor(g, d).length);
}

// ---------- auto-roster ----------

const copySeg = (x: Seg): Seg => mkSeg({
  kind: x.kind, start: x.start, end: x.end, fdp: x.fdp, maxFdp: x.maxFdp, block: x.block, sectors: x.sectors, aug: x.aug,
  disruptive: x.disruptive, rest: x.rest, at: x.at, from: x.from, dutyId: x.dutyId, fresh: false, home: x.home && { ...x.home }, out: x.out && { ...x.out },
});

/** Cheap pre-check: a planned seg overlaps [from, to) or its rest runs past `from` (certainly illegal). */
function busyAt(segs: Seg[], from: Minute, to: Minute): boolean {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (segs[m].start < to) lo = m + 1;
    else hi = m;
  }
  for (let k = lo - 1; k >= 0 && k >= lo - 4; k--) {
    const s = segs[k];
    if (s.kind === 'log') break;
    // v0.7.3 home standby is there to be used: the legality check reads it (a call-out, or replaced by the duty).
    if (s.kind === 'sby') continue;
    if (s.end + s.rest > from) return true;
  }
  return false;
}

/** v0.9 crew placed on new work in the current roster run (their future standby is re-fitted at its end). */
const placed = new Set<string>();

/** v0.9 the standby a crew plan's work (and its rest) clashes with gives way (crew/standby.ts dropStandby). */
function dropSbyFor(g: GameState, c: CrewMember, plan: CrewPlan): void {
  if (!plan.segs.length || !c.standby) return;
  placed.add(c.id);
  let from = Infinity;
  let until = -Infinity;
  for (const x of plan.segs) {
    from = Math.min(from, x.start);
    until = Math.max(until, x.end + x.rest);
  }
  dropStandby(g, c, from, until);
}

/** Per-run cache of crew timelines (updated as slots are filled; no index churn inside the loop). */
class Ctx {
  segs = new Map<string, Seg[]>();
  crew: CrewMember[];
  /** Position of each crew id in string order (numeric tie-break). */
  rank = new Map<string, number>();
  constructor(readonly g: GameState) {
    this.crew = Object.values(g.crew);
    this.crew.map((c) => c.id).sort().forEach((id, i) => this.rank.set(id, i));
  }
  of(c: CrewMember): Seg[] {
    let s = this.segs.get(c.id);
    if (!s) this.segs.set(c.id, (s = segsOf(this.g, c)));
    return s;
  }
  add(c: CrewMember, segs: Seg[]): void {
    this.segs.set(c.id, mergeSegs(this.of(c), segs.map((x) => copySeg(x))));
  }
  /**
   * v0.23 trips and tour parts each crew member was seated on in this run (the crew index learns them after it): read by
   * planCrew (check.ts otherTrip, tours.ts tourStationFor) beside the index. Was: a span per seat taken, over the whole
   * rotation for a tour, that refused everything else inside it for the rest of the run.
   */
  mine = new Map<string, Pairing[]>();
  /** Seats taken in this run so far (coverRun's "nobody" memo holds only while nothing was). */
  n = 0;
  take(id: string, p: Pairing): void {
    this.n++;
    const l = this.mine.get(id);
    if (l) {
      if (!l.includes(p)) l.push(p);
    } else this.mine.set(id, [p]);
  }
}

/** Distinct days with a duty (planned or flown) in the calendar month of t (UTC month: a planning weight). */
function monthDutyDays(segs: Seg[], t: Minute): number {
  const mk = monthKey(t);
  const days = new Set<number>();
  for (const s of segs) if ((s.kind === 'duty' || s.kind === 'log') && monthKey(s.start) === mk) days.add(Math.floor(s.start / DAY));
  return days.size;
}

/** Crew who flew the aircraft's or contract's previous pairing (crew family bonus). */
function previousCrew(g: GameState, p: Pairing): Set<string> {
  let best: Pairing | null = null;
  for (const q of crewIx(g).byAircraft.get(p.aircraftId ?? '') ?? []) {
    if (q.id === p.id || q.start >= p.start || crewCount(q) === 0) continue;
    if (!best || q.start > best.start) best = q;
  }
  return new Set(best ? best.slots.filter((s) => s.crewId).map((s) => s.crewId!) : []);
}

/** v0.7.2 a captain in an FO seat, augmented pairs' too (the auto-roster's last resort). */
const asFo = (slot: Role, role: Role) => role === 'CPT' && slot === 'FO';

/**
 * v0.25 r2 (crew-awaychain) a crew member already away from base is put last for more work there or elsewhere that
 * keeps them away past the rotation length (Settings › tours of 4–6 weeks, the sets' changes a few days apart: TOUR_STAGGER):
 * the next tour is flown by crew from home and they go home at its change. Their own set's tour, and a seat they hold as a
 * guest for a duty or two, are not counted (the tour's own length is the rotation's). Was: crew at a station took the
 * next period, or a tour elsewhere with a ticket across (player's save: 73 days SCL then NTE). Pure.
 */
export function awayTooLong(g: GameState, c: CrewMember, p: Pairing, segs: Seg[], report: Minute, end: Minute, guest: boolean): boolean {
  if (guest) return false;
  let since: Minute | null = c.loc !== c.base ? c.awaySince ?? g.now : null;
  for (const s of segs) {
    if (s.start >= report) break;
    if (s.kind === 'log' || s.end <= g.now || !s.at) continue;
    if (s.at === c.base) since = null;
    else since ??= s.start;
  }
  if (since === null) return false;
  if (end - since <= g.company.policies.rotationWeeks * 7 * DAY + TOUR_STAGGER * DAY) return false;
  // Their own set's tour (a later part of it).
  return !(p.tour && (crewIx(g).pairingsOf.get(c.id) ?? []).some((q) => q.id !== p.id && q.tour && q.deploymentId === p.deploymentId && q.tour.set === p.tour!.set && q.tour.from === p.tour!.from && !guestOn(q, c.id)));
}

/**
 * v0.25 r2 once on load: tours an older build planned that keep a crew member away past the rotation (awayTooLong, the
 * roster's last resort since round 2) are crewed again from home where someone else takes the seat, and the crew member
 * goes home at the end of their present work. Each tour is tried on a copy first and changed only when every seat of
 * it is filled again (a tour nobody else can take keeps its crew). Tours starting within two days are left as they are.
 * Was: round 2 changed only new assignments (player's save: a cabin crew member 73 days away, SCL then NTE). Returns
 * the crew sent home.
 */
export function repairAwayOnLoad(g: GameState): string[] {
  const out: string[] = [];
  if (!g.company.policies.autoRoster) return out;
  const weeks = g.company.policies.rotationWeeks;
  const over = (h: GameState, p: Pairing): string[] => {
    const ds = openDuties(h, p);
    if (!ds.length) return [];
    const last = ds[ds.length - 1];
    const to = tourSpan(h, p)?.to ?? 0;
    const ids: string[] = [];
    for (const sl of p.slots) {
      const c = sl.crewId && !sl.locked && !sl.guest ? h.crew[sl.crewId] : undefined;
      if (!c || c.loc === c.base) continue;
      const segs = segsOf(h, c).filter((x) => !x.dutyId || h.duties[x.dutyId]?.pairingId !== p.id);
      if (awayTooLong(h, c, p, segs, ds[0].report, Math.max(last.release + homeTravel(last, c.base), to), false)) ids.push(c.id);
    }
    return ids;
  };
  const tours = Object.values(g.pairings)
    .filter((p) => p.status === 'planned' && !!p.tour && !!p.aircraftId && p.start > g.now + 2 * DAY)
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  for (const p0 of tours) {
    if (!over(g, p0).length) continue;
    const apply = (h: GameState): string[] => {
      const p = h.pairings[p0.id];
      if (!p || p.status !== 'planned') return [];
      const ids = over(h, p);
      for (const id of ids) releaseCrew(h, p, id, `Home after ${weeks} weeks away`);
      if (ids.length) autoRosterFill(h, { aircraftIds: [p.aircraftId!] });
      return ids;
    };
    const h = previewCopy(g);
    let ok = false;
    try {
      ok = isolatePauses(() => {
        const ids = apply(h);
        const p = h.pairings[p0.id];
        return ids.length > 0 && !!p && !requiredEmpty(p) && p.slots.every((x) => !x.crewId || !ids.includes(x.crewId));
      });
    } catch {
      ok = false;
    }
    if (!ok) continue;
    out.push(...apply(g));
  }
  if (out.length) touchCrew(g);
  return out;
}

/** Fills a pairing's empty slots with the best-scoring legal crew (DESIGN §5.3 steps 1–4, 6). */
/**
 * v0.9 fix: a plan refused only for days off not published yet that its month can spare (offMovable): the planner may
 * move them (the second choice, after crew who need no change). Every other issue must be acceptable as usual.
 * v0.9 round 3: a published day off too, for short-notice work, when the crew member agrees to swap it (offSwappable):
 * the last choice.
 */
function offFallback(g: GameState, c: CrewMember, plan: CrewPlan, base: Seg[]): boolean {
  if (!plan.issues.some((i) => i.code === 'daysOff')) return false;
  if (!acceptable(g, { ...plan, issues: plan.issues.filter((i) => i.code !== 'daysOff') })) return false;
  if (plan.issues.some((i) => i.code === 'daysOff' && i.level === 'illegal')) return false;
  const work = plan.segs.filter((x) => x.kind !== 'log');
  if (!work.length) return false;
  // v0.9 round 3: a published day off only by agreement (crew control's swap, crew/dayPlan.ts offSwappable).
  if (takesPublishedOff(g, c, work[0].start, work[work.length - 1].end)) return offSwappable(g, c, mergeSegs(base, plan.segs));
  return offMovable(g, c, mergeSegs(base, plan.segs));
}

/**
 * v0.23 what the roster does with a candidate's plan (for the crew-alarm cross-check): seated as planned, or by one of
 * its day-off answers (an unpublished day off moved, a published one swapped by agreement, an automatic buy-back). Pure.
 */
export function wouldSeat(g: GameState, c: CrewMember, plan: CrewPlan): boolean {
  if (acceptable(g, plan)) return true;
  const base = segsOf(g, c);
  return offFallback(g, c, plan, base) || (buyBackMode(g) === 'auto' && !!buyBackFor(g, c, plan, base));
}

/** Time from a trip's last release to home: none at base; away, a night's rest and the ticket. */
// Crew-planning round: the rest the last duty needs (its length, 14 h after an augmented day or across 4+ time zones),
// not a flat 10 h (a 12 h day's ticket home landed on the first morning of the leave).
const homeTravel = (d: Duty, base: string): number => (d.restAt === base ? 0
  : minRest({ dutyMin: d.release - d.report, atHome: false, augmented: d.augment > 0, tzShift: tzDeltaH(base, d.restAt, d.release), extended: !!d.ext }) + dhBlock(d.restAt, base) + 2 * 60);

/** v0.12.1 fillAll's second pass: a far base's reserve seats only (crew/farBase.ts). */
let reservePass = false;
/** Hook (crew/index.ts, staffing): the family has the crew of this role for its reserve too (none short). */
let reserveOk: (g: GameState, family: RatingFamily, role: Role) => boolean = () => true;
export function setReserveOkHook(f: typeof reserveOk): void {
  reserveOk = f;
}

/** v0.19.5 the score each rating beyond the trip's family costs a candidate (more than a standby call-in's bonus). */
const MULTI_RATED = 80;

/** v0.18.2 the score a leave or course inside a tour's period costs a candidate (more than any ticket out). */
const LEAVE_IN_TOUR = 20_000;
/** v0.25 r2 a candidate kept away past the rotation (awayTooLong): after everyone else free, before a leave in the tour. */
const AWAY_OVER = 10_000;

function fillPairing(g: GameState, ctx: Ctx, p: Pairing, res: RosterResult, exclude?: Set<string>): void {
  const duties = openDuties(g, p);
  if (!duties.length) return;
  const first = duties[0];
  const spanTo = duties[duties.length - 1].release;
  // Crew round (Nov 2026): a duty that has reported (held at the gate) is joined at the fresh crew's own check-in for the
  // held departure (timeline.ts joinedAt): the cheap filters read that report too, not the one hours past (a world
  // tour's twelve rested crew were skipped as "still resting" against an 11:00 report at 15:00 and sent home).
  const rep0 = first.report <= g.now ? Math.max(first.report, freshReport(g, p, first)) : first.report;
  const dep = g.flights[first.flightIds[0]]?.from ?? first.restAt;
  const family = typeOf(typeIdOf(g, p)).family;
  const contract = p.contractId ? g.contracts[p.contractId] : undefined;
  const unpleasant = (contract?.effects.morale ?? 0) < 0;
  // v0.8 deportation flights: crew whose morale is under 45 refuse them.
  const refuseBelow = contract?.archetype === 'deportation' ? BAL.v08.deport.refuseBelow : -1;
  const prev = previousCrew(g, p);
  const hadCrew = crewCount(p) > 0;
  // Rotations round: a tour's crew are committed to the whole rotation period (its later duties are not known yet): no
  // leave or course inside it, and no other trip over it (ctx.take). And a seat on a tour goes to crew already at the
  // station whenever one is legal: nobody is flown out for a stint when someone on the spot can fly it.
  const tourTo = tourSpan(g, p)?.to ?? 0;
  promoteSpares(g, p);
  // v0.9 round 4 speed: a trip whose own duties break a cumulative window refuses everyone (no candidate planned).
  if (overForAnyone(g, duties)) return;
  const inP = new Set(p.slots.filter((s) => s.crewId).map((s) => s.crewId!));
  // Seats above the legal minimum after every required one, and only before the trip starts (no one is
  // positioned out to an optional seat on a trip under way).
  // v0.12.1 a far base's reserve seats in a pass of their own, after every required seat of the run (fillAll), and only
  // while the family has the crew for its reserve (reserveOk): the reserve never takes a crew member a flight needs.
  const order = p.slots.map((_, i) => i).filter((i) => !p.slots[i].crewId && (!p.slots[i].above || p.status === 'planned') && !!p.slots[i].reserve === reservePass && (!reservePass || reserveOk(g, family, p.slots[i].role)));
  order.sort((a, b) => Number(!!p.slots[a].above) - Number(!!p.slots[b].above) || SLOT_ORDER.indexOf(p.slots[a].role) - SLOT_ORDER.indexOf(p.slots[b].role) || a - b);
  const plans = new Map<string, CrewPlan>();
  // Slot-independent part of the score, once per pairing (crew in p are skipped below).
  const fitRoles = new Set<Role>();
  for (const r of SLOT_ORDER) for (const i of order) if (canFill(p.slots[i].role, r)) fitRoles.add(r);
  const price = new Map<string, number>();
  const pool: { c: CrewMember; score: number; rank: number }[] = [];
  const drops = droppingAt(g, family);
  for (const c of ctx.crew) {
    if (!fitRoles.has(c.role) || !c.ratings.includes(family) || inP.has(c.id) || exclude?.has(c.id) || c.morale < refuseBelow || goingOff(drops, c, p.end)) continue;
    // v0.9 round 3 speed: crew planCrew would refuse at once (on leave, sick, in training or joining during the trip;
    // still resting at its report) are not planned at all: they were refused anyway, one full timeline check each.
    // Debug round (26 Oct 2026): until they are home again (a trip ending away: its rest and the ticket home), so leave
    // never starts on the deadhead home (seed 1: eighteen crew flew home on the first morning of their annual leave).
    const back = spanTo + homeTravel(duties[duties.length - 1], c.base);
    if (c.restUntil > rep0 || c.blocks?.some((b) => b.from < back && b.to > rep0)) continue;
    // Rotations round: a leave or course later in the tour's period (after the duties known so far) counts against the
    // candidate (someone free for the whole rotation is preferred), but does not rule them out: better a swap in the
    // last week than an empty seat now.
    const later = tourTo > back && c.blocks?.some((b) => b.from < tourTo && b.to > back);
    // v0.5.2: crew still at the departure airport with a ticket home around this trip stay on instead
    // (planCrew drops that ticket): the pilots of a trip fly its trailing ferry.
    const all = ctx.of(c);
    const segs = p.tour ? all : withoutTickets(all, droppableHome(g, c, all, dep, first.report, spanTo));
    if (busyAt(segs, rep0, first.release)) continue;
    const loc = locAt(c, segs, first.report);
    let tp = price.get(loc);
    if (tp === undefined) price.set(loc, (tp = ticketPrice(loc, dep)));
    // v0.9 fix: flying shared out like a crew-planning department: the fewest duty days in the month first, then the
    // 28-day block (a crew member flying every day while another sits on standby would be noticed).
    let score = -tp - 2 * (block28(segs, first.report) / 60) - 12 * monthDutyDays(segs, first.report);
    // v0.19.5 (BLU2264) crew rated on another family too are kept for it: someone rated on this family alone goes
    // first, as a crewing department protects its scarcer fleet. Before, six A330/340 pursers flew A320 tours while
    // fourteen A320-only pursers sat at home, and an A330 charter eight days out found no purser at all.
    score -= MULTI_RATED * (c.ratings.length - 1);
    if (p.tour && tp) score -= 400;
    // v0.18.2 a leave inside the period: last resort only, below anyone flown out for it (was −300, less than a ticket
    // out: a set's crew already on station took the next period over their leave and went home in the middle of it).
    if (later) score -= LEAVE_IN_TOUR;
    // v0.25 r2 (crew-awaychain) someone it would keep away past the rotation: a last resort (the next tour goes to crew
    // from home; a seat nobody else can fly keeps them on rather than empty). Tours only (counted for every pairing, the
    // bots had more red alarms and cancellations).
    // (A member of another set on the same station covers this part as a guest, inside their own tour: no longer away.)
    const guest = !!p.tour && (crewIx(g).pairingsOf.get(c.id) ?? []).some((q) => q.id !== p.id && !!q.tour && q.deploymentId === p.deploymentId && q.status !== 'done' && q.status !== 'broken' && !guestOn(q, c.id));
    if (p.tour && awayTooLong(g, c, p, segs, first.report, Math.max(back, tourTo), guest)) score -= AWAY_OVER;
    if (prev.has(c.id)) score += 30;
    if (unpleasant) score -= (70 - c.morale) / 2;
    // v0.7.3 short notice: the day's standby crew are called first (crew control's order; no lost day off).
    if (c.standby && standbyFor(g, c, first.report)) score += 60;
    pool.push({ c, score, rank: ctx.rank.get(c.id)! });
  }
  pool.sort((a, b) => b.score - a.score || a.rank - b.rank);
  // Per slot, candidates in score order: the same-role stream merged lazily with the overqualified one (−50).
  // v0.7.2: captains for an FO seat form a third stream, used only once the other two are exhausted.
  // A crew member's plan does not depend on the slot, so one refused is not re-planned for the next slot.
  const refused = new Set<string>();
  const skip = (x: (typeof pool)[number]) => inP.has(x.c.id) || refused.has(x.c.id);
  // v0.9 fix: crew refused only for a day off not published yet (a day trip on it), kept in score order: when nobody
  // else can take the seat, the planner moves that day off within its month instead (no morale: crew never saw it).
  const offOnly: { c: CrewMember; plan: CrewPlan; swap: boolean }[] = [];
  // v0.12.1 crew refused only for day-off rules a buy-back lifts (Settings › Buy back days off: automatically), those
  // already at the departure first (BLU1570: the two pilots sitting in Goma were dropped for a day off and the seats
  // called a shortage). Used after every free option and before anyone needs a ticket out to replace them.
  const autoBuy = buyBackMode(g) === 'auto';
  const buy: { c: CrewMember; plan: CrewPlan; bb: BuyBack; here: boolean }[] = [];
  const f0 = g.flights[first.flightIds[0]];
  const take = (c: CrewMember, plan: CrewPlan, bb?: BuyBack) => {
    inP.add(c.id);
    plans.set(c.id, plan);
    // v0.23 the seat's kind at once (the run's later plans read it: a guest holds this part's duties only).
    const mySeat = p.slots.find((s) => s.crewId === c.id);
    if (mySeat) seatAs(mySeat, plan);
    // Crew round (Nov 2026): a seat filled after the duty reported starts the crew member's own day at the held departure
    // (timeline.ts joinedAt judged the plan so; the seat records it for the gate, the log and the live day).
    if (first.report <= g.now) {
      const seat = p.slots.find((s) => s.crewId === c.id);
      if (seat) seat.from = freshReport(g, p, first);
    }
    callIfOnStandby(g, c.id, openDuties(g, p)[0]?.report);
    dropSbyFor(g, c, plan);
    // v0.9 a tour's duties on planned days off: the planner moves them to the tour's free days (no morale).
    // v0.12.1 the pay waits on the seat until the crew member reports (undone if they come off first).
    if (bb) applyBuyBack(g, c, plan.segs, bb, f0?.no ?? 'a trip', f0 ? { kind: 'flight', id: f0.id } : undefined, false, p.slots.find((s) => s.crewId === c.id));
    else if (plan.issues.some((i) => i.code === 'daysOff')) takeOffDays(g, c, plan.segs, true);
    lateChange(g, c.id, nextReport(g, p));
    if (plan.drop) ctx.segs.set(c.id, ctx.of(c).filter((x) => !x.ticketId || !plan.drop!.includes(x.ticketId)));
    ctx.add(c, plan.segs);
    ctx.take(c.id, p);
    res.assigned++;
  };
  for (const si of order) {
    const slot = p.slots[si];
    const role = slot.role;
    const fitsRole = (y: CrewMember) => !inP.has(y.id) && (y.role === role || (canFill(role, y.role) && !asFo(role, y.role)));
    let i = 0;
    let j = 0;
    let k = 0;
    for (;;) {
      while (i < pool.length && (pool[i].c.role !== role || skip(pool[i]))) i++;
      while (j < pool.length && (pool[j].c.role === role || asFo(role, pool[j].c.role) || !canFill(role, pool[j].c.role) || skip(pool[j]))) j++;
      let x;
      if (i >= pool.length && j >= pool.length) {
        while (k < pool.length && (!asFo(role, pool[k].c.role) || skip(pool[k]))) k++;
        if (k >= pool.length) break;
        x = pool[k++];
      } else if (j >= pool.length) x = pool[i++];
      else if (i >= pool.length) x = pool[j++];
      else {
        const a = pool[i];
        const o = pool[j];
        const so = o.score - 50;
        if (a.score > so || (a.score === so && a.rank < o.rank)) x = pool[i++];
        else x = pool[j++];
      }
      const c = x.c;
      const plan = planCrew(g, c, p, ctx.of(c), false, BAL.rosterSlack, undefined, undefined, ctx.mine.get(c.id));
      if (!acceptable(g, plan)) {
        refused.add(c.id);
        if (offFallback(g, c, plan, ctx.of(c))) {
          const work = plan.segs.filter((y) => y.kind !== 'log');
          offOnly.push({ c, plan, swap: takesPublishedOff(g, c, work[0].start, work[work.length - 1].end) });
        } else if (autoBuy) {
          const bb = buyBackFor(g, c, plan, ctx.of(c));
          if (bb) buy.push({ c, plan, bb, here: !plan.out });
        }
        continue;
      }
      // v0.12.1 someone who must be flown out loses to a crew member already there whose day off can be bought.
      const here = plan.out ? buy.find((y) => y.here && fitsRole(y.c)) : undefined;
      if (here) {
        slot.crewId = here.c.id;
        delete slot.ooh;
        take(here.c, here.plan, here.bb);
        break;
      }
      slot.crewId = c.id;
      delete slot.ooh;
      take(c, plan);
      break;
    }
    if (slot.crewId) continue;
    // An unpublished day off moved (the crew never saw it) before a published one swapped by agreement (morale −3).
    const fits = (y: (typeof offOnly)[number]) => !inP.has(y.c.id) && (y.c.role === role || (canFill(role, y.c.role) && !asFo(role, y.c.role)));
    const alt = offOnly.find((y) => !y.swap && fits(y)) ?? offOnly.find(fits);
    if (alt) {
      slot.crewId = alt.c.id;
      delete slot.ooh;
      take(alt.c, alt.plan);
      continue;
    }
    // v0.12.1 then a day off bought back: crew at the departure first, then the cheapest.
    const bought = buy.filter((y) => fitsRole(y.c)).sort((a, b) => Number(b.here) - Number(a.here) || a.bb.cost - b.bb.cost)[0];
    if (!bought) continue;
    slot.crewId = bought.c.id;
    delete slot.ooh;
    take(bought.c, bought.plan, bought.bb);
  }
  if (!plans.size) return;
  buyTickets(g, p, plans, res);
  for (const s of p.slots) if (s.crewId && plans.has(s.crewId)) delete s.left;
  // The run's timelines learn the tickets home just bought, so a later trip from there can drop them (droppableHome).
  const lastD = duties[duties.length - 1];
  for (const [id, plan] of plans) {
    const h = plan.home;
    if (!h) continue;
    const f = h.rideId ? g.flights[h.rideId] : lastD.deadheadIds.map((x) => g.flights[x]).find((x) => x && x.from === h.from && x.to === h.to && x.std === h.std && x.crewIds.includes(id));
    if (!f) continue;
    for (const x of ctx.segs.get(id) ?? []) {
      if (x.kind === 'pos' && !x.ticketId && x.from === h.from && x.at === h.to && x.end === h.sta) x.ticketId = f.id;
      else if (x.kind === 'duty' && x.home && !x.home.id && x.home.from === h.from && x.home.std === h.std && x.at === h.to) x.home.id = f.id;
    }
  }
  setFlightsCrew(g, p);
  if (!hadCrew) for (const d of duties) queueDuty(g, d);
  let level: Legality = 'legal';
  for (const d of duties) level = worst(level, d.legality);
  for (const plan of plans.values()) level = worst(level, levelOf(plan.issues.filter((i) => i.code !== 'fdp')));
  p.legality = hadCrew ? worst(level, p.legality) : level;
  if (!hadCrew) delete p.illegalFrom;
}

/**
 * v0.6 on-board spare: a required seat left empty (sickness, removal, resignation) is taken by a crew member on an
 * optional seat above the minimum who can fill the role: no ticket, no positioning. Their optional seat stays empty.
 */
export function promoteSpares(g: GameState, p: Pairing): number {
  let n = 0;
  for (const s of p.slots) {
    if (s.crewId || s.above || s.extra) continue;
    const spare = p.slots.find((x) => x.above && x.crewId && g.crew[x.crewId] && canFill(s.role, g.crew[x.crewId].role));
    if (!spare) continue;
    s.crewId = spare.crewId;
    if (spare.locked) s.locked = true;
    if (spare.guest) s.guest = true;
    else delete s.guest;
    delete spare.guest;
    // v0.12.1 (review) a day-off buy-back still to be paid moves with the spare to the required seat.
    if (spare.buyBack) s.buyBack = spare.buyBack;
    delete spare.buyBack;
    spare.crewId = null;
    delete spare.locked;
    n++;
  }
  if (n) {
    g.stats.sparesCovered = (g.stats.sparesCovered ?? 0) + n;
    touchCrew(g);
  }
  return n;
}

/**
 * v0.6 at the gate (a duty's first leg): crew on optional seats above the minimum who are not at the departure
 * airport or are over a limit stay behind; their seat goes empty and never holds the departure. True when anyone
 * was taken off.
 */
export function dropStraySpares(g: GameState, f: Flight): boolean {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d && d.flightIds[0] === f.id ? g.pairings[d.pairingId] : undefined;
  if (!d || !p || !p.slots.some((s) => s.above && s.crewId)) return false;
  const bad = new Set(crewIssuesFor(g, d).map((x) => x.crewId));
  let n = 0;
  for (const s of [...p.slots]) {
    // (Bug 1108b: a reserve does not board; it stays at the station on standby.)
    if (!s.above || !s.crewId || standsBy(g, p, d, s.crewId)) continue;
    const c = g.crew[s.crewId];
    if (c && c.loc === f.from && !bad.has(c.id)) continue;
    releaseCrew(g, p, s.crewId, 'Spare seat: not at the departure or over a limit');
    n++;
  }
  if (n) setFlightsCrew(g, p);
  return n > 0;
}

/** Flights of pairings with an empty required seat (still to fly, std in [from, to)). */
function uncoveredOf(g: GameState, ps: Pairing[], from: Minute, to: Minute): string[] {
  const out: string[] = [];
  for (const p of ps) {
    if (!g.pairings[p.id] || !requiredEmpty(p)) continue;
    for (const d of openDuties(g, p)) for (const fid of d.flightIds) {
      const f = g.flights[fid];
      if (f && f.status === 'scheduled' && f.std >= from && f.std < to) out.push(fid);
    }
  }
  return out;
}

let shortHook: ((g: GameState) => void) | null = null;
/** v0.7.1: crew/control.ts registers the warning ladder (amber ≤ 48 h message, red ≤ 12 h + pause). */
export function setShortHook(f: (g: GameState) => void): void {
  shortHook = f;
}

/** v0.29.1 shortage warnings held while a change is worked through (holdShortWarnings): per game, the uncovered ids. */
const warnHeld = new WeakMap<GameState, { ids: string[]; pending: boolean }>();

/**
 * v0.29.1 (player's KQ2020, Nairobi) runs `fn` (the roster's answer to a change: every aircraft's re-plan) with the
 * shortage ladder held to its end. A delay ran a cabin crew's rest short before their next duty; the re-plan of the
 * crew's other trip, run first, ended in an auto-roster whose ladder rang "KQ2020: crew out of hours" before KQ2020's own
 * re-plan, a moment later, gave the duty to the set's fresh crew. The ladder runs once at the end, on the settled plan.
 * Nested runs join the outer one.
 */
export function holdShortWarnings<T>(g: GameState, fn: () => T): T {
  if (warnHeld.has(g)) return fn();
  const held = { ids: [] as string[], pending: false };
  warnHeld.set(g, held);
  let ok = false;
  try {
    const r = fn();
    ok = true;
    return r;
  } finally {
    warnHeld.delete(g);
    if (ok && held.pending) warnShort(g, [...new Set(held.ids)]);
  }
}

/**
 * Uncovered flights departing within 48 h: the v0.7.1 ladder (escalateShortages) marks and messages them; without
 * it (tests of the roster alone) the old one message per batch and a crewShortage pause.
 */
function warnShort(g: GameState, ids: string[]): void {
  const held = warnHeld.get(g);
  if (held) {
    held.ids.push(...ids);
    held.pending = true;
    return;
  }
  if (shortHook) return shortHook(g);
  const soon = ids.filter((id) => {
    const f = g.flights[id];
    return !!f && !f.crewAlert && !f.crewWarned && f.std < g.now + 2 * DAY;
  });
  if (!soon.length) return;
  for (const id of soon) g.flights[id].crewAlert = 'amber';
  const fl = soon.map((id) => g.flights[id]).sort((a, b) => a.std - b.std);
  const f = fl[0];
  pushMessage(g, {
    tone: 'warn', cat: 'crew',
    title: fl.length === 1 ? `No crew for ${f.no}` : `No crew for ${fl.length} flights`,
    body: `${f.no} ${f.from}–${f.to} departs ${fmtDateTime(f.std)}${fl.length > 1 ? ` (and ${fl.length - 1} more)` : ''}. Hire, deadhead or allow tight duties.`,
    ref: { kind: 'flight', id: f.id },
  });
  requestPause('crewShortage');
}

export function fillAll(g: GameState, ps: Pairing[], res: RosterResult, exclude?: Set<string>): void {
  if (!ps.length) return;
  crewIx(g);
  const ctx = new Ctx(g);
  placed.clear();
  const before = res.assigned;
  const seen: Pairing[] = [];
  for (const p of ps) {
    if (!g.pairings[p.id]) continue;
    fillPairing(g, ctx, p, res, exclude);
    seen.push(p);
    // v0.5.2: a tour seat nobody can take from its first duty (a sickness, a crew just off another tour) is
    // filled from the first later duty someone can: the tour is split there, so only the gap goes uncovered.
    const parts: Pairing[] = [p];
    let q: Pairing | null = p;
    for (let n = 0; q && n < 3; n++) {
      q = q.tour ? splitTourGap(g, ctx, q, exclude) : null;
      if (q) {
        fillPairing(g, ctx, q, res, exclude);
        seen.push(q);
        parts.push(q);
      }
    }
    // v0.23 crew planned person by person: a seat still empty is covered run by run by whoever is free for those duties.
    for (const part of parts) {
      let cur: Pairing | null = part;
      // (A part the split above made shorter is tried again as it now stands: someone free for its duties alone.)
      if (parts.length > 1 && part !== parts[parts.length - 1] && g.pairings[part.id] && requiredEmpty(part)) fillPairing(g, ctx, part, res, exclude);
      for (let n = 0; cur && n < COVER_PASSES && g.pairings[cur.id] && requiredEmpty(cur); n++) {
        const r = coverRun(g, ctx, cur, exclude);
        if (!r) break;
        fillPairing(g, ctx, r.run, res, exclude);
        if (r.run !== part) seen.push(r.run);
        cur = r.rest;
        if (cur) {
          fillPairing(g, ctx, cur, res, exclude);
          seen.push(cur);
        }
      }
    }
  }
  // v0.12.1 then the far bases' reserve seats (crew/farBase.ts).
  const open = seen.filter((p) => g.pairings[p.id] && p.status === 'planned' && p.slots.some((s) => s.reserve && !s.crewId));
  if (open.length) {
    reservePass = true;
    try {
      for (const p of open) if (g.pairings[p.id]) fillPairing(g, ctx, p, res, exclude);
    } finally {
      reservePass = false;
    }
  }
  // v0.9 round 4 speed: the seats filled are the run's own change to the index (splits and spares bump it themselves).
  if (res.assigned !== before) touchCrew(g);
  if (placed.size) {
    fitStandby(g, [...placed]);
    placed.clear();
  }
}

/**
 * v0.9 round 4 fix r2 speed: splitTourGap's probe for "the tour from duty k on" is the same object each time it is
 * asked in a step (planCrew's memo keys on the pairing's identity), so a tour nobody can crew, re-rostered at every
 * ladder tick and every Crew Control look, costs its probes once per state revision instead of every time (a
 * shortage-heavy game spent minutes in them). The slots are the live pairing's; the duties and start fix the probe.
 */
const probes = new WeakMap<Pairing, Map<string, Pairing>>();
function probeOf(p: Pairing, duties: Duty[], start: Minute): Pairing {
  let m = probes.get(p);
  if (!m) probes.set(p, (m = new Map()));
  const key = duties.map((x) => x.id).join(',');
  let probe = m.get(key);
  if (!probe) {
    if (m.size >= 64) m.clear();
    m.set(key, (probe = { ...p, dutyIds: duties.map((x) => x.id), start }));
  }
  probe.slots = p.slots;
  return probe;
}

/**
 * A tour with an empty seat: the first later duty (after the first open one) from which a legal crew member
 * could take that seat for the rest of the tour; the tour is split there and the later part returned (null:
 * no seat open, or nobody fits any later part).
 */
function splitTourGap(g: GameState, ctx: Ctx, p: Pairing, exclude?: Set<string>): Pairing | null {
  const open = openDuties(g, p);
  const roles = [...new Set(p.slots.filter((s) => !s.crewId && !s.above).map((s) => s.role))];
  if (!roles.length || open.length < 2) return null;
  const family = typeOf(typeIdOf(g, p)).family;
  const inP = new Set(p.slots.filter((s) => s.crewId).map((s) => s.crewId!));
  const end = open[open.length - 1].release;
  const drops = droppingAt(g, family);
  const pool = ctx.crew.filter((c) => !inP.has(c.id) && !exclude?.has(c.id) && c.ratings.includes(family) && roles.some((r) => canFill(r, c.role)) && !goingOff(drops, c, p.end));
  const horizon = rosterHorizon(g);
  for (let k = 1; k < open.length; k++) {
    const d = open[k];
    if (d.report > horizon) return null;
    // v0.9 round 4 speed: a later part that breaks a cumulative window on its own refuses everyone.
    if (overForAnyone(g, open.slice(k))) continue;
    const probe = probeOf(p, open.slice(k), d.report);
    for (const c of pool) {
      // v0.9 round 3 speed: as in fillPairing, crew planCrew refuses at once are not planned.
      if (c.restUntil > d.report || c.blocks?.some((b) => b.from < end && b.to > d.report)) continue;
      if (busyAt(ctx.of(c), d.report, d.release)) continue;
      if (acceptable(g, planCrew(g, c, probe, ctx.of(c), false, BAL.rosterSlack, undefined, undefined, ctx.mine.get(c.id)))) return splitPairing(g, p, d.report);
    }
  }
  return null;
}

/** v0.23 the most duties one cover run holds (a guest for a few days; a longer gap is covered run by run). */
const COVER_RUN = 5;
/** v0.23 cover runs per part in one roster pass. */
const COVER_PASSES = 8;

/**
 * v0.23 crew planned person by person ("they should fill whatever needs to be filled"). A part (a tour part, or a trip
 * of several days) with a required seat nobody can take for all of it: inside the cover window (check.ts COVER_AHEAD),
 * the first duty someone can fly, and the duties after it while someone can fly all of them (COVER_RUN at most), are
 * split off as a part of their own. The caller fills that run (a guest on a tour: this run's duties, then back to their
 * own place) and comes back for the rest. So a seat stays empty only on a duty nobody legal is free for.
 * `run`: the part to fill; `rest`: what follows it (null: nothing). Null: no seat open, or nobody for any duty in the window.
 */
function coverRun(g: GameState, ctx: Ctx, p: Pairing, exclude?: Set<string>): { run: Pairing; rest: Pairing | null } | null {
  const open = openDuties(g, p);
  const roles = [...new Set(p.slots.filter((s) => !s.crewId && !s.above).map((s) => s.role))];
  if (!roles.length || open.length < 2) return null;
  // A world tour is sold with one crew travelling round with the aircraft (a held job): never cut into runs.
  if (heldJobOf(g, p)) return null;
  // Speed: a part nobody could cover is not searched again in the same minute while nothing changed (the shortage
  // ladder and Crew Control ask again and again; a search that finds nobody changes nothing).
  const rev = `${crewRev(g)}:${flightsRev(g)}:${g.now}:${open.length}:${ctx.n}`;
  if (noCover.get(p) === rev) return null;
  const none = (): null => {
    if (!exclude?.size) noCover.set(p, rev);
    return null;
  };
  const family = typeOf(typeIdOf(g, p)).family;
  const inP = new Set(p.slots.filter((s) => s.crewId).map((s) => s.crewId!));
  const until = g.now + COVER_AHEAD;
  const drops = droppingAt(g, family);
  const pool = ctx.crew.filter((c) => !inP.has(c.id) && !exclude?.has(c.id) && c.ratings.includes(family) && roles.some((r) => canFill(r, c.role)) && !goingOff(drops, c, p.end));
  if (!pool.length) return none();
  /** Who of `from` can fly duties [k, m) as a part of their own (a guest on a tour when duties follow it). */
  const can = (from: CrewMember[], k: number, m: number): CrewMember[] => {
    const ds = open.slice(k, m);
    if (overForAnyone(g, ds)) return [];
    const probe = probeOf(p, ds, ds[0].report);
    const lastD = ds[ds.length - 1];
    const guest = !!p.tour && m < open.length;
    return from.filter((c) => {
      if (c.restUntil > ds[0].report || c.blocks?.some((b) => b.from < lastD.release && b.to > ds[0].report)) return false;
      if (busyAt(ctx.of(c), ds[0].report, ds[0].release)) return false;
      return acceptable(g, planCrew(g, c, probe, ctx.of(c), false, BAL.rosterSlack, undefined, undefined, ctx.mine.get(c.id), guest));
    });
  };
  for (let k = 0; k < open.length; k++) {
    if (open[k].report > until) return none();
    const who = can(pool, k, k + 1);
    if (!who.length) continue;
    // Per open role with someone for duty k: the longest run one person can fly; the run is the shortest of them, so
    // every seat that can be filled on duty k is.
    let len = Infinity;
    for (const r of roles) {
      let set = who.filter((c) => canFill(r, c.role));
      if (!set.length) continue;
      let n = 1;
      while (n < COVER_RUN && k + n < open.length && open[k + n].report <= until) {
        const next = can(set, k, k + n + 1);
        if (!next.length) break;
        set = next;
        n++;
      }
      len = Math.min(len, n);
    }
    if (len === Infinity) continue;
    // The whole part: the fill before this already had it.
    if (k === 0 && len >= open.length) return null;
    const run = k > 0 ? splitPairing(g, p, open[k].report) : p;
    if (!run) return null;
    const rest = k + len < open.length ? splitPairing(g, run, open[k + len].report) : null;
    return { run, rest };
  }
  return none();
}
/** v0.23 parts coverRun found nobody for, by the state they were searched in (runtime only). */
const noCover = new WeakMap<Pairing, string>();

/**
 * Greedy auto-roster: rebuild open pairings of the aircraft, then fill every open slot of pairings starting in
 * [from, to) (default: now → roster horizon; a tour is filled as a whole) with the best-scoring legal crew
 * member; tickets position crew (one per group).
 */
export function autoRoster(g: GameState, opts: AutoRosterOpts = {}): RosterResult {
  autoRosterPlan(g, opts);
  return autoRosterFill(g, opts);
}

type AutoRosterOpts = { from?: Minute; to?: Minute; aircraftIds?: string[] };

/** v0.25 (perf) autoRoster's first half (a midnight phase of its own): the aircraft's open pairings rebuilt. */
export function autoRosterPlan(g: GameState, opts: AutoRosterOpts = {}): void {
  const from = Math.max(opts.from ?? g.now, g.now);
  for (const id of opts.aircraftIds ?? Object.keys(g.fleet)) planAircraft(g, id, from);
}

/** v0.25 (perf) autoRoster's second half: the open slots filled (right after autoRosterPlan, nothing in between). */
export function autoRosterFill(g: GameState, opts: AutoRosterOpts = {}): RosterResult {
  const res = emptyResult();
  const from = Math.max(opts.from ?? g.now, g.now);
  const to = opts.to ?? rosterHorizon(g);
  const acs = opts.aircraftIds ?? Object.keys(g.fleet);
  const sel = new Set(acs);
  const open = Object.values(g.pairings)
    .filter((p) => p.aircraftId && sel.has(p.aircraftId) && (p.status === 'planned' || p.status === 'active') && p.start < to && p.end > from && (requiredEmpty(p) || (p.status === 'planned' && aboveEmpty(p))))
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  fillAll(g, open, res);
  res.uncovered = uncoveredOf(g, open, from, to);
  warnShort(g, res.uncovered);
  return res;
}

// ---------- change sync ----------

const inHorizon = (g: GameState, t: Minute) => t < rosterHorizon(g);

/**
 * Cheap re-sync after another module changed an aircraft's flights from t (retime, cancel, removal, reassign,
 * sub-charter); called from crew's settle hook. Drops foreign flights from duties, re-measures changed duties
 * (ev++, re-queued), re-checks crew; illegal or uncovered work inside the roster horizon goes through rerosterFrom.
 */
/**
 * v0.16.1 a duty whose legs changed since the roster last formed it (moved, cancelled, re-assigned): its report, day and
 * legality are the old ones until onFlightsChanged re-cuts it this settle. Pure.
 */
export function dutyStale(g: GameState, d: Duty | undefined): boolean {
  if (!d || d.done) return false;
  const p = g.pairings[d.pairingId];
  let ev = 0;
  for (const fid of d.flightIds) {
    const f = g.flights[fid];
    if (!f || f.status === 'cancelled' || (p?.aircraftId && f.aircraftId !== p.aircraftId)) return true;
    ev += f.ev;
  }
  return ev !== d.flightsEv;
}

export function onFlightsChanged(g: GameState, aircraftId: string, t: Minute): void {
  holdShortWarnings(g, () => flightsChanged(g, aircraftId, t));
}

function flightsChanged(g: GameState, aircraftId: string, t: Minute): void {
  let reroster = false;
  let changed = false;
  const later: [Pairing, Set<string>][] = [];
  const loose = new Set<string>();
  for (const p of [...(crewIx(g).byAircraft.get(aircraftId) ?? [])]) {
    if (p.status === 'done' || p.status === 'broken' || p.end < t - DAY || !g.pairings[p.id]) continue;
    let pChanged = false;
    for (const did of [...p.dutyIds]) {
      const d = g.duties[did];
      if (!d || d.done) continue;
      const keep: string[] = [];
      let ev = 0;
      for (const fid of d.flightIds) {
        const f = g.flights[fid];
        if (f && f.status !== 'cancelled' && f.aircraftId === aircraftId) {
          keep.push(fid);
          ev += f.ev;
        } else if (f && f.dutyId === d.id) {
          f.dutyId = null;
          if (f.status === 'scheduled' || f.status === 'cancelled') f.crewIds = [];
        }
      }
      if (keep.length === d.flightIds.length && ev === d.flightsEv) {
        // v0.12.1 a duty under way that another path already re-synced (the guard after a hold for a rescue crew): its
        // next leg pushed past a night's rest still ends the duty at the last landing (seed 9: EI4023 held at Gatwick
        // for 2.5 days with its crew on duty at the gate, FDP 60 h).
        // Crew round (Nov 2026): and a duty not yet reported whose legs now sit a night apart is cut in two here too (a
        // permit delay moved AMM–EBL 19 h; the daily roster had re-synced the duty before this pass saw the change, so a
        // 28:10 "day" stood till midnight and rang the red out-of-hours alarm: seed 4, AWL119).
        const d2 = d.report <= g.now ? (crewCount(p) > 0 ? splitUnderWay(g, p, d) : null) : splitUnderWay(g, p, d, false, true);
        if (!d2) continue;
        pChanged = true;
        const moved = new Set<string>();
        retimeTickets(g, p, d, moved);
        retimeTickets(g, p, d2, moved);
        if (moved.size) later.push([p, moved]);
        continue;
      }
      pChanged = true;
      // Leftover-breach round: legs no longer flown in the duty's order, or no longer joined airport to airport (a leg
      // retimed ahead of the one before it), make no day of work: before any of them flies the duty goes and the legs
      // are planned afresh. Invariant seed 1: a Heathrow–Innsbruck leg slipped to 21:20 and the return to 15:20; the
      // duty kept both, its first listed leg was not the first flown, and its crew 'flew' out of Innsbruck from
      // Heathrow (the gate checks the crew's place at a duty's first leg).
      const legs = keep.map((id) => g.flights[id]);
      if (legs.length > 1 && legs.every((f) => f.status === 'scheduled') && legs.some((f, i) => i > 0 && (f.std < legs[i - 1].sta || f.from !== legs[i - 1].to))) {
        for (const f of legs) if (f.dutyId === d.id) {
          f.dutyId = null;
          f.crewIds = [];
        }
        detachDuty(g, p, d);
        if (!openDuties(g, p).length) for (const x of p.slots) if (x.crewId) loose.add(x.crewId);
        reroster = true;
        continue;
      }
      if (!keep.length) {
        detachDuty(g, p, d);
        if (!openDuties(g, p).length) for (const x of p.slots) if (x.crewId) loose.add(x.crewId);
        continue;
      }
      d.flightIds = keep;
      const aug0 = d.augment;
      const max0 = d.maxFdp;
      const report0 = d.report;
      const release0 = d.release;
      syncDuty(g, d, p);
      // v0.23.2 a duty moved to other hours takes them from its crew's standby, as new work does: windows not yet
      // begun give way, one running at the new report is a call-out (Sofia, seed 1: a positioning to Budapest brought
      // forward four weeks when another job took the aircraft; its crew flew it at 13:05 from a 09:00-21:00 home
      // standby never called, and were still "standing by at Sofia" in Budapest that evening).
      if ((d.report !== report0 || d.release !== release0) && d.release > g.now && !d.done) {
        for (const x of p.slots) {
          const c = x.crewId ? g.crew[x.crewId] : undefined;
          if (c?.standby?.length) dropStandby(g, c, Math.max(g.now, d.report - 60), d.release);
        }
        // v0.26 (integration, bot seed 1 MLA) ... and so does the standby of crew riding its legs to a later trip: a
        // positioning to Barcelona brought forward two days by a short-notice job kept three riders who were on home
        // standby at Malta for those hours, never called, and still "standing by at Malta" in Barcelona.
        for (const fid of d.flightIds) {
          const f = g.flights[fid];
          if (!f?.riders?.length || f.status !== 'scheduled') continue;
          for (const id of f.riders) {
            const c = g.crew[id];
            if (c?.standby?.length) dropStandby(g, c, Math.max(g.now, f.std - BAL.deadheadCheckIn), f.sta);
          }
        }
      }
      // A leg under way now leaving a night-stop later: the duty ends at the last landing (hotel, then a new duty).
      // v0.14.1 so does a duty not yet reported whose legs moved a night's rest apart (an empty move retimed to the
      // evening before its job): two duties of the trip, the crew at the hotel between.
      const d2 = splitUnderWay(g, p, d) ?? splitUnderWay(g, p, d, false, true);
      // BLU2032 round: a reported day a delay ran over its limit goes on with the relief pilots aboard (syncDuty →
      // augAboard: one note), or with discretion when that covers the overrun, never an out-of-hours alarm and a pause
      // for a day the gate would let go anyway (flights.fdpOver).
      if (p.status === 'active' && d.report <= g.now && crewCount(p) > 0) {
        if (d.augment > aug0) noteAugmentedAboard(g, d, { max: max0, pilots: 2 + aug0 });
        else if (d.legality === 'illegal') coverByDiscretion(g, d);
      }
      if (crewCount(p) > 0) {
        queueDuty(g, d);
        const moved = new Set<string>();
        retimeTickets(g, p, d, moved);
        if (d2) retimeTickets(g, p, d2, moved);
        if (moved.size) later.push([p, moved]);
      }
    }
    if (!pChanged) continue;
    changed = true;
    // The crew's next trips are re-checked too: a later release eats their rest, a dropped leg leaves them elsewhere.
    if (crewCount(p) > 0) later.push([p, new Set(p.slots.filter((x) => x.crewId).map((x) => x.crewId!))]);
    if (!p.dutyIds.length) {
      dissolve(g, p);
      continue;
    }
    for (const id of refreshPairing(g, p)) releaseCrew(g, p, id, 'Seat dropped: smaller complement');
    setFlightsCrew(g, p);
    touchCrew(g);
    if (crewCount(p) > 0 && recheckPairing(g, p).level === 'illegal' && inHorizon(g, p.start)) reroster = true;
    if (requiredEmpty(p) && inHorizon(g, p.start)) reroster = true;
  }
  touchCrew(g);
  for (const [p, ids] of later) recheckLater(g, ids, p);
  // v0.9.1: a trip's last duty gone under way leaves its crew a stand-alone ticket home to re-check.
  if (loose.size) rebookLooseTickets(g, loose);
  // Flights new to this aircraft (or dropped from a duty) still to fly.
  const own = new Set<string>();
  for (const p of crewIx(g).byAircraft.get(aircraftId) ?? []) for (const did of p.dutyIds) for (const fid of g.duties[did]?.flightIds ?? []) own.add(fid);
  const free = flightsOf(g, aircraftId).some((f) => f.status === 'scheduled' && f.aircraftId === aircraftId && f.std >= g.now && !own.has(f.id));
  if (!reroster && !free && !changed) return;
  if (g.company.policies.autoRoster && (reroster || free)) rerosterFrom(g, aircraftId, Math.max(g.now, t));
  else if (free) planAircraft(g, aircraftId, g.now);
}

/**
 * v0.12.1 hourly guard: nobody stays on duty past the duty's limit plus discretion and an hour. A duty under way that
 * still waits for a leg leaving after a night's rest (a hold, a rescue crew) ends at its last landing: the crew go to the
 * hotel, the leg gets a duty of its own (splitUnderWay). The aircraft is re-checked as after any change.
 */
export function splitOverlong(g: GameState): void {
  const acs = new Set<string>();
  for (const d of Object.values(g.duties)) {
    if (d.done || d.report > g.now || g.now <= d.report + d.maxFdp + (d.discretion ?? 0) + 60) continue;
    const p = g.pairings[d.pairingId];
    if (!p?.aircraftId || !crewCount(p)) continue;
    // v0.12.1 (review, CREW-8) forced: a next leg sooner than a night's rest no longer keeps the crew at the gate.
    const d2 = splitUnderWay(g, p, d, true);
    if (!d2) continue;
    const moved = new Set<string>();
    retimeTickets(g, p, d, moved);
    retimeTickets(g, p, d2, moved);
    for (const id of refreshPairing(g, p)) releaseCrew(g, p, id, 'Seat dropped: smaller complement');
    setFlightsCrew(g, p);
    touchCrew(g);
    recheckLater(g, new Set(p.slots.filter((x) => x.crewId).map((x) => x.crewId!)), p);
    acs.add(p.aircraftId);
  }
  if (g.company.policies.autoRoster) for (const ac of acs) rerosterFrom(g, ac, g.now);
}

/**
 * Re-plans an aircraft from t: duties that broke their FDP limit are re-cut (tours and single-duty trips),
 * crew who became illegal are freed, then the auto-roster refills (crew already at the station score best).
 */
/** v0.19 re-rosters running per aircraft: nested ones beyond a few deep are the endless kind and wait. */
const rerostering = new Map<string, number>();

export function rerosterFrom(g: GameState, aircraftId: string, t: Minute): RosterResult {
  // v0.19 a re-ticket that fails on another trip re-rosters that trip's aircraft; two aircraft sharing crew could ask
  // for each other without end (a stack overflow on s0612 with a route). Beyond four nested passes for one aircraft
  // the outer passes finish the work (they re-check every trip of their own anyway).
  const depth = rerostering.get(aircraftId) ?? 0;
  if (depth >= 4) return emptyResult();
  rerostering.set(aircraftId, depth + 1);
  try {
    return holdEarlyHome(g, () => rerosterFrom0(g, aircraftId, t));
  } finally {
    if (depth) rerostering.set(aircraftId, depth);
    else rerostering.delete(aircraftId);
  }
}

function rerosterFrom0(g: GameState, aircraftId: string, t: Minute): RosterResult {
  // v0.9 round 5 speed (§R.19): what each crewed trip's check read, as checked below; after the fill, a trip whose
  // seats, duties and crew timelines are as they were keeps that check (the fill of one seat bumped the revision
  // and had every crewed trip of the aircraft planned again: a sixth of all re-checks). The check's own result is kept
  // with it and written back: a prior-only check in between (fillPairing, splitPairing) rewrites p.legality.
  const checked = new Map<Pairing, { sig: unknown[]; level: Legality; from: Minute | undefined }>();
  for (const p of [...(crewIx(g).byAircraft.get(aircraftId) ?? [])]) {
    if (!g.pairings[p.id] || p.status === 'done' || p.status === 'broken' || p.end < t) continue;
    // v0.14.1 a crewed trip of several duties: a duty not yet reported that a change made illegal (no plan, in-flight
    // rest included, fits it) is re-cut too, not left flagged. Before, only tours and one-duty trips were; a longer trip
    // kept it, as no one crew member was out of hours (the day itself was), until the gate held it (CS-TTL: FRA–AMS
    // plus AMS–VRA after the trip's PUJ–FRA, 17:40 of 12:15, slipped 60 h). The trip is split before it, its later duties
    // keep the crew, and its legs go back to the planner (a ferry crew and the job's crew, partition/slipUnits).
    if (!p.tour && p.dutyIds.length > 1) {
      for (const d of openDuties(g, p)) {
        const at = g.pairings[d.pairingId];
        if (d.legality !== 'illegal' || d.report <= g.now || d.report < t || d.discretion || !at || !g.duties[d.id]) continue;
        // (Its trip now: an earlier split moved it with the later duties.)
        const own = splitPairing(g, at, d.report) ?? at;
        detachDuty(g, own, d);
        if (!own.dutyIds.length) dissolve(g, own);
        else if (!openDuties(g, own).length) rebookLooseTickets(g, new Set(own.slots.filter((x) => x.crewId).map((x) => x.crewId!)));
      }
      if (!g.pairings[p.id]) continue;
      // Every duty left flown: the trip is over (its crew go home as from any trip ending away).
      if (p.status === 'active' && p.dutyIds.every((id) => !g.duties[id] || g.duties[id].done)) p.status = 'done';
      if (p.status === 'done') continue;
    }
    if (p.tour || p.dutyIds.length === 1) {
      for (const d of openDuties(g, p)) {
        if (d.legality === 'illegal' && d.report > g.now && d.report >= t && !d.discretion) detachDuty(g, p, d);
      }
      if (!p.dutyIds.length) {
        dissolve(g, p);
        continue;
      }
      if (!openDuties(g, p).length) continue;
      for (const id of refreshPairing(g, p)) releaseCrew(g, p, id, 'Seat dropped: smaller complement');
    }
    if (crewCount(p) === 0) continue;
    const firstOpen = openDuties(g, p)[0];
    if (!firstOpen) {
      const sig = checkSig(g, p);
      recheckPairing(g, p);
      checked.set(p, { sig, level: p.legality, from: p.illegalFrom });
      continue;
    }
    // Under way (the first open duty has reported): its crew stay on it (the gate check guards that duty).
    const under = firstOpen.report <= g.now;
    if (under && !p.tour && g.flights[firstOpen.flightIds[0]]?.status === 'scheduled') {
      // Reported but not yet off blocks: crew who are not at the departure airport are replaced.
      // v0.14.1 (CREW-3) only those really elsewhere: a location break after the duty (a ticket home from where a
      // re-plan no longer takes them) is tagged with this duty too, and took crew standing at the gate off it (S1027
      // BLU1573: both pilots in Goma, 'At NDJ, not MAN', a red alarm at a closed airport). Those are re-ticketed.
      const dep = g.flights[firstOpen.flightIds[0]]?.from;
      for (const s of [...p.slots]) {
        const c = s.crewId && !s.locked ? g.crew[s.crewId] : undefined;
        if (!c) continue;
        const plan = planCrew(g, c, p, segsOf(g, c, p.id), true);
        if (!plan.issues.some((i) => i.code === 'location' && i.level === 'illegal' && i.dutyId === firstOpen.id)) continue;
        const flying = (crewIx(g).tickets.get(c.id) ?? []).some((t) => t.status === 'scheduled' && t.std <= g.now && t.sta > g.now);
        if (c.loc !== dep || flying) releaseCrew(g, p, c.id, `Not at ${dep} for the departure`);
        else retick(g, p, c);
      }
      setFlightsCrew(g, p);
    }
    // Manual (locked) assignments survive the re-plan; they stay flagged on the pairing.
    // Crew who only need new tickets are re-ticketed rather than replaced. Crew who can't fly a later duty
    // keep the earlier ones: the trip is split there and only the later part is re-crewed.
    // v0.9 round 4 fix r2 (speed, §R.17.7): the full check first (the step's cached plans: recheckSoon, the ladder);
    // only a trip with an illegal crew member needs the prior-only view (a filtered base, never cached), which flags
    // the same crew or, through a loose ticket it leaves out, one the full view rightly clears.
    const sig = checkSig(g, p);
    const full = recheckPairing(g, p);
    const fullFrom = p.illegalFrom;
    const rc = full.illegal.length ? recheckPairing(g, p, true) : full;
    const locked = (id: string) => p.slots.some((s) => s.crewId === id && s.locked);
    // Crew-planning round: a locked crew member (Crew Control's pick, the player's) who is only somewhere else is
    // re-ticketed too: kept on the trip but never left there (bot seed 5: a captain swapped onto a Warsaw tour stayed in
    // Lisbon for 12 days, one red alarm a day and every leg 4–12 h late).
    if (!under) for (const id of rc.illegal) if (locked(id) && g.crew[id]) retick(g, p, g.crew[id]);
    // Rotations round: a tour under way whose crew member is at the station is re-ticketed too, never released for a
    // ticket that only needs moving (the player's Castro: flown out 5 May, "Ticket HAM–LIS clashes with the trip" when the
    // tour grew past his ticket home, replaced and flown home 14 May).
    const station = g.flights[firstOpen.flightIds[0]]?.from ?? firstOpen.restAt;
    const retickable = (id: string) => !under || (!!p.tour && g.crew[id]?.loc === station && (rc.from.get(id) ?? 0) > firstOpen.report);
    let out = rc.illegal.filter((id) => !locked(id) && (!retickable(id) || !(g.crew[id] && retick(g, p, g.crew[id]))));
    // v0.25 short only of the rest before their ticket out: the next departure after it (the first leg waits for it).
    if (out.length && !under) {
      const later = laterOut(g, p, firstOpen, out, rc.issue);
      if (later?.slipped) continue;
      if (later) out = out.filter((id) => !later.kept.has(id));
    }
    // v0.14.1 (merge) a world tour's crew short only of rest before its next duty: the duty waits for them.
    if (out.length && slipTourForRest(g, p, firstOpen, out, rc.issue, under)) continue;
    // Rotations round: a deployment tour's crew member over a limit on one or two duties (rest after a late landing,
    // 60 h in 7 days, the 168 h recovery, a day off due) keeps the tour: those duties go back to the deployment's planner
    // (another set on station takes them, else they fly as a trip from base), instead of the whole seat being flown out
    // from base and the crew member home (the player's save: 12 minutes of rest short replaced four people).
    if (out.length && p.tour && keepTourCrew(g, p, out, rc.issue, under)) {
      recheckPairing(g, p);
      continue;
    }
    const cut = Math.min(...out.map((id) => rc.from.get(id) ?? 0));
    const q = out.length && cut > firstOpen.report && cut < Infinity ? splitPairing(g, p, cut) : null;
    // Round 4 fix r2 (§R.16.6): the days-off floor is one duty's problem (its eve becomes the day off), so that duty
    // alone is split off and re-crewed; the crew keep the rest of the trip. The empty seat says who and why (§T.2).
    const eve = !!q && out.every((id) => rc.from.get(id) === cut && rc.issue.get(id)?.code === 'daysOff');
    if (eve) {
      const next = openDuties(g, q)[1];
      if (next) splitPairing(g, q, next.report);
    }
    // Crew-planning round: a crew member taken off a trip within 4 days of it by a delay or change (rest, the day's
    // length, where they are, a limit) is noted on its first leg: a shortage that follows reads as a late change.
    for (const id of out) {
      const code = rc.issue.get(id)?.code;
      const f0 = g.flights[firstOpen.flightIds[0]];
      if (f0 && firstOpen.report - g.now < 4 * DAY && code && code !== 'daysOff' && code !== 'status') f0.crewLost = { crewId: id, why: 'change', t: g.now };
    }
    for (const id of out) {
      const why = rc.issue.get(id)?.text ?? 'No longer legal for the trip';
      if (q && (rc.from.get(id) ?? 0) >= cut) {
        releaseCrew(g, q, id, why);
        if (eve) markOoh(g, q, id, rc.issue.get(id)!);
      } else if (!under) releaseCrew(g, p, id, why);
    }
    setFlightsCrew(g, p);
    if (q) setFlightsCrew(g, q);
    if (!out.length) checked.set(p, { sig, level: full.level, from: fullFrom });
  }
  // v0.9 round 4 speed: no revision bump of its own (every change above makes one): a re-roster that changes nothing
  // leaves the step's cached plans standing for the re-checks below.
  const res = autoRoster(g, { from: t, aircraftIds: [aircraftId] });
  for (const p of crewIx(g).byAircraft.get(aircraftId) ?? []) {
    if (p.status === 'done' || p.end < t || crewCount(p) === 0) continue;
    const was = checked.get(p);
    if (was && sameSig(was.sig, checkSig(g, p))) {
      p.legality = was.level;
      if (was.from === undefined) delete p.illegalFrom;
      else p.illegalFrom = was.from;
      continue;
    }
    recheckPairing(g, p);
  }
  return res;
}

/**
 * What recheckPairing reads of a crewed trip, in the same minute (a superset; compared value by value, objects by
 * identity): the trip (status, times, base, aircraft and its rest classes, tour, seats and when each joined), each duty
 * (every field dutySegs keys on, each leg's and each ticket's times, status, version and who is aboard), each crew
 * member's state (check.ts crewKey and crewIds, the inputs of planCrew's own memo), their timeline entry without the
 * trip (timeline.ts segsOf: their own work, tickets, log and standby; an untagged list never matches) and their other
 * trips' spans (otherTrip). Taken just before the check, so a change made after it fails the comparison. Pure.
 */
function checkSig(g: GameState, p: Pairing): unknown[] {
  const rest = p.aircraftId ? g.fleet[p.aircraftId]?.rest : undefined;
  const s: unknown[] = [p.status, p.start, p.end, p.base, p.aircraftId, !!p.tour, rest?.fc?.cls, rest?.cc?.cls, p.dutyIds.length, p.slots.length];
  for (const x of p.slots) s.push(x.crewId, x.from, !!x.locked, !!x.above, x.role);
  const crew: CrewMember[] = [];
  for (const x of p.slots) if (x.crewId && g.crew[x.crewId]) crew.push(g.crew[x.crewId]);
  for (const id of p.dutyIds) {
    const d = g.duties[id];
    if (!d) {
      s.push('-');
      continue;
    }
    s.push(d.id, d.done, d.ev, d.flightsEv, d.report, d.release, d.fdp, d.maxFdp, d.discretion, d.legality, d.restAt, d.ext, d.split, d.augment, d.sectors, d.cabinEarly, d.flightIds.length, d.deadheadIds.length);
    for (const fid of d.flightIds) {
      const f = g.flights[fid];
      s.push(f, f?.status, f?.ev, f?.std, f?.sta, f?.from, f?.to);
    }
    for (const fid of d.deadheadIds) {
      const f = g.flights[fid];
      s.push(f, f?.status, f?.ev, f?.std, f?.sta, f?.from, f?.to);
      if (f) for (const c of crew) s.push(aboard(f, c.id));
    }
  }
  for (const c of crew) {
    s.push(c, crewKey(g, c), segsTagOf(segsOf(g, c, p.id)) ?? {});
    for (const v of crewIds(g, c)) s.push(v);
    for (const q of crewIx(g).pairingsOf.get(c.id) ?? []) {
      if (q === p) continue;
      const open = openDuties(g, q);
      s.push(q.id, q.status, q.start, !!q.tour, open.length, open[0]?.report, open[open.length - 1]?.release);
    }
  }
  return s;
}

function sameSig(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Crew a split part no longer seats leave its flights and tickets as well.
setReleaseHook(releaseCrew);
// v0.12.1 (review) a seat a re-measured complement drops gives its day-off buy-back back, unpaid.
setDropBuyBackHook((g, slot) => {
  const c = slot.crewId ? g.crew[slot.crewId] : undefined;
  if (c) undoBuyBack(g, c, slot);
});

// Crewed tours accept a new duty only if every crew member stays legal (0 no, 2 yes, 1 with a day off moved).
// v0.18.2 leave approved over a planned tour (crew/leave.ts): off it, and its seat crewed again.
setOffTourHook((g, crewId, pairingId, why) => {
  const p = g.pairings[pairingId];
  if (!p || !p.slots.some((s) => s.crewId === crewId)) return;
  releaseCrew(g, p, crewId, why);
  fillAll(g, [p], emptyResult(), new Set([crewId]));
  if (g.pairings[p.id]) recheckPairing(g, p);
  touchCrew(g);
});

setCrewOkHook((g, p, d) => {
  const moves: CrewMember[] = [];
  for (const s of p.slots) {
    // (v0.23 a guest's seat never grows with the tour: duties.ts chainDeployment gives the new duty a part of its own.)
    if (!s.crewId || s.guest) continue;
    const c = g.crew[s.crewId];
    if (!c) continue;
    if (otherTrip(g, c, p, d.report, d.release, false)) {
      noteCrewOkWhy(`${c.last} on another trip`);
      return 0;
    }
    // v0.9 round 5: never onto leave, sickness, training or a joining period (a tour that grew onto a crew member's
    // leave was found only by the daily re-check: the seat went red at an outstation with nobody to reach it). A
    // block between two duties of the tour is the re-check's (check.ts statusIssues): the tour splits at the first
    // duty after it and that part is re-crewed; the duties before it fly.
    if (c.blocks?.some((b) => b.from < d.release && b.to > d.report)) {
      noteCrewOkWhy(`${c.last} ${c.blocks.find((b) => b.from < d.release && b.to > d.report)!.why}`);
      return 0;
    }
    // v0.9 never onto a planned day off; a tour moves them to its free days (the planner's own re-plan, no morale).
    // Round 4: the move is made by the take hook, only for the set the chainer picks (a set with no change first).
    if (offDaysHit(c, d.report, d.release).length) {
      if (!p.tour) {
        noteCrewOkWhy(`${c.last} day off`);
        return 0;
      }
      moves.push(c);
    }
    // The tour's own tickets are re-planned around its new ends (retick), so they are left out here.
    const own: Seg[] = [];
    for (const x of openDuties(g, p)) own.push(...dutySegs(g, c, p, x, null, null));
    const base = mergeSegs(segsOf(g, c, p.id), own);
    const fresh = dutySegs(g, c, p, d, null, null, true);
    const segs = mergeSegs(base, fresh);
    const ill = evalSegs({ ...ctxOf(g, c), slack: BAL.rosterSlack }, segs).filter((i) => i.level === 'illegal' && i.code !== 'fdp');
    if (ill.length) {
      noteCrewOkWhy(`${c.last} ${ill.map((i) => i.code).join('+')}`);
      return 0;
    }
    // v0.9 fix: never below a month's 7 days off, and a day off it lands on only moves when its month has room.
    if (monthFloorIssue(g, c, base, fresh)) {
      noteCrewOkWhy(`${c.last} month floor`);
      return 0;
    }
    if (moves.includes(c) && !offMovable(g, c, segs, true)) {
      noteCrewOkWhy(`${c.last} day off not movable`);
      return 0;
    }
  }
  return moves.length ? 1 : 2;
});
setCrewTakeHook((g, p, d) => {
  for (const s of p.slots) {
    const c = s.crewId && !s.guest ? g.crew[s.crewId] : undefined;
    if (!c || !offDaysHit(c, d.report, d.release).length) continue;
    takeOffDays(g, c, dutySegs(g, c, p, d, null, null, true).filter((x) => x.kind === 'duty'), true);
  }
});

// A tour that grew keeps its crew: their tickets are re-planned around the new first/last duty (under way, only
// the tickets home move).
setRetickHook((g, p) => {
  const first = openDuties(g, p)[0];
  if (first && first.report <= g.now) rehome(g, p);
  else {
    for (const s of p.slots) {
      const c = s.crewId ? g.crew[s.crewId] : undefined;
      if (c) retick(g, p, c);
    }
  }
  setFlightsCrew(g, p);
  // v0.9 the tour's new duties ignored its crew's future standby (rules.ts standbyView): fit it again.
  fitStandby(g, p.slots.filter((s) => s.crewId).map((s) => s.crewId!));
});

// A crewed duty may take on the empty legs that follow it when every crew member stays legal with a new ticket home.
setCrewTrailOkHook((g, p, c) => {
  const duties = openDuties(g, p);
  if (!duties.length) return false;
  const last = duties[duties.length - 1];
  let out: Flight | null = null;
  for (const fid of duties[0].deadheadIds) {
    const f = g.flights[fid];
    if (f && f.status !== 'cancelled' && aboard(f, c.id) && f.sta <= duties[0].report) out = f;
  }
  const homeAt = homeOf(g, c, p);
  const home = last.restAt !== homeAt ? planHome(last, homeAt, cabinEarly(g, p) + outExtra(out, duties), 0, c.base) : null;
  const own: Seg[] = [];
  for (const d of duties) own.push(...dutySegs(g, c, p, d, d === duties[0] ? out : null, d === last ? home : null, true));
  return !evalSegs({ ...ctxOf(g, c), slack: BAL.rosterSlack }, mergeSegs(segsOf(g, c, p.id), own)).some((i) => i.level === 'illegal' && i.code !== 'fdp');
});

/** A trip under way whose end moved: the crew's tickets home are re-planned from its new last duty (one per group). */
function rehome(g: GameState, p: Pairing, only?: Set<string>): void {
  const duties = openDuties(g, p);
  if (!duties.length) return;
  const last = duties[duties.length - 1];
  const plans = new Map<string, CrewPlan>();
  for (const s of p.slots) {
    const c = s.crewId && (!only || only.has(s.crewId)) ? g.crew[s.crewId] : undefined;
    if (!c) continue;
    const homeAt = homeOf(g, c, p);
    // Player bot round: a one-day trip's ticket out that joins the day counts in the rest before the ticket home.
    const out = duties[0].deadheadIds.map((id) => g.flights[id]).find((f) => !!f && f.status !== 'cancelled' && aboard(f, c.id) && f.sta <= duties[0].report) ?? null;
    let home: TicketLike | null = last.restAt !== homeAt ? (p.tour && !s.guest ? tourHomePlan(g, p, last, c.base, cabinEarly(g, p)) : planHome(last, homeAt, cabinEarly(g, p) + outExtra(out, duties), 0, c.base)) : null;
    // v0.27.4 a crew change, or the closing team, home together on our own empty leg when one goes.
    const chg = home && p.tour && !s.guest ? changeHome(g, p) : undefined;
    const ride = home && chg !== undefined ? ridesHome(g, last, homeAt, home, cabinEarly(g, p), 1, chg)[0] : undefined;
    if (ride?.rideId && !revenueRide(g.flights[ride.rideId])) home = ride;
    // Rotations round: the ticket home that only moves is re-timed (moveHome), not bought again.
    else if (home && moveHome(g, p, c, home)) continue;
    for (const d of duties) {
      for (const fid of [...d.deadheadIds]) {
        const f = g.flights[fid];
        if (!f || f.status !== 'scheduled' || f.std <= g.now || f.sta <= duties[0].report || !aboard(f, c.id)) continue;
        if (unboard(g, f, c.id)) d.deadheadIds = d.deadheadIds.filter((x) => x !== fid);
      }
    }
    if (home) plans.set(c.id, { level: 'legal', issues: [], out: null, home, segs: [] });
  }
  buyTickets(g, p, plans, emptyResult());
  touchCrew(g);
}

// ---------- disruption APIs ----------

/** v0.7.3 why commander's discretion is not available before report (ORO.FTL.205(f): unforeseen, at or after report). */
export const DISCRETION_BEFORE_REPORT = 'Only after the crew has reported. For a planned day: a fresh crew, a delay or more pilots';

/** v0.9 the FDP the duty was planned at when the crew reported (old saves: report to the last scheduled arrival). */
export function plannedFdpOf(g: GameState, d: Duty): number {
  if (d.plannedFdp !== undefined) return d.plannedFdp;
  const last = g.flights[d.flightIds[d.flightIds.length - 1]];
  return last ? last.sta - d.report : d.fdp;
}

/**
 * v0.9 commander's discretion is never planned (UPDATE-0.9.md §U.3; ORO.FTL.205(f)): offered only once the crew has
 * reported, every seat filled, not used yet, the day legal when they reported (the overrun is unforeseen) and the
 * overrun within what discretion adds. `fdp`: the projected FDP (default the duty's). `addMin`: what it would add. Pure.
 */
export function discretionCheck(g: GameState, dutyId: string, fdp?: number, opts: { cabinOver?: number } = {}): { ok: boolean; why: string; addMin: number } {
  const d = g.duties[dutyId];
  const p = d && g.pairings[d.pairingId];
  if (!d || !p || d.done) return { ok: false, why: 'No duty to extend', addMin: 0 };
  const no = (why: string) => ({ ok: false, why, addMin: 0 });
  if (d.report > g.now) return no(DISCRETION_BEFORE_REPORT);
  if (requiredEmpty(p)) return no("Seats are empty: discretion doesn't crew a flight");
  if (d.discretion) return no('Already used on this duty');
  if (plannedFdpOf(g, d) > d.maxFdp) return no("The day was already too long when they reported: that's planning, not an emergency");
  const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  // v0.9 round 4 (§Y.1 step 2): a hold at the gate that only breaks the cabin crew's rest plan (the pilots are within
  // their limit): the commander extends the cabin crew's day by the hold, within the 2 h / 3 h allowance and never past
  // the CS FTL.1.205(c)(3) cap of their rest class.
  if (opts.cabinOver !== undefined) {
    const over = opts.cabinOver;
    if (over <= 0) return no('The day is within its limit');
    const rest = restOf(g, p.aircraftId ?? null);
    const room = rest.cc ? cabinFdpCap(rest.cc.cls) - (d.cabinEarly ?? 0) - d.fdp : Infinity;
    const full = d.augment > 0 ? DISCRETION.augmented : DISCRETION.basic;
    const add = Math.max(0, Math.min(full, room));
    // Round 4: the refusal names the limit that bites (the rest-class table, when it caps the 2 h / 3 h).
    if (over > add) return no(add ? (add < full ? `Over by ${hm(over)}: the cabin crew's rest class allows only +${hm(add)}` : `Over by ${hm(over)}: more than discretion allows`) : `Over by ${hm(over)}: the cabin crew's rest class allows no longer day`);
    // Round 4: the whole allowance is stored (ORO.FTL.205(f)(1)(i): one increase), so a second hold inside it is still covered.
    return { ok: true, why: '', addMin: add };
  }
  const full = d.augment > 0 ? DISCRETION.augmented : DISCRETION.basic;
  const up = discretionMax(g, d);
  const add = d.ext && d.basicFdp ? Math.max(0, Math.min(up, d.basicFdp + up - d.maxFdp)) : up;
  const over = (fdp ?? d.fdp) - d.maxFdp;
  if (over <= 0) return no('The day is within its limit');
  if (over > add) {
    const h = hm(over);
    // Round 4: on an augmented day the cabin crew's rest class (or the cruise's rest room) may cap the 3 h: say so.
    return no(add ? (d.augment > 0 && up < full ? `Over by ${h}: the cabin crew's rest class allows only +${hm(add)}` : `Over by ${h}: more than discretion allows`) : d.augment > 0 ? `Over by ${h}: the cabin crew's rest does not allow a longer day` : `Over by ${h}: discretion adds nothing on a planned extension`);
  }
  return { ok: true, why: '', addMin: add };
}

/**
 * Commander's discretion (ORO.FTL.205(f)): only once the crew have reported, for something unforeseen; up to 2 h
 * (3 h with an augmented crew) on the basic FDP after a planned extension (GM1 ORO.FTL.205(f)(1)(i)), else on the
 * duty's limit; crew.discretion++, morale −3.
 */
/**
 * v0.7.3 the most commander's discretion can add to a duty (ORO.FTL.205(f): 2 h, 3 h augmented). On an augmented
 * duty with cabin crew aboard it never takes their day past the CS FTL.1.205(c)(3) table for their rest class
 * (18:00 / 17:00 / 16:00), nor past a day whose cabin rest no longer fits the cruise (15 min steps). Pure.
 */
export function discretionMax(g: GameState, d: Duty): number {
  const up = d.augment > 0 ? DISCRETION.augmented : DISCRETION.basic;
  if (d.augment === 0) return up;
  const p = g.pairings[d.pairingId];
  const rest = restOf(g, p?.aircraftId ?? null);
  const n = restCabinN(g, d);
  if (!rest.cc || n === 0) return up;
  const early = d.cabinEarly ?? 0;
  // v0.9 round 4 (§Y.1): a cabin crew that joined at the gate has a shorter day than the pilots (their own report).
  const own = p ? cabinOwnReport(p, d) : 0;
  let x = Math.max(0, Math.min(up, cabinFdpCap(rest.cc.cls) - early - (d.maxFdp - own)));
  // ... nor past what the cabin crew aboard can rest for in this cruise (a longer day needs more rest each).
  const legs = restLegs(g, d);
  const fits = (m: number) => {
    const plan = planRest(legs, rest, d.augment as 1 | 2, d.maxFdp + m + early - own, n);
    return plan.ok && plan.extraCabin <= (d.restExtra ?? 0);
  };
  while (x > 0 && legs.length && !fits(x)) x = Math.max(0, x - 15);
  return x;
}

/**
 * BLU2032 round: commander's discretion applied the moment a delay after report runs the day over its limit, when it
 * covers the overrun (discretionCheck: the day was legal at report, within +2 h, +3 h augmented, on the basic day after
 * an extension): the limit grows, the day stays legal and one note says so, as the gate's own grant reads
 * (flights.fdpOver). False when discretion cannot cover it: the out-of-hours ladder runs as before. Not while a leg of
 * the day is in the air (its landing settles the day: syncDuty).
 */
/**
 * BLU2032 round: the note when a reported day a delay ran over its planned limit goes on augmented with the relief
 * pilots already aboard (duties.augAboard): 'In-flight rest on BLU2032'. `was`: the plan the day reported with (its
 * limit and pilots), as the flight sheet showed it ('13:15 of 14:00' on a planned extension); without it the basic
 * 2-pilot limit. (v0.15.1 review: it read "over the 13:00 planned" for a day the sheet had shown as 13:15 of 14:00.)
 */
export function noteAugmentedAboard(g: GameState, d: Duty, was?: { max: number; pilots: number }): void {
  const fl = d.flightIds.map((id) => g.flights[id]).filter((f): f is Flight => !!f && f.status !== 'cancelled');
  const next = fl.find((f) => f.status === 'scheduled') ?? fl[0];
  if (!next) return;
  const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const p = g.pairings[d.pairingId];
  const rest = restOf(g, p?.aircraftId ?? null);
  const where = rest.fc?.kind === 'ldmcr' ? 'lower-deck bunks' : 'bunks';
  const planned = was ?? { max: d.basicFdp ?? d.maxFdp, pilots: 2 };
  pushMessage(g, {
    tone: 'info', cat: 'crew', title: `In-flight rest on ${next.no}`,
    body: `${next.no} was delayed after the crew reported${next.delayReason ? ` (${next.delayReason})` : ''}: the day runs ${hm(d.fdp)}, over the ${hm(planned.max)} planned with ${planned.pilots} pilots. The ${2 + d.augment} pilots aboard rest in turns in the ${where}; the limit is now ${hm(d.maxFdp)}.`,
    ref: { kind: 'flight', id: next.id },
  });
}

export function coverByDiscretion(g: GameState, d: Duty): boolean {
  const fl = d.flightIds.map((id) => g.flights[id]).filter((f): f is Flight => !!f && f.status !== 'cancelled');
  const next = fl.find((f) => f.status === 'scheduled');
  if (!next || fl.some((f) => f.status === 'enroute') || d.discretion || !discretionCheck(g, d.id).ok) return false;
  const r = applyDiscretion(g, d.id);
  if (!r.ok || !d.discretion) return false;
  const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const last = fl[fl.length - 1];
  pushMessage(g, {
    tone: 'info', cat: 'crew', title: `Commander's discretion on ${next.no}`,
    body: `${next.no} was delayed after the crew reported${next.delayReason ? ` (${next.delayReason})` : ''}: the day runs ${hm(d.fdp)} of ${hm(d.maxFdp)}. The commander extends it to finish ${next.from}–${last.to}; the limit is now ${hm(d.maxFdp + d.discretion)}. The crew will want their rest.`,
    ref: { kind: 'flight', id: next.id },
  });
  return true;
}

export function applyDiscretion(g: GameState, dutyId: string, fdp?: number, opts: { cabinOver?: number } = {}): ActionResult {
  const d = g.duties[dutyId];
  const p = d && g.pairings[d.pairingId];
  if (!d || !p) return { ok: false, error: 'Duty not found' };
  if (d.done) return { ok: false, error: 'Duty already flown' };
  // v0.9 only for the unforeseen, after report (§U.3).
  const chk = discretionCheck(g, dutyId, fdp, opts);
  const st = v09StatsOf(g);
  if (!chk.ok) {
    st.discretionRefused++;
    return { ok: false, error: chk.why };
  }
  d.discretion = chk.addMin;
  st.discretionUsed++;
  // v0.30.8 the commander files a discretion report (the safety office counts them).
  { const f0 = g.flights[d.flightIds[0]]; fileReport(g, 'discretion', `${f0 ? `${f0.no}: ` : ''}commander's discretion, +${Math.round(chk.addMin)} min`, f0 ? { kind: 'flight', id: f0.id } : undefined); }
  st.legalStreak = 0;
  if (plannedFdpOf(g, d) > d.maxFdp || d.report > g.now) st.discretionPlanned = (st.discretionPlanned ?? 0) + 1;
  d.legality = dutyLegality(d);
  for (const s of p.slots) {
    const c = s.crewId ? g.crew[s.crewId] : undefined;
    if (!c) continue;
    c.discretion++;
    moraleShock(g, c, 'discretion', -3);
    c.fatigue = Math.min(100, c.fatigue + 10);
  }
  if (requiredEmpty(p)) fillAll(g, [p], emptyResult());
  recheckPairing(g, p);
  touchCrew(g);
  const lim = d.maxFdp + d.discretion;
  return { ok: true, msg: d.legality === 'illegal' ? 'Discretion is not enough for this duty' : `Commander's discretion: FDP limit ${Math.floor(lim / 60)}:${String(lim % 60).padStart(2, '0')}` };
}

/** Replaces one slot's crew member: the given one, or the best legal candidate (deadhead included). */
export function replaceCrew(g: GameState, pairingId: string, slot: number, crewId?: string): ActionResult<{ crewId: string }> {
  const p = g.pairings[pairingId];
  if (!p || !p.slots[slot]) return { ok: false, error: 'Slot not found' };
  if (crewId) {
    const c = g.crew[crewId];
    if (!c) return { ok: false, error: 'Crew member not found' };
    if (!openDuties(g, p).length) return { ok: false, error: 'Trip already flown' };
    placeCrew(g, p, slot, c);
    return { ok: true, msg: `${c.first} ${c.last} takes the ${p.slots[slot].role} seat`, data: { crewId } };
  }
  const cur = p.slots[slot].crewId;
  if (p.slots[slot].extra) {
    if (cur) releaseCrew(g, p, cur);
    recheckPairing(g, p);
    return { ok: false, error: 'Extra seat removed' };
  }
  if (cur) releaseCrew(g, p, cur, 'Replaced by hand');
  // v0.19.5 (bot seed 2) the seat object, not its index: the fill may split the trip (a crew member joins at a later
  // duty, splitTourGap) and the first part, an empty leg, keeps its pilots only; the seat then lives on in the later part.
  const seat = p.slots[slot];
  const duties = [...p.dutyIds];
  const had = new Set(p.slots.filter((s) => s.crewId).map((s) => s.crewId!));
  fillAll(g, [p], emptyResult(), cur ? new Set([cur]) : undefined);
  let now = p.slots.includes(seat) ? seat.crewId : null;
  if (!p.slots.includes(seat)) {
    const q = Object.values(g.pairings).find((x) => x !== p && x.aircraftId === p.aircraftId && x.dutyIds.some((id) => duties.includes(id)) && x.slots.some((s) => s.role === seat.role && s.crewId && !had.has(s.crewId)));
    now = q?.slots.find((s) => s.role === seat.role && s.crewId && !had.has(s.crewId))?.crewId ?? null;
  }
  recheckPairing(g, p);
  touchCrew(g);
  if (!now) return { ok: false, error: 'No legal crew member can reach this duty' };
  const c = g.crew[now];
  return { ok: true, msg: `${c.first} ${c.last} takes the ${p.slots[slot].role} seat`, data: { crewId: now } };
}

/** Takes a crew member off every slot overlapping [from, to) (sickness, leave) and re-rosters those pairings. */
export function removeCrew(g: GameState, crewId: string, from: Minute, to: Minute, why?: string): RosterResult {
  const res = emptyResult();
  const c = g.crew[crewId];
  if (!c) return res;
  c.blocks ??= [];
  if (!c.blocks.some((b) => b.from <= from && b.to >= to)) c.blocks.push({ from, to, why: 'leave' });
  // Rotations round: the reason the seats and the ticket home carry (the block that covers the window says what it is).
  if (!why) {
    const b = c.blocks.find((x) => x.from <= from && x.to >= to) ?? c.blocks.find((x) => x.from < to && x.to > from);
    why = b?.why === 'sick' ? `Sick from ${fmtDateTime(b.from)}` : b?.why === 'training' ? `Course from ${fmtDateTime(b.from)}` : b?.annual ? `Annual leave from ${fmtDateTime(b.from)}` : `Off from ${fmtDateTime(from)}`;
  }
  // v0.9 standby planned inside the block goes too (the day plan re-picks cover for those days).
  dropStandby(g, c, from, to);
  const hit: Pairing[] = [];
  // v0.30.8 (bot seed 1) a trip that starts after the block but whose ticket out leaves inside it goes to others too:
  // a captain grounded after a failed check still flew out to Jeddah on the ticket for his next trip.
  const mine = (crewIx(g).pairingsOf.get(crewId) ?? []).filter((x) => x.status !== 'done' && x.status !== 'broken' && x.end > from);
  const viaTicket = new Set<string>();
  for (const f of crewIx(g).tickets.get(crewId) ?? []) {
    if (f.status !== 'scheduled' || f.std < from || f.std >= to || f.to === c.base) continue;
    const next = mine.filter((x) => x.start >= f.std).sort((a, b) => a.start - b.start)[0];
    if (next) viaTicket.add(next.id);
  }
  for (const p of mine.filter((x) => x.start < to || viaTicket.has(x.id))) {
    // Duties before `from` keep the crew member: the trip is split and only the later part is re-crewed.
    const q = openDuties(g, p).some((d) => d.report < from) ? splitPairing(g, p, from) : null;
    hit.push(q ?? p);
  }
  ownRelease = crewId;
  try {
    for (const p of hit) releaseCrew(g, p, crewId, why);
  } finally {
    ownRelease = null;
  }
  if (c.loc !== c.base) {
    c.homeWhy ??= { why, at: g.now };
    sendHome(g, c, hit[0]);
  }
  fillAll(g, hit, res, new Set([crewId]));
  for (const p of hit) if (g.pairings[p.id]) recheckPairing(g, p);
  res.uncovered = uncoveredOf(g, hit, g.now, Infinity);
  return res;
}

/**
 * v0.14 leaving the company (their last day): off every seat with work still to fly, whatever the trip's status (a
 * finished tour that grew again was 'done' and removeCrew passed it by: bot seeds 3 and 4), off every ticket and ride
 * still to leave, and the seats re-crewed. The caller deletes the record.
 */
export function releaseLeaver(g: GameState, crewId: string): RosterResult {
  const res = removeCrew(g, crewId, g.now, g.now + 3650 * DAY, 'Leaving the company');
  const left = Object.values(g.pairings).filter((p) => p.slots.some((s) => s.crewId === crewId) && openDuties(g, p).length > 0);
  ownRelease = crewId;
  try {
    for (const p of left) {
      if (p.status === 'done' || p.status === 'broken') p.status = p.dutyIds.some((id) => g.duties[id]?.done) ? 'active' : 'planned';
      releaseCrew(g, p, crewId, 'Leaving the company');
    }
  } finally {
    ownRelease = null;
  }
  unboardGone(g, new Set([crewId]));
  fillAll(g, left, res, new Set([crewId]));
  for (const p of left) if (g.pairings[p.id]) recheckPairing(g, p);
  return res;
}

/**
 * v0.14 load repair (saves from bot seeds 3 and 4): a trip with work still to fly that is marked finished is live again,
 * seats held by crew who have left are emptied, they come off flights, tickets and rides still to leave, and the
 * emptied seats are re-crewed. Returns the pairings repaired.
 */
export function repairGoneCrew(g: GameState): Pairing[] {
  const hit: Pairing[] = [];
  const gone = new Set<string>();
  for (const p of Object.values(g.pairings)) {
    if (p.status === 'broken' || !p.dutyIds.some((id) => g.duties[id] && !g.duties[id].done && g.duties[id].release > g.now)) continue;
    const ids = p.slots.filter((s) => s.crewId && !g.crew[s.crewId]).map((s) => s.crewId!);
    const dead = p.status === 'done';
    if (!ids.length && !dead) continue;
    if (dead) p.status = 'active';
    for (const id of ids) gone.add(id);
    dropGoneCrew(g, p);
    hit.push(p);
  }
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'scheduled') continue;
    for (const id of [...f.crewIds, ...(f.riders ?? [])]) if (!g.crew[id]) gone.add(id);
  }
  if (gone.size) unboardGone(g, gone);
  if (hit.length) {
    for (const p of hit) setFlightsCrew(g, p);
    fillAll(g, hit, emptyResult());
    for (const p of hit) if (g.pairings[p.id]) recheckPairing(g, p);
  }
  if (hit.length || gone.size) touchCrew(g);
  return hit;
}

/**
 * Puts crew member c into slot `slot` of p (the current holder is released first): tickets, operating crew on
 * the flights, duty events, legality. No checks: callers validate (rosterActions.ts, replaceCrew).
 */
export function placeCrew(g: GameState, p: Pairing, slot: number, c: CrewMember, buy?: { what: string; quiet?: boolean; anyTime?: boolean }): CrewPlan {
  // v0.14.1 the seat object, not its index: releasing the holder of an extra seat drops that seat (releaseCrew), so the
  // replacement is written into it and the seat put back (a call-out or Replace for an added crew member threw here).
  const seat = p.slots[slot];
  if (!seat) throw new Error(`placeCrew: no seat ${slot} on ${p.id}`);
  const cur = seat.crewId;
  if (cur) releaseCrew(g, p, cur, `Replaced by ${crewName(c)}`);
  if (!p.slots.includes(seat)) p.slots.splice(Math.min(slot, p.slots.length), 0, seat);
  slot = p.slots.indexOf(seat);
  const hadCrew = crewCount(p) > 0;
  const plan = planCrew(g, c, p, segsOf(g, c, p.id));
  // v0.12.1 Crew Control's buy-back: the day is worked for pay and repaid (crew/buyBack.ts), no broken-day morale.
  const bb = buy ? buyBackFor(g, c, plan, segsOf(g, c, p.id), !!buy.anyTime) : null;
  p.slots[slot].crewId = c.id;
  delete p.slots[slot].ooh;
  const od = openDuties(g, p);
  // Crew round (Nov 2026): seated after the duty reported (a replacement at the gate), the crew member's day starts at
  // their own check-in for the held departure (§Y.1), as the plan that accepted them read it (timeline.ts joinedAt).
  if (od.length && od[0].report <= g.now) p.slots[slot].from = freshReport(g, p, od[0]);
  else delete p.slots[slot].from;
  // Round 4 (§Y.1): a replacement at the gate (the duty has reported) placed inside a running window is a call-out now
  // (standbyFor would judge it against the duty's own report, already past, and the window would only be clipped).
  if (od.length && od[0].report <= g.now) callFromStandby(g, c.id);
  else callIfOnStandby(g, c.id, od[0]?.report);
  if (od.length) dropSbyFor(g, c, plan);
  // v0.9 a manual placement on a day off takes it (crew/dayPlan.ts: morale when published, the day re-planned).
  const offHit = od.length > 0 && plan.issues.some((i) => i.code === 'daysOff') && plan.segs.length > 0;
  // A published day off taken costs its own −6 (the confirm's number): no late-change shock on top.
  const brokeOff = offHit && takesPublishedOff(g, c, plan.segs[0].start, plan.segs[plan.segs.length - 1].end);
  if (bb && offHit) applyBuyBack(g, c, plan.segs, bb, buy!.what, undefined, buy!.quiet, p.slots[slot]);
  else if (offHit) takeOffDays(g, c, plan.segs);
  if (!brokeOff && !(bb && offHit)) lateChange(g, c.id, nextReport(g, p));
  buyTickets(g, p, new Map([[c.id, plan]]), emptyResult());
  setFlightsCrew(g, p);
  if (!hadCrew) for (const d of openDuties(g, p)) queueDuty(g, d);
  touchCrew(g);
  fitStandby(g, [c.id]);
  recheckPairing(g, p);
  return plan;
}

// ---------- read APIs ----------

/** A crew member's duties overlapping [from, to), in time order. */
export function rosterOf(g: GameState, crewId: string, from: Minute, to: Minute): Duty[] {
  const out: Duty[] = [];
  for (const p of crewIx(g).pairingsOf.get(crewId) ?? []) {
    if (p.end < from || p.start >= to) continue;
    for (const id of p.dutyIds) {
      const d = g.duties[id];
      if (d && d.release > from && d.report < to) out.push(d);
    }
  }
  return out.sort((a, b) => a.report - b.report);
}

export interface FlightCrewStatus {
  level: 'ok' | 'tight' | 'missing' | 'illegal';
  missing: Role[];
}

/** Crew coverage of a flight (Schedule and map panels colour by this). */
export function flightCrewStatus(g: GameState, flightId: string, opts?: { live?: boolean }): FlightCrewStatus {
  const f = g.flights[flightId];
  if (!f || !f.aircraftId || f.kind === 'deadhead' || f.status === 'cancelled') return { level: 'ok', missing: [] };
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  // (A duty of empty legs only: one that also carries passengers needs its cabin crew aboard from its first leg.)
  const emptyLeg = (f.kind === 'positioning' || f.kind === 'ferry') && (!d || emptyLegsOnly(g, d));
  if (!d || !p) {
    if (f.status !== 'scheduled') return { level: 'ok', missing: [] };
    const ac = g.fleet[f.aircraftId];
    // v0.19.5 an empty leg needs its pilots only (no passengers: ORO.CC.100).
    return { level: 'missing', missing: ac ? complement(ac.typeId, ac.cabin.total, { extraCabin: contractExtraReq(g, f.contractId) }).filter((r) => !emptyLeg || isPilot(r)) : [] };
  }
  // v0.19.5 (BLU2266) on an empty leg only the pilots' seats are required: the trip's cabin crew ride it to their
  // passengers, and a cabin seat still open is that passenger leg's shortage, not this one's.
  const missing = p.slots.filter((s) => !s.crewId && !s.above && (!emptyLeg || isPilot(s.role))).map((s) => s.role);
  if (d.legality === 'illegal') return { level: 'illegal', missing };
  if (missing.length) return { level: 'missing', missing };
  // v0.9 round 4 (§Y.1): a rest plan that failed at the gate (cabin seats marked, crew still aboard) blocks the departure
  // like an illegal duty, so the ladder, the problems list, the strip, the pause badge and the map all see it.
  // Bug 1108b: only a mark about this duty (its own plan failed at its gate), never one left from an earlier duty of a tour.
  if (!d.done && d.report <= g.now && restMarked(p, d)) return { level: 'illegal', missing };
  if (p.legality === 'illegal') {
    // A crew member who can't fly a later duty of the trip only warns on the earlier ones (the roster takes them
    // off from that duty); another duty's FDP is that duty's problem. Old saves without the mark: whole trip.
    const from = p.illegalFrom ?? (p.dutyIds.some((id) => g.duties[id]?.legality === 'illegal' && !g.duties[id].done) ? Infinity : -Infinity);
    if (d.report < from) return { level: 'tight', missing };
    // v0.6.3: the stored mark is set at roster events and can outlive the crew it was about (a seat refilled, a
    // partial re-roster); confirm it live, the same reading as the Adjust crew panel (dutyLegality).
    if (crewIssuesFor(g, d).length) return { level: 'illegal', missing };
  }
  // An empty seat above the legal minimum only warns (optional; never blocks the departure). v0.12.1 an empty far-base
  // reserve seat does not: the reserve stepped in, or joins with the next tour.
  if (d.legality === 'tight' || (!d.done && p.slots.some((s) => !s.crewId && s.above && !s.reserve))) return { level: 'tight', missing };
  // v0.6.4: a stored 'tight' can outlive the crew it was about too (fillPairing keeps the worse of old and new);
  // confirm it live (cached per crew change) so the amber dot agrees with the Adjust crew panel.
  // v0.7.3 callers that only ask 'missing or illegal?' (the hourly shortage ladder, the departure gate) skip it.
  return { level: p.legality === 'tight' && (opts?.live === false || liveCrewLevel(g, p) !== 'legal') ? 'tight' : 'ok', missing };
}

const liveLevels = new WeakMap<GameState, { rev: number; now: Minute; m: Map<string, Legality> }>();
/** Worst crew-level (non-FDP) issue of the pairing's assigned crew, checked live; cached until the crew change. */
function liveCrewLevel(g: GameState, p: Pairing): Legality {
  let c = liveLevels.get(g);
  const rev = crewRev(g);
  if (!c || c.rev !== rev || c.now !== g.now) liveLevels.set(g, (c = { rev, now: g.now, m: new Map() }));
  let lv = c.m.get(p.id);
  if (lv) return lv;
  lv = 'legal';
  if (openDuties(g, p).length) {
    for (const s of p.slots) {
      const cm = s.crewId ? g.crew[s.crewId] : undefined;
      if (!cm) continue;
      lv = worst(lv, levelOf(planCrew(g, cm, p, segsOf(g, cm, p.id), true).issues.filter((i) => i.code !== 'fdp')));
    }
  }
  c.m.set(p.id, lv);
  return lv;
}

const contractExtraReq = (g: GameState, contractId: string | null) => (contractId ? g.contracts[contractId]?.requirements.extraCabin ?? 0 : 0);
