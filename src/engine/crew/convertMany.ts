// v0.28.4 Move crew to another type in one step (the player: "I have too many first officers on 737, and I wanted to
// convert 5 into the 777. There's no easy way for me to do that all at once"). From a type, a rank and a target type,
// how many: the game proposes who (crew who asked to convert first, then the most senior), shows the source and target
// coverage before and after (staffing(), the Planning view's numbers) and the classes through the training centre.
// One confirm books them all through startConversion. Crew bids: some crew of a rank "ask to convert" onto a type that
// needs them (a hash of the save's seed, the person and the type: no RNG draw, no stored state); more often onto a
// better-paid type. Passing a bidder over for someone junior is a small morale knock (career). Read APIs are pure.

import { ACMI_TYPES_LIST, type RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { pushMessage } from '../core/messages';
import { isPilot, typeOf } from '../core/perf';
import { DAY } from '../core/time';
import type { ActionResult, CrewMember, GameState, Minute, Role } from '../core/types';
import { hashUnit } from '../core/util';
import { classOf, conversionClasses, conversionEarliest, conversionPlan, courseOf, familyLabel, startConversion, type ConversionPlan } from './conversion';
import { payFor, scaleBase } from './generate';
import { staffingAssign, type StaffingLine } from './hr';
import { moraleShock } from './morale';

export const MOVE = {
  /** Chance a person asks to convert onto a type that pays the same; per unit of pay rise; the cap; a type that pays less. */
  bidBase: 0.05, bidPerPay: 0.4, bidMax: 0.25, bidLower: 0.02,
  /** Cabin crew: the same pay on every type, a widebody still draws a few more. */
  bidWideCabin: 0.06,
  /** Morale for a bidder passed over for someone junior (career). */
  skipShock: -3,
  /** Most people in one move. */
  max: 60,
};

export const MOVE_ROLES: Role[] = ['CPT', 'FO', 'PUR', 'CC'];

export interface MoveRequest {
  from: RatingFamily;
  role: Role;
  to: RatingFamily;
  /** How many (the proposal's size when `picks` is not given). */
  n: number;
  start: Minute;
  /** The player's own choice of who goes (else the proposal). */
  picks?: string[];
}

export interface MoveCandidate {
  id: string;
  hired: Minute;
  /** Asked to convert onto the target. */
  bid: boolean;
}

/** Crew of the rank on a type against the flying's need: now, while the classes run, after them. */
export interface MoveCoverage { need: number; now: number; during: number; after: number }

export interface MoveProposal {
  req: MoveRequest;
  /** Everyone who could go, in the proposal's order (bidders first, then the most senior). */
  candidates: MoveCandidate[];
  /** Who goes (in the proposal's order). */
  chosen: string[];
  plan: ConversionPlan;
  source: MoveCoverage;
  target: MoveCoverage;
  /** Crew of the rank the source can spare (have beyond need); short on the target. */
  spare: number;
  short: number;
  /** Bidders left out while someone hired after them goes (a morale knock at booking). */
  passedOver: string[];
  /** Per person: the day they come off the roster (the day before their class) and back (its end). */
  away: Record<string, { off: Minute; back: Minute }>;
  /** The last class's end (line-ready). */
  ready: Minute | null;
  /** Pilot bond months on a full course (0 for cabin crew and a CCQ). */
  bondMonths: number;
}

const wide = (f: RatingFamily) => ACMI_TYPES_LIST.some((t) => t.family === f && t.body === 'wide');

/** Families flown or on their way to us (delivering included), largest fleet first. Pure. */
export function moveFamilies(g: GameState): RatingFamily[] {
  const n = new Map<RatingFamily, number>();
  for (const a of Object.values(g.fleet)) {
    if (a.status === 'stored') continue;
    const f = typeOf(a.typeId).family;
    n.set(f, (n.get(f) ?? 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([f]) => f);
}

/** Families some crew of this rank hold (the From choices), most crew first. Pure. */
export function moveSources(g: GameState, role: Role): RatingFamily[] {
  const n = new Map<RatingFamily, number>();
  for (const c of Object.values(g.crew)) if (c.role === role && !c.notice) for (const f of c.ratings) n.set(f, (n.get(f) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([f]) => f);
}

/** The chance a person asks to convert onto `to` (pay of the target against what they earn now). Pure. */
export function bidChance(g: GameState, c: Pick<CrewMember, 'role' | 'ratings'>, to: RatingFamily): number {
  if (!isPilot(c.role)) return MOVE.bidBase + (wide(to) && !c.ratings.some(wide) ? MOVE.bidWideCabin : 0);
  // Exits round: the types' scales compared (the step is the same on either).
  const now = scaleBase(g, c);
  const then = payFor(g, c.role, to);
  if (then < now) return MOVE.bidLower;
  return Math.min(MOVE.bidMax, MOVE.bidBase + (then / Math.max(1, now) - 1) * MOVE.bidPerPay);
}

/** Has this person asked to convert onto `to`? Deterministic (the save's seed, the person, the type). Pure. */
export function bidsFor(g: GameState, c: CrewMember, to: RatingFamily): boolean {
  if (c.ratings.includes(to)) return false;
  return hashUnit(`bid:${g.seed}:${c.id}:${to}`) < bidChance(g, c, to);
}

/** Crew of the rank on `from` who could take a course onto `to` now (at work, not booked, not on notice). Pure. */
function eligible(g: GameState, from: RatingFamily, role: Role, to: RatingFamily): CrewMember[] {
  return Object.values(g.crew).filter((c) => c.role === role && c.ratings.includes(from) && !c.ratings.includes(to) && !c.notice && c.status !== 'joining'
    && !classOf(g, c.id) && !g.training.some((t) => t.crewId === c.id && t.end > g.now));
}

/** The candidates in the proposal's order: bidders first, then earliest hired. Pure. */
export function moveCandidates(g: GameState, from: RatingFamily, role: Role, to: RatingFamily): MoveCandidate[] {
  return eligible(g, from, role, to)
    .map((c) => ({ id: c.id, hired: c.hired, bid: bidsFor(g, c, to) }))
    .sort((a, b) => Number(b.bid) - Number(a.bid) || a.hired - b.hired || (a.id < b.id ? -1 : 1));
}

const lineOf = (lines: StaffingLine[], f: RatingFamily, r: Role) => lines.find((l) => l.family === f && l.role === r);

/** The proposal for a move (who, classes, cost, coverage before and after). Pure. */
export function moveProposal(g: GameState, req: MoveRequest): MoveProposal {
  const candidates = moveCandidates(g, req.from, req.role, req.to);
  const ok = new Set(candidates.map((c) => c.id));
  const n = Math.max(0, Math.min(MOVE.max, req.n));
  const chosen = req.picks ? req.picks.filter((id) => ok.has(id)).slice(0, MOVE.max) : candidates.slice(0, n).map((c) => c.id);
  const start = Math.max(conversionEarliest(g), req.start);
  const plan = conversionPlan(g, { crewIds: chosen, family: req.to, start });
  const going = plan.classes.flatMap((k) => k.crewIds);
  const { lines, homeOf } = staffingAssign(g);
  const src = lineOf(lines, req.from, req.role);
  const tgt = lineOf(lines, req.to, req.role);
  // Counted on the source today (a person on two types counts in one family only: staffing()).
  const onSrc = going.filter((id) => (homeOf.get(id)?.[0] ?? req.from) === req.from);
  const lost = onSrc.filter((id) => !plan.ratingsAfter[id]?.includes(req.from)).length;
  const sNow = src?.have ?? 0;
  const tNow = tgt?.have ?? 0;
  const source: MoveCoverage = { need: src?.need ?? 0, now: sNow, during: sNow - onSrc.length, after: sNow - lost };
  const target: MoveCoverage = { need: tgt?.need ?? 0, now: tNow, during: tNow, after: tNow + going.length };
  // Bidders left out while a person hired after them goes.
  const latest = Math.max(-Infinity, ...going.map((id) => g.crew[id].hired));
  const goes = new Set(going);
  const passedOver = candidates.filter((c) => c.bid && !goes.has(c.id) && c.hired < latest).map((c) => c.id);
  const away: MoveProposal['away'] = {};
  for (const k of plan.classes) for (const id of k.crewIds) away[id] = { off: k.start - DAY, back: k.end };
  const ready = plan.classes.length ? Math.max(...plan.classes.map((k) => k.end)) : null;
  const full = plan.classes.some((k) => k.group === 'pilot' && k.course === 'full');
  return {
    req: { ...req, n }, candidates, chosen: going.length ? candidates.filter((c) => goes.has(c.id)).map((c) => c.id) : chosen, plan, source, target,
    spare: Math.max(0, sNow - (src?.need ?? 0)), short: Math.max(0, (tgt?.need ?? 0) - tNow - (tgt?.covered ?? 0)),
    passedOver, away, ready, bondMonths: full ? BAL.conv.bondMonths : 0,
  };
}

/**
 * The move a fresh dialog shows: from a hint (a meter tapped: its type and rank) or the fleet's most pressing one.
 * A short rank on a type: move in from the type of that rank with the most spare. A rank with spare: move out to the
 * type most short of it. Pilots first. Pure.
 */
export function defaultMove(g: GameState, hint?: { family: RatingFamily; role: Role }): Omit<MoveRequest, 'start' | 'picks'> | null {
  const { lines } = staffingAssign(g);
  const fleet = moveFamilies(g);
  const short = (f: RatingFamily, r: Role) => { const l = lineOf(lines, f, r); return l ? Math.max(0, l.need - l.have - (l.covered ?? 0)) : 0; };
  const spare = (f: RatingFamily, r: Role) => { const l = lineOf(lines, f, r); return l ? Math.max(0, l.have - l.need) : 0; };
  const most = (from: RatingFamily, role: Role, to: RatingFamily) => (from === to ? 0 : moveCandidates(g, from, role, to).length);
  const size = (from: RatingFamily, role: Role, to: RatingFamily) => {
    const sh = short(to, role);
    const sp = spare(from, role);
    return Math.max(1, Math.min(most(from, role, to), sh && sp ? Math.min(sh, sp) : sh || sp || 1));
  };
  const move = (from: RatingFamily, role: Role, to: RatingFamily) => ({ from, role, to, n: size(from, role, to) });
  // Into a short type: from the type of that rank with the most spare.
  const into = (to: RatingFamily, role: Role) => {
    const xs = moveSources(g, role).filter((f) => most(f, role, to) > 0);
    return xs.length ? move(xs.reduce((a, b) => (spare(b, role) > spare(a, role) ? b : a)), role, to) : null;
  };
  // Out of a type: to the type of ours most short of that rank.
  const outOf = (from: RatingFamily, role: Role) => {
    const xs = fleet.filter((f) => most(from, role, f) > 0);
    return xs.length ? move(from, role, xs.reduce((a, b) => (short(b, role) > short(a, role) ? b : a))) : null;
  };
  if (hint) {
    const m = (short(hint.family, hint.role) > 0 ? into(hint.family, hint.role) : null) ?? outOf(hint.family, hint.role);
    if (m) return m;
  }
  // The most short rank on a type, pilots first.
  const rank = (l: StaffingLine, v: number) => [Number(isPilot(l.role)), v];
  const better = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1];
  const shorts = lines.filter((l) => short(l.family, l.role) > 0).sort((a, b) => better(rank(b, short(b.family, b.role)), rank(a, short(a.family, a.role))));
  // (Ties: the move whose source has the most spare.)
  let best: { m: Omit<MoveRequest, 'start' | 'picks'>; key: number[] } | null = null;
  for (const l of shorts) {
    const m = into(l.family, l.role);
    if (!m) continue;
    const key = [...rank(l, short(l.family, l.role)), spare(m.from, m.role)];
    if (!best || better(key, best.key) > 0 || (better(key, best.key) === 0 && key[2] > best.key[2])) best = { m, key };
  }
  if (best) return best.m;
  // Else the rank with the most spare.
  for (const l of [...lines].sort((a, b) => better(rank(b, spare(b.family, b.role)), rank(a, spare(a.family, a.role))))) {
    const m = outOf(l.family, l.role);
    if (m) return m;
  }
  return null;
}

/**
 * Books a move: the classes through startConversion (training blocks, fees to the ledger, their trips back to the
 * auto-roster, the Inbox note), then a morale knock for each bidder passed over for someone junior.
 */
export function bookMove(g: GameState, req: MoveRequest): ActionResult<{ classIds: string[]; passedOver: number }> {
  const p = moveProposal(g, req);
  if (!p.chosen.length) return { ok: false, error: 'Nobody to move' };
  const r = startConversion(g, { crewIds: p.chosen, family: req.to, start: Math.max(conversionEarliest(g), req.start) });
  if (!r.ok) return { ok: false, error: r.error };
  for (const id of p.passedOver) moraleShock(g, g.crew[id], 'career', MOVE.skipShock);
  if (p.passedOver.length) {
    const n = p.passedOver.length;
    pushMessage(g, {
      tone: 'warn', cat: 'crew', title: `${n} who asked for the ${familyLabel(req.to)} ${n === 1 ? 'was' : 'were'} passed over`,
      body: `Someone hired after them goes first. A small dent in their morale.`,
      ref: { kind: 'crew', id: p.passedOver[0] },
    });
  }
  return { ok: true, msg: r.msg, data: { classIds: r.data!.classIds, passedOver: p.passedOver.length } };
}

/** Per type and rank: the people who asked to convert onto a type short of that rank (People list Bid tags). Pure. */
export function crewBids(g: GameState): Map<string, RatingFamily> {
  const out = new Map<string, RatingFamily>();
  const { lines } = staffingAssign(g);
  for (const l of lines) {
    if (l.need - l.have - (l.covered ?? 0) <= 0) continue;
    for (const c of Object.values(g.crew)) {
      if (out.has(c.id) || c.role !== l.role || c.ratings.includes(l.family) || c.notice || c.status === 'joining' || classOf(g, c.id)) continue;
      if (bidsFor(g, c, l.family)) out.set(c.id, l.family);
    }
  }
  return out;
}

/** The training centre over a window: booked classes and the move's, by start (the planner's Gantt). Pure. */
export function centreUse(g: GameState, p: MoveProposal): { no: string; group: 'pilot' | 'cabin'; start: Minute; end: Minute; n: number; mine: boolean; family: RatingFamily }[] {
  const mine = p.plan.classes.map((k) => ({ no: k.no, group: k.group, start: k.start, end: k.end, n: k.crewIds.length, mine: true, family: p.req.to }));
  if (!mine.length) return [];
  const from = Math.min(...mine.map((k) => k.start)) - 14 * DAY;
  const to = Math.max(...mine.map((k) => k.end)) + 7 * DAY;
  const booked = conversionClasses(g).filter((k) => k.start < to && k.end > from).map((k) => ({ no: k.no, group: k.group, start: k.start, end: k.end, n: k.crewIds.length, mine: false, family: k.family }));
  return [...booked, ...mine].sort((a, b) => a.start - b.start || Number(a.mine) - Number(b.mine));
}

/** Course days for the move's rank (the planner's legend). Pure. */
export const moveCourseDays = (role: Role, to: RatingFamily, ccq: boolean): number => courseOf(isPilot(role) ? 'pilot' : 'cabin', ccq ? 'ccq' : 'full', to).days;
