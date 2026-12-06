// v0.26 the aircraft the player chose for a series (RouteSeries.tail) is the first choice for its rotations. The daily
// planner gives a rotation its flights 120 days ahead on the best aircraft free then; when the chosen one was busy (a
// job, a check, another route) the rotation went to another aircraft or a sub-charter and stayed there for good, even
// once the chosen one was free again (the player's Lisbon–Casablanca: CS-TSM and GetJet flying the business cabin
// CS-TTB was chosen for while CS-TTB sat idle in Lisbon). Here, every day, on a series change and on load:
// rotations of a series with a chosen aircraft go back to it wherever it can fly them. Ops control keeps a rotation's
// aircraft and crew inside 48 h; a sub-charter is taken back only with a week's notice (its fee is 25 % then, 10 %
// with two weeks; inside a week it costs more to take back than it saves). Another route that borrowed the chosen
// aircraft hands it back when another of our aircraft can fly its rotation instead.

import { accrue, cashOnly } from '../core/ledger';
import { removeFlights } from '../core/entities';
import { typeOf } from '../core/perf';
import { DAY, fmtDay } from '../core/time';
import type { Aircraft, GameState, Minute } from '../core/types';
import { anchorsOf } from '../contracts/plan';
import { relinkPositioning } from '../contracts/schedule';
import { autoRoster } from '../crew/roster';
import { BAL } from '../core/balance';
import { marketOfRoute, usd } from './model';
import { pushRouteNote } from './notes';
import { releasableRouteFlight, releaseRouteRotations } from './release';
import { candidates, flyRotation, freeBetween, noticeBand, rotationSchedule, subCost, subcharterRotation, subRival, jSold } from './timetable';
import type { Rotation, Route, RouteSeries } from './types';

/** Inside this many minutes of departure a rotation keeps its aircraft and crew (ops control's day-of-operation lock). */
export const TAIL_LOCK_MIN = 48 * 60;
/**
 * A sub-charter is taken back this many days or more before departure (its cancel fee is 25 % or less); closer in (to
 * the 48 h lock, fee 50 %) only when it would downgrade business passengers: the cabin they bought comes first.
 */
export const SUB_TAKEBACK_DAYS = 7;

/** May a sub-charter of this rotation be taken back now (notice, and the business passengers it cannot seat)? Pure. */
export function subTakeBackOk(g: GameState, rot: Rotation): boolean {
  if (!rot.operatedBy || rot.dep <= g.now + TAIL_LOCK_MIN) return false;
  return rot.dep - g.now >= SUB_TAKEBACK_DAYS * 24 * 60 || jShort(g, rot) > 0;
}

const seriesOf = (route: Route, rot: Rotation): RouteSeries | undefined => route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
const routeWord = (r: Route) => {
  const m = marketOfRoute(r);
  return m ? `${m.from}–${m.to}` : r.marketId.replace('-', '–');
};

/** The window a rotation needs its aircraft for (as candidates() checks it: positioning time before, a turn after). */
export function rotationWindow(g: GameState, route: Route, rot: Rotation): { a: Minute; b: Minute } {
  const s = seriesOf(route, rot);
  const times = rotationSchedule(g, route, rot);
  const turn = typeOf(s?.typeId ?? '')?.turnMin ?? 60;
  return { a: times[0].std - turn - 6 * 60, b: times[times.length - 1].sta + turn };
}

/** The chosen aircraft of every series but `except`, by aircraft id (another series' first choice). */
export function chosenTails(g: GameState, except?: RouteSeries): Set<string> {
  const out = new Set<string>();
  for (const r of Object.values(g.network?.routes ?? {})) {
    if (r.status === 'closed') continue;
    for (const s of r.series) if (s.tail && s !== except && s.id !== except?.id) out.add(s.tail);
  }
  return out;
}

/** Can the aircraft be used at all at `a` (in the fleet, not leased out, stored or sold, delivered)? Pure. */
function usable(ac: Aircraft | undefined, a: Minute): boolean {
  return !!ac && ac.status !== 'leasedOut' && ac.status !== 'stored' && !ac.sale && ac.deliveredAt <= a;
}

/** Business seats sold beyond what the operating aircraft has (a sub-charter's narrowbody has none). Pure. */
export function jShort(g: GameState, rot: Rotation): number {
  const ac = rot.aircraftId ? g.fleet[rot.aircraftId] : undefined;
  const capJ = ac ? ac.cabin.j + ac.cabin.w : rot.operatedBy ? subCapJ(g, rot) : Infinity;
  return Math.max(0, ...rot.sectors.map((s) => s.bookedJ - capJ));
}

/**
 * v0.26 the business seats a sub-charter offers: a European ACMI narrowbody (A320, 737) flies all-economy, so business
 * passengers on it are downgraded (EU261 Art. 10); a widebody operator's aircraft has a business cabin. Pure.
 */
export function subCapJ(g: GameState, rot: Rotation): number {
  const rv = g.rivals.find((r) => r.id === rot.operatedBy);
  const route = g.network?.routes[rot.routeId];
  const s = route ? seriesOf(route, rot) : undefined;
  const body = typeOf(s?.typeId ?? '')?.body;
  // (v0.26: a premium operator's narrowbody has a business cabin too, subRival's pick when business seats are sold.)
  if (!rv || (body !== 'wide' && rv.personality !== 'premium')) return 0;
  return Math.max(0, ...rot.sectors.map((x) => x.capJ));
}

export type OffTailCode = 'kept' | 'maint' | 'aog' | 'job' | 'route' | 'out' | 'soon' | 'subKept' | 'free';

export interface OffTail {
  code: OffTailCode;
  /** The chosen aircraft's registration. */
  reg: string;
  /** One short line: why the chosen aircraft is not on it. */
  why: string;
  /** Business passengers sold more than the aircraft flying it has (they fly economy, part refunded). */
  jShort: number;
}

/**
 * v0.26 why a rotation of a series with a chosen aircraft is not on it (pure), or null when it is, when none was
 * chosen, or when it has no flights yet (the planner picks the chosen one first nearer the day).
 */
export function offTail(g: GameState, route: Route, rot: Rotation): OffTail | null {
  const s = seriesOf(route, rot);
  if (!s?.tail || rot.status !== 'flights' || rot.aircraftId === s.tail) return null;
  const ac = g.fleet[s.tail];
  const reg = ac?.reg ?? s.tail;
  const short = jShort(g, rot);
  const out = (code: OffTailCode, why: string): OffTail => ({ code, reg, why, jShort: short });
  if (rot.kept) return out('kept', `You moved it yourself on ${fmtDay(rot.kept)}: it stays as you set it.`);
  const { a, b } = rotationWindow(g, route, rot);
  if (!usable(ac, a)) return out('out', !ac ? 'It is no longer in the fleet.' : ac.status === 'leasedOut' ? `${reg} is leased out then.` : ac.status === 'stored' ? `${reg} is stored.` : ac.sale ? `${reg} is for sale.` : `${reg} is not delivered yet.`);
  if (ac!.status === 'aog') return out('aog', `${reg} is grounded (AOG) until it is fixed.`);
  const own = new Set(rot.sectors.map((x) => x.flightId).filter((x): x is string => !!x));
  for (const x of anchorsOf(g, ac!.id)) {
    if (x.kind === 'start' || own.has(x.id) || !(x.std < b && x.sta > a)) continue;
    if (x.kind === 'maint') {
      const mx = g.maintenance[x.id];
      const what = !mx ? 'maintenance' : mx.kind === 'A' || mx.kind === 'C' ? `its ${mx.kind}-check` : ({ AOG: 'a repair', line: 'line maintenance', paint: 'a repaint', refit: 'a cabin refit', return: 'its lease-return work' } as Record<string, string>)[mx.kind] ?? 'maintenance';
      if (mx?.kind === 'AOG') return out('aog', `${reg} is grounded for a repair (${fmtDay(x.std)}–${fmtDay(x.sta)}).`);
      return out('maint', `${reg} is in the hangar for ${what} (${fmtDay(x.std)}–${fmtDay(x.sta)}).`);
    }
    const f = x.kind === 'flight' ? g.flights[x.id] : undefined;
    if (f?.sched && f.sched.routeId !== route.id) {
      const r2 = g.network?.routes[f.sched.routeId];
      return out('route', `${reg} flies ${r2 ? routeWord(r2) : 'another route'} then (${fmtDay(f.std)}).`);
    }
    if (f?.sched) return out('route', `${reg} flies another ${routeWord(route)} round trip then.`);
    const c = x.contractId ? g.contracts[x.contractId] : undefined;
    if (f?.kind === 'positioning' || f?.kind === 'ferry') return out('job', `${reg} is on its way to or from other work then (${fmtDay(f.std)}).`);
    return out('job', `${reg} flies ${c ? `"${c.title}"` : 'another job'} then (${fmtDay(x.std)}).`);
  }
  if (rot.dep <= g.now + TAIL_LOCK_MIN) return out('soon', 'Under 48 h to go: the aircraft and crew stay as planned.');
  if (rot.operatedBy && !subTakeBackOk(g, rot)) return out('subKept', `Sub-charter booked; under ${SUB_TAKEBACK_DAYS} days to go, taking it back costs more than it saves.`);
  return out('free', `${reg} is free again: it goes back to it at the next daily plan.`);
}

/** Final debug round's rule: a sub-charter cancelled gets its price back less the fee by notice (cash), the fee booked. */
export function refundSub(g: GameState, rot: Rotation): number {
  const share = BAL.v019.pax.change.subCancelFee[noticeBand(g, rot.dep)] ?? 1;
  let fees = 0;
  for (const s of rot.sectors) {
    if (s.accrued || s.voided || !s.subCost) continue;
    const fee = Math.round(s.subCost * share);
    cashOnly(g, s.subCost - fee, 'bills');
    accrue(g, 'subcharter', s.subCost - (s.subPre ?? 0) - fee);
    delete s.subPre;
    s.subCost = 0;
    fees += fee;
  }
  return fees;
}

/** A sub-charter taken back (its flights removed, the rotation planned again for one of ours). The fee paid. */
function takeBack(g: GameState, rot: Rotation): number {
  const fee = refundSub(g, rot);
  const ids = rot.sectors.map((s) => s.flightId).filter((x): x is string => !!x && g.flights[x]?.status === 'scheduled');
  if (ids.length) removeFlights(g, ids);
  for (const s of rot.sectors) s.flightId = undefined;
  delete rot.operatedBy;
  rot.aircraftId = null;
  rot.status = 'planned';
  return fee;
}

/** Every sector still on the ground with its flight scheduled (nothing flown, booked or voided yet). Pure. */
function untouched(g: GameState, rot: Rotation): boolean {
  return rot.sectors.every((s) => !s.accrued && !s.voided && !!s.flightId && g.flights[s.flightId]?.status === 'scheduled');
}

/** The seats on sale follow the chosen aircraft's cabin when it holds the bookings (CS-TTB's 24J/219Y, not 16J/184Y). */
function fitCabin(rot: Rotation, ac: Aircraft): void {
  const j = ac.cabin.j + ac.cabin.w;
  const y = ac.cabin.y;
  if (rot.sectors.some((s) => s.capJ === 0 && s.bookedJ === 0 && j > 0)) return; // sold as economy only: unchanged
  if (rot.sectors.every((s) => s.bookedJ <= j && s.bookedY <= y)) for (const s of rot.sectors) { s.capJ = j; s.capY = y; }
}

const SUB = '(sub)';
interface Bump { route: Route; rot: Rotation; to: string }

/**
 * Another route's rotations on the chosen aircraft in a window, that can go to another of our aircraft (their series
 * chose no aircraft, or another one; 48 h or more ahead): their rotation and that aircraft. Null when any cannot.
 */
function bumpable(g: GameState, tailId: string, a: Minute, b: Minute, own: Set<string>, subbed: number): Bump[] | null {
  const out: Bump[] = [];
  for (const x of anchorsOf(g, tailId)) {
    if (x.kind === 'start' || own.has(x.id) || !(x.std < b && x.sta > a)) continue;
    const f = x.kind === 'flight' ? g.flights[x.id] : undefined;
    if (!f) return null;
    if (f.kind === 'positioning' || f.kind === 'ferry') continue; // re-planned with the rest
    if (!f.sched || !releasableRouteFlight(g, f)) return null;
    const route = g.network!.routes[f.sched.routeId];
    const rot = route?.rotations.find((r) => r.id === f.sched!.rotId);
    if (!route || !rot || out.some((o) => o.rot === rot)) continue;
    if (rot.dep <= g.now + TAIL_LOCK_MIN || rot.kept || seriesOf(route, rot)?.tail === tailId) return null;
    // No other aircraft of ours: when ours is sub-chartered anyway, the two swap (the other route's is sub-chartered,
    // two weeks or more ahead, for no more than ours costs), so the cabin chosen flies the route that chose it.
    const typeId = seriesOf(route, rot)?.typeId ?? '';
    const swapSub = () => {
      if (!subbed || rot.dep < g.now + 14 * DAY || !subRival(g, typeId, jSold(route, rot))) return false;
      const blk = rotationSchedule(g, route, rot).reduce((x, t) => x + (t.sta - t.std), 0);
      return subCost(g, typeId, blk, rot.dep) <= subbed;
    };
    const to = candidates(g, route, rot).find((id) => id !== tailId) ?? (swapSub() ? SUB : undefined);
    if (!to) return null;
    out.push({ route, rot, to });
  }
  return out;
}

/**
 * v0.26 the rotations of a route's series with a chosen aircraft go back to it wherever it can fly them (daily, on a
 * series change, on load). Returns how many moved.
 */
export function reclaimTail(g: GameState, route: Route): number {
  if (!g.network || route.status === 'closed' || route.status === 'study' || route.status === 'case' || route.status === 'launching') return 0;
  const withTail = route.series.filter((s) => s.tail && g.fleet[s.tail]);
  if (!withTail.length) return 0;
  const touched = new Set<string>();
  let n = 0;
  let subs = 0;
  let fees = 0;
  for (const rot of [...route.rotations].sort((x, y) => x.dep - y.dep || (x.id < y.id ? -1 : 1))) {
    const s = seriesOf(route, rot);
    if (!s?.tail || !withTail.includes(s) || rot.status !== 'flights') continue;
    if (rot.dep <= g.now + TAIL_LOCK_MIN || !untouched(g, rot)) continue;
    if (rot.kept) continue;
    if (rot.aircraftId === s.tail) {
      fitCabin(rot, g.fleet[s.tail]);
      continue;
    }
    if (rot.operatedBy ? !subTakeBackOk(g, rot) : !rot.aircraftId || !rot.sectors.every((x) => releasableRouteFlight(g, g.flights[x.flightId!]))) continue;
    const tail = g.fleet[s.tail];
    const { a, b } = rotationWindow(g, route, rot);
    if (!usable(tail, a) || tail.status === 'aog' || tail.typeId !== s.typeId) continue;
    const own = new Set(rot.sectors.map((x) => x.flightId!));
    let bump: Bump[] = [];
    if (!freeBetween(g, tail.id, a, b, own)) {
      const bb = bumpable(g, tail.id, a, b, own, rot.operatedBy ? rot.sectors.reduce((x, y) => x + (y.subCost ?? 0), 0) : 0);
      if (!bb?.length) continue;
      bump = bb;
    }
    // Hand the borrowed aircraft back first: the other route's rotations move to their other aircraft.
    for (const x of bump) {
      releaseRouteRotations(g, x.rot.sectors.map((y) => g.flights[y.flightId!]).filter((f) => !!f));
      if (x.to === SUB) subcharterRotation(g, x.route, x.rot);
      else {
        flyRotation(g, x.route, x.rot, x.to);
        touched.add(x.to);
      }
      x.rot.notice = g.now;
    }
    if (bump.length) relinkPositioning(g, tail.id);
    if (!freeBetween(g, tail.id, a, b, own)) continue;
    const was = rot.aircraftId;
    if (rot.operatedBy) {
      fees += takeBack(g, rot);
      subs++;
    } else releaseRouteRotations(g, rot.sectors.map((y) => g.flights[y.flightId!]).filter((f) => !!f));
    if (was) touched.add(was);
    fitCabin(rot, tail);
    flyRotation(g, route, rot, tail.id);
    rot.notice = g.now;
    touched.add(tail.id);
    n++;
  }
  if (touched.size) {
    for (const id of touched) if (g.fleet[id]) relinkPositioning(g, id);
    autoRoster(g, { aircraftIds: [...touched].sort() });
  }
  if (n) {
    const regs = [...new Set(withTail.map((s) => g.fleet[s.tail!].reg))].join(', ');
    pushRouteNote(g, route, 'info', `${routeWord(route)}: ${n} round trip${n === 1 ? '' : 's'} back on ${regs}`,
      `The aircraft chosen for this route is free for ${n === 1 ? 'it' : 'them'} again.${subs ? ` ${subs} sub-charter${subs === 1 ? '' : 's'} taken back (fees ${usd(fees)}).` : ''}`, null, 'silent');
    g.network.rev = (g.network.rev ?? 0) + 1;
  }
  return n;
}

/** v0.26 the player moved these flights' rotations by hand (a trip moved, a sub-charter): they stay as set. */
export function keepRotations(g: GameState, flightIds: string[]): void {
  for (const id of flightIds) {
    const f = g.flights[id];
    const rot = f?.sched ? g.network?.routes[f.sched.routeId]?.rotations.find((x) => x.id === f.sched!.rotId) : undefined;
    if (rot) rot.kept = g.now;
  }
}

/** v0.26 on load: every route's rotations go back to their series' chosen aircraft where it can fly them. */
export function repairChosenTails(g: GameState): void {
  if (!g.network || !BAL.v019.on) return;
  for (const r of Object.values(g.network.routes).sort((x, y) => (x.id < y.id ? -1 : 1))) reclaimTail(g, r);
}

