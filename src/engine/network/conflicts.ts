// v0.19 route rotations an ACMI job wants the aircraft of (UPDATE-0.19.md §H.2, §H.4). Four choices per rotation with
// their real money: swap the aircraft (a trip move; business passengers who lose their seat are refunded at departure),
// sub-charter (no penalty, only the price; we stop paying the flying costs), move it clear of the job (a small cost) or
// cancel it (refunds, re-protection, the margin lost). The offer dialog lists them; signing applies the player's choice
// or the cheapest.

import { subcharterFlights } from '../core/entities';
import { cashOnly, post } from '../core/ledger';
import { typeOf } from '../core/perf';
import { DAY, fmtDay } from '../core/time';
import type { GameState, Minute } from '../core/types';
import { relinkPositioning } from '../contracts/schedule';
import { autoRoster } from '../crew/roster';
import { moveTrip, quoteTripMove } from '../ops/tripMove';
import { costTotal, noteRouteSub, routeLegCost } from './costs';
import { marketOfRoute, usd } from './model';
import { dirSectors, expectedPax, fareFor, fareOf } from './sales';
import { downgradeShare } from './revenue';
import { candidates, cancelRotation, findRotation, moveRotation, quoteCancelRotation, quoteMoveRotation, rotationSchedule, jSold, subCost, subRival } from './timetable';
import type { RouteChoice, Rotation, Route } from './types';
import { BAL } from '../core/balance';
import { rivalById } from '../ops/localCharter';

export interface RouteConflict {
  rotId: string;
  routeId: string;
  dep: Minute;
  /** One line: "YU351 LIS–OXB Fri 14 Nov". */
  label: string;
}

export interface RotationChoiceQuote {
  choice: RouteChoice;
  ok: boolean;
  /** Net money effect (negative = a cost). */
  net: number;
  why: string;
  /** Swap: the aircraft; move: the shift (minutes). */
  targetId?: string;
  delta?: number;
  /** v0.28.3 swap, quick quote: every aircraft that passes the checks, the likeliest first (each is fully checked as it is tried). */
  targets?: string[];
}

const live = (g: GameState, rot: Rotation) => rot.sectors.map((s) => (s.flightId ? g.flights[s.flightId] : undefined)).filter((f) => !!f && f.status === 'scheduled');

/** §H.2 our rotations on an aircraft that touch a window (pure). */
export function routeConflicts(g: GameState, aircraftId: string, from: Minute, to: Minute): RouteConflict[] {
  const out: RouteConflict[] = [];
  const turn = typeOf(g.fleet[aircraftId]?.typeId ?? '')?.turnMin ?? 60;
  for (const route of Object.values(g.network?.routes ?? {})) {
    for (const rot of route.rotations) {
      if (rot.status !== 'flights' || rot.aircraftId !== aircraftId) continue;
      const fl = live(g, rot);
      if (!fl.length || fl.length < rot.sectors.length) continue;
      const a = Math.min(...fl.map((f) => f!.std)) - turn;
      const b = Math.max(...fl.map((f) => f!.sta)) + turn;
      if (a < to && b > from) {
        const m = marketOfRoute(route);
        out.push({ rotId: rot.id, routeId: route.id, dep: rot.dep, label: `${fl[0]!.no} ${m ? `${m.from}–${m.to}` : route.marketId} ${fmtDay(rot.dep)}` });
      }
    }
  }
  return out.sort((x, y) => x.dep - y.dep);
}

/** The rotation's direct flying costs we stop paying when a rival flies it or it is cancelled (USD). */
function flyingCost(g: GameState, rot: Rotation): number {
  let c = 0;
  for (const f of live(g, rot)) {
    const ac = f!.aircraftId ? g.fleet[f!.aircraftId] : undefined;
    if (!ac) continue;
    const x = routeLegCost(g, f!, ac);
    c += costTotal(x) - x.distribution;
  }
  return Math.round(c);
}

/** The rotation's revenue at stake: the tickets it should sell by departure (not only those sold so far), cargo, extras. */
function revenueOf(g: GameState, route: Route, rot: Rotation): number {
  const m = marketOfRoute(route);
  let r = 0;
  for (const dir of ['out', 'back'] as const) {
    const idx = dirSectors(route, rot, dir);
    if (!idx.length) continue;
    const s0 = rot.sectors[idx[0]];
    const e = expectedPax(g, route, rot, dir);
    const j = Math.max(s0.bookedJ, Math.min(s0.capJ, e.j));
    const y = Math.max(s0.bookedY, Math.min(s0.capY, e.y));
    const sold = idx.reduce((a, i) => a + (rot.sectors[i].sold ?? 0), 0);
    const fares = route.model === 'partner' ? 0 : j * fareOf(route, rot, dir, 'J', 'classic') + y * fareOf(route, rot, dir, 'Y', 'classic');
    r += Math.max(sold, fares) + (j + y) * (m?.ancillary ?? 20);
  }
  r += (m?.cargo.south ?? 0) * 2 + (m?.cargo.north ?? 0) * 1.4;
  return Math.round(r);
}

/** The downgrade cost of flying a rotation on an aircraft with fewer business seats than sold. */
function downgradeCost(g: GameState, route: Route, rot: Rotation, targetId: string): { n: number; cost: number } {
  const ac = g.fleet[targetId];
  if (!ac) return { n: 0, cost: 0 };
  const capJ = ac.cabin.j + ac.cabin.w;
  const n = Math.max(0, ...rot.sectors.map((s) => s.bookedJ - capJ));
  if (!n) return { n: 0, cost: 0 };
  const P = BAL.v019.pax;
  const share = downgradeShare(route);
  return { n, cost: Math.round(n * (fareFor(g, route, 'J', rot.dep) * share + P.voucher * P.voucherCost) * 2) };
}

/** §H.2 the four quotes for a rotation (pure). `aircraftId`/`from`/`to`: the job that wants the aircraft. */
/**
 * `quick` (v0.28.3, bmxdkx545gxwm): a swap from the trip-move checks alone, its money as the downgrade refunds (a full
 * quote previews the move on a copy of the game: 127 rotations in the way of a 10-month lease took 5 s to open).
 */
export function rotationChoices(g: GameState, rotId: string, opts: { aircraftId?: string; from?: Minute; to?: Minute; quick?: boolean } = {}): RotationChoiceQuote[] {
  const at = findRotation(g, rotId);
  if (!at) return [];
  const { route, rot } = at;
  const out: RotationChoiceQuote[] = [];
  const first = live(g, rot)[0];
  const from = opts.from ?? rot.dep;
  const to = opts.to ?? rot.dep;
  const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
  // Swap: another free aircraft, the trip-move money plus the product effect.
  let swap: RotationChoiceQuote = { choice: 'swap', ok: false, net: 0, why: 'No other aircraft is free for it.' };
  if (first) {
    const fits: { id: string; net: number }[] = [];
    for (const id of candidates(g, route, rot).filter((x) => x !== (opts.aircraftId ?? rot.aircraftId))) {
      const q = quoteTripMove(g, first.id, id, { quick: !!opts.quick });
      if (!q.ok) continue;
      const d = downgradeCost(g, route, rot, id);
      const net = Math.round((opts.quick ? 0 : q.net) - d.cost);
      fits.push({ id, net });
      const why = `${g.fleet[id].reg}${d.n ? `: ${d.n} business passenger${d.n === 1 ? '' : 's'} downgraded, refunds about ${usd(d.cost)}` : ': same cabin'}`;
      if (!swap.ok || net > swap.net) swap = { choice: 'swap', ok: true, net, why, targetId: id };
    }
    if (swap.ok) swap.targets = fits.sort((a, b) => b.net - a.net).map((x) => x.id);
  }
  out.push(swap);
  // Sub-charter: the rival's price, and the flying costs we no longer pay. No penalty.
  const rv = s ? subRival(g, s.typeId, jSold(route, rot)) : undefined;
  if (rv && first && s) {
    const times = rotationSchedule(g, route, rot);
    const blk = times.reduce((a, x) => a + (x.sta - x.std), 0);
    const cost = subCost(g, s.typeId, blk, rot.dep);
    const saved = flyingCost(g, rot);
    out.push({ choice: 'sub', ok: true, net: saved - cost, why: `${rivalById(g, rv)?.name ?? 'A rival'} flies it for ${usd(cost)}; no penalty` });
  } else out.push({ choice: 'sub', ok: false, net: 0, why: 'No operator has a suitable aircraft.' });
  // Move: clear of the job, later or earlier, within a few days.
  const times = rotationSchedule(g, route, rot);
  const span = times[times.length - 1].sta - times[0].std;
  const turn = typeOf(s?.typeId ?? '')?.turnMin ?? 60;
  const tries = [to + turn + 60 - times[0].std, from - turn - 60 - span - times[0].std].map((d) => Math.ceil(d / (DAY / 4)) * (DAY / 4)).filter((d) => d && Math.abs(d) <= 4 * DAY);
  let move: RotationChoiceQuote = { choice: 'move', ok: false, net: 0, why: 'No time nearby clears the job.' };
  for (const d of tries.sort((a, b) => Math.abs(a) - Math.abs(b))) {
    const q = quoteMoveRotation(g, rotId, d);
    if (!q.ok) continue;
    move = { choice: 'move', ok: true, net: -q.cost, why: `Leaves ${fmtDay(rot.dep + d)} (${d > 0 ? 'later' : 'earlier'}); passengers rebooked`, delta: d };
    break;
  }
  out.push(move);
  // Cancel: refunds and re-protection, and the margin lost.
  const cq = quoteCancelRotation(g, rotId);
  if (cq.ok) {
    const lost = revenueOf(g, route, rot) - flyingCost(g, rot);
    out.push({ choice: 'cancel', ok: true, net: -cq.cost - Math.max(0, lost), why: `${cq.pax} passengers refunded or rebooked; the slot counts as not flown` });
  } else out.push({ choice: 'cancel', ok: false, net: 0, why: cq.why ?? 'It cannot be cancelled now.' });
  return out;
}

/** The default choice: the best money effect among those that work. */
export function bestChoice(qs: RotationChoiceQuote[]): RotationChoiceQuote | null {
  const ok = qs.filter((q) => q.ok);
  return ok.length ? ok.reduce((a, b) => (b.net > a.net ? b : a)) : null;
}

/** §H.2 applies one choice. False when it could not be applied. */
export function resolveRotation(g: GameState, rotId: string, choice: RouteChoice, expect?: { aircraftId?: string; from?: Minute; to?: Minute; net?: number; quick?: boolean }): boolean {
  const at = findRotation(g, rotId);
  if (!at) return false;
  const { route, rot } = at;
  const q = rotationChoices(g, rotId, expect ?? {}).find((x) => x.choice === choice);
  if (!q?.ok) return false;
  const was = rot.aircraftId;
  if (choice === 'swap') {
    const first = live(g, rot)[0];
    if (!first || !q.targetId) return false;
    // Each aircraft that passed the checks, fully checked as it is tried (moveTrip): the first that takes it.
    const to = (q.targets ?? [q.targetId]).find((id) => moveTrip(g, first.id, id).ok);
    if (!to) return false;
    rot.aircraftId = to;
    rot.notice = g.now;
    g.network!.stats.swaps++;
  } else if (choice === 'sub') {
    const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
    const rv = s ? subRival(g, s.typeId, jSold(route, rot)) : undefined;
    if (!rv || !s) return false;
    const times = rotationSchedule(g, route, rot);
    const cost = subCost(g, s.typeId, times.reduce((a, x) => a + (x.sta - x.std), 0), rot.dep);
    const ids = live(g, rot).map((f) => f!.id);
    const pre = noteRouteSub(g, live(g, rot).map((f) => f!), cost);
    subcharterFlights(g, ids, rv);
    // (Paid now; the route's share is booked as each sector flies: noteRouteSub.)
    post(g, 'subcharter', -(cost - pre));
    cashOnly(g, -pre, 'bills');
    rot.operatedBy = rv;
    rot.aircraftId = null;
    g.network!.stats.subs++;
    const p = route.pnl;
    void p;
  } else if (choice === 'move') {
    if (!q.delta || !moveRotation(g, rotId, q.delta)) return false;
  } else if (!cancelRotation(g, rotId, 'Cancelled for other work')) return false;
  if (was && g.fleet[was]) {
    relinkPositioning(g, was);
    autoRoster(g, { aircraftIds: [was] });
  }
  if (g.network) g.network.rev = (g.network.rev ?? 0) + 1;
  return true;
}

/** More rotations than this in the way of one job: quick quotes (no trip-move money). */
export const QUICK_OVER = 8;

/** Signing a job: frees the aircraft of our rotations in its window (the player's choices, else the cheapest). */
export function clearForJob(g: GameState, aircraftId: string, from: Minute, to: Minute, choices: Record<string, RouteChoice> = {}): string | null {
  const all = routeConflicts(g, aircraftId, from, to);
  // v0.28.3 bmxdkx545gxwm: many rotations in the way (a long lease) use the quick checks, a full quote each would take seconds.
  const quick = all.length > QUICK_OVER;
  for (const c of all) {
    const qs = rotationChoices(g, c.rotId, { aircraftId, from, to, quick });
    const want = choices[c.rotId];
    const pick = (want && qs.find((q) => q.choice === want && q.ok)) || bestChoice(qs);
    if (!pick) return `${c.label}: no way to free the aircraft from it`;
    // v0.28.3 the choice, else the next best that works (a swap the full check refuses: sub-charter instead).
    const order = [pick, ...qs.filter((q) => q.ok && q !== pick).sort((a, b) => b.net - a.net)];
    if (!order.some((q) => resolveRotation(g, c.rotId, q.choice, { aircraftId, from, to, quick }))) return `${c.label}: could not ${pick.choice === 'sub' ? 'sub-charter' : pick.choice} it`;
  }
  return null;
}
