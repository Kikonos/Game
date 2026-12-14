// Careers round: a ladder people climb. Every crew member has a seniority number in their group (pilots, cabin) by
// hire date (ties by id): derived, never stored. Upgrades (FO to captain, cabin crew to purser) go by seniority among
// the eligible: hours, a record grade above D, no final warning, no conversion bond, no retry date after a failed
// check. The game proposes, the player can swap people; skipping a more senior eligible person costs them career
// morale. The command course runs in phases (ground school, simulator, line training, final check) inside its 42
// days; the final check is passed with a chance from the record score, rolled with the game RNG. A fail: back to FO,
// a new try after six months. An eligible FO who waits a long time with no upgrade in their family slowly loses career
// morale and is a little more likely to resign (morale.ts careerHook). The numbers are in BAL.career.
//
// API (read APIs pure):
// - seniorityList(g, group) → ids in seniority order; seniorityOf(g, id) → { n, of } | null.
// - upgradeCheck(g, c) → why a person cannot move up now (ok, key, why).
// - passChance(score) / passChanceOf(g, id); upgradePhases(item) → the command course phases with dates.
// - upgradeFamilies(g, group), upgradeProposal(g, req), bookUpgrades(g, req).
// - careerWait(g, c) / careerPull(g, c): the wait for command and its daily morale and resignation pull.
// - onUpgradeCheck(g, item, c) (hr.ts onTrainingDone): the final check of a phased command course.

import type { RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { pushMessage } from '../core/messages';
import { isPilot } from '../core/perf';
import { chance } from '../core/rng';
import { DAY, dayStart, fmtDate } from '../core/time';
import type { ActionResult, CrewMember, GameState, Minute, Role, TrainingItem } from '../core/types';
import { clamp } from '../core/util';
import { classOf, familyLabel } from './conversion';
import { courseWindow, type CourseWindow } from './courseStart';
import { crewName, payFor } from './generate';
import { hireQuote, staffingAssign, trainCrew, type StaffingLine } from './hr';
import { moraleShock } from './morale';
import { gradeOf, recordOf, warningOf, type Grade } from './record';

export type CareerGroup = 'pilot' | 'cabin';
export const groupOf = (r: Role): CareerGroup => (isPilot(r) ? 'pilot' : 'cabin');
/** The rank that moves up in a group, and the rank it moves to. */
export const UP_FROM: Record<CareerGroup, Role> = { pilot: 'FO', cabin: 'CC' };
export const UP_TO: Record<CareerGroup, Role> = { pilot: 'CPT', cabin: 'PUR' };

const C = () => BAL.career;
const MONTH = 30.44 * DAY;
/** Most people in one upgrade booking. */
export const UPGRADE_MAX = 30;

// ---------- seniority ----------

/** Earlier hire first; the same day by id (ids grow with the game: shorter first, then by text). */
function bySeniority(a: CrewMember, b: CrewMember): number {
  return a.hired - b.hired || a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Everyone in the group, most senior first (crew still joining last, by their join date). Pure. */
export function seniorityList(g: GameState, group: CareerGroup): string[] {
  return Object.values(g.crew).filter((c) => groupOf(c.role) === group).sort(bySeniority).map((c) => c.id);
}

/** Seniority numbers of both groups (1 = most senior). Pure. */
export function seniorityMap(g: GameState): Map<string, number> {
  const out = new Map<string, number>();
  for (const grp of ['pilot', 'cabin'] as CareerGroup[]) seniorityList(g, grp).forEach((id, i) => out.set(id, i + 1));
  return out;
}

/** A crew member's seniority number in their group and the group's size. Pure. */
export function seniorityOf(g: GameState, id: string): { n: number; of: number } | null {
  const c = g.crew[id];
  if (!c) return null;
  const list = seniorityList(g, groupOf(c.role));
  return { n: list.indexOf(id) + 1, of: list.length };
}

// ---------- eligibility ----------

export type UpgradeBlock = 'rank' | 'hours' | 'grade' | 'warning' | 'retry' | 'bond' | 'notice' | 'joining' | 'course' | 'busy';

export interface UpgradeCheck {
  ok: boolean;
  /** Why not (absent when ok). `busy`: eligible, just not free to start now (sick, in another class). */
  key?: UpgradeBlock;
  why: string;
  grade: Grade;
  score: number;
}

/** Hours needed to move up: the command minimum for first officers, the purser minimum for cabin crew. */
export const minHoursFor = (r: Role): number => (r === 'FO' ? BAL.commandUpgrade.minHours : C().purserMinHours);

/** In a command or purser course now. */
export const inUpgradeCourse = (g: GameState, id: string): TrainingItem | undefined =>
  g.training.find((t) => t.crewId === id && (t.kind === 'command' || t.kind === 'sccm') && t.end > g.now);

/** Can this person move up now, and if not why (the first reason). Pure. */
export function upgradeCheck(g: GameState, c: CrewMember): UpgradeCheck {
  const r = recordOf(g, c.id);
  const base = { grade: r.grade, score: r.score };
  const no = (key: UpgradeBlock, why: string): UpgradeCheck => ({ ok: false, key, why, ...base });
  if (c.role !== 'FO' && c.role !== 'CC') return no('rank', c.role === 'CPT' ? 'Already a captain' : 'Already a purser');
  if (c.notice) return no('notice', 'Leaving');
  if (c.status === 'joining') return no('joining', 'Not joined yet');
  if (inUpgradeCourse(g, c.id)) return no('course', 'In the course');
  const min = minHoursFor(c.role);
  if (c.totalHours < min) return no('hours', `${Math.round(min - c.totalHours).toLocaleString('en-US')} h to go`);
  if (r.grade === 'D') return no('grade', 'Grade D');
  if (warningOf(c, g.now).level === 3) return no('warning', 'Final warning');
  if (c.upgradeRetry !== undefined && c.upgradeRetry > g.now) return no('retry', `Retry from ${fmtDate(c.upgradeRetry)}`);
  if (c.role === 'FO' && c.bondUntil !== undefined && c.bondUntil > g.now) return no('bond', `Bonded to ${fmtDate(c.bondUntil)}`);
  if (c.status === 'sick' || c.status === 'training' || classOf(g, c.id) || g.training.some((t) => t.crewId === c.id && t.end > g.now)) {
    return no('busy', c.status === 'sick' ? 'Off sick' : 'In training');
  }
  return { ok: true, why: '', ...base };
}

/** Eligible on the rules (busy now still counts: they could go once free). */
export const eligibleOnRules = (x: UpgradeCheck) => x.ok || x.key === 'busy';

// ---------- the command course ----------

/** The pass chance at the final check from a record score (0–100): 70 % at C, 95 % at A, held within [min, max]. Pure. */
export function passChance(score: number): number {
  const P = C().pass;
  const G = BAL.records.grades;
  return clamp(P.atC + ((score - G.C) / (G.A - G.C)) * (P.atA - P.atC), P.min, P.max);
}

/** A person's pass chance now (cabin crew: the purser course always passes). Pure. */
export function passChanceOf(g: GameState, id: string): number {
  const c = g.crew[id];
  if (!c || !isPilot(c.role)) return 1;
  return passChance(recordOf(g, id).score);
}

export interface CoursePhase { key: string; label: string; from: Minute; to: Minute }

/** The phases of a command course from its start (scaled to its length when that differs from the phases' sum). Pure. */
export function upgradePhases(start: Minute, end: Minute = dayStart(start) + BAL.commandUpgrade.days * DAY): CoursePhase[] {
  const ph = C().phases;
  const total = ph.reduce((s, p) => s + p[2], 0);
  let t = start;
  return ph.map(([key, label, days], i) => {
    const to = i === ph.length - 1 ? end : t + Math.round(((end - start) * days) / total);
    const out = { key, label, from: t, to };
    t = to;
    return out;
  });
}

/** The phase a course is in now (null before or after it). Pure. */
export function phaseNow(g: GameState, item: TrainingItem): CoursePhase | null {
  if (item.kind !== 'command' || !item.check) return null;
  return upgradePhases(item.start, item.end).find((p) => g.now >= p.from && g.now < p.to) ?? null;
}

/**
 * The final check of a phased command course ('training.done' of a command item with `check`). Rolled with the game
 * RNG from the record score. A pass: captain. A fail: still a first officer, a new try after BAL.career.retryMonths, a
 * small morale cost and one Inbox note. Returns true on a pass.
 */
export function onUpgradeCheck(g: GameState, item: TrainingItem, c: CrewMember): boolean {
  const p = passChance(recordOf(g, c.id).score);
  if (chance(g, p)) return true;
  c.upgradeRetry = g.now + Math.round(C().retryMonths * MONTH);
  moraleShock(g, c, 'career', C().failMorale);
  pushMessage(g, {
    tone: 'warn', cat: 'crew', title: `${crewName(c)} did not pass the command check`,
    body: `Back to first officer on the ${familyLabel(item.family)}. They can try again from ${fmtDate(c.upgradeRetry)}. Pass chance was ${Math.round(p * 100)}%.`,
    ref: { kind: 'crew', id: c.id },
  });
  return false;
}

// ---------- the upgrade proposal ----------

export interface UpgradeRequest {
  group: CareerGroup;
  family: RatingFamily;
  /** How many (the proposal's size when `picks` is not given). */
  n: number;
  /** The player's own choice (else the most senior eligible). */
  picks?: string[];
}

export interface UpgradeCandidate {
  id: string;
  /** Seniority number in the group. */
  sen: number;
  hours: number;
  grade: Grade;
  score: number;
  pass: number;
  /** Eligible but not free to start now (sick, in a class). */
  busy: boolean;
  why: string;
}

/** A rank's line on a type: now, during the course, after it. */
export interface UpgradeCover { need: number; now: number; during: number; after: number }

export interface UpgradeProposal {
  req: UpgradeRequest;
  from: Role;
  to: Role;
  /** Everyone eligible on the rules, most senior first (busy ones included, they cannot be picked). */
  candidates: UpgradeCandidate[];
  /** Who goes, most senior first. */
  chosen: string[];
  /** More senior eligible people left out (career morale at booking). */
  skipped: string[];
  /** The rank above and the rank below on this type. */
  upper: UpgradeCover;
  lower: UpgradeCover;
  /** Course: days, cost per head, total, back on the line. */
  days: number;
  costEach: number;
  cost: number;
  ready: Minute;
  /** Mean pass chance of who goes (1 for the purser course). */
  pass: number;
  /** Seats freed below that the line then lacks: hired from outside to refill (count, cost, ready). */
  refill: { n: number; cost: number; ready: Minute | null };
  /** The same seats above hired from outside instead (count, cost, ready). */
  outside: { n: number; cost: number; ready: Minute | null };
  /** Monthly pay rise per person moving up. */
  payRise: number;
  /** Courses round: each chosen person's course dates (after their trip or tour; leave they would be asked to move). */
  windows: Record<string, CourseWindow>;
}

/** Families with crew of the lower rank in the group, most crew first. Pure. */
export function upgradeFamilies(g: GameState, group: CareerGroup): RatingFamily[] {
  const n = new Map<RatingFamily, number>();
  for (const c of Object.values(g.crew)) if (c.role === UP_FROM[group] && !c.notice) for (const f of c.ratings) n.set(f, (n.get(f) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([f]) => f);
}

/** Eligible crew of the lower rank on a family, most senior first. Pure. */
export function upgradeCandidates(g: GameState, group: CareerGroup, family: RatingFamily): UpgradeCandidate[] {
  const from = UP_FROM[group];
  const sen = seniorityMap(g);
  return Object.values(g.crew)
    .filter((c) => c.role === from && c.ratings.includes(family))
    .sort(bySeniority)
    .map((c) => ({ c, x: upgradeCheck(g, c) }))
    .filter(({ x }) => eligibleOnRules(x))
    .map(({ c, x }) => ({
      id: c.id, sen: sen.get(c.id) ?? 0, hours: c.totalHours, grade: x.grade, score: x.score,
      pass: isPilot(c.role) ? passChance(x.score) : 1, busy: !x.ok, why: x.why,
    }));
}

const lineOf = (lines: StaffingLine[], f: RatingFamily, r: Role) => lines.find((l) => l.family === f && l.role === r);

/** Upgrade proposal: who goes, who is skipped, coverage of both ranks, cost against hiring from outside. Pure. */
export function upgradeProposal(g: GameState, req: UpgradeRequest): UpgradeProposal {
  const from = UP_FROM[req.group];
  const to = UP_TO[req.group];
  const candidates = upgradeCandidates(g, req.group, req.family);
  const free = candidates.filter((c) => !c.busy);
  const ok = new Set(free.map((c) => c.id));
  const n = clamp(Math.round(req.n), 0, UPGRADE_MAX);
  const picked = req.picks ? new Set(req.picks.filter((id) => ok.has(id))) : new Set(free.slice(0, n).map((c) => c.id));
  const chosen = free.filter((c) => picked.has(c.id)).slice(0, UPGRADE_MAX).map((c) => c.id);
  const goes = new Set(chosen);
  // Skipped: free and more senior than the most junior who goes, not going.
  const lastSen = Math.max(0, ...free.filter((c) => goes.has(c.id)).map((c) => c.sen));
  const skipped = free.filter((c) => !goes.has(c.id) && c.sen < lastSen).map((c) => c.id);
  const k = chosen.length;
  const { lines, homeOf } = staffingAssign(g);
  const up = lineOf(lines, req.family, to);
  const low = lineOf(lines, req.family, from);
  // Counted on this family's lower line today (a person on two types counts in one family only).
  const here = chosen.filter((id) => (homeOf.get(id)?.[0] ?? req.family) === req.family).length;
  const uNow = up?.have ?? 0;
  const lNow = low?.have ?? 0;
  const upper: UpgradeCover = { need: up?.need ?? 0, now: uNow, during: uNow, after: uNow + k };
  const lower: UpgradeCover = { need: low?.need ?? 0, now: lNow, during: lNow - here, after: lNow - here };
  const pilot = req.group === 'pilot';
  const days = pilot ? BAL.commandUpgrade.days : BAL.sccmCourse.days;
  const costEach = pilot ? BAL.commandUpgrade.cost : BAL.sccmCourse.cost;
  const base = g.company.homeBase;
  // Seats freed below that the line then lacks (beyond what it lacked before).
  const lacks = (have: number) => Math.max(0, (low?.need ?? 0) - have - (low?.covered ?? 0));
  const refillN = Math.max(0, lacks(lower.after) - lacks(lNow));
  const rq = refillN ? hireQuote(g, { role: from, family: req.family, base, count: refillN }) : null;
  const oq = k ? hireQuote(g, { role: to, family: req.family, base, count: k }) : null;
  const pass = k ? chosen.reduce((s, id) => s + (pilot ? passChanceOf(g, id) : 1), 0) / k : 0;
  const windows: Record<string, CourseWindow> = {};
  for (const id of chosen) windows[id] = courseWindow(g, g.crew[id], pilot ? 'command' : 'sccm', days);
  return {
    req: { ...req, n }, from, to, candidates, chosen, skipped, upper, lower,
    days, costEach, cost: costEach * k, ready: Math.max(dayStart(g.now) + days * DAY, ...Object.values(windows).map((w) => w.end)), pass, windows,
    refill: { n: refillN, cost: rq?.cost ?? 0, ready: rq?.readyAt ?? null },
    outside: { n: k, cost: oq?.cost ?? 0, ready: oq?.readyAt ?? null },
    payRise: payFor(g, to, req.family) - payFor(g, from, req.family),
  };
}

/** The upgrade a fresh dialog shows: the group's family most short above, its spare-able count. Pure. */
export function defaultUpgrade(g: GameState, group: CareerGroup, family?: RatingFamily): Omit<UpgradeRequest, 'picks'> | null {
  const fams = upgradeFamilies(g, group).filter((f) => upgradeCandidates(g, group, f).some((c) => !c.busy));
  if (!fams.length) return family ? { group, family, n: 0 } : null;
  const { lines } = staffingAssign(g);
  const short = (f: RatingFamily) => { const l = lineOf(lines, f, UP_TO[group]); return l ? Math.max(0, l.need - l.have - (l.covered ?? 0)) : 0; };
  const f = family && fams.includes(family) ? family : fams.reduce((a, b) => (short(b) > short(a) ? b : a));
  const most = upgradeCandidates(g, group, f).filter((c) => !c.busy).length;
  return { group, family: f, n: Math.max(1, Math.min(most, short(f) || 1)) };
}

/**
 * Books the upgrades: each person on the course (hr.ts trainCrew: training block, re-crewed duties, fee to the
 * ledger; a command course with its phases and final check), all or nothing on cash. Then career morale for each
 * more senior eligible person skipped, with one Inbox note.
 */
export function bookUpgrades(g: GameState, req: UpgradeRequest): ActionResult<{ booked: number; skipped: number }> {
  const p = upgradeProposal(g, req);
  if (!p.chosen.length) return { ok: false, error: 'Nobody to move up' };
  if (g.company.cash < p.cost) return { ok: false, error: 'Not enough cash' };
  const kind = req.group === 'pilot' ? 'command' : 'sccm';
  let booked = 0;
  for (const id of p.chosen) {
    const r = trainCrew(g, id, kind, req.family);
    if (!r.ok) {
      if (!booked) return { ok: false, error: r.error };
      continue;
    }
    booked++;
  }
  (g.stats.upgradedAt ??= {})[req.family] = g.now;
  for (const id of p.skipped) moraleShock(g, g.crew[id], 'career', C().skipShock);
  if (p.skipped.length) {
    const n = p.skipped.length;
    const rank = req.group === 'pilot' ? 'first officer' : 'cabin crew member';
    pushMessage(g, {
      tone: 'warn', cat: 'crew', title: `${n} more senior ${n === 1 ? rank : req.group === 'pilot' ? 'first officers' : 'cabin crew'} skipped`,
      body: `Someone junior moves up first on the ${familyLabel(req.family)}. A dent in their career morale.`,
      ref: { kind: 'crew', id: p.skipped[0] },
    });
  }
  const what = req.group === 'pilot' ? 'command course' : 'purser course';
  const ends = p.chosen.map((id) => inUpgradeCourse(g, id)?.end ?? 0);
  const later = p.chosen.filter((id) => (inUpgradeCourse(g, id)?.start ?? 0) > g.now).length;
  return { ok: true, msg: `${booked} on the ${what}${later ? ` · ${later} start later` : ''} · back ${fmtDate(Math.max(p.ready, ...ends))}`, data: { booked, skipped: p.skipped.length } };
}

// ---------- career pressure ----------

export interface CareerWait {
  /** Months waiting for command (since the latest of: hired, hours reached, an upgrade in the family, a failed check). */
  months: number;
  /** Months past the grace. */
  beyond: number;
  /** A captain of their family hired from outside in the last months. */
  outside: boolean;
}

/** An eligible first officer's wait for command (null for anyone else). Pure. */
export function careerWait(g: GameState, c: CrewMember): CareerWait | null {
  if (c.role !== 'FO' || c.notice || c.status === 'joining' || c.totalHours < BAL.commandUpgrade.minHours) return null;
  const x = upgradeCheck(g, c);
  if (!eligibleOnRules(x)) return null;
  const W = C().wait;
  const reached = g.now - ((c.totalHours - BAL.commandUpgrade.minHours) / W.hoursPerYear) * 365 * DAY;
  let from = Math.max(c.hired, reached);
  let outside = false;
  for (const f of c.ratings) {
    from = Math.max(from, g.stats.upgradedAt?.[f] ?? -Infinity);
    const o = g.stats.cptOutsideAt?.[f];
    if (o !== undefined && o > g.now - W.outsideMonths * MONTH) outside = true;
  }
  if (c.upgradeRetry !== undefined) from = Math.max(from, c.upgradeRetry - Math.round(C().retryMonths * MONTH));
  const months = Math.max(0, (g.now - from) / MONTH);
  return { months, beyond: Math.max(0, months - W.graceMonths), outside };
}

/** The career pull on a person today: daily morale (≤ 0, capped) and the resignation multiplier (≥ 1, capped). Pure. */
export function careerPull(g: GameState, c: CrewMember): { drift: number; resignX: number } {
  if (c.role !== 'FO' || c.totalHours < BAL.commandUpgrade.minHours) return { drift: 0, resignX: 1 };
  const w = careerWait(g, c);
  if (!w || w.beyond <= 0) return { drift: 0, resignX: 1 };
  const W = C().wait;
  const x = w.outside ? W.outsideX : 1;
  const drift = Math.max(W.max * x, (W.base + W.perMonth * w.beyond) * x);
  return { drift: Math.round(drift * 1000) / 1000, resignX: 1 + Math.min(W.resignMax, W.resignPerMonth * w.beyond) };
}

// ---------- the ladder view ----------

export interface LadderRow {
  id: string;
  sen: number;
  role: Role;
  hours: number;
  grade: Grade;
  check: UpgradeCheck;
  /** Next in line to move up (the most senior free and eligible, as many as the rank above lacks, at least one). */
  next: boolean;
  wait: CareerWait | null;
  /** In a command or purser course now (or booked): its phase (command), its start and its end. */
  course: { phase: string | null; start: Minute; end: Minute } | null;
}

/** A family's ladder in a group: everyone of the rank shown, by seniority, with the facts the list shows. Pure. */
export function careerLadder(g: GameState, group: CareerGroup, family: RatingFamily, role: Role = UP_FROM[group]): LadderRow[] {
  const sen = seniorityMap(g);
  const { lines } = staffingAssign(g);
  const up = lineOf(lines, family, UP_TO[group]);
  const slots = Math.max(1, up ? up.need - up.have - (up.covered ?? 0) : 1);
  let left = role === UP_FROM[group] ? slots : 0;
  return Object.values(g.crew)
    .filter((c) => c.role === role && c.ratings.includes(family))
    .sort(bySeniority)
    .map((c) => {
      const check = upgradeCheck(g, c);
      const t = inUpgradeCourse(g, c.id);
      const next = check.ok && left > 0;
      if (next) left--;
      return {
        id: c.id, sen: sen.get(c.id) ?? 0, role: c.role, hours: c.totalHours, grade: check.grade ?? gradeOf(check.score), check, next,
        wait: careerWait(g, c), course: t ? { phase: phaseNow(g, t)?.label ?? null, start: t.start, end: t.end } : null,
      };
    });
}
