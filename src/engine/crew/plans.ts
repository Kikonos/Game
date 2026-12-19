// Crew planning round (the player: "somewhere where I can see planned/scheduled/current upgrades or moves and the
// ability to cancel them"): one list of everything booked or under way for crew, for Crew › Plans. Each row says who,
// what, from and to, its dates and how far along it is; each can be called off through the engine function that owns
// it, after a quote of what that costs and what happens to the person:
// - conversion classes (type conversions, Move crew, the class planner): cancelConversion, 100 / 50 / 0 % refunded;
// - the next instalment of a class plan (not booked yet): the reminder goes;
// - command and purser courses, Category C airport training: cancelCourse here (all of the fee back before the first
//   day, nothing once begun; the person stays in their rank, an upgrade called off costs them some career morale);
// - base moves not yet travelled: cancelBaseMove (crew/crewBase.ts), the relocation back;
// - cadet intakes: stopCadets (crew/cadets.ts), the stage under way is not refunded;
// - recurrent check days: moveCheckDay (crew/recurrent.ts), a check is the law so the next free day is booked.
// Read APIs are pure; cancelPlan is the one write and goes through the ledger.

import { BAL } from '../core/balance';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { isPilot } from '../core/perf';
import { DAY, fmtDay } from '../core/time';
import type { ActionResult, CrewMember, GameState, Minute, Role, TrainingItem } from '../core/types';
import { usd } from '../ops/util';
import type { RatingFamily } from '../../data/acmiTypes';
import { catCCity } from './airportQual';
import { afterPhase } from './courseStart';
import { cadetCost, cadetsTraining, cadetStageNow, stopCadets } from './cadets';
import { upgradePhases } from './career';
import { cancelConversion, classPhases, conversionClasses, refundShare } from './conversion';
import { familyName } from './sets';
import { baseMoveOpen, cancelBaseMove, cancelMoveBlock } from './crewBase';
import { crewName } from './generate';
import { moraleShock } from './morale';
import { CHECK_LABEL, moveCheckDay, nextCheckDay } from './recurrent';
import { touchCrew } from './timeline';
import { AIRPORT_BY_CODE } from '../../data/airports';

export type PlanKind = 'class' | 'next' | 'upgrade' | 'purser' | 'airport' | 'base' | 'cadets' | 'check' | 'hire';
const HIRE_WORD: Record<Role, string> = { CPT: 'captains', FO: 'first officers', PUR: 'pursers', CC: 'cabin crew' } as Record<Role, string>;

export type PlanStatus = 'planned' | 'booked' | 'underway';

export interface PlanRow {
  /** 'class:<id>', 'next:<family>:<group>:<at>', 'course:<training item>', 'base:<crew>', 'cadets:<intake>', 'check:<crew>'. */
  id: string;
  kind: PlanKind;
  status: PlanStatus;
  /** A name, or 'A330-P1 · 12 pilots'. */
  who: string;
  /** One person: their sheet opens on a tap. */
  crewId?: string;
  role?: Role;
  people: number;
  /** 'Command course', 'Conversion'. */
  what: string;
  /** From and to: a rank, a type or a base ('FO' → 'CPT', '737' → 'A330', 'LIS' → 'BRU'). */
  from?: string;
  to?: string;
  start: Minute;
  end: Minute;
  /** 0 to 1 through its dates (booked: 0). */
  progress: number;
  /** The phase or stage under way ('Simulator', 'ATPL theory'). */
  phase?: string;
  /** Where its phases or stages change, 0 to 1 (ticks on the meter). */
  ticks?: number[];
  /** Something to look at: a few words (a grounding, a plan ready to book). */
  attention?: string;
  family?: RatingFamily;
  /** v0.30.4 type changes and new hires: pilots or cabin crew (their own icon). */
  group?: 'pilot' | 'cabin';
}

export interface PlanCancel {
  /** Null: it can be called off; else why not. */
  block: string | null;
  /** Money back through the ledger, and money already spent that stays spent. */
  refund: number;
  lost: number;
  /** Money not paid any more (cadets: the stages still to come). */
  saved: number;
  /** Morale change for the person (or each person). */
  morale: number;
  /** What happens to them, in a line or two. */
  lines: string[];
  /** The confirm button. */
  verb: string;
}

const pct = (g: GameState, a: Minute, b: Minute) => (b > a ? Math.max(0, Math.min(1, (g.now - a) / (b - a))) : g.now >= b ? 1 : 0);
const RANK_TO: Partial<Record<TrainingItem['kind'], [Role, Role]>> = { command: ['FO', 'CPT'], sccm: ['CC', 'PUR'] };
const famWord = (f: RatingFamily) => familyName(f).replace(' family', '');

/**
 * Refund share for a command, purser or airport course: all of it while it has not begun (courses round: most wait for
 * the person's trip to end, so the fee is not spent until the first day), none once begun.
 */
export function courseRefundShare(g: GameState, item: Pick<TrainingItem, 'start'>): number {
  return item.start <= g.now ? 0 : 1;
}

/** Command, purser and airport courses booked or under way (not class members). Pure. */
const courses = (g: GameState): TrainingItem[] => g.training.filter((t) => !t.classId && (t.kind === 'command' || t.kind === 'sccm' || t.kind === 'airport') && t.end > g.now && g.crew[t.crewId]);

/** Everything planned, booked or under way for crew: attention first, then under way, then by start. Pure. */
export function crewPlans(g: GameState): PlanRow[] {
  const out: PlanRow[] = [];
  // Conversion classes (type conversions, Move crew, the class planner).
  for (const k of conversionClasses(g)) {
    const ids = k.crewIds.filter((id) => g.crew[id]);
    if (!ids.length) continue;
    const olds = new Map<RatingFamily, number>();
    for (const id of ids) for (const f of g.crew[id].ratings) if (f !== k.family) olds.set(f, (olds.get(f) ?? 0) + 1);
    const from = [...olds].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
    const running = k.status === 'running';
    const ph = classPhases(k);
    const span = k.end - k.start;
    out.push({
      id: `class:${k.id}`, kind: 'class', status: running ? 'underway' : 'booked', who: `${k.no} · ${ids.length} ${k.group === 'pilot' ? (ids.length === 1 ? 'pilot' : 'pilots') : 'cabin crew'}`,
      people: ids.length, what: k.course === 'ccq' ? 'Conversion (CCQ)' : 'Conversion', from: from ? famWord(from) : undefined, to: famWord(k.family),
      start: k.start, end: k.end, progress: running ? pct(g, k.start, k.end) : 0, phase: running ? ph.find((p) => g.now >= p.from && g.now < p.to)?.label : undefined,
      ticks: ph.slice(1).map((p) => (p.from - k.start) / span).filter((x) => x > 0 && x < 1), family: k.family, group: k.group,
      ...(ids.length === 1 ? { crewId: ids[0], role: g.crew[ids[0]].role } : {}),
    });
  }
  // The next instalments of a class plan (booked from the day the training centre opens them).
  for (const x of g.classNext ?? []) {
    const left = x.crewIds.filter((id) => g.crew[id] && !g.crew[id].ratings.includes(x.family) && !g.crew[id].notice && !conversionClasses(g).some((k) => k.crewIds.includes(id)));
    if (!left.length) continue;
    out.push({
      id: `next:${x.family}:${x.group}:${x.at}`, kind: 'next', status: 'planned', who: `${left.length} ${x.group === 'pilot' ? (left.length === 1 ? 'pilot' : 'pilots') : 'cabin crew'}`,
      people: left.length, what: 'Next classes', to: famWord(x.family), start: x.at, end: x.at, progress: 0, family: x.family, group: x.group,
      ...(x.at - g.now <= 7 * DAY ? { attention: 'Book soon' } : {}),
    });
  }
  // Command and purser courses, Category C airport training.
  for (const t of courses(g)) {
    const c = g.crew[t.crewId];
    const begun = t.start <= g.now;
    const kind: PlanKind = t.kind === 'command' ? 'upgrade' : t.kind === 'sccm' ? 'purser' : 'airport';
    const ph = t.kind === 'command' && t.check ? upgradePhases(t.start, t.end) : [];
    const span = t.end - t.start;
    const rank = RANK_TO[t.kind];
    out.push({
      id: `course:${t.id}`, kind, status: begun ? 'underway' : 'booked', who: crewName(c), crewId: c.id, role: c.role, people: 1,
      what: kind === 'upgrade' ? `${famWord(t.family)} command course` : kind === 'purser' ? `${famWord(t.family)} purser course` : `Airport ${catCCity(t.airport ?? '')}`,
      from: rank?.[0], to: rank?.[1] ?? 'Cat C', start: t.start, end: t.end, progress: begun ? pct(g, t.start, t.end) : 0,
      phase: begun ? ph.find((p) => g.now >= p.from && g.now < p.to)?.label : afterPhase(t.after), ticks: ph.slice(1).map((p) => (p.from - t.start) / span), family: t.family,
    });
  }
  // v0.30.4 the player: "New hires should appear in the training screen in their classes." Hired, not joined yet: one
  // row per fleet, rank, base and joining day (they did their induction and type course together).
  const hires = new Map<string, GameState['crew'][string][]>();
  for (const c of Object.values(g.crew)) {
    if (c.status !== 'joining' || c.notice) continue;
    const key = `${c.ratings[0] ?? ''}:${c.role}:${c.base}:${c.hired}`;
    hires.set(key, [...(hires.get(key) ?? []), c]);
  }
  for (const [key, cs] of hires) {
    const c0 = cs[0];
    const from = Math.min(...cs.map((c) => c.blocks?.find((b) => b.why === 'joining')?.from ?? g.now));
    const pilot = isPilot(c0.role);
    const n = cs.length;
    const fam = c0.ratings[0];
    out.push({
      id: `hire:${key}`, kind: 'hire', status: 'underway', who: n === 1 ? crewName(c0) : `${n} ${HIRE_WORD[c0.role]}`, people: n,
      ...(n === 1 ? { crewId: c0.id, role: c0.role } : {}),
      what: `${fam ? `${famWord(fam)} ` : ''}new hire${n === 1 ? '' : 's'} · ${AIRPORT_BY_CODE[c0.base]?.city ?? c0.base}`, to: `${c0.role}${fam ? ` ${famWord(fam)}` : ''}`,
      start: from, end: c0.hired, progress: pct(g, from, c0.hired), phase: 'Induction', family: fam, group: pilot ? 'pilot' : 'cabin',
    });
  }
  // Base moves not travelled yet.
  for (const c of Object.values(g.crew)) {
    if (!c.baseMove || !baseMoveOpen(c)) continue;
    const m = c.baseMove;
    const left = c.loc !== m.from;
    out.push({
      id: `base:${c.id}`, kind: 'base', status: 'underway', who: crewName(c), crewId: c.id, role: c.role, people: 1, what: 'Base move', from: m.from, to: c.base,
      start: m.at, end: m.at, progress: left ? 0.66 : 0.33, phase: left ? 'On the way' : `Waiting at ${AIRPORT_BY_CODE[m.from]?.city ?? m.from}`, ticks: [1 / 3, 2 / 3],
    });
  }
  // Cadet intakes (one row per intake: the day, type and base they were sponsored together).
  const intakes = new Map<string, ReturnType<typeof cadetsTraining>>();
  for (const k of cadetsTraining(g)) {
    const key = `${k.intake}:${k.family}:${k.base}`;
    intakes.set(key, [...(intakes.get(key) ?? []), k]);
  }
  for (const [key, ks] of intakes) {
    const k0 = ks[0];
    const end = k0.ends[k0.ends.length - 1];
    const span = end - k0.intake;
    out.push({
      id: `cadets:${key}`, kind: 'cadets', status: 'underway', who: `${ks.length} cadet${ks.length === 1 ? '' : 's'}`, role: 'FO', people: ks.length, what: 'Cadet course',
      from: 'Cadet', to: `FO ${famWord(k0.family)}`, start: k0.intake, end, progress: pct(g, k0.intake, end), phase: cadetStageNow(k0).label,
      ticks: k0.ends.slice(0, -1).map((t) => (t - k0.intake) / span), family: k0.family,
    });
  }
  // Recurrent check days booked (a retake grounds the person until it is done).
  for (const c of Object.values(g.crew)) {
    const bk = c.chk?.bk;
    if (!bk || bk.to <= g.now) continue;
    out.push({
      id: `check:${c.id}`, kind: 'check', status: bk.from <= g.now ? 'underway' : 'booked', who: crewName(c), crewId: c.id, role: c.role, people: 1,
      what: CHECK_LABEL[bk.k], start: bk.from, end: bk.to, progress: pct(g, bk.from, bk.to),
      ...(bk.retake ? { attention: 'Grounded until done' } : {}),
    });
  }
  const st = (s: PlanStatus) => (s === 'underway' ? 0 : s === 'booked' ? 1 : 2);
  return out.sort((a, b) => (a.attention ? 0 : 1) - (b.attention ? 0 : 1) || st(a.status) - st(b.status) || a.start - b.start || (a.id < b.id ? -1 : 1));
}

/** Rows that ask for a look (the tab's badge). Pure. */
export const plansAttention = (rows: PlanRow[]): number => rows.filter((r) => r.attention).length;

const NO = (block: string): PlanCancel => ({ block, refund: 0, lost: 0, saved: 0, morale: 0, lines: [], verb: 'Cancel' });

/** What calling a row off costs and does, or why it cannot be. Pure. */
export function planCancelQuote(g: GameState, id: string): PlanCancel {
  const [kind, ...rest] = id.split(':');
  const key = rest.join(':');
  if (kind === 'class') {
    const k = g.classes?.[key];
    if (!k || (k.status !== 'planned' && k.status !== 'running')) return NO('Class not found');
    const share = refundShare(g, k);
    const paid = k.costPerHead * k.crewIds.length;
    const refund = Math.round(paid * share);
    const who = k.crewIds.length === 1 ? 'They go' : `${k.crewIds.length} ${k.group === 'pilot' ? 'pilots' : 'cabin crew'} go`;
    return { block: null, refund, lost: paid - refund, saved: 0, morale: 0, lines: [`${who} back on the roster.`, 'They keep the types they hold now.'], verb: 'Cancel class' };
  }
  if (kind === 'hire') return NO('New hires join on their day. To let one go, open their sheet.');
  if (kind === 'next') return { block: null, refund: 0, lost: 0, saved: 0, morale: 0, lines: ['Nothing is booked yet.', 'The reminder goes. Plan classes again any time.'], verb: 'Drop plan' };
  if (kind === 'course') {
    const t = g.training.find((x) => x.id === key);
    const c = t ? g.crew[t.crewId] : undefined;
    if (!t || !c || t.end <= g.now) return NO('Course not found');
    const refund = Math.round(t.cost * courseRefundShare(g, t));
    const up = t.kind === 'command' || t.kind === 'sccm';
    const rank = t.kind === 'command' ? 'first officer' : 'cabin crew';
    return {
      block: null, refund, lost: t.cost - refund, saved: 0, morale: up ? BAL.career.skipShock : 0,
      lines: up ? [`${crewName(c)} stays ${rank} and goes back on the roster.`, 'They can be put up again later.'] : [`${crewName(c)} is not qualified for ${catCCity(t.airport ?? '')}.`, 'Crew control may book it again for a job there.'],
      verb: up ? 'Cancel upgrade' : 'Cancel training',
    };
  }
  if (kind === 'base') {
    const c = g.crew[key];
    if (!c) return NO('Crew member not found');
    const why = cancelMoveBlock(g, c);
    if (why) return NO(why);
    const m = c.baseMove!;
    return {
      block: null, refund: m.cost, lost: 0, saved: 0, morale: -m.morale,
      lines: [`${crewName(c)} stays based at ${AIRPORT_BY_CODE[m.from]?.city ?? m.from}.`, 'Their trips stay as they are.'], verb: 'Cancel move',
    };
  }
  if (kind === 'cadets') {
    const ks = cadetsTraining(g).filter((k) => `${k.intake}:${k.family}:${k.base}` === key);
    if (!ks.length) return NO('No cadets in training');
    const paid = ks.reduce((s, k) => s + k.paid, 0);
    const saved = ks.length * cadetCost() - paid;
    return {
      block: null, refund: 0, lost: paid, saved, morale: 0,
      lines: [`${ks.length === 1 ? 'The cadet leaves' : `${ks.length} cadets leave`} the course today.`, 'The stage under way is not refunded.'], verb: 'Stop course',
    };
  }
  if (kind === 'check') {
    const c = g.crew[key];
    const bk = c?.chk?.bk;
    if (!c || !bk) return NO('No check booked');
    if (bk.retake) return NO('Grounded until it is done');
    if (bk.from <= g.now) return NO('Under way today');
    const day = nextCheckDay(g, c);
    if (day === null) return NO('No other free day before it expires');
    return { block: null, refund: 0, lost: 0, saved: 0, morale: 0, lines: ['A check is the law. It moves to the next free day.', `New day: ${fmtDay(day + 12 * 60)}.`], verb: 'Move day' };
  }
  return NO('Not found');
}


/**
 * Calls off a command, purser or airport course: the course and its training block go (the days already spent stay on
 * record), the fee back as a class's would be (nothing once begun), and an upgrade called off costs the person some
 * career morale. They keep their rank and go back on the roster.
 */
export function cancelCourse(g: GameState, itemId: string): ActionResult<{ refund: number }> {
  const t = g.training.find((x) => x.id === itemId);
  const c: CrewMember | undefined = t ? g.crew[t.crewId] : undefined;
  if (!t || !c || t.classId || t.end <= g.now) return { ok: false, error: 'Course not found' };
  const refund = Math.round(t.cost * courseRefundShare(g, t));
  g.training = g.training.filter((x) => x.id !== t.id);
  if (c.blocks) {
    c.blocks = c.blocks.flatMap((b) => (b.why === 'training' && !b.rc && b.from === t.start && b.to === t.end ? (b.from < g.now ? [{ ...b, to: g.now }] : []) : [b]));
    if (!c.blocks.length) delete c.blocks;
  }
  if (c.status === 'training' && !(c.blocks ?? []).some((b) => b.why === 'training' && b.from <= g.now && b.to > g.now)) c.status = c.restUntil > g.now ? 'resting' : 'available';
  const up = t.kind === 'command' || t.kind === 'sccm';
  if (up) moraleShock(g, c, 'career', BAL.career.skipShock);
  if (refund) post(g, 'training', refund);
  touchCrew(g);
  const what = t.kind === 'command' ? 'command course' : t.kind === 'sccm' ? 'purser course' : `${catCCity(t.airport ?? '')} airport training`;
  pushMessage(g, {
    cue: null, tone: 'info', cat: 'crew', title: `${crewName(c)}: ${what} called off${refund ? ` · ${usd(refund)} back` : ''}`,
    body: up ? `Stays ${isPilot(c.role) ? 'first officer' : 'cabin crew'} and goes back on the roster.` : 'Back on the roster.', ref: { kind: 'crew', id: c.id },
  });
  return { ok: true, msg: `${crewName(c)}: ${what} called off`, data: { refund } };
}

/** Calls off a row of crewPlans() through the engine function that owns it. */
export function cancelPlan(g: GameState, id: string): ActionResult<unknown> {
  const q = planCancelQuote(g, id);
  if (q.block) return { ok: false, error: q.block };
  const [kind, ...rest] = id.split(':');
  const key = rest.join(':');
  switch (kind) {
    case 'class': return cancelConversion(g, key);
    case 'next': {
      const [family, group, at] = rest;
      const left = (g.classNext ?? []).filter((x) => !(x.family === family && x.group === group && String(x.at) === at));
      if (left.length) g.classNext = left;
      else delete g.classNext;
      return { ok: true, msg: `Next ${famWord(family as RatingFamily)} classes dropped` };
    }
    case 'course': return cancelCourse(g, key);
    case 'base': return cancelBaseMove(g, key);
    case 'cadets': return stopCadets(g, cadetsTraining(g).filter((k) => `${k.intake}:${k.family}:${k.base}` === key).map((k) => k.id));
    case 'check': return moveCheckDay(g, key);
  }
  return { ok: false, error: 'Not found' };
}

