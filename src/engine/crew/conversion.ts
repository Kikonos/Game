// v0.6 bulk type-rating conversion (UPDATE-0.6.md §F2): the player sends many crew at once onto another type;
// classes of at most BAL.conv.classMax form automatically (pilots and cabin apart, full course and common-type
// apart), staggered through one training centre. Pilots convert in 42 days, cabin crew in 8; costs per head are
// charged once at booking. Read APIs are pure.
// v0.12.1 Airbus Cross Crew Qualification (CCQ): A320-family pilots take a short course onto the A330/340 (and back)
// and keep both ratings (EASA Mixed Fleet Flying), as A330 pilots do onto the A350.

import { ACMI_TYPES_LIST, type RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { nextId } from '../core/entities';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { isPilot, typeOf } from '../core/perf';
import { schedule } from '../core/queue';
import { DAY, fmtDateAt, fmtDayAt, joinDays } from '../core/time';
import type { ActionResult, CrewMember, GameState, Minute, Role, TrainingClass, TrainingItem } from '../core/types';
import { staffing } from './hr';
import { crewName, crewPay } from './generate';
import { moraleShock } from './morale';
import { releaseTrips, removeCrew, rosterOf } from './roster';
import { dropStandby } from './standby';
import { offsetAt } from './rules';
import { touchCrew, typeIdOf } from './timeline';
import { lockOf } from '../scenario/rules';
import { crewTypeBlock } from '../leasing/aoc';
import { renewOnCourse } from './recurrent';

export interface ConversionRequest {
  crewIds: string[];
  family: RatingFamily;
  start: Minute;
  drop?: Record<string, RatingFamily>;
}

export interface ConversionClassPlan {
  no: string;
  group: 'pilot' | 'cabin';
  course: 'full' | 'ccq';
  start: Minute;
  end: Minute;
  crewIds: string[];
  costPerHead: number;
  cost: number;
  phases: { label: string; from: Minute; to: Minute }[];
}

export interface ConversionPlan {
  ok: boolean;
  classes: ConversionClassPlan[];
  cost: number;
  skipped: { crewId: string; why: string }[];
  warnings: { level: 'warn' | 'bad'; text: string }[];
  dutiesAffected: number;
  /** Per included crew member: ratings after completion (pilots drop the old type unless CCQ (v0.12.1: a common-type partner is always kept); cabin keep ≤ 3). */
  ratingsAfter: Record<string, RatingFamily[]>;
  /** Cabin crew at 3 types: the default rating they give up (player may override via drop). */
  dropDefault: Record<string, RatingFamily>;
  earliest: Minute;
}

const LABEL: Partial<Record<RatingFamily, string>> = { 'A330/340': 'A330', 'B757/767': 'B767' };

/** Short label of a rating family: 'A330/340' → 'A330', 'B757/767' → 'B767'. */
export function familyLabel(f: RatingFamily): string {
  return LABEL[f] ?? f;
}

type Group = 'pilot' | 'cabin';
type Course = 'full' | 'ccq';

/** Course phases by day (1-based, inclusive), RESEARCH §5.2. */
const PHASES: Record<`${Group}:${Course}`, [string, number, number][]> = {
  'pilot:full': [['Ground school', 1, 12], ['Simulator', 13, 28], ['Skill test & base training', 29, 30], ['Line training & line check', 31, 42]],
  // v0.12.1 CCQ in 10 days (was 14): differences ground school, simulator, line check.
  'pilot:ccq': [['Differences ground', 1, 3], ['Simulator', 4, 8], ['Line check', 9, 10]],
  // v0.30.4 4 days for crew already flying for us (was 8).
  'cabin:full': [['Type ground school', 1, 2], ['Doors, slides & equipment', 3, 3], ['Exam & familiarisation', 4, 4]],
  'cabin:ccq': [['Differences course', 1, 2]],
};

/** v0.23 the phases of a class with their dates (the class planner's strip). Pure. */
export function classPhases(k: Pick<TrainingClass, 'group' | 'course' | 'start'>): { label: string; from: Minute; to: Minute }[] {
  return PHASES[`${k.group}:${k.course}`].map(([label, a, b]) => ({ label, from: k.start + (a - 1) * DAY, to: k.start + b * DAY }));
}

/**
 * Common-type partners of a family (Airbus CCQ A320 ↔ A330/340 ↔ A350, Boeing 777 ↔ 787). v0.12.1 a family may have
 * two (the A330/340: the A320 and the A350).
 */
export function ccqPartners(f: RatingFamily): RatingFamily[] {
  const out: RatingFamily[] = [];
  for (const [a, b] of BAL.conv.ccq) {
    if (a === f) out.push(b as RatingFamily);
    if (b === f) out.push(a as RatingFamily);
  }
  return out;
}

/** The first common-type partner of a family, else null. */
export function ccqPartner(f: RatingFamily): RatingFamily | null {
  return ccqPartners(f)[0] ?? null;
}

/** v0.12.1 the common-type rating a crew member keeps on a CCQ onto `family` (their A320 onto the A330), else null. Pure. */
export function ccqKeeps(c: Pick<CrewMember, 'ratings'>, family: RatingFamily): RatingFamily | null {
  return ccqPartners(family).find((p) => c.ratings.includes(p)) ?? null;
}

/** v0.12.1 the course in a few words: 'CCQ (keeps A320)' / 'Full course'. Pure. */
export function courseText(g: GameState, k: Pick<TrainingClass, 'course' | 'family' | 'crewIds'>): string {
  if (k.course !== 'ccq') return 'Full course';
  const kept = [...new Set(k.crewIds.map((id) => (g.crew[id] ? ccqKeeps(g.crew[id], k.family) : null)).filter((f): f is RatingFamily => !!f))];
  return kept.length === 1 ? `CCQ (keeps ${familyLabel(kept[0])})` : 'CCQ (keeps their type)';
}

/**
 * v0.12.1 the ratings a class member gives up at completion: a pilot on a full course every old type but a
 * common-type partner of the new one (a class booked before v0.12.1 as a full A320 → A330 course keeps the A320);
 * a cabin crew member at 3 types the one they drop. Staffing, the sets and the forecasts read this. Pure.
 */
export function ratingsLost(c: Pick<CrewMember, 'id' | 'ratings'>, k: Pick<TrainingClass, 'group' | 'course' | 'family' | 'drop'>): RatingFamily[] {
  if (k.group === 'pilot') {
    if (k.course === 'ccq') return [];
    const keep = ccqPartners(k.family);
    return c.ratings.filter((f) => f !== k.family && !keep.includes(f));
  }
  const d = k.drop?.[c.id];
  return d ? [d] : [];
}

const wideFamily = (f: RatingFamily) => ACMI_TYPES_LIST.some((t) => t.family === f && t.body === 'wide');

/** Course length (days) and price per head. */
export function courseOf(group: Group, course: Course, family: RatingFamily): { days: number; cost: number } {
  const C = BAL.conv;
  if (group === 'pilot') return course === 'ccq' ? { days: C.pilotCcqDays, cost: C.pilotCcqCost } : { days: C.pilotDays, cost: wideFamily(family) ? C.pilotCost.wide : C.pilotCost.narrow };
  return course === 'ccq' ? { days: C.cabinCcqDays, cost: C.cabinCcqCost } : { days: C.cabinDays, cost: C.cabinCost };
}

const groupOf = (c: CrewMember): Group => (isPilot(c.role) ? 'pilot' : 'cabin');
const courseFor = (c: CrewMember, family: RatingFamily): Course => (ccqKeeps(c, family) ? 'ccq' : 'full');

/** Base-local start of the day containing t (the training centre is at home base). */
function localDay(g: GameState, t: Minute): Minute {
  const off = offsetAt(g.company.homeBase, t);
  return Math.floor((t + off) / DAY) * DAY - off;
}

/** Earliest first-class start: the base-local day BAL.conv.leadDays ahead. */
export const conversionEarliest = (g: GameState): Minute => localDay(g, g.now + BAL.conv.leadDays * DAY + DAY - 1);

const classes = (g: GameState): TrainingClass[] => Object.values(g.classes ?? {});

/** Planned and running classes by start. Pure. */
export function conversionClasses(g: GameState): TrainingClass[] {
  return classes(g).filter((k) => k.status === 'planned' || k.status === 'running').sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

/** The planned or running class of a crew member. Pure. */
export function classOf(g: GameState, crewId: string): TrainingClass | null {
  for (const k of conversionClasses(g)) if (k.crewIds.includes(crewId)) return k;
  return null;
}

/**
 * v0.23.1 the types a cabin crew member at three types may give up for a course onto `family` (Remove rating's rule:
 * any type they hold; a CCQ course keeps the type it builds on). Empty for pilots and anyone under three types. Pure.
 */
export function dropChoices(c: Pick<CrewMember, 'role' | 'ratings'>, family: RatingFamily): RatingFamily[] {
  if (isPilot(c.role) || c.ratings.length < 3 || c.ratings.includes(family)) return [];
  const keep = ccqKeeps(c, family);
  return c.ratings.filter((f) => f !== keep);
}

/** Aircraft of a family that fly for us today (not stored, not on their way) and a year on (sales and leases ending, deliveries). */
function fleetTrend(g: GameState, family: RatingFamily): { now: number; later: number } {
  const until = g.now + 365 * DAY;
  let now = 0;
  let later = 0;
  for (const a of Object.values(g.fleet)) {
    if (typeOf(a.typeId).family !== family || a.status === 'stored') continue;
    const coming = a.status === 'delivering';
    if (!coming) now++;
    const goes = a.sale ? a.sale.closes : a.ownership.kind === 'dryLeaseIn' ? a.ownership.leaseEnd : Infinity;
    if (goes > until) later++;
  }
  return { now, later };
}

/**
 * v0.23.1 the type a cabin crew member at three types gives up by default (the player may pick another): one with no
 * aircraft, else one being phased out (fewer aircraft a year on), else the one they fly least (duties in the last four
 * weeks and rostered ahead), then one not growing (an aircraft on its way), then the one with fewer aircraft a year on,
 * then the first held. Was: no aircraft, else the first type held (often the one they fly every day, so the planner
 * left them out: its fleet needed them). Pure.
 */
export function dropDefaultFor(g: GameState, c: CrewMember, family: RatingFamily): RatingFamily | undefined {
  const choices = dropChoices(c, family);
  if (!choices.length) return undefined;
  const flown = new Map<RatingFamily, number>();
  for (const d of rosterOf(g, c.id, g.now - 28 * DAY, Infinity)) {
    const p = g.pairings[d.pairingId];
    if (!p) continue;
    const f = typeOf(typeIdOf(g, p)).family;
    flown.set(f, (flown.get(f) ?? 0) + 1);
  }
  const rank = (f: RatingFamily): number[] => {
    const t = fleetTrend(g, f);
    return [t.now + t.later > 0 ? 1 : 0, t.later < t.now ? 0 : 1, flown.get(f) ?? 0, t.later > t.now ? 1 : 0, t.later, c.ratings.indexOf(f)];
  };
  const ranked = choices.map((f) => ({ f, r: rank(f) }));
  ranked.sort((a, b) => {
    for (let i = 0; i < a.r.length; i++) if (a.r[i] !== b.r[i]) return a.r[i] - b.r[i];
    return 0;
  });
  return ranked[0].f;
}

/** Ratings after the course (pilots: one type unless common type; cabin: up to 3, `drop` given up at 3). */
function after(c: CrewMember, family: RatingFamily, course: Course, drop: RatingFamily | undefined): RatingFamily[] {
  if (isPilot(c.role)) {
    const lost = ratingsLost(c, { group: 'pilot', course, family });
    return [...c.ratings.filter((f) => !lost.includes(f)), family];
  }
  const kept = c.ratings.length >= 3 && drop ? c.ratings.filter((f) => f !== drop) : [...c.ratings];
  return [...kept, family];
}

const ROLE_PL: Record<Role, string> = { CPT: 'captains', FO: 'first officers', PUR: 'pursers', CC: 'cabin crew' };

/** Splits a pool into ceil(n/max) balanced classes, dealt round-robin from the given order. */
function deal<T>(xs: T[], max: number): T[][] {
  const k = Math.ceil(xs.length / max);
  const out: T[][] = Array.from({ length: k }, () => []);
  xs.forEach((x, i) => out[i % k].push(x));
  return out;
}

/** Pilots ordered CPT/FO alternately (simulator pairs), cabin seniors first. */
function ordered(g: GameState, ids: string[], group: Group): string[] {
  const by = (r: Role[]) => ids.filter((id) => r.includes(g.crew[id].role));
  if (group === 'cabin') return [...by(['PUR']), ...by(['CC'])];
  const cpt = by(['CPT']);
  const fo = by(['FO']);
  const out: string[] = [];
  for (let i = 0; i < Math.max(cpt.length, fo.length); i++) {
    if (i < cpt.length) out.push(cpt[i]);
    if (i < fo.length) out.push(fo[i]);
  }
  return out;
}

/** Earliest start ≥ t for a pilot class: at least pilotStaggerDays from every other pilot class start. */
function pilotSlot(t: Minute, starts: Minute[]): Minute {
  const gap = BAL.conv.pilotStaggerDays * DAY;
  for (let n = 0; n < 200; n++) {
    const clash = starts.filter((s) => Math.abs(t - s) < gap).sort((a, b) => b - a)[0];
    if (clash === undefined) return t;
    t = clash + gap;
  }
  return t;
}

/** Earliest start ≥ t for a cabin class: fewer than cabinParallel cabin classes in its days. */
function cabinSlot(t: Minute, len: number, busy: [Minute, Minute][]): Minute {
  const cands = [t, ...busy.map((b) => b[1]).filter((e) => e > t)].sort((a, b) => a - b);
  for (const c of cands) if (busy.filter(([a, b]) => a < c + len && b > c).length < BAL.conv.cabinParallel) return c;
  return cands[cands.length - 1];
}

/**
 * v0.18.3 the day a class would really start when asked for `t` (Convert proposals): base-local midnight, at least
 * conversionEarliest, pilot classes pilotStaggerDays apart from booked ones and from `extra` starts, at most
 * cabinParallel cabin classes at a time. The same rules as conversionPlan. Pure.
 */
export function classStartFor(g: GameState, group: Group, t: Minute, len: number, extra: Minute[] = []): Minute {
  const booked = conversionClasses(g);
  const start = localDay(g, Math.max(conversionEarliest(g), t) + 6 * 60);
  if (group === 'pilot') return localDay(g, pilotSlot(start, [...booked.filter((k) => k.group === 'pilot').map((k) => k.start), ...extra]) + 6 * 60);
  const busy: [Minute, Minute][] = [...booked.filter((k) => k.group === 'cabin').map((k) => [k.start, k.end] as [Minute, Minute]), ...extra.map((e) => [e, e + len] as [Minute, Minute])];
  return localDay(g, cabinSlot(start, len, busy) + 6 * 60);
}

/** Why a crew member can't join (null: eligible). */
function skipWhy(g: GameState, c: CrewMember | undefined, family: RatingFamily, start: Minute): string | null {
  if (!c) return 'Not found';
  if (c.notice) return 'Resigned (on notice)';
  if (c.ratings.includes(family)) return `Already rated on the ${familyLabel(family)}`;
  const k = classOf(g, c.id);
  if (k) return `Already booked on ${k.no}`;
  if (g.training.some((x) => x.crewId === c.id)) return 'In training';
  if (c.status === 'joining') {
    const h = g.hires.find((x) => x.crewId === c.id);
    const joins = h?.ready ?? c.blocks?.find((b) => b.why === 'joining')?.to ?? c.hired;
    if (joins > start) return `Joins ${fmtDayAt(g.company.homeBase, joins)}, after the start`;
  }
  return null;
}

interface Pool {
  group: Group;
  course: Course;
  ids: string[];
}

const usd = (v: number) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1000)}K`);
/** Class dates on the home-base calendar (classes run base-local midnight to midnight). */
const span = (g: GameState, a: Minute, b: Minute) => `${joinDays(fmtDayAt(g.company.homeBase, a), fmtDayAt(g.company.homeBase, b - 1))}`;

/** Plan a conversion without booking it: classes, dates, cost, skipped crew and fleet-short warnings. Pure. */
export function conversionPlan(g: GameState, r: ConversionRequest, opts?: { quick?: true }): ConversionPlan {
  const earliest = conversionEarliest(g);
  const start = localDay(g, Math.max(earliest, r.start) + 6 * 60);
  const skipped: ConversionPlan['skipped'] = [];
  const warnings: ConversionPlan['warnings'] = [];
  const ratingsAfter: Record<string, RatingFamily[]> = {};
  const dropDefault: Record<string, RatingFamily> = {};
  const pools: Pool[] = [
    { group: 'pilot', course: 'full', ids: [] }, { group: 'pilot', course: 'ccq', ids: [] },
    { group: 'cabin', course: 'full', ids: [] }, { group: 'cabin', course: 'ccq', ids: [] },
  ];
  const seen = new Set<string>();
  for (const id of r.crewIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const c = g.crew[id];
    const why = skipWhy(g, c, r.family, start);
    if (why) {
      skipped.push({ crewId: id, why });
      continue;
    }
    const group = groupOf(c);
    const course = courseFor(c, r.family);
    let drop: RatingFamily | undefined;
    if (group === 'cabin' && c.ratings.length >= 3) {
      dropDefault[id] = dropDefaultFor(g, c, r.family) ?? c.ratings[0];
      const want = r.drop?.[id];
      drop = want && dropChoices(c, r.family).includes(want) ? want : dropDefault[id];
    }
    ratingsAfter[id] = after(c, r.family, course, drop);
    pools.find((p) => p.group === group && p.course === course)!.ids.push(id);
  }
  // Classes: balanced, staggered through one training centre (existing classes count).
  const booked = conversionClasses(g);
  const pilotStarts = booked.filter((k) => k.group === 'pilot').map((k) => k.start);
  const cabinBusy: [Minute, Minute][] = booked.filter((k) => k.group === 'cabin').map((k) => [k.start, k.end]);
  const seq = new Map<Group, number>();
  const nextNo = (group: Group) => {
    const n = (seq.get(group) ?? classes(g).filter((k) => k.family === r.family && k.group === group).length) + 1;
    seq.set(group, n);
    return `${familyLabel(r.family)}-${group === 'pilot' ? 'P' : 'C'}${n}`;
  };
  const out: ConversionClassPlan[] = [];
  for (const pool of pools) {
    if (!pool.ids.length) continue;
    const { days, cost } = courseOf(pool.group, pool.course, r.family);
    const len = days * DAY;
    for (const members of deal(ordered(g, pool.ids, pool.group), BAL.conv.classMax)) {
      let t = start;
      if (pool.group === 'pilot') {
        t = localDay(g, pilotSlot(t, pilotStarts) + 6 * 60);
        pilotStarts.push(t);
      } else {
        t = localDay(g, cabinSlot(t, len, cabinBusy) + 6 * 60);
        cabinBusy.push([t, t + len]);
      }
      const end = t + len;
      const phases = PHASES[`${pool.group}:${pool.course}`].map(([label, a, b]) => ({ label, from: t + (a - 1) * DAY, to: t + b * DAY }));
      out.push({ no: nextNo(pool.group), group: pool.group, course: pool.course, start: t, end, crewIds: members, costPerHead: cost, cost: cost * members.length, phases });
    }
  }
  const total = out.reduce((s, k) => s + k.cost, 0);
  // Warnings, red first.
  const tooFar = start > g.now + BAL.conv.maxAheadDays * DAY;
  if (tooFar) warnings.push({ level: 'bad', text: `Classes can be booked at most ${BAL.conv.maxAheadDays} days ahead` });
  if (total > g.company.cash) warnings.push({ level: 'bad', text: `Costs ${usd(total)}, more than the cash on hand (${usd(g.company.cash)})` });
  // v0.24 no course for a type with no OM-B, MEL or training programme of ours (leasing/aoc.ts crewTypeBlock).
  const aocWhy = crewTypeBlock(g, r.family);
  if (aocWhy && out.length) warnings.push({ level: 'bad', text: aocWhy });
  const inFleet = Object.values(g.fleet).some((a) => typeOf(a.typeId).family === r.family);
  if (!inFleet && out.length) warnings.push({ level: 'warn', text: `No ${familyLabel(r.family)} in the fleet or on order` });
  const included = out.flatMap((k) => k.crewIds);
  // `quick`: the classes, who is skipped and the drops alone (booking reads only whether it can go ahead and its first
  // red warning, which come before these).
  for (const l of opts?.quick ? [] : staffing(g)) {
    const during = included.filter((id) => g.crew[id].role === l.role && g.crew[id].ratings.includes(l.family)).length;
    if (during) {
      const have = l.have - during;
      if (have < l.need) warnings.push({ level: have < l.need * 0.8 ? 'bad' : 'warn', text: `${familyLabel(l.family)} ${ROLE_PL[l.role]} during the course: ${have} of ${l.need} needed` });
    }
    const lost = included.filter((id) => g.crew[id].role === l.role && g.crew[id].ratings.includes(l.family) && !ratingsAfter[id].includes(l.family)).length;
    // v0.30.4 the player took 5 of the 6 captains flying the 777 for an A330 class: the hires on the way hid it (the
    // counts above include crew not joined yet). Said in numbers: who flies it today, who joins and when.
    if (lost) {
      const today = Object.values(g.crew).filter((c) => c.role === l.role && c.ratings.includes(l.family) && !c.notice && c.status !== 'joining' && !conversionClasses(g).some((k) => k.crewIds.includes(c.id))).length;
      if (lost * 2 >= today) {
        const joins = Object.values(g.crew).filter((c) => c.role === l.role && c.ratings.includes(l.family) && c.status === 'joining');
        const last = Math.max(0, ...joins.map((c) => c.blocks?.find((b) => b.why === 'joining')?.to ?? 0));
        warnings.push({ level: 'warn', text: `Takes ${lost} of the ${today} ${familyLabel(l.family)} ${ROLE_PL[l.role]} flying today${joins.length ? `. ${joins.length} more join by ${fmtDayAt(g.company.homeBase, last)}` : ''}` });
      }
    }
    if (lost) {
      const have = l.have - lost;
      if (have < l.need) warnings.push({ level: have < l.need * 0.8 ? 'bad' : 'warn', text: `After the course: ${familyLabel(l.family)} ${ROLE_PL[l.role]} ${have} of ${l.need}` });
    }
  }
  let dutiesAffected = 0;
  if (!opts?.quick) for (const k of out) for (const id of k.crewIds) dutiesAffected += rosterOf(g, id, k.start, k.end).filter((d) => !d.done).length;
  if (dutiesAffected) warnings.push({ level: 'warn', text: `${dutiesAffected} rostered dut${dutiesAffected === 1 ? 'y loses' : 'ies lose'} crew. The auto-roster finds new crew for ${dutiesAffected === 1 ? 'it' : 'them'}` });
  warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
  const ok = out.length > 0 && total <= g.company.cash && !tooFar && !aocWhy;
  return { ok, classes: out, cost: total, skipped, warnings, dutiesAffected, ratingsAfter, dropDefault, earliest };
}

/**
 * Books the conversion: classes with their members (training blocks, TrainingItems, 'training.done' events),
 * the cost once to 'training', and their rostered work in the class dates back to the auto-roster.
 */
export function startConversion(g: GameState, r: ConversionRequest): ActionResult<{ classIds: string[] }> {
  // v0.15 a scenario without courses.
  const lk = lockOf(g, 'training');
  if (lk) return { ok: false, error: lk };
  if (!ACMI_TYPES_LIST.some((t) => t.family === r.family)) return { ok: false, error: 'Unknown type family' };
  const plan = conversionPlan(g, r, { quick: true });
  if (!plan.classes.length) {
    const s = plan.skipped[0];
    const c = s ? g.crew[s.crewId] : undefined;
    return { ok: false, error: s ? `${c ? `${crewName(c)}: ` : ''}${s.why}` : 'Nobody to convert' };
  }
  if (!plan.ok) return { ok: false, error: plan.warnings.find((w) => w.level === 'bad')?.text ?? 'This conversion can’t be booked' };
  g.classes ??= {};
  const ids: string[] = [];
  for (const k of plan.classes) {
    // v0.30.4 the player: "Why are there two cabin crew classes on the A380 on the same dates? Shouldn't it be one?" A
    // second booking onto the same course and days joins the class not started yet, while it has room.
    const into: TrainingClass | undefined = Object.values(g.classes).find((x) => x.status === 'planned' && x.family === r.family && x.group === k.group && x.course === k.course && x.start === k.start && x.end === k.end && x.costPerHead === k.costPerHead && x.crewIds.length + k.crewIds.length <= BAL.conv.classMax);
    const id = into?.id ?? nextId(g, 'tc');
    const cls: TrainingClass = into ?? {
      id, no: k.no, family: r.family, group: k.group, course: k.course, start: k.start, end: k.end, crewIds: [], costPerHead: k.costPerHead, status: 'planned',
    };
    if (into) k.no = into.no;
    cls.crewIds.push(...k.crewIds);
    for (const cid of k.crewIds) {
      const c = g.crew[cid];
      if (k.group === 'cabin' && c.ratings.length >= 3) {
        const gone = c.ratings.find((f) => !plan.ratingsAfter[cid].includes(f));
        if (gone) (cls.drop ??= {})[cid] = gone;
      }
      const item: TrainingItem = { id: nextId(g, 't'), crewId: cid, kind: k.course === 'full' ? 'typeRating' : 'conversion', family: r.family, start: k.start, end: k.end, cost: k.costPerHead, classId: id };
      g.training.push(item);
      schedule(g, k.end, 'training.done', item.id);
      c.blocks = [...(c.blocks ?? []), { from: k.start, to: k.end, why: 'training' }];
      dropStandby(g, c, k.start, k.end);
    }
    g.classes[id] = cls;
    if (!ids.includes(id)) ids.push(id);
  }
  post(g, 'training', -plan.cost);
  // Their work from the day before the class to its end goes back to the auto-roster (anyone away comes home
  // first); only the class itself stays blocked.
  for (const k of plan.classes) {
    for (const cid of k.crewIds) {
      removeCrew(g, cid, k.start - DAY, k.end);
      const c = g.crew[cid];
      if (c.blocks) c.blocks = c.blocks.filter((b) => !(b.why === 'leave' && b.from === k.start - DAY && b.to === k.end));
      // v0.23.1 a type given up at the end of the course: their trips on it after the class go back to the roster now
      // (they are not rostered on it again: roster.ts droppingAt), as any other duty in the way of the class.
      const gone = k.group === 'cabin' ? c.ratings.find((f) => !plan.ratingsAfter[cid].includes(f)) : undefined;
      if (gone) releaseTrips(g, cid, gone, k.start - DAY, `Gives up the ${familyLabel(gone)} on ${fmtDayAt(g.company.homeBase, k.end - 1)}`);
    }
  }
  touchCrew(g);
  const label = familyLabel(r.family);
  const pil = plan.classes.filter((k) => k.group === 'pilot');
  const cab = plan.classes.filter((k) => k.group === 'cabin');
  const part = (ks: ConversionClassPlan[], who: string) => {
    if (!ks.length) return '';
    const same = ks.every((k) => k.start === ks[0].start && k.end === ks[0].end);
    const list = ks.map((k) => `${k.no} (${k.crewIds.length})${same ? '' : ` ${span(g, k.start, k.end)}`}`);
    const joined = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0];
    return `${who} ${joined}${same ? ` ${span(g, ks[0].start, ks[0].end)}` : ''}.`;
  };
  const n = plan.classes.length;
  pushMessage(g, {
    tone: 'info', cat: 'crew', title: `Conversion ${label} booked: ${n} class${n > 1 ? 'es' : ''}`,
    body: `${[part(pil, 'Pilots'), part(cab, 'Cabin')].filter(Boolean).join(' ')} ${usd(plan.cost)} charged. Their rostered work in those dates goes back to the auto-roster.`,
    ref: { kind: 'crew', id: plan.classes[0].crewIds[0] },
  });
  return { ok: true, msg: `Conversion ${label} booked: ${n} class${n > 1 ? 'es' : ''} · ${usd(plan.cost)}`, data: { classIds: ids } };
}

/** Refund share for leaving a class now: 100% more than refundFull days before it starts, 50% after, 0 once running. */
export function refundShare(g: GameState, k: TrainingClass): number {
  if (k.status !== 'planned' || k.start <= g.now) return 0;
  return k.start - g.now > BAL.conv.refundFull * DAY ? 1 : 0.5;
}

/** Takes one member out of a class: their course, training block and the class seat. */
function dropMember(g: GameState, k: TrainingClass, crewId: string): void {
  g.training = g.training.filter((x) => !(x.classId === k.id && x.crewId === crewId));
  k.crewIds = k.crewIds.filter((x) => x !== crewId);
  if (k.drop) delete k.drop[crewId];
  const c = g.crew[crewId];
  if (!c) return;
  if (c.blocks) {
    // v0.9 the days already spent in training stay on record (the month's days-off count reads them, pro rata).
    c.blocks = c.blocks.flatMap((b) => (b.why === 'training' && b.from === k.start && b.to === k.end ? (b.from < g.now ? [{ ...b, to: Math.min(b.to, g.now) }] : []) : [b]));
    if (!c.blocks.length) delete c.blocks;
  }
  if (c.status === 'training') c.status = c.restUntil > g.now ? 'resting' : 'available';
}

/** Cancels a whole class or one member of it, refunding 100/50/0% of the course fees (BAL.conv.refundFull). */
export function cancelConversion(g: GameState, classId: string, crewId?: string): ActionResult<{ refund: number }> {
  const k = g.classes?.[classId];
  if (!k || (k.status !== 'planned' && k.status !== 'running')) return { ok: false, error: 'Class not found' };
  if (crewId && !k.crewIds.includes(crewId)) return { ok: false, error: 'Not in this class' };
  const who = crewId ? [crewId] : [...k.crewIds];
  const share = refundShare(g, k);
  const refund = Math.round(k.costPerHead * who.length * share);
  for (const id of who) dropMember(g, k, id);
  if (!k.crewIds.length) k.status = 'cancelled';
  if (refund) post(g, 'training', refund);
  touchCrew(g);
  const c = crewId ? g.crew[crewId] : undefined;
  const what = crewId ? `${c ? crewName(c) : 'Crew member'} taken off ${k.no}` : `${k.no} cancelled`;
  pushMessage(g, {
    tone: 'info', cat: 'crew', title: `${what}${refund ? ` · ${usd(refund)} refunded` : ''}`,
    body: refund ? `${Math.round(share * 100)}% of the course fees refunded. They go back on the roster.` : 'No refund once the class is under way. They go back on the roster.',
    ref: crewId ? { kind: 'crew', id: crewId } : undefined,
  });
  return { ok: true, msg: `${what}${refund ? ` · ${usd(refund)} refunded` : ''}`, data: { refund } };
}

/** Daily: classes whose start came begin (members' status follows their training blocks). */
export function dailyClasses(g: GameState): void {
  for (const k of Object.values(g.classes ?? {})) {
    if (k.status !== 'planned' || k.start > g.now) continue;
    k.status = 'running';
    for (const id of k.crewIds) {
      const c = g.crew[id];
      if (c && c.status !== 'onDuty') c.status = 'training';
    }
  }
}

/**
 * A class member's course is done ('training.done' with a classId): new ratings (pilots: one type unless common
 * type; cabin: up to 3), salary, pilot bond, morale +career. The class message comes once, when its last member
 * completes. True when handled here.
 */
export function onClassItemDone(g: GameState, item: TrainingItem): boolean {
  const k = item.classId ? g.classes?.[item.classId] : undefined;
  if (!k) return false;
  const c = g.crew[item.crewId];
  const old = c ? [...c.ratings] : [];
  if (c && k.crewIds.includes(c.id)) {
    if (k.group === 'pilot') {
      // v0.12.1 a common-type partner stays (a full A320 → A330 course booked before the CCQ keeps the A320 too).
      const lost = ratingsLost(c, k);
      c.ratings = [...new Set([...c.ratings.filter((f) => !lost.includes(f)), k.family])];
      if (k.course === 'full') c.bondUntil = k.end + Math.round(BAL.conv.bondMonths * 30.44) * DAY;
    } else {
      const drop = k.drop?.[c.id];
      if (c.ratings.length >= 3) {
        const gone = drop ?? c.ratings[0];
        // v0.23.1 any trip on it still on their roster (put there by hand since the booking) goes to others.
        releaseTrips(g, c.id, gone, g.now, `No longer rated on the ${familyLabel(gone)}`);
        c.ratings = c.ratings.filter((f) => f !== gone);
      }
      if (!c.ratings.includes(k.family)) c.ratings.push(k.family);
    }
    // v0.12.1 the pay of the best-paid type held (a 767 in the fleet pays the B757/767 family widebody rates).
    c.salary = crewPay(g, c);
    // The course's skill test (cabin crew: its safety part): the recurrent checks are current again.
    renewOnCourse(g, c);
    if (c.blocks) {
      // v0.9 the days already spent in training stay on record (the month's days-off count reads them, pro rata).
      c.blocks = c.blocks.flatMap((b) => (b.why === 'training' && b.from === k.start && b.to === k.end ? (b.from < g.now ? [{ ...b, to: Math.min(b.to, g.now) }] : []) : [b]));
      if (!c.blocks.length) delete c.blocks;
    }
    if (c.status === 'training') c.status = c.restUntil > g.now ? 'resting' : 'available';
    moraleShock(g, c, 'career', BAL.morale.career);
  }
  if (!g.training.some((x) => x.classId === k.id) && k.status !== 'done') {
    k.status = 'done';
    g.stats.conversions = (g.stats.conversions ?? 0) + 1;
    const label = familyLabel(k.family);
    const n = k.crewIds.length;
    const kept = old.filter((f) => f !== k.family).map(familyLabel);
    // v0.12.1 a full course onto a common type of the old one (booked before the CCQ) keeps it as well.
    const still = c ? old.filter((f) => f !== k.family && c.ratings.includes(f)).map(familyLabel) : [];
    const body = k.group === 'pilot'
      ? k.course === 'ccq' ? `Cross crew qualification: they keep the ${kept.join(', ') || 'old type'} and fly both.`
        : still.length ? `They keep the ${still.join(', ')} as well and fly both.` : `Their ${kept.join(', ') || 'old'} rating is no longer current.`
      : kept.length ? `They keep the ${kept.join(', ')} as well (cabin crew hold up to 3 types).` : `The ${label} is now their only type.`;
    pushMessage(g, {
      tone: 'good', cat: 'crew', title: `${k.no} finished: ${n} ${k.group === 'pilot' ? `pilot${n > 1 ? 's' : ''} now fly the ${label}` : `cabin crew now hold the ${label}`}`,
      body, ref: c ? { kind: 'crew', id: c.id } : undefined,
    });
  }
  touchCrew(g);
  return true;
}

/** The class behind a training block (crew calendar): its label 'Conversion A330' and detail with the phase. Pure. */
export function classBlockText(g: GameState, crewId: string, from: Minute, to: Minute): { label: string; detail: string } | null {
  const k = Object.values(g.classes ?? {}).find((x) => x.crewIds.includes(crewId) && x.start < to && x.end > from && x.status !== 'cancelled');
  if (!k) return null;
  const phases = PHASES[`${k.group}:${k.course}`];
  const t = Math.min(Math.max(g.now, k.start), k.end - 1);
  const ph = phases.find(([, a, b]) => t >= k.start + (a - 1) * DAY && t < k.start + b * DAY) ?? phases[0];
  const line = k.group === 'pilot' && k.course === 'full' ? '\nLine training is flown under supervision; the trainee is not rostered.' : '';
  return { label: `Conversion ${familyLabel(k.family)}`, detail: `Class ${k.no} · ${ph[0]} d${ph[1]}–${ph[2]} · ends ${fmtDateAt(g.company.homeBase, k.end - 1)}${line}` };
}

/**
 * v0.12.1 load repair: pilots who gave up a rating on a full course onto a type that is now its common type (an
 * A320 → A330 conversion before the CCQ) get it back: the CCQ keeps both. The old type is read from the class's
 * finish message, else from the fleet when it is the only other family the pilot could have come from. Nothing is
 * charged; one Inbox message. Courses still running keep their dates (ratingsLost keeps the old type at the end).
 * Idempotent. Returns the pilots repaired.
 */
export function restoreCcqRatings(g: GameState): string[] {
  const fleet = new Set(Object.values(g.fleet).map((a) => typeOf(a.typeId).family));
  const fixed: string[] = [];
  const back = new Map<RatingFamily, number>();
  for (const k of Object.values(g.classes ?? {})) {
    if (k.group !== 'pilot' || k.course !== 'full' || k.status !== 'done') continue;
    const partners = ccqPartners(k.family);
    if (!partners.length) continue;
    // 'A330-P1 finished: …' / 'Their A320 rating is no longer current.' (the message kept, when not pruned).
    const said = g.messages.find((m) => m.title.startsWith(`${k.no} finished`) && / rating is no longer current/.test(m.body));
    const named = said ? partners.filter((p) => new RegExp(`Their (.*, )?${familyLabel(p).replace('/', '\\/')}(,.*)? rating`).test(said.body)) : [];
    const others = [...fleet].filter((f) => f !== k.family);
    const inferred = !said && others.length === 1 && partners.includes(others[0]) ? [others[0]] : [];
    const old = named.length ? named : inferred;
    if (!old.length) continue;
    for (const id of k.crewIds) {
      const c = g.crew[id];
      if (!c || !isPilot(c.role) || !c.ratings.includes(k.family)) continue;
      const add = old.filter((f) => !c.ratings.includes(f));
      if (!add.length) continue;
      c.ratings = [...add, ...c.ratings];
      c.salary = crewPay(g, c);
      fixed.push(c.id);
      for (const f of add) back.set(f, (back.get(f) ?? 0) + 1);
    }
  }
  if (fixed.length) {
    const what = [...back].map(([f]) => familyLabel(f)).join(' and ');
    pushMessage(g, {
      tone: 'good', cat: 'crew', title: `${fixed.length} pilot${fixed.length > 1 ? 's' : ''} get their ${what} rating back`,
      body: `Airbus cross crew qualification (CCQ): a pilot converting between the A320 and the A330 keeps both ratings and flies both. Nothing to pay.`,
      ref: { kind: 'crew', id: fixed[0] },
    });
    touchCrew(g);
  }
  return fixed;
}
