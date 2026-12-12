// Crew bases: a permanent base away from home where crew live (Ryanair, easyJet and Wizz Air run dozens; an ACMI
// carrier opens one where its aircraft fly most). A base has a set-up cost and a monthly cost (crew room, base manager,
// crew control cover, airside passes, parking) through the ledger. The player hires there or moves crew there:
// volunteers go happily, others lose morale, and everyone moved gets a relocation allowance.
//
// What the engine already does for a crew member based away from home (CrewMember.base, checked over 42 days of the
// player's save with 36 first officers moved to Brussels: no new invariant error): rest at home and away, tickets home
// after a trip, leave trips and the annual leave allowance follow their own base, and per diems and hotels are paid only
// away from it. Trips are still planned from the home base (duties.ts buildTrips), standby is planned at home, and crew
// sizing counts one pool per type: crew based here fly from here on the tours stationed here, and are flown to the work
// that starts elsewhere. So a base is offered only near home (2 h of time difference at most, never a far base), where
// the home base's calendar and days off read the same.

import { AIRPORT_BY_CODE } from '../../data/airports';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { DAY, monthKey, monthStart } from '../core/time';
import type { ActionResult, CrewMember, GameState } from '../core/types';
import { hashUnit } from '../core/util';
import { usd } from '../ops/util';
import { lockOf } from '../scenario/rules';
import { farBase } from './farBase';
import { crewName } from './generate';
import { moraleShock } from './morale';
import { tzDeltaH } from './rules';
import { dropTicketsTo, recheckNext } from './roster';
import { dropStandby } from './standby';
import { crewTravelNow } from './calendar';
import { touchCrew } from './timeline';

export const CREW_BASE = {
  /** Set-up: crew room, lockers, airside passes, an office at the airport. */
  openCost: 50_000,
  /** A month: rent, a base manager, crew control cover, parking. */
  monthly: 35_000,
  /** Relocation allowance per person moved. */
  relocation: 6_000,
  /** Most crew bases besides home. */
  max: 3,
  /** Our departures from the airport over the last and next 30 days for it to be offered. */
  minFlights: 20,
  /** Most hours of time difference from home. */
  maxTzH: 2,
  /** Share of crew who would move there gladly (more among those from the base's country). */
  volunteer: 0.15,
  volunteerLocal: 0.6,
  /** Morale of crew moved against their wish, and of volunteers. */
  forced: -15,
  glad: 3,
};

/** Our crew bases besides home. Pure. */
export const crewBases = (g: GameState): string[] => (g.company.crewBases ?? []).map((b) => b.code);

/** Home first, then the crew bases. Pure. */
export const allCrewBases = (g: GameState): string[] => [g.company.homeBase, ...crewBases(g)];

export interface BaseCandidate {
  code: string;
  /** Our departures there over the last and next 30 days. */
  flights: number;
  tzH: number;
  /** Why it cannot be a base (null: it can). */
  why: string | null;
}

/** Airports we fly from most, with whether each can be a crew base. Pure. */
export function crewBaseCandidates(g: GameState): BaseCandidate[] {
  const home = g.company.homeBase;
  const have = new Set(crewBases(g));
  const n = new Map<string, number>();
  for (const f of Object.values(g.flights)) {
    if (!f.aircraftId || f.status === 'cancelled' || f.kind === 'deadhead' || f.kind === 'positioning' || f.kind === 'ferry') continue;
    if (f.std < g.now - 30 * DAY || f.std > g.now + 30 * DAY || f.from === home || have.has(f.from)) continue;
    n.set(f.from, (n.get(f.from) ?? 0) + 1);
  }
  return [...n]
    .filter(([code]) => AIRPORT_BY_CODE[code])
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 8)
    .map(([code, flights]) => {
      const tzH = tzDeltaH(home, code, g.now);
      const why = flights < CREW_BASE.minFlights ? `Only ${flights} of our flights from there in 60 days`
        : tzH > CREW_BASE.maxTzH ? `Too far: ${tzH} h time gap`
          : farBase(home, code, g.now) ? 'Too far: a long flight home'
            : null;
      return { code, flights, tzH, why };
    });
}

/** Why a crew base cannot open here now, or null. Pure. */
export function openBaseBlock(g: GameState, code: string): string | null {
  const lk = lockOf(g, 'hiring', { count: 0 });
  if (lk) return lk;
  if (code === g.company.homeBase) return 'That is our home base';
  if (crewBases(g).includes(code)) return 'Already a crew base';
  if (crewBases(g).length >= CREW_BASE.max) return `At most ${CREW_BASE.max} crew bases`;
  const c = crewBaseCandidates(g).find((x) => x.code === code);
  if (!c) return 'We do not fly from there';
  if (c.why) return c.why;
  if (g.company.cash < openCost(g)) return 'Not enough cash';
  return null;
}

/** Set-up plus the rest of this month. Pure. */
export function openCost(g: GameState): number {
  const m = monthKey(g.now);
  const share = (monthStart(m + 1) - g.now) / Math.max(1, monthStart(m + 1) - monthStart(m));
  return CREW_BASE.openCost + Math.round((CREW_BASE.monthly * share) / 100) * 100;
}

/** Opens a crew base: set-up and the rest of the month charged now. */
export function openCrewBase(g: GameState, code: string): ActionResult {
  const why = openBaseBlock(g, code);
  if (why) return { ok: false, error: why };
  const cost = openCost(g);
  (g.company.crewBases ??= []).push({ code, opened: g.now });
  post(g, 'overhead', -cost);
  const city = AIRPORT_BY_CODE[code]?.city ?? code;
  pushMessage(g, { cue: null, tone: 'good', cat: 'crew', title: `Crew base open at ${city}`, body: `${usd(cost)} to set it up. ${usd(CREW_BASE.monthly)} a month from next month. Hire there or move crew there.` });
  return { ok: true, msg: `Crew base open at ${city}` };
}

/** Crew, hires and cadets based here. Pure. */
export function basedAt(g: GameState, code: string): { crew: number; hires: number; cadets: number } {
  return {
    crew: Object.values(g.crew).filter((c) => c.base === code).length,
    hires: g.hires.filter((h) => h.base === code).length,
    cadets: (g.cadets ?? []).filter((k) => k.base === code && !k.dropped && k.joined === undefined).length,
  };
}

/** Closes an empty crew base (nobody based there, nobody joining there). */
export function closeCrewBase(g: GameState, code: string): ActionResult {
  if (!crewBases(g).includes(code)) return { ok: false, error: 'Not a crew base' };
  const b = basedAt(g, code);
  if (b.crew + b.hires + b.cadets > 0) return { ok: false, error: 'Move its crew first' };
  g.company.crewBases = (g.company.crewBases ?? []).filter((x) => x.code !== code);
  return { ok: true, msg: `Crew base at ${AIRPORT_BY_CODE[code]?.city ?? code} closed` };
}

/** Monthly (crew module): each crew base's month through the ledger. */
export function billCrewBases(g: GameState): void {
  const n = crewBases(g).length;
  if (n) post(g, 'overhead', -CREW_BASE.monthly * n);
}

/** Would move gladly (a fixed draw per person and base, not the game RNG). Pure. */
export function volunteers(g: GameState, c: CrewMember, code: string): boolean {
  const local = AIRPORT_BY_CODE[code]?.country === c.nationality;
  return hashUnit(`${g.seed}:base:${c.id}:${code}`) < (local ? CREW_BASE.volunteerLocal : CREW_BASE.volunteer);
}

/** Why a crew member cannot move to `code` now, or null. Pure. */
export function moveBlock(g: GameState, c: CrewMember, code: string): string | null {
  if (c.base === code) return 'Already based there';
  if (c.notice) return 'Leaving the company';
  if (c.status === 'joining') return 'Still joining';
  if (c.status === 'onDuty') return 'On duty';
  if (c.loc !== c.base && c.loc !== code) return 'Away from base';
  // (A standby window is at their base: one under way stays where it is. Invariant run: a move during a home standby
  // put the window at the new base while they sat at the old one.)
  if (c.standby?.some((w) => w.from <= g.now && w.to > g.now && w.calledAt === undefined)) return 'On standby now';
  return null;
}

export interface MoveRow {
  id: string;
  glad: boolean;
  why: string | null;
}

/** Everyone at another base with whether they would go and why not. Pure. */
export function baseMoveRows(g: GameState, code: string): MoveRow[] {
  return Object.values(g.crew)
    .filter((c) => c.base !== code)
    .sort((a, b) => a.last.localeCompare(b.last) || (a.id < b.id ? -1 : 1))
    .map((c) => ({ id: c.id, glad: volunteers(g, c, code), why: moveBlock(g, c, code) }));
}

/** The cost and morale of moving these crew. Pure. */
export function baseMoveQuote(g: GameState, ids: string[], code: string): { n: number; glad: number; forced: number; cost: number } {
  const ok = ids.map((id) => g.crew[id]).filter((c): c is CrewMember => !!c && !moveBlock(g, c, code));
  const glad = ok.filter((c) => volunteers(g, c, code)).length;
  return { n: ok.length, glad, forced: ok.length - glad, cost: ok.length * CREW_BASE.relocation };
}

/**
 * Moves crew to a crew base: their base changes now, the relocation allowance is paid, morale moves (volunteers up,
 * the others down). They keep the work they have: once it is done, the daily run sends them to their new base by ticket
 * (roster.ts sendStrandedHome), and from then on trips end there.
 */
export function moveToBase(g: GameState, ids: string[], code: string): ActionResult {
  if (!allCrewBases(g).includes(code)) return { ok: false, error: 'Not one of our crew bases' };
  const list = ids.map((id) => g.crew[id]).filter((c): c is CrewMember => !!c && !moveBlock(g, c, code));
  if (!list.length) return { ok: false, error: 'Nobody can move now' };
  const q = baseMoveQuote(g, list.map((c) => c.id), code);
  if (g.company.cash < q.cost) return { ok: false, error: 'Not enough cash' };
  for (const c of list) {
    const glad = volunteers(g, c, code);
    // Standby still to come was planned at the old base: given up (the roster plans it again).
    dropStandby(g, c, g.now, Infinity);
    const morale = glad ? CREW_BASE.glad : CREW_BASE.forced;
    // Crew planning round: kept until they are there, so the move can be called off (Crew › Plans).
    if (c.loc === code) delete c.baseMove;
    else c.baseMove = { from: c.base, at: g.now, cost: CREW_BASE.relocation, morale };
    c.base = code;
    moraleShock(g, c, 'base', morale);
  }
  post(g, 'hiring', -q.cost);
  touchCrew(g);
  const city = AIRPORT_BY_CODE[code]?.city ?? code;
  pushMessage(g, {
    cue: null, tone: q.forced ? 'warn' : 'good', cat: 'crew', title: `${list.length} crew moved to ${city}`,
    body: `${list.slice(0, 6).map(crewName).join(', ')}${list.length > 6 ? ` and ${list.length - 6} more` : ''}. ${usd(q.cost)} in relocation. ${q.forced ? `${q.forced} did not want to go.` : 'All went gladly.'}`,
    ref: { kind: 'crew', id: list[0].id },
  });
  return { ok: true, msg: `${list.length} crew now based at ${city}` };
}

// ---------- a move called off (Crew › Plans) ----------

/** A base move still to travel: under way until they are at the new base. Pure. */
export function baseMoveOpen(c: CrewMember): boolean {
  return !!c.baseMove && c.baseMove.from !== c.base && c.loc !== c.base;
}

/** Why a base move cannot be called off now, or null (they have not left the old base yet). Pure. */
export function cancelMoveBlock(g: GameState, c: CrewMember): string | null {
  const m = c.baseMove;
  if (!m || !baseMoveOpen(c)) return 'No move under way';
  if (c.notice) return 'Leaving the company';
  if (c.status === 'onDuty') return 'On duty';
  if (c.loc !== m.from || crewTravelNow(g, c)) return `Already on the way to ${AIRPORT_BY_CODE[c.base]?.city ?? c.base}`;
  return null;
}

/**
 * Calls a base move off before they leave: they stay based at the old base, the relocation allowance comes back
 * through the ledger, the morale the move gave or took is undone, standby planned at the new base and a ticket there
 * are dropped, and their next trip is checked again from where they are.
 */
export function cancelBaseMove(g: GameState, crewId: string): ActionResult<{ refund: number }> {
  const c = g.crew[crewId];
  if (!c) return { ok: false, error: 'Crew member not found' };
  const why = cancelMoveBlock(g, c);
  if (why) return { ok: false, error: why };
  const m = c.baseMove!;
  const to = c.base;
  dropStandby(g, c, g.now, Infinity);
  dropTicketsTo(g, c.id, to);
  c.base = m.from;
  delete c.baseMove;
  delete c.homeWhy;
  moraleShock(g, c, 'base', -m.morale);
  if (m.cost) post(g, 'hiring', m.cost);
  touchCrew(g);
  recheckNext(g, [c.id]);
  const city = AIRPORT_BY_CODE[m.from]?.city ?? m.from;
  pushMessage(g, {
    cue: null, tone: 'info', cat: 'crew', title: `${crewName(c)} stays at ${city}`,
    body: `The move to ${AIRPORT_BY_CODE[to]?.city ?? to} is off. ${usd(m.cost)} relocation back.`, ref: { kind: 'crew', id: c.id },
  });
  return { ok: true, msg: `${crewName(c)} stays at ${city}`, data: { refund: m.cost } };
}

/** Daily: a base move is done once they are at the new base (or the base changed again). */
export function dailyBaseMoves(g: GameState): void {
  for (const c of Object.values(g.crew)) if (c.baseMove && !baseMoveOpen(c)) delete c.baseMove;
}
