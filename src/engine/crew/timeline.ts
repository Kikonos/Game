// Runtime crew index (crew → pairings, tickets; not saved) and per-crew FTL timelines built from the log,
// planned duties and positioning tickets (DESIGN.md §3.5, §5.2).

import { ACMI_TYPES } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { distance } from '../core/geo';
import { deadheadFlights, deadheadsByRoute, flightsOf, flightsRev } from '../core/entities';
import { reportMinutes } from '../core/perf';
import { departures, fullDeparture, isDeparture, itinerary, nextDeparture, ourSeats, ticketBlock, TT_CREW_SEATS, TT_GROUP_AHEAD, TT_GROUP_SEATS } from '../ops/commercial';
import { curfewOk } from '../core/curfew';
import { DAY, fmtDateTime, fmtTime, monthKey, yearOf } from '../core/time';
import type { Archetype, CrewMember, CrewSlot, Duty, Flight, GameState, Minute, Pairing, StandbyKind } from '../core/types';
import { asbyRest, disruptiveKinds, extRestCut, isDisruptive, maxFdp, minRest, mkSeg, referenceTime, standbyCut, tzDeltaH, type RefTime, type Seg, type TimelineCtx } from './rules';
import { restOf } from './restPlan';
import { sellableSeats } from './crewRest';

// ---------- index ----------

interface Ix {
  rev: number;
  built: number;
  pairingsOf: Map<string, Pairing[]>;
  byAircraft: Map<string, Pairing[]>;
  /** Scheduled commercial tickets per crew member. */
  tickets: Map<string, Flight[]>;
  /** Ticket / ridden flight id → duty id (v0.7: built on first use after a change). */
  readonly ticketDuty: Map<string, string>;
  /** Operated flight ids inside a (crewed or open) duty (v0.7: built on first use after a change). */
  readonly inDuty: Set<string>;
}

interface RawIx extends Omit<Ix, 'ticketDuty' | 'inDuty'> {
  g: GameState;
  dutyBuilt: number;
  td: Map<string, string>;
  ind: Set<string>;
}

const ixs = new WeakMap<GameState, Ix>();

/** The duty-side sets (most rebuilds are only read for pairings and tickets). */
function dutySets(r: RawIx): void {
  if (r.dutyBuilt === r.built) return;
  r.td = new Map();
  r.ind = new Set();
  for (const p of Object.values(r.g.pairings)) {
    for (const did of p.dutyIds) {
      const d = r.g.duties[did];
      if (!d) continue;
      for (const fid of d.deadheadIds) r.td.set(fid, d.id);
      for (const fid of d.flightIds) r.ind.add(fid);
    }
  }
  r.dutyBuilt = r.built;
}

function raw(g: GameState): Ix {
  let ix = ixs.get(g);
  if (!ix) {
    const r: RawIx = { g, rev: 1, built: 0, dutyBuilt: -1, pairingsOf: new Map(), byAircraft: new Map(), tickets: new Map(), td: new Map(), ind: new Set() };
    Object.defineProperty(r, 'ticketDuty', { get: () => (dutySets(r), r.td) });
    Object.defineProperty(r, 'inDuty', { get: () => (dutySets(r), r.ind) });
    ixs.set(g, (ix = r as unknown as Ix));
  }
  return ix;
}

/** Call after any change to pairings, duties, slots or tickets. */
export function touchCrew(g: GameState): void {
  raw(g).rev++;
}

/** v0.7: crew state the index does not hold changed (status, log, location, a duty done): memo keys move, no rebuild. */
const stateRevs = new WeakMap<GameState, number>();
export function touchCrewState(g: GameState): void {
  stateRevs.set(g, (stateRevs.get(g) ?? 0) + 1);
}

/** Revision of the crew plan and state (UI memo keys). */
export function crewRev(g: GameState): number {
  return raw(g).rev + (stateRevs.get(g) ?? 0);
}

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
};

export function crewIx(g: GameState): Ix {
  const ix = raw(g);
  if (ix.built === ix.rev) return ix;
  ix.pairingsOf = new Map();
  ix.byAircraft = new Map();
  for (const p of Object.values(g.pairings)) {
    if (p.aircraftId) push(ix.byAircraft, p.aircraftId, p);
    for (const s of p.slots) if (s.crewId) push(ix.pairingsOf, s.crewId, p);
  }
  ix.tickets = flightScan(g).tickets;
  for (const l of ix.pairingsOf.values()) l.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  for (const l of ix.byAircraft.values()) l.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  ix.built = ix.rev;
  return ix;
}

// ---------- flights and duties ----------

/** Crew travelling as passengers: a commercial ticket's crew, or the riders on one of our own empty legs. */
export const passengers = (f: Flight): string[] => (f.kind === 'deadhead' ? f.crewIds : f.riders ?? []);
export const aboard = (f: Flight, crewId: string): boolean => passengers(f).includes(crewId);
/** A positioning trip not yet over (commercial tickets stay 'scheduled' until they land). */
const live = (f: Flight): boolean => f.status === 'scheduled' || (f.kind !== 'deadhead' && f.status === 'enroute');

export const crewCount = (p: Pairing) => p.slots.reduce((n, s) => n + (s.crewId ? 1 : 0), 0);
/** v0.6: a required seat (not one above the legal minimum) is empty. */
export const requiredEmpty = (p: Pairing): boolean => p.slots.some((s) => !s.crewId && !s.above);
/** v0.6: an optional seat above the legal minimum is empty. */
export const aboveEmpty = (p: Pairing): boolean => p.slots.some((s) => !s.crewId && !!s.above);

/** On-blocks: actual, queued (enroute) or scheduled. */
export const onBlocks = (f: Flight): Minute => (f.status === 'done' ? f.ata ?? f.sta : f.status === 'enroute' ? f.eta ?? f.sta : f.sta);

export function dutyFlights(g: GameState, d: Duty): Flight[] {
  const out: Flight[] = [];
  for (const id of d.flightIds) {
    const f = g.flights[id];
    if (f) out.push(f);
  }
  return out;
}

export const typeIdOf = (g: GameState, p: Pairing): string => (p.aircraftId && g.fleet[p.aircraftId]?.typeId) || 'a320ceo';

/**
 * v0.7.2 ORO.FTL.205(c): cabin crew report this much before the pilots (widebodies); their FDP counts from their
 * own report and their max FDP grows by the same difference, so FDP legality is unchanged; rest after grows.
 * v0.7.3 per duty (`d.cabinEarly`: 0 when their in-flight rest table would bind, C2), else the type's.
 */
export function cabinEarly(g: GameState, p: Pairing, d?: Duty): number {
  return d?.cabinEarly ?? cabinEarlyOf(typeIdOf(g, p));
}
export function cabinEarlyOf(typeId: string): number {
  const t = ACMI_TYPES[typeId];
  return t ? BAL.v072.ftl.cabinEarlyMin[t.body] : 0;
}
const isCabin = (c: CrewMember) => c.role === 'PUR' || c.role === 'CC';

/** v0.7.2 logged block minutes in the 12 calendar months up to `t` (this month and the 11 before). */
export function block12m(c: CrewMember, t: Minute): number {
  const bm = c.blockMonths;
  if (!bm) return 0;
  const k = monthKey(t);
  let s = 0;
  // v0.9 round 4 speed: the 12 keys read directly (no key parse; the same sum).
  for (let m = k - 11; m <= k; m++) s += bm[m] ?? 0;
  return s;
}

export function dutyBlock(g: GameState, d: Duty): number {
  let b = 0;
  // v0.9 round 4 speed: read on every cached dutySegs hit, so no list is built.
  for (const id of d.flightIds) {
    const f = g.flights[id];
    if (f) b += f.status === 'done' && f.ata !== undefined && f.atd !== undefined ? f.ata - f.atd : f.block;
  }
  return b;
}

/**
 * v0.30.6 when a pairing's crew left home, for acclimatisation (CS FTL.1.205(a)(2)): a deployment tour's pairing
 * starts at each of its trips, but its crew have been there since they arrived (the latest arrival among them; a
 * crew member still at home, or none yet, keeps the pairing's start). Before, Lisbon crew weeks into a Sydney tour
 * were read on Lisbon time at every report: a 05:30 Sydney report counted as 18:30, an 11:00 limit for 12:30.
 */
export function tripStartOf(g: GameState, p: Pairing): Minute {
  if (!p.tour) return p.start;
  let t = -Infinity;
  for (const s of p.slots) {
    if (!s.crewId) continue;
    const a = g.crew[s.crewId]?.awaySince;
    if (a === null || a === undefined) return p.start;
    t = Math.max(t, a);
  }
  return t === -Infinity ? p.start : Math.min(t, p.start);
}

/**
 * Max FDP for a duty of pairing p reporting at `report` from `dep` (reference time per acclimatisation; positioning
 * merged before the duty). v0.7.3: an augmented duty keeps its augmented limit (it does not vary with report time);
 * an extended or split duty its planned limit when this report is the duty's own.
 */
export function fdpLimitAt(g: GameState, p: Pairing, d: Duty, dep: string, report: Minute, pre?: { longest: number; rest: ReturnType<typeof restOf> }): { max: number; ref: RefTime } {
  const ref = referenceTime(p.base, dep, Math.min(tripStartOf(g, p), report), report);
  let longest = 0;
  if (pre) longest = pre.longest;
  else for (const f of dutyFlights(g, d)) longest = Math.max(longest, f.block);
  const rest = pre ? pre.rest : restOf(g, p.aircraftId);
  let max = maxFdp({ reportLocal: ref.reportLocal, sectors: d.sectors, acclimatised: ref.state !== 'X', augment: d.augment, restClass: rest.fc?.cls ?? null, cabinClass: rest.cc?.cls ?? null, longestBlock: longest });
  if ((d.ext || d.split) && report === d.report) max = Math.max(max, d.maxFdp);
  return { max, ref };
}

// ---------- tickets ----------

export interface TicketPlan {
  from: string;
  to: string;
  std: Minute;
  sta: Minute;
  /** v0.19.3 a trip inside annual leave (as Flight.leaveTrip): planned, not bought yet. */
  leaveTrip?: 'home' | 'back';
  /** Ride this own empty leg instead of buying a ticket. */
  rideId?: string;
}

const CHECKIN = () => BAL.deadheadCheckIn;
const hour = (t: Minute, up: boolean) => (up ? Math.ceil(t / 60) : Math.floor(t / 60)) * 60;

/** Per-person positioning ticket by distance (RESEARCH §5.3). */
export function ticketPrice(from: string, to: string): number {
  if (from === to) return 0;
  const km = distance(from, to);
  const [a, b, c] = BAL.deadheadTicket;
  return km < 1_500 ? a : km < 4_000 ? b : c;
}

/** Ticket door-to-door minutes: the airline itinerary (nonstop, or two legs and a connection; ops/commercial.ts). */
export const dhBlock = (from: string, to: string) => ticketBlock(from, to);

/** Rest after a ticket on its own. Debug round (26 Oct 2026): 14 h away after one across 4+ time zones, as after a duty
 * (seed 1: crew ticketed LIS–SJU, 13:25 on the way, then a duty from San Juan 13:45 later). */
const posRest = (t: TicketPlan, atHome: boolean, tzShift = 0) => minRest({ dutyMin: t.sta - t.std + CHECKIN(), atHome, augmented: false, tzShift });

/** Rotations round: the ticket out lands so close to the report that it joins the duty's day (no rest between). Pure. */
export const outMerges = (out: TicketPlan, report: Minute): boolean => report - out.sta < posRest(out, false);

/** Minimum time from a ticket's arrival at the outstation to the duty's report (airport to crew room). */
export const OUT_CONNECT = 60;
/** Preferred arrival margin before report (delays, immigration): used whenever a ticket that early still fits. */
export const OUT_BUFFER = 180;
/** BLU1396 round: extra margin on top of the rest when the ticket out is far (4+ time zones, or this long a ticket). */
export const OUT_REST_BUFFER = 180;
export const OUT_FAR_BLOCK = 6 * 60;

/**
 * v0.12.1 an airline seat from → to leaving std, landing sta, that exists: neither airport closed by a world event then
 * (EV-S01: crew ticketed Lisbon–Goma during the fighting near Goma), and no landing inside the destination's night
 * curfew (EV-S04: 165 deadhead landings in curfews on seed 9; airlines keep the bans too). Our own flights flying under
 * an event permit are rides, not tickets, and are not judged here. Pure.
 */
export function ticketSlotOk(g: GameState, from: string, to: string, std: Minute, sta: Minute): boolean {
  // Rotations round (v0.16.4): only a departure of the route's timetable (ops/commercial.ts departures), with seats: not
  // one sold out before we booked, nor one that already carries our limit of crew (the next departure then).
  if (from !== to && !isDeparture(from, to, std)) return false;
  if (from !== to && (fullDeparture(from, to, std) || ourSeats(g, from, to, std) >= (std - g.now >= TT_GROUP_AHEAD ? TT_GROUP_SEATS : TT_CREW_SEATS))) {
    skippedFull = { from, to, std };
    return false;
  }
  // v0.12.1 nothing leaves inside the departure airport's night curfew either (a FRA–LIS seat at 02:00 local).
  return !(closedCheck && (closedCheck(g, from, std) || closedCheck(g, to, sta))) && curfewOk(from, std) && curfewOk(to, sta);
}

/** Rotations round: the last departure a seat search passed over as full (read once by the booking, for its note). */
let skippedFull: { from: string; to: string; std: Minute } | null = null;
export function takeSkippedFull(from: string, to: string, before: Minute): Minute | null {
  const x = skippedFull;
  skippedFull = null;
  return x && x.from === from && x.to === to && x.std < before ? x.std : null;
}
/** Rotations round: the route's next timetable departure at or after t (t itself when the route has none). Pure. */
export const snapDeparture = (from: string, to: string, t: Minute): Minute => (from === to ? t : nextDeparture(from, to, t) ?? t);

/** v0.12.1 the world's closure check (ops/world.ts closedAirport), set by crew control (no import cycle). */
let closedCheck: ((g: GameState, code: string, t: Minute) => boolean) | null = null;
export function setClosedCheck(f: typeof closedCheck): void {
  closedCheck = f;
}

/** v0.27.4 how much earlier than its own plan a crew ticket out may leave to join a departure our crew already hold. */
export const JOIN_EARLY = 12 * 60;
/** v0.27.4 ... only for tickets this long (a far base's day of travel, not a short hop where an early seat is a lost night). */
export const JOIN_BLOCK = 4 * 60;

/**
 * v0.27.4 crew travel together where it costs nothing operational: the departure from → to in [lo, hi] that our crew
 * already hold seats on (most crew first, then the latest), with room left and `ok` for this crew member's rest or
 * FDP, or null. A replacement or a lone change flown the same morning as a group's evening seat joins it. Never a rule:
 * no such departure, and the ticket is the plan's own.
 */
function joinGroup(g: GameState, from: string, to: string, lo: Minute, hi: Minute, blk: number, ok: (std: Minute) => boolean): Minute | null {
  if (from === to || blk < JOIN_BLOCK || hi < lo) return null;
  const held = new Map<Minute, number>();
  // (Speed: the route's tickets only, as ourSeats reads them; the full list when one was deleted since. The choice below
  // reads the sums, never the order they were added in.)
  let list = deadheadsByRoute(g).get(`${from}>${to}`) ?? [];
  if (list.some((f) => g.flights[f.id] !== f)) list = deadheadFlights(g);
  for (const f of list) {
    if (f.status !== 'scheduled' || f.charter || f.from !== from || f.to !== to || f.std < lo || f.std > hi || !f.crewIds.length) continue;
    held.set(f.std, (held.get(f.std) ?? 0) + f.crewIds.length);
  }
  let best: Minute | null = null;
  for (const [std, n] of held) {
    const cap = std - g.now >= TT_GROUP_AHEAD ? TT_GROUP_SEATS : TT_CREW_SEATS;
    if (n >= cap || fullDeparture(from, to, std) || !ok(std) || !ticketSlotOk(g, from, to, std, std + blk)) continue;
    if (best === null || n > held.get(best)! || (n === held.get(best)! && std > best)) best = std;
  }
  return best;
}

/** The latest hour at or before t (not before lo) whose seat exists (ticketSlotOk), or null. Pure. */
function slotBefore(g: GameState, from: string, to: string, t: Minute, lo: Minute, blk: number): Minute | null {
  // (Rotations round: departures sit on whole hours; a search from an odd minute walks the hours below it.)
  const top = Math.floor(t / 60) * 60;
  if (from === to) {
    for (let x = top; x >= lo; x -= 60) if (ticketSlotOk(g, from, to, x, x + blk)) return x;
    return null;
  }
  // Speed: only the route's departures among those hours (every other hour fails ticketSlotOk at once, unseen).
  for (let day = Math.floor(top / DAY); day * DAY + DAY > lo && top >= lo; day--) {
    const l = departures(from, to, day);
    for (let i = l.length - 1; i >= 0; i--) {
      const x = l[i];
      if (x > top) continue;
      if (x < lo) return null;
      if (ticketSlotOk(g, from, to, x, x + blk)) return x;
    }
  }
  return null;
}

/** The route's departures in [lo, hi] (whole hours, as ticketSlotOk's hour walks meet them), ascending. Pure. */
function departuresIn(from: string, to: string, lo: Minute, hi: Minute): Minute[] {
  const out: Minute[] = [];
  for (let day = Math.floor(lo / DAY); day * DAY <= hi; day++) for (const x of departures(from, to, day)) if (x >= lo && x <= hi) out.push(x);
  return out;
}

/** v0.12.1 how far slotAfter looks for a seat: past the longest closure (3 to 10 days, a war zone a month) plus a day. */
export const SLOT_AHEAD = 32 * DAY;

/**
 * The first hour at or after t whose seat exists, or null when none does within SLOT_AHEAD. v0.12.1 (review): it
 * looked two days ahead and then gave back t, so a closure longer than that had its ticket bought again inside it
 * (S1027, Goma closed to 6 Nov: the GOM–LIS 01:00 seat dropped and bought again). Pure.
 */
export function slotAfter(g: GameState, from: string, to: string, t: Minute, blk: number): Minute | null {
  const lo = Math.ceil(t / 60) * 60;
  const end = t + SLOT_AHEAD;
  if (from === to) {
    for (let x = lo; x < end; x += 60) if (ticketSlotOk(g, from, to, x, x + blk)) return x;
    return null;
  }
  // Speed: only the route's departures among those hours (every other hour fails ticketSlotOk at once, unseen).
  for (let day = Math.floor(lo / DAY); day * DAY < end; day++) {
    for (const x of departures(from, to, day)) {
      if (x < lo) continue;
      if (x >= end) return null;
      if (ticketSlotOk(g, from, to, x, x + blk)) return x;
    }
  }
  return null;
}

/** A ticket out, or why none works (`why`: then `plan` is only the best guess, not workable). */
export interface OutTicket {
  plan: TicketPlan;
  why: string | null;
}

const hm = (m: number) => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, '0')}`;
/** '21:40' today (UTC, as the duty modal shows times), else '2 Mar 21:40'. */
const at = (t: Minute, now: Minute) => (Math.floor(t / DAY) === Math.floor(now / DAY) ? fmtTime(t) : fmtDateTime(t));
/** ' (via FRA)' for a ticket with a connection at a hub, else ''. Pure. */
export const viaText = (from: string, to: string, std: Minute, sta: Minute): string => {
  const legs = itinerary(from, to, std, sta);
  return legs.length > 1 ? ` (via ${legs[0].to})` : '';
};

/**
 * Ticket to the first departure of duty d, from `from`, for crew free to check in from `ready` (their rest after
 * earlier work; never before now). In order of preference:
 * 1. our own empty leg there (rideTo);
 * 2. same day, landing 3 h before report (rounded down to the hour; counts as FDP: positioning right before a
 *    duty is FDP) when the merged FDP keeps 30 min of slack;
 * 3. the day before, landing minimum rest before report (rest at the hotel; not FDP);
 * 4. any later same-day ticket landing at least an hour before report whose merged FDP keeps the slack, the
 *    arrival margin closest to 3 h.
 * Tickets leave on the hour and take the airline itinerary's time (ticketBlock). When none can be checked in
 * from `ready`, `why` says exactly why (earliest arrival vs report, or the FDP and the rest it would take).
 * `early`: option 3 only (the longer merged duty would eat the rest before the trip's next duty). Pure.
 */
export function outTicket(g: GameState, p: Pairing, d: Duty, from: string, ready: Minute = g.now, early = false, by?: Minute): OutTicket {
  const to = g.flights[d.flightIds[0]]?.from ?? d.restAt;
  const free = Math.max(g.now, ready);
  const ride = early ? null : rideTo(g, from, to, d, free, by);
  const blk = dhBlock(from, to);
  const mk = (std: Minute): TicketPlan => ({ from, to, std, sta: std + blk });
  const first = hour(free + CHECKIN(), true);
  // v0.11 the rest the check asks for after the ticket (posSeg): 14 h away from base after a ≥ 4 h time-zone shift
  // (CS FTL.1.235(b)(3)(ii)). Planned at 10 h, a ticket to Montréal or New York landed short of rest every time and
  // a delivery ferry from North America never found pilots.
  const tz = tzDeltaH(p.base, to, d.report);
  const rest = minRest({ dutyMin: blk + CHECKIN(), atHome: false, augmented: false, tzShift: tz });
  // BLU1396 round: the rest runs to the crew's earliest report, the cabin crew's (one ticket for the whole crew). Timed
  // to the pilots' report, a ticket the day before left the cabin crew 13:55 of a 14 h rest.
  // Crew round (Nov 2026): a duty that has reported (held at the gate, its crew out of hours) is joined at the fresh
  // crew's own check-in for the held departure (joinedAt), never at the report hours ago: that read "must land by" a
  // time already past for every crew member who could still be flown in.
  const rep0 = d.report <= g.now && !d.done ? Math.max(d.report, freshReport(g, p, d)) : d.report;
  // v0.27.4 `by`: a tour's crew change lands rested by the change day (crew/tours.ts changeBy), whatever its first duty.
  const change = by !== undefined && by < rep0 - cabinEarly(g, p, d);
  const rep = change ? by! : rep0 - cabinEarly(g, p, d);
  const exact = hour(rep - rest - blk, false);
  // ... and a trip that starts far away (4+ time zones, or a long ticket) gets the ticket out a few hours before the
  // last one that still rests: a late-landing itinerary, or a report moved a little earlier, no longer leaves the
  // whole crew minutes short. The last one that rests stays the fallback when the earlier one has left already.
  // v0.12.1 so does a world tour's crew (a held job): three weeks rest on that first night at the gateway.
  const k = p.contractId ? g.contracts[p.contractId] : undefined;
  const tour = k?.pattern.kind === 'legs' && !!k.pattern.hold;
  const far = tz >= 4 || blk >= OUT_FAR_BLOCK || tour || change;
  const buffered = far ? hour(rep - rest - blk - OUT_REST_BUFFER, false) : exact;
  // v0.12.1 only seats that exist (no closed airport, no curfew landing): the next one earlier.
  const rested = slotBefore(g, from, to, buffered >= first ? buffered : exact, first, blk) ?? slotBefore(g, from, to, exact, first - DAY, blk) ?? exact;
  const disc = d.discretion ?? 0;
  /** Merged FDP and its limit for a ticket leaving at std. */
  // (Speed: the duty's longest leg and the aircraft's rest classes, read once for the hours tried below: nothing here
  // changes them.)
  let pre: { longest: number; rest: ReturnType<typeof restOf> } | undefined;
  const fdpOf = (std: Minute) => {
    const start = std - CHECKIN();
    if (!pre) {
      let longest = 0;
      for (const f of dutyFlights(g, d)) longest = Math.max(longest, f.block);
      pre = { longest, rest: restOf(g, p.aircraftId) };
    }
    return { fdp: d.fdp + (d.report - start), max: fdpLimitAt(g, p, d, from, start, pre).max + disc };
  };
  const fits = (std: Minute) => {
    const x = fdpOf(std);
    return x.fdp <= x.max - 30;
  };
  // Crew-planning round: riding our own empty leg is preferred only when it works like a ticket would: the crew rest
  // after it, or the ride and the duty fit one FDP. (747 run: crew rode a LIS–LIM positioning landing 10:30 before a
  // Lima report; with 14 h due after it every crew member read a 33 h day, the duty stayed empty and was sub-chartered.)
  if (ride) {
    const rideRest = minRest({ dutyMin: ride.sta - ride.std + CHECKIN(), atHome: false, augmented: false, tzShift: tzDeltaH(p.base, to, d.report) });
    const x = fdpOf(ride.std);
    // v0.12.1 a world tour's crew with the hours in hand (riding the positioning to the gateway they rested 9:57 after
    // it left 3 min late, and the tour went without them).
    // (v0.27.4 a crew change rides our own aircraft out when it lands them rested for their own first duty: the
    // opening team on the ferry, rather than airline seats for the change day.)
    const own = change ? rep0 - cabinEarly(g, p, d) : rep;
    if (ride.sta + rideRest + (tour ? OUT_REST_BUFFER : 0) <= own || x.fdp <= x.max) return { plan: ride, why: null };
  }
  // v0.12.1 (review) the fallback `exact` may be a seat that does not exist (inside a closure): never workable then.
  // v0.27.4 a departure our crew already hold, up to JOIN_EARLY before the ticket's own and still landing rested (or
  // within the FDP): the seat is taken there (crew fly together where it costs nothing; else the plan's own seat).
  const join = (hi: Minute) => (rested >= first ? joinGroup(g, from, to, Math.max(first, hi - JOIN_EARLY), hi, blk, (s) => s <= rested || fits(s)) : null);
  if (early || change) {
    const j = early ? null : join(rested);
    if (j !== null) return { plan: mk(j), why: null };
    if (rested >= first && !ticketSlotOk(g, from, to, rested, rested + blk)) return { plan: mk(rested), why: `No ${from}–${to} seat lands in time` };
    return { plan: mk(rested), why: rested >= first ? null : `Rest at ${to} needed landing by ${at(rested + blk, g.now)}` };
  }
  const pref0 = hour(rep0 - OUT_BUFFER - blk, false);
  const pref = slotBefore(g, from, to, pref0, Math.max(first, exact), blk) ?? pref0;
  const prefFits = fits(pref) && ticketSlotOk(g, from, to, pref, pref + blk);
  if (pref >= first && prefFits) return { plan: mk(join(pref) ?? pref), why: null };
  if (rested >= first && ticketSlotOk(g, from, to, rested, rested + blk)) return { plan: mk(join(rested) ?? rested), why: null };
  const last = hour(rep - OUT_CONNECT - blk, false);
  let best: Minute | null = null;
  // (Speed: from ≠ to, only the route's departures among those hours: every other hour fails ticketSlotOk unseen.)
  const lo = Math.max(first, exact + 60);
  const hours: Minute[] = [];
  if (from !== to) hours.push(...departuresIn(from, to, lo, last));
  else for (let std = lo; std <= last; std += 60) hours.push(std);
  for (const std of hours) {
    if (!fits(std) || !ticketSlotOk(g, from, to, std, std + blk)) continue;
    if (best === null || Math.abs(rep0 - std - blk - OUT_BUFFER) <= Math.abs(rep0 - best - blk - OUT_BUFFER)) best = std;
  }
  if (best !== null) return { plan: mk(best), why: null };
  // Nothing works: the old best guess (same day if its FDP fits, else the day before) and the exact reason.
  const plan = mk(prefFits ? pref : rested);
  const t = (x: Minute) => at(x, g.now);
  const resting = free > g.now ? `Resting at ${from} until ${t(free)}; ` : '';
  const cap = (x: string) => (resting ? x : x[0].toUpperCase() + x.slice(1));
  if (last < first) {
    // (Rotations round: the earliest arrival is the next timetable departure's.)
    const arr = snapDeparture(from, to, first) + blk;
    // v0.12.1 (C7) never a deadline already past: a duty that has reported is joined later or not at all.
    if (rep - OUT_CONNECT <= g.now) return { plan, why: resting + cap(`earliest arrival ${to} ${t(arr)}${viaText(from, to, first, arr)}, after the crew reported (${t(rep)})`) };
    return { plan, why: resting + cap(`earliest arrival ${to} ${t(arr)}${viaText(from, to, first, arr)}, must land by ${t(rep - OUT_CONNECT)} (report ${t(rep)})`) };
  }
  const x = fdpOf(last);
  const over = x.fdp > x.max ? `${hm(x.fdp)} > ${hm(x.max)} max` : `${hm(x.fdp)}, within 30 min of ${hm(x.max)} max`;
  return { plan, why: resting + cap(`deadhead + duty FDP ${over}; rest at ${to} needed landing by ${t(exact + blk)}`) };
}

/**
 * Whether a booked ticket out (leaving `from` at std, block blk) still works for d as it now stands: the crew rest
 * after it, or the ticket and the duty fit one FDP (a duty moved later leaves an early ticket's crew waiting on duty).
 */
export function outStillFits(g: GameState, p: Pairing, d: Duty, from: string, std: Minute, blk: number): boolean {
  const to = g.flights[d.flightIds[0]]?.from ?? d.restAt;
  const rest = minRest({ dutyMin: blk + CHECKIN(), atHome: false, augmented: false, tzShift: tzDeltaH(p.base, to, d.report) });
  // Crew round (Nov 2026): against the fresh crew's own report on a duty that has reported (as outTicket plans it).
  const rep0 = d.report <= g.now && !d.done ? Math.max(d.report, freshReport(g, p, d)) : d.report;
  if (std + blk + rest <= rep0 - cabinEarly(g, p, d)) return true;
  const start = std - CHECKIN();
  return d.fdp + (d.report - start) <= fdpLimitAt(g, p, d, from, start).max + (d.discretion ?? 0);
}

/** The planned ticket out (outTicket's plan; workable when it can still be checked in: see outTicket). */
export function planOut(g: GameState, p: Pairing, d: Duty, from: string, early = false): TicketPlan {
  return outTicket(g, p, d, from, g.now, early).plan;
}

interface FlightScan {
  rev: number;
  /** Tickets and rides per crew member (commercial tickets scheduled, own legs scheduled or airborne). */
  tickets: Map<string, Flight[]>;
  /** Own empty legs still to fly, by from>to (rides; built on first use). */
  legs: Map<string, Flight[]> | null;
}
const scans = new WeakMap<GameState, FlightScan>();
/** Own legs that carry riders, with their riders when last seen (runtime; rebuilt by a full scan after a load). */
const riderLegs = new WeakMap<GameState, Map<string, string[]>>();
/** v0.12.1 rides lost since last taken (the leg cancelled or removed): leg id → its riders (runtime). */
const lostLegs = new WeakMap<GameState, Map<string, string[]>>();

export function noteRiders(g: GameState, f: Flight): void {
  riderSet(g).set(f.id, f.riders ?? []);
}

function riderSet(g: GameState): Map<string, string[]> {
  let s = riderLegs.get(g);
  if (!s) {
    riderLegs.set(g, (s = new Map()));
    for (const f of Object.values(g.flights)) if (f.riders?.length) s.set(f.id, f.riders);
  }
  return s;
}

/** v0.12.1 our legs carrying riders now (scheduled, airborne or just flown). */
export function rideLegIds(g: GameState): string[] {
  flightScan(g);
  return [...riderSet(g).keys()];
}

/**
 * v0.12.1 our legs that carried riders and are gone (removed: a cancelled positioning leg) or cancelled since the last
 * call, with the riders they carried; the scan forgets them. The roster re-plans those crew (roster.ts settleRides).
 */
export function takeLostRides(g: GameState): Map<string, string[]> {
  flightScan(g);
  const s = riderSet(g);
  for (const [id, was] of s) {
    const f = g.flights[id];
    if (f && f.status !== 'cancelled') continue;
    if (was.length || f?.riders?.length) {
      let m = lostLegs.get(g);
      if (!m) lostLegs.set(g, (m = new Map()));
      m.set(id, [...new Set([...was, ...(f?.riders ?? [])])]);
    }
    s.delete(id);
  }
  const out = lostLegs.get(g) ?? new Map<string, string[]>();
  lostLegs.delete(g);
  return out;
}

/** Tickets per crew member, once per flight revision (ticket and ride changes always bump it). */
function flightScan(g: GameState): FlightScan {
  let sc = scans.get(g);
  if (sc && sc.rev === flightsRev(g)) return sc;
  sc = { rev: flightsRev(g), tickets: new Map(), legs: null };
  for (const f of deadheadFlights(g)) if (f.status === 'scheduled') for (const id of f.crewIds) push(sc.tickets, id, f);
  const riders = riderSet(g);
  for (const [id, was] of [...riders]) {
    const f = g.flights[id];
    // v0.12.1 a leg gone or cancelled with riders aboard is kept for takeLostRides (their crew are re-planned).
    if (!f || f.status === 'cancelled') {
      if (!was.length && !f?.riders?.length) riders.delete(id);
      continue;
    }
    if (!f.riders?.length || f.status === 'done') riders.delete(id);
    else {
      if (was !== f.riders) riders.set(id, f.riders);
      if (f.status === 'scheduled' || f.status === 'enroute') for (const c of f.riders) push(sc.tickets, c, f);
    }
  }
  scans.set(g, sc);
  return sc;
}

// ---------- rides on our own flights ----------

/**
 * v0.12.1 clients whose passengers our crew never sit among: deportation and security flights, a head of state's
 * aircraft, troops, evacuees and stretcher patients. Every other client (the wet-lease client sells the seats, a
 * charterer pays for the aircraft) lets crew ride in seats nobody bought.
 */
const NO_RIDE: ReadonlySet<Archetype> = new Set<Archetype>(['deportation', 'vip', 'troopRotation', 'evacuation', 'medical']);

/** v0.12.1 a revenue leg our crew may ride as passengers: our aircraft flies it and its client allows it. Pure. */
export function ridesAllowed(g: GameState, f: Flight): boolean {
  if (f.kind === 'positioning' || f.kind === 'ferry') return !!f.aircraftId;
  if ((f.kind !== 'revenue' && f.kind !== 'techstop') || !f.aircraftId || f.operatedBy) return false;
  const c = f.contractId ? g.contracts[f.contractId] : undefined;
  return !c || !NO_RIDE.has(c.archetype);
}

/** Passengers on a revenue leg: those booked, else a typical 85 % load (a wet lease's client sells the seats). Pure. */
export const paxOn = (g: GameState, f: Flight): number => f.pax ?? Math.round((f.aircraftId ? g.fleet[f.aircraftId]?.cabin.total ?? 0 : 0) * 0.85);

/**
 * v0.12.1 seats our crew can ride in on one of our own legs, before its riders: an empty leg's whole cabin, a revenue
 * leg's seats on sale (the cabin less crew rest seats and crew beyond the crew seats: crewInPaxSeats) less its
 * passengers. 0 when crew may not ride it. Pure.
 */
export function rideSeats(g: GameState, f: Flight): number {
  if (!ridesAllowed(g, f)) return 0;
  if (f.kind === 'positioning' || f.kind === 'ferry') return g.fleet[f.aircraftId!]?.cabin.total ?? 0;
  return Math.max(0, sellableSeats(g, f.id) - paxOn(g, f));
}

/** v0.12.1 seats still free for more riders (rideSeats less those already riding). Pure. */
export const rideRoom = (g: GameState, f: Flight): number => rideSeats(g, f) - (f.riders?.length ?? 0);

/**
 * v0.12.1 our crew riding one of our passenger flights, for the flight's detail: '4 (seats 12 free)'; null on other
 * legs or with nobody riding. Pure.
 */
export function ridersText(g: GameState, f: Flight): string | null {
  const n = f.riders?.length ?? 0;
  if (!n || (f.kind !== 'revenue' && f.kind !== 'techstop')) return null;
  return `${n} (seats ${Math.max(0, rideRoom(g, f))} free)`;
}

/** v0.12.1 a ride on one of our revenue legs (passengers aboard), not an empty positioning or ferry leg. */
export const revenueRide = (f: Pick<Flight, 'kind'>): boolean => f.kind === 'revenue' || f.kind === 'techstop';

function rideLegs(g: GameState): Map<string, Flight[]> {
  const sc = flightScan(g);
  if (sc.legs) return sc.legs;
  sc.legs = new Map();
  for (const id of Object.keys(g.fleet)) {
    // v0.12.1 revenue legs too (seats free, the client allows it: rideRoom is read when one is picked).
    for (const f of flightsOf(g, id)) if (f.kind !== 'deadhead' && f.status === 'scheduled' && f.aircraftId === id && ridesAllowed(g, f)) push(sc.legs, `${f.from}>${f.to}`, f);
  }
  return sc.legs;
}

/**
 * Our own leg from → to (an empty leg, or v0.12.1 a revenue leg with a free seat) that lands at least an hour before
 * the duty reports (and not more than two days before), latest first: riding it is preferred to a ticket (DESIGN
 * §5.3). Not legs of the duty itself.
 */
/** v0.27.4 landing at a beats landing at b for a crew change by `by`: before it beats after it, then the nearer one. */
const closerTo = (by: Minute, a: Minute, b: Minute): boolean => ((a <= by) !== (b <= by) ? a <= by : Math.abs(a - by) < Math.abs(b - by));

function rideTo(g: GameState, from: string, to: string, d: Duty, free: Minute, by?: Minute): TicketPlan | null {
  // (v0.27.4 `by`: a crew change rides from two days before the change day, its first duty days after it or not.)
  const low = Math.min(d.report, by ?? d.report) - 2 * 1440;
  let best: Flight | null = null;
  for (const f of rideLegs(g).get(`${from}>${to}`) ?? []) {
    if (f.status !== 'scheduled' || f.dutyId === d.id || f.std - CHECKIN() < free || f.sta > d.report - 60 || f.sta < low) continue;
    // (A crew change: the last leg landing by the change day, else the first after it, so every set takes the same one:
    // the opening team the aircraft's own positioning out.)
    if (best && (by === undefined ? f.sta <= best.sta : !closerTo(by, f.sta, best.sta))) continue;
    if (rideRoom(g, f) < 1) continue;
    best = f;
  }
  return best ? { from, to, std: best.std, sta: best.sta, rideId: best.id } : null;
}

/**
 * v0.12.1 check-in for a ride home on our flight `f` after duty d: none when it is the next leg of the aircraft the crew
 * just brought in, leaving within 2 h of release (they stay aboard, or wait at the gate); else an airline's. Pure.
 */
export function rideCheckIn(g: GameState, f: Flight, d: Duty): number {
  const last = g.flights[d.flightIds[d.flightIds.length - 1]];
  return last && f.kind !== 'deadhead' && last.aircraftId === f.aircraftId && f.from === d.restAt && f.std >= d.release && f.std - d.release <= 120 ? 0 : CHECKIN();
}

/** v0.12.1 the longest a ride home may leave after the airline ticket it replaces (a night at the hotel at most). */
export const RIDE_HOME_WAIT = 12 * 60;
/** v0.17.2 the longest wait at the gate for an empty leg home straight after the duty. */
export const RIDE_EMPTY_WAIT = 3 * 60;
/** v0.17.2 the longest day, report to landing home, riding an empty leg home straight on. */
export const RIDE_EMPTY_DAY = 28 * 60;

/**
 * v0.12.1 our own passenger flights (v0.17.2 and empty legs) d.restAt → `to` the crew could ride home after duty d instead of `ticket`
 * (planHome's), earliest first: checked in after release, and as planHome reads a ticket: straight on when the day
 * stays within 13 h, else after minimum rest; leaving no later than RIDE_HOME_WAIT after the ticket. At most `n`. Pure.
 */
export function ridesHome(g: GameState, d: Duty, to: string, ticket: TicketPlan, early = 0, n = 2, change?: Minute): TicketPlan[] {
  const from = d.restAt;
  if (from === to) return [];
  const legs = rideLegs(g).get(`${from}>${to}`);
  if (!legs) return [];
  const rest = minRest({ dutyMin: d.release - d.report + early, atHome: false, augmented: d.augment > 0, tzShift: tzDeltaH(to, from, d.release), extended: !!d.ext });
  const ok: Flight[] = [];
  for (const f of legs) {
    // v0.17.2 (player's report: the crew who flew TRN–GRU took an airline home the next night while our own empty
    // GRU–LIS left 48 min after they landed) our empty legs home too, not only passenger flights.
    const empty = f.kind === 'positioning' || f.kind === 'ferry';
    if (f.status !== 'scheduled' || (!revenueRide(f) && !empty) || f.dutyId === d.id || f.std - rideCheckIn(g, f, d) < d.release || f.std > ticket.std + RIDE_HOME_WAIT) continue;
    // Straight on when the day stays within 13 h, else after minimum rest; on an empty leg (the whole cabin to sleep in)
    // straight on from the gate within RIDE_EMPTY_WAIT, the day to landing home at most RIDE_EMPTY_DAY (positioning after
    // the last sector is duty, not FDP: ORO.FTL.215; the rest at home after it is at least as long: ORO.FTL.235).
    // (v0.17.2 and never days after the duty: a tour's ticket home waits at the period's end, but a ride days later is
    // the ride of a later duty that may still come; attached to this one it read as a second duty over the next ones.)
    // (v0.27.4 `change`: the crew change flies home together on the change day, rides from it on included.)
    if (change !== undefined ? f.std < change : f.std > d.release + rest + CHECKIN() + RIDE_HOME_WAIT) continue;
    const day = f.sta - d.report + early;
    // (Not after a planned extension: its longer rest after is the extended day's own; sitting up through the night on
    // top of it is no sensible way home.)
    const straightEmpty = empty && !d.ext && f.std - d.release <= RIDE_EMPTY_WAIT && day <= RIDE_EMPTY_DAY;
    if (day > 13 * 60 && f.std - CHECKIN() < d.release + rest && !straightEmpty) continue;
    if (rideRoom(g, f) < 1) continue;
    ok.push(f);
  }
  // (A crew change: our own empty leg first, the whole team on the aircraft going home.)
  const emptyFirst = (f: Flight) => (change !== undefined && !revenueRide(f) ? 0 : 1);
  ok.sort((a, b) => emptyFirst(a) - emptyFirst(b) || a.std - b.std || (a.id < b.id ? -1 : 1));
  return ok.slice(0, n).map((f) => ({ from, to, std: f.std, sta: f.sta, rideId: f.id }));
}

/**
 * v0.12.1 our own passenger flight `from` → `to` with a free seat, leaving from `std` (a ticket home's departure) to
 * RIDE_HOME_WAIT after it, earliest first, that `ok` accepts (sendHome: crew left away without a plan). Pure.
 */
export function rideHomeFrom(g: GameState, from: string, to: string, std: Minute, ok: (f: Flight) => boolean): Flight | null {
  for (const f of [...(rideLegs(g).get(`${from}>${to}`) ?? [])].sort((a, b) => a.std - b.std || (a.id < b.id ? -1 : 1))) {
    // (v0.17.2 our empty legs too.)
    if (f.status !== 'scheduled' || (!revenueRide(f) && f.kind !== 'positioning' && f.kind !== 'ferry') || f.std < std || f.std > std + RIDE_HOME_WAIT || f.std - CHECKIN() <= g.now || rideRoom(g, f) < 1 || !ok(f)) continue;
    return f;
  }
  return null;
}

/**
 * Ticket home after the last duty: same day when the whole duty stays within 13 h, else after minimum rest (after a
 * planned extension +4 h, or +2 h with `extCut` 2 h when the crew member took the +2 h before option: ORO.FTL.205(d)).
 */
export function planHome(d: Duty, to: string, early = 0, extCut = 0, base?: string): TicketPlan {
  // v0.7.2 `early`: the cabin crew's earlier report (one ticket for the whole crew: the longest day sets the rest).
  const from = d.restAt;
  const blk = dhBlock(from, to);
  // Rotations round: on the route's timetable (the next departure).
  const std = snapDeparture(from, to, hour(d.release + 60, true));
  if (std + blk - d.report + early <= 13 * 60) return { from, to, std, sta: std + blk };
  // v0.27.3 the rest is the one the crew member's timeline asks (its time zones read from their home base): a first
  // officer based in Lisbon on a Minneapolis tour got a ticket home after 10 h at Iqaluit where 14 h are due, and the
  // plan read illegal (CVE1063, 25 Nov 2028).
  const tz = Math.max(tzDeltaH(to, from, d.release), base ? tzDeltaH(base, from, d.release) : 0);
  const rest = minRest({ dutyMin: d.release - d.report + early, atHome: false, augmented: d.augment > 0, tzShift: tz, extended: !!d.ext }) - (d.ext ? extCut : 0);
  const std2 = snapDeparture(from, to, hour(d.release + rest + CHECKIN(), true));
  return { from, to, std: std2, sta: std2 + blk };
}

/**
 * Rotations round: on a one-duty trip whose ticket out joins the duty's day (it lands too close to the report to rest),
 * the day runs from the ticket's check-in: the rest the ticket home waits for is measured from there (planHome's
 * `early`). Before, the ticket home left 11:30 after a 12:30 day and the whole plan read illegal. Pure.
 * Player bot round: shared by every planHome caller (a re-plan of the way home after a delay sized the rest on the
 * duty alone, kept the morning ticket, and the re-check then took the whole crew off a legal day: bot seed 2 TB954).
 */
export function outExtra(out: TicketPlan | null, duties: readonly Duty[]): number {
  if (!out || duties.length !== 1 || out.rideId) return 0;
  const first = duties[0];
  return outMerges(out, first.report) ? Math.max(0, first.report - (out.std - BAL.deadheadCheckIn)) : 0;
}

/** Ticket home leaving `wait` after release (a recovery rest at the hotel before positioning home). */
export function planHomeAfter(d: Duty, to: string, wait: number): TicketPlan {
  const std = snapDeparture(d.restAt, to, hour(d.release + wait + CHECKIN(), true));
  return { from: d.restAt, to, std, sta: std + dhBlock(d.restAt, to) };
}

// ---------- segs ----------

export function ctxOf(g: GameState, c: CrewMember): TimelineCtx {
  return {
    base: c.base, restUntil: c.restUntil, lastRecovery: c.lastRecovery, blockYear: c.blockYear, blockYearOf: c.blockYearOf ?? yearOf(g.now),
    freeSince: c.log.length ? undefined : c.restUntil - 12 * 60, loc: c.loc, now: g.now, block12m: block12m(c, g.now),
    twoDays: c.twoDays, workEnd: c.log.length ? c.log[c.log.length - 1].end : c.restUntil - 12 * 60, rot: c.rot, tzBack: c.tzBack,
  };
}

/** v0.7.1: check-in before a ride: the FBO's 30 min for a chartered jet, the airline's for a ticket. */
export const checkInOf = (t: TicketPlan): number => ((t as Partial<Flight>).charter ? BAL.crewControl.jet.checkInMin : CHECKIN());

export function posSeg(t: TicketPlan, c: CrewMember, fresh = false): Seg {
  // v0.19.3 travel inside annual leave: it moves them, nothing more (no rest after it; evalSegs folds it).
  if ((t as Partial<Flight>).leaveTrip) return mkSeg({ kind: 'pos', start: t.std - checkInOf(t), end: t.sta, fdp: 0, maxFdp: 0, block: 0, sectors: 0, aug: false, disruptive: false, rest: 0, at: t.to, from: t.from, dutyId: undefined, ticketId: (t as Partial<Flight>).id, fresh, leave: true });
  return mkSeg({ kind: 'pos', start: t.std - checkInOf(t), end: t.sta, fdp: 0, maxFdp: 0, block: 0, sectors: 0, aug: false, disruptive: false, rest: posRest(t, t.to === c.base, tzDeltaH(c.base, t.to, t.sta)), at: t.to, from: t.from, dutyId: undefined, ticketId: (t as Partial<Flight>).id, fresh });
}

/** A ticket already flown on its own is in the crew log (onFlightArrCrew); only merged ones still shape the duty. */
const flown = (t: TicketPlan): boolean => (t as Partial<Flight>).status === 'done';

/** Minimum rest after a duty that started at `start` and ends at `e` in `a` (home base `base`). */
const restAfterAt = (start: Minute, base: string, augmented: boolean, e: Minute, a: string, extended = false) => minRest({ dutyMin: e - start, atHome: a === base, augmented, tzShift: tzDeltaH(base, a, e), extended });

/**
 * Segs of duty d (pairing p) for crew c, with its out/home tickets: a ticket arriving less than minimum rest
 * before report is part of the FDP (F7); one leaving within 10 h of release extends the duty; others are
 * separate positioning segs.
 */
/** v0.7.3 dutySegs memo per duty (the hot path of the roster): segs are read-only, so cached ones are shared. */
interface SegMemo { v: (string | number)[]; segs: Seg[] }
const dutySegMemo = new WeakMap<Duty, SegMemo[]>();
/** The inputs of one call, filled in place (no allocation on a hit; copied into the memo on a miss). */
const KEY: (string | number)[] = [];
function fillKey(g: GameState, c: CrewMember, p: Pairing, d: Duty, out: TicketPlan | null, home: TicketPlan | null, fresh: boolean): number {
  const rest = p.aircraftId ? g.fleet[p.aircraftId]?.rest : undefined;
  const f0 = g.flights[d.flightIds[0]];
  const o = out as Partial<Flight> | null;
  const h = home as Partial<Flight> | null;
  let i = 0;
  KEY[i++] = (isCabin(c) ? 1 : 0) + (fresh ? 2 : 0) + (d.ext ? 4 : 0) + (d.split ? 8 : 0) + (standsBy(g, p, d, c.id) ? 16 : 0);
  KEY[i++] = c.base; KEY[i++] = p.base; KEY[i++] = d.restAt; KEY[i++] = f0?.from ?? ''; KEY[i++] = f0?.status ?? ''; KEY[i++] = p.aircraftId ?? '';
  KEY[i++] = d.ev; KEY[i++] = d.flightsEv; KEY[i++] = d.report; KEY[i++] = d.release; KEY[i++] = d.fdp; KEY[i++] = d.maxFdp; KEY[i++] = d.discretion ?? 0; KEY[i++] = d.cabinEarly ?? -1;
  KEY[i++] = d.augment; KEY[i++] = d.sectors; KEY[i++] = d.flightIds.length; KEY[i++] = p.start; KEY[i++] = rest?.fc?.cls ?? 0; KEY[i++] = rest?.cc?.cls ?? 0;
  KEY[i++] = joinedAt(g, p, c.id, d); KEY[i++] = d.logged && loggedFor(d, c.id) ? d.logged.min : 0;
  KEY[i++] = o ? o.id ?? '' : '-'; KEY[i++] = o?.from ?? ''; KEY[i++] = o?.to ?? ''; KEY[i++] = o?.status ?? ''; KEY[i++] = o?.std ?? -1; KEY[i++] = o?.sta ?? -1;
  KEY[i++] = h ? h.id ?? '' : '-'; KEY[i++] = h?.from ?? ''; KEY[i++] = h?.to ?? ''; KEY[i++] = h?.status ?? ''; KEY[i++] = h?.std ?? -1; KEY[i++] = h?.sta ?? -1;
  return i;
}

export function dutySegs(g: GameState, c: CrewMember, p: Pairing, d: Duty, out: TicketPlan | null, home: TicketPlan | null, fresh = false): Seg[] {
  // Every input of dutySegsRaw (ids, places, flags, times, limits), compared in place.
  const n = fillKey(g, c, p, d, out, home, fresh);
  let list = dutySegMemo.get(d);
  if (list) {
    outer: for (const m of list) {
      for (let i = 0; i < n; i++) if (m.v[i] !== KEY[i]) continue outer;
      // The duty's block changes as its legs land (actual block times): read fresh. v0.9 round 3 speed: the cached list
      // itself when nothing changed (callers only read it or copy its segs into their own arrays).
      const block = dutyBlock(g, d);
      let same = true;
      // (Bug 1108b: a standby-share seg, the station's reserve or relief pilot, flies nothing.)
      for (const x of m.segs) if (x.kind === 'duty' && x.share === undefined && x.block !== block) same = false;
      // v0.9 round 4 speed: the updated list is kept (segsOf's dependency check reads the list by identity).
      if (!same) m.segs = m.segs.map((x) => (x.kind === 'duty' && x.share === undefined && x.block !== block ? { ...x, block } : x));
      return m.segs;
    }
  }
  const v = KEY.slice(0, n);
  const segs = dutySegsRaw(g, c, p, d, out, home, fresh);
  if (!list) dutySegMemo.set(d, (list = []));
  if (list.length >= 8) list.shift();
  list.push({ v, segs });
  return segs;
}

/**
 * v0.9 round 4 (§Y.1): the report of a crew member who takes a seat after the duty reported: their own check-in for
 * the held departure (never the hours the first crew waited at the gate), and never before now. Pure.
 * (Crew round, Nov 2026: moved here from rosterActions.ts so the timeline reads it for candidates too.)
 */
export function freshReport(g: GameState, p: Pairing, d: Duty, f = g.flights[d.flightIds[0]]): Minute {
  if (!f) return g.now;
  // Crew round (Nov 2026): never more than the type's report lead. A reported duty whose first leg was retimed (an AOG
  // moved it 9 h, the report kept) read the whole 9 h as the fresh crew's check-in, so "even a fresh crew would be over
  // the limit" and no replacement was ever offered.
  const lead = reportMinutes(typeIdOf(g, p)).report;
  const checkIn = f.id === d.flightIds[0] && f.std > d.report ? Math.min(lead, f.std - d.report) : lead;
  return Math.max(g.now, f.std + f.delay - checkIn);
}

/**
 * v0.9 round 4 (§Y.1): the report of crew member `crewId` on duty d: the slot's own `from` when they joined after the
 * duty reported. Crew round (Nov 2026): a candidate not seated yet on a duty that has reported (held at the gate) is
 * read from their own check-in for the held departure too (freshReport), as the replacement they would become: judged
 * from the duty's report hours ago, nobody could ever take a seat the gate or a re-roster emptied.
 */
function joinedAt(g: GameState, p: Pairing, crewId: string, d: Duty): Minute {
  for (const s of p.slots) {
    if (s.crewId !== crewId) continue;
    const f = s.from;
    return f !== undefined && f > d.report ? f : d.report;
  }
  return d.report <= g.now && !d.done ? Math.max(d.report, freshReport(g, p, d)) : d.report;
}

/**
 * Bug 1108b #3 (the player's VN6000: "why do we have two captains on this flight?"): a far base's reserve (crew/farBase.ts,
 * a spare captain and purser with the station's set) is not operating crew. They stay at the station on hotel standby
 * while the set flies, and step in only when someone falls sick (promoteSpares moves them to the empty seat).
 */
export const reserveSeat = (p: Pairing, crewId: string): boolean => p.slots.some((s) => s.crewId === crewId && !!s.reserve);

/**
 * Bug 1108b #3: the crew seated on p who do not fly duty d and stand by at the station instead: a far base's reserve on
 * every duty, and on a tour's plain day from its base (no in-flight rest: CP7040 MNL–KIX–MNL, 10:25 of 11:15) the
 * relief pilots the set carries for its augmented days. The duty's pilots are the first captain's seat, the first first
 * officer's seat, then the next pilot seats in order up to 2 + its augmentation (a seat that empties hands the day to
 * the next pilot on station). Pure.
 */
export function standsBy(g: GameState, p: Pairing, d: Duty, crewId: string): boolean {
  let seat: CrewSlot | undefined;
  for (const s of p.slots) if (s.crewId === crewId) seat = s;
  if (!seat) return false;
  // Already flown with the set on this duty (a save from before the reserve stood by, or a seat that changed mid-duty):
  // they stay with the set to the end of the duty, never left at an outstation.
  if (d.flightIds.some((fid) => { const f = g.flights[fid]; return !!f && f.status !== 'scheduled' && f.status !== 'cancelled' && (f.crewIds.includes(crewId) || aboard(f, crewId)); })) return false;
  if (seat.reserve) return true;
  if ((seat.role !== 'CPT' && seat.role !== 'FO') || !p.tour) return false;
  const pilots = p.slots.filter((s) => s.crewId && !s.reserve && (s.role === 'CPT' || s.role === 'FO'));
  const need = 2 + d.augment;
  if (pilots.length <= need) return false;
  const op = new Set<CrewSlot>();
  const cpt = pilots.find((s) => s.role === 'CPT');
  const fo = pilots.find((s) => s.role === 'FO');
  if (cpt) op.add(cpt);
  if (fo) op.add(fo);
  for (const s of pilots) {
    if (op.size >= need) break;
    op.add(s);
  }
  // One of the duty's pilots flies it wherever the set is (a captain who took the seat at the outstation after the
  // set's last leg: cur1212, QF7001 NAN–SYD flew with one pilot when he was read as a relief pilot left at Sydney).
  if (op.has(seat)) return false;
  // Debug round (Dec 2026): a relief pilot is where they stood by. A leg of this duty already left without them: they
  // stay at the station for the rest of it; and the set away from the station after a duty they stood by for: they
  // join it again only where it leaves the station (the player's save: KQ2020 NBO–BOM diverted to Goa, the duty now
  // ended in Mumbai and the relief first officer, still at Nairobi, was put on GOI–BOM and BOM–NBO).
  if (d.flightIds.some((fid) => { const f = g.flights[fid]; return !!f && (f.status === 'enroute' || f.status === 'done'); })) return true;
  const st = reserveStation(g, p, d);
  if ((g.flights[d.flightIds[0]]?.from ?? d.restAt) !== st && awayWithout(g, p, d, crewId, st)) return true;
  if (d.restAt !== st || (g.flights[d.flightIds[0]]?.from ?? d.restAt) !== st) return false;
  return true;
}

/**
 * Debug round (Dec 2026): the set is away from station `st` at the start of duty d and crewId was left there: the
 * trip's duty before d ended away from `st` and they stood by for it (standsBy). Pure.
 */
function awayWithout(g: GameState, p: Pairing, d: Duty, crewId: string, st: string): boolean {
  let prev: Duty | undefined;
  for (const id of p.dutyIds) {
    const x = g.duties[id];
    if (x && x !== d && x.report < d.report && (!prev || x.report > prev.report)) prev = x;
  }
  return !!prev && prev.restAt !== st && standsBy(g, p, prev, crewId);
}

/** Where a reserve stands by for duty d: the deployment's base, else the duty's departure. */
export const reserveStation = (g: GameState, p: Pairing, d: Duty): string =>
  (p.deploymentId && g.deployments[p.deploymentId]?.base) || g.flights[d.flightIds[0]]?.from || d.restAt;

/**
 * A reserve's time on duty d, read by the standby rules (CS FTL.1.225(b)): hotel standby at the station for the duty's
 * hours, a quarter of it counted towards the 7/14/28-day duty, no flying, no FDP, and the rest after an uncalled standby
 * (10 h away) unless a ticket takes them on (a call for positioning). A 'duty' seg so the day plan keeps it a working
 * day, with the standby's numbers; their tickets out and home are their own segs.
 */
function reserveSegs(g: GameState, c: CrewMember, p: Pairing, d: Duty, out: TicketPlan | null, home: TicketPlan | null, fresh: boolean): Seg[] {
  const segs: Seg[] = [];
  const at = reserveStation(g, p, d);
  let start = d.report;
  if (out) {
    if (!flown(out)) segs.push({ ...posSeg(out, c, fresh), dutyId: d.id });
    // (Landing close to the report: the standby starts once the rest after the ticket is over.)
    start = Math.max(start, out.sta + posRest(out, false));
  }
  let end = Math.max(start + 1, d.release);
  let rest = minRest({ dutyMin: 0, atHome: at === c.base, augmented: false, tzShift: 0 });
  if (home && home.std - checkInOf(home) < end + rest) {
    end = Math.max(start + 1, Math.min(end, home.std - checkInOf(home)));
    rest = 0;
  }
  segs.push(mkSeg({
    kind: 'duty', start, end, fdp: 0, maxFdp: 24 * 60, block: 0, sectors: 0, aug: false, disruptive: false, share: sbyShare('hotel'),
    rest, at, from: at, dutyId: d.id, fresh,
  }));
  if (home && !flown(home)) segs.push({ ...posSeg(home, c, fresh), dutyId: d.id });
  return segs;
}

/** v0.23.1 whether crew member `id` starts duty d on record at its later logged report (crew/logLater.ts): the crew whose limit it hides. */
export const loggedFor = (d: Duty, id: string): boolean => !!d.logged && (!d.logged.crewIds || d.logged.crewIds.includes(id));

function dutySegsRaw(g: GameState, c: CrewMember, p: Pairing, d: Duty, out: TicketPlan | null, home: TicketPlan | null, fresh: boolean): Seg[] {
  if (standsBy(g, p, d, c.id)) return reserveSegs(g, c, p, d, out, home, fresh);
  const segs: Seg[] = [];
  const dep = g.flights[d.flightIds[0]]?.from ?? d.restAt;
  const early = isCabin(c) ? cabinEarly(g, p, d) : 0;
  // A replacement who joined after the report has a shorter day from their own report (its own Table 2 limit).
  const rep = joinedAt(g, p, c.id, d);
  const own = rep - d.report;
  // v0.23.1 a later report time logged on the roster (crew/logLater.ts): d.fdp is the day on record (from the logged
  // report); the crew aboard from the report start their day on record that much later (rest before it, the log), a
  // crew member who joined later keeps their own report. (Final debug round: only the crew whose limit it hides; the
  // others on the duty are planned from their real report, so no standby or rest of theirs is fitted to the logged one.)
  const logged = d.logged?.min ?? 0;
  const adj = own || !loggedFor(d, c.id) ? 0 : logged;
  let start = rep - early;
  let fdp = d.fdp + logged - own + early;
  let max = (own ? fdpLimitAt(g, p, d, dep, rep).max : d.maxFdp) + (d.discretion ?? 0) + early;
  let tz = referenceTime(p.base, dep, Math.min(tripStartOf(g, p), rep), rep).tz;
  let from = dep;
  let mergedOut: Seg['out'];
  if (out) {
    if (rep - out.sta < posRest(out, false)) {
      mergedOut = { id: (out as Partial<Flight>).id, to: dep, start, fdp, maxFdp: max, disruptive: isDisruptive(tz, start, d.release) };
      start = out.std - checkInOf(out);
      from = out.from;
      fdp = d.fdp + logged - own + (rep - start);
      const lim = fdpLimitAt(g, p, d, out.from, start);
      max = lim.max + (d.discretion ?? 0) + early;
      tz = lim.ref.tz;
    } else if (!flown(out)) segs.push({ ...posSeg(out, c, fresh), dutyId: d.id });
  }
  let end = d.release;
  let at = d.restAt;
  let tail: Seg | null = null;
  let merged: Seg['home'];
  if (home) {
    if (home.std - d.release < 600) {
      merged = { id: (home as Partial<Flight>).id, from: d.restAt, std: home.std, release: d.release, rest: restAfterAt(start, c.base, d.augment > 0, d.release, d.restAt, !!d.ext) };
      end = home.sta;
      at = home.to;
    } else if (!flown(home)) tail = { ...posSeg(home, c, fresh), dutyId: d.id };
  }
  if (adj) {
    start += adj;
    fdp -= adj;
  }
  const k = disruptiveKinds(tz, start, end);
  segs.push(mkSeg({
    kind: 'duty', start, end, fdp, maxFdp: max, block: dutyBlock(g, d), sectors: d.sectors, aug: d.augment > 0,
    disruptive: k.early || k.late || k.night, early: k.early, late: k.late, night: k.night, ...(d.ext ? { ext: true } : {}), ...(d.split ? { split: true } : {}),
    rest: restAfterAt(start, c.base, d.augment > 0, end, at, !!d.ext), at, from, dutyId: d.id, fresh, home: merged, out: mergedOut,
  }));
  if (tail) segs.push(tail);
  return segs;
}

function ticketsFor(g: GameState, d: Duty, crewId: string, deps: unknown[]): { out: TicketPlan | null; home: TicketPlan | null } {
  let out: TicketPlan | null = null;
  let home: TicketPlan | null = null;
  deps.push(d.report, d.release);
  for (const fid of d.deadheadIds) {
    const f = g.flights[fid];
    deps.push(f ?? null);
    if (!f) continue;
    const on = aboard(f, crewId);
    deps.push(f.status, on, f.sta, f.std);
    if (f.status === 'cancelled' || !on) continue;
    // The latest ticket out and the earliest home: a duty can still list an older ticket already flown (MLA bot, Nov
    // 2027: a done positioning listed after the tour-out ticket hid it, and a home standby was planned over it).
    if (f.sta <= d.report) {
      if (!out || f.sta > out.sta) out = f;
    } else if (f.std >= d.release && (!home || f.std < home.std)) home = f;
  }
  return { out, home };
}

const bySeg = (a: Seg, b: Seg) => a.start - b.start || a.end - b.end;

/** A crew member's timeline: log, planned duties (with their tickets) and loose tickets; optionally without one pairing. */
/** v0.7: the log's segs, shared while the log array and its length stand (entries are never edited; segs are read-only). */
const logSegCache = new WeakMap<CrewMember['log'], { n: number; segs: Seg[] }>();
function logSegs(c: CrewMember): Seg[] {
  const hit = logSegCache.get(c.log);
  if (hit && hit.n === c.log.length) return hit.segs;
  const segs = c.log.map((e) => mkSeg({
    kind: 'log', start: e.start, end: e.end, fdp: e.fdp, maxFdp: Infinity, block: e.block, sectors: e.sectors, aug: e.augmented,
    disruptive: e.disruptive, rest: 0, at: '', dutyId: undefined, fresh: false, ext: e.ext, early: e.early, late: e.late, night: e.night,
  }));
  logSegCache.set(c.log, { n: c.log.length, segs });
  return segs;
}

/**
 * v0.9 round 3 speed: segsOf per crew member, per crew/flight revision and game minute (the key the crew read APIs
 * already use: control.ts memoOf, hr.ts availMemo), plus the standby list and the log (changed in place by the day
 * planner before it touches the revision). v0.9 round 4: the cached list itself is returned, shared read-only like
 * its segs (callers filter, merge or copy; none changes it in place).
 */
/**
 * v0.9 round 4 speed (§R.17): per crew member. A revision bump by another crew member's change no longer costs a
 * rebuild: an entry records everything its build read (`deps`: the pairings, duties, duty segs, tickets and scalars,
 * in reading order) and, when the crew or flight revision moved, the same walk reads them again and compares (a few
 * objects, no segs built). Entries that fail are dropped.
 *
 * v0.9 round 5 speed (§R.19): in two layers. The work layer (`WorkMemo`: the log, the duties and the tickets) is the
 * walk above; the standby layer (`SegsMemo`) lays the crew member's windows over it (addStandby) and is keyed on the
 * work entry, the standby list, its calls and the game minute's 28-day cut (`nowLo` / `nowHi`). The day planner
 * replaces nearly every crew member's standby list every day and a call-out or a fit replaces more: a third of all
 * timeline reads rebuilt the whole walk for a standby change alone; now only the overlay is laid again.
 */
interface WorkMemo { rev: number; frev: number; ex: string; log: unknown; logN: number; deps: unknown[]; segs: Seg[] }
interface SegsMemo { id: number; work: WorkMemo; nowLo: Minute; nowHi: Minute; sby: unknown; sbyN: number; calls: (Minute | undefined)[]; segs: Seg[] }
const workMemo = new WeakMap<CrewMember, WorkMemo[]>();
const segsMemo = new WeakMap<CrewMember, SegsMemo[]>();
/** A cached list → its entry (check.ts planCrew's memo keys on it: the base is the same while the entry stands). */
const segsTag = new WeakMap<Seg[], SegsMemo>();
let segsIds = 0;
export const segsTagOf = (segs: Seg[]): number | undefined => segsTag.get(segs)?.id;

/** The work layer: the log's segs, the duties' and the loose tickets', sorted (no standby). */
function workOf(g: GameState, c: CrewMember, ex: string): WorkMemo {
  const rev = crewRev(g);
  const frev = flightsRev(g);
  let list = workMemo.get(c);
  if (list) {
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m.ex !== ex || m.log !== c.log || m.logN !== c.log.length) continue;
      if (m.rev !== rev || m.frev !== frev) {
        if (!sameDeps(g, c, m)) {
          list.splice(i--, 1);
          continue;
        }
        m.rev = rev;
        m.frev = frev;
      }
      return m;
    }
  }
  const deps: unknown[] = [];
  const segs = logSegs(c).slice();
  walk(g, c, ex, deps, segs);
  const m: WorkMemo = { rev, frev, ex, log: c.log, logN: c.log.length, deps, segs };
  if (!list) workMemo.set(c, [m]);
  else {
    if (list.length >= 4) list.shift();
    list.push(m);
  }
  return m;
}

/** The standby windows' calls as read by addStandby (a call is written on the window in place). */
function sameCalls(m: SegsMemo, sby: CrewMember['standby']): boolean {
  const calls = m.calls;
  if (!sby) return calls.length === 0;
  if (calls.length !== sby.length) return false;
  for (let i = 0; i < sby.length; i++) if (sby[i].calledAt !== calls[i]) return false;
  return true;
}

export function segsOf(g: GameState, c: CrewMember, excludePairing?: string): Seg[] {
  const work = workOf(g, c, excludePairing ?? '');
  const now = g.now;
  let list = segsMemo.get(c);
  if (list) {
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m.work !== work || m.sby !== c.standby || m.sbyN !== (c.standby?.length ?? 0) || now <= m.nowLo || now > m.nowHi) continue;
      if (!sameCalls(m, c.standby)) {
        list.splice(i--, 1);
        continue;
      }
      return m.segs;
    }
  }
  const segs = work.segs.slice();
  const b = addStandby(g, c, segs);
  const calls: (Minute | undefined)[] = [];
  for (const w of c.standby ?? []) calls.push(w.calledAt);
  const m: SegsMemo = { id: ++segsIds, work, nowLo: b.lo, nowHi: b.hi, sby: c.standby, sbyN: c.standby?.length ?? 0, calls, segs };
  if (!list) segsMemo.set(c, [m]);
  else {
    if (list.length >= 4) list.shift();
    list.push(m);
  }
  segsTag.set(segs, m);
  return segs;
}

const DEPS: unknown[] = [];
function sameDeps(g: GameState, c: CrewMember, m: WorkMemo): boolean {
  DEPS.length = 0;
  // (Speed: the walk stops at the first input that differs, before the later duties' segs are looked up.)
  if (!walk(g, c, m.ex, DEPS, null, m.deps)) return false;
  const d = m.deps;
  if (DEPS.length !== d.length) return false;
  for (let i = 0; i < d.length; i++) if (DEPS[i] !== d[i]) return false;
  return true;
}

/**
 * The work build (into `segs`: the log's segs, the duties' and the loose tickets', sorted) or, with null, only its
 * inputs (`deps`): one walk, so the dependency list always matches what the build read. Standby is the overlay's
 * (segsOf, addStandby).
 */
function walk(g: GameState, c: CrewMember, ex: string, deps: unknown[], segs: Seg[] | null, was?: unknown[]): boolean {
  let k = 0;
  /** With `was` (a dependency check): the inputs read so far still match it. */
  const same = (): boolean => {
    if (!was) return true;
    for (; k < deps.length; k++) if (k >= was.length || deps[k] !== was[k]) return false;
    return true;
  };
  const ix = crewIx(g);
  const own = new Set<string>();
  const ps = ix.pairingsOf.get(c.id);
  deps.push(c.base, ps ? ps.length : 0);
  for (const p of ps ?? []) {
    deps.push(p, p.id, p.dutyIds.length);
    for (const did of p.dutyIds) {
      const d = g.duties[did];
      deps.push(d ?? null);
      if (!d) continue;
      // A released duty's tickets still to fly are loose positioning (listed below), even for the excluded
      // pairing: re-planning only touches the tickets of duties still to fly.
      deps.push(d.done);
      if (d.done) continue;
      deps.push(d.deadheadIds.length);
      for (const fid of d.deadheadIds) {
        own.add(fid);
        deps.push(fid);
      }
      if (p.id === ex) continue;
      const t = ticketsFor(g, d, c.id, deps);
      if (!same()) return false;
      const ds = dutySegs(g, c, p, d, t.out, t.home);
      deps.push(ds);
      if (segs) for (const s of ds) segs.push(s);
    }
  }
  const ts = ix.tickets.get(c.id);
  deps.push(ts ? ts.length : 0);
  for (const f of ts ?? []) {
    deps.push(f, f.status, f.kind, f.id);
    if (!live(f) || own.has(f.id)) continue;
    deps.push(f.std, f.sta, f.from, f.to, f.charter);
    if (!segs) continue;
    const ps = posSeg(f, c);
    // v0.7.4 a released duty's ticket home already inside its log entry (logged up to the landing) is not counted twice.
    // Its landing is still where the crew will be: the log entry carries it (a copy; the cached seg stays as logged), so
    // the roster plans the next ticket out from there and not from where the crew are until it flies.
    const k = segs.findIndex((l) => l.kind === 'log' && l.start <= ps.start && l.end >= ps.end);
    if (k >= 0) {
      if (segs[k].at !== ps.at) segs[k] = { ...segs[k], at: ps.at };
      continue;
    }
    segs.push(ps);
  }
  if (segs) segs.sort(bySeg);
  return true;
}

/** v0.9 share of a standby window counted towards the ORO.FTL.210 duty windows, by kind (§R.3). */
export const sbyShare = (kind: StandbyKind | undefined): number => BAL.v09.roster.share[kind ?? 'home'] ?? 0.25;

/** v0.9 a standby window as a timeline seg (uncalled; `end` cuts it at a call-out, with no rest before the duty). */
export function standbySeg(c: CrewMember, w: NonNullable<CrewMember['standby']>[number], end?: Minute, fresh = false): Seg {
  // v0.9 speed: an uncalled window's seg is the same object every time (windows are replaced, never edited, except
  // calledAt; segs are shared read-only, as logSegs' are).
  const plain = end === undefined && !fresh && w.calledAt === undefined;
  if (plain) {
    const hit = SBY_SEGS.get(w);
    if (hit && hit.base === c.base) return hit.seg;
  }
  const seg = makeSbySeg(c, w, end, fresh);
  if (plain) SBY_SEGS.set(w, { base: c.base, seg });
  return seg;
}
const SBY_SEGS = new WeakMap<object, { base: string; seg: Seg }>();

/**
 * BLU1396 review: the ORO.FTL.205(d) rest option crew member c takes for an extended duty they start at `start`, as
 * the release reads it (`extRestCut`): the rest before it ends at c.restUntil, or later when a standby window followed
 * that rest (standby is not rest; as evalSegs reads the timeline): one called out for this duty runs into it (no +2 h
 * before), an uncalled one is followed by its own rest. Pure.
 */
export function extCutAt(c: CrewMember, start: Minute): number {
  let end = c.restUntil;
  for (const w of c.standby ?? []) {
    if (w.from >= start) continue;
    // (A window called for other work: that work's rest is in restUntil. Matched as addStandby matches the duty.)
    const called = w.calledAt !== undefined;
    if (called && !(start >= w.calledAt! - 60 && start < w.calledAt! + DAY)) continue;
    const s = standbySeg(c, w, called ? start : undefined);
    end = Math.max(end, s.end + s.rest);
  }
  return extRestCut(start, end);
}
function makeSbySeg(c: CrewMember, w: NonNullable<CrewMember['standby']>[number], end: Minute | undefined, fresh: boolean): Seg {
  const kind = w.kind ?? 'home';
  const at = w.at ?? c.base;
  const to = end ?? w.to;
  // Rest after an uncalled window (ORO.FTL.235): 12 h at home, 10 h away; airport standby is duty (its length);
  // reserve is neither duty nor rest.
  const rest = end !== undefined || kind === 'reserve' ? 0 : minRest({ dutyMin: kind === 'airport' ? w.to - w.from : 0, atHome: at === c.base, augmented: false, tzShift: 0 });
  return mkSeg({ kind: 'sby', start: w.from, end: to, fdp: 0, maxFdp: 0, block: 0, sectors: 0, aug: false, disruptive: false, share: sbyShare(kind), rest, at: '', from: at, ...(kind !== 'home' ? { sby: kind } : {}), ...(fresh ? { fresh: true } : {}) });
}

/**
 * v0.7.3 standby windows in a timeline (CS FTL.1.225): not rest; they move nobody (no `at`, so where the crew are
 * stays the last movement's) and start where the crew are (base, or the station of a hotel standby). A called window
 * ends at the report of the duty it was called for, whose max FDP shrinks by kind (rules.ts standbyView) and which
 * carries the awake cap. v0.9: every kind with its share; past windows stay 28 days (the duty windows count them).
 */
/**
 * v0.9 round 3 speed: per standby list (and its length, the number called and the base), its uncalled windows as
 * sorted segs: most timelines are read many times between two changes of the list.
 */
const sbyLists = new WeakMap<object, { n: number; called: number; base: string; segs: Seg[] }>();

function addStandby(g: GameState, c: CrewMember, segs: Seg[]): { lo: Minute; hi: Minute } {
  const list = c.standby ?? [];
  // The minutes for which the 28-day cut keeps the same windows in (`now` in (lo, hi]).
  let lo = -Infinity;
  let hi = Infinity;
  const old = g.now - 28 * 1440;
  for (const w of list) {
    if (w.to < old) lo = Math.max(lo, w.to);
    else hi = Math.min(hi, w.to);
  }
  const bounds = { lo: lo + 28 * 1440, hi: hi + 28 * 1440 };
  if (!list.length) return bounds;
  let called = 0;
  for (const w of list) if (w.calledAt !== undefined) called++;
  let e = sbyLists.get(list);
  if (!e || e.n !== list.length || e.called !== called || e.base !== c.base) {
    const un: Seg[] = [];
    for (const w of list) if (w.calledAt === undefined) un.push(standbySeg(c, w));
    un.sort(bySeg);
    sbyLists.set(list, (e = { n: list.length, called, base: c.base, segs: un }));
  }
  const add: Seg[] = [];
  for (const x of e.segs) if (x.end >= old) add.push(x);
  for (const w of called ? list : []) {
    if (w.to < old || w.calledAt === undefined) continue;
    const k = segs.findIndex((x) => x.kind === 'duty' && x.start >= w.calledAt! - 60 && x.start < w.calledAt! + 1440);
    // v0.9 fix: called for a ticket (a fly-in), the window runs to the ticket's check-in: the rest before it ended at
    // the window's start, not at the flight (a zero-length window read as rest up to the ticket: 2 nights, a recovery).
    const any = k >= 0 ? k : segs.findIndex((x) => (x.kind === 'pos' || x.kind === 'log') && x.start >= w.calledAt! - 60 && x.start < w.calledAt! + 1440);
    const end = any >= 0 ? Math.max(w.calledAt, segs[any].start) : w.calledAt;
    const kind = w.kind ?? 'home';
    if (k >= 0 && kind !== 'reserve') {
      const y = segs[k];
      // Round 4: the 23:00–07:00 exclusion on the standby station's clock; airport standby is part of the duty period
      // the rest after it must cover (rules.ts asbyRest).
      const by = standbyCut(kind === 'airport' ? 'airport' : 'home', w.from, y.start, kind === 'hotel' ? w.at ?? c.base : c.base, y.aug || !!y.split, w.calledAt);
      segs[k] = { ...y, maxFdp: y.maxFdp - by, sbyFrom: w.from, sby: kind, ...(kind === 'airport' ? { rest: asbyRest(c.base, w.from, y) } : {}) };
    }
    if (end > w.from) add.push(standbySeg(c, w, end));
  }
  if (!add.length) return bounds;
  // v0.9 speed: merged into the sorted timeline (as a stable sort of both: timeline segs first on a tie).
  if (called) add.sort(bySeg);
  const out = new Array<Seg>(segs.length + add.length);
  let i = 0;
  let j = 0;
  let n = 0;
  while (i < segs.length && j < add.length) out[n++] = bySeg(segs[i], add[j]) <= 0 ? segs[i++] : add[j++];
  while (i < segs.length) out[n++] = segs[i++];
  while (j < add.length) out[n++] = add[j++];
  segs.length = 0;
  for (let k = 0; k < n; k++) segs.push(out[k]);
  return bounds;
}

/** A seg of a deployment tour: its crews rotate through base, so their tickets are never dropped. */
const onTour = (g: GameState, x: Seg): boolean => !!(x.dutyId && g.pairings[g.duties[x.dutyId]?.pairingId ?? '']?.tour);

/**
 * Tickets home from `dep` that a trip from dep in [report, release) makes unnecessary: the crew are still there
 * (a positioning seg, or a ticket merged into the duty before it) and stay on instead of flying home and back out
 * (DESIGN §5.3: a hotel night is cheaper than two tickets). Not tickets already checked in, nor a tour's. Pure.
 */
export function droppableHome(g: GameState, c: CrewMember, segs: Seg[], dep: string, report: Minute, release: Minute, endsAt?: string): string[] {
  const out: string[] = [];
  const now = g.now;
  // v0.14.1 a trip that takes them away from the station and ends elsewhere also makes a later ticket home from that
  // station (within the week) useless: they are no longer there. Kept, it read as 'At LIS, not GOM' and broke the
  // 168 h recovery on the card of a captain who had been off in Goma for 90 h (S1027 BLU1573, a ticket home bought
  // for after the airport reopened).
  const near = (start: Minute) => start + CHECKIN() > now && start >= report - 2 * 1440
    && (start < release + 1440 || (endsAt !== undefined && endsAt !== dep && start >= release && start < release + 7 * 1440
      && !segs.some((y) => y.kind !== 'log' && y.start >= release && y.start < start)));
  for (const x of segs) {
    if (onTour(g, x) || x.leave) continue;
    if (x.kind === 'pos' && x.ticketId && x.from === dep && x.at === c.base && near(x.start) && locAt(c, segs, x.start) === dep) out.push(x.ticketId);
    else if (x.kind === 'duty' && x.home?.id && x.home.from === dep && x.at === c.base && near(x.home.std - CHECKIN())) out.push(x.home.id);
  }
  return out;
}

/**
 * Tickets out of base to `station` that become unnecessary when a trip ends there at `release`: the crew's next
 * work is a trip from the station they were going to fly back out to (the first thing after release, within two
 * days), so they stay on instead of flying home first. Not tickets already checked in. Pure.
 */
export function droppableOut(g: GameState, c: CrewMember, segs: Seg[], station: string, release: Minute): string[] {
  const now = g.now;
  for (const x of segs) {
    if (x.kind === 'log' || x.end <= release) continue;
    if (x.start < release || x.start >= release + 2 * 1440 || onTour(g, x) || x.leave) return [];
    if (x.kind === 'pos' && x.ticketId && x.from === c.base && x.at === station && x.start > now) return [x.ticketId];
    if (x.kind === 'duty' && x.out?.id && x.from === c.base && x.out.to === station && x.start > now) return [x.out.id];
    return [];
  }
  return [];
}

/** The timeline without the given tickets (positioning segs removed, merged ones taken off their duty). */
export function withoutTickets(segs: Seg[], ids: string[]): Seg[] {
  if (!ids.length) return segs;
  const out: Seg[] = [];
  for (const x of segs) {
    if (x.ticketId && ids.includes(x.ticketId)) continue;
    let y = x;
    if (y.home?.id && ids.includes(y.home.id)) y = { ...y, end: y.home.release, at: y.home.from, rest: y.home.rest, home: undefined };
    if (y.out?.id && ids.includes(y.out.id)) y = { ...y, start: y.out.start, fdp: y.out.fdp, maxFdp: y.out.maxFdp, from: y.out.to, disruptive: y.out.disruptive, out: undefined };
    out.push(y);
  }
  return out;
}

/**
 * Where the crew member will be at t (end of the last planned seg before t, else now). Logged duties carry no place,
 * except one ending with a ticket home still to land (segsOf): the crew will be where it lands.
 */
export function locAt(c: CrewMember, segs: Seg[], t: Minute): string {
  let at = c.loc;
  for (const s of segs) {
    if (s.end > t) break;
    if (s.at) at = s.at;
  }
  return at;
}

/** Block minutes in (t − 28 d, t]. */
export function block28(segs: Seg[], t: Minute): number {
  let b = 0;
  for (const s of segs) if (s.end > t - 28 * 1440 && s.end <= t) b += s.block;
  return b;
}

