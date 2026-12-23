// Duties, pairings and deployments (DESIGN.md §5.3). An aircraft's flights are cut into units at crew-change
// stations (home base, deployment base, night-stops), partitioned into FDPs by dynamic programming, then
// chained into trips (base → base) or deployment tours (staggered crew sets on station).

import { dropClientSeats } from './clientCrew';
import { BAL } from '../core/balance';
import { flightsOf, nextId, removeFlights, touchTickets } from '../core/entities';
import { cabinMinimum, extraCabinRoom, isPilot, reportMinutes, typeOf } from '../core/perf';
import { schedule } from '../core/queue';
import { DAY, dayStart, yearOf } from '../core/time';
import type { AcRest, Contract, CrewMember, CrewSlot, Deployment, Duty, Flight, GameState, Legality, Minute, Pairing, Requirements, Role } from '../core/types';
import {
  AUG_MAX_SECTORS, augLimitOf, cabinFdpCap, disruptiveKinds, FDP_CAP, evalSegs, extFdp, LIMITS, localMin, longestWorkBlock, longSector, MAX_SECTORS, maxFdp, minRest, mkSeg, NIGHT_MAX_SECTORS, nightsIn, offsetAt, referenceTime,
  splitFdp, tzDeltaH, woclMinutes, worst, type Seg, type TimelineCtx,
} from './rules';
import { crewExtraFor, seatsFor, type Seat } from './extraSeats';
import { farBase, farTourBase, patternSets, reserveCarrier, reserveRoles } from './farBase';
import { bestSlip } from './slip';
import { dropStandby } from './standby';
import { aboard, cabinEarly, cabinEarlyOf, crewCount, crewIx, ctxOf, dhBlock, dutyBlock, dutyFlights, dutySegs, onBlocks, outExtra, planHome, segsOf, touchCrew, tripStartOf } from './timeline';
import { mergeSegs, openDuties } from './check';
import { homeOf } from './tours';
import { isSeatRest, pilotsOnlyTrip, planRest, restOf, restWords, type RestLeg, type RestPlan } from './restPlan';

// ---------- duty measures ----------

interface Shape {
  report: Minute;
  release: Minute;
  fdp: number;
  sectors: number;
  longest: number;
  dep: string;
  restAt: string;
  /** v0.7.2 cabin crew report this much earlier (widebodies): the type's value (pickPlan may drop it, C2). */
  early: number;
  /** v0.7.3 the operated legs (split duty, rest plan, WOCL). */
  fl: Flight[];
  lastOn: Minute;
}

function shape(typeId: string, fl: Flight[], keepReport?: Minute): Shape {
  const rm = reportMinutes(typeId);
  const report = keepReport ?? fl[0].std - rm.report;
  const lastOn = onBlocks(fl[fl.length - 1]);
  let longest = 0;
  for (const f of fl) longest = Math.max(longest, f.block);
  return { report, release: lastOn + rm.post, fdp: lastOn - report, sectors: fl.length, longest, dep: fl[0].from, restAt: fl[fl.length - 1].to, early: cabinEarlyOf(typeId), fl, lastOn };
}

/** v0.7.3 how a duty is made legal (UPDATE-0.7.3.md §2.3): Table 2/3, split duty, planned extension, 3 or 4 pilots. */
export type PlanMode = 'basic' | 'split' | 'ext' | 'aug1' | 'aug2';
/** Partition cost of each mode (fewest duties first, then the cheapest way to make them legal). */
export const MODE_COST: Record<PlanMode, number> = { basic: 0, split: 0.25, ext: 0.5, aug1: 1, aug2: 2 };

interface PlanPick {
  mode: PlanMode;
  augment: 0 | 1 | 2;
  max: number;
  /** Table 2/3 max (the discretion base after an extension). */
  basic: number;
  ok: boolean;
  /** Cabin crew early report on this duty (0 when their rest table would bind). */
  early: number;
  /** Extra cabin crew the rest plan needs. */
  restExtra: number;
  split?: NonNullable<Duty['split']>;
}

interface PlanCtx {
  rest: AcRest;
  /** The company holds the augmented crew approval. */
  canAug: boolean;
  /** Split duty allowed (a single unit when planning; the duty already split when re-measuring). */
  split: boolean;
  /** Planned extension allowed (planning a single unit; or kept when re-measuring). */
  ext: boolean;
  /** The player asked for 4 pilots. */
  forceAug?: boolean;
  /** v0.7.3 crewed at load from an older save: augmentation without the rest-plan check. */
  legacy?: boolean;
  cabinN: number;
}

/** A Table 2 report time and the clock it is read on. */
interface RefAt { reportLocal: number; acclimatised: boolean; tz: string }

const legsOf = (fl: Flight[]): RestLeg[] => fl.map((f) => ({ id: f.id, std: f.status === 'done' || f.status === 'enroute' ? f.atd ?? f.std : f.std, sta: onBlocks(f) }));

/** v0.7.3 the longest ground break of a duty at one airport as a split duty (CS FTL.1.220), or null under 3 h net. */
export function splitOf(fl: Flight[], tz: string): (NonNullable<Duty['split']> & { gap: number }) | null {
  const S = BAL.v073.split;
  let best: (NonNullable<Duty['split']> & { gap: number }) | null = null;
  for (let i = 1; i < fl.length; i++) {
    const a = fl[i - 1];
    const b = fl[i];
    if (a.to !== b.from) continue;
    const gap = b.std - onBlocks(a);
    const net = gap - S.excludeMin;
    if (net < S.minNet || (best && net <= best.net)) continue;
    const room: 'lounge' | 'hotel' = net >= S.hotelFrom || woclMinutes(tz, onBlocks(a), b.std) > 0 ? 'hotel' : 'lounge';
    best = { at: a.to, net, room, flightId: b.id, gap };
  }
  return best;
}

/**
 * v0.7.3 the first legal plan in the order basic → split → extension → 3 pilots → 4 pilots (the player's "4 pilots"
 * first), each tried only when allowed; augmentation needs both rest facilities, ≤ 3 sectors and a rest plan that
 * fits the cruise (CS FTL.1.205(c)(1)). Not legal: the basic limit with ok false.
 */
/** pickPlan's augmented plan with `a` extra pilots (null: not possible). Module level: no closure per call (v0.9 round 3 speed). */
function augPick(sh: Shape, ctx: PlanCtx, basic: number, a: 1 | 2): PlanPick | null {
  const { fc, cc } = ctx.rest;
  if (!ctx.canAug || !fc || !cc || sh.sectors > AUG_MAX_SECTORS) return null;
  // No cabin crew aboard (a pilots-only trip): the pilots' limit alone.
  const lim = ctx.cabinN > 0 ? augLimitOf(fc.cls, cc.cls, a, longSector(sh.sectors, sh.longest), sh.early) : augLimitOf(fc.cls, 1, a, longSector(sh.sectors, sh.longest), 0);
  if (sh.fdp > lim.max) return null;
  let extra = 0;
  if (!ctx.legacy) {
    const plan = planRest(legsOf(sh.fl), ctx.rest, a, sh.fdp + lim.early, ctx.cabinN);
    if (!plan.ok) return null;
    extra = plan.extraCabin;
  }
  return { mode: a === 1 ? 'aug1' : 'aug2', augment: a, max: lim.max, basic, ok: true, early: lim.early, restExtra: extra };
}

function pickPlan(sh: Shape, ref: RefAt, ctx: PlanCtx): PlanPick {
  const basic = maxFdp({ reportLocal: ref.reportLocal, sectors: sh.sectors, acclimatised: ref.acclimatised, augment: 0, restClass: null, longestBlock: sh.longest });
  const fail: PlanPick = { mode: 'basic', augment: 0, max: basic, basic, ok: false, early: sh.early, restExtra: 0 };
  if (ctx.forceAug) {
    const x = augPick(sh, ctx, basic, 2);
    if (x) return x;
  }
  if (sh.sectors <= MAX_SECTORS && sh.fdp <= basic) return { ...fail, ok: true };
  if (ctx.split && sh.sectors <= MAX_SECTORS) {
    const sp = splitOf(sh.fl, ref.tz);
    const m = sp ? splitFdp(basic, sp.net) : null;
    if (sp && m !== null && sh.fdp <= m) return { ...fail, mode: 'split', max: m, ok: true, split: { at: sp.at, net: sp.net, room: sp.room, flightId: sp.flightId } };
  }
  if (ctx.ext && ref.acclimatised) {
    const m = extFdp(ref.reportLocal, sh.sectors, woclMinutes(ref.tz, sh.report, sh.lastOn));
    if (m !== null && sh.fdp <= m) return { ...fail, mode: 'ext', max: m, ok: true };
  }
  for (const a of ctx.forceAug ? ([] as (1 | 2)[]) : ([1, 2] as const)) {
    const x = augPick(sh, ctx, basic, a);
    if (x) return x;
  }
  return fail;
}

export const canAugment = (g: GameState, rest: AcRest | 1 | 2 | 3 | null) => (typeof rest === 'object' && rest !== null ? !!rest.fc && !!rest.cc : !!rest) && g.company.approvals.includes('augmented');

/** v0.7.3 cabin crew a plan is made for: the legal minimum plus the client's required extra cabin crew; 0 on a pilots-only trip. */
function planCabinN(g: GameState, acId: string | null, fl: Flight[], p?: Pairing): number {
  if (p && pilotsOnlyTrip(g, p)) return 0;
  // v0.19.5 empty legs only: the plan is the pilots' (cabin crew aboard ride as passengers, no rest groups for them).
  if (fl.length && fl.every((f) => f.kind === 'positioning' || f.kind === 'ferry')) return 0;
  const ac = acId ? g.fleet[acId] : undefined;
  let req = 0;
  for (const f of fl) {
    const c = f.contractId ? g.contracts[f.contractId] : undefined;
    if (c) req = Math.max(req, c.requirements.extraCabin ?? 0);
  }
  return Math.max(cabinMinimum(ac?.typeId ?? 'a320ceo', ac?.cabin.total ?? 180), 1) + req;
}

/**
 * Plan-time choice: the stricter of the two clocks the crew may be on at report (v0.5.2): home base for the first
 * 48 h away (FTL state B, syncDuty), the departure airport after. Cutting only by the departure clock left early
 * 4-sector days one band over the limit once measured in their pairing.
 */
function planAugment(g: GameState, sh: Shape, ctx: PlanCtx): PlanPick {
  const a = pickPlan(sh, { reportLocal: localMin(sh.dep, sh.report), acclimatised: true, tz: sh.dep }, ctx);
  const home = g.company.homeBase;
  if (!a.ok || sh.dep === home || tzDeltaH(home, sh.dep, sh.report) === 0) return a;
  const b = pickPlan(sh, { reportLocal: localMin(home, sh.report), acclimatised: true, tz: home }, ctx);
  return !b.ok || MODE_COST[b.mode] > MODE_COST[a.mode] || (b.mode === a.mode && b.max < a.max) ? b : a;
}

export function dutyLegality(d: Duty): Legality {
  const max = d.maxFdp + (d.discretion ?? 0);
  return d.fdp > max ? 'illegal' : d.fdp > max - LIMITS.tightFdp ? 'tight' : 'legal';
}

/** v0.7.3 the duty's planning mode. */
export const modeOf = (d: Duty): PlanMode => (d.augment === 2 ? 'aug2' : d.augment === 1 ? 'aug1' : d.ext ? 'ext' : d.split ? 'split' : 'basic');

/**
 * Stores a plan on a duty (augmentation, limit, extension / split, basic limit, cabin early report, extra cabin crew).
 * BLU2032 round: an extension is kept whenever the pick is in that mode, legal or not. The planner (pickPlan) only
 * returns 'ext' for a legal day; a reported duty (keepMode) keeps the mode it reported with, so a delay that runs an
 * extended day over its limit leaves the 14:00 limit (and discretion on the basic day) in place. Before, the mode fell
 * back to the basic 13:00 on the next re-measure and the day read 'already too long when they reported'.
 */
function applyPick(d: Duty, pa: PlanPick): void {
  d.augment = pa.augment;
  d.maxFdp = pa.max;
  d.basicFdp = pa.basic;
  d.cabinEarly = pa.early;
  if (pa.mode === 'ext') d.ext = true;
  else delete d.ext;
  if (pa.mode === 'split' && pa.split) d.split = pa.split;
  else delete d.split;
  if (pa.restExtra) d.restExtra = pa.restExtra;
  else delete d.restExtra;
}

/**
 * v0.7.3 the limit of a reported duty in the mode it reported with (never re-planned under way): the augmented,
 * extended or split maximum when still measurable, else Table 2/3.
 */
function keepMode(d: Duty, sh: Shape, ref: RefAt, rest: AcRest): PlanPick {
  const basic = maxFdp({ reportLocal: ref.reportLocal, sectors: sh.sectors, acclimatised: ref.acclimatised, augment: 0, restClass: null, longestBlock: sh.longest });
  const base: PlanPick = { mode: 'basic', augment: 0, max: basic, basic, ok: sh.fdp <= basic, early: d.cabinEarly ?? sh.early, restExtra: d.restExtra ?? 0 };
  if (d.augment > 0 && rest.fc && rest.cc && sh.sectors <= AUG_MAX_SECTORS) {
    const lim = augLimitOf(rest.fc.cls, rest.cc.cls, d.augment as 1 | 2, longSector(sh.sectors, sh.longest), sh.early);
    return { ...base, mode: d.augment === 1 ? 'aug1' : 'aug2', augment: d.augment, max: lim.max, ok: sh.fdp <= lim.max };
  }
  if (d.ext) {
    const m = extFdp(ref.reportLocal, sh.sectors, woclMinutes(ref.tz, sh.report, sh.lastOn));
    if (m !== null) return { ...base, mode: 'ext', max: m, ok: sh.fdp <= m };
  }
  if (d.split) {
    const sp = splitOf(sh.fl, ref.tz);
    const m = sp ? splitFdp(basic, sp.net) : null;
    if (sp && m !== null) return { ...base, mode: 'split', max: m, ok: sh.fdp <= m, split: { at: sp.at, net: sp.net, room: sp.room, flightId: sp.flightId } };
  }
  return base;
}

/** Pilots in the pairing's required seats (spares above the minimum ride; they never count as relief pilots). */
const pilotsAboard = (p: Pairing): number => p.slots.filter((s) => s.crewId && !s.above && isPilot(s.role)).length;
const cabinAboard = (p: Pairing): number => p.slots.filter((s) => s.crewId && !s.above && !isPilot(s.role)).length;

/**
 * BLU2032 round: the augmented plan a duty can switch to with the crew already in its seats: more pilots than it was
 * planned with (the trip's later days are augmented, so 3 or 4 pilots are aboard all the way), the aircraft's rest
 * facilities and the approval, at most 3 sectors, and a rest plan the cabin crew aboard can fly (CS FTL.1.205(c)(3):
 * any extra cabin crew it needs are aboard too) without taking passenger seats out of sale. The most pilots aboard
 * allow, down to one more than now. Null when none makes the day legal. Augmentation is a planning decision; with the
 * crew and the rest facility aboard before departure it is legal (CS FTL.1.205(c)), as the player's A330 at Heathrow
 * was: four pilots and class 1 bunks for a 2-pilot extension that an APU delay ran 19 min over.
 */
export function augAboard(g: GameState, p: Pairing, d: Duty, sh: Shape, rest: AcRest, basic: number): PlanPick | null {
  if (!canAugment(g, rest) || !rest.fc || !rest.cc || isSeatRest(rest.fc) || isSeatRest(rest.cc) || sh.sectors > AUG_MAX_SECTORS) return null;
  const extra = Math.min(2, pilotsAboard(p) - 2);
  if (extra <= d.augment) return null;
  const cabinN = planCabinN(g, p.aircraftId, sh.fl, p);
  const early = d.cabinEarly ?? sh.early;
  const spareCabin = cabinAboard(p) - cabinN;
  for (const a of [2, 1] as const) {
    if (a > extra || a <= d.augment) continue;
    const lim = augLimitOf(rest.fc.cls, rest.cc.cls, a, longSector(sh.sectors, sh.longest), early);
    if (sh.fdp > lim.max) continue;
    // The cabin crew reported when they did: their day keeps its early report under their class's table.
    if (cabinN > 0 && sh.fdp + early > cabinFdpCap(rest.cc.cls)) continue;
    const plan = planRest(legsOf(sh.fl), rest, a, sh.fdp + early, cabinN);
    if (!plan.ok || plan.extraCabin > spareCabin) continue;
    return { mode: a === 1 ? 'aug1' : 'aug2', augment: a, max: lim.max, basic, ok: true, early, restExtra: plan.extraCabin };
  }
  return null;
}

/**
 * BLU2032 round: a trip whose later days carry 3 or 4 pilots flies every day with them aboard: a day planned as a
 * 2-pilot extension (an extension burnt, 45 min of margin) is planned with in-flight rest instead when the aircraft has
 * bunks for both crews, the approval is held, the rest plan fits the cabin crew the trip already carries and no seat
 * comes out of sale. The trip's seats do not change (never more pilots or cabin crew than its most augmented day), and
 * the rest after never grows: an extended day asks +4 h after it (16 h or more), an augmented day 14 h. Called for each
 * trip as it is built; deployment tours keep their cut.
 */
function augmentWithPilots(g: GameState, p: Pairing): void {
  const ds = p.dutyIds.map((id) => g.duties[id]).filter((d): d is Duty => !!d);
  let aug: 0 | 1 | 2 = 0;
  let restCabin = 0;
  for (const d of ds) {
    if (d.augment > aug) aug = d.augment;
    if (d.augment > 0) restCabin = Math.max(restCabin, d.restExtra ?? 0);
  }
  const ac = p.aircraftId ? g.fleet[p.aircraftId] : undefined;
  if (!aug || !ac) return;
  const rest = restOf(g, ac.id);
  if (!canAugment(g, rest) || isSeatRest(rest.fc) || isSeatRest(rest.cc)) return;
  for (const d of ds) {
    if (!d.ext || d.augment >= aug) continue;
    const fl = dutyFlights(g, d).filter((f) => f.status !== 'cancelled');
    if (!fl.length || fl.length > AUG_MAX_SECTORS) continue;
    const sh = shape(ac.typeId, fl);
    const ctx: PlanCtx = { rest, canAug: true, split: false, ext: false, cabinN: planCabinN(g, ac.id, fl, p) };
    // The planner's own order (3 pilots, then 4): the next re-measure (syncDuty → pickPlan) picks the same.
    for (const a of [1, 2] as const) {
      if (a > aug) continue;
      const x = augPick(sh, ctx, d.basicFdp ?? d.maxFdp, a);
      if (!x || x.restExtra > restCabin) continue;
      applyPick(d, x);
      d.legality = dutyLegality(d);
      break;
    }
  }
}

/**
 * Re-measures a duty from its flights in its pairing's context (reference time, plan). v0.7.3: the same plan order
 * as planning, but an extension or split only kept (never added), a reported duty's mode never changed, and
 * delayed reporting (CS FTL.1.205(d)): with crew notified of an earlier report, a delay under 4 h keeps the
 * notified report's limit, 4–10 h takes the more limiting, 10 h or more is a new day.
 */
export function syncDuty(g: GameState, d: Duty, p: Pairing): void {
  const fl = dutyFlights(g, d).filter((f) => f.status !== 'cancelled');
  if (!fl.length) {
    // Every leg cancelled: nothing to rest on, no stale augmentation (the complement shrinks back).
    if (d.augment > 0 || d.restExtra) {
      d.augment = 0;
      d.maxFdp = d.basicFdp ?? d.maxFdp;
      delete d.restExtra;
      delete d.forceAug;
    }
    return;
  }
  const typeId = (p.aircraftId && g.fleet[p.aircraftId]?.typeId) || 'a320ceo';
  const crewed = crewCount(p) > 0;
  // v0.9: a crew that reported for a first leg since held 6 h or more (nothing flown yet) were stood down to rest: the
  // duty reports afresh, never one FDP stretched over the hold.
  const onDuty = p.status === 'active' && d.report <= g.now && crewed;
  const held = onDuty && fl.every((f) => f.status === 'scheduled') && fl[0].std - d.report >= 6 * 60 + 60 && shape(typeId, fl).report - d.report >= 6 * 60;
  const reported = onDuty && !held;
  const sh = shape(typeId, fl, reported ? d.report : undefined);
  // v0.23.1 a later report time logged on the roster (crew/logLater.ts): the day on record runs from it.
  if (d.logged) sh.fdp -= d.logged.min;
  const refOf = (report: Minute): RefAt => {
    const r = referenceTime(p.base, sh.dep, Math.min(tripStartOf(g, p), report), report);
    return { reportLocal: r.reportLocal, acclimatised: r.state !== 'X', tz: r.tz };
  };
  const ref = refOf(sh.report);
  const rest = restOf(g, p.aircraftId);
  let pa: PlanPick;
  if (reported) {
    pa = keepMode(d, sh, ref, rest);
    // BLU2032 round: over its limit before the first take-off, with more pilots aboard than it was planned with and
    // bunks for both crews: the day goes with in-flight rest (augAboard), never out of hours for a plan it can change.
    if (!pa.ok && fl.every((f) => f.status === 'scheduled')) pa = augAboard(g, p, d, sh, rest, pa.basic) ?? pa;
  } else if (d.legacyRest && d.augment > 0) {
    // v0.7.3 crewed before the in-flight rest rules (an older save, within 72 h of loading): kept as rostered.
    pa = { ...keepMode(d, sh, ref, rest), mode: d.augment === 1 ? 'aug1' : 'aug2', augment: d.augment, max: d.maxFdp, ok: sh.fdp <= d.maxFdp };
  } else {
    const ctx: PlanCtx = { rest, canAug: canAugment(g, rest), split: !!d.split, ext: !!d.ext, forceAug: d.forceAug === 2, legacy: d.legacyRest, cabinN: planCabinN(g, p.aircraftId, fl, p) };
    pa = pickPlan(sh, ref, ctx);
    // Delayed reporting: only once crew were told a report time.
    if (!crewed) delete d.notified;
    else if (d.notified === undefined) d.notified = sh.report;
    else if (sh.report !== d.notified) {
      const delay = sh.report - d.notified;
      if (g.now <= d.notified - BAL.v073.delayed.republishH * 60 || delay >= 10 * 60) d.notified = sh.report;
      else if (delay > 0) {
        // The limit read at the notified report; the FDP still counts from the delayed one.
        const told = pickPlan(sh, refOf(d.notified), ctx);
        if (delay < 4 * 60 || !told.ok || (pa.ok && told.max < pa.max)) pa = told;
      }
    }
  }
  d.flightIds = fl.map((f) => f.id);
  // v0.9: a ticket home that a retime (a long hold, a day's slip) now puts before the report is stale: dropped, never
  // read as a ticket out (an FDP from its departure). The roster books the way home again from the new release.
  const was = d.release;
  if (was > 0 && sh.report > was && d.deadheadIds.length) {
    const stale = d.deadheadIds.filter((id) => { const t = g.flights[id]; return !!t && t.status === 'scheduled' && t.std >= was && t.sta <= sh.report; });
    if (stale.length) {
      d.deadheadIds = d.deadheadIds.filter((id) => !stale.includes(id));
      // v0.14.1 only airline tickets are removed: a ride on one of our own legs keeps the leg (its passengers and its
      // own crew); just this trip's crew come off it.
      removeFlights(g, stale.filter((id) => g.flights[id].kind === 'deadhead'));
      const mine = new Set(p.slots.map((s) => s.crewId).filter((x): x is string => !!x));
      for (const id of stale) {
        const t = g.flights[id];
        if (!t || t.kind === 'deadhead' || !t.riders) continue;
        t.riders = t.riders.filter((x) => !mine.has(x));
        if (!t.riders.length) delete t.riders;
        touchTickets(g);
      }
    }
  }
  d.report = sh.report;
  // v0.12.1 (review) a duty split late keeps the time its crew really left the gate.
  d.release = Math.max(sh.release, d.heldTo ?? 0);
  d.fdp = sh.fdp;
  d.sectors = sh.sectors;
  applyPick(d, pa);
  d.restAt = sh.restAt;
  d.flightsEv = fl.reduce((s, f) => s + f.ev, 0);
  const wasIllegal = d.legality === 'illegal';
  d.legality = dutyLegality(d);
  // Leftover-breach round: on the final sector, once airborne, a longer day than planned (headwinds: the ETA drawn at
  // take-off) is the commander's discretion (ORO.FTL.205(f)(2): unforeseen after take-off, the flight continues to its
  // destination). It is recorded on the duty, so the duty, its log and the checker agree. Widebody bot seed 1: a 747
  // planned 11:55 of a 12:00 limit landed 9 min late and its 12:04 day read legal with no discretion on record. A duty
  // already over its limit at that take-off stays illegal (the gate counted it flown illegally).
  const last = fl[fl.length - 1];
  if (!wasIllegal && reported && (last.status === 'enroute' || last.status === 'done') && d.fdp > d.maxFdp + (d.discretion ?? 0)) {
    d.discretion = d.fdp - d.maxFdp;
    d.legality = dutyLegality(d);
  }
}

/** Crew check before report (roster.guardDuty): a 'duty.report' event this long before the report. */
export const GUARD_MIN = 120;

/** (Re)queues duty.report (and its guard check GUARD_MIN before) / duty.release; bumping ev makes older events stale. */
export function queueDuty(g: GameState, d: Duty): void {
  d.ev++;
  const first = g.flights[d.flightIds[0]];
  if (!first || first.status === 'scheduled') {
    if (d.report - GUARD_MIN > g.now) schedule(g, d.report - GUARD_MIN, 'duty.report', d.id, d.ev);
    schedule(g, Math.max(d.report, g.now), 'duty.report', d.id, d.ev);
  }
  schedule(g, Math.max(d.release, g.now), 'duty.release', d.id, d.ev);
}

/**
 * v0.14.1 `planned`: the same for a duty not yet reported whose legs a re-plan moved a night's rest apart (an empty move
 * retimed to the evening before its job, relinkPositioning): two duties of the same trip, the crew resting between,
 * never one FDP over the night (CS-TTL's FRA–AMS moved to 22:30 read a 25:50 day).
 * v0.5.2: a duty under way whose next leg now leaves a night-stop after the last landing (an AOG or a long hold
 * away from base) ends at that landing (v0.10.2: or at the estimated landing of the leg in the air): the crew go to the hotel and the later legs become a duty of their own
 * (own report, FDP and rest), not one duty stretched over days. Tickets home move to the new duty. The caller
 * re-sorts the pairing (refreshPairing). The new duty, or null.
 */
export function splitUnderWay(g: GameState, p: Pairing, d: Duty, force = false, planned = false): Duty | null {
  if (d.done || (planned ? d.report <= g.now : d.report > g.now)) return null;
  const fl = dutyFlights(g, d).filter((f) => f.status !== 'cancelled');
  const typeId = (p.aircraftId && g.fleet[p.aircraftId]?.typeId) || 'a320ceo';
  const rm = reportMinutes(typeId);
  for (let i = 1; i < fl.length; i++) {
    const a = fl[i - 1];
    const b = fl[i];
    // v0.10.2 also while the leg before is still in the air (its estimated on-blocks): a later leg moved days out (an
    // empty leg re-linked to the next job) otherwise kept the crew on one duty stretched over days until its gate.
    if ((planned ? a.status !== 'scheduled' : a.status !== 'done' && a.status !== 'enroute') || b.status !== 'scheduled') continue;
    const landed = onBlocks(a);
    const need = minRest({ dutyMin: landed - d.report + cabinEarly(g, p, d), atHome: a.to === g.company.homeBase, augmented: d.augment > 0, tzShift: tzDeltaH(g.company.homeBase, a.to, landed), extended: !!d.ext }) + rm.report + rm.post;
    // v0.12.1 (review, CREW-8) `force` (the hourly guard: a crew past their limit): split even when the next leg is
    // closer than a night's rest. Seed 9: Louis Durand waited at the Gatwick gate from 16:12 to 03:42 for EI4023.
    if (!force && b.std - landed < need) continue;
    const later = fl.slice(i);
    const d2: Duty = {
      id: nextId(g, 'du'), pairingId: p.id, report: Number.MAX_SAFE_INTEGER, release: 0, flightIds: later.map((f) => f.id), deadheadIds: [], sectors: 0,
      fdp: 0, maxFdp: 0, augment: 0, restAt: '', legality: 'legal', ev: 0, flightsEv: 0,
    };
    g.duties[d2.id] = d2;
    for (const f of later) f.dutyId = d2.id;
    d.flightIds = fl.slice(0, i).map((f) => f.id);
    d2.deadheadIds = d.deadheadIds.filter((id) => (g.flights[id]?.std ?? 0) > landed);
    d.deadheadIds = d.deadheadIds.filter((id) => !d2.deadheadIds.includes(id));
    p.dutyIds.push(d2.id);
    syncDuty(g, d, p);
    // v0.12.1 (review, CREW-8) a split that comes after the crew should have been released: the duty and the rest
    // after it start now, not back at the last landing (the rest "ended" before the split and they flew 5 h later).
    if (!planned && g.now > d.release && crewCount(p) > 0) {
      d.heldTo = g.now;
      d.release = g.now;
    }
    syncDuty(g, d2, p);
    if (crewCount(p) > 0) {
      queueDuty(g, d);
      queueDuty(g, d2);
    }
    touchCrew(g);
    return d2;
  }
  return null;
}

// ---------- pairings ----------

const ROLE_ORDER: Role[] = ['CPT', 'FO', 'PUR', 'CC'];

/**
 * Complement for a pairing: the largest augmentation of its duties (the whole set flies every duty), the client's
 * required extra cabin crew, then the optional seats above the legal minimum (v0.6 crew-extra settings).
 */
export function pairingSeats(g: GameState, p: Pairing): Seat[] {
  const ac = p.aircraftId ? g.fleet[p.aircraftId] : undefined;
  const typeId = ac?.typeId ?? 'a320ceo';
  let augment: 0 | 1 | 2 = 0;
  let restCabin = 0;
  // Cabin crew are needed only when passengers are carried: a trip of empty legs flies with its pilots.
  let empty = true;
  for (const id of p.dutyIds) {
    const d = g.duties[id];
    if (!d) continue;
    if (d.augment > augment) augment = d.augment;
    if (d.augment > 0) restCabin = Math.max(restCabin, d.restExtra ?? 0);
    for (const fid of d.flightIds) {
      const k = g.flights[fid]?.kind;
      if (k && k !== 'positioning' && k !== 'ferry') empty = false;
    }
  }
  const c: Contract | undefined = p.contractId ? g.contracts[p.contractId] : undefined;
  // v0.12.1 a world tour (a held job) flies one augmented crew all the way round: the most pilots any of its duties
  // needs on every leg (the same seats whichever part of the tour a pairing holds), a spare pilot when none needs more
  // than two; its service crew above the minimum ride as spares (a sick one never grounds the tour: promoteSpares).
  const tour = !empty && c?.pattern.kind === 'legs' && !!c.pattern.hold && !!p.aircraftId;
  if (tour) {
    for (const f of flightsOf(g, p.aircraftId!)) {
      const d = f.contractId === c!.id && f.dutyId ? g.duties[f.dutyId] : undefined;
      if (!d || d.augment <= augment) continue;
      augment = d.augment;
      restCabin = Math.max(restCabin, d.restExtra ?? 0);
    }
  }
  let x = crewExtraFor(g, p.aircraftId, p.contractId);
  // v0.8 mixed crew: the client staffs part of the cabin (no company extra on top); we fill only our share.
  const cc = clientCabinOf(g, p);
  if (cc && cc.n > 0) x = { ...x, cabin: Math.min(x.cabin, c?.requirements.extraCabin ?? 0) };
  const req = tour ? 0 : c?.requirements.extraCabin ?? 0;
  if (tour) x = { ...x, cabin: Math.max(x.cabin, c!.requirements.extraCabin), pilot: augment === 0 ? 1 : x.pilot };
  const seats = dropClientSeats(seatsFor(typeId, ac?.cabin.total ?? 180, x, req, { augment, restCabin, pilotsOnly: empty }), empty ? undefined : cc);
  // ... one of them a second purser, who takes the purser's seat if the purser falls ill far from home (a cabin crew
  // member may not: seed 4's tour lost its last two legs at Kathmandu for want of one).
  if (tour) {
    const spare = seats.find((x) => x.above && x.role === 'CC');
    if (spare) spare.role = 'PUR';
  }
  // v0.12.1 a crew set at a far base carries its reserve (crew/farBase.ts): a spare captain and purser (a cabin crew
  // more on a widebody), the cabin ones only while the crew seats have room for them.
  // v0.18.2 one reserve per station (or per group of far stations within reach), on its first set's tours. A tour that
  // already carries a reserve keeps it to its end (an older save's reserve is not taken off mid-tour, away from home).
  const dep = p.deploymentId ? g.deployments[p.deploymentId] : undefined;
  if (!empty && farTourBase(g, p) && ((p.tour?.set === 0 && dep && reserveCarrier(g, dep)) || p.slots?.some((s) => s.reserve && s.crewId))) {
    let room = extraCabinRoom(typeId, ac?.cabin.total ?? 180, seats.filter((x) => !isPilot(x.role)).length - Math.max(cabinMinimum(typeId, ac?.cabin.total ?? 180), 1));
    for (const role of reserveRoles(typeId)) {
      if (!isPilot(role) && room-- <= 0) continue;
      seats.push({ role, above: true, reserve: true });
    }
  }
  const rank = (s: Seat) => (s.above ? 10 : 0) + ROLE_ORDER.indexOf(s.role);
  return seats.sort((a, b) => rank(a) - rank(b));
}

/**
 * Crew-planning round (26 Oct 2026): the client's own cabin crew a pairing can count on, read from the contract of every
 * passenger leg it flies, not only the pairing's own contract: a trip that joins the empty leg of a mixed-crew job to
 * the next charter flew that charter with no cabin crew of ours (bot seed 2: AWL329 ATH–ZRH with 0 of 4; seed 1
 * AWL156 with 2 of 4). Every passenger leg must carry them; the smallest share counts. Without passenger legs, the
 * pairing's contract's (it flies with its pilots anyway).
 */
function clientCabinOf(g: GameState, p: Pairing): Requirements['clientCabin'] {
  const all: NonNullable<Requirements['clientCabin']>[] = [];
  for (const id of p.dutyIds) {
    for (const fid of g.duties[id]?.flightIds ?? []) {
      const f = g.flights[fid];
      if (!f || f.kind === 'positioning' || f.kind === 'ferry') continue;
      const x = f.contractId ? g.contracts[f.contractId]?.requirements.clientCabin : undefined;
      if (!x || x.n <= 0) return undefined;
      all.push(x);
    }
  }
  if (!all.length) return p.contractId ? g.contracts[p.contractId]?.requirements.clientCabin : undefined;
  return all.reduce((a, b) => (a === b ? a : { n: Math.min(a.n, b.n), of: a.of, leads: a.leads && b.leads }));
}

/** v0.6: the legal minimum complement of a pairing (no client or company extras): pilots and cabin crew. */
export function legalMinimum(g: GameState, p: Pairing): { pilots: number; cabin: number } {
  const ac = p.aircraftId ? g.fleet[p.aircraftId] : undefined;
  let augment: 0 | 1 | 2 = 0;
  let restCabin = 0;
  for (const id of p.dutyIds) {
    const d = g.duties[id];
    if (!d) continue;
    if (d.augment > augment) augment = d.augment;
    if (d.augment > 0) restCabin = Math.max(restCabin, d.restExtra ?? 0);
  }
  const seats = dropClientSeats(seatsFor(ac?.typeId ?? 'a320ceo', ac?.cabin.total ?? 180, { cabin: 0, pilot: 0 }, 0, { augment, restCabin }), clientCabinOf(g, p));
  const pilots = seats.filter((s) => s.role === 'CPT' || s.role === 'FO').length;
  return { pilots, cabin: seats.length - pilots };
}

/** Crew on a pairing above its legal minimum, by group (client-requested, company and optional extras). */
export function aboveMinimum(g: GameState, p: Pairing): { pilots: number; cabin: number } {
  const min = legalMinimum(g, p);
  let pilots = 0;
  let cabin = 0;
  for (const s of p.slots) {
    // (Bug 1108b: a far base's reserve stands by at the station: not crew aboard.)
    if (!s.crewId || !g.crew[s.crewId] || s.reserve) continue;
    if (s.role === 'CPT' || s.role === 'FO') pilots++;
    else cabin++;
  }
  return { pilots: Math.max(0, pilots - min.pilots), cabin: Math.max(0, cabin - min.cabin) };
}

/** Roles of the pairing's seats (required, then above the minimum). */
export const pairingRoles = (g: GameState, p: Pairing): Role[] => pairingSeats(g, p).map((s) => s.role);

const seatKey = (s: { role: Role; above?: boolean; reserve?: boolean }) => (s.reserve ? `${s.role}R` : s.above ? `${s.role}+` : s.role);

/**
 * Start/end, slots and duty measures of a pairing. Slots follow the complement: assigned crew keep a slot of
 * their role (an above-minimum holder moves into an empty required seat of a role they can fill); surplus slots
 * are dropped (their crew returned for the caller to unassign).
 */
export function refreshPairing(g: GameState, p: Pairing): string[] {
  const duties = p.dutyIds.map((id) => g.duties[id]).filter((d): d is Duty => !!d);
  duties.sort((a, b) => a.report - b.report);
  p.dutyIds = duties.map((d) => d.id);
  if (!duties.length) return [];
  dropGoneCrew(g, p);
  if (p.status === 'planned') p.start = duties[0].report;
  // Crew-planning round: a crewed duty this refresh re-measures (a leg dropped) re-queues its report and release; the
  // flight-change pass that would have done it then finds the duty matching its flights. (Invariant seed 1: a fuel-stop
  // leg dropped overnight left the release queued for 21:10 on a duty now ending 14:05; the crew flew home on their
  // ticket still "on duty" and were logged off at 21:10 back where the duty ended, in Algiers.)
  const crewed = crewCount(p) > 0;
  for (const d of duties) {
    if (d.done) continue;
    const [r0, l0] = [d.report, d.release];
    syncDuty(g, d, p);
    if (crewed && (d.report !== r0 || d.release !== l0)) queueDuty(g, d);
  }
  p.start = p.status === 'planned' ? duties[0].report : Math.min(p.start, duties[0].report);
  p.end = duties[duties.length - 1].release;
  const seats = pairingSeats(g, p);
  const dropped: string[] = [];
  // Extra seats (manual, above the complement) ride along unchanged after the complement's slots.
  const extras = p.slots.filter((s) => s.extra);
  const core = extras.length ? p.slots.filter((s) => !s.extra) : p.slots;
  if (seats.map(seatKey).join() !== core.map(seatKey).join()) {
    const old = core;
    const used = new Set<number>();
    const next: CrewSlot[] = seats.map((seat) => (seat.above ? { role: seat.role, crewId: null, above: true, ...(seat.reserve ? { reserve: true as const } : {}) } : { role: seat.role, crewId: null }));
    // Same seat kind first, then the same role across kinds (a spare takes a required seat; a required holder an above one).
    for (const loose of [false, true]) {
      next.forEach((slot, j) => {
        if (slot.crewId) return;
        const i = old.findIndex((s, k) => !used.has(k) && s.crewId && s.role === slot.role && (loose || !!s.above === !!slot.above));
        if (i < 0) return;
        used.add(i);
        slot.crewId = old[i].crewId;
        if (old[i].locked) slot.locked = true;
        // v0.12.1 (review) a day-off buy-back still to be paid goes with the crew member to the new seat.
        if (old[i].buyBack) slot.buyBack = old[i].buyBack;
        if (old[i].backTo) slot.backTo = old[i].backTo;
        if (old[i].guest) slot.guest = true;
        next[j] = slot;
      });
    }
    old.forEach((s, k) => {
      if (!used.has(k) && s.crewId) {
        dropped.push(s.crewId);
        // v0.12.1 (review) ... and a crew member who loses the seat gets the day off back, unpaid (crew/buyBack.ts).
        if (s.buyBack) dropBuyBackHook(g, s);
      }
    });
    p.slots = [...next, ...extras];
  }
  let lg: Legality = 'legal';
  for (const d of duties) lg = worst(lg, d.legality);
  p.legality = lg;
  delete p.illegalFrom;
  return dropped;
}

/**
 * v0.14 a seat held by someone who has left the company (their record gone) is emptied on a pairing with work still
 * to fly, and they come off its flights, tickets and rides (bot seeds 3 and 4: a finished tour that grew again at Dublin
 * and Warsaw kept a cabin crew member and an FO who had resigned in its seats; they "flew" three weeks after leaving).
 * Finished pairings keep their seats as the record. True when a seat was emptied.
 */
export function dropGoneCrew(g: GameState, p: Pairing): boolean {
  const gone = new Set(p.slots.filter((s) => s.crewId && !g.crew[s.crewId]).map((s) => s.crewId!));
  if (!gone.size || !p.dutyIds.some((id) => g.duties[id] && !g.duties[id].done)) return false;
  for (const s of p.slots) {
    if (!s.crewId || !gone.has(s.crewId)) continue;
    s.crewId = null;
    delete s.locked;
    delete s.from;
    delete s.buyBack;
    delete s.backTo;
    delete s.guest;
  }
  if (p.slots.some((s) => s.extra && !s.crewId)) p.slots = p.slots.filter((s) => !(s.extra && !s.crewId));
  unboardGone(g, gone);
  return true;
}

/** v0.14 crew who have left come off every flight still to leave: operating crew, tickets (an empty one goes) and rides. */
export function unboardGone(g: GameState, gone: Set<string>): void {
  const empty: string[] = [];
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'scheduled' || (f.kind === 'deadhead' && f.std <= g.now)) continue;
    if (f.crewIds.some((id) => gone.has(id))) {
      f.crewIds = f.crewIds.filter((id) => !gone.has(id));
      if (f.kind === 'deadhead' && !f.crewIds.length) empty.push(f.id);
    }
    if (f.riders?.some((id) => gone.has(id))) {
      f.riders = f.riders.filter((id) => !gone.has(id));
      if (!f.riders.length) delete f.riders;
    }
  }
  if (empty.length) {
    for (const d of Object.values(g.duties)) if (!d.done && d.deadheadIds.some((id) => empty.includes(id))) d.deadheadIds = d.deadheadIds.filter((id) => !empty.includes(id));
    removeFlights(g, empty);
  }
  touchCrew(g);
}

function newPairing(g: GameState, duties: Duty[], acId: string, deploymentId: string | null, tour?: Pairing['tour']): Pairing {
  const contractId = contractOfDuties(g, duties)?.id ?? null;
  const p: Pairing = {
    id: nextId(g, 'p'), aircraftId: acId, contractId, deploymentId, base: g.company.homeBase,
    start: duties[0].report, end: duties[duties.length - 1].release, dutyIds: duties.map((d) => d.id), slots: [], status: 'planned', legality: 'legal',
  };
  if (tour) p.tour = tour;
  g.pairings[p.id] = p;
  for (const d of duties) d.pairingId = p.id;
  refreshPairing(g, p);
  return p;
}

function contractOfDuties(g: GameState, duties: Duty[]): Contract | undefined {
  for (const d of duties) for (const id of d.flightIds) {
    const c = g.flights[id]?.contractId;
    if (c && g.contracts[c]) return g.contracts[c];
  }
  return undefined;
}

/**
 * Splits a pairing at t: duties reporting at or after t move to a new pairing with the same crew, seats and tour
 * (tickets stay on their duties). Lets one crew member leave from t (sickness, a manual change) while the rest of
 * the trip keeps its crew. Returns the later part, or null when one side would be empty.
 */
export function splitPairing(g: GameState, p: Pairing, t: Minute): Pairing | null {
  const ds = p.dutyIds.map((id) => g.duties[id]).filter((d): d is Duty => !!d);
  const late = ds.filter((d) => d.report >= t);
  if (!late.length || late.length === ds.length) return null;
  const q: Pairing = {
    id: nextId(g, 'p'), aircraftId: p.aircraftId, contractId: p.contractId, deploymentId: p.deploymentId, base: p.base,
    start: late[0].report, end: p.end, dutyIds: late.map((d) => d.id), slots: p.slots.map((x) => ({ ...x })), status: 'planned', legality: 'legal',
  };
  if (p.tour) q.tour = { ...p.tour };
  g.pairings[q.id] = q;
  for (const d of late) d.pairingId = q.id;
  p.dutyIds = p.dutyIds.filter((id) => !late.some((d) => d.id === id));
  if (p.deploymentId) g.deployments[p.deploymentId]?.pairingIds.push(q.id);
  // A part with a smaller complement (an empty leg flies with pilots only) lets the others go: off its
  // flights and tickets too (releaseHook), not just its slots.
  for (const id of refreshPairing(g, p)) releaseHook(g, p, id);
  for (const id of refreshPairing(g, q)) releaseHook(g, q, id);
  touchCrew(g);
  return q;
}

/** v0.12.1 (review) roster.ts: undoBuyBack for a crew member whose seat a re-measured complement dropped. */
let dropBuyBackHook: (g: GameState, slot: CrewSlot) => void = () => {};
export function setDropBuyBackHook(f: (g: GameState, slot: CrewSlot) => void): void {
  dropBuyBackHook = f;
}

let releaseHook: (g: GameState, p: Pairing, crewId: string) => void = () => {};
export function setReleaseHook(f: (g: GameState, p: Pairing, crewId: string) => void): void {
  releaseHook = f;
}

/** Deletes a pairing record (caller has already released its crew and tickets). */
export function deletePairing(g: GameState, p: Pairing): void {
  for (const id of p.dutyIds) {
    const d = g.duties[id];
    if (!d || d.pairingId !== p.id) continue;
    for (const fid of d.flightIds) {
      const f = g.flights[fid];
      if (f && f.dutyId === d.id) f.dutyId = null;
    }
    delete g.duties[id];
  }
  if (p.deploymentId) {
    const dep = g.deployments[p.deploymentId];
    if (dep) dep.pairingIds = dep.pairingIds.filter((x) => x !== p.id);
  }
  delete g.pairings[p.id];
}

// ---------- building ----------

interface Spec {
  flights: Flight[];
}

const keyOf = (fl: Flight[]) => fl.map((f) => f.id).join(',');

/**
 * Fewest duties, then the cheapest plan (basic < split < extension < 3 < 4 pilots), then the most slack on the
 * tightest duty (DESIGN §5.3 step 3). v0.7.3: split duty and planned extension only for a single unit (they rescue
 * a long out-and-back or outstation wait, never merge two units into a longer day); never more than 10 sectors, nor
 * more than 4 on a night duty (CS FTL.1.205(a)(1), applied to every night duty).
 */
function partition(g: GameState, acId: string, typeId: string, rest: AcRest, units: Flight[][]): Spec[] {
  const canAug = canAugment(g, rest);
  const allowTight = g.company.policies.allowTight;
  const home = g.company.homeBase;
  interface Best { count: number; aug: number; slack: number; prev: number; flights: Flight[] }
  const best: (Best | null)[] = new Array(units.length + 1).fill(null);
  // Crew bug round (HX6001): a unit of empty legs only (positioning, ferry) ends at a crew-change station.
  const emptyUnit = units.map((u) => u.every((f) => f.kind === 'positioning' || f.kind === 'ferry'));
  best[0] = { count: 0, aug: 0, slack: Infinity, prev: -1, flights: [] };
  for (let j = 1; j <= units.length; j++) {
    let fl: Flight[] = [];
    for (let i = j - 1; i >= 0; i--) {
      fl = [...units[i], ...fl];
      const sh = shape(typeId, fl);
      const single = i === j - 1;
      if (!single && (sh.fdp > 19 * 60 || sh.sectors > MAX_SECTORS)) break;
      const pa = planAugment(g, sh, { rest, canAug, split: single, ext: single, cabinN: planCabinN(g, acId, fl) });
      const tight = sh.fdp > pa.max - LIMITS.tightFdp;
      if (!single && (!pa.ok || (tight && !allowTight))) continue;
      // Crew bug round (HX6001 SHA–HKG with four pilots): an empty leg into a crew-change station is never joined to
      // the work there when the joined day needs extra pilots. The empty leg is flown by its own two pilots and the
      // crew on station (or from home) takes the work: before, TAS–HKG (6 h) and HKG–CJU–HKG made one 13:40 day with
      // four pilots, and the whole tour pairing then carried the two extra pilots on every 2-hour day after it.
      if (!single && pa.augment > 0) {
        let e = false;
        let w = false;
        for (let k = i; k < j; k++) {
          if (emptyUnit[k]) e = true;
          else w = true;
        }
        if (e && w) continue;
      }
      if (!single && sh.sectors > NIGHT_MAX_SECTORS && disruptiveKinds(home, sh.report, sh.lastOn).night) continue;
      const prev = best[i];
      if (!prev) continue;
      const cand: Best = { count: prev.count + 1, aug: prev.aug + MODE_COST[pa.mode], slack: Math.min(prev.slack, pa.max - sh.fdp), prev: i, flights: fl };
      const cur = best[j];
      if (!cur || cand.count < cur.count || (cand.count === cur.count && (cand.aug < cur.aug || (cand.aug === cur.aug && cand.slack > cur.slack)))) best[j] = cand;
    }
  }
  const out: Spec[] = [];
  for (let j = units.length; j > 0; ) {
    const b = best[j]!;
    out.push({ flights: b.flights });
    j = b.prev;
  }
  return out.reverse();
}

/**
 * A unit too long for any legal duty (a positioning leg straight into a long sector, say) is cut at its sector
 * boundaries so a fresh crew can join at the outstation ("slip crew": positioned in by ticket, the other crew rests
 * there). A revenue sector and its tech-stop legs stay one chain, unless that chain alone is too long for one crew
 * (an early report out of Kabul with a fuel stop, say): then the crew changes at the fuel stop.
 */
function slipUnits(g: GameState, acId: string, typeId: string, rest: AcRest, u: Flight[], cuts?: Map<string, string>): Flight[][] {
  if (u.length < 2) return [u];
  const fits = (fl: Flight[]) => planAugment(g, shape(typeId, fl), { rest, canAug: canAugment(g, rest), split: true, ext: true, cabinN: planCabinN(g, acId, fl) }).ok;
  if (fits(u)) return [u];
  return bySector(u).flatMap((x) => {
    if (x.length < 2 || fits(x)) return [x];
    // v0.9 §W the stop offers and pricing chose (bestSlip): one crew change per sector; else at every stop.
    const s = bestSlip(g, typeId, rest, { from: x[0].from, std: x[0].std, legs: x.map((f) => ({ std: f.std, sta: f.sta, from: f.from, to: f.to })) });
    if (!s) return x.map((f) => [f]);
    cuts?.set(x[s.cutIndex - 1].id, s.at);
    cuts?.set(x[s.cutIndex].id, s.at);
    return [x.slice(0, s.cutIndex), x.slice(s.cutIndex)];
  });
}

/** A unit cut at its sector boundaries (tech-stop legs stay with their sector). */
function bySector(u: Flight[]): Flight[][] {
  const out: Flight[][] = [];
  let cur: Flight[] = [];
  for (const f of u) {
    if (cur.length && f.kind !== 'techstop') {
      out.push(cur);
      cur = [];
    }
    cur.push(f);
  }
  if (cur.length) out.push(cur);
  return out;
}

const isDeploymentContract = (g: GameState, c: Contract | undefined): c is Contract & { pattern: { kind: 'base'; base: string } } =>
  !!c && c.pattern.kind === 'base' && c.pattern.base !== g.company.homeBase;

/**
 * Rebuilds the open (uncrewed, planned) pairings of an aircraft from `from` on: free flights → units → duties →
 * trips and deployment tours. Crewed pairings are kept. Duties whose flights did not change keep their ids.
 */
export function planAircraft(g: GameState, acId: string, from: Minute): void {
  const ac = g.fleet[acId];
  if (!ac) return;
  const typeId = ac.typeId;
  const rest = restOf(g, acId);
  const home = g.company.homeBase;
  const ix = crewIx(g);
  const old = new Map<string, Duty>();
  let gone = 0;
  for (const p of [...(ix.byAircraft.get(acId) ?? [])]) {
    if (p.status !== 'planned' || p.start < from || crewCount(p) > 0) continue;
    for (const did of p.dutyIds) {
      const d = g.duties[did];
      if (d) old.set(d.flightIds.join(','), d);
    }
    deletePairing(g, p);
    gone++;
  }
  // v0.7: the index stays valid when no open pairing went.
  if (gone) touchCrew(g);
  absorbTrailing(g, acId, from);
  const inDuty = new Set<string>();
  for (const p of crewIx(g).byAircraft.get(acId) ?? []) for (const did of p.dutyIds) for (const fid of g.duties[did]?.flightIds ?? []) inDuty.add(fid);

  const all = flightsOf(g, acId).filter((f) => f.status !== 'cancelled' && f.aircraftId === acId);
  const stations = new Set([home]);
  for (const f of all) {
    const c = f.contractId ? g.contracts[f.contractId] : undefined;
    if (c && c.pattern.kind === 'base') stations.add(c.pattern.base);
  }
  const rm = reportMinutes(typeId);
  // Runs of consecutive free flights; a long ground gap (night-stop) or a crewed flight ends a run.
  const runs: Flight[][] = [];
  let run: Flight[] = [];
  for (const f of all) {
    const free = f.status === 'scheduled' && f.std >= from && !inDuty.has(f.id);
    if (!free) {
      if (run.length) runs.push(run);
      run = [];
      continue;
    }
    const prev = run[run.length - 1];
    if (prev) {
      const gapNeed = minRest({ dutyMin: 0, atHome: prev.to === home, augmented: false, tzShift: 0 }) + rm.report + rm.post;
      if (f.std - prev.sta >= gapNeed || prev.to !== f.from) {
        runs.push(run);
        run = [];
      }
    }
    run.push(f);
  }
  if (run.length) runs.push(run);

  const specs: Spec[] = [];
  // v0.9 §W flights either side of a crew change at a fuel stop (flight id → the stop).
  const cuts = new Map<string, string>();
  for (const r of runs) {
    const units: Flight[][] = [];
    let u: Flight[] = [];
    for (let i = 0; i < r.length; i++) {
      u.push(r[i]);
      if (i < r.length - 1 && stations.has(r[i].to)) {
        units.push(u);
        u = [];
      }
    }
    if (u.length) units.push(u);
    specs.push(...partition(g, acId, typeId, rest, units.flatMap((x) => slipUnits(g, acId, typeId, rest, x, cuts))));
  }

  // Duty records (reused when the flights are the same).
  const trips: Duty[] = [];
  const byDep = new Map<string, Duty[]>();
  for (const s of specs) {
    const k = keyOf(s.flights);
    const o = old.get(k);
    const d: Duty = o ?? {
      id: nextId(g, 'du'), pairingId: '', report: 0, release: 0, flightIds: s.flights.map((f) => f.id), deadheadIds: [], sectors: 0, fdp: 0, maxFdp: 0,
      augment: 0, restAt: '', legality: 'legal', ev: 0, flightsEv: 0,
    };
    d.flightIds = s.flights.map((f) => f.id);
    d.deadheadIds = [];
    delete d.done;
    g.duties[d.id] = d;
    for (const f of s.flights) f.dutyId = d.id;
    // Provisional measures (the stricter clock); refreshPairing re-measures in pairing context (keeping the plan's
    // extension or split, chosen here for a single unit).
    const sh = shape(typeId, s.flights);
    const pa = planAugment(g, sh, { rest, canAug: canAugment(g, rest), split: true, ext: true, forceAug: d.forceAug === 2, cabinN: planCabinN(g, acId, s.flights) });
    Object.assign(d, { report: sh.report, release: sh.release, fdp: sh.fdp, sectors: sh.sectors, restAt: sh.restAt });
    applyPick(d, pa);
    d.flightsEv = s.flights.reduce((n, f) => n + f.ev, 0);
    d.legality = dutyLegality(d);
    const slipAt = cuts.get(s.flights[0].id) ?? cuts.get(s.flights[s.flights.length - 1].id);
    if (slipAt) d.slipAt = slipAt;
    else delete d.slipAt;
    const c = contractOfDuties(g, [d]);
    // v0.5.2: an empty leg into a deployment from an outstation is a pilots-only ferry: the tour's cabin crew
    // deadhead straight to the base instead of first flying out to the aircraft (from home they ride along).
    // v0.12.1 at a far base only on the way in, before the programme starts: an empty leg back to base from an outstation
    // later (its legs handed to a rival) is the tour's to fly, never a ferry crew's from home (seed 1: PER–SGN planned
    // again every day as a trip from Lisbon, nobody could reach it, and each next rotation went to Air Atlanta).
    const remoteIn = isDeploymentContract(g, c) && emptyDuty(g, d) && g.flights[d.flightIds[0]]?.from !== home && (s.flights[0].std < c!.start || (c!.pattern.kind === 'base' && !farBase(home, c!.pattern.base, c!.start))) && !specs.some((x) => x.flights[0].std < s.flights[0].std && x.flights.some((f) => f.contractId === c!.id && f.kind !== 'positioning' && f.kind !== 'ferry'));
    if (isDeploymentContract(g, c) && !remoteIn) {
      const l = byDep.get(c.id) ?? [];
      l.push(d);
      byDep.set(c.id, l);
    } else trips.push(d);
  }
  for (const [cid, duties] of byDep) {
    const left = chainDeployment(g, g.contracts[cid], acId, duties);
    trips.push(...left);
  }
  trips.sort((a, b) => a.report - b.report);
  buildTrips(g, acId, trips);
  if (gone || specs.length) touchCrew(g);
}

/**
 * Empty legs planned (or re-planned) right after a crewed duty, from where it ends (the positioning home after a
 * job): the duty's own crew fly them when the FDP and their timelines allow, instead of a fresh crew positioned in
 * while they ride home on tickets. Their tickets home are re-planned (retickHook).
 */
function absorbTrailing(g: GameState, acId: string, from: Minute): void {
  const ix = crewIx(g);
  const fl = flightsOf(g, acId).filter((f) => f.status === 'scheduled' && f.aircraftId === acId && f.std >= from && !ix.inDuty.has(f.id));
  if (!fl.length) return;
  for (const p of [...(ix.byAircraft.get(acId) ?? [])]) {
    if (crewCount(p) === 0 || p.status === 'done' || p.status === 'broken') continue;
    const open = p.dutyIds.map((id) => g.duties[id]).filter((d): d is Duty => !!d && !d.done).sort((a, b) => a.report - b.report);
    const d = open[open.length - 1];
    const lastF = d && g.flights[d.flightIds[d.flightIds.length - 1]];
    if (!d || !lastF || lastF.status === 'cancelled') continue;
    const add: Flight[] = [];
    let at = d.restAt;
    let t = onBlocks(lastF);
    for (const f of fl) {
      if (f.std < t) continue;
      if (f.from !== at || f.std - t > 3 * 60 || (f.kind !== 'positioning' && f.kind !== 'ferry')) break;
      add.push(f);
      at = f.to;
      t = f.sta;
    }
    if (!add.length) continue;
    const before = [...d.flightIds];
    const ev0 = d.flightsEv;
    d.flightIds = [...before, ...add.map((f) => f.id)];
    syncDuty(g, d, p);
    touchCrew(g);
    let ok = d.legality !== 'illegal';
    for (const s of p.slots) {
      const c = s.crewId ? g.crew[s.crewId] : undefined;
      if (!ok || !c) continue;
      if (crewTrailOkHook && !crewTrailOkHook(g, p, c)) ok = false;
    }
    if (!ok) {
      d.flightIds = before;
      syncDuty(g, d, p);
      // v0.23 the trial is no re-sync: a leg of the duty retimed and still waiting for the flight-change pass keeps
      // waiting for it (that pass re-queues the report and release and moves the tickets). Bot seed 2 with routes: a
      // leg moved 30 h earlier was measured here, the pass then read the duty as up to date, the report was never
      // queued again and the crew flew it without ever reporting (the trip stayed 'planned', a cabin crew member was
      // then ticketed from where the plan still read her).
      d.flightsEv = ev0;
      touchCrew(g);
      continue;
    }
    for (const f of add) f.dutyId = d.id;
    refreshPairing(g, p);
    queueDuty(g, d);
    retickHook(g, p);
    touchCrew(g);
  }
}

/**
 * Crew-planning round (26 Oct 2026): a diversion settled (ops/disrupt.ts resolveOnward). The crew's duty under way still
 * held its legs from the destination the aircraft never reached. It takes the onward leg `x` from the alternate (and
 * its own later legs) when the crew can fly on within their day; what they cannot fly is split off as a duty of its own
 * after their rest (they go to the hotel at the alternate; the roster re-crews it or waits for them), and `x` is left
 * to the roster. Without `x` (passengers coached, a rival flies them, a fix), the duty ends at the alternate.
 * (Seed 1: SK4002 ARN–OTP landed at Cluj; its crew stayed "on duty" for SK4003 OTP–ARN for two days while the onward
 * Cluj–Bucharest leg waited for a rescue crew six times.)
 */
export function afterDiversion(g: GameState, f: Flight, x: Flight | null): void {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  if (!d || !p || d.done || crewCount(p) === 0) return;
  const i = d.flightIds.indexOf(f.id);
  if (i < 0) return;
  const head = d.flightIds.slice(0, i + 1);
  const tail = d.flightIds.slice(i + 1).filter((id) => g.flights[id]?.status === 'scheduled');
  const fits = (ids: string[]): boolean => {
    d.flightIds = ids;
    for (const id of ids) g.flights[id].dutyId = d.id;
    syncDuty(g, d, p);
    touchCrew(g);
    if (d.legality === 'illegal') return false;
    for (const s of p.slots) {
      const c = s.crewId ? g.crew[s.crewId] : undefined;
      if (c && !ownTrailOk(g, p, c, d)) return false;
    }
    return true;
  };
  let rest: string[] = tail;
  // v0.12.1 the onward leg after the crew's rest (hotels at the alternate) is theirs too: it heads the duty split off
  // below when they can fly it then (seed 9: BT4062 RIX–VAR the next night left uncrewed, a red shortage, and the
  // trip's other legs cancelled waiting for a crew while its own crew rested in Riga with two free days).
  let after = false;
  if (x && fits([...head, x.id, ...tail])) rest = [];
  else if (!(x && fits([...head, x.id]))) {
    if (x) {
      x.dutyId = null;
      rest = [x.id, ...tail];
      after = true;
    }
    fits(head);
  }
  if (rest.length) {
    const d2: Duty = {
      id: nextId(g, 'du'), pairingId: p.id, report: Number.MAX_SAFE_INTEGER, release: 0, flightIds: rest, deadheadIds: [], sectors: 0,
      fdp: 0, maxFdp: 0, augment: 0, restAt: '', legality: 'legal', ev: 0, flightsEv: 0,
    };
    g.duties[d2.id] = d2;
    for (const id of rest) g.flights[id].dutyId = d2.id;
    const end = onBlocks(g.flights[d.flightIds[d.flightIds.length - 1]]);
    d2.deadheadIds = d.deadheadIds.filter((id) => (g.flights[id]?.std ?? 0) > end);
    d.deadheadIds = d.deadheadIds.filter((id) => !d2.deadheadIds.includes(id));
    p.dutyIds.push(d2.id);
    syncDuty(g, d2, p);
    // A crew member who still can't fly it (no 36 h recovery this week) is replaced by the roster; when none can, or the
    // day is too long, the onward leg goes to the roster (another crew), as before.
    if (after && x && (d2.legality === 'illegal' || p.slots.every((s) => !s.crewId || !g.crew[s.crewId] || !ownTrailOk(g, p, g.crew[s.crewId], d2)))) {
      x.dutyId = null;
      d2.flightIds = tail;
      if (tail.length) syncDuty(g, d2, p);
      else {
        d.deadheadIds.push(...d2.deadheadIds);
        p.dutyIds = p.dutyIds.filter((id) => id !== d2.id);
        delete g.duties[d2.id];
      }
    }
    if (g.duties[d2.id]) queueDuty(g, d2);
  }
  queueDuty(g, d);
  refreshPairing(g, p);
  retickHook(g, p);
  touchCrew(g);
}

/**
 * v0.12.1 can crew member c fly pairing p up to duty `upto` as it now stands, judged against the work before it
 * (cumulative limits, the rest before it) and the way home after it? Their later duties and trips are not asked:
 * built for where the aircraft was going (seed 6: a positioning BHX–FRA after DBB393 had gone on to Dublin), they
 * read "At DUB, not BHX" and left the onward leg uncrewed with a red shortage. The roster re-checks them when the
 * flights change, and splits off and re-crews a later duty its crew can no longer reach.
 */
function ownTrailOk(g: GameState, p: Pairing, c: CrewMember, upto: Duty): boolean {
  const duties = openDuties(g, p).filter((x) => x === upto || x.report <= upto.report);
  if (!duties.length) return false;
  const first = duties[0];
  const last = duties[duties.length - 1];
  let out: Flight | null = null;
  for (const fid of first.deadheadIds) {
    const f = g.flights[fid];
    if (f && f.status !== 'cancelled' && aboard(f, c.id) && f.sta <= first.report) out = f;
  }
  const homeAt = homeOf(g, c, p);
  const home = last.restAt !== homeAt ? planHome(last, homeAt, cabinEarly(g, p) + outExtra(out, duties), 0, c.base) : null;
  const own: Seg[] = [];
  for (const d of duties) own.push(...dutySegs(g, c, p, d, d === first ? out : null, d === last ? home : null, true));
  const before = segsOf(g, c, p.id).filter((s) => s.end <= first.report);
  return !evalSegs({ ...ctxOf(g, c), slack: BAL.rosterSlack }, mergeSegs(before, own)).some((i) => i.level === 'illegal' && i.code !== 'fdp');
}

/**
 * v0.12.1 the onward card's "Same crew, within their day": diverted leg f's duty, flying on from where it landed to
 * its destination at `std` for `block` minutes, stays under its limit (discretion already on record counts). The
 * same limit afterDiversion keeps the onward leg in the duty by. Pure.
 */
export function continuationFits(g: GameState, f: Flight, std: Minute, block: number): boolean {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  if (!d || !p || d.done || crewCount(p) === 0) return false;
  const i = d.flightIds.indexOf(f.id);
  if (i < 0) return false;
  const head = d.flightIds.slice(0, i + 1).map((id) => g.flights[id]).filter((x) => !!x && x.status !== 'cancelled');
  const x: Flight = { ...f, id: '', from: f.to, to: f.div?.to0 ?? f.to, std, sta: std + block, block, status: 'scheduled', delay: 0, atd: undefined, ata: undefined, eta: undefined };
  const typeId = (p.aircraftId && g.fleet[p.aircraftId]?.typeId) || 'a320ceo';
  const sh = shape(typeId, [...head, x], d.report);
  const r = referenceTime(p.base, sh.dep, Math.min(tripStartOf(g, p), sh.report), sh.report);
  const pa = keepMode(d, sh, { reportLocal: r.reportLocal, acclimatised: r.state !== 'X', tz: r.tz }, restOf(g, p.aircraftId));
  return sh.fdp <= pa.max + (d.discretion ?? 0);
}

/**
 * v0.12.1 the earliest departure f's crew can fly again after their minimum rest where f landed (ORO.FTL.235: the
 * duty's length, at least 12 h at their base or 10 h away; 14 h augmented): release, rest, report. null without a
 * duty. Pure.
 */
export function restedDeparture(g: GameState, f: Flight): Minute | null {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  if (!d || !p) return null;
  const rm = reportMinutes((p.aircraftId && g.fleet[p.aircraftId]?.typeId) || 'a320ceo');
  const release = onBlocks(f) + rm.post;
  // v0.15.1 as the roster reads it: 14 h across 4+ time zones from the crew's base, +4 h after a planned extension
  // (Kathmandu from Lisbon: 10 h here against the roster's 14 h, so a move was timed 4 h before anyone could fly it).
  const rest = minRest({ dutyMin: release - d.report, atHome: f.to === p.base, augmented: d.augment > 0, tzShift: tzDeltaH(p.base, f.to, release), extended: !!d.ext });
  return release + rest + rm.report;
}

/** Hook (roster.ts): can crew member c fly pairing p as it now stands (its tickets home will be re-planned)? */
let crewTrailOkHook: ((g: GameState, p: Pairing, c: CrewMember) => boolean) | null = null;
export function setCrewTrailOkHook(f: (g: GameState, p: Pairing, c: CrewMember) => boolean): void {
  crewTrailOkHook = f;
}

/** Only empty legs (positioning / ferry): flown with pilots only when it is a trip of its own. */
/** v0.19.5 block of leading empty duties from away worth a pilots-only trip of their own: a long move (or one needing
 *  extra pilots), where flying the cabin crew out to it costs a long ticket and a long empty leg for nothing. */
export const LONG_LEAD_BLOCK = 6 * 60;
export function longLead(g: GameState, ds: Duty[]): boolean {
  let block = 0;
  for (const d of ds) {
    if (d.augment > 0) return true;
    for (const id of d.flightIds) block += g.flights[id]?.block ?? 0;
  }
  return block >= LONG_LEAD_BLOCK;
}

export function emptyDuty(g: GameState, d: Duty): boolean {
  return d.flightIds.every((id) => {
    const k = g.flights[id]?.kind;
    return k === 'positioning' || k === 'ferry';
  });
}

/**
 * v0.9.1: the longest a trip runs from its first report to a duty's release without a recovery rest inside it (36 h with
 * 2 local nights), the ticket home included: 168 h less 30 h for the days before it (a standby, the ticket out, the
 * rest) and a delay on the day. Longer, a programme away from base is crewed in two parts, the crew changing at the
 * station (one crew could not legally fly a 6-duty, 8-day ad hoc trip: it stayed empty to the day; at 6 days without
 * the ticket home, three runs flew a crew home past the 168 h).
 */
const TRIP_SPAN = LIMITS.recoveryEvery - 30 * 60;
/** The ticket home after a duty releasing away from base: its block plus check-in and a connection. */
const homeLeg = (d: Duty, home: string): number => (d.restAt === home ? 0 : dhBlock(d.restAt, home) + 3 * 60);

/** Trips: from a duty until one releases at home base, a > 3-day gap, 6 duty days (then 2 days off), or TRIP_SPAN. */
function buildTrips(g: GameState, acId: string, duties: Duty[]): void {
  const home = g.company.homeBase;
  let anchor = 0;
  const dayOf = (t: Minute) => Math.floor((t + offsetAt(home, t)) / DAY);
  let cur: Duty[] = [];
  const empty = (d: Duty) => emptyDuty(g, d);
  /** v0.12.1 the held job (a world tour) the duty flies for, positioning to it included; null for any other. */
  const heldBy = (d: Duty): string | null => {
    for (const id of d.flightIds) {
      const c = g.contracts[g.flights[id]?.contractId ?? ''];
      if (c?.pattern.kind === 'legs' && c.pattern.hold) return c.id;
    }
    return null;
  };
  /** The cabin crew's earlier report (absent: the type's default, as timeline.cabinEarly reads it). */
  const early = (d: Duty) => d.cabinEarly ?? cabinEarlyOf(g.fleet[acId]?.typeId ?? '');
  const leadsFromAway = (d: Duty) => (g.flights[d.flightIds[0]]?.from ?? home) !== home;
  // v0.5.2: empty duties after the trip's last revenue duty are their own pilots-only trip (a ferry: the cabin
  // crew aren't needed at the destination and go home by ticket; the pilots usually fly on, crew.planCrew drop).
  const close = () => {
    let k = cur.length;
    while (k > 0 && empty(cur[k - 1])) k--;
    // v0.19.5 (BLU2266 BKK–BRU) empty duties before the trip's first passenger duty, leaving from away, are their own
    // pilots-only trip too: no passengers, no cabin crew needed (ORO.CC.100). The cabin crew go straight to where the
    // passengers board (a ticket, or a ride on the empty leg itself); before, the whole cabin was flown out to Bangkok
    // two days early to sit in an empty aircraft for 12 h, and the empty leg showed "Crew missing: PUR, CC".
    // Only a long move (longLead): a short hop keeps one crew (bot seed 2: LGW–CPH, 2 h, split off, needed a captain
    // of its own the day before the job's, and the swap that covered it left the job short).
    let h = 0;
    while (h < k && empty(cur[h])) h++;
    if (h > 0 && h < k && leadsFromAway(cur[0]) && longLead(g, cur.slice(0, h))) {
      newPairing(g, cur.slice(0, h), acId, null);
      cur = cur.slice(h);
      k -= h;
    }
    if (k > 0 && k < cur.length) {
      augmentWithPilots(g, newPairing(g, cur.slice(0, k), acId, null));
      newPairing(g, cur.slice(k), acId, null);
    } else if (cur.length) augmentWithPilots(g, newPairing(g, cur, acId, null));
    cur = [];
  };
  for (const d of duties) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const firstDep = g.flights[d.flightIds[0]]?.from;
      const days = new Set(cur.map((x) => dayOf(x.report)));
      days.add(dayOf(d.report));
      const gap = d.report - last.release;
      if (gap >= LIMITS.recovery && nightsIn(home, last.release, d.report) >= 2) anchor = d.report;
      // Crew-planning round: one crew flies on only after the rest the check asks (the duty's length when longer than
      // 10 h, 14 h after an augmented day or across 4+ time zones, +4 h after an extension), not a flat 10 h. (Bot
      // seed 2: LIS–LXR–MGQ, 12:20 on duty, then MGQ–LXR–LIS 10:40 later: one trip nobody could ever fly, empty for
      // 85 days.) Shorter, the next duty is a trip of its own: another crew positioned out to it.
      // (Code review: the cabin crew's earlier report counts at both ends: their day is longer and their next one
      // starts sooner. A widebody's days 10:05 apart read 'Rest 9:50 < 10:00' for every cabin crew member.)
      const need = minRest({ dutyMin: last.release - last.report + early(last), atHome: false, augmented: last.augment > 0, tzShift: tzDeltaH(home, last.restAt, last.release), extended: !!last.ext });
      // v0.12.1 a held job (a world tour): one crew all the way round, its days on the ground the rest (the 168 h,
      // the cumulative limits and the days off are the crew check's to judge, as on any trip).
      const tour = heldBy(last) !== null && heldBy(last) === heldBy(d);
      const cont = last.restAt !== home && firstDep === last.restAt && gap - early(d) >= need && (tour || (gap <= 3 * DAY && days.size <= LIMITS.blockDays && d.release + homeLeg(d, home) - anchor <= TRIP_SPAN));
      if (!cont) close();
    }
    if (!cur.length) anchor = d.report;
    cur.push(d);
    if (d.restAt === home) close();
  }
  close();
}

// ---------- deployments ----------

const rotation = (g: GameState) => g.company.policies.rotationWeeks * 7 * DAY;

/**
 * Rotations round (v0.16.4): a set whose next change would fall within this of the deployment's end stays to the end
 * instead (no fresh set flown out for a stub of a few days); the first tours are staggered over this span past the
 * rotation, never short of it (the player: crews go home at five weeks or more).
 */
export const TOUR_TAIL = 7 * DAY;
/** Rotations round: a set's work block the chaining aims for (then its two days off together). */
const RUN_DAYS = 4;

function periodStaggered(dep: Deployment, s: number, t: Minute, R: number): { from: Minute; to: Minute } | null {
  const a = dep.anchors?.[s];
  if (a === undefined) return null;
  // v0.18.2 a set being stood down (resizeDeployments) has no period from its last tour's end.
  const until = dep.setEnd?.[s];
  if (until !== undefined && t >= until) return null;
  // The first period runs from the deployment's start to the first change (Rotations round: up to a few days past R).
  // v0.17.2 a set added later (its first change a rotation after the duty it was added for) starts then: its first tour
  // is the rotation long, not from the deployment's start (SGN: sets added in September read 63- and 66-day tours).
  // v0.27.4 a set added to a base whose crews change together starts on its own day and joins the common change.
  const from = dep.setFrom?.[s] ?? (a - R > dep.start + TOUR_TAIL ? a - R : dep.start);
  if (t < a) return t < from ? null : { from, to: a };
  const k = Math.floor((t - a) / R);
  return { from: a + k * R, to: a + (k + 1) * R };
}

/**
 * v0.27.4 the player ("in real ACMI everyone goes in bulk"): a day every crew at the base changes on, a rotation apart
 * (any of them: the changes lie a rotation apart). A new base has it from its start (every set's first change the same
 * day); an older base whose sets change apart joins it set by set (alignDeployments). Undefined: the sets change apart.
 */
export function changeGrid(dep: Deployment): Minute | undefined {
  if (dep.join) {
    const js = Object.values(dep.join);
    return js.length ? Math.min(...js) : undefined;
  }
  const a = dep.anchors;
  if (!a?.length) return undefined;
  for (let s = 0; s < a.length; s++) if (dep.setFrom?.[s] === undefined && a[s] !== a[0]) return undefined;
  return a[0];
}

function periodRaw(dep: Deployment, s: number, t: Minute, R: number): { from: Minute; to: Minute } | null {
  const j = dep.join?.[s];
  if (j === undefined) return periodStaggered(dep, s, t, R);
  // From its join on, the set changes with the others.
  if (t >= j) {
    const until = dep.setEnd?.[s];
    if (until !== undefined && t >= until) return null;
    const k = Math.floor((t - j) / R);
    return { from: j + k * R, to: j + (k + 1) * R };
  }
  const per = periodStaggered(dep, s, t, R);
  if (!per) return null;
  // The set's period running over its join ends there; one that ends short of it by less than a week runs on to it.
  if (per.to > j) return { from: per.from, to: j };
  if (j - per.to < TOUR_TAIL) {
    const next = periodStaggered(dep, s, per.to, R);
    if (next && next.to > j) return { from: per.from, to: j };
  }
  return per;
}

/**
 * On-station period of set s that contains t (null before the set exists). Rotations round: the last period before the
 * deployment's end absorbs a stub shorter than TOUR_TAIL (the set stays to the end).
 */
export function periodOf(dep: Deployment, s: number, t: Minute, R: number): { from: Minute; to: Minute } | null {
  const per = periodRaw(dep, s, t, R);
  if (!per) return null;
  const end = dep.end;
  // t falls in the stub after the last change: that change never happens; the previous period runs to the end.
  if (per.from > dep.start && per.from < end && end - per.from <= TOUR_TAIL) {
    const prev = periodRaw(dep, s, per.from - 1, R);
    if (prev) return { from: prev.from, to: end };
  }
  if (per.to < end && end - per.to <= TOUR_TAIL) return { from: per.from, to: end };
  return per;
}

/**
 * First tour change per set. Rotations round: every first tour is at least the rotation long, the sets staggered after
 * it (v0.17.2 a day apart: 35, 36, 37, 38 days for four sets at five weeks); before, the stagger cut the first tours short
 * (9, 18, 26 and 35 days), a short stint and two more tickets for every set but the last.
 */
function anchorsFor(start: Minute, sets: number, R: number): Minute[] {
  const out: Minute[] = [];
  // v0.17.2 the player's rotation length, followed closely: the changes a day apart (at most TOUR_STAGGER days past it),
  // not spread over a week (35, 37, 40, 42 days read as six-week tours at five weeks).
  // v0.27.4 the player: every crew changes on the same day (was: the changes a day apart, a stream of tickets).
  for (let s = 0; s < sets; s++) out.push(start + R);
  return out;
}

/**
 * v0.27.4 a set added to a base whose crews change together (changeGrid): from the duty's day to the first common change
 * a week or more on (its first tour a little longer than the rotation at most), then with the others. Null: the base's
 * sets change apart (the set's own change a rotation after the duty, as before).
 */
function joinGrid(dep: Deployment, report: Minute, R: number): { from: Minute; anchor: Minute } | null {
  const gr = changeGrid(dep);
  if (gr === undefined) return null;
  const from = dayStart(report);
  const k = Math.ceil((from + TOUR_TAIL - gr) / R);
  return { from, anchor: gr + Math.max(k, 0) * R };
}

/**
 * v0.27.4 (daily) an older base whose sets change a few days apart joins one common change, set by set: each set's next
 * tour after the ones planned (the programme rolls in four weeks ahead) runs to the first common change a week or more
 * on (one tour between a week and a little over a rotation long), and from then on every set changes on the same day,
 * a rotation apart. The common day is a rotation after the middle set's change. Tours planned are never cut; one planned
 * far ahead (the aircraft's leg home at the end) takes the period the common change gives it.
 */
export function alignDeployments(g: GameState): void {
  const R = rotation(g);
  const H = g.now + BAL.scheduleHorizonDays * DAY;
  for (const dep of Object.values(g.deployments)) {
    if (dep.join || !dep.anchors || dep.anchors.length < 2 || changeGrid(dep) !== undefined || dep.end <= g.now) continue;
    const tours = dep.pairingIds.map((id) => g.pairings[id]).filter((p): p is Pairing => !!p?.tour && p.status !== 'broken');
    const ends: Minute[] = [];
    for (let s = 0; s < dep.anchors.length; s++) {
      let f = Math.max(g.now, dep.start);
      for (const p of tours) if (p.tour!.set === s && p.tour!.from < H) f = Math.max(f, p.tour!.to);
      const per = periodStaggered(dep, s, f - 1, R);
      if (per) ends[s] = per.to;
    }
    const sorted = ends.filter((x) => x !== undefined).sort((a, b) => a - b);
    if (!sorted.length) continue;
    const base = sorted[Math.floor((sorted.length - 1) / 2)];
    const join: Record<number, Minute> = {};
    for (let s = 0; s < ends.length; s++) {
      if (ends[s] === undefined) continue;
      const j = base + Math.ceil((ends[s] + TOUR_TAIL - base) / R) * R;
      if (j < dep.end - TOUR_TAIL) join[s] = j;
    }
    if (!Object.keys(join).length) continue;
    dep.join = join;
    for (const p of tours) {
      const j = join[p.tour!.set];
      if (j === undefined || p.tour!.from < j || p.status !== 'planned') continue;
      const d = p.dutyIds.map((id) => g.duties[id]).find((x) => !!x);
      const per = d ? periodOf(dep, p.tour!.set, d.report, R) : null;
      if (per) p.tour = { ...p.tour!, from: per.from, to: per.to };
    }
  }
}

/** v0.17.2 the most days past the rotation length a set's first tour runs (the sets' changes a day apart). */
export const TOUR_STAGGER = 3;

interface TourState {
  set: number;
  from: Minute;
  to: Minute;
  pairing: Pairing | null;
  duties: Duty[];
  segs: Seg[];
  days: number[];
  /** Rotations round: worked days with the eve of an early report (the 7-days-off-in-28 cap, LIMITS.workDays28). */
  work: number[];
}

/** A duty as a virtual crew set's seg (no tickets); v0.7.2 from the cabin crew's earlier report (the longer day). */
function virtualSeg(g: GameState, d: Duty, tripStart: Minute, base: string, fresh = false): Seg {
  const dep = g.flights[d.flightIds[0]]?.from ?? d.restAt;
  const tz = referenceTime(base, dep, Math.min(tripStart, d.report), d.report).tz;
  const p = g.pairings[d.pairingId];
  const early = p ? cabinEarly(g, p, d) : 0;
  const start = d.report - early;
  const k = disruptiveKinds(tz, start, d.release);
  return mkSeg({
    kind: 'duty', start, end: d.release, fdp: d.fdp + early, maxFdp: d.maxFdp + (d.discretion ?? 0) + early, block: dutyBlock(g, d), sectors: d.sectors,
    aug: d.augment > 0, disruptive: k.early || k.late || k.night, early: k.early, late: k.late, night: k.night, ...(d.ext ? { ext: true } : {}),
    rest: minRest({ dutyMin: d.release - start, atHome: d.restAt === base, augmented: d.augment > 0, tzShift: tzDeltaH(base, d.restAt, d.release), extended: !!d.ext }),
    at: d.restAt, from: dep, dutyId: d.id, fresh,
  });
}

interface Chainer {
  take(d: Duty, why?: string[]): boolean;
  tours: Map<string, TourState>;
}

/** Rotations round, dev/audit hook: a deployment duty no set on station could take, with each set's refusal. */
let chainSpy: ((g: GameState, dep: Deployment, d: Duty, why: string[]) => void) | null = null;
export function setChainSpy(f: typeof chainSpy): void {
  chainSpy = f;
}
/** The crewOk hook's last refusal, in words (set by roster.ts for the spy). */
let crewOkWhy = '';
export function noteCrewOkWhy(s: string): void {
  crewOkWhy = s;
}

/**
 * Round-robin chaining: each duty (report order) goes to the on-station set free longest (earliest rest end)
 * that stays legal (rest, FDP, cumulative, recovery, 6-on/2-off); ties by set index. Crewed tours also check
 * their real crew (via `crewOk`: 0 no, 1 only with a day off moved, 2 as rostered). v0.9 round 4: a set whose crew
 * need no change comes before one whose days off would move, and the move is made only for the set picked
 * (`crewTake`), not for every set asked.
 */
function chainer(g: GameState, dep: Deployment, crewOk: (p: Pairing, d: Duty) => number, crewTake: (p: Pairing, d: Duty) => void = () => {}, sizing = false): Chainer {
  const R = rotation(g);
  const home = g.company.homeBase;
  const dayOf = (t: Minute) => Math.floor((t + offsetAt(dep.base, t)) / DAY);
  // v0.9 round 5: the sizing trial counts the eve of a report before 06:00 as a worked day of the set (a day off runs
  // to 06:00: dayPlan.ts offDaysHit), and gives such a duty first to a set that worked the eve (as the real chaining
  // does for crewed sets), so a programme whose early wave has no later wave to come back on is sized one set larger
  // and a mixed programme is not. The real chaining keeps the plain day count (round 4: counting the eve there made
  // the sets refuse duties, which then flew as trips from base).
  const mf = BAL.v09.roster.off.morningFree;
  const daysOf = (d: Duty): number[] => (sizing ? [...new Set([dayOf(d.report - mf), dayOf(d.report)])] : [dayOf(d.report)]);
  const tours = new Map<string, TourState>();
  // v0.23 the part of a tour that takes its new duties: its latest part (by start; was: the last listed, which a split
  // in the middle is), and one seated by the set's own members before one a guest covers (a guest's seat never grows:
  // chainDeployment gives the new duties a part of their own when every part has a guest).
  const guests = (p: Pairing) => p.slots.some((x) => x.guest && x.crewId);
  for (const pid of dep.pairingIds) {
    const p = g.pairings[pid];
    if (!p?.tour) continue;
    const was = tours.get(`${p.tour.set}:${p.tour.from}`)?.pairing;
    if (was && (guests(p) !== guests(was) ? guests(p) : p.start < was.start)) continue;
    const duties = p.dutyIds.map((id) => g.duties[id]).filter((d): d is Duty => !!d);
    tours.set(`${p.tour.set}:${p.tour.from}`, {
      set: p.tour.set, from: p.tour.from, to: p.tour.to, pairing: p, duties,
      segs: duties.map((d) => virtualSeg(g, d, p.start, home)), days: [...new Set(duties.map((d) => dayOf(d.report)))].sort((a, b) => a - b),
      work: [...new Set(duties.flatMap((d) => [dayOf(d.report - mf), dayOf(d.report)]))].sort((a, b) => a - b),
    });
  }
  const take = (d: Duty, why?: string[]): boolean => {
    let pick: TourState | null = null;
    let pickRest = Infinity;
    let pickRank = 0;
    let pickEve = false;
    const sets = dep.anchors?.length ?? 0;
    // Round 4: an early report (before 06:00) goes first to a crewed set that worked the day before (a set inside its
    // block keeps the early wave; a day off runs to 06:00, dayPlan.ts offDaysHit), so the set coming off its days
    // off starts on the later wave. Crewed sets only: the sizing (virtual sets) and the 6-on/2-off model are as before.
    const eve = dayOf(d.report - BAL.v09.roster.off.morningFree);
    const early = eve !== dayOf(d.report);
    for (let s = 0; s < sets; s++) {
      const per = periodOf(dep, s, d.report, R);
      if (!per) {
        why?.push(`set ${s}: no period`);
        continue;
      }
      const key = `${s}:${per.from}`;
      // (v0.17.2 an older save's tour of an added set keeps the period it was rostered with, from the deployment's start.)
      const st = tours.get(key) ?? [...tours.values()].find((x) => x.set === s && x.pairing && x.to === per.to && x.from <= d.report) ?? { set: s, from: per.from, to: per.to, pairing: null, duties: [], segs: [], days: [], work: [] };
      const dd = daysOf(d);
      const days = dd.every((x) => st.days.includes(x)) ? st.days : [...new Set([...st.days, ...dd])].sort((a, b) => a - b);
      if (longestWorkBlock(days) > LIMITS.blockDays) {
        why?.push(`set ${s}: 6-on/2-off block`);
        continue;
      }
      // Rotations round: at most 21 worked days (eves of early reports included) in any 28 of the tour, so a set keeps
      // its 7 local days off a month on station. Before, a set's first tour was 9 days and the month floor was found
      // only by the crew-level check: the seat then went to nobody (bot: a Dhaka tour of 19 duties in 30 days uncrewed).
      const we = [dayOf(d.report - mf), dayOf(d.report)];
      const work = we.every((x) => st.work.includes(x)) ? st.work : [...new Set([...st.work, ...we])].sort((a, b) => a - b);
      if (work.length > LIMITS.workDays28 && overWorkDays(work, we)) {
        why?.push(`set ${s}: days off in 28`);
        continue;
      }
      const tripStart = Math.min(st.duties[0]?.report ?? d.report, d.report);
      const i = st.segs.findIndex((x) => x.start > d.report);
      const at = i < 0 ? st.segs.length : i;
      const last = st.segs[at - 1];
      const segs = [...st.segs.slice(0, at), virtualSeg(g, d, tripStart, home, true), ...st.segs.slice(at)];
      // A fresh set arrives rested the day before its period (positioning counts as duty).
      // Rotations round: the set is free from the day before its period (freeSince): a long gap before its first known duty
      // is a recovery rest, so a lone duty far into an empty period (a deployment's return leg months out) is not refused
      // for "no 36 h recovery in 168 h" and flown as a trip from base.
      const ctx: TimelineCtx = { base: home, restUntil: -Infinity, lastRecovery: per.from - DAY, freeSince: per.from - DAY, blockYear: 0, blockYearOf: yearOf(d.report), slack: BAL.rosterSlack };
      const bad = why ? evalSegs(ctx, segs).filter((i) => i.level === 'illegal' && i.code !== 'fdp') : null;
      if (bad ? bad.length : evalSegs(ctx, segs).some((i) => i.level === 'illegal' && i.code !== 'fdp')) {
        why?.push(`set ${s}: ${bad!.map((i) => `${i.code} (${i.text})`).join("+")} days ${st.days.join(",")}`);
        continue;
      }
      crewOkWhy = '';
      const rank = st.pairing && crewCount(st.pairing) > 0 ? crewOk(st.pairing, d) : 2;
      if (!rank) {
        why?.push(`set ${s}: crew ${crewOkWhy || '?'}`);
        continue;
      }
      const restEnd = last ? last.end + last.rest : -Infinity;
      // Rotations round: a set inside a work block (it worked the day before, and the block has room) comes before one
      // on its days off, so a set works its days in a row and then has its two days off together (4 on, 2 off with
      // three sets on two waves). Round-robin by rest end alone spread the duties every other day and no set ever got
      // two days off in a row, so the 6-on/2-off rule failed within a tour and the sizing asked for twice the sets
      // (the short first tours of the old stagger had hidden it).
      // Blocks of at most RUN_DAYS (4 on, 2 off: the 36 h recovery then always falls inside 168 h; a 6-day block broke
      // it and left the duty to nobody).
      let runLen = 0;
      for (let k = dayOf(d.report) - 1; st.days.includes(k); k--) runLen++;
      const run = runLen > 0 && runLen < RUN_DAYS && longestWorkBlock(days) <= LIMITS.blockDays;
      const onEve = (early && (sizing || (!!st.pairing && crewCount(st.pairing) > 0)) && st.days.includes(eve)) || run;
      if (rank > pickRank || (rank === pickRank && (Number(onEve) > Number(pickEve) || (onEve === pickEve && restEnd < pickRest)))) {
        pick = st;
        pickRest = restEnd;
        pickRank = rank;
        pickEve = onEve;
      }
    }
    if (!pick) return false;
    if (pickRank === 1 && pick.pairing) crewTake(pick.pairing, d);
    const key = `${pick.set}:${pick.from}`;
    tours.set(key, pick);
    pick.duties.push(d);
    pick.duties.sort((x, y) => x.report - y.report);
    pick.segs.push(virtualSeg(g, d, pick.duties[0].report, home));
    pick.segs.sort((x, y) => x.start - y.start);
    const dd = daysOf(d);
    if (!dd.every((x) => pick.days.includes(x))) pick.days = [...new Set([...pick.days, ...dd])].sort((a, b) => a - b);
    const we = [dayOf(d.report - mf), dayOf(d.report)];
    if (!we.every((x) => pick.work.includes(x))) pick.work = [...new Set([...pick.work, ...we])].sort((a, b) => a - b);
    return true;
  };
  return { take, tours };
}

/** Any 28-day window holding one of `days` has more than LIMITS.workDays28 of the (sorted) worked days. Pure. */
function overWorkDays(work: number[], days: number[]): boolean {
  for (const k of days) {
    for (const lo of [k - 27, k]) {
      let n = 0;
      for (const x of work) if (x >= lo && x < lo + 28) n++;
      if (n > LIMITS.workDays28) return true;
    }
  }
  return false;
}

/**
 * Hook for crewed tours (set by roster.ts to avoid an import cycle): can every crew member of p also fly d? 0 no,
 * 1 only with a planned day off moved (crewTakeHook does that once the set is picked), 2 as rostered. Pure.
 */
let crewOkHook: (g: GameState, p: Pairing, d: Duty) => number = () => 2;
export function setCrewOkHook(f: (g: GameState, p: Pairing, d: Duty) => number): void {
  crewOkHook = f;
}
let crewTakeHook: (g: GameState, p: Pairing, d: Duty) => void = () => {};
export function setCrewTakeHook(f: (g: GameState, p: Pairing, d: Duty) => void): void {
  crewTakeHook = f;
}

/** Hook (roster.ts): re-plans the crew's tickets after a crewed tour grew past its ends (the ticket home moves). */
let retickHook: (g: GameState, p: Pairing) => void = () => {};
export function setRetickHook(f: (g: GameState, p: Pairing) => void): void {
  retickHook = f;
}

/**
 * v0.25 r2 the fewest sets on station a deployment's duties could need (the sizing's first guess, before its chaining
 * trial), from the work, not the busiest day: the duty-days in the next 28 days at what one set can work in 28 (blocks of
 * RUN_DAYS on, two days off: 18.7 days, under the 21-in-28 FTL floor), the block hours at BAL.cabinBHMonth a person, and
 * the most duties that overlap in time (each with the minimum rest after it: two duties a day that do not overlap are
 * still two sets only when one set cannot rest between them). Was: the busiest day × 8/6 then one or two sets more
 * (player's save: 4 sets on station for one rotation a day, crew at 25 h in 28 days while Planning asked to hire 18).
 * Pure.
 */
export function setsFromDuties(g: GameState, duties: Duty[], start: Minute): number {
  if (!duties.length) return 1;
  // Whole days (a programme of 28 days whose last duty ends at 19:00 on day 28 is 28 days, not 27.8).
  const span = Math.min(28, Math.max(14, Math.ceil((duties[duties.length - 1].release - start) / DAY - 1e-9)));
  let bh = 0;
  let n = 0;
  const edges: [Minute, number][] = [];
  for (const d of duties) {
    if (d.report >= start + span * DAY) continue;
    bh += dutyBlock(g, d);
    n++;
    edges.push([d.report, 1], [d.release + minRest({ dutyMin: d.release - d.report, atHome: false, augmented: !!d.augment, tzShift: 0 }), -1]);
  }
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let peak = 0;
  let at = 0;
  for (const [, k] of edges) peak = Math.max(peak, (at += k));
  const per28 = (28 * RUN_DAYS) / (RUN_DAYS + 2);
  return Math.max(1, peak, Math.ceil((n * 28) / span / per28 - 1e-9), Math.ceil(((bh / 60) * 28) / span / BAL.cabinBHMonth - 1e-9));
}

/**
 * Sets on station for a deployment's duties at its start: setsFromDuties, then more only while a chaining trial on fresh
 * sets takes more of the duties (their 6-on/2-off blocks, 21 days in 28, the 36 h recovery and the early reports' eves).
 * v0.25 r2: was max(busiest day × 8/6, block hours / 85) and up, then one more set (two at a far base) as duties came;
 * resizeDeployments now takes the spare sets off once the programme shows them.
 */
function sizeSets(g: GameState, dep: Deployment, duties: Duty[], start: Minute, R: number): number {
  const sets = setsFromDuties(g, duties, start);
  // v0.9 fix: more sets only while they take more duties (a duty no set can take, a stray one far out, sized a
  // HAM base at 10 sets on station and the fleet at 17 crews a seat); the strays fly as trips.
  let best = { sets, taken: -1 };
  for (let n = sets; n <= BAL.maxSetsOnStation; n++) {
    const trial: Deployment = { ...dep, start, anchors: anchorsFor(start, n, R), pairingIds: [], join: undefined, setFrom: undefined };
    const ch = chainer(g, trial, () => 2, undefined, true);
    let taken = 0;
    for (const d of duties) if (ch.take(d)) taken++;
    if (taken > best.taken) best = { sets: n, taken };
    // One more set may still help (anchors stagger differently); two in a row that do not, never.
    if (taken === duties.length || n >= best.sets + 2) break;
  }
  return best.sets;
}

/**
 * v0.18.2 (daily) every deployment under way is sized again on the programme ahead (the next 28 days' duties): fewer sets
 * on station when fewer take every duty the sets now take (a set is stood down at the end of its last planned tour: no
 * one is sent home early, no tour is cut), and room for more when the programme grew (chainDeployment adds them as
 * duties come). The crew plan then counts the sets really needed (sets.ts familyNeeds). Was: sized once before the
 * programme began and never smaller (player's save: 4–5 sets for 0.75–1.6 duties a day).
 * v0.25 r2: down to the fewest sets a trial on fresh sets finds take every duty the sets on station take (was: one set
 * at a time, only from 3 sets, always one spare on station on top of the plan's reserve of one in five), several sets
 * stood down at once, the sets grown for strays too.
 */
export function resizeDeployments(g: GameState): void {
  const R = rotation(g);
  for (const dep of Object.values(g.deployments)) {
    const n0 = dep.anchors?.length ?? 0;
    if (!dep.anchors || n0 < 2 || dep.start > g.now + 7 * DAY || dep.end < g.now + 21 * DAY) continue;
    // Sets being stood down: once the last one's last tour is over, its anchor goes (the last first, so the set
    // numbers of those staying never change).
    let popped = false;
    for (let last = dep.anchors.length - 1; last >= 1; last--) {
      const cut = dep.setEnd?.[last];
      if (cut === undefined || cut > g.now || dep.pairingIds.some((id) => { const p = g.pairings[id]; return !!p?.tour && p.tour.set === last && p.status !== 'done' && p.status !== 'broken'; })) break;
      dep.anchors.pop();
      if (dep.setFrom) delete dep.setFrom[last];
      delete dep.setEnd![last];
      if (!Object.keys(dep.setEnd!).length) delete dep.setEnd;
      dep.setsOnStation = dep.anchors.length;
      popped = true;
    }
    if (popped || dep.setEnd) continue;
    const ds: Duty[] = [];
    for (const p of Object.values(g.pairings)) {
      if (p.aircraftId !== dep.aircraftId || (p.deploymentId !== dep.id && p.contractId !== dep.contractId)) continue;
      for (const id of p.dutyIds) {
        const d = g.duties[id];
        if (d && !d.done && d.report > g.now && d.report < g.now + 28 * DAY && !emptyDuty(g, d)) ds.push(d);
      }
    }
    if (ds.length < 7) continue;
    ds.sort((a, b) => a.report - b.report || (a.id < b.id ? -1 : 1));
    const want = setsFromDuties(g, ds, g.now);
    // More: room for the chaining to add them as the duties come.
    if (want > (dep.sized ?? n0)) dep.sized = Math.min(BAL.maxSetsOnStation, want);
    if (want >= n0) continue;
    // (A deployment starting within the week: its programme from its start.)
    const from = dayStart(Math.max(g.now, dep.start));
    const trial = (n: number) => {
      const ch = chainer(g, { ...dep, start: from, anchors: anchorsFor(from, n, R), pairingIds: [], setEnd: undefined, join: undefined, setFrom: undefined }, () => 2, undefined, true);
      let taken = 0;
      for (const d of ds) if (ch.take(d)) taken++;
      return taken;
    };
    const all = trial(n0);
    let m = n0;
    for (let n = want; n < n0; n++) {
      if (trial(n) >= all) {
        m = n;
        break;
      }
    }
    if (m >= n0) continue;
    // Each set from m up stood down at the end of its last tour planned (none: at once).
    for (let s = m; s < n0; s++) {
      let end = g.now;
      for (const id of dep.pairingIds) {
        const p = g.pairings[id];
        if (p?.tour && p.tour.set === s && p.status !== 'done' && p.status !== 'broken') end = Math.max(end, p.tour.to);
      }
      (dep.setEnd ??= {})[s] = end;
    }
    dep.sized = Math.min(dep.sized ?? n0, m);
  }
}

/**
 * Places free deployment duties into tours (creating the deployment and sizing its sets on first use).
 * Returns the duties no set can legally take (they become trips).
 */
function chainDeployment(g: GameState, c: Contract, acId: string, duties: Duty[]): Duty[] {
  if (c.pattern.kind !== 'base') return duties;
  const base = c.pattern.base;
  const R = rotation(g);
  duties.sort((a, b) => a.report - b.report || (a.id < b.id ? -1 : 1));
  let dep = Object.values(g.deployments).find((x) => x.contractId === c.id && x.aircraftId === acId);
  // v0.12.1 a base signed more than the schedule horizon ahead was sized on its positioning duty alone (the programme's
  // flights roll in 28 days ahead): 2 sets for a 747 slipping crews at Cairns, Perth and Chennai, the rest flown as trips
  // from Lisbon (bot seed 1). Every base (v0.12.1: was far bases only; seed 1's A320 base at Riyadh flew 19 duties as
  // trips from Lisbon, every base started at 2 sets) is sized again on the programme's own duties when they come, while
  // no tour is planned yet and before the programme starts (an older save's deployment under way keeps its sizing).
  const work = duties.some((d) => !emptyDuty(g, d));
  // v0.27.3 the player ("I keep getting crew alarms for this Jetstar contract"): a base signed long ahead whose first
  // duty planned was the aircraft's leg home at the end (the leg out was a trip) made its deployment start that day,
  // 3 Jul 2029 for a lease from 30 Nov 2028. Every duty of the programme fell before it, so none joined a tour: each
  // flew as a trip from Lisbon, crews ran out of rest at Melbourne, and flights were sub-chartered or paid penalties.
  // A deployment with no tour on record yet starts again at its first duty with work (today at the earliest).
  const firstWork = duties.find((d) => !emptyDuty(g, d) && d.report >= g.now);
  const late = !!dep && !!firstWork && firstWork.report < dep.start && !dep.pairingIds.some((id) => !!g.pairings[id]);
  if (!dep || late || (!dep.work && work && !dep.pairingIds.length && g.now < c.start)) {
    // (Root cause, v0.27.3: signed on 3 Oct, the programme's own flights roll in 28 days ahead, the ferry out from
    // Minneapolis flew as a trip, so the one duty here was the ferry home in July. A base made before any work duty starts
    // on the contract's first day, not on whatever empty duty it saw first.)
    const start = late ? dayStart(Math.max(g.now, firstWork!.report)) : dep?.start ?? dayStart(work ? duties[0].report : Math.max(g.now, Math.min(c.start, duties[0].report)));
    if (dep && late) {
      dep.start = start;
      delete dep.setEnd;
      delete dep.setFrom;
      delete dep.join;
    }
    dep ??= { id: nextId(g, 'dp'), contractId: c.id, aircraftId: acId, base, start, end: Math.max(c.end, duties[duties.length - 1].release), setsOnStation: 0, pairingIds: [] };
    // ... and until they come, on its pattern (crew/farBase.ts patternSets), so the crew are hired in time.
    const sets = Math.max(sizeSets(g, dep, duties, start, R), patternSets(c.pattern, g.fleet[acId]?.typeId));
    dep.setsOnStation = sets;
    dep.sized = sets;
    dep.anchors = anchorsFor(start, sets, R);
    if (work) dep.work = true;
    g.deployments[dep.id] = dep;
  }
  dep.sized ??= dep.setsOnStation;
  dep.anchors ??= anchorsFor(dep.start, dep.setsOnStation, R);
  dep.end = Math.max(dep.end, duties[duties.length - 1].release);
  const ch = chainer(g, dep, (p, d) => crewOkHook(g, p, d), (p, d) => crewTakeHook(g, p, d));
  const left: Duty[] = [];
  // v0.12.1 two at a far base: a stray flown from home there is two long-haul tickets for a whole crew, and the first
  // days of a programme slipping crews at its outstations need a crew already at each (seed 1: Perth's first morning
  // flew from Lisbon).
  const grow = farBase(g.company.homeBase, base, dep.start) ? 2 : 1;
  for (const d of duties) {
    const why: string[] | undefined = chainSpy ? [] : undefined;
    if (ch.take(d, why)) continue;
    // One extra set at most beyond the sizing (a whole tour of crew for a stray duty is waste: it flies as a
    // trip from base instead); a duty before the deployment's start can't join any set.
    // Rotations round: and only for a duty a week or more ahead (a programme bigger than its sizing), never for one
    // this week that a late landing, a sick call or a limit took off its set: that is one trip, not a new set for 35 days.
    // v0.25 r2 a set being stood down (resizeDeployments) stays on first: its anchor and crew are there already.
    const down = d.report >= dep.start && d.report - g.now >= TOUR_TAIL && dep.setEnd ? Object.keys(dep.setEnd).map(Number).sort((a, b) => a - b) : [];
    if (down.length) {
      delete dep.setEnd![down[0]];
      if (down.length === 1) delete dep.setEnd;
      dep.sized = Math.max(dep.sized, down[0] + 1);
      if (ch.take(d, why)) continue;
    }
    if (d.report >= dep.start && d.report - g.now >= TOUR_TAIL && dep.anchors.length < Math.min(BAL.maxSetsOnStation, dep.sized + grow)) {
      const join = joinGrid(dep, d.report, R);
      if (join) (dep.setFrom ??= {})[dep.anchors.length] = join.from;
      dep.anchors.push(join ? join.anchor : dayStart(d.report) + R);
      dep.setsOnStation = dep.anchors.length;
      if (ch.take(d, why)) continue;
    }
    left.push(d);
    if (chainSpy && why) chainSpy(g, dep, d, why);
  }
  for (const st of ch.tours.values()) {
    if (st.pairing) {
      let p = st.pairing;
      const fresh = st.duties.filter((d) => !p.dutyIds.includes(d.id));
      if (!fresh.length) continue;
      const [from, to] = [p.start, p.end];
      // v0.23 a part a guest covers (crew planned person by person) never grows: the guest holds its duties only. The
      // new duties are a part of their own with the set's members in their seats and the guest's seat open (the roster
      // fills it: the member back from their days off, or whoever is free then).
      if (p.slots.some((x) => x.guest && x.crewId)) {
        const old = p;
        const np: Pairing = {
          id: nextId(g, 'p'), aircraftId: old.aircraftId, contractId: old.contractId, deploymentId: old.deploymentId, base: old.base,
          start: fresh[0].report, end: fresh[fresh.length - 1].release, dutyIds: [],
          slots: old.slots.filter((x) => !x.extra).map((x) => ({ role: x.role, crewId: x.guest ? null : x.crewId, ...(x.above ? { above: true as const } : {}), ...(x.reserve ? { reserve: true as const } : {}), ...(x.locked && !x.guest ? { locked: true as const } : {}) })),
          status: 'planned', legality: 'legal', tour: { ...old.tour! },
        };
        g.pairings[np.id] = np;
        dep.pairingIds.push(np.id);
        // The members' tickets home (after the old part's last duty) go with them to the new last duty.
        const lastOld = old.dutyIds.map((id) => g.duties[id]).filter((d): d is Duty => !!d && !d.done).sort((a, b) => a.report - b.report).pop();
        const lastNew = [...fresh].sort((a, b) => a.report - b.report).pop()!;
        if (lastOld && lastNew.report > lastOld.report) {
          const members = new Set(np.slots.filter((x) => x.crewId).map((x) => x.crewId!));
          for (const fid of [...lastOld.deadheadIds]) {
            const f = g.flights[fid];
            if (!f || f.status !== 'scheduled' || f.std < lastOld.release || f.std <= g.now) continue;
            const on = f.kind === 'deadhead' ? f.crewIds : f.riders ?? [];
            if (!on.length || !on.every((id) => members.has(id))) continue;
            lastOld.deadheadIds = lastOld.deadheadIds.filter((x) => x !== fid);
            lastNew.deadheadIds.push(fid);
          }
        }
        p = np;
      }
      for (const d of fresh) d.pairingId = p.id;
      p.dutyIds.push(...fresh.map((d) => d.id));
      // v0.14 a finished tour that grows again is live again: the roster, the re-checks, sickness and leaving all
      // skip a 'done' pairing (seeds 3 and 4: it flew three weeks on with a crew member who had left in its seat).
      if (p.status === 'done' || p.status === 'broken') p.status = p.dutyIds.some((id) => g.duties[id]?.done) ? 'active' : 'planned';
      for (const id of refreshPairing(g, p)) if (p !== st.pairing) releaseHook(g, p, id);
      if (crewCount(p) > 0) {
        for (const d of fresh) queueDuty(g, d);
        // v0.12.1 the tour's crew take its new days: a standby planned on one gives way (seed 6: a whole crew at Riyadh
        // flew a duty that grew into their 00:00-12:00 hotel standby, never called from it).
        for (const x of p.slots) {
          const c = x.crewId ? g.crew[x.crewId] : undefined;
          if (c?.standby?.length) for (const d of fresh) dropStandby(g, c, d.report - 60, d.release);
        }
        // Duties past the old ends: the crew stay on (tickets out/home move with the tour).
        if (p !== st.pairing || fresh.some((d) => d.report < from || d.release > to)) retickHook(g, p);
      }
      continue;
    }
    if (!st.duties.length) continue;
    const p = newPairing(g, st.duties, acId, dep.id, { set: st.set, from: st.from, to: st.to });
    dep.pairingIds.push(p.id);
  }
  dep.pairingIds.sort((a, b) => {
    const x = g.pairings[a]?.tour;
    const y = g.pairings[b]?.tour;
    return (x?.from ?? 0) - (y?.from ?? 0) || (x?.set ?? 0) - (y?.set ?? 0);
  });
  return left;
}

/** Builds (or keeps) the aircraft's duties from `from` and returns those overlapping [from, to), in time order. */
export function buildDuties(g: GameState, aircraftId: string, from: Minute, to: Minute): Duty[] {
  planAircraft(g, aircraftId, from);
  const out: Duty[] = [];
  for (const p of crewIx(g).byAircraft.get(aircraftId) ?? []) {
    for (const id of p.dutyIds) {
      const d = g.duties[id];
      if (d && d.release > from && d.report < to) out.push(d);
    }
  }
  return out.sort((a, b) => a.report - b.report);
}

// ---------- v0.7.3 contract chains (UPDATE-0.7.3.md §2.9) ----------

/** An operated chain of a programme (legs between crew-change stations, no night stop), UTC, offsets applied. */
export interface ChainShape { from: string; std: Minute; legs: { std: Minute; sta: Minute; from?: string; to?: string }[] }

export interface DutyNeed {
  mode: PlanMode | 'none';
  /** The chain's FDP (report to the last landing) and the limit of the plan found (Table 2 when none). */
  fdp: number;
  max: number;
  /** The rest plan of an augmented need, or the failed plan that rules augmentation out. */
  plan: RestPlan | null;
  /** 'Longest day 12:40 of 13:00 (2 pilots)', 'Bunks → 3 pilots, 16 h limit ✓', … */
  text: string;
  /** What blocks it when mode is 'none': no facility, cruise too short, no approval, too long whatever the rest. */
  why?: 'noRest' | 'tooShort' | 'approval' | 'tooLong' | 'cabin';
}

const kindWords = (r: AcRest): string => {
  const f = r.fc;
  if (!f) return 'No crew rest';
  return f.kind === 'fcrc' || f.kind === 'ccrc' ? 'Bunks' : f.kind === 'ldmcr' ? 'Lower-deck bunks' : f.kind === 'jSeats' ? `Business seats (class ${f.cls})` : f.kind === 'ySeats' ? `Economy seats (class ${f.cls})` : `Recliners (class ${f.cls})`;
};

/**
 * v0.7.3 what crewing one chain on this type and these facilities needs (UPDATE-0.7.3.md §2.9 C7): Table 2 at the
 * chain's report time and sectors (acclimatised at the departure), then split duty, a planned extension, 3 and 4
 * pilots with the rest plan. Round 4 `opts.stricter`: judged on the stricter of the departure and home clocks, as
 * `planAugment` and the roster do for a crew less than 48 h away (the second half of a slip). Pure.
 */
export function dutyNeed(g: GameState, typeId: string, rest: AcRest, chain: ChainShape, opts?: { stricter?: boolean }): DutyNeed {
  const fl: Flight[] = chain.legs.map((l, i) => ({
    id: `chain${i}`, from: l.from ?? (i ? `X${i}` : chain.from), to: l.to ?? `X${i + 1}`, std: l.std, sta: l.sta, block: l.sta - l.std, status: 'scheduled',
  } as Flight));
  if (!fl.length) return { mode: 'basic', fdp: 0, max: 0, plan: null, text: '' };
  const sh = shape(typeId, fl);
  const approved = g.company.approvals.includes('augmented');
  const t = typeOf(typeId);
  const seats = t.cabins[0] ? t.cabins[0].j + t.cabins[0].w + t.cabins[0].y : 180;
  const ctx: PlanCtx = { rest, canAug: approved && !!rest.fc && !!rest.cc, split: true, ext: true, cabinN: Math.max(cabinMinimum(typeId, seats), 1) };
  const pa = opts?.stricter ? planAugment(g, sh, ctx) : pickPlan(sh, { reportLocal: localMin(sh.dep, sh.report), acclimatised: true, tz: sh.dep }, ctx);
  const hmm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const hrs = (m: number) => (m % 60 ? hmm(m) : `${m / 60} h`);
  if (pa.ok) {
    if (pa.mode === 'basic') return { mode: 'basic', fdp: sh.fdp, max: pa.max, plan: null, text: `Longest day ${hmm(sh.fdp)} of ${hmm(pa.max)} (2 pilots)` };
    if (pa.mode === 'ext') return { mode: 'ext', fdp: sh.fdp, max: pa.max, plan: null, text: `Longest day ${hmm(sh.fdp)}: a planned extension (${hmm(pa.max)}), twice a week per crew` };
    if (pa.mode === 'split') return { mode: 'split', fdp: sh.fdp, max: pa.max, plan: null, text: `Longest day ${hmm(sh.fdp)}: a split duty (a ${hmm(pa.split!.net)} break on the ground → ${hmm(pa.max)})` };
    const plan = planRest(legsOf(fl), rest, pa.augment as 1 | 2, sh.fdp + pa.early, ctx.cabinN);
    const blocked = Math.max(0, ...Object.values(plan.blocked));
    const pilots = pa.augment === 1 ? '3 pilots' : 'needs a 4th pilot';
    const seatK = [rest.fc, rest.cc].find((x) => x && (x.kind === 'jSeats' || x.kind === 'ySeats' || x.kind === 'recliners'))?.kind;
    const seatsLine = blocked ? ` · ${blocked} ${seatK === 'recliners' ? 'recliners' : seatK === 'ySeats' ? 'economy seats' : 'business seats'} blocked on the long legs` : '';
    const extra = plan.extraCabin ? ` · ${plan.extraCabin} more cabin crew for in-flight rest` : '';
    return { mode: pa.mode, fdp: sh.fdp, max: pa.max, plan, text: `${kindWords(rest)} → ${pilots}, ${hrs(pa.max)} limit${pa.augment === 1 ? ' ✓' : ''}${seatsLine}${extra}` };
  }
  // Not plannable: why.
  const day = hmm(sh.fdp);
  if (sh.fdp > FDP_CAP) return { mode: 'none', fdp: sh.fdp, max: pa.max, plan: null, text: `A ${day} day is longer than any crew may fly (18 h even with 4 pilots in bunks)`, why: 'tooLong' };
  if (!rest.fc || !rest.cc) return { mode: 'none', fdp: sh.fdp, max: pa.max, plan: null, text: `No crew rest → ✗ a ${day} day needs in-flight rest`, why: 'noRest' };
  if (!approved) return { mode: 'none', fdp: sh.fdp, max: pa.max, plan: null, text: `A ${day} day needs an augmented crew: we have no approval for it`, why: 'approval' };
  for (const a of [2, 1] as const) {
    const lim = augLimitOf(rest.fc.cls, rest.cc.cls, a, longSector(sh.sectors, sh.longest), sh.early);
    if (sh.fdp > lim.max || sh.sectors > AUG_MAX_SECTORS) continue;
    const plan = planRest(legsOf(fl), rest, a, sh.fdp + lim.early, ctx.cabinN);
    if (plan.code === 'tooShort') {
      const longest = Math.max(...fl.map((f) => f.block));
      return { mode: 'none', fdp: sh.fdp, max: pa.max, plan, text: `The cruise is too short for in-flight rest (${fl.length} leg${fl.length > 1 ? 's' : ''} of ${hmm(longest)})`, why: 'tooShort' };
    }
    return { mode: 'none', fdp: sh.fdp, max: pa.max, plan, text: plan.why ?? `A ${day} day doesn't fit the cabin crew's rest`, why: 'cabin' };
  }
  if (sh.sectors > AUG_MAX_SECTORS) return { mode: 'none', fdp: sh.fdp, max: pa.max, plan: null, text: `A ${day} day with ${sh.sectors} sectors: in-flight rest allows at most 3`, why: 'tooLong' };
  return { mode: 'none', fdp: sh.fdp, max: pa.max, plan: null, text: `A ${day} day is longer than ${kindWords(rest).toLowerCase()} allow even with 4 pilots`, why: 'tooLong' };
}

// ---------- v0.14.1 positioning before a job ----------

/** Legs of an empty move or a job's first sector (UTC). */
export interface MoveLeg { from: string; to: string; std: Minute; sta: Minute }

/**
 * v0.14.1 the ground time an empty move must leave before a job's first departure so that its crew have a day of their
 * own and a full rest at the station before the job (the evening before): the move's post-flight, the minimum rest after
 * it (as buildTrips asks before one crew flies on: the day's length, 10 h away / 12 h at home, 14 h across 4+ zones),
 * the job's report and the cabin crew's earlier one, and 30 min of slack. Pure.
 */
export function restBeforeJob(g: GameState, typeId: string, move: MoveLeg[], jobStd: Minute): number {
  const rm = reportMinutes(typeId);
  const early = cabinEarlyOf(typeId);
  const home = g.company.homeBase;
  const at = move[move.length - 1].to;
  const day = rm.report + early + (move[move.length - 1].sta - move[0].std) + rm.post;
  return rm.post + minRest({ dutyMin: day, atHome: at === home, augmented: false, tzShift: tzDeltaH(home, at, jobStd), extended: false }) + rm.report + early + 30;
}

/**
 * v0.14.1 how an empty move into a job's first sector (`op`: the leg and its tech stops) sits with the crew who fly the
 * job (CS-TTL: FRA–AMS kept at 05:45 after Corendon moved AMS–VRA from 08:30 to 11:30, one crew's day 17:40 of
 * 12:15). 0: the move lands a full rest before the job (restBeforeJob), or flying both in one day needs no more than
 * the sector alone; 1: one day legal only with more (a split duty, an extension, a 3rd or 4th pilot); 2: no one crew can
 * fly both, whatever the in-flight rest. Read on the stricter of the departure and home clocks, as the roster plans. Pure.
 */
export function positioningFit(g: GameState, typeId: string, rest: AcRest, move: MoveLeg[], op: MoveLeg[]): 0 | 1 | 2 {
  if (!move.length || !op.length) return 0;
  if (op[0].std - move[move.length - 1].sta >= restBeforeJob(g, typeId, move, op[0].std)) return 0;
  // Memo (relinkPositioning asks on every settle): the answer reads only these.
  const legKey = (ls: MoveLeg[]) => ls.map((l) => `${l.from}${l.std}-${l.to}${l.sta}`).join(',');
  const key = `${typeId}|${rest.fc?.kind}${rest.fc?.cls}${rest.fc?.places}|${rest.cc?.kind}${rest.cc?.cls}${rest.cc?.places}|${g.company.approvals.includes('augmented')}|${g.company.homeBase}|${legKey(move)}|${legKey(op)}`;
  const hit = fitMemo.get(key);
  if (hit !== undefined) return hit;
  const shapeOf = (legs: MoveLeg[]): ChainShape => ({ from: legs[0].from, std: legs[0].std, legs });
  const both = dutyNeed(g, typeId, rest, shapeOf([...move, ...op]), { stricter: true });
  const alone = both.mode === 'none' ? null : dutyNeed(g, typeId, rest, shapeOf(op), { stricter: true });
  const fit: 0 | 1 | 2 = both.mode === 'none' ? 2 : alone && alone.mode !== 'none' && MODE_COST[both.mode] > MODE_COST[alone.mode] ? 1 : 0;
  if (fitMemo.size > 20_000) fitMemo.clear();
  fitMemo.set(key, fit);
  return fit;
}
const fitMemo = new Map<string, 0 | 1 | 2>();

/** 'class 1 bunks', 'class 1 lower-deck bunks', 'class 2 business seats': a rest facility in four words. */
const restPhrase = (f: NonNullable<AcRest['fc']>): string => `class ${f.cls} ${restWords(f.kind)}`;

/**
 * v0.14.1 the In-flight rest line of a duty planned without it (flight sheet). Within its limit: 'Not needed: 13:15 of
 * 14:00 (0:45 spare)'. Over it: what in-flight rest on this airframe allows, from the same rule the roster plans with
 * (augPick: the facilities' CS FTL.1.205(c) limit, ≤ 3 sectors, a rest plan that fits the cruise): 'Needs in-flight
 * rest: 14:19 of 14:00 with 2 pilots; 3 pilots with class 1 bunks allow 17:00', or, with the relief pilots already in
 * the trip's seats, 'the 4 pilots aboard and class 1 bunks allow 17:00' (BLU2032 round: the day then goes that way,
 * syncDuty → augAboard); or why it cannot help. Pure.
 */
export function restNeedLine(g: GameState, d: Duty): { needed: boolean; text: string } {
  const p = g.pairings[d.pairingId];
  const acId = p?.aircraftId ?? null;
  const typeId = (acId && g.fleet[acId]?.typeId) || 'a320ceo';
  const fl = dutyFlights(g, d).filter((f) => f.status !== 'cancelled');
  const hmm = (m: number) => `${Math.floor(Math.max(0, m) / 60)}:${String(Math.round(Math.max(0, m) % 60)).padStart(2, '0')}`;
  const max = d.maxFdp + (d.discretion ?? 0);
  if (d.fdp <= max || !fl.length) return { needed: false, text: `Not needed: ${hmm(d.fdp)} of ${hmm(max)} (${max > d.fdp ? `${hmm(max - d.fdp)} spare` : 'no spare'})` };
  const head = `Needs in-flight rest: ${hmm(d.fdp)} of ${hmm(max)} with ${2 + d.augment} pilots`;
  const rest = restOf(g, acId);
  if (!rest.fc || !rest.cc) return { needed: true, text: `${head}, and ${acId ? g.fleet[acId].reg : 'the aircraft'} has no crew rest` };
  if (!g.company.approvals.includes('augmented')) return { needed: true, text: `${head}; an augmented crew needs the approval` };
  const sh = shape(typeId, fl);
  if (sh.sectors > AUG_MAX_SECTORS) return { needed: true, text: `${head}; in-flight rest allows at most ${AUG_MAX_SECTORS} sectors` };
  // What the day will do with the relief pilots already in the trip's seats (syncDuty → augAboard), else what a crew
  // with in-flight rest would allow.
  const own = p ? augAboard(g, p, d, sh, rest, d.basicFdp ?? d.maxFdp) : null;
  if (own) return { needed: true, text: `${head}; the ${pilotsAboard(p!)} pilots aboard and ${restPhrase(rest.fc)} allow ${hmm(own.max)}` };
  const ctx: PlanCtx = { rest, canAug: true, split: false, ext: false, cabinN: planCabinN(g, acId, fl, p) };
  for (const a of [1, 2] as const) {
    if (a <= d.augment) continue;
    const x = augPick(sh, ctx, d.basicFdp ?? d.maxFdp, a);
    if (x) return { needed: true, text: `${head}; ${2 + a} pilots with ${restPhrase(rest.fc)} allow ${hmm(x.max)}` };
  }
  const lim = augLimitOf(rest.fc.cls, rest.cc.cls, 2, longSector(sh.sectors, sh.longest), sh.early);
  if (sh.fdp > lim.max) return { needed: true, text: `${head}; too long even for 4 pilots (${restPhrase(rest.fc)} allow ${hmm(lim.max)})` };
  const plan = planRest(legsOf(fl), rest, 2, sh.fdp + lim.early, ctx.cabinN);
  return { needed: true, text: `${head}; ${plan.why ? plan.why.charAt(0).toLowerCase() + plan.why.slice(1) : 'the rest plan does not fit the cruise'}` };
}
