// Exits round: four ways out, compared. A crew member can leave the company by
// - probation release: in the first 6 months after hire, a week's notice, nothing to pay, hardly felt by the team;
// - dismissal: only after a final warning (record.ts warningOf level 3), short notice, a small settlement; colleagues
//   read it by the record (a poor one lifts the team a little, a good one worries them);
// - redundancy (utilisation.ts): a group's surplus, last in first out, 14 days' pay a year served, long notice, a
//   morale hit and the unions take note;
// - a voluntary package: offered to a group (type and rank), taken by some (a side draw keyed by the seed, from their
//   morale, years served and the package's size), the statutory sum plus extra months, no morale cost.
// Every payment goes through the ledger ('salaries', as the redundancy severance does). People leave through the
// resignation's notice mechanics (morale.ts dailyMorale): they fly as rostered until their last day, the roster
// re-crews from then (the exit hook, crew/index.ts onNotice) and their record goes on the day.
//
// API: exitOptions(g, crewId) (the person card's table), letGo(g, crewId, 'probation' | 'dismissal'),
// packageQuote / offerPackage (a group), EXIT_LABEL, meter helpers.

import type { RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { isPilot } from '../core/perf';
import { DAY, fmtDate } from '../core/time';
import type { ActionResult, CrewMember, ExitKind, GameState, Minute, Role } from '../core/types';
import { clamp, hashUnit } from '../core/util';
import { crewName } from './generate';
import { moraleShock } from './morale';
import { yearsServed } from './payScale';
import { gradeOf, recordOf, warningOf } from './record';
import { touchCrew } from './timeline';
import { bumpUnionRisk } from './union';
import { crewUtilisation, lifoOrder, REDUNDANCY, redundancyQuote, roleWords, severanceMonths, type Utilisation } from './utilisation';

const E = () => BAL.exits;

export const EXIT_LABEL: Record<ExitKind, string> = { probation: 'Probation release', dismissal: 'Dismissal', redundancy: 'Redundancy', package: 'Voluntary package' };
export const EXIT_ORDER: ExitKind[] = ['probation', 'dismissal', 'redundancy', 'package'];

export interface ExitOption {
  kind: ExitKind;
  /** Can it be used for this person now; why not (plain) when not. */
  ok: boolean;
  why: string | null;
  /** Paid on the day, USD; and in months of their pay. */
  cost: number;
  months: number;
  noticeDays: number;
  leaves: Minute;
  /** Morale for their colleagues of the same rank and type (signed). */
  team: number;
  /** Strike risk points it adds. */
  union: number;
  /** The 0–5 meters of the compared table. */
  meters: { cost: number; notice: number; team: number; union: number };
  /** A voluntary package: the chance they would take the fair one. */
  takes?: number;
}

// ---------- meters (5 squares) ----------

/** Cost in months of pay: 0 → 0, half a month → 1, … over 6 months → 5. */
export const costMeter = (months: number): number => (months <= 0 ? 0 : months <= 0.5 ? 1 : months <= 1.5 ? 2 : months <= 3 ? 3 : months <= 6 ? 4 : 5);
export const noticeMeter = (days: number): number => (days <= 0 ? 0 : days <= 7 ? 1 : days <= 14 ? 2 : days <= 30 ? 3 : days <= 60 ? 4 : 5);
export const teamMeter = (v: number): number => {
  const a = Math.abs(v);
  return a === 0 ? 0 : a <= 1 ? 1 : a <= 2 ? 2 : a <= 3 ? 3 : a <= 6 ? 4 : 5;
};
export const unionMeter = (pts: number): number => (pts <= 0 ? 0 : pts <= 3 ? 1 : pts <= 8 ? 2 : pts <= 15 ? 3 : pts <= 30 ? 4 : 5);

const meters = (months: number, days: number, team: number, union: number) => ({ cost: costMeter(months), notice: noticeMeter(days), team: teamMeter(team), union: unionMeter(union) });

// ---------- the person's options ----------

/** Days a pilot or cabin crew member works their notice on redundancy. */
const redundancyDays = (role: Role) => (isPilot(role) ? REDUNDANCY.noticeDays.pilot : REDUNDANCY.noticeDays.cabin);

/** Their type for the surplus (the home family the utilisation reads). */
function homeFamily(u: Utilisation, c: CrewMember): RatingFamily {
  return u.people.find((p) => p.id === c.id)?.family ?? c.ratings[0];
}

/** Statutory months of pay (14 days a year served), without the floor. */
const statutoryMonths = (g: GameState, c: CrewMember) => (E().redundancy.daysPerYear / 30) * yearsServed(g.now, c.hired);

/** Chance a person takes a package of this size: size, morale under 60 and years served raise it. Pure. */
export function packageChance(g: GameState, c: CrewMember, size: PackageSize): number {
  const P = E().package;
  const s = P.sizes.find((x) => x.id === size) ?? P.sizes[1];
  return clamp(s.chance + (60 - c.morale) * P.moraleK + Math.min(P.yearMax, yearsServed(g.now, c.hired) * P.yearK), 0, P.max);
}

/** The four ways out for one person, with costs, notice, team morale and union risk. Pure. */
export function exitOptions(g: GameState, crewId: string, u: Utilisation = crewUtilisation(g)): ExitOption[] {
  const c = g.crew[crewId];
  if (!c) return [];
  const leaving = c.notice ? 'Already leaving' : null;
  const joining = c.status === 'joining' ? 'Not joined yet' : null;
  const out: ExitOption[] = [];
  // Probation.
  {
    const P = E().probation;
    const left = c.hired + P.days * DAY - g.now;
    const why = leaving ?? joining ?? (left <= 0 ? `Probation ended ${fmtDate(c.hired + P.days * DAY)}` : null);
    out.push({ kind: 'probation', ok: !why, why, cost: 0, months: 0, noticeDays: P.noticeDays, leaves: g.now + P.noticeDays * DAY, team: P.morale, union: 0, meters: meters(0, P.noticeDays, P.morale, 0) });
  }
  // Dismissal.
  {
    const D = E().dismissal;
    const why = leaving ?? joining ?? (warningOf(c, g.now).level < 3 ? 'Needs a final warning first' : null);
    // Colleagues judge the work on record, not the warnings on file (every dismissal follows a final warning).
    const r = recordOf(g, c.id);
    const grade = gradeOf(r.score - r.points.warning);
    const team = grade === 'C' || grade === 'D' ? D.moralePoor : D.moraleGood;
    out.push({ kind: 'dismissal', ok: !why, why, cost: Math.round(c.salary * D.severanceMonths), months: D.severanceMonths, noticeDays: D.noticeDays, leaves: g.now + D.noticeDays * DAY, team, union: D.unionRisk, meters: meters(D.severanceMonths, D.noticeDays, team, D.unionRisk) });
  }
  // Redundancy: their group's surplus, last in first out.
  {
    const fam = homeFamily(u, c);
    const surplus = u.surplus.find((x) => x.family === fam && x.role === c.role)?.n ?? 0;
    const order = lifoOrder(g, fam, c.role, u);
    const at = order.findIndex((x) => x.id === c.id);
    const why = leaving ?? joining ?? (!surplus ? 'No surplus in their group' : at < 0 ? 'Not at work now' : at >= surplus ? `Last in, first out: ${at} newer ${at === 1 ? 'hire goes' : 'hires go'} first` : null);
    const months = severanceMonths(g, c);
    const days = redundancyDays(c.role);
    out.push({ kind: 'redundancy', ok: !why, why, cost: Math.round(c.salary * months), months, noticeDays: days, leaves: g.now + days * DAY, team: REDUNDANCY.moraleGroup, union: E().redundancy.unionRisk, meters: meters(months, days, REDUNDANCY.moraleGroup, E().redundancy.unionRisk) });
  }
  // Voluntary package (the fair one): offered to their group.
  {
    const P = E().package;
    const months = statutoryMonths(g, c) + P.sizes[1].months;
    out.push({ kind: 'package', ok: !leaving && !joining, why: leaving ?? joining, cost: Math.round(c.salary * months), months, noticeDays: P.noticeDays, leaves: g.now + P.noticeDays * DAY, team: 0, union: 0, meters: meters(months, P.noticeDays, 0, 0), takes: packageChance(g, c, 'fair') });
  }
  return out;
}

// ---------- acting ----------

/** Hook (crew/index.ts: the resignation's): work past the leave date goes back to the roster. */
let exitHook: (g: GameState, c: CrewMember) => void = () => {};
export function setExitHook(f: typeof exitHook): void {
  exitHook = f;
}

const count = (g: GameState, k: ExitKind, n = 1) => {
  const ex = (g.stats.exits ??= {});
  ex[k] = (ex[k] ?? 0) + n;
};

/** Notice given: they fly as rostered until `leaves`, the roster re-crews from then. */
function giveNotice(g: GameState, c: CrewMember, kind: ExitKind, leaves: Minute, paid = 0): void {
  c.notice = { given: g.now, leaves, kind, ...(paid ? { paid } : {}) };
  exitHook(g, c);
}

/** Colleagues of the same rank and type: a morale change (not the person, not those leaving or joining). */
function teamMorale(g: GameState, c: CrewMember, v: number): void {
  if (!v) return;
  for (const x of Object.values(g.crew)) {
    if (x.id === c.id || x.status === 'joining' || x.role !== c.role || !x.ratings.some((f) => c.ratings.includes(f))) continue;
    moraleShock(g, x, 'exit', v);
  }
}

/** Probation release or dismissal of one person (redundancy and packages act on a group). */
export function letGo(g: GameState, crewId: string, kind: 'probation' | 'dismissal'): ActionResult {
  const c = g.crew[crewId];
  if (!c) return { ok: false, error: 'Crew member not found' };
  const o = exitOptions(g, crewId).find((x) => x.kind === kind)!;
  if (!o.ok) return { ok: false, error: o.why ?? 'Not possible' };
  if (o.cost) post(g, 'salaries', -o.cost);
  teamMorale(g, c, o.team);
  if (o.union) bumpUnionRisk(g, o.union);
  giveNotice(g, c, kind, o.leaves, o.cost);
  count(g, kind);
  touchCrew(g);
  pushMessage(g, {
    tone: 'warn', cat: 'crew', cue: 'notice', title: `${crewName(c)} (${c.role}): ${EXIT_LABEL[kind].toLowerCase()}`,
    body: `Last day ${fmtDate(o.leaves - 1)}, flying as rostered until then.${o.cost ? ` Settlement $${Math.round(o.cost / 100) / 10}K paid.` : ' Nothing to pay.'}`,
    ref: { kind: 'crew', id: c.id },
  });
  return { ok: true, msg: `${crewName(c)} leaves ${fmtDate(o.leaves - 1)}` };
}

// ---------- voluntary package ----------

export type PackageSize = 'small' | 'fair' | 'big';

export interface PackageQuote {
  size: PackageSize;
  /** Offered to (at work in the group), and who would take it (oldest hire first, at most `max`). */
  asked: number;
  ids: string[];
  /** Expected takers (the sum of the chances). */
  expected: number;
  cost: number;
  /** Pay with on-costs a month that stops once they leave. */
  saved: number;
  noticeDays: number;
  leaves: Minute;
  why: string | null;
}

/** Who in a group takes a package of this size (decided by person and day, not by chance), its cost. Pure. */
export function packageQuote(g: GameState, family: RatingFamily, role: Role, size: PackageSize, max: number, u: Utilisation = crewUtilisation(g)): PackageQuote {
  const P = E().package;
  const s = P.sizes.find((x) => x.id === size) ?? P.sizes[1];
  const pool = lifoOrder(g, family, role, u);
  const day = Math.floor(g.now / DAY);
  let expected = 0;
  const yes: CrewMember[] = [];
  for (const c of pool) {
    const p = packageChance(g, c, size);
    expected += p;
    if (hashUnit(`${g.seed}:pkg:${c.id}:${day}:${size}`) < p) yes.push(c);
  }
  const ids = yes.sort((a, b) => a.hired - b.hired || (a.id < b.id ? -1 : 1)).slice(0, Math.max(0, max)).map((c) => c.id);
  const cost = Math.round(ids.reduce((t, id) => t + g.crew[id].salary * (statutoryMonths(g, g.crew[id]) + s.months), 0));
  const saved = Math.round(ids.reduce((t, id) => t + g.crew[id].salary, 0) * (1 + BAL.onCosts));
  const why = !pool.length ? 'Nobody of this rank is at work to ask' : !ids.length ? 'Nobody asked would take it now' : null;
  return { size, asked: pool.length, ids, expected: Math.round(expected * 10) / 10, cost, saved, noticeDays: P.noticeDays, leaves: g.now + P.noticeDays * DAY, why };
}

/** Offers a package to a group: those who take it leave after the notice, paid now; no morale cost. */
export function offerPackage(g: GameState, family: RatingFamily, role: Role, size: PackageSize, max: number): ActionResult {
  const q = packageQuote(g, family, role, size, max);
  if (q.why) return { ok: false, error: q.why };
  post(g, 'salaries', -q.cost);
  const s = E().package.sizes.find((x) => x.id === size) ?? E().package.sizes[1];
  for (const id of q.ids) giveNotice(g, g.crew[id], 'package', q.leaves, Math.round(g.crew[id].salary * (statutoryMonths(g, g.crew[id]) + s.months)));
  count(g, 'package', q.ids.length);
  touchCrew(g);
  pushMessage(g, {
    tone: 'info', cat: 'crew', cue: 'notice', title: `${roleWords(role, q.ids.length)} took a package`,
    body: `${q.ids.map((id) => crewName(g.crew[id])).slice(0, 3).join(', ')}${q.ids.length > 3 ? ` and ${q.ids.length - 3} more` : ''} leave on ${fmtDate(q.leaves - 1)}. Paid $${Math.round(q.cost / 1000)}K now; about $${Math.round(q.saved / 1000)}K a month less from then. Voluntary, so morale holds.`,
  });
  return { ok: true, msg: `${roleWords(role, q.ids.length)} leave with a package` };
}

/** The redundancy quote of a group (re-exported here so the exits table reads one module). */
export { redundancyQuote };
