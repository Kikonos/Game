// Records round: a crew member's record and grade, and warnings. Crew used to differ only by hours and ratings; now
// each has a record over the last 12 months: legs that left on time, sickness, commander's discretion, late roster
// changes taken, checks, warnings and, for cabin crew, the service on board, summed into a 0–100 score and a grade
// A–D. v0.29.1: the score starts at an ordinary clean record (a B) and moves only on what is on file, and the card
// shows New or Not enough data until enough is on file (recordOf `status`).
//
// What is kept: only what the game holds nowhere else for a year, as small monthly counts on CrewMember.rec (see
// CrewRecMonth; crew/recCount.ts writes them), pruned to 13 months at each month close. Discretion is not counted
// twice: CrewMember.discretion is this month's, written into the month at its close.
//
// API for other features (keep stable):
// - recordOf(g, crewId, opts?) → CrewRecord: pure. `grade`, `score`, `rated`/`status`, the counts, each part's 0–1
//   mark and its points.
// - gradeOf(score) → 'A' | 'B' | 'C' | 'D'.
// - noteCheckFail(g, crewId, n = 1): EXTENSION POINT for recurrent checks. Each failed check (simulator, line check,
//   safety and emergency procedures) counts in its month; recordOf reads it as `checkFails` (0 when none) and the
//   record's 'checks' points fall BAL.records.checks.fail per fail.
// - warningOf(c, now?) → WarningView: the warning on file (level 0 = none); with `now`, one past its 12 months reads 0.
// - giveWarning(g, crewId, why) → ActionResult: the next level (a talk, written, final), a small morale cost.
//   Dismissal is not here: a later feature reads `c.warn.level === 3` (or warningOf(c, g.now).level === 3).

import { BAL } from '../core/balance';
import { isPilot } from '../core/perf';
import { DAY, monthKey } from '../core/time';
import type { ActionResult, CrewMember, Flight, GameState, Minute, MonthKey } from '../core/types';
import { clamp } from '../core/util';
import { excusedLate, isOurDelay } from '../ops/latePolicy';
import { legService, moraleShock } from './morale';
import { bumpRec } from './recCount';

export type Grade = 'A' | 'B' | 'C' | 'D';
export type WarnLevel = 0 | 1 | 2 | 3;

/** The bars of the record card, and the late changes taken; each 0–1 (1 = best, the middle of its range = nothing on file). */
export interface RecordParts {
  onTime: number;
  sick: number;
  discretion: number;
  late: number;
  service: number;
  checks: number;
}

/** Points each input moved the score from the base (BAL.records.base); 0 when nothing is on file. */
export interface RecordPoints extends RecordParts {
  warning: number;
}

/** 'rated': enough on file for a grade; 'new': joined lately; 'thin': not enough on file yet. */
export type RecordStatus = 'rated' | 'new' | 'thin';

export interface CrewRecord {
  crewId: string;
  /** The window: `months` calendar months up to and including `to` (UTC MonthKey). */
  from: MonthKey;
  to: MonthKey;
  months: number;
  /** Months of the window they flew in. */
  activeMonths: number;
  /** Pilots have no service mark (passenger feedback is the cabin's). */
  pilot: boolean;
  /** Legs operated and of them on time; the share (null with no legs). */
  legs: number;
  onTime: number;
  onTimeShare: number | null;
  /** Sick calls, sick days and their Bradford factor (spells² × days). */
  sickSpells: number;
  sickDays: number;
  bradford: number;
  /** Commander's discretion uses (this month's live count included). */
  discretion: number;
  /** Late roster changes taken. */
  lateChanges: number;
  /** Mean service score per revenue leg (morale.ts legService scale, about −0.5 to +0.9); null with none scored or a pilot. */
  service: number | null;
  serviceLegs: number;
  /** Checks failed (recurrent checks feed it through noteCheckFail), passed in the window and lapsed now. */
  checkFails: number;
  checkPasses: number;
  checkLapsed: number;
  /** Each bar 0–1, and the points behind it. */
  parts: RecordParts;
  points: RecordPoints;
  /** 0–100 and its grade. The engine reads them whatever the status (a thin record reads as an ordinary B). */
  score: number;
  grade: Grade;
  /** Graded once enough is on file (BAL.records.rated); the card shows New or Not enough data before. */
  status: RecordStatus;
  rated: boolean;
}

export interface WarningView {
  level: WarnLevel;
  at: Minute | null;
  why: string;
  /** When it comes off the file if no other warning follows. */
  clears: Minute | null;
}

const R = () => BAL.records;

/** The grade of a 0–100 score (A from 85, B from 70, C from 55). */
export function gradeOf(score: number): Grade {
  const c = R().grades;
  return score >= c.A ? 'A' : score >= c.B ? 'B' : score >= c.C ? 'C' : 'D';
}

/** The range of points each bar can take for a pilot or cabin crew member ([worst, best]). Pure. */
export function pointRange(key: keyof RecordParts, pilot: boolean): [number, number] {
  const P = R();
  switch (key) {
    case 'onTime': {
      const w = pilot ? P.onTime.pts.pilot : P.onTime.pts.cabin;
      return [-w, w];
    }
    case 'service': return [-P.service.pts, P.service.pts];
    case 'sick': return [-P.sick.max, P.sick.clean];
    case 'discretion': return [-P.discretion.max, 0];
    case 'checks': return [-2 * P.checks.fail, pilot ? P.checks.clean.pilot : P.checks.clean.cabin];
    case 'late': return [0, P.late.max];
  }
}

/** A share pulled toward `norm` by k pseudo-items, as points within ±pts (a thin sample says little). */
const toward = (sum: number, n: number, norm: number, span: number, k: number, pts: number) =>
  clamp(((sum + k * norm) / (n + k) - norm) / span, -1, 1) * pts;

/**
 * A crew member's record over the window (default the last 12 months, this one included). Pure. The score starts at
 * BAL.records.base (an ordinary clean record, a B) and moves only on what is on file: on time, sickness, discretion,
 * checks, warnings, late changes taken and, for cabin crew, service. An unknown id reads as an empty record.
 */
export function recordOf(g: GameState, crewId: string, opts: { months?: number; upTo?: MonthKey } = {}): CrewRecord {
  const c = g.crew[crewId];
  const nowK = monthKey(g.now);
  const to = opts.upTo ?? nowK;
  const months = clamp(Math.round(opts.months ?? 12), 1, 12);
  const from = to - months + 1;
  const pilot = !!c && isPilot(c.role);
  let legs = 0, ot = 0, ss = 0, sd = 0, ds = 0, lc = 0, sv = 0, sn = 0, cf = 0, active = 0;
  for (const [k, m] of Object.entries(c?.rec ?? {})) {
    const key = Number(k);
    if (key < from || key > to) continue;
    legs += m.l ?? 0;
    ot += m.ot ?? 0;
    ss += m.ss ?? 0;
    sd += m.sd ?? 0;
    ds += m.ds ?? 0;
    lc += m.lc ?? 0;
    sv += m.sv ?? 0;
    sn += m.sn ?? 0;
    cf += m.cf ?? 0;
    if (m.l) active++;
  }
  // This month's discretion is still on the crew member (written into the month at its close).
  if (c && to === nowK) ds += c.discretion ?? 0;
  // Pilots have no service mark (older saves scored them by the cabin's: left out).
  if (pilot) sv = sn = 0;
  let passes = 0;
  for (const [, t, ok] of c?.chk?.hist ?? []) if (ok && monthKey(t) >= from && monthKey(t) <= to) passes++;
  const lapsed = to === nowK ? (c?.chk?.lapsed?.length ?? 0) : 0;
  const P = R();
  const bradford = ss * ss * sd;
  const service = sn ? sv / 100 / sn : null;
  const rated = legs >= P.rated.legs && active >= P.rated.months;
  // Rates (on time, service) count in full once the record is graded; before that only as far as it got (a few legs
  // say little). Events (sickness, checks, warnings) always count.
  const conf = rated ? 1 : Math.min(1, legs / P.rated.legs, active / P.rated.months);
  const points: RecordPoints = {
    onTime: legs ? conf * toward(ot, legs, P.onTime.norm, P.onTime.span, P.onTime.k, pilot ? P.onTime.pts.pilot : P.onTime.pts.cabin) : 0,
    service: sn ? conf * toward(sv / 100, sn, P.service.norm, P.service.span, P.service.k, P.service.pts) : 0,
    sick: ss ? -Math.min(P.sick.max, ss * P.sick.perSpell + (bradford / P.sick.bradford) * P.sick.max) : P.sick.clean * Math.min(1, active / P.sick.cleanMonths),
    discretion: ds ? -Math.min(P.discretion.max, ds * P.discretion.each) : 0,
    checks: cf || lapsed ? -(cf * P.checks.fail + lapsed * P.checks.lapse) : passes ? (pilot ? P.checks.clean.pilot : P.checks.clean.cabin) : 0,
    late: Math.min(P.late.max, lc * P.late.each),
    warning: 0,
  };
  const w = c ? warningOf(c, g.now).level : 0;
  if (w) points.warning = -P.warnPts[w - 1];
  const part = (key: keyof RecordParts) => {
    const [lo, hi] = pointRange(key, pilot);
    return clamp((points[key] - lo) / (hi - lo), 0, 1);
  };
  const parts: RecordParts = { onTime: part('onTime'), sick: part('sick'), discretion: part('discretion'), late: part('late'), service: part('service'), checks: part('checks') };
  const sum = points.onTime + points.service + points.sick + points.discretion + points.checks + points.late + points.warning;
  const score = clamp(Math.round(P.base + sum), 0, 100);
  const status: RecordStatus = rated ? 'rated' : c && g.now - c.hired < P.rated.newDays * DAY ? 'new' : 'thin';
  return {
    crewId, from, to, months, activeMonths: active, pilot, legs, onTime: ot, onTimeShare: legs ? ot / legs : null, sickSpells: ss, sickDays: sd, bradford,
    discretion: ds, lateChanges: lc, service, serviceLegs: sn, checkFails: cf, checkPasses: passes, checkLapsed: lapsed, parts, points, score,
    grade: gradeOf(score), status, rated,
  };
}

// ---------- what feeds it ----------

/**
 * A leg landed ('flight.arr'): each operating crew member counts it, on time when it left within 15 minutes or late
 * for a reason not ours; a revenue leg's service is scored for each cabin crew member (by their own morale, as
 * legService reads it). Pilots get no service mark.
 */
export function noteLegRecord(g: GameState, f: Flight): void {
  if (f.kind === 'deadhead' || f.status !== 'done' || !f.crewIds.length) return;
  const onTime = excusedLate(f) <= 15 || !isOurDelay(f);
  const svc = f.kind === 'revenue' ? serviceByCrew(g, f) : null;
  for (const id of new Set(f.crewIds)) {
    const c = g.crew[id];
    if (!c) continue;
    bumpRec(c, g.now, 'l');
    if (onTime) bumpRec(c, g.now, 'ot');
    const s = svc?.get(id);
    if (s === undefined) continue;
    bumpRec(c, g.now, 'sv', Math.round(s * 100));
    bumpRec(c, g.now, 'sn');
  }
}

/** Each operating cabin crew member's service score on a revenue leg (none when it had no cabin crew). */
function serviceByCrew(g: GameState, f: Flight): Map<string, number> | null {
  const leg = legService(g, f);
  if (leg === null) return null;
  const cabin = f.crewIds.map((id) => g.crew[id]).filter((c): c is CrewMember => !!c && !isPilot(c.role));
  const W = BAL.morale.service.moraleW;
  const part = (m: number) => clamp((m - 60) / 30, -1, 1) * W;
  const avg = part(cabin.reduce((s, c) => s + c.morale, 0) / Math.max(1, cabin.length));
  const out = new Map<string, number>();
  for (const id of f.crewIds) {
    const c = g.crew[id];
    // Service is passenger feedback on the cabin: pilots get no service mark.
    if (c && !isPilot(c.role)) out.set(id, leg - avg + part(c.morale));
  }
  return out;
}

/** A sick call: one spell and its days, in the month it came in. */
export function noteSick(c: CrewMember, t: Minute, days: number): void {
  bumpRec(c, t, 'ss');
  bumpRec(c, t, 'sd', days);
}

/**
 * EXTENSION POINT (recurrent checks): a check failed by this crew member, counted in this month. recordOf reads it as
 * `checkFails`; each one takes BAL.records.checkFail off the 'checks' part (0 after two).
 */
export function noteCheckFail(g: GameState, crewId: string, n = 1): void {
  const c = g.crew[crewId];
  if (c) bumpRec(c, g.now, 'cf', n);
}

/**
 * Month close (crew monthly, before salaries reset CrewMember.discretion): the month's discretion uses go into the
 * record, months older than 13 are pruned, warnings past their 12 clean months come off the file.
 */
export function closeRecordMonth(g: GameState): void {
  const closed = monthKey(g.now - 1);
  for (const c of Object.values(g.crew)) {
    if (c.discretion) bumpRec(c, g.now - 1, 'ds', c.discretion);
    if (c.rec) {
      for (const k of Object.keys(c.rec)) if (Number(k) <= closed - 12) delete c.rec[Number(k)];
      if (!Object.keys(c.rec).length) delete c.rec;
    }
    if (c.warn && !warningOf(c, g.now).level) delete c.warn;
  }
}

/** Load: once a save, the sick calls still on file (sick blocks, kept 40 days) go into the records; old warnings clear. */
export function recordsOnLoad(g: GameState): void {
  if (!g.stats.recOnLoad) {
    g.stats.recOnLoad = true;
    for (const c of Object.values(g.crew)) {
      for (const b of c.blocks ?? []) if (b.why === 'sick') noteSick(c, b.from, Math.max(1, Math.round((b.to - b.from) / DAY)));
    }
  }
  for (const c of Object.values(g.crew)) if (c.warn && !warningOf(c, g.now).level) delete c.warn;
}

// ---------- warnings ----------

export const WARN_LABEL: Record<1 | 2 | 3, string> = { 1: 'Talk', 2: 'Written warning', 3: 'Final warning' };

/** The warning on file (level 0 = none). With `now`, one older than 12 months without another reads as none. */
export function warningOf(c: CrewMember | undefined, now?: Minute): WarningView {
  const w = c?.warn;
  if (!w || (now !== undefined && now - w.at >= R().warn.keepDays * DAY)) return { level: 0, at: null, why: '', clears: null };
  return { level: w.level, at: w.at, why: w.why, clears: w.at + R().warn.keepDays * DAY };
}

/**
 * The player gives a warning: the next level up (a talk, then written, then final), dated now (12 clean months from
 * here clear it), with a small morale cost for them. Fails for someone leaving or already on a final warning.
 */
export function giveWarning(g: GameState, crewId: string, why: string): ActionResult<{ level: 1 | 2 | 3 }> {
  const c = g.crew[crewId];
  if (!c) return { ok: false, error: 'Crew member not found' };
  if (c.notice) return { ok: false, error: 'They are already leaving' };
  const text = why.trim().slice(0, 80);
  if (!text) return { ok: false, error: 'Pick a reason' };
  const cur = warningOf(c, g.now).level;
  if (cur === 3) return { ok: false, error: 'Already on a final warning' };
  const level = (cur + 1) as 1 | 2 | 3;
  c.warn = { level, at: g.now, why: text };
  moraleShock(g, c, 'warning', R().warn.morale[level - 1]);
  return { ok: true, msg: `${WARN_LABEL[level]} given`, data: { level } };
}
