// v0.28.2 (player, Sal wet lease) "send a proposal to change the scheduled times so it fits our schedule": a negotiation
// term that moves the whole job a few days earlier or later, same length. Only work whose dates can move (a season base,
// a capacity lease, a tour series, a troop or UN rotation) and never an urgent job. The client prices the move like a
// small ask (contracts/negotiation.ts proposalRatio), and the aircraft that only misses on timing shows the move that
// makes it fit.

import { DAY } from '../core/time';
import type { Archetype, ContractOffer, GameState, Minute } from '../core/types';
import { feasibility, type CheckId, type FeasibilityReport } from './feasibility';

/** The most days a proposal moves the job, either way. */
export const SHIFT_MAX = 7;

const MOVABLE: ReadonlySet<Archetype> = new Set<Archetype>(['seasonBase', 'capacityLease', 'tourSeries', 'troopRotation', 'unRotation']);

/** Checks that a few days either way can clear: the aircraft busy, a check, a lease end, the paint shop, the crew. */
const TIMING: ReadonlySet<CheckId> = new Set<CheckId>(['availability', 'maintenance', 'lease', 'paint', 'positioning', 'crew', 'cabinReq', 'farBase']);

/** The job's first day before any proposal moved it (the original start). Pure. */
export const origStart = (o: ContractOffer): Minute => o.counter?.orig?.at ?? o.start;

/** Days the job is moved now against its original dates. Pure. */
export const shiftNow = (o: ContractOffer): number => Math.round((o.start - origStart(o)) / DAY);

/**
 * The moves this offer allows, in days ({min ≤ 0, max ≥ 0}), or null when its dates are fixed: an event, an AOG,
 * an urgent job, a dry lease. An earlier start keeps three days of notice. Pure.
 */
export function shiftRange(g: GameState, o: ContractOffer): { min: number; max: number } | null {
  if (!MOVABLE.has(o.archetype) || o.product.kind === 'dry' || o.urgency === 'urgent' || o.call) return null;
  const early = Math.floor((origStart(o) - g.now - 3 * DAY) / DAY);
  return { min: -Math.max(0, Math.min(SHIFT_MAX, early)), max: SHIFT_MAX };
}

/**
 * Moves the job by `mins`: its start and end, every leg, the base's window and the billing windows. The pattern is
 * replaced, never changed in place (plan.ts caches its rotations by the pattern object).
 */
export function moveDates(o: ContractOffer, mins: Minute): void {
  if (!mins) return;
  o.start += mins;
  o.end += mins;
  const p = o.pattern;
  o.pattern = p.kind === 'legs' ? { ...p, legs: p.legs.map((l) => ({ ...l, dep: l.dep + mins })) } : { ...p, from: p.from + mins, to: p.to + mins };
  if (o.terms) o.terms = o.terms.map(([a, b]) => [a + mins, b + mins] as [Minute, Minute]);
}

/** Puts the job on its original dates moved by `days` (0: back to the original). */
export function setShift(o: ContractOffer, days: number): void {
  moveDates(o, origStart(o) + days * DAY - o.start);
}

/** Runs `fn` with the job moved `days` from its original dates, then puts it back exactly as it was. */
export function withShift<T>(o: ContractOffer, days: number, fn: () => T): T {
  const d = origStart(o) + days * DAY - o.start;
  if (!d) return fn();
  const keep = { start: o.start, end: o.end, pattern: o.pattern, terms: o.terms };
  moveDates(o, d);
  try {
    return fn();
  } finally {
    o.start = keep.start;
    o.end = keep.end;
    o.pattern = keep.pattern;
    if (keep.terms) o.terms = keep.terms;
    else delete o.terms;
  }
}

/**
 * What a move costs the client, as a share of the deal: a small ask, 1 % plus 0.6 % a day (a week: about 5 %), half
 * as much again at short notice. A lower price can pay for it. Pure.
 */
export function shiftCost(o: Pick<ContractOffer, 'urgency'>, days: number | undefined): number {
  if (!days) return 0;
  return (0.01 + 0.006 * Math.abs(days)) * (o.urgency === 'short' ? 1.5 : 1);
}

/** Blocks the pick (a paint 'no' does not when the counter drops the paint). */
const blocks = (r: FeasibilityReport, paint: boolean | undefined) => r.checks.some((c) => c.level === 'no' && !(c.id === 'paint' && paint === false));

/**
 * The smallest move (in days, later first on a tie) that lets this aircraft fly a job it misses only on timing, or
 * null: none within SHIFT_MAX, a fixed-date job, or a reason no move clears (seats, range, an approval). Pure: the
 * offer is moved for each try and put back.
 */
export function fitShift(g: GameState, offerId: string, aircraftId: string, opts: { paint?: boolean; cabin?: boolean }, rep: FeasibilityReport): number | null {
  const o = g.offers[offerId];
  if (!o) return null;
  const rg = shiftRange(g, o);
  if (!rg) return null;
  const nos = rep.checks.filter((c) => c.level === 'no' && !(c.id === 'paint' && opts.paint === false));
  if (!nos.length || nos.some((c) => !TIMING.has(c.id))) return null;
  const now = shiftNow(o);
  for (let a = 1; a <= SHIFT_MAX; a++) {
    for (const d of [a, -a]) {
      if (d < rg.min || d > rg.max || d === now) continue;
      if (!blocks(withShift(o, d, () => feasibility(g, offerId, aircraftId, { ...opts, quick: true })), opts.paint)) return d;
    }
  }
  return null;
}
