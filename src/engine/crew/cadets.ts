// Cadet academy: the airline sponsors pilot cadets with no hours through an integrated ATPL course and a type rating,
// then they join as first officers on a junior pay step and a 5-year training bond. Real programmes (Lufthansa's
// European Flight Academy, Aer Lingus and easyJet cadet schemes with CAE or L3Harris) run 18 to 24 months from the
// assessment day to the line and cost the sponsor about EUR 80,000 to 110,000 per cadet. Selection takes a few weeks
// (assessment and a Class 1 medical), ATPL theory 14 exams in about six months, flight school (CPL, instrument rating,
// multi-engine, MCC) about eight, and the type rating with base training two to three. Integrated courses lose about
// one cadet in ten, most at selection. A cadet joins with about 250 hours.
//
// Cadets are not crew while they train: they live in g.cadets, never in g.crew, so rostering, staffing, morale and the
// invariants never see them. Each stage is paid when it starts, through the ledger ('training'). A dropout is drawn at
// the end of each stage from the game RNG. On the day they finish they join as available first officers at their base.

import { ACMI_TYPES_LIST, type RatingFamily } from '../../data/acmiTypes';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { chance, int } from '../core/rng';
import { DAY, dayStart, fmtDate, monthKey, yearOf } from '../core/time';
import type { ActionResult, Cadet, CadetStage, CrewMember, GameState, Minute } from '../core/types';
import { crewTypeBlock } from '../leasing/aoc';
import { lockOf } from '../scenario/rules';
import { usd } from '../ops/util';
import { CADET_PAY_STEP, crewName, crewPay, makeCrewMember } from './generate';
import { touchCrew } from './timeline';
import { allCrewBases } from './crewBase';
import { issueStaffNo } from './staffNo';

export interface CadetStageDef {
  kind: CadetStage;
  label: string;
  days: number;
  /** Paid when the stage starts. */
  cost: number;
  /** Chance of leaving the course at the end of the stage. */
  drop: number;
}

/** The programme: about 17 months and USD 90,000 a cadet. */
export const CADET = {
  stages: [
    { kind: 'selection', label: 'Selection', days: 30, cost: 4_000, drop: 0.08 },
    { kind: 'theory', label: 'ATPL theory', days: 180, cost: 20_000, drop: 0.03 },
    { kind: 'flying', label: 'Flight school', days: 240, cost: 46_000, drop: 0.04 },
    { kind: 'type', label: 'Type rating', days: 75, cost: 20_000, drop: 0.01 },
  ] as CadetStageDef[],
  /** Most cadets in one intake. */
  maxIntake: 12,
  /** Hours at joining (integrated ATPL about 200 h, plus the simulator and base training). */
  hours: [235, 265] as [number, number],
  /** Junior first officer pay: this share of the first officer scale for the first months on the line. */
  payStep: CADET_PAY_STEP,
  stepMonths: 24,
  /** Training bond (years): resignations are rarer (BAL.conv.bondFactor) and a leaver repays the unexpired share. */
  bondYears: 5,
  /** Joined or dropped cadets stay listed this long. */
  keepDays: 60,
};

/** The programme's total per cadet. */
export const cadetCost = (): number => CADET.stages.reduce((s, x) => s + x.cost, 0);

export interface CadetQuoteStage {
  kind: CadetStage;
  label: string;
  from: Minute;
  to: Minute;
  cost: number;
}

export interface CadetQuote {
  stages: CadetQuoteStage[];
  joinAt: Minute;
  /** For the whole intake. */
  total: number;
  /** Charged today (the first stage, for the whole intake). */
  now: number;
  /** Expected to finish (after the stage dropouts). */
  expected: number;
}

/** The stages and dates of an intake starting tomorrow, and its cost. Pure. */
export function cadetQuote(g: GameState, count: number): CadetQuote {
  const n = Math.max(0, Math.floor(count));
  let t = dayStart(g.now) + DAY;
  const stages: CadetQuoteStage[] = CADET.stages.map((s) => {
    const x = { kind: s.kind, label: s.label, from: t, to: t + s.days * DAY, cost: s.cost * n };
    t = x.to;
    return x;
  });
  const stay = CADET.stages.reduce((p, s) => p * (1 - s.drop), 1);
  return { stages, joinAt: t, total: cadetCost() * n, now: CADET.stages[0].cost * n, expected: Math.round(n * stay * 10) / 10 };
}

/** Pilot type families a cadet can be trained on: those of our fleet first, then the rest (types off our AOC last). Pure. */
export function cadetFamilies(g: GameState): RatingFamily[] {
  const fleet = [...new Set(Object.values(g.fleet).map((a) => ACMI_TYPES_LIST.find((t) => t.id === a.typeId)?.family).filter((f): f is RatingFamily => !!f))];
  const all = [...new Set(ACMI_TYPES_LIST.map((t) => t.family))];
  const list = [...fleet, ...all.filter((f) => !fleet.includes(f))];
  return [...list.filter((f) => !crewTypeBlock(g, f)), ...list.filter((f) => crewTypeBlock(g, f))];
}

export interface CadetRequest {
  family: RatingFamily;
  count: number;
  /** Their base once they join (absent: home base). */
  base?: string;
}

/** Why an intake cannot start, or null. Pure. */
export function cadetBlock(g: GameState, r: CadetRequest): string | null {
  const n = Math.floor(r.count);
  const lk = lockOf(g, 'hiring', { count: n });
  if (lk) return lk;
  if (n < 1 || n > CADET.maxIntake) return `Sponsor between 1 and ${CADET.maxIntake} cadets at a time`;
  if (!ACMI_TYPES_LIST.some((t) => t.family === r.family)) return 'Unknown type family';
  const base = r.base ?? g.company.homeBase;
  if (!AIRPORT_BY_CODE[base]) return 'Unknown base';
  if (!allCrewBases(g).includes(base)) return 'Not one of our crew bases';
  const why = crewTypeBlock(g, r.family);
  if (why) return why;
  if (g.company.cash < cadetQuote(g, n).now) return 'Not enough cash';
  return null;
}

/** Enrols an intake: the cadets' names, their stage dates, the first stage charged today. */
export function enrolCadets(g: GameState, r: CadetRequest): ActionResult<{ ids: string[] }> {
  const why = cadetBlock(g, r);
  if (why) return { ok: false, error: why };
  const n = Math.floor(r.count);
  const q = cadetQuote(g, n);
  const base = r.base ?? g.company.homeBase;
  const list = (g.cadets ??= []);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    // (A first officer's name and morale, drawn now from the game RNG; the record is not crew until they join.)
    const c = makeCrewMember(g, 'FO', r.family, base, 'joining');
    list.push({
      id: c.id, first: c.first, last: c.last, nationality: c.nationality, languages: c.languages, morale: c.morale,
      family: r.family, base, intake: g.now, ends: q.stages.map((s) => s.to), stage: 0, paid: CADET.stages[0].cost,
    });
    ids.push(c.id);
  }
  post(g, 'training', -q.now);
  return { ok: true, msg: `${n} cadet${n === 1 ? '' : 's'} sponsored · first officers from ${fmtDate(q.joinAt)}`, data: { ids } };
}

/** Cadets still training (not joined, not dropped). Pure. */
export const cadetsTraining = (g: GameState): Cadet[] => (g.cadets ?? []).filter((k) => !k.dropped && k.joined === undefined);

/** Share of the whole course done (0 to 1). Pure. */
export function cadetProgress(g: GameState, k: Cadet): number {
  const end = k.ends[k.ends.length - 1];
  if (k.joined !== undefined) return 1;
  const at = k.dropped ? k.dropped.at : g.now;
  return Math.max(0, Math.min(1, (at - k.intake) / Math.max(1, end - k.intake)));
}

/** The stage under way: its index, label, start and end. Pure. */
export function cadetStageNow(k: Cadet): { i: number; label: string; from: Minute; to: Minute } {
  const i = Math.min(k.stage, CADET.stages.length - 1);
  return { i, label: CADET.stages[i].label, from: i ? k.ends[i - 1] : k.intake, to: k.ends[i] };
}

/** The new first officer a cadet becomes on the day they join. */
function joinCadet(g: GameState, k: Cadet): CrewMember {
  const c: CrewMember = {
    id: k.id, first: k.first, last: k.last, nationality: k.nationality, role: 'FO', ratings: [k.family], languages: [...k.languages],
    base: k.base, loc: k.base, status: 'available', restUntil: g.now, log: [], blockYear: 0, blockYearOf: yearOf(g.now), lastRecovery: g.now,
    awaySince: null, morale: k.morale, fatigue: 0, salary: 0, hired: g.now, discretion: 0, totalHours: int(g, CADET.hours[0], CADET.hours[1]),
    twoDays: { 0: monthKey(g.now) }, payFrom: g.now,
    bondUntil: g.now + Math.round(CADET.bondYears * 365.25) * DAY,
    cadet: { cost: k.paid, joined: g.now, stepUntil: g.now + Math.round(CADET.stepMonths * 30.44) * DAY },
  };
  c.salary = crewPay(g, c);
  g.crew[c.id] = c;
  // v0.29.1 the next staff number, from the day they join.
  issueStaffNo(g, c);
  return c;
}

/**
 * Daily: stages that ended move on (a dropout drawn from the game RNG at each stage's end, the next stage charged as
 * it starts), cadets who finished join as first officers, junior pay steps that ended move to the full scale, and old
 * records go. One Inbox line per kind of news a day.
 */
export function dailyCadets(g: GameState): void {
  const list = g.cadets;
  if (list?.length) {
    const joined: Cadet[] = [];
    const dropped: Cadet[] = [];
    const moved = new Map<number, number>();
    let charged = 0;
    for (const k of list) {
      while (!k.dropped && k.joined === undefined && k.stage < CADET.stages.length && k.ends[k.stage] <= g.now) {
        if (chance(g, CADET.stages[k.stage].drop)) {
          k.dropped = { at: g.now, stage: k.stage };
          dropped.push(k);
          break;
        }
        k.stage++;
        if (k.stage < CADET.stages.length) {
          const cost = CADET.stages[k.stage].cost;
          k.paid += cost;
          charged += cost;
          moved.set(k.stage, (moved.get(k.stage) ?? 0) + 1);
        } else {
          k.joined = g.now;
          joinCadet(g, k);
          joined.push(k);
        }
      }
    }
    if (charged) post(g, 'training', -charged);
    if (joined.length) {
      touchCrew(g);
      const n = joined.length;
      pushMessage(g, {
        tone: 'good', cat: 'crew', cue: 'crewJoined', title: `${n} cadet${n === 1 ? '' : 's'} joined as first officer${n === 1 ? '' : 's'}`,
        body: `${joined.map((k) => `${k.first} ${k.last}`).join(', ')} finished the ${[...new Set(joined.map((k) => k.family))].join(' and ')} type rating and fly from ${[...new Set(joined.map((k) => k.base))].join(' and ')} from today. Bonded for ${CADET.bondYears} years.`,
        ref: { kind: 'crew', id: joined[0].id },
      });
    }
    for (const [stage, n] of moved) {
      pushMessage(g, {
        cue: null, tone: 'info', cat: 'crew', title: `${n} cadet${n === 1 ? '' : 's'} started ${CADET.stages[stage].label.toLowerCase()}`,
        body: `${usd(CADET.stages[stage].cost * n)} paid to the school.`,
      });
    }
    if (dropped.length) {
      const n = dropped.length;
      pushMessage(g, {
        tone: 'warn', cat: 'crew', title: `${n} cadet${n === 1 ? '' : 's'} left the course`,
        body: `${dropped.map((k) => `${k.first} ${k.last} (${CADET.stages[k.dropped!.stage].label.toLowerCase()})`).join(', ')}. Nothing more is paid for ${n === 1 ? 'them' : 'these cadets'}.`,
      });
    }
    g.cadets = list.filter((k) => g.now - (k.joined ?? k.dropped?.at ?? g.now) < CADET.keepDays * DAY);
  }
  // The junior pay step ends: the full first officer scale from today.
  const up: CrewMember[] = [];
  for (const c of Object.values(g.crew)) {
    if (!c.cadet || g.now < c.cadet.stepUntil) continue;
    const pay = crewPay(g, c);
    if (pay > c.salary && c.role === 'FO') {
      c.salary = pay;
      up.push(c);
    }
  }
  if (up.length) {
    pushMessage(g, {
      cue: null, tone: 'info', cat: 'crew', title: `${up.length} former cadet${up.length === 1 ? '' : 's'} on full first officer pay`,
      body: `${up.map(crewName).join(', ')} finished the junior pay step.`,
    });
  }
}

/**
 * Crew planning round: the airline stops sponsoring these cadets (Crew › Plans). The stage under way was paid when it
 * began and is not refunded; nothing more is paid. They leave the course today and are listed as left. Returns how
 * many stopped and what that saves.
 */
export function stopCadets(g: GameState, ids: string[]): ActionResult<{ stopped: number; saved: number }> {
  const list = cadetsTraining(g).filter((k) => ids.includes(k.id));
  if (!list.length) return { ok: false, error: 'No cadets in training' };
  let saved = 0;
  for (const k of list) {
    saved += cadetCost() - k.paid;
    k.dropped = { at: g.now, stage: Math.min(k.stage, CADET.stages.length - 1), byUs: true };
  }
  const n = list.length;
  pushMessage(g, {
    cue: null, tone: 'info', cat: 'crew', title: `${n} cadet${n === 1 ? '' : 's'} no longer sponsored`,
    body: `${list.map((k) => `${k.first} ${k.last}`).join(', ')} left the course. ${usd(saved)} not paid for the stages still to come.`,
  });
  return { ok: true, msg: `${n} cadet${n === 1 ? '' : 's'} stopped · ${usd(saved)} saved`, data: { stopped: n, saved } };
}

// (The bond's repayment on a resignation, bondRepay and collectBond, lives in morale.ts with the resignation.)
export { bondRepay } from './morale';

/** The FO scale a cadet's type pays (for the dialog). Pure. */
export const cadetSalary = (g: GameState, family: RatingFamily): { full: number; junior: number } => {
  const full = crewPay(g, { role: 'FO', ratings: [family] });
  return { full, junior: Math.round((full * CADET.payStep) / 100) * 100 };
};

