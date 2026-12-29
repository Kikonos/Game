// Exits round: union talks and strikes. Every two years the crew unions (by the home country: data/unions.ts) and
// the company sit down for a new company agreement. A decision card offers a rise across the pay scales, a smaller
// rise traded for more annual leave, or a refusal. A refusal raises the strike risk and goes to a ballot; a strike is
// announced with the legal notice and lasts a day, when half the cabin crew at base stay home: their trips are crewed
// again where the roster can, and the legs left short take the usual road (the crew-short card: sub-charter or cancel).
// The company can settle at any time before the strike ends: the rise is paid and the strike is called off.
//
// Deterministic: dates and ballots are side draws keyed by the save's seed (core/util hashUnit), so the game's RNG
// stream is untouched. The state is g.union (absent on older saves: made on the first day that reads it).
//
// API: ensureUnion, unionView, dailyUnion, monthlyUnion, resolveUnion (decision resolver), settleUnion,
// bumpUnionRisk, payScaleOnLoad, cabinFlatOnLoad, unionPayroll.

import { AIRPORT_BY_CODE } from '../../data/airports';
import { homeUnions } from '../../data/unions';
import { BAL } from '../core/balance';
import { pushDecision, pushMessage } from '../core/messages';
import { isPilot } from '../core/perf';
import { DAY, fmtDate } from '../core/time';
import type { ActionResult, Decision, GameState, Minute, UnionState } from '../core/types';
import { clamp, hashUnit } from '../core/util';
import { crewPay, scaleBase } from './generate';
import { moraleShock } from './morale';
import { autoRosterFill, removeCrew } from './roster';
import { crewIx, touchCrew } from './timeline';

const U = () => BAL.union;
const MONTH = 30.44 * DAY;

/** The union state, made on first read: talks 6–12 months on (a side draw keyed by the seed). */
export function ensureUnion(g: GameState): UnionState {
  if (g.union) return g.union;
  const [a, b] = U().firstMonths;
  const months = a + hashUnit(`${g.seed}:union:first`) * (b - a);
  g.union = { next: Math.floor((g.now + months * MONTH) / DAY) * DAY, round: 0, rise: 1, paid: 1, leaveDays: 0, risk: U().baseRisk };
  return g.union;
}

/** Monthly payroll with on-costs (crew on the books, joiners aside): what a rise is a share of. Pure. */
/** v0.30.10 the player's unions [pilots, cabin crew], by the home base's country. */
export const unionNames = (g: GameState): [string, string] => homeUnions(AIRPORT_BY_CODE[g.company.homeBase]?.country);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function unionPayroll(g: GameState): number {
  let s = 0;
  for (const c of Object.values(g.crew)) if (c.status !== 'joining') s += c.salary;
  return Math.round(s * (1 + BAL.onCosts));
}

export type UnionChoice = 'rise' | 'trade' | 'refuse';

export interface UnionOption {
  id: UnionChoice;
  label: string;
  /** Pay rise across the scales, %; extra leave days a year. */
  pct: number;
  leave: number;
  /** Cost a month (pay and the leave's cover), USD. */
  cost: number;
  /** Morale for every crew member. */
  morale: number;
  /** Strike risk after it, 0–100. */
  risk: number;
}

/** The rise the unions ask (a point more when the risk is high: redundancies, a refusal). */
const askPct = (u: UnionState) => U().rise + (u.risk >= 50 ? 1 : 0);

/** The three options on the table now, with their cost and effects. Pure (but for making g.union). */
export function unionOptions(g: GameState): UnionOption[] {
  const u = ensureUnion(g);
  const M = unionPayroll(g);
  const ask = askPct(u);
  // A day of leave costs about a working day's cover a year: payroll × days / 220 a month.
  const leaveCost = (d: number) => (M * d) / 220;
  return [
    { id: 'rise', label: `${ask}% pay rise`, pct: ask, leave: 0, cost: Math.round((M * ask) / 100), morale: U().moraleRise, risk: U().baseRisk },
    { id: 'trade', label: `${U().tradeRise}% and ${U().tradeLeave} more days off`, pct: U().tradeRise, leave: U().tradeLeave, cost: Math.round((M * U().tradeRise) / 100 + leaveCost(U().tradeLeave)), morale: U().moraleTrade, risk: U().baseRisk },
    { id: 'refuse', label: 'Refuse', pct: 0, leave: 0, cost: 0, morale: U().moraleRefuse, risk: Math.min(100, u.risk + U().refuseRisk) },
  ];
}

export interface UnionView {
  state: UnionState;
  /** What is happening now. */
  phase: 'calm' | 'talks' | 'ballot' | 'strikeCalled' | 'strike';
  /** Days to the next talks (calm), the ballot, or the strike. */
  next: Minute;
  options: UnionOption[];
  /** The rise agreed so far, %; extra leave days. */
  risePct: number;
  /** Settling now: the rise on the table and its cost a month (null when there is nothing to settle). */
  settle: UnionOption | null;
}

/** The union card's view. Pure (but for making g.union). */
export function unionView(g: GameState): UnionView {
  const u = ensureUnion(g);
  const options = unionOptions(g);
  const phase: UnionView['phase'] = u.strike ? (g.now >= u.strike.from ? 'strike' : 'strikeCalled') : u.ballot !== undefined ? 'ballot' : u.open ? 'talks' : 'calm';
  const next = u.strike ? (phase === 'strike' ? u.strike.to : u.strike.from) : u.ballot ?? (u.open ? u.open.at : u.next);
  return { state: u, phase, next, options, risePct: Math.round((u.rise - 1) * 1000) / 10, settle: phase === 'calm' ? null : options[0] };
}

const logIt = (u: UnionState, at: Minute, what: NonNullable<UnionState['log']>[number]['what'], pct?: number) => {
  const l = (u.log ??= []);
  l.push(pct === undefined ? { at, what } : { at, what, pct });
  if (l.length > 6) l.splice(0, l.length - 6);
};

/** Morale for everyone on the books (not on notice, not joining). */
function moraleAll(g: GameState, v: number): void {
  for (const c of Object.values(g.crew)) if (c.status !== 'joining') moraleShock(g, c, 'union', v);
}

/** Talks open: the decision card. */
function openTalks(g: GameState): void {
  const u = ensureUnion(g);
  const opts = unionOptions(g);
  const k = (v: number) => `$${Math.round(v / 1000)}K`;
  const sign = (v: number) => (v > 0 ? `+${v}` : `−${Math.abs(v)}`);
  const expires = g.now + U().answerDays * DAY;
  const d = pushDecision(g, {
    kind: 'unionTalks',
    title: 'Union talks: new company agreement',
    body: `${cap(unionNames(g)[0])} and ${unionNames(g)[1]} want a new agreement for the next two years. Answer by ${fmtDate(expires)}.`,
    options: opts.map((o) => ({
      id: o.id, label: o.label,
      desc: o.id === 'rise' ? 'On every pay scale and cabin rate from next month.' : o.id === 'trade' ? 'A smaller rise, more leave from next year.' : 'No deal. The unions may ballot for a strike.',
      tone: o.id === 'refuse' ? 'bad' : o.id === 'rise' ? 'good' : undefined,
      chips: [o.cost ? `${k(o.cost)} a month` : '$0', `Morale ${sign(o.morale)}`, `Strike risk ${o.risk}%`],
    })),
    defaultOption: 'rise',
    expires,
    data: { paced: true, round: u.round + 1, ...Object.fromEntries(opts.flatMap((o) => [[`cost_${o.id}`, o.cost], [`morale_${o.id}`, o.morale], [`risk_${o.id}`, o.risk]])) },
  });
  u.open = { at: expires, decisionId: d.id };
}

/** An agreement signed: the rise on the scales (paid from next month), leave days, morale; next talks in two years. */
function agree(g: GameState, o: UnionOption): void {
  const u = ensureUnion(g);
  u.rise = Math.round(u.rise * (1 + o.pct / 100) * 10000) / 10000;
  u.leaveDays += o.leave;
  u.round++;
  u.risk = U().baseRisk;
  u.next = Math.floor((g.now + U().everyMonths * MONTH) / DAY) * DAY;
  delete u.open;
  delete u.ballot;
  moraleAll(g, o.morale);
  logIt(u, g.now, o.id === 'trade' ? 'trade' : 'rise', o.pct);
}

/** Decision resolver ('unionTalks', 'unionStrike'). */
export function resolveUnion(g: GameState, d: Decision, opt: string): ActionResult {
  const u = ensureUnion(g);
  if (d.kind === 'unionStrike') {
    if (opt === 'hold') return { ok: true, msg: 'The strike goes ahead' };
    return settleUnion(g);
  }
  const o = unionOptions(g).find((x) => x.id === opt);
  if (!o) return { ok: false, error: 'Unknown option' };
  if (o.id !== 'refuse') {
    agree(g, o);
    pushMessage(g, { tone: 'good', cat: 'crew', title: 'Company agreement signed', body: o.leave ? `${o.pct}% on every pay scale and cabin rate from next month and ${o.leave} more days of leave a year from next year.` : `${o.pct}% on every pay scale and cabin rate from next month. Next talks in two years.` });
    return { ok: true, msg: 'Agreement signed' };
  }
  u.risk = o.risk;
  u.ballot = g.now + U().ballotDays * DAY;
  u.next = Math.floor((g.now + U().refuseMonths * MONTH) / DAY) * DAY;
  delete u.open;
  moraleAll(g, o.morale);
  logIt(u, g.now, 'refuse');
  pushMessage(g, { tone: 'warn', cat: 'crew', title: 'Union talks failed', body: `The unions ballot their members on ${fmtDate(u.ballot)}. Strike risk ${u.risk}%. You can still settle on the Crew › Pay page.` });
  return { ok: true, msg: 'No deal' };
}

/**
 * Settle now (talks open, a ballot or a strike called or running): the rise on the table is signed, the strike called
 * off and its crew back on the roster.
 */
export function settleUnion(g: GameState): ActionResult {
  const v = unionView(g);
  if (!v.settle) return { ok: false, error: 'Nothing to settle' };
  const u = v.state;
  const open = u.open ? g.decisions.find((d) => d.id === u.open!.decisionId) : undefined;
  if (open) g.decisions.splice(g.decisions.indexOf(open), 1);
  const s = u.strike;
  agree(g, v.settle);
  if (s) {
    delete u.strike;
    for (const id of s.crewIds) {
      const c = g.crew[id];
      if (!c?.blocks) continue;
      c.blocks = c.blocks.filter((b) => !(b.strike && b.from >= g.now)).map((b) => (b.strike && b.to > g.now ? { ...b, to: g.now } : b));
    }
    const card = g.decisions.find((d) => d.kind === 'unionStrike');
    if (card) g.decisions.splice(g.decisions.indexOf(card), 1);
    logIt(u, g.now, 'settle', v.settle.pct);
    touchCrew(g);
    autoRosterFill(g, { from: g.now });
  }
  pushMessage(g, { tone: 'good', cat: 'crew', title: s ? 'Strike called off' : 'Company agreement signed', body: `${v.settle.pct}% on every pay scale and cabin rate from next month.${s ? ' Crew are back on the roster.' : ''}` });
  return { ok: true, msg: s ? 'Strike called off' : 'Agreement signed' };
}

/** Exits round: redundancies and dismissals make the unions wary (strike risk up, capped at 100). */
export function bumpUnionRisk(g: GameState, pts: number): void {
  const u = ensureUnion(g);
  u.risk = clamp(Math.round(u.risk + pts), 0, 100);
}

/** Cabin crew who could walk out: at work, not on notice, and on no trip that spans the strike's start. */
function strikers(g: GameState, from: Minute, round: number): string[] {
  const ix = crewIx(g);
  const out: string[] = [];
  for (const c of Object.values(g.crew).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (isPilot(c.role) || c.notice || c.status === 'joining' || c.loc !== c.base) continue;
    if ((ix.pairingsOf.get(c.id) ?? []).some((p) => p.status !== 'done' && p.status !== 'broken' && p.start < from && Math.max(p.end, p.tour?.to ?? 0) > from)) continue;
    if (c.blocks?.some((b) => b.from < from + DAY && b.to > from)) continue;
    if (hashUnit(`${g.seed}:strike:${round}:${c.id}`) < U().share) out.push(c.id);
  }
  return out;
}

/** A strike called: notice, the crew who walk out (taken off their work in the window now), the Inbox and a card. */
function callStrike(g: GameState): void {
  const u = ensureUnion(g);
  const from = Math.ceil((g.now + U().noticeDays * DAY) / DAY) * DAY;
  const to = from + U().strikeDays * DAY;
  const ids = strikers(g, from, u.round + 1);
  u.strike = { called: g.now, from, to, crewIds: ids };
  delete u.ballot;
  let short = 0;
  for (const id of ids) {
    const c = g.crew[id];
    (c.blocks ??= []).push({ from, to, why: 'leave', strike: true });
    short += removeCrew(g, id, from, to, 'On strike').uncovered.length;
  }
  moraleAll(g, U().moraleStrike);
  touchCrew(g);
  const s = unionOptions(g)[0];
  pushMessage(g, {
    tone: 'bad', cat: 'crew', title: `Cabin crew strike on ${fmtDate(from)}`,
    body: `${cap(unionNames(g)[1])} called a ${U().strikeDays * 24}-hour strike. ${ids.length} cabin crew stay home. Trips are crewed again where possible${short ? `. ${short} leg${short === 1 ? '' : 's'} still short: sub-charter or cancel them` : ''}. Settle to call it off.`,
  });
  pushDecision(g, {
    kind: 'unionStrike', title: `Strike on ${fmtDate(from)}`,
    body: `${ids.length} cabin crew walk out for ${U().strikeDays * 24} hours. Settle now and it is called off.`,
    options: [
      { id: 'settle', label: `Settle: ${s.pct}% rise`, desc: 'The strike is called off. Crew back on the roster.', tone: 'good', chips: [`$${Math.round(s.cost / 1000)}K a month`, `Morale +${s.morale}`, 'No strike'] },
      { id: 'hold', label: 'Let it go ahead', desc: 'Short legs need a sub-charter or cancel.', tone: 'bad', chips: ['$0 now', `${ids.length} cabin crew out`] },
    ],
    defaultOption: 'hold', expires: from, data: { paced: true, strikers: ids.length, cost_settle: s.cost },
  });
}

/** Daily: talks open on their date, a ballot is counted, a strike ends. */
export function dailyUnion(g: GameState): void {
  const u = ensureUnion(g);
  // A game played on under this build needs no load migration (its crews were paid by the steps, the cabin flat).
  g.stats.payScaleOnLoad ??= true;
  g.stats.cabinFlatOnLoad ??= true;
  if (u.open && !g.decisions.some((d) => d.id === u.open!.decisionId) && g.now > u.open.at) delete u.open;
  if (u.strike && g.now >= u.strike.to) {
    logIt(u, u.strike.from, 'strike');
    delete u.strike;
    pushMessage(g, { tone: 'info', cat: 'crew', title: 'Strike over', body: `Crew are back at work. Talks open again ${fmtDate(u.next)}.` });
  }
  if (u.ballot !== undefined && g.now >= u.ballot) {
    if (hashUnit(`${g.seed}:ballot:${u.round}:${u.ballot}`) * 100 < u.risk) callStrike(g);
    else {
      delete u.ballot;
      u.risk = Math.max(U().baseRisk, u.risk - 15);
      logIt(u, g.now, 'ballotFail');
      pushMessage(g, { tone: 'info', cat: 'crew', title: 'No strike: the ballot fell short', body: `Talks open again ${fmtDate(u.next)}.` });
    }
  }
  if (!u.open && u.ballot === undefined && !u.strike && g.now >= u.next) openTalks(g);
}

/** Month end: the strike risk eases. */
export function monthlyUnion(g: GameState): void {
  const u = ensureUnion(g);
  if (u.ballot === undefined && !u.strike) u.risk = Math.max(U().baseRisk, u.risk - U().riskDecay);
}

/**
 * Load, once a save: crew move onto the pay scale's steps. Pay above their step is kept (payKeep), so nobody's pay is
 * cut; pay below it rises to the step now.
 */
export function payScaleOnLoad(g: GameState): number {
  if (g.stats.payScaleOnLoad) return 0;
  g.stats.payScaleOnLoad = true;
  let up = 0;
  for (const c of Object.values(g.crew)) {
    const due = crewPay(g, { ...c, payKeep: undefined });
    if (c.salary > due) c.payKeep = { pay: c.salary, role: c.role, base: scaleBase(g, c) };
    else if (c.salary < due) {
      c.salary = due;
      up++;
    }
  }
  if (up) pushMessage(g, { tone: 'info', cat: 'crew', title: 'Pay scales with steps', body: `Pilot pay now rises with years served. ${up} crew moved up to their step. Nobody's pay went down.` });
  return up;
}

/**
 * Courses round, load once a save: cabin crew and pursers onto one flat rate each (no steps). Pay above the rate is
 * kept (payKeep, the higher of what they earn and any pay kept before), so nobody's pay is cut; pay below it rises to
 * the rate now. Returns how many keep pay above it.
 */
export function cabinFlatOnLoad(g: GameState): number {
  if (g.stats.cabinFlatOnLoad) return 0;
  g.stats.cabinFlatOnLoad = true;
  let kept = 0;
  let up = 0;
  for (const c of Object.values(g.crew)) {
    if (c.role !== 'CC' && c.role !== 'PUR') continue;
    const due = crewPay(g, { ...c, payKeep: undefined });
    const base = scaleBase(g, c);
    const had = c.payKeep && c.payKeep.role === c.role && c.payKeep.base === base ? c.payKeep.pay : 0;
    const pay = Math.max(c.salary, had);
    if (pay > due) {
      c.payKeep = { pay, role: c.role, base };
      kept++;
    } else {
      delete c.payKeep;
      if (c.salary < due) {
        c.salary = due;
        up++;
      }
    }
  }
  if (kept || up) pushMessage(g, { tone: 'info', cat: 'crew', title: 'Cabin crew on one flat rate', body: `Cabin crew and pursers now earn one rate each, raised by union deals. Pilots keep their scales. ${kept ? `${kept} keep their higher pay. ` : ''}Nobody's pay went down.` });
  return kept;
}
