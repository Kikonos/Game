// Records round: a crew member's record and grade, and warnings. Crew used to differ only by hours and ratings; now
// each has a record over the last 12 months: legs that left on time, sickness, commander's discretion, late roster
// changes taken, the service on board and (later) checks failed, summed into a 0–100 score and a grade A–D.
//
// What is kept: only what the game holds nowhere else for a year, as small monthly counts on CrewMember.rec (see
// CrewRecMonth; crew/recCount.ts writes them), pruned to 13 months at each month close. Discretion is not counted
// twice: CrewMember.discretion is this month's, written into the month at its close.
//
// API for other features (keep stable):
// - recordOf(g, crewId, opts?) → CrewRecord: pure. `grade`, `score`, the counts and each part's 0–1 mark.
// - gradeOf(score) → 'A' | 'B' | 'C' | 'D'.
// - noteCheckFail(g, crewId, n = 1): EXTENSION POINT for recurrent checks. Each failed check (simulator, line check,
//   safety and emergency procedures) counts in its month; recordOf reads it as `checkFails` (0 when none) and the
//   record's 'checks' part falls BAL.records.checkFail per fail.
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

/** The five bars of the record card, and the late changes taken; each 0–1 (1 = best). */
export interface RecordParts {
  onTime: number;
  sick: number;
  discretion: number;
  late: number;
  service: number;
  checks: number;
}

export interface CrewRecord {
  crewId: string;
  /** The window: `months` calendar months up to and including `to` (UTC MonthKey). */
  from: MonthKey;
  to: MonthKey;
  months: number;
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
  /** Mean service score per revenue leg (morale.ts legService scale, about −0.5 to +0.9); null with none scored. */
  service: number | null;
  serviceLegs: number;
  /** Checks failed (the recurrent-checks feature feeds it through noteCheckFail; 0 until then). */
  checkFails: number;
  parts: RecordParts;
  /** 0–100 and its grade. */
  score: number;
  grade: Grade;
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

/**
 * A crew member's record over the window (default the last 12 months, this one included). Pure; an unknown id reads as
 * an empty record (an ordinary B).
 */
export function recordOf(g: GameState, crewId: string, opts: { months?: number; upTo?: MonthKey } = {}): CrewRecord {
  const c = g.crew[crewId];
  const nowK = monthKey(g.now);
  const to = opts.upTo ?? nowK;
  const months = clamp(Math.round(opts.months ?? 12), 1, 12);
  const from = to - months + 1;
  let legs = 0, ot = 0, ss = 0, sd = 0, ds = 0, lc = 0, sv = 0, sn = 0, cf = 0;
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
  }
  // This month's discretion is still on the crew member (written into the month at its close).
  if (c && to === nowK) ds += c.discretion ?? 0;
  const P = R();
  const yr = 12 / months;
  const bradford = ss * ss * sd;
  const service = sn ? sv / 100 / sn : null;
  const parts: RecordParts = {
    onTime: clamp(((ot + P.prior * P.priorOt) / (legs + P.prior) - P.otFloor) / (1 - P.otFloor), 0, 1),
    sick: clamp(1 - bradford / P.bradfordMax, 0, 1),
    discretion: clamp(1 - (ds * yr) / P.discYear, 0, 1),
    late: clamp(0.5 + (0.5 * lc * yr) / P.lateYear, 0, 1),
    service: clamp(sv / 100 / (sn + P.prior) + 0.5, 0, 1),
    checks: clamp(1 - cf * P.checkFail, 0, 1),
  };
  const W = P.weights;
  const score = Math.round(parts.onTime * W.onTime + parts.sick * W.sick + parts.discretion * W.discretion + parts.late * W.late + parts.service * W.service + parts.checks * W.checks);
  return {
    crewId, from, to, months, legs, onTime: ot, onTimeShare: legs ? ot / legs : null, sickSpells: ss, sickDays: sd, bradford,
    discretion: ds, lateChanges: lc, service, serviceLegs: sn, checkFails: cf, parts, score, grade: gradeOf(score),
  };
}

// ---------- what feeds it ----------

/**
 * A leg landed ('flight.arr'): each operating crew member counts it, on time when it left within 15 minutes or late
 * for a reason not ours; a revenue leg's service is scored per person (cabin crew by their own morale, pilots by the
 * cabin's, as legService reads it).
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

/** Each operating crew member's service score on a revenue leg (none when it had no cabin crew). */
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
    if (c) out.set(id, isPilot(c.role) ? leg : leg - avg + part(c.morale));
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
