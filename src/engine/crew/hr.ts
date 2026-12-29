// Hiring, training, staffing, capacity and sickness (B2). DESIGN.md §5.4, §5.1.5 check 11.

import { fatigueCallMult, fileReport } from '../ops/safetyLog';
import { CAT_C_QUAL, isCatC } from '../../data/catC';
import { usd } from '../ops/util';
import { airportQualified, catCCity, grantAirport } from './airportQual';
import { ACMI_TYPES, ACMI_TYPES_LIST, type RatingFamily } from '../../data/acmiTypes';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { BAL } from '../core/balance';
import { flightsRev, nextId } from '../core/entities';
import { post } from '../core/ledger';
import { pushDecision, pushMessage } from '../core/messages';
import { isPilot, typeOf } from '../core/perf';
import { schedule } from '../core/queue';
import { chance, int } from '../core/rng';
import { DAY, dayStart, fmtDate, fmtDateTime, monthKey, monthStart, yearOf, joinDays } from '../core/time';
import type { ActionResult, CrewExtra, CrewMember, GameState, Minute, Role, SimEvent, TrainingKind } from '../core/types';
import { hash, hashUnit } from '../core/util';
import { classOf, conversionClasses, conversionEarliest, onClassItemDone, ratingsLost, startConversion } from './conversion';
import { crewExtraFor, rolesWithExtra } from './extraSeats';
import { farBase, patternSets, reserveCarrier, reserveRoles, setsStaying } from './farBase';
import { crewSupply, familyNeeds } from './sets';
import { sickMult } from './morale';
import { crewName, crewPay, makeCrewMember, payFor, scaleBase, wideOfFamilyInFleet } from './generate';
import { leaveTrips, removeCrew, rosterOf, setReserveOkHook } from './roster';
import { ceilDay, courseStartLine, courseWindow, dayMonth, leaveIn, tripEnd } from './courseStart';
import { moveLeave } from './leave';
import { isOff } from './dayPlan';
import { dropStandby } from './standby';
import { block28, crewIx, crewRev, segsOf, touchCrew } from './timeline';
import type { Seg } from './rules';
import { lockOf, noteHired } from '../scenario/rules';
import { renewOnCourse } from './recurrent';
import { crewTypeBlock } from '../leasing/aoc';
import { noteSick } from './record';
import { issueStaffNo } from './staffNo';
import { minHoursFor, onUpgradeCheck, upgradeCheck } from './career';

type Block = NonNullable<CrewMember['blocks']>[number];

export interface HireRequest {
  role: Role;
  family: RatingFamily;
  base: string;
  count: number;
  /** v0.7.2 cabin crew: 1–3 types (family first); pilots ignore it. */
  families?: RatingFamily[];
  /** v0.26 captains: Category C airports they qualify for during their induction (CAT_C_QUAL.cost each). */
  airports?: string[];
}

const ROLES: Role[] = ['CPT', 'FO', 'PUR', 'CC'];
const ROLE_NAME: Record<Role, string> = { CPT: 'captain', FO: 'first officer', PUR: 'purser', CC: 'cabin crew' };

export interface RatedMarket {
  /** Rated pilots of this family and rank on the market every 30 days, and how many are left now. */
  pool: number;
  left: number;
  /** Agency / sign-on fee per hire beyond the pool. */
  fee: number;
}

const wideFamily = (f: RatingFamily) => ACMI_TYPES_LIST.some((t) => t.family === f && t.body === 'wide');
const poolKey = (family: RatingFamily, role: Role) => `${family}:${role}`;

/** The market for type-rated pilots (null for cabin crew: plentiful). Pure. */
export function ratedMarket(g: GameState, family: RatingFamily, role: Role): RatedMarket | null {
  if (!isPilot(role)) return null;
  const P = BAL.ratedPool;
  const pool = (wideFamily(family) ? P.wide : P.narrow)[role === 'CPT' ? 'CPT' : 'FO'];
  const key = poolKey(family, role);
  let used = 0;
  for (const [t, k, n] of g.stats.ratedHires ?? []) if (k === key && t > g.now - 30 * DAY) used += n;
  return { pool, left: Math.max(0, pool - used), fee: Math.round((payFor(g, role, family) * 12 * P.feePct) / 100) * 100 };
}

/**
 * Pure quote (no g.rng): ready date jitter from hashUnit(role + base + now); hireCrew stores this exact date.
 * v0.6: pilots beyond the rated pool pay the agency fee each and take BAL.ratedPool.daysMult × as long.
 */
export function hireQuote(g: GameState, r: HireRequest): { cost: number; readyAt: Minute; beyondPool: number; fee: number } {
  const n = Math.max(0, Math.floor(r.count));
  const m = ratedMarket(g, r.family, r.role);
  const beyondPool = m ? Math.max(0, n - m.left) : 0;
  const fee = m ? m.fee * beyondPool : 0;
  // v0.7.2 cabin crew join in about a week; each extra type adds days and half the hiring cost.
  const H = BAL.v072.cabinHire;
  const k = isPilot(r.role) ? 1 : hireFamilies(r).length;
  const cost = (isPilot(r.role) ? BAL.hireCost.pilot : BAL.hireCost.cabin * (1 + H.extraTypeCost * (k - 1))) * n + fee;
  const base = isPilot(r.role)
    ? ((wideFamily(r.family) ? BAL.hireDaysWide : BAL.hireDays)[r.role] ?? 45) * (beyondPool ? BAL.ratedPool.daysMult : 1)
    : H.days + H.extraTypeDays * (k - 1);
  const days = Math.round(base * (0.8 + 0.4 * hashUnit(`${r.role}${r.base}${g.now}`)));
  const quals = r.role === 'CPT' ? (r.airports ?? []).filter(isCatC).length : 0;
  return { cost: cost + quals * CAT_C_QUAL.cost * n, readyAt: dayStart(g.now) + days * DAY, beyondPool, fee };
}

/** v0.7.2 the types a hire holds: pilots one; cabin crew the family plus `families` (distinct, family first). */
export function hireFamilies(r: HireRequest): RatingFamily[] {
  if (isPilot(r.role)) return [r.family];
  return [...new Set([r.family, ...(r.families ?? [])])];
}

/** Creates 'joining' crew members, charges hiring cost, queues 'crew.join' at readyAt. */
export function hireCrew(g: GameState, r: HireRequest): ActionResult<{ crewIds: string[] }> {
  const n = Math.floor(r.count);
  if (!ROLES.includes(r.role)) return { ok: false, error: 'Unknown role' };
  // v0.15 a scenario's hiring allowance (none, a few, or open).
  const lk = lockOf(g, 'hiring', { count: n });
  if (lk) return { ok: false, error: lk };
  if (n < 1 || n > 30) return { ok: false, error: 'Hire between 1 and 30 at a time' };
  if (!AIRPORT_BY_CODE[r.base]) return { ok: false, error: 'Unknown base' };
  const fams = hireFamilies(r);
  if (fams.some((f) => !Object.values(ACMI_TYPES).some((t) => t.family === f))) return { ok: false, error: 'Unknown type family' };
  if (fams.length > 3) return { ok: false, error: 'Cabin crew hold up to 3 types' };
  // v0.24 no crew for a type with no OM-B, MEL or training programme of ours (leasing/aoc.ts crewTypeBlock).
  for (const f of fams) {
    const why = crewTypeBlock(g, f);
    if (why) return { ok: false, error: why };
  }
  const q = hireQuote(g, r);
  if (g.company.cash < q.cost) return { ok: false, error: 'Not enough cash' };
  const crewIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const c = makeCrewMember(g, r.role, r.family, r.base, 'joining');
    if (fams.length > 1) c.ratings = [...fams];
    // v0.26 Category C airports qualified for during the induction (a briefing and a simulator day before joining).
    if (r.role === 'CPT') for (const code of r.airports ?? []) if (isCatC(code)) grantAirport(c, code);
    // `hired` is the first working day; the joining block keeps them off the roster until then (v0.5.2: no fake
    // "rest until" the join date: the UI shows "Joins …" via crewStatusView).
    c.hired = q.readyAt;
    c.lastRecovery = q.readyAt;
    c.blockYearOf = yearOf(q.readyAt);
    c.blocks = [{ from: g.now, to: q.readyAt, why: 'joining' }];
    g.crew[c.id] = c;
    // v0.29.1 the next staff number, from signing.
    issueStaffNo(g, c);
    g.hires.push({ id: nextId(g, 'h'), role: r.role, family: r.family, base: r.base, crewId: c.id, ordered: g.now, ready: q.readyAt, cost: q.cost / n, ...(fams.length > 1 ? { families: [...fams] } : {}) });
    schedule(g, q.readyAt, 'crew.join', c.id);
    crewIds.push(c.id);
  }
  post(g, 'hiring', -q.cost);
  noteHired(g, n);
  // Careers round: a captain from outside (first officers waiting for command notice it: crew/career.ts careerWait).
  if (r.role === 'CPT') (g.stats.cptOutsideAt ??= {})[r.family] = g.now;
  if (isPilot(r.role)) {
    const h = (g.stats.ratedHires ??= []).filter(([t]) => t > g.now - 30 * DAY);
    h.push([g.now, poolKey(r.family, r.role), n]);
    g.stats.ratedHires = h;
  }
  return { ok: true, msg: `${n} ${ROLE_NAME[r.role]}${n > 1 && !ROLE_NAME[r.role].endsWith('crew') ? 's' : ''} joining ${fmtDate(q.readyAt)}`, data: { crewIds } };
}

/**
 * v0.7.4 one confirm for several hire orders (the Crew planning round-up): all or nothing on cash, then each order
 * as hireCrew. Returns the crew ids and one line per order.
 */
export function hireBatch(g: GameState, reqs: HireRequest[]): ActionResult<{ crewIds: string[]; lines: string[] }> {
  const list = reqs.filter((r) => Math.floor(r.count) >= 1);
  if (!list.length) return { ok: false, error: 'Nobody to hire' };
  const lk = lockOf(g, 'hiring', { count: list.reduce((s, r) => s + Math.floor(r.count), 0) });
  if (lk) return { ok: false, error: lk };
  const cost = list.reduce((s, r) => s + hireQuote(g, r).cost, 0);
  if (g.company.cash < cost) return { ok: false, error: 'Not enough cash' };
  const crewIds: string[] = [];
  const lines: string[] = [];
  for (const r of list) {
    const res = hireCrew(g, r);
    if (!res.ok) return { ok: false, error: res.error };
    crewIds.push(...res.data!.crewIds);
    lines.push(res.msg ?? '');
  }
  const first = Math.min(...crewIds.map((id) => g.crew[id]?.hired ?? Infinity));
  const last = Math.max(...crewIds.map((id) => g.crew[id]?.hired ?? 0));
  return { ok: true, msg: `${crewIds.length} crew hired · joining ${first === last ? fmtDate(first) : `${joinDays(fmtDate(first), fmtDate(last))}`}`, data: { crewIds, lines } };
}

const TRAINING: Record<'command' | 'sccm', () => { days: number; cost: number }> = {
  command: () => ({ days: BAL.commandUpgrade.days, cost: BAL.commandUpgrade.cost }),
  sccm: () => ({ days: BAL.sccmCourse.days, cost: BAL.sccmCourse.cost }),
};

/**
 * Type rating, command upgrade, SCCM course or conversion: status 'training' until done (rostered work is re-crewed).
 * v0.6: a type rating or conversion is a one-person conversion class (startConversion: same rules and prices).
 */
export function trainCrew(g: GameState, crewId: string, kind: TrainingKind, family: RatingFamily, airport?: string, day?: Minute): ActionResult {
  const c = g.crew[crewId];
  if (!c) return { ok: false, error: 'Crew member not found' };
  const lk = lockOf(g, 'training');
  if (lk) return { ok: false, error: lk };
  if (kind === 'typeRating' || kind === 'conversion') {
    const r = startConversion(g, { crewIds: [crewId], family, start: conversionEarliest(g) });
    return r.ok ? { ok: true, msg: r.msg } : r;
  }
  if (c.status === 'training' || c.status === 'joining' || c.status === 'sick') return { ok: false, error: `${crewName(c)} is ${c.status}` };
  if (kind === 'command') {
    if (c.role !== 'FO') return { ok: false, error: 'Only first officers upgrade to captain' };
    if (c.totalHours < BAL.commandUpgrade.minHours) return { ok: false, error: `Needs ${BAL.commandUpgrade.minHours.toLocaleString('en-US')} h (has ${Math.round(c.totalHours).toLocaleString('en-US')})` };
  }
  if (kind === 'sccm' && c.role !== 'CC') return { ok: false, error: 'Only cabin crew take the purser course' };
  // Careers round: the ladder's rules (hours, a grade above D, no final warning, no retry date, no bond).
  if (kind === 'command' || kind === 'sccm') {
    const x = upgradeCheck(g, c);
    if (!x.ok && x.key !== 'busy') return { ok: false, error: x.key === 'hours' ? `Needs ${minHoursFor(c.role).toLocaleString('en-US')} h (has ${Math.round(c.totalHours).toLocaleString('en-US')})` : `${crewName(c)}: ${x.why}` };
  }
  // v0.26 a Category C airport qualification (AMC1 ORO.FC.105(c)): captains, once per airport.
  if (kind === 'airport') {
    if (!airport || !isCatC(airport)) return { ok: false, error: 'Not a Category C airport' };
    if (c.role !== 'CPT') return { ok: false, error: 'Only captains need an airport qualification' };
    if (airportQualified(c, airport)) return { ok: false, error: `${crewName(c)} is already qualified for ${catCCity(airport)}` };
    if (g.training.some((t) => t.crewId === c.id && t.kind === 'airport' && t.airport === airport)) return { ok: false, error: `${crewName(c)} is already booked for ${catCCity(airport)}` };
    // (The simulator day is at home, tomorrow: a captain away would be flown home on it.)
    if (c.loc !== c.base) return { ok: false, error: `${crewName(c)} is away in ${AIRPORT_BY_CODE[c.loc]?.city ?? c.loc}: book it once home` };
  }
  const { days, cost } = kind === 'airport' ? CAT_C_QUAL : TRAINING[kind]();
  if (g.company.cash < cost) return { ok: false, error: 'Not enough cash' };
  // Courses round ("duty comes first, always"): after the current trip or tour, once home and rested (an airport day:
  // tomorrow or the day the training department picked, v0.26 review, and never on annual leave).
  const w = courseWindow(g, c, kind, days, day);
  let { start, end } = w;
  let after = w.after;
  // Annual leave in the dates: offered the course, most move their leave (game RNG), a few keep it and the course
  // waits for them. Leave already begun is kept.
  const asked = new Map<Block, boolean>();
  const kept: Block[] = [];
  for (let i = 0; i < 8 && kind !== 'airport'; i++) {
    const b = leaveIn(c, start, end).find((x) => asked.get(x) !== true);
    if (!b) break;
    const yes = b.from > g.now && (asked.get(b) ?? chance(g, BAL.career.leaveAccept));
    asked.set(b, yes);
    if (yes) continue;
    kept.push(b);
    start = ceilDay(Math.max(b.to, start));
    end = start + days * DAY;
    after = 'leave';
  }
  const moving = [...asked].filter(([b, yes]) => yes && b.to > start && b.from < end).map(([b]) => b);
  c.blocks = [...(c.blocks ?? []), { from: start, to: end, why: 'training' }];
  dropStandby(g, c, start, end);
  if (c.status !== 'onDuty' && kind !== 'airport' && start <= g.now) c.status = 'training';
  const item = {
    id: nextId(g, 't'), crewId, kind, family, start, end, cost, ...(kind === 'airport' ? { airport } : {}), ...(kind === 'command' ? { check: true as const } : {}),
    ...(after ? { after } : {}),
  };
  g.training.push(item);
  post(g, 'training', -cost);
  schedule(g, end, 'training.done', item.id);
  // v0.29.1 (player's KQ2000, Nairobi: a first officer sent on the command course in the middle of his tour, the trip
  // 28 h later short) a trip left short by the course says so on its alarm, as a sick call or a check does. Since the
  // courses round a course waits for the trip under way, so only later trips are re-crewed.
  const res = removeCrew(g, crewId, start, end);
  for (const id of res.uncovered) if (g.flights[id]) g.flights[id].crewLost = { crewId, why: 'course', t: g.now };
  const what = kind === 'command' ? 'command course' : kind === 'sccm' ? 'purser course' : 'course';
  let last = end;
  for (const b of moving) {
    const to = moveLeave(g, c, b, last);
    if (!to) continue;
    last = Math.max(last, to.to);
    removeCrew(g, crewId, to.from, to.to);
    leaveTrips(g, [crewId]);
    pushMessage(g, {
      tone: 'good', cat: 'crew', title: `${crewName(c)} moves leave for the ${what}`,
      body: `Leave now ${dayMonth(to.from + 720)} to ${dayMonth(to.to - 720)}, right after the course. Same days.`, ref: { kind: 'crew', id: c.id },
    });
  }
  if (kept.length) {
    pushMessage(g, {
      tone: 'info', cat: 'crew', title: `${crewName(c)} keeps their leave`,
      body: `The ${what} starts ${dayMonth(start)}, after it.`, ref: { kind: 'crew', id: c.id },
    });
  }
  const line = courseStartLine(g, { start, after });
  const when = start > g.now ? `, ${line.charAt(0).toLowerCase()}${line.slice(1)}` : '';
  return { ok: true, msg: kind === 'airport' ? `${crewName(c)}: ${catCCity(airport!)} qualification on ${fmtDate(start)} (${usd(cost)})` : `${crewName(c)} in training until ${fmtDate(end)}${when}` };
}

/**
 * Courses round: a course booked to start after a trip whose work now runs past its start (a delay, a tour that grew)
 * moves to the midnight after that trip, once home and rested (and past annual leave then): its block, its dates and its
 * end event. Hourly. Returns how many moved.
 */
export function slideCourses(g: GameState): number {
  let n = 0;
  for (const t of g.training) {
    if (t.classId || t.start <= g.now || (t.kind !== 'command' && t.kind !== 'sccm' && t.kind !== 'airport')) continue;
    const c = g.crew[t.crewId];
    if (!c) continue;
    const work = tripEnd(g, c, false);
    if (!work || work.end <= t.start) continue;
    const len = t.end - t.start;
    let start = ceilDay(tripEnd(g, c)?.end ?? work.end);
    for (let i = 0; i < 8; i++) {
      const b = leaveIn(c, start, start + len)[0];
      if (!b) break;
      start = ceilDay(b.to);
    }
    const blk = c.blocks?.find((b) => b.why === 'training' && !b.rc && b.from === t.start && b.to === t.end);
    if (blk) {
      blk.from = start;
      blk.to = start + len;
    } else (c.blocks ??= []).push({ from: start, to: start + len, why: 'training' });
    t.start = start;
    t.end = start + len;
    t.after ??= work.tour ? 'tour' : 'trip';
    schedule(g, t.end, 'training.done', t.id);
    dropStandby(g, c, t.start, t.end);
    removeCrew(g, c.id, t.start, t.end);
    n++;
    const what = t.kind === 'command' ? 'command course' : t.kind === 'sccm' ? 'purser course' : `${catCCity(t.airport ?? '')} airport day`;
    pushMessage(g, { cue: null, tone: 'info', cat: 'crew', title: `${crewName(c)}: ${what} moved to ${dayMonth(start)}`, body: 'Their trip runs later. The course waits for them.', ref: { kind: 'crew', id: c.id } });
  }
  if (n) touchCrew(g);
  return n;
}

/**
 * v0.26 a job into a Category C airport: the training department books the airport qualification (trainCrew
 * 'airport') for enough captains rated on the type (`need`, with one spare), those already qualified or booked
 * counted. One Inbox note; the cost goes to training. Returns how many were booked.
 */
/**
 * v0.26 (REVIEW-engine 2, Chevron 22 Jul 2028 FNC: four captains booked for tomorrow, two on a published day off) the
 * simulator day for captain c: a day that is neither a day off nor touched by their work or a block (leave, a course),
 * in the week before `firstLeg` (the job's first leg there; never later than the day before it), else the nearest free
 * day from tomorrow; else the first day that is not a day off. Null when there is none before the job. Pure.
 */
export function catCDay(g: GameState, c: CrewMember, firstLeg: Minute): Minute | null {
  const tomorrow = dayStart(g.now) + DAY;
  const last = dayStart(firstLeg) - DAY;
  if (last < tomorrow) return null;
  // (A standby day is free for it: the standby gives way, dropStandby.)
  const segs = segsOf(g, c).filter((x) => x.kind !== 'log' && x.kind !== 'sby' && x.end > tomorrow);
  const free = (d: Minute) => !isOff(g, c.id, d + 12 * 60) && !segs.some((x) => x.start < d + DAY && x.end > d)
    && !(c.blocks ?? []).some((b) => b.from < d + DAY && b.to > d);
  const from = Math.max(tomorrow, last - 6 * DAY);
  for (let d = from; d <= last; d += DAY) if (free(d)) return d;
  for (let d = from - DAY; d >= tomorrow; d -= DAY) if (free(d)) return d;
  // Every day before the job is worked: the first that is not a day off (their work that day is re-crewed).
  for (let d = tomorrow; d <= last; d += DAY) if (!isOff(g, c.id, d + 12 * 60)) return d;
  return null;
}

export function qualifyCaptainsFor(g: GameState, code: string, family: RatingFamily, need: number, firstLeg?: Minute): number {
  if (!isCatC(code)) return 0;
  const rated = Object.values(g.crew).filter((c) => c.role === 'CPT' && !c.notice && c.ratings.includes(family)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const booked = (c: CrewMember) => g.training.some((t) => t.crewId === c.id && t.kind === 'airport' && t.airport === code);
  let have = rated.filter((c) => airportQualified(c, code) || booked(c)).length;
  const want = Math.min(rated.length, need + 1);
  const names: string[] = [];
  const days: Minute[] = [];
  let cost = 0;
  for (const c of rated) {
    if (have >= want) break;
    // (v0.26 integration, bot seed 3 MAD: a captain on a Santiago detachment was booked for the simulator day tomorrow
    // and flown home on it. The simulator is at home: only captains at their base now are booked; the others can be
    // sent from Crew › Train once home.)
    if (c.loc !== c.base) continue;
    if (airportQualified(c, code) || booked(c) || c.status === 'joining' || g.company.cash < CAT_C_QUAL.cost) continue;
    const day = firstLeg !== undefined ? catCDay(g, c, firstLeg) : undefined;
    if (day === null) continue;
    if (!trainCrew(g, c.id, 'airport', family, code, day).ok) continue;
    have++;
    cost += CAT_C_QUAL.cost;
    names.push(crewName(c));
    days.push(g.training[g.training.length - 1].start);
  }
  if (names.length) {
    const tomorrow = dayStart(g.now) + DAY;
    const when = days.every((d) => d === tomorrow) ? 'tomorrow' : days.every((d) => d === days[0]) ? `on ${fmtDate(days[0])}` : `between ${fmtDate(Math.min(...days))} and ${fmtDate(Math.max(...days))}`;
    pushMessage(g, {
      tone: 'info', cat: 'crew', title: `${catCCity(code)} qualification booked: ${names.length} captain${names.length > 1 ? 's' : ''}`,
      body: `${catCCity(code)} is a Category C airport: ${names.join(', ')} ${names.length > 1 ? 'have' : 'has'} a briefing and a simulator day ${when}. ${usd(cost)} charged.`,
      ref: { kind: 'crew', id: rated.find((c) => crewName(c) === names[0])!.id },
    });
  }
  return names.length;
}

/** v0.27.2 one captain in a bulk airport booking: their simulator day, or why they can't take one now. */
export interface AirportQualRow {
  crewId: string;
  day: Minute | null;
  why?: string;
}

/** How far ahead a bulk booking looks for each captain's free simulator day. */
const BULK_DAYS = 14;

/**
 * v0.27.2 the player (bmx88nc3j55xw): "An easier way to bulk train captains in category C airports." The captains
 * rated on `family` (or any type) not yet qualified or booked for `code`, each with the simulator day they would take
 * (a free day in the next two weeks, catCDay), or why not: away (the simulator is at home), joining, no free day. Pure.
 */
export function airportQualPlan(g: GameState, code: string, family?: RatingFamily): AirportQualRow[] {
  if (!isCatC(code)) return [];
  const booked = (c: CrewMember) => g.training.some((t) => t.crewId === c.id && t.kind === 'airport' && t.airport === code);
  return Object.values(g.crew)
    .filter((c) => c.role === 'CPT' && !c.notice && (!family || c.ratings.includes(family)) && !airportQualified(c, code) && !booked(c))
    .sort((a, b) => a.last.localeCompare(b.last) || (a.id < b.id ? -1 : 1))
    .map((c): AirportQualRow => {
      if (c.status === 'joining') return { crewId: c.id, day: null, why: 'still joining' };
      if (c.loc !== c.base) return { crewId: c.id, day: null, why: `away in ${AIRPORT_BY_CODE[c.loc]?.city ?? c.loc}: book once home` };
      const day = catCDay(g, c, dayStart(g.now) + (BULK_DAYS + 1) * DAY);
      return day === null ? { crewId: c.id, day: null, why: 'no free day in the next two weeks' } : { crewId: c.id, day };
    });
}

/** v0.27.2 books the airport qualification for these captains, each on their day (airportQualPlan); one Inbox note. */
export function bookAirportQuals(g: GameState, code: string, crewIds: string[]): ActionResult {
  const lk = lockOf(g, 'training');
  if (lk) return { ok: false, error: lk };
  const want = new Set(crewIds);
  const rows = airportQualPlan(g, code).filter((r) => want.has(r.crewId) && r.day !== null);
  if (!rows.length) return { ok: false, error: 'Nobody to book' };
  if (g.company.cash < rows.length * CAT_C_QUAL.cost) return { ok: false, error: `Not enough cash: ${usd(rows.length * CAT_C_QUAL.cost)} needed` };
  const names: string[] = [];
  const days: Minute[] = [];
  for (const r of rows) {
    const c = g.crew[r.crewId];
    if (!trainCrew(g, c.id, 'airport', c.ratings[0] ?? 'A320', code, r.day!).ok) continue;
    names.push(crewName(c));
    days.push(g.training[g.training.length - 1].start);
  }
  if (!names.length) return { ok: false, error: 'Nobody could be booked' };
  const when = days.every((d) => d === days[0]) ? `on ${fmtDate(days[0])}` : `between ${fmtDate(Math.min(...days))} and ${fmtDate(Math.max(...days))}`;
  const cost = names.length * CAT_C_QUAL.cost;
  pushMessage(g, {
    tone: 'info', cat: 'crew', title: `${catCCity(code)} qualification booked: ${names.length} captain${names.length > 1 ? 's' : ''}`,
    body: `A briefing and a simulator day each, ${when}: ${names.join(', ')}. ${usd(cost)} charged.`,
    ref: { kind: 'crew', id: rows[0].crewId },
  });
  return { ok: true, msg: `${names.length} captain${names.length > 1 ? 's' : ''} booked for ${catCCity(code)}, ${usd(cost)}` };
}

export interface RoleCapacity {
  /** Crew-days the programme needs vs free crew-days left after existing pairings, in the window. */
  need: number;
  free: number;
  /** Extra crew of this role to hire or move (0 when covered). */
  short: number;
}

export interface Availability {
  /** Complements the programme needs, and how many the free capacity covers. */
  setsNeeded: number;
  setsAvailable: number;
  byRole: Partial<Record<Role, RoleCapacity>>;
  /** First day the shortfall bites (null when covered). */
  firstShort: Minute | null;
}

/** RESEARCH §5.3 sizing: persons per role = ceil(ceil(BH/month × per flight / productive BH) × 1.2), at least one set. */
function sizing(per: Partial<Record<Role, number>>, bhMonth: number): Partial<Record<Role, number>> {
  const out: Partial<Record<Role, number>> = {};
  for (const r of ROLES) {
    const n = per[r];
    if (!n) continue;
    const prod = isPilot(r) ? BAL.pilotBHMonth : BAL.cabinBHMonth;
    out[r] = Math.max(n, Math.ceil(Math.ceil((bhMonth * n) / prod) * BAL.crewReserve));
  }
  return out;
}

const countRoles = (roles: Role[]) => roles.reduce<Partial<Record<Role, number>>>((m, r) => ((m[r] = (m[r] ?? 0) + 1), m), {});

/**
 * Capacity, not idleness (B1 feasibility check 11): free crew-days per role in [from, to) after other
 * programmes' needs, non-contract pairings, joining/training/leave and the 100 h/28 d block limit, vs the
 * programme's need (RESEARCH §5.3 sizing from `programmeBH`). Pure: no g.rng, no ids.
 */
/**
 * v0.7: crewAvailability's per-crew timelines and per-contract block totals, kept while the clock, the crew
 * plan and the flights stand still (offers are sized many times between two clock steps). Runtime only.
 */
const availMemo = new WeakMap<GameState, { key: string; segs: Map<string, Seg[]>; blk: Map<string, number>; homes?: { of: Map<string, RatingFamily>; fleet: Set<RatingFamily> }; aug?: Map<string, number> }>();
function memoOf(g: GameState) {
  // (Hires, contracts and deployments change who counts where: their counts are in the key.)
  const key = `${g.now}:${crewRev(g)}:${flightsRev(g)}:${Object.keys(g.crew).length}:${Object.keys(g.contracts).length}:${Object.keys(g.deployments).length}`;
  let m = availMemo.get(g);
  if (!m || m.key !== key) availMemo.set(g, (m = { key, segs: new Map(), blk: new Map() }));
  return m;
}

/**
 * v0.11.2 the family each crew member on several fleet types counts in (as staffing() and Planning), and the fleet's
 * families; memoised with the availability timelines.
 */
function homesOf(g: GameState, memo: ReturnType<typeof memoOf>): { of: Map<string, RatingFamily>; fleet: Set<RatingFamily> } {
  if (!memo.homes) {
    const fn = familyNeeds(g);
    memo.homes = { of: crewSupply(g, fn).homes, fleet: new Set(fn.keys()) };
  }
  return memo.homes;
}

/**
 * v0.12.1 relief pilots in a set (as staffing counts them: a pairing's seats are its most demanding duty's): augment 1
 * adds a first officer, 2 a second captain and first officer. Mutates and returns `per`.
 */
function withRelief(per: Partial<Record<Role, number>>, augment: number): Partial<Record<Role, number>> {
  if (augment >= 1) per.FO = (per.FO ?? 0) + 1;
  if (augment >= 2) per.CPT = (per.CPT ?? 0) + 1;
  return per;
}

/** v0.12.1 the most pilots any planned duty of each contract needs (augment 0–2), memoised with the timelines. */
function contractAug(g: GameState, memo: ReturnType<typeof memoOf>): Map<string, number> {
  if (memo.aug) return memo.aug;
  const out = new Map<string, number>();
  for (const p of Object.values(g.pairings)) {
    if (!p.contractId || p.status === 'done' || p.status === 'broken') continue;
    for (const id of p.dutyIds) {
      const a = g.duties[id]?.augment ?? 0;
      if (a > (out.get(p.contractId) ?? 0)) out.set(p.contractId, a);
    }
  }
  return (memo.aug = out);
}

export function crewAvailability(g: GameState, family: RatingFamily, typeId: string, from: Minute, to: Minute, programmeBH: number, extra?: CrewExtra, extraSets = 0, reserve?: Partial<Record<Role, number>>, augment: 0 | 1 | 2 = 0): Availability {
  const days = Math.max(1, Math.ceil((to - from) / DAY));
  const t = typeOf(typeId);
  const seats = t.cabins[0] ? t.cabins[0].j + t.cabins[0].w + t.cabins[0].y : 180;
  // v0.6: the programme's crew with its extra crew (the spare pilot sized as a first officer).
  const x = extra ?? { cabin: g.company.policies.extraCabin, pilot: 0 };
  // v0.12.1 with the relief pilots of augmented work (was two pilots a set whatever the days: an augmented 747 base
  // at Jeddah read 'Crew OK' on half its captains).
  const per = withRelief(countRoles(rolesWithExtra(typeId, seats, x)), augment);
  const need = sizing(per, programmeBH / Math.max(1, days / 30.44));
  // v0.9 round 4 §W: a crew change at a fuel stop puts a second crew in the air at once: one whole set more per slip.
  if (extraSets > 0) for (const r of ROLES) if (per[r]) need[r] = (need[r] ?? 0) + per[r]! * extraSets;
  // v0.12.1 a far base's reserve on station (crew/farBase.ts).
  for (const r of ROLES) if (reserve?.[r]) need[r] = (need[r] ?? 0) + reserve[r]!;
  // Supply per role and day (exact role; seniors spill down below).
  const supply: Record<Role, Int32Array> = Object.fromEntries(ROLES.map((r) => [r, new Int32Array(days)])) as Record<Role, Int32Array>;
  const ix = crewIx(g);
  const memo = memoOf(g);
  const homes = homesOf(g, memo);
  for (const c of Object.values(g.crew)) {
    if (!c.ratings.includes(family)) continue;
    // v0.11.2 fix: crew on two fleet types count once, in the family Planning counts them in (were free supply in
    // both, so a widebody offer read 'Crew OK' on cabin crew the A320 family's own sets need).
    if (homes.fleet.has(family) && c.ratings.filter((f) => homes.fleet.has(f)).length > 1) {
      const h = homes.of.get(c.id) ?? c.ratings.find((f) => homes.fleet.has(f));
      if (h !== family) continue;
    }
    const off = new Uint8Array(days);
    const mark = (a: Minute, b: Minute) => {
      for (let d = Math.max(0, Math.floor((a - from) / DAY)); d < days && from + d * DAY < b; d++) off[d] = 1;
    };
    // v0.9 planned annual leave is inside the sizing's reserve factor (UPDATE-0.9.md §R.7), so it does not count twice.
    for (const b of c.blocks ?? []) if (!b.annual) mark(b.from, b.to);
    // v0.6: gone after the leave date; off this type from a conversion that ends the rating (as staffing()).
    if (c.notice) mark(c.notice.leaves, to);
    const k = classOf(g, c.id);
    // v0.12.1 a CCQ keeps the old type (ratingsLost: what the course ends).
    if (k && k.family !== family && ratingsLost(c, k).includes(family)) mark(k.start, to);
    for (const p of ix.pairingsOf.get(c.id) ?? []) if (!p.contractId && p.status !== 'done') mark(p.start, p.end);
    let segs = memo.segs.get(c.id);
    if (!segs) memo.segs.set(c.id, (segs = segsOf(g, c)));
    if (block28(segs, from) > 90 * 60) mark(from, from + 7 * DAY);
    for (let d = 0; d < days; d++) if (!off[d]) supply[c.role][d]++;
  }
  // Other programmes of the family hold their sized crews while active. v0.9 fix: per aircraft and day the largest
  // hold of the programmes it flies then, not their sum (an aircraft flies one at a time: a base deal and the
  // charters around it on the same airframe were counted twice, and the bot hired for both).
  const held: Record<Role, Int32Array> = Object.fromEntries(ROLES.map((r) => [r, new Int32Array(days)])) as Record<Role, Int32Array>;
  const perAc = new Map<string, Record<Role, Float64Array>>();
  const acHeld = (id: string) => perAc.get(id) ?? perAc.set(id, Object.fromEntries(ROLES.map((r) => [r, new Float64Array(days)])) as Record<Role, Float64Array>).get(id)!;
  for (const k of Object.values(g.contracts)) {
    if ((k.status !== 'signed' && k.status !== 'active') || k.end <= from || k.start >= to) continue;
    const ac = k.aircraftIds.map((id) => g.fleet[id]).filter((a) => a && typeOf(a.typeId).family === family);
    if (!ac.length) continue;
    let bhMonth = 0;
    if (k.pattern.kind === 'base') bhMonth = k.pattern.targetBH;
    else {
      let blk = memo.blk.get(k.id);
      if (blk === undefined) {
        blk = 0;
        for (const f of Object.values(g.flights)) if (f.contractId === k.id && f.aircraftId && f.status !== 'cancelled') blk += f.block;
        memo.blk.set(k.id, blk);
      }
      bhMonth = blk / 60 / Math.max(1, (k.end - k.start) / DAY / 30.44);
    }
    const kx = crewExtraFor(g, ac[0].id, k.id);
    const kPer = withRelief(countRoles(rolesWithExtra(ac[0].typeId, ac[0].cabin.total, kx, k.requirements.extraCabin)), contractAug(g, memo).get(k.id) ?? 0);
    const kNeed = sizing(kPer, bhMonth);
    if (k.pattern.kind === 'base') {
      // v0.12.1 a base holds at least the sets it stations (duties.ts: sized on its programme; its pattern until the
      // flights come), not only its block hours' worth: three short waves a day station more crews than their hours.
      const dp = Object.values(g.deployments).find((x) => x.contractId === k.id);
      const sets = dp ? setsStaying(dp) : patternSets(k.pattern, ac[0].typeId);
      for (const r of ROLES) if (kPer[r]) kNeed[r] = Math.max(kNeed[r] ?? 0, kPer[r]! * sets);
      // A far base holds its reserve too: once per crew set on station.
      // v0.18.2 once per station (shared within reach: farBase.ts reserveCarrier).
      if (dp ? reserveCarrier(g, dp) : farBase(g.company.homeBase, k.pattern.base, k.start)) for (const r of reserveRoles(ac[0].typeId)) kNeed[r] = (kNeed[r] ?? 0) + 1;
    }
    for (const a of ac) {
      const h = acHeld(a.id);
      for (let d = 0; d < days; d++) {
        const day = from + d * DAY;
        if (day + DAY <= k.start || day >= k.end) continue;
        for (const r of ROLES) h[r][d] = Math.max(h[r][d], (kNeed[r] ?? 0) / ac.length);
      }
    }
  }
  for (const r of ROLES) {
    for (let d = 0; d < days; d++) {
      let sum = 0;
      for (const h of perAc.values()) sum += h[r][d];
      held[r][d] = Math.ceil(sum - 1e-9);
    }
  }
  const byRole: Partial<Record<Role, RoleCapacity>> = {};
  const minAvail: Partial<Record<Role, number>> = {};
  let firstShort: Minute | null = null;
  for (let d = 0; d < days; d++) {
    // Spill seniors down: PUR → CC (captains never spill into FO seats: hire FOs).
    const left: Record<Role, number> = Object.fromEntries(ROLES.map((r) => [r, supply[r][d] - held[r][d]])) as Record<Role, number>;
    const spill = (fromR: Role, toR: Role) => {
      const surplus = left[fromR] - (need[fromR] ?? 0);
      if (surplus > 0 && left[toR] < (need[toR] ?? 0)) {
        const m = Math.min(surplus, (need[toR] ?? 0) - left[toR]);
        left[fromR] -= m;
        left[toR] += m;
      }
    };
    spill('PUR', 'CC');
    for (const r of ROLES) {
      const n = need[r];
      if (!n) continue;
      const cap = (byRole[r] ??= { need: 0, free: 0, short: 0 });
      cap.need += n;
      cap.free += Math.max(0, left[r]);
      const short = Math.max(0, n - left[r]);
      if (short > cap.short) cap.short = short;
      if (short > 0 && firstShort === null) firstShort = from + d * DAY;
      minAvail[r] = Math.min(minAvail[r] ?? Infinity, left[r]);
    }
  }
  let setsNeeded = 0;
  let setsAvailable = Infinity;
  for (const r of ROLES) {
    const n = per[r];
    if (!n) continue;
    setsNeeded = Math.max(setsNeeded, Math.ceil((need[r] ?? 0) / n));
    setsAvailable = Math.min(setsAvailable, Math.max(0, Math.floor((minAvail[r] ?? 0) / n)));
  }
  return { setsNeeded, setsAvailable: setsAvailable === Infinity ? 0 : setsAvailable, byRole, firstShort };
}

export interface StaffingLine {
  family: RatingFamily;
  role: Role;
  /** Rated crew who stay on the type (v0.6: without those on notice or converting away from it). */
  have: number;
  need: number;
  /** v0.6: rated crew on notice (not in have). */
  leaving: number;
  /** v0.6: rated crew booked on a conversion that ends their rating on this type (not in have). */
  converting: number;
  /** v0.7.2 cabin crew counted here who also hold another type in the fleet. */
  shared?: number;
  /** v0.11.2 cabin crew line: seats of `need − have` that spare pursers fill (as Planning; not in have). */
  covered?: number;
}

/**
 * Staffing vs need for the Crew screen, the hire screen and the bot. v0.8 fix pack: the need is the Planning view's
 * (sets.ts familyNeeds, one source of truth): BAL.crewSetsPerAircraft complements per aircraft of the family (more for
 * an aircraft on a deployment), the extra crew its long work asks for and relief pilots for augmented days; without
 * the seats a client's own cabin crew fly (mixed crew) and without aircraft away on a dry lease. v0.18.3 the third
 * pilot is a first officer (no cruise relief rank).
 */
export function staffing(g: GameState): StaffingLine[] {
  return staffingAssign(g).lines;
}

/**
 * staffing() with the family each crew member is counted in (crew on notice left out, as in `have`): every person once,
 * in the family the Planning view counts them in (sets.ts crewSupply: the family they were hired for first, spare ones
 * where another family is short). The peak forecast (crew/forecast.ts) and the offer crew check count crew the same way.
 * v0.11.2 fixes: pilots on two types (777/787 or A330/A350 common type rating) were counted in both families (the Hire
 * view said the 787 needed 1 more captain when Planning said 3); relief pilots on the books were not counted at all
 * while their seats were in the first officers' need (a fully crewed augmented 777 read 'FO 5 of 8 needed'); cabin crew
 * on two types could be counted in another family than Planning's. `covered` on a cabin crew line: spare pursers who
 * fill its seats (as Planning). Pure.
 */
export function staffingAssign(g: GameState): { lines: StaffingLine[]; homeOf: Map<string, RatingFamily[]> } {
  const fn = familyNeeds(g);
  const fams = new Map<RatingFamily, Partial<Record<Role, number>>>();
  for (const [family, f] of fn) {
    // Rounded per role as the Planning view shows them, relief pilots added to the first officers.
    const need: Partial<Record<Role, number>> = {};
    for (const r of ROLES) {
      const v = Math.ceil((f.need[r] ?? 0) - 1e-9);
      if (!v) continue;
      const role: Role = r;
      need[role] = (need[role] ?? 0) + v;
    }
    fams.set(family, need);
  }
  const { cells, homes } = crewSupply(g, fn);
  const homeOf = new Map<string, RatingFamily[]>([...homes].map(([id, f]) => [id, [f]]));
  // Leaving and converting: per rating held (shown next to the line; not in have).
  const losing = new Map<string, RatingFamily[]>();
  for (const k of conversionClasses(g)) {
    for (const id of k.crewIds) {
      const c = g.crew[id];
      if (!c) continue;
      // v0.12.1 one rule for what a course ends (a CCQ keeps the old type).
      const lost = ratingsLost(c, k);
      if (lost.length) losing.set(id, [...(losing.get(id) ?? []), ...lost]);
    }
  }
  const off = new Map<string, { leaving: number; converting: number }>();
  for (const c of Object.values(g.crew)) {
    const role: Role = c.role;
    for (const f of c.ratings) {
      const key = `${f}:${role}`;
      const x = off.get(key) ?? { leaving: 0, converting: 0 };
      if (c.notice) x.leaving++;
      else if (losing.get(c.id)?.includes(f)) x.converting++;
      else continue;
      off.set(key, x);
    }
  }
  const sup = (f: RatingFamily, r: Role) => cells.get(`${f}:${r}`) ?? { have: 0, shared: 0 };
  const out: StaffingLine[] = [];
  for (const [family, need] of fams) {
    for (const r of ROLES) {
      if (!need[r]) continue;
      const { have, shared } = sup(family, r);
      const { leaving, converting } = off.get(`${family}:${r}`) ?? { leaving: 0, converting: 0 };
      const spare = r === 'CC' ? Math.max(0, sup(family, 'PUR').have - (need.PUR ?? 0)) : 0;
      const covered = Math.min(spare, Math.max(0, need[r]! - have));
      out.push({ family, role: r, need: need[r]!, have, leaving, converting, ...(shared ? { shared } : {}), ...(covered ? { covered } : {}) });
    }
  }
  return { lines: out, homeOf };
}

function clearBlock(c: CrewMember, why: 'joining' | 'training', now = -Infinity): void {
  // (A recurrent check day still to come, or its grounding, is not this course's: crew/recurrent.ts settles it.)
  c.blocks = (c.blocks ?? []).filter((b) => b.why !== why || (b.rc && b.to > now));
  if (!c.blocks.length) delete c.blocks;
}

/** 'crew.join': status → available at base. */
export function onCrewJoin(g: GameState, ev: SimEvent): void {
  const c = g.crew[ev.id];
  if (!c || c.status !== 'joining') return;
  c.status = 'available';
  // v0.12.1 on the payroll from today (salaries pro rata).
  c.payFrom = g.now;
  c.loc = c.base;
  clearBlock(c, 'joining');
  const h = g.hires.find((x) => x.crewId === c.id);
  g.hires = g.hires.filter((x) => x.crewId !== c.id);
  // One message per hire batch, when its last member joins.
  if (h && !g.hires.some((x) => x.ordered === h.ordered && x.role === h.role && x.base === h.base)) {
    const n = Object.values(g.crew).filter((x) => x.hired === c.hired && x.role === c.role && x.base === c.base).length;
    pushMessage(g, { tone: 'good', cat: 'crew', title: `${n} new ${ROLE_NAME[c.role]}${n > 1 ? 's' : ''} joined`, body: `${n > 1 ? 'They are' : `${crewName(c)} is`} available at ${c.base} from today.`, ref: { kind: 'crew', id: c.id }, cue: 'crewJoined' });
  }
  touchCrew(g);
}

/** 'training.done': add the rating / role, status → available. */
export function onTrainingDone(g: GameState, ev: SimEvent): void {
  const item = g.training.find((x) => x.id === ev.id);
  // (Courses round: a course moved later by slideCourses waits for its new end event.)
  if (!item || (!item.classId && item.end > g.now)) return;
  g.training = g.training.filter((x) => x.id !== ev.id);
  if (onClassItemDone(g, item)) return;
  const c = g.crew[item.crewId];
  if (!c) return;
  if (item.kind === 'typeRating' || item.kind === 'conversion') {
    if (!c.ratings.includes(item.family)) c.ratings.push(item.family);
  } else if (item.kind === 'airport' && item.airport) grantAirport(c, item.airport);
  else if (item.kind === 'command') {
    // Careers round: the final check of a phased course (older items without it pass, as before).
    if (item.check && !onUpgradeCheck(g, item, c)) {
      clearBlock(c, 'training');
      if (c.status === 'training') c.status = 'available';
      touchCrew(g);
      return;
    }
    c.role = 'CPT';
  }
  else if (item.kind === 'sccm') c.role = 'PUR';
  // A type rating's skill test, a command or purser course: the recurrent checks are current again.
  if (item.kind !== 'airport') renewOnCourse(g, c);
  c.salary = crewPay(g, c);
  clearBlock(c, 'training', g.now);
  if (c.status === 'training') c.status = 'available';
  const what = item.kind === 'airport' ? `${catCCity(item.airport ?? '')} airport qualification (Category C)` : item.kind === 'command' ? 'command upgrade' : item.kind === 'sccm' ? 'Purser course' : `${item.family} ${item.kind === 'conversion' ? 'conversion' : 'type rating'}`;
  pushMessage(g, { tone: 'good', cat: 'crew', title: `${crewName(c)} finished training`, body: `Completed the ${what}.`, ref: { kind: 'crew', id: c.id }, cue: 'crewJoined' });
  touchCrew(g);
}

/** v0.14 what a crew member would earn on the other side of the 767 switch (B757/767 pay flipped). Pure. */
function payFlipped757(g: GameState, c: CrewMember, wide: boolean): number {
  return crewPay(g, c, wide);
}

/**
 * v0.12.1 daily: B757/767 crews earn widebody pay while a 767 is in the fleet (narrowbody pay on a 757-only fleet).
 * When the fleet changes their pay follows, with one Inbox message. Returns how many salaries changed.
 * v0.14 new pay scales (BAL.salary) reach the crew already on the books when a month begins (its first two days, once
 * the closed month has been paid at the old scale), with one Inbox message.
 */
export function dailyPay(g: GameState): number {
  let up = 0;
  let down = 0;
  let scale = 0;
  const k = monthKey(g.now);
  const scaleDay = g.finance.current.month === k && g.now - monthStart(k) < 2 * DAY;
  const wide757 = wideOfFamilyInFleet(g, 'B757/767');
  // Exits round: steps passed this month by rank, and an agreement's rise paid for the first time.
  const steps: Record<Role, number> = { CPT: 0, FO: 0, PUR: 0, CC: 0 };
  const u = g.union;
  const risePaid = scaleDay && !!u && u.paid !== u.rise;
  for (const c of Object.values(g.crew)) {
    // Pay kept above the scale goes once the step reaches it, or the rank or type's scale changed.
    const keep = c.payKeep;
    if (keep && (keep.role !== c.role || keep.base !== scaleBase(g, c) || crewPay(g, { ...c, payKeep: undefined }) >= keep.pay)) delete c.payKeep;
    const pay = crewPay(g, c);
    if (pay === c.salary) continue;
    const fleetMove = c.ratings.includes('B757/767') && c.salary === payFlipped757(g, c, !wide757);
    if (!fleetMove && !scaleDay) continue;
    if (!fleetMove) {
      scale++;
      if (pay > c.salary) steps[c.role]++;
    } else if (pay > c.salary) up++;
    else down++;
    c.salary = pay;
  }
  if (risePaid && u) {
    const pct = Math.round((u.rise / u.paid - 1) * 1000) / 10;
    u.paid = u.rise;
    pushMessage(g, { tone: 'info', cat: 'crew', title: `Pay rise of ${pct}% paid from this month`, body: `The company agreement's rise is on every pay scale now. ${scale} crew moved.` });
  } else if (scale) {
    const who = (Object.keys(steps) as Role[]).filter((r) => steps[r]).map((r) => `${steps[r]} ${ROLE_NAME[r]}${steps[r] > 1 && !ROLE_NAME[r].endsWith('crew') ? 's' : ''}`);
    const n = Object.values(steps).reduce((a, b) => a + b, 0);
    if (n) pushMessage(g, { tone: 'info', cat: 'crew', title: `${n} crew moved up a pay step`, body: `Years served this month: ${who.join(', ')}. Their pay follows the scale from today.` });
  }
  if (up || down) {
    const n = up + down;
    pushMessage(g, {
      tone: 'info', cat: 'crew', title: `B757/767 crews move to ${up ? 'widebody' : 'narrowbody'} pay`,
      body: up
        ? `A 767 is in the fleet: ${n} crew rated on the 757/767 now earn the widebody scale, as A330 crews do.`
        : `No 767 left in the fleet: ${n} crew rated on the 757/767 are back on the narrowbody scale.`,
    });
  }
  return up + down + scale;
}

/** v0.30.8 fatigue calls: from this fatigue score the odds rise to `max` a day at 100; a call resets it to `after`. */
export const FATIGUE_CALL = { from: 55, max: 0.04, after: 30 };

/**
 * Daily sickness roll: p = 0.04/30 × (1 + max(0, 65 − morale)/50) (v0.6 morale.sickMult); sick for 2–5 days, taken off rostered work.
 * A slot that can't be refilled becomes a B3 'sickCrew' decision.
 */
export function dailySickness(g: GameState): void {
  // v0.17.2 sick calls the roster covered: one quiet line for the day, not one each.
  const covered: string[] = [];
  let spareCover = false;
  for (const c of Object.values(g.crew)) {
    // (A recurrent check day is no course: the roll is made as on any day, so the game's draws stay as they were.)
    const checkDay = c.status === 'training' && !!c.blocks?.some((b) => b.rc && b.from <= g.now && b.to > g.now) && !c.blocks.some((b) => !b.rc && b.why === 'training' && b.from <= g.now && b.to > g.now);
    if (c.status === 'sick' || c.status === 'joining' || (c.status === 'training' && !checkDay) || c.status === 'leave' || c.status === 'onDuty') continue;
    if (c.blocks?.some((b) => b.why === 'sick' && b.to > g.now)) continue;
    const p = (BAL.sickPerMonth / 30) * sickMult(c.morale);
    // v0.30.8 a fatigue call (side stream: the game's own draws stay as they were): a tired crew member calls off for
    // 1 or 2 days, as a sick call, and the safety office gets a report.
    let fatigued = 0;
    if (c.fatigue >= FATIGUE_CALL.from) {
      const fr = { rng: hash(`${g.seed}:fatigue:${c.id}:${Math.floor(g.now / DAY)}`) | 0 };
      if (chance(fr, ((c.fatigue - FATIGUE_CALL.from) / (100 - FATIGUE_CALL.from)) * FATIGUE_CALL.max * fatigueCallMult(g))) fatigued = int(fr, 1, 2);
    }
    // The game's own draws as before (a sick call wins over a fatigue call on the same day).
    const sick = chance(g, p);
    if (!sick && !fatigued) continue;
    if (sick) fatigued = 0;
    const days = fatigued || (chance(g, BAL.sickLong.share) ? int(g, BAL.sickLong.days[0], BAL.sickLong.days[1]) : int(g, BAL.sickDays[0], BAL.sickDays[1]));
    // A sick call covers the coming days (crew call in the evening before): today's duties stay, tomorrow's are
    // re-crewed with a day's notice for a replacement to position.
    let from = dayStart(g.now) + DAY;
    for (const d of rosterOf(g, c.id, g.now, from)) if (d.report < from) from = Math.max(from, d.release);
    const to = from + days * DAY;
    c.blocks = [...(c.blocks ?? []), { from, to, why: 'sick', ...(fatigued ? { fatigue: true as const } : {}) }];
    // Records round: the sick call on their record (crew/record.ts). A fatigue call is not held against them.
    if (fatigued) {
      c.fatigue = Math.min(c.fatigue, FATIGUE_CALL.after);
      fileReport(g, 'fatigue', `${crewName(c)} (${c.role}) called in fatigued`, { kind: 'crew', id: c.id });
    } else noteSick(c, g.now, days);
    const spares = g.stats.sparesCovered ?? 0;
    const res = removeCrew(g, c.id, from, to);
    // Crew-planning round: the legs left without crew carry who fell sick (the shortage notices say so plainly).
    for (const id of res.uncovered) if (g.flights[id]) g.flights[id].crewLost = { crewId: c.id, why: 'sick', t: g.now };
    const f = res.uncovered.map((id) => g.flights[id]).filter((x) => x && x.std < to + DAY).sort((a, b) => a.std - b.std)[0];
    if (f) {
      pushDecision(g, {
        kind: 'sickCrew',
        title: `${crewName(c)} called in ${fatigued ? 'fatigued' : 'sick'}`,
        body: `${crewName(c)} (${c.role}) is off ${fatigued ? 'fatigued' : 'sick'} from tomorrow for ${days} day${days === 1 ? '' : 's'} and nobody legal can take ${f.no} ${f.from}–${f.to} on ${fmtDateTime(f.std)}.`,
        options: [
          { id: 'callIn', label: 'Call in standby crew', desc: 'No overtime; a day off costs morale.', tone: 'warn' },
          { id: 'subcharter', label: 'Sub-charter the flight', desc: 'A rival operates the legs; we still bill the client.', tone: 'warn' },
          { id: 'cancel', label: 'Cancel the flight', desc: 'Penalty and reputation hit.', tone: 'bad' },
        ],
        defaultOption: 'callIn',
        expires: Math.max(g.now + 60, Math.min(f.std - 120, g.now + 12 * 60)),
        ref: { kind: 'flight', id: f.id },
        data: { crewId: c.id, flightId: f.id },
      });
    } else {
      // v0.12.1 a spare with their crew (a far base's reserve, a tour's spare) took the seat: said so.
      if ((g.stats.sparesCovered ?? 0) > spares) spareCover = true;
      covered.push(`${crewName(c)} (${c.role}, ${days} day${days === 1 ? '' : 's'}${fatigued ? ', fatigued' : ''})`);
    }
  }
  if (covered.length) {
    pushMessage(g, {
      cue: null, tone: 'info', cat: 'crew', title: covered.length === 1 ? `${covered[0].replace(/ \(.*$/, '')} is off sick` : `${covered.length} crew off sick from tomorrow`,
      body: `${covered.join(', ')}. ${spareCover ? 'Reserves with their crews and the roster cover the seats.' : 'Their duties were re-crewed.'}`,
    });
  }
}

/**
 * v0.12.1 a far base's reserve seats are filled only while the family has the crew of that role at work now for its
 * whole need, the reserve included (crew/farBase.ts): hires still joining, crew sick, on leave or in training do not
 * count. Short, the reserve waits for them and never takes a crew member a flight needs. Read once per game minute.
 */
const reserveMemo = new WeakMap<GameState, { key: string; ok: Map<string, boolean> }>();
setReserveOkHook((g, family, role) => {
  const key = `${g.now}:${Object.keys(g.crew).length}:${Object.keys(g.deployments).length}:${g.hires.length}`;
  let m = reserveMemo.get(g);
  if (!m || m.key !== key) {
    m = { key, ok: new Map() };
    const fn = familyNeeds(g);
    const at = new Map<string, number>();
    for (const c of Object.values(g.crew)) {
      if (c.notice || c.status === 'joining' || c.status === 'training' || c.status === 'leave' || c.status === 'sick') continue;
      for (const f of c.ratings) at.set(`${f}:${c.role}`, (at.get(`${f}:${c.role}`) ?? 0) + 1);
    }
    for (const [f, x] of fn) for (const r of ROLES) m.ok.set(`${f}:${r}`, (at.get(`${f}:${r}`) ?? 0) >= Math.ceil((x.need[r] ?? 0) - 1e-9));
    reserveMemo.set(g, m);
  }
  return m.ok.get(`${family}:${role}`) ?? false;
});
