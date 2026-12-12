// Recurrent checks, EASA rules made simple. Pilots: an operator proficiency check in the simulator every 6 months
// (ORO.FC.230(b), the licence proficiency check folded in) and a line check every 12 (ORO.FC.230(c)). Cabin crew:
// recurrent safety training every 12 months (ORO.CC.140). Validity runs to the end of the 6th (12th) calendar month
// after the check, and a check taken in the last 3 months of validity counts from the old expiry (no days lost).
//
// Crew control books the simulator (or ground) day itself, `leadDays` ahead: a whole base-local day at home that is no
// day off and holds no work, else a standby day (the standby gives way). It never takes a published duty. The day is a
// 'training' block (rc), the same unavailability every planner reads (check.ts, dayPlan.ts, the invariants), so the
// roster works around it. The cost goes to the 'training' ledger line once the day is done. A line check needs no day:
// a check captain rides in the jump seat on a duty they fly anyway. A lapse (no day could be found before expiry, a
// day missed to sickness) grounds the person until a day booked for it: their work is re-crewed.
//
// Deterministic without the game RNG: staggering and the 4 % OPC fails read a hash of the crew id and the day, so the
// rest of the game plays as before. Old saves get staggered dates on load (seedChecks). Pure except the daily pass.

import { ACMI_TYPES_LIST } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { isPilot } from '../core/perf';
import { DAY, fmtDay, monthKey, monthStart } from '../core/time';
import type { ActionResult, CheckKind, CrewChecks, CrewMember, GameState, Minute } from '../core/types';
import { hashUnit } from '../core/util';
import { dayIndex, isOff, midnight } from './dayPlan';
import { crewName } from './generate';
import { noteCheckFail } from './record';
import { removeCrew, rosterOf } from './roster';
import { dropStandby } from './standby';
import { locAt, segsOf, touchCrew } from './timeline';

const R = () => BAL.recurrent;
const MONTHS: Record<CheckKind, number> = { opc: 6, line: 12, cc: 12 };
const H = 60;

/** The checks a crew member holds: pilots the OPC and line check, cabin crew the safety training. */
export const checkKinds = (c: CrewMember): CheckKind[] => (isPilot(c.role) ? ['opc', 'line'] : ['cc']);

/** Short names for the player. */
export const CHECK_LABEL: Record<CheckKind, string> = { opc: 'Sim check', line: 'Line check', cc: 'Safety training' };

/** Validity after a check at t: to the end of the 6th (12th) month after; in the last 3 months, from the old expiry. Pure. */
export function newExpiry(kind: CheckKind, t: Minute, old?: Minute): Minute {
  const n = MONTHS[kind];
  if (old !== undefined && old > t && monthKey(old - 1) - monthKey(t) < 3) return monthStart(monthKey(old - 1) + 1 + n);
  return monthStart(monthKey(t) + 1 + n);
}

/** When a check of this kind expires (the first minute no longer valid), or undefined before the load gives one. */
export const expiryOf = (c: CrewMember, k: CheckKind): Minute | undefined => c.chk?.[k];

/**
 * Staggered dates for a crew member without any (an old save, a new game's crew): expiries spread over the next 6
 * (12) months by a hash of the id, never sooner than three weeks away, so a loaded save does not see everyone due at
 * once. A hire still joining (or joined today) starts current from the joining day. The check taken before is kept
 * in the history (the strip shows it). Pure on c.
 */
export function seedChecks(g: GameState, c: CrewMember): CrewChecks {
  const chk: CrewChecks = { hist: [] };
  const fresh = c.status === 'joining' || c.hired > g.now;
  const first = monthKey(g.now + 21 * DAY) + 1;
  for (const k of checkKinds(c)) {
    const n = MONTHS[k];
    const exp = fresh ? newExpiry(k, Math.max(c.hired, g.now)) : monthStart(first + Math.floor(hashUnit(`${c.id}:${k}:stagger the checks`) * n));
    chk[k] = exp;
    // The check before (mid-month, n months before expiry) for the history.
    const done = fresh ? Math.max(c.hired, g.now) : monthStart(monthKey(exp - 1) - n) + 14 * DAY;
    if (done > g.now - 380 * DAY) chk.hist!.push([k, Math.min(done, g.now), 1]);
  }
  return chk;
}

/** Gives every crew member without checks their dates (load, new game, a new hire). Returns how many. */
export function seedAllChecks(g: GameState): number {
  let n = 0;
  for (const c of Object.values(g.crew)) {
    if (c.chk) continue;
    c.chk = seedChecks(g, c);
    n++;
  }
  return n;
}

/** Failed checks in the last 12 months (the crew record). */
export function checkFails(c: CrewMember, now?: Minute): number {
  const hist = c.chk?.hist ?? [];
  const t = now ?? Math.max(0, ...hist.map((h) => h[1]));
  return hist.filter((h) => h[2] === 0 && h[1] > t - 365 * DAY).length;
}

const wideFam = (f: string) => ACMI_TYPES_LIST.some((t) => t.family === f && t.body === 'wide');
/** What a check day costs: a pilot's simulator session (widebody dearer), a cabin crew member's ground day. */
export function checkCost(c: CrewMember): number {
  if (!isPilot(c.role)) return R().cabin;
  return c.ratings.some(wideFam) ? R().opc.wide : R().opc.narrow;
}

/** The check that needs a day (OPC for pilots, safety training for cabin crew). */
const dayKind = (c: CrewMember): 'opc' | 'cc' => (isPilot(c.role) ? 'opc' : 'cc');

type Load = Map<string, number>;
const loadKey = (c: CrewMember, k: number) => `${c.base}:${c.role}:${k}`;
function dayLoad(g: GameState): Load {
  const m: Load = new Map();
  for (const c of Object.values(g.crew)) {
    const b = c.chk?.bk;
    if (b) m.set(loadKey(c, dayIndex(c.base, b.from + 12 * H)), (m.get(loadKey(c, dayIndex(c.base, b.from + 12 * H))) ?? 0) + 1);
  }
  return m;
}

/**
 * The base-local day (its midnight) for c's check day between local days `k0` and `k1`, or null. A day at home that
 * is no day off, clear of every block, duty and ticket, with the rest after the work before it over by 08:00 and the
 * work before it ended 4 h before midnight (a late landing never runs into it). `sby`: standby days count too (the
 * standby gives way). Pure.
 */
export function checkDay(g: GameState, c: CrewMember, k0: number, k1: number, sby: boolean, load?: Load, away = false): Minute | null {
  const segs = segsOf(g, c).filter((s) => s.kind !== 'log');
  const work = segs.filter((s) => s.kind !== 'sby');
  for (let k = k0; k <= k1; k++) {
    const a = midnight(c.base, k);
    const b = midnight(c.base, k + 1);
    if (a < g.now) continue;
    if (isOff(g, c.id, a + 12 * H)) continue;
    // (Away: the day before is no day off either, and holds no work: they fly home on it.)
    if (away && isOff(g, c.id, a - 12 * H)) continue;
    if ((c.blocks ?? []).some((x) => x.from < b && x.to > a)) continue;
    if (c.notice && c.notice.leaves <= b) return null;
    if (load && (load.get(loadKey(c, k)) ?? 0) >= (sby ? R().sbyCap : R().perDay)) continue;
    let clash = false;
    let before: (typeof work)[number] | undefined;
    for (const s of work) {
      if (s.start < b && s.end > a - (away ? DAY : 4 * H)) clash = true;
      if (s.end <= a) before = s;
      if (s.start >= b) {
        // The work after the day starts at home (away: the roster tickets them back out).
        if (!away && s.from && s.from !== c.base) clash = true;
        break;
      }
    }
    if (clash || (before && before.end + before.rest > a + 8 * H)) continue;
    if (!sby && segs.some((s) => s.kind === 'sby' && s.start < b && s.end > a)) continue;
    if (!away && locAt(c, work, a) !== c.base) continue;
    return a;
  }
  return null;
}

/** Books c's check day [from, from + 1 day): a training block, the standby that day gives way. */
function book(g: GameState, c: CrewMember, from: Minute, retake: boolean, groundFrom?: Minute): void {
  const to = midnight(c.base, dayIndex(c.base, from + 12 * H) + 1);
  const chk = (c.chk ??= {});
  chk.bk = { k: dayKind(c), from, to, ...(retake ? { retake: true as const } : {}) };
  const start = groundFrom ?? from;
  c.blocks = [...(c.blocks ?? []), { from: start, to, why: 'training', rc: true }];
  dropStandby(g, c, start, to);
  if (groundFrom !== undefined) {
    // Grounded from now: the work until the day goes to others (a duty already begun is flown to its end).
    const res = removeCrew(g, c.id, start, to, `Grounded: ${CHECK_LABEL[dayKind(c)].toLowerCase()} due`);
    for (const id of res.uncovered) if (g.flights[id]) g.flights[id].crewLost = { crewId: c.id, why: 'check', t: g.now };
  }
  touchCrew(g);
}

/** The earliest a grounding can start: now, or after a duty already begun. */
function groundStart(g: GameState, c: CrewMember): Minute {
  let from = g.now;
  for (const d of rosterOf(g, c.id, g.now - DAY, g.now + 60)) if (d.report < from + 60 && d.release > from) from = Math.max(from, d.release);
  return from;
}

/** A retake (after a fail or a lapse): a free day in [a, a + retakeDays], else a standby day, else the first that is no day off. */
function retakeDay(g: GameState, c: CrewMember, a: number): Minute {
  const b = a + R().retakeDays;
  const d = checkDay(g, c, a, b, false) ?? checkDay(g, c, a, b, true);
  if (d !== null) return d;
  for (let k = a; k <= b + 14; k++) if (!isOff(g, c.id, midnight(c.base, k) + 12 * H)) return midnight(c.base, k);
  return midnight(c.base, a);
}

const prune = (chk: CrewChecks, now: Minute) => {
  if (chk.hist?.some((h) => h[1] < now - 395 * DAY)) chk.hist = chk.hist.filter((h) => h[1] >= now - 395 * DAY);
};

/** A course that includes the checks (a type rating's skill test, a conversion, a command or purser course): current again. */
export function renewOnCourse(g: GameState, c: CrewMember): void {
  if (!c.chk) return;
  for (const k of checkKinds(c)) {
    c.chk[k] = newExpiry(k, g.now, c.chk[k]);
    (c.chk.hist ??= []).push([k, g.now, 1]);
  }
  delete c.chk.lapsed;
  // (A role change, first officer to captain or cabin crew to purser, keeps the same kinds.)
}

function renew(g: GameState, c: CrewMember, k: CheckKind): void {
  const chk = c.chk!;
  chk[k] = newExpiry(k, g.now, chk[k]);
  (chk.hist ??= []).push([k, g.now, 1]);
  if (chk.lapsed) {
    chk.lapsed = chk.lapsed.filter((x) => x !== k);
    if (!chk.lapsed.length) delete chk.lapsed;
  }
}

/** Whether the OPC on the day from `from` fails (about 4 %, a hash of the person and the day: no game RNG). Pure. */
export const opcFails = (crewId: string, from: Minute): boolean => hashUnit(`${from}:${crewId}:sim check result`) < R().failP;

/** A day just done: passed (validity renewed), failed (an OPC, about 4 %: retake), or missed (sick, on leave). */
function finishDay(g: GameState, c: CrewMember, notes: Notes): void {
  const chk = c.chk!;
  const bk = chk.bk!;
  delete chk.bk;
  // Missed: sick, on leave or on a course over the day (the next pass books again; past expiry, a lapse).
  if ((c.blocks ?? []).some((x) => !x.rc && x.from < bk.to && x.to > bk.from)) return;
  post(g, 'training', -checkCost(c));
  if (bk.k === 'opc' && !bk.retake && opcFails(c.id, bk.from)) {
    (chk.hist ??= []).push(['opc', g.now, 0]);
    // v0.29 a failed check counts on the crew record (crew/record.ts grade).
    noteCheckFail(g, c.id);
    // Grounded until a pass (a retake missed to sickness grounds again at the next pass).
    if (!chk.lapsed?.includes('opc')) (chk.lapsed ??= []).push('opc');
    const day = retakeDay(g, c, dayIndex(c.base, g.now) + 3);
    book(g, c, day, true, groundStart(g, c));
    notes.failed.push({ id: c.id, text: `${crewName(c)} (retake ${fmtDay(day + 12 * H)})` });
    return;
  }
  renew(g, c, bk.k);
}

interface Notes {
  failed: { id: string; text: string }[];
  lapsed: { id: string; text: string }[];
}

/**
 * Daily (midnight, before the day planner): days done are settled, line checks flown are marked, checks coming due
 * are booked, and a check past expiry with no day grounds its holder. Returns how many days were booked.
 */
export function dailyChecks(g: GameState): number {
  seedAllChecks(g);
  const notes: Notes = { failed: [], lapsed: [] };
  const load = dayLoad(g);
  let booked = 0;
  const ids = Object.keys(g.crew).sort();
  for (const id of ids) {
    const c = g.crew[id];
    const chk = c.chk!;
    if (c.status === 'joining') continue;
    prune(chk, g.now);
    if (chk.bk && chk.bk.to <= g.now) finishDay(g, c, notes);
    // A line check rides on a duty flown since the last pass (a check captain in the jump seat).
    if (chk.line !== undefined) {
      const left = chk.line - g.now;
      if (left < 90 * DAY) {
        for (const e of c.log) {
          if (e.end <= g.now - DAY || e.end > g.now || e.block <= 0) continue;
          if (left < R().lineSure * DAY || hashUnit(`${e.start}:${c.id}:line check on board`) < R().lineP) {
            renew(g, c, 'line');
            break;
          }
        }
      }
    }
    const k = dayKind(c);
    const exp = chk[k];
    if (exp === undefined || chk.bk) continue;
    // A long course running over the expiry renews the checks at its end (renewOnCourse): nothing to book meanwhile.
    if ((c.blocks ?? []).some((x) => x.why === 'training' && !x.rc && x.from <= g.now && x.to > g.now)) continue;
    if (c.notice && c.notice.leaves <= exp) continue;
    if (exp <= g.now || chk.lapsed?.includes(k)) {
      // Lapsed (or failed, its retake missed): grounded until a day booked now.
      if (!chk.lapsed?.includes(k)) (chk.lapsed ??= []).push(k);
      const day = retakeDay(g, c, dayIndex(c.base, g.now) + 2);
      book(g, c, day, true, groundStart(g, c));
      notes.lapsed.push({ id: c.id, text: `${crewName(c)} (${CHECK_LABEL[k].toLowerCase()} on ${fmtDay(day + 12 * H)})` });
      booked++;
      continue;
    }
    if (exp - g.now > R().leadDays * DAY) continue;
    const k0 = dayIndex(c.base, g.now) + 2;
    const k1 = dayIndex(c.base, exp - 1) - 1;
    // Three weeks from expiry with no day at home: a free day away (stationed far from base for weeks); crew control
    // flies them home the day before, as for any course (roster.ts homeBeforeLeave).
    const day = checkDay(g, c, k0, k1, false, load) ?? checkDay(g, c, k0, k1, true, load)
      ?? (exp - g.now <= R().awayDays * DAY ? checkDay(g, c, k0, k1, true, load, true) : null);
    if (day === null) continue;
    book(g, c, day, false);
    const key = loadKey(c, dayIndex(c.base, day + 12 * H));
    load.set(key, (load.get(key) ?? 0) + 1);
    booked++;
  }
  if (notes.failed.length) {
    pushMessage(g, {
      tone: 'warn', cat: 'crew', title: notes.failed.length === 1 ? `${crewName(g.crew[notes.failed[0].id])} failed the sim check` : `${notes.failed.length} pilots failed the sim check`,
      body: `Grounded until a retake after extra training: ${notes.failed.map((x) => x.text).join(', ')}. Their flights go to others.`,
      ref: { kind: 'crew', id: notes.failed[0].id },
    });
  }
  if (notes.lapsed.length) {
    pushMessage(g, {
      tone: 'bad', cat: 'crew', title: notes.lapsed.length === 1 ? `${crewName(g.crew[notes.lapsed[0].id])}: check lapsed` : `${notes.lapsed.length} crew: checks lapsed`,
      body: `Grounded until the check is done: ${notes.lapsed.map((x) => x.text).join(', ')}. Their flights go to others.`,
      ref: { kind: 'crew', id: notes.lapsed[0].id },
    });
  }
  return booked;
}

/**
 * Crew planning round: the next free day for c's booked check after the one booked (Crew › Plans: a check is the law,
 * so calling the day off books the next free one). Null when there is none before it expires, or nothing to move (a
 * retake grounds them until it is done). Pure.
 */
export function nextCheckDay(g: GameState, c: CrewMember): Minute | null {
  const bk = c.chk?.bk;
  const exp = bk ? c.chk?.[bk.k] : undefined;
  if (!bk || bk.retake || bk.from <= g.now || exp === undefined) return null;
  const k0 = dayIndex(c.base, bk.from + 12 * H) + 1;
  const k1 = dayIndex(c.base, exp - 1) - 1;
  // (Its own day blocks the search: looked at without it.)
  const mine = (b: { rc?: true; to: Minute }) => b.rc && b.to === bk.to;
  const blocks = c.blocks;
  c.blocks = blocks?.filter((b) => !mine(b));
  try {
    return checkDay(g, c, k0, k1, false) ?? checkDay(g, c, k0, k1, true);
  } finally {
    c.blocks = blocks;
  }
}

/** Moves c's booked check to the next free day (nextCheckDay). No cost: a check is paid when it is done. */
export function moveCheckDay(g: GameState, crewId: string): ActionResult<{ day: Minute }> {
  const c = g.crew[crewId];
  const bk = c?.chk?.bk;
  if (!c || !bk) return { ok: false, error: 'No check booked' };
  if (bk.retake) return { ok: false, error: 'Grounded until it is done' };
  const day = nextCheckDay(g, c);
  if (day === null) return { ok: false, error: 'No other free day before it expires' };
  c.blocks = (c.blocks ?? []).filter((b) => !(b.rc && b.to === bk.to));
  if (!c.blocks.length) delete c.blocks;
  delete c.chk!.bk;
  book(g, c, day, false);
  return { ok: true, msg: `${crewName(c)}: ${CHECK_LABEL[bk.k].toLowerCase()} moved to ${fmtDay(day + 12 * H)}`, data: { day } };
}

// ---------- views (pure) ----------

export type CheckState = 'ok' | 'due' | 'booked' | 'lapsed';

export interface CheckRow {
  kind: CheckKind;
  /** First minute no longer valid. */
  exp: Minute;
  state: CheckState;
  /** The booked day (OPC or safety training). */
  day?: Minute;
  retake?: boolean;
}

/** Due: expiring within 30 days (or this calendar month) and not done. */
const dueBy = (g: GameState) => Math.max(g.now + 30 * DAY, monthStart(monthKey(g.now) + 1));

/** c's checks with their state now. Pure. */
export function checkRows(g: GameState, c: CrewMember): CheckRow[] {
  const chk = c.chk;
  if (!chk) return [];
  const out: CheckRow[] = [];
  for (const k of checkKinds(c)) {
    const exp = chk[k];
    if (exp === undefined) continue;
    const bk = chk.bk?.k === k ? chk.bk : undefined;
    // (A retake after a fail or a lapse: grounded until then, red.)
    // (A line check past expiry grounds nobody: it is flown on the next duty with a check captain. Amber, not red.)
    const state: CheckState = k === 'line' ? (exp <= dueBy(g) ? 'due' : 'ok') : chk.lapsed?.includes(k) || exp <= g.now || bk?.retake ? 'lapsed' : bk ? 'booked' : exp <= dueBy(g) ? 'due' : 'ok';
    out.push({ kind: k, exp, state, ...(bk ? { day: bk.from, ...(bk.retake ? { retake: true } : {}) } : {}) });
  }
  return out;
}

/** One cell of the 12-month strip: a check done, failed, booked, due (its expiry month) or lapsed. */
export type StripMark = 'done' | 'fail' | 'booked' | 'due' | 'lapsed' | null;
export interface CheckStrip {
  /** Month keys shown, 5 back to 6 ahead (the current one is index 5). */
  months: number[];
  rows: { kind: CheckKind; marks: StripMark[] }[];
}

/** The 12-month strip of c's checks. Pure. */
export function checkStrip(g: GameState, c: CrewMember): CheckStrip {
  const m0 = monthKey(g.now);
  const months = Array.from({ length: 12 }, (_, i) => m0 - 5 + i);
  const rows = checkRows(g, c).map((r) => {
    const marks: StripMark[] = months.map(() => null);
    const at = (t: Minute) => months.indexOf(monthKey(t));
    for (const [k, t, ok] of c.chk?.hist ?? []) {
      if (k !== r.kind) continue;
      const i = at(t);
      if (i >= 0 && marks[i] !== 'fail') marks[i] = ok ? 'done' : 'fail';
    }
    const chk = c.chk!;
    if (chk.lapsed?.includes(r.kind) || r.exp <= g.now) {
      const i = Math.max(0, at(Math.min(r.exp, g.now)));
      if (marks[i] !== 'fail') marks[i] = 'lapsed';
    } else if (r.state !== 'lapsed') {
      const i = at(r.exp - 1);
      if (i >= 0 && !marks[i]) marks[i] = 'due';
    }
    if (r.day !== undefined) {
      const i = at(r.day);
      if (i >= 0 && marks[i] !== 'lapsed' && marks[i] !== 'fail') marks[i] = 'booked';
    }
    return { kind: r.kind, marks };
  });
  return { months, rows };
}

export interface ChecksSummary {
  /** Checks expiring this month (within 30 days), not yet done, booked or not. */
  due: number;
  booked: number;
  lapsed: number;
  /** Failed in the last 12 months. */
  fails: number;
  rows: { crewId: string; row: CheckRow }[];
}

/** The company's checks for Crew › People: due (soonest first), lapsed first. Pure. */
export function checksSummary(g: GameState): ChecksSummary {
  const rows: ChecksSummary['rows'] = [];
  let fails = 0;
  for (const c of Object.values(g.crew)) {
    if (c.status === 'joining') continue;
    fails += checkFails(c, g.now);
    for (const r of checkRows(g, c)) if (r.state !== 'ok') rows.push({ crewId: c.id, row: r });
  }
  const rank = (s: CheckState) => (s === 'lapsed' ? 0 : s === 'due' ? 1 : 2);
  rows.sort((a, b) => rank(a.row.state) - rank(b.row.state) || a.row.exp - b.row.exp || (a.crewId < b.crewId ? -1 : 1));
  const by = dueBy(g);
  return {
    due: rows.filter((r) => r.row.state !== 'lapsed' && r.row.exp <= by).length,
    booked: rows.filter((r) => r.row.state === 'booked').length,
    lapsed: rows.filter((r) => r.row.state === 'lapsed').length,
    fails,
    rows,
  };
}

/** The calendar's words for a check day or a grounding (calendar.ts), or null when [from, to) is no check of c's. */
export function checkBlockWhat(c: CrewMember, from: Minute, to: Minute): string | null {
  const bk = c.chk?.bk;
  if (!bk || !(from < bk.to && to > (c.blocks?.find((b) => b.rc && b.to === bk.to)?.from ?? bk.from))) return null;
  const what = bk.k === 'opc' ? 'Simulator check (OPC)' : 'Recurrent safety training';
  if (bk.retake && from < bk.from) return `Grounded until the ${bk.k === 'opc' ? 'simulator check' : 'safety training'} on ${fmtDay(bk.from + 12 * H)}`;
  return bk.retake ? `${what}, retake` : what;
}
