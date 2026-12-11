// v0.18.2 crew utilisation (the player, a working flight attendant: "all crew have very little flying hours by month or
// year: just ACMI sparse duties, or really underused?"). Per person the block hours this month, in the last 28 days and
// over 12 months against what ACMI crew typically fly; idle crew by base, type and rank; pilots and cabin crew per
// aircraft; the monthly cost of crew beyond the sets the flying needs (sets.ts crewPlan); and what can be done about a
// surplus: unpaid leave asked for (not imposed), the v0.16.3 furlough, or redundancy with notice, severance and the
// morale it costs. Also the hold on hiring while crew sit idle (heads.ts crew desk). Pure, but for the two actions.

import type { RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { isPilot } from '../core/perf';
import { DAY, fmtDate, monthKey } from '../core/time';
import type { ActionResult, CrewMember, GameState, Role } from '../core/types';
import { hashUnit } from '../core/util';
import { mkHurt, type ProblemAction, type ProblemCard } from '../problems/types';
import { crewName } from './generate';
import { moraleShock } from './morale';
import { removeCrew } from './roster';
import { crewPlan, crewSupply, familyName, familyNeeds, type FamilyPlan } from './sets';
import { crewIx, touchCrew } from './timeline';
import { guestOn } from './avail';
import { bumpUnionRisk } from './union';

/** What ACMI crew typically fly (block hours): a month in season, a year; idle below `idle28` in 28 days. */
export const UTIL_TYPICAL = { monthLo: 60, monthHi: 85, yearLo: 700, yearHi: 850, idle28: 15, hold28: 40 };

/**
 * Redundancy terms: notice (days), severance (months of pay a year served, at least `minMonths`), morale. Exits round:
 * the severance is Portugal's 14 days' pay a year served (BAL.exits.redundancy), pro rata.
 */
export const REDUNDANCY = { noticeDays: { pilot: 90, cabin: 60 }, perYear: BAL.exits.redundancy.daysPerYear / 30, minMonths: BAL.exits.redundancy.minMonths, moraleGroup: -6, moraleAll: -3 };

/** Unpaid leave offered: months, who takes it (share of those asked), their morale. */
export const UNPAID = { months: [1, 3] as number[], takes: 0.6, morale: 1, startDays: 2 };

export interface UtilPerson {
  id: string;
  name: string;
  role: Role;
  family: RatingFamily;
  base: string;
  /** Block hours this calendar month, in the last 28 days and over the last 12 months. */
  month: number;
  d28: number;
  y12: number;
  /** At work (not joining, sick, on leave or in training) and under UTIL_TYPICAL.idle28 hours in 28 days. */
  idle: boolean;
  /** Not at work now (joining, sick, on leave, in training, on notice). */
  away: boolean;
  /** At work with no trip or tour on the roster in the next 28 days (standby aside). */
  free: boolean;
}

export interface UtilGroup {
  key: string;
  family: RatingFamily;
  label: string;
  role: Role;
  base: string;
  n: number;
  /** Average block hours in 28 days of those at work. */
  avg28: number;
  idle: number;
}

export interface UtilSurplus {
  family: RatingFamily;
  label: string;
  role: Role;
  /** People beyond the sets the flying needs (the Planning view's balance), and their pay a month with on-costs. */
  n: number;
  cost: number;
}

export interface Utilisation {
  people: UtilPerson[];
  groups: UtilGroup[];
  surplus: UtilSurplus[];
  /** Aircraft counted (the fleet less those away on a dry lease) and crew per aircraft (joiners left out). */
  aircraft: number;
  perAircraft: { pilots: number; cabin: number };
  /** Average block hours of pilots and cabin crew at work: 28 days and 12 months (those with a year on the books). */
  avg28: { pilots: number; cabin: number };
  avg12: { pilots: number; cabin: number };
  surplusCost: number;
  idle: number;
}

const blockOf = (c: CrewMember, from: number) => c.log.reduce((s, e) => s + (e.end > from ? e.block : 0), 0) / 60;

/** The crew's utilisation now. Pure. */
export function crewUtilisation(g: GameState): Utilisation {
  const fn = familyNeeds(g);
  const { homes } = crewSupply(g, fn);
  const mk = monthKey(g.now);
  const people: UtilPerson[] = [];
  const ix = crewIx(g);
  const ahead = g.now + 28 * DAY;
  // v0.20.1 unpaid leave or a furlough running or booked: not free to ask again (the leave starts in two days; the
  // same people were offered it a second time) and no longer spare (their pay is off the payroll already).
  const measured = new Set(Object.values(g.crew).filter((c) => c.blocks?.some((x) => x.furlough && x.to > g.now)).map((c) => c.id));
  for (const c of Object.values(g.crew)) {
    const away = c.status === 'joining' || c.status === 'sick' || c.status === 'leave' || c.status === 'training' || !!c.notice;
    const d28 = blockOf(c, g.now - 28 * DAY);
    const y12 = Object.values(c.blockMonths ?? {}).reduce((s, v) => s + v, 0) / 60;
    people.push({
      id: c.id, name: crewName(c), role: c.role, family: homes.get(c.id) ?? c.ratings[0], base: c.base,
      month: (c.blockMonths?.[mk] ?? 0) / 60, d28, y12, away,
      free: !away && !measured.has(c.id) && !(ix.pairingsOf.get(c.id) ?? []).some((p) => p.status !== 'done' && p.status !== 'broken' && p.start < ahead && (p.tour && !guestOn(p, c.id) ? Math.max(p.end, p.tour.to) : p.end) > g.now),
      idle: !away && g.now - c.hired >= 28 * DAY && d28 < UTIL_TYPICAL.idle28,
    });
  }
  const gm = new Map<string, UtilGroup & { sum: number; at: number }>();
  for (const p of people) {
    const key = `${p.base}|${p.family}|${p.role}`;
    const x = gm.get(key) ?? { key, family: p.family, label: familyName(p.family), role: p.role, base: p.base, n: 0, avg28: 0, idle: 0, sum: 0, at: 0 };
    x.n++;
    if (!p.away) {
      x.at++;
      x.sum += p.d28;
    }
    if (p.idle) x.idle++;
    gm.set(key, x);
  }
  const groups = [...gm.values()].map(({ sum, at, ...x }) => ({ ...x, avg28: at ? sum / at : 0 }));
  groups.sort((a, b) => a.base.localeCompare(b.base) || a.label.localeCompare(b.label) || ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
  // Beyond the sets the flying needs (Planning's balance), and no more than those with nothing on the roster for 28 days:
  // a person rostered on a tour is not spare whatever the count says.
  const surplus: UtilSurplus[] = [];
  for (const p of crewPlan(g)) {
    for (const r of p.roles) {
      if (r.balance <= 0) continue;
      const off = people.filter((x) => measured.has(x.id) && x.family === p.family && x.role === r.role).length;
      const n = Math.min(r.balance - off, people.filter((x) => x.free && x.family === p.family && x.role === r.role).length);
      if (n <= 0) continue;
      const pay = Object.values(g.crew).filter((c) => c.role === r.role && homes.get(c.id) === p.family);
      const avg = pay.length ? pay.reduce((s, c) => s + c.salary, 0) / pay.length : 0;
      surplus.push({ family: p.family, label: p.label, role: r.role, n, cost: Math.round(n * avg * (1 + BAL.onCosts)) });
    }
  }
  let aircraft = 0;
  for (const f of fn.values()) aircraft += f.aircraft;
  const at = people.filter((p) => !p.away);
  const pil = at.filter((p) => isPilot(p.role));
  const cab = at.filter((p) => !isPilot(p.role));
  const avg = (xs: UtilPerson[], k: 'd28' | 'y12') => (xs.length ? xs.reduce((s, p) => s + p[k], 0) / xs.length : 0);
  const old = (xs: UtilPerson[]) => xs.filter((p) => g.now - (g.crew[p.id]?.hired ?? g.now) >= 365 * DAY);
  const onBooks = people.filter((p) => g.crew[p.id]?.status !== 'joining');
  return {
    people, groups, surplus, aircraft,
    perAircraft: { pilots: aircraft ? onBooks.filter((p) => isPilot(p.role)).length / aircraft : 0, cabin: aircraft ? onBooks.filter((p) => !isPilot(p.role)).length / aircraft : 0 },
    avg28: { pilots: avg(pil, 'd28'), cabin: avg(cab, 'd28') },
    avg12: { pilots: avg(old(pil), 'y12'), cabin: avg(old(cab), 'y12') },
    surplusCost: surplus.reduce((s, x) => s + x.cost, 0),
    idle: people.filter((p) => p.idle).length,
  };
}

const ROLE_ORDER: Role[] = ['CPT', 'FO', 'PUR', 'CC'];

/**
 * The hold on hiring (the crew desk's round-up and its peak hires): crew of this family and rank at work flew under
 * UTIL_TYPICAL.hold28 hours on average in 28 days, with some idle. Returns why (plain), or null to hire. Pure.
 */
export function hireHold(g: GameState, family: RatingFamily, role: Role, u = crewUtilisation(g), short?: number): { why: string; idle: number; avg: number } | null {
  const xs = u.people.filter((p) => p.family === family && p.role === role && !p.away);
  if (xs.length < 4) return null;
  const avg = xs.reduce((s, p) => s + p.d28, 0) / xs.length;
  // Player bot round: idle means free too (nothing on the roster for 28 days). Crew on tours and trips who fly few block
  // hours (a station set in winter, days of positioning and standby) are not spare: the player-like bot ran the A320
  // family 51 cabin crew short with red alarms all winter while the hold said "not flying enough to need more".
  const idle = xs.filter((p) => p.idle && p.free).length;
  // v0.27 (F1) ... and a rank short by no more than its idle crew (nothing on the roster for 28 days, under 15 h) is held
  // too, whatever the rank flies on average: the hire would only add idle crew.
  const covered = short !== undefined && short > 0 && idle >= short;
  if (!covered && (avg >= UTIL_TYPICAL.hold28 || idle < 2)) return null;
  return { why: `${familyName(family)} ${ROLE_WORDS[role][1]} flew ${Math.round(avg)} h on average in the last 28 days; ${idle} flew under ${UTIL_TYPICAL.idle28} h`, idle, avg };
}

const ROLE_WORDS: Record<Role, [string, string]> = {
  CPT: ['captain', 'captains'], FO: ['first officer', 'first officers'], PUR: ['purser', 'pursers'], CC: ['cabin crew member', 'cabin crew'],
};
export const roleWords = (role: Role, n: number) => `${n} ${ROLE_WORDS[role][n === 1 ? 0 : 1]}`;

/** Crew of a family and rank who could go first: nothing on the roster for 28 days, the least flown in 28 days first (then the newest). */
function candidates(g: GameState, family: RatingFamily, role: Role, u: Utilisation): CrewMember[] {
  return u.people
    .filter((p) => p.family === family && p.role === role && p.free)
    .sort((a, b) => a.d28 - b.d28 || (g.crew[b.id].hired - g.crew[a.id].hired) || (a.id < b.id ? -1 : 1))
    .map((p) => g.crew[p.id]);
}

export interface UnpaidQuote { ids: string[]; asked: number; months: number; saved: number; from: number; to: number; why: string | null }

/**
 * Unpaid leave offered to up to `n` of a group's least-flown crew for `months`: about three in five take it (decided by
 * person and day, not by chance). They stay home without pay, their trips are crewed again, and their morale is a touch
 * better (they asked for the time). Pure.
 */
export function unpaidQuote(g: GameState, family: RatingFamily, role: Role, n: number, months: number): UnpaidQuote {
  const u = crewUtilisation(g);
  const from = Math.ceil((g.now + UNPAID.startDays * DAY) / DAY) * DAY;
  const to = from + Math.round(months * 30.44) * DAY;
  const day = Math.floor(g.now / DAY);
  const pool = candidates(g, family, role, u).slice(0, Math.max(0, Math.round(n * 2)));
  const ids = pool.filter((c) => hashUnit(`unpaid:${c.id}:${day}`) < UNPAID.takes).slice(0, n).map((c) => c.id);
  const saved = Math.round(ids.reduce((s, id) => s + g.crew[id].salary, 0) * (1 + BAL.onCosts) * months);
  const why = !pool.length ? 'Nobody of this rank is free to ask' : !ids.length ? 'Nobody asked would take it now' : null;
  return { ids, asked: pool.length, months, saved, from, to, why };
}

export function offerUnpaidLeave(g: GameState, family: RatingFamily, role: Role, n: number, months: number): ActionResult {
  const q = unpaidQuote(g, family, role, n, months);
  if (q.why) return { ok: false, error: q.why };
  for (const id of q.ids) {
    const c = g.crew[id];
    (c.blocks ??= []).push({ from: q.from, to: q.to, why: 'leave', furlough: true });
    removeCrew(g, id, q.from, q.to, `Unpaid leave from ${fmtDate(q.from)}`);
    moraleShock(g, c, 'pay', UNPAID.morale);
  }
  touchCrew(g);
  pushMessage(g, {
    tone: 'info', cat: 'crew', title: `${roleWords(role, q.ids.length)} on unpaid leave`,
    body: `${q.ids.map((id) => crewName(g.crew[id])).slice(0, 3).join(', ')}${q.ids.length > 3 ? ` and ${q.ids.length - 3} more` : ''} take ${q.months} month${q.months === 1 ? '' : 's'} off without pay from ${fmtDate(q.from)}: about $${Math.round(q.saved / 1000)}K saved. They asked for it; their trips are crewed again.`,
  });
  return { ok: true, msg: `${roleWords(role, q.ids.length)} take unpaid leave` };
}

export interface RedundancyQuote { ids: string[]; noticeDays: number; leaves: number; severance: number; saved: number; why: string | null }

/**
 * Exits round: last in, first out. Crew of a family and rank at work (not joining, sick or away on a course, not on
 * notice or unpaid leave), the newest hire first (then by id). Pure.
 */
export function lifoOrder(g: GameState, family: RatingFamily, role: Role, u: Utilisation = crewUtilisation(g)): CrewMember[] {
  const measured = (c: CrewMember) => c.blocks?.some((x) => x.furlough && x.to > g.now);
  return u.people
    .filter((p) => p.family === family && p.role === role && !p.away && !measured(g.crew[p.id]))
    .map((p) => g.crew[p.id])
    .sort((a, b) => b.hired - a.hired || (a.id < b.id ? -1 : 1));
}

/** Months of pay a crew member's severance is: REDUNDANCY.perYear a year served, at least minMonths. Pure. */
export const severanceMonths = (g: GameState, c: CrewMember) => Math.max(REDUNDANCY.minMonths, (REDUNDANCY.perYear * (g.now - c.hired)) / (365 * DAY));

/**
 * Redundancy for `n` of a group, last in first out (Exits round; was the least flown): notice (90 days for pilots, 60
 * for cabin crew, flying as rostered until then), severance of 14 days' pay a year served (at least a month's), and
 * morale: their colleagues of the same rank and type lose more than the rest. Pure.
 */
export function redundancyQuote(g: GameState, family: RatingFamily, role: Role, n: number): RedundancyQuote {
  const u = crewUtilisation(g);
  const s = u.surplus.find((x) => x.family === family && x.role === role)?.n ?? 0;
  const ids = lifoOrder(g, family, role, u).slice(0, Math.min(n, s)).map((c) => c.id);
  const days = isPilot(role) ? REDUNDANCY.noticeDays.pilot : REDUNDANCY.noticeDays.cabin;
  const severance = Math.round(ids.reduce((t, id) => t + g.crew[id].salary * severanceMonths(g, g.crew[id]), 0));
  const saved = Math.round(ids.reduce((t, id) => t + g.crew[id].salary, 0) * (1 + BAL.onCosts));
  const why = !s ? `No ${ROLE_WORDS[role][1]} beyond what the ${familyName(family)} flying needs` : !ids.length ? 'Nobody of this rank is at work to let go' : null;
  return { ids, noticeDays: days, leaves: g.now + days * DAY, severance, saved, why };
}

export function makeRedundant(g: GameState, family: RatingFamily, role: Role, n: number): ActionResult {
  const q = redundancyQuote(g, family, role, n);
  if (q.why) return { ok: false, error: q.why };
  for (const id of q.ids) {
    const c = g.crew[id];
    c.notice = { given: g.now, leaves: q.leaves, redundant: true, kind: 'redundancy' };
    redundantHook(g, c);
  }
  post(g, 'salaries', -q.severance);
  // Exits round: the unions take note (crew/union.ts).
  bumpUnionRisk(g, BAL.exits.redundancy.unionRisk);
  const ex = (g.stats.exits ??= {});
  ex.redundancy = (ex.redundancy ?? 0) + q.ids.length;
  const gone = new Set(q.ids);
  for (const c of Object.values(g.crew)) {
    if (gone.has(c.id) || c.status === 'joining') continue;
    const same = c.role === role && c.ratings.includes(family);
    moraleShock(g, c, 'pay', same ? REDUNDANCY.moraleGroup : REDUNDANCY.moraleAll);
  }
  touchCrew(g);
  pushMessage(g, {
    tone: 'warn', cat: 'crew', cue: 'notice', title: `${roleWords(role, q.ids.length)} made redundant`,
    body: `${q.ids.map((id) => crewName(g.crew[id])).slice(0, 3).join(', ')}${q.ids.length > 3 ? ` and ${q.ids.length - 3} more` : ''} leave on ${fmtDate(q.leaves - 1)} after ${q.noticeDays} days' notice, flying as rostered until then. Last in, first out. Severance $${Math.round(q.severance / 1000)}K paid now; their pay (about $${Math.round(q.saved / 1000)}K a month) stops when they leave. Morale ${REDUNDANCY.moraleGroup} for their colleagues, ${REDUNDANCY.moraleAll} for everyone else.`,
  });
  return { ok: true, msg: `${roleWords(role, q.ids.length)} on notice` };
}

/** Hook (crew/index.ts: the resignation's): work past the leave date released. */
let redundantHook: (g: GameState, c: CrewMember) => void = () => {};
export function setRedundantHook(f: typeof redundantHook): void {
  redundantHook = f;
}

/**
 * v0.25 r2 Crew › Planning, a family short on paper whose short ranks fly little (the crew desk's hold, hireHold): one
 * plain line, so Planning and Utilisation say the same (was: "Short: 13 CC" and "Hire" while the cabin crew flew 25 h in
 * 28 days and 22 of them under 15 h). Null when any short rank is not held (that hire is needed). Pure.
 */
export function planHoldLine(g: GameState, p: Pick<FamilyPlan, 'family' | 'roles'>, u = crewUtilisation(g)): string | null {
  const short = p.roles.filter((r) => r.balance < 0);
  if (!short.length) return null;
  const holds = short.map((r) => ({ role: r.role, hold: hireHold(g, p.family, r.role, u, -r.balance) }));
  if (holds.some((x) => !x.hold)) return null;
  const avg = Math.round(holds.reduce((a, x) => a + x.hold!.avg, 0) / holds.length);
  const idle = holds.reduce((a, x) => a + x.hold!.idle, 0);
  const who = holds.map((x) => ROLE_WORDS[x.role][1]);
  const names = who.length > 1 ? `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}` : who[0];
  return `No need to hire yet: ${names} flew ${avg} h on average in 28 days, ${idle} under ${UTIL_TYPICAL.idle28} h.`;
}

/**
 * v0.27 (F1) the Planning card's gauge: sets needed, complete now and with the joiners, and the crew of the family at
 * work who sit idle (under UTIL_TYPICAL.idle28 h in 28 days) as people and as sets' worth (their share of the crew at
 * work times the sets complete now). `held`: the card's hire is held (planHoldLine). Pure.
 */
export interface PlanGauge { need: number; have: number; now: number; idle: number; atWork: number; idleSets: number; held: boolean }
export function planGauge(g: GameState, p: Pick<FamilyPlan, 'family' | 'roles' | 'setsNeeded' | 'setsComplete' | 'setsNow'>, u = crewUtilisation(g)): PlanGauge {
  const xs = u.people.filter((x) => x.family === p.family && !x.away);
  const idle = xs.filter((x) => x.idle).length;
  const idleSets = xs.length ? Math.min(p.setsNow, Math.round((p.setsNow * idle) / xs.length)) : 0;
  return { need: p.setsNeeded, have: p.setsComplete, now: p.setsNow, idle, atWork: xs.length, idleSets, held: p.setsComplete < p.setsNeeded && !!planHoldLine(g, p, u) };
}

/** v0.18.2 the hires of a family the crew desk holds (its round-up), per rank: count, and why. Pure. */
export function heldHires(g: GameState, family: RatingFamily, u = crewUtilisation(g)): { role: Role; n: number; why: string; idle: number }[] {
  const p = crewPlan(g).find((x) => x.family === family);
  if (!p) return [];
  const out: { role: Role; n: number; why: string; idle: number }[] = [];
  for (const r of p.roles) {
    if (r.balance >= 0) continue;
    const hold = hireHold(g, family, r.role, u, -r.balance);
    if (hold) out.push({ role: r.role, n: -r.balance, why: hold.why, idle: hold.idle });
  }
  return out;
}

/**
 * v0.18.2 the four-line card when the crew desk holds hiring (id 'hold:<family>'): what is held, why (the hours the rank
 * flew), what it would cost, and what to do (see who is idle, or hire anyway). Null once nothing is held.
 */
export function crewHoldCard(g: GameState, id: string): ProblemCard | null {
  const m = /^hold:(.+)$/.exec(id);
  if (!m) return null;
  const family = m[1] as RatingFamily;
  const xs = heldHires(g, family);
  if (!xs.length) return null;
  const label = familyName(family);
  const what = `Hiring held for the ${label}: ${xs.map((x) => roleWords(x.role, x.n)).join(', ')}`;
  let pay = 0;
  for (const x of xs) {
    const ps = Object.values(g.crew).filter((c) => c.role === x.role && c.ratings.includes(family));
    pay += x.n * (ps.length ? ps.reduce((t, c) => t + c.salary, 0) / ps.length : 0) * (1 + BAL.onCosts);
  }
  const actions: ProblemAction[] = [
    { id: 'util', label: 'See who is idle', open: { tab: 'crew', view: 'use' }, primary: true },
    { id: 'hire', label: `Hire ${roleWords(xs[0].role, xs[0].n)} anyway`, open: { modal: 'hire' as const, id: `${xs[0].role}:${family}:${xs[0].n}` } },
  ];
  return {
    subject: { kind: 'crewHold', ref: { kind: 'crew', id } }, severity: 'amber',
    title: what, what,
    why: `${xs[0].why}: the sets are short on paper, but the crew you have are not flying enough to need more.`,
    hurt: { ...mkHurt({}), badges: [], level: 'none', text: `Not now: the hires would add about $${Math.round(pay / 1000)}K a month in pay while crew sit idle` },
    actions,
    details: [...xs.map((x) => `${x.why}.`), `The crew desk hires again once a rank flies ${UTIL_TYPICAL.hold28} h or more on average in 28 days, or fewer than two are idle.`],
    visuals: {}, terms: [],
  };
}
