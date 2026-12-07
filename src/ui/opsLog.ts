// v0.27.7 the Ops log (the player: "the pop-ups in the lower right corner are distracting and annoying ... I want to be
// in the know and I like to know everything"). No pop-ups: every event goes to one log, newest first. The top bar's
// board shows the newest, the log folds to a strip of dots on the right edge, and what needs the player is pinned on
// top and marked where it happens (a ring and a tag on the aircraft, a glow on its card). The sound diet: one sound per
// kind of event, urgent ones always, the rest at most every 2 minutes, nothing at 4×, small news silent. Pure.

import type { Cue, CueEvent } from '../engine/core/cues';
import { DAY, dayStart, fmtDayShort, fmtTime, fmtWeekdayTime, toDate } from '../engine/core/time';
import type { GameState, Message, Minute, Ref, Role } from '../engine/core/types';
import { flightCrewStatus, shortFlights } from '../engine/crew';
import { onTimeLeg } from '../engine/ops/latePolicy';
import { isRevenue } from '../engine/ops/util';
import type { SoundId } from './sound';

export type LogTone = 'bad' | 'warn' | 'good' | 'info' | 'dim';
/** The filter chips of the open log. */
export type LogCat = 'crew' | 'fleet' | 'offers' | 'money' | 'flights' | 'network' | 'other';
export const LOG_CATS: LogCat[] = ['crew', 'fleet', 'offers', 'money', 'flights', 'network', 'other'];
export const LOG_CAT_LABEL: Record<LogCat, string> = { crew: 'Crew', fleet: 'Fleet', offers: 'Offers', money: 'Money', flights: 'Ops', network: 'Network', other: 'Other' };

/** Sound kinds (the sound panel's rows): each makes one sound. */
export type SoundKind = 'needs' | 'problem' | 'offer' | 'good' | 'small' | 'flights';
export const SOUND_KINDS: SoundKind[] = ['needs', 'problem', 'offer', 'good', 'small', 'flights'];

export interface LogEntry {
  id: number;
  tone: LogTone;
  cat: LogCat;
  /** The trophy line (an achievement, a ladder step, a delivery). */
  trophy?: boolean;
  title: string;
  body?: string;
  /** Game time it happened (the newest time when merged). */
  at: Minute;
  ref?: Ref;
  msgId?: string;
  /** Repeats merged into this line. */
  n: number;
  /** The live problem it is about ('crew:<flightId>', 'aog:<aircraftId>'): crossed out once that is solved. */
  key?: string;
  /** A new day: the line for the day before (legs, on time, cash). */
  day?: DayLine;
}

/** Log lines kept (UI state only, never saved). */
export const LOG_MAX = 300;
/** A repeat of the same news inside this many game minutes adds to the line (×N) instead of a new one. */
export const MERGE_MIN = 180;

/**
 * The log with `e` on top. The same news again (same title, same kind) inside MERGE_MIN of a line among the newest
 * few merges into it (×N, moved to the top with the new time and text). Pure.
 */
export function addToLog(log: LogEntry[], e: LogEntry): LogEntry[] {
  const i = e.day ? -1 : log.slice(0, 12).findIndex((x) => !x.day && x.title === e.title && x.cat === e.cat && x.tone === e.tone && e.at - x.at <= MERGE_MIN && e.at >= x.at);
  if (i >= 0) {
    const m = log[i];
    const merged: LogEntry = { ...m, at: e.at, body: e.body ?? m.body, ref: e.ref ?? m.ref, msgId: e.msgId ?? m.msgId, key: e.key ?? m.key, n: m.n + 1 };
    return [merged, ...log.slice(0, i), ...log.slice(i + 1)];
  }
  return [e, ...log].slice(0, LOG_MAX);
}

/** The kind of event a cue is, for the filter chips. */
export function catOfCue(c: Cue): LogCat {
  switch (c) {
    case 'crewShortage': case 'crewOutOfHours': case 'crewAmber': case 'sickCall': case 'crewJoined': case 'headHired':
      return 'crew';
    case 'aog': case 'delivered': case 'evacuation': case 'opsEmergency': case 'opsDisruption': case 'airspaceActive':
      return 'fleet';
    case 'offerNew': case 'offerLapsing': case 'offerCall': case 'counterReply': case 'contractSigned': case 'clientCollapse':
      return 'offers';
    case 'routeStudy': case 'routeLaunched':
      return 'network';
    case 'paymentIn': case 'latePayer': case 'cashNegative': case 'monthEnd': case 'delayPenalty':
      return 'money';
    case 'flightDep': case 'flightArr': case 'cancelRisk':
      return 'flights';
    default:
      return 'other';
  }
}

/** The kind of event an Inbox message is. */
export function catOfMessage(m: Pick<Message, 'cat' | 'topic' | 'ref'>): LogCat {
  if (m.topic === 'crewRed' || m.topic === 'crewHours' || m.cat === 'crew') return 'crew';
  if (m.topic === 'network' || m.ref?.kind === 'route') return 'network';
  if (m.topic === 'market' || m.cat === 'commercial') return 'offers';
  if (m.cat === 'tech' || m.ref?.kind === 'aircraft' || m.ref?.kind === 'maint') return 'fleet';
  if (m.cat === 'finance' || m.ref?.kind === 'cash' || m.ref?.kind === 'receivable') return 'money';
  if (m.ref?.kind === 'flight' || m.cat === 'ops') return 'flights';
  return 'other';
}

/** A cue's colour in the log: its tone; departures and landings are the quiet grey lines. */
export function toneOfCue(e: Pick<CueEvent, 'cue' | 'tone'>): LogTone {
  if (e.cue === 'crewShortage' || e.cue === 'crewOutOfHours' || e.cue === 'cashNegative' || e.cue === 'evacuation') return 'bad';
  if (e.cue === 'flightDep' || e.cue === 'flightArr') return 'dim';
  return e.tone === 'bad' ? 'bad' : e.tone === 'warn' ? 'warn' : e.tone === 'good' ? 'good' : 'info';
}

export const trophyCue = (c: Cue): boolean => c === 'achievement' || c === 'ladder' || c === 'headUnlocked' || c === 'delivered';

/** What sound a cue may make (its kind in the sound panel). */
export function soundKindOf(c: Cue): SoundKind {
  switch (c) {
    case 'crewShortage': case 'crewOutOfHours': case 'cashNegative': case 'evacuation': case 'airspaceActive': case 'cancelRisk': case 'opsEmergency': case 'aog':
      return 'needs';
    case 'delayPenalty': case 'sickCall': case 'latePayer': case 'offerLapsing': case 'worldEventOurs': case 'crewAmber': case 'ruleAlert':
    case 'clientCollapse': case 'decision': case 'opsDisruption': case 'notice': case 'counterReply': case 'routeStudy':
      return 'problem';
    case 'offerNew': case 'offerCall':
      return 'offer';
    case 'achievement': case 'ladder': case 'headUnlocked': case 'delivered': case 'routeLaunched': case 'contractSigned':
      return 'good';
    case 'flightDep': case 'flightArr':
      return 'flights';
    default:
      return 'small';
  }
}

/** The live problem a cue or message is about (its line crosses out once solved). */
export function keyOf(c: Cue | undefined, ref: Ref | undefined, topic?: Message['topic']): string | undefined {
  if (!ref) return undefined;
  if ((c === 'crewShortage' || c === 'crewOutOfHours' || c === 'crewAmber' || topic === 'crewRed' || topic === 'crewHours') && ref.kind === 'flight') return `crew:${ref.id}`;
  if (c === 'aog' && ref.kind === 'aircraft') return `aog:${ref.id}`;
  if (c === 'decision' && ref.kind === 'decision') return `dec:${ref.id}`;
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Needs you: what is wrong right now (live state, not the log), pinned on top, ringed on the map, glowing on cards.

export interface Need {
  key: string;
  tone: 'bad' | 'warn';
  cat: LogCat;
  /** The log line ('JQ5120 MEL→BNE crew short'). */
  title: string;
  /** The map tag and the board ('Crew short · 20:00'). */
  tag: string;
  /** The aircraft card's badge ('CREW', 'AOG'). */
  badge: string;
  aircraftId?: string;
  /** When it bites (sorting: soonest first). */
  when: Minute;
  /** What the Fix button opens. */
  open: { kind: 'crewControl'; flightId: string } | { kind: 'aircraft'; aircraftId: string } | { kind: 'decision'; decisionId: string } | { kind: 'finance' };
}

/** Everything that needs the player now, the worst and soonest first. Pure. */
const SEAT_WORD: Record<Role, [string, string]> = { CPT: ['No captain', 'NO CPT'], FO: ['No first officer', 'NO FO'], PUR: ['No purser', 'NO PUR'], CC: ['No cabin crew', 'NO CC'] };

/** v0.27.8 the missing seat in the player's words: 'No captain' and 'NO CPT' when one kind of seat is empty. Pure. */
export function seatWords(missing: Role[]): [string, string] {
  const kinds = [...new Set(missing)];
  if (kinds.length === 1) return SEAT_WORD[kinds[0]];
  if (kinds.length === 2 && kinds.includes('CPT') && kinds.includes('FO')) return ['No pilots', 'NO PLT'];
  return ['Crew short', 'CREW'];
}

/** 'back 16 Dec' (this year), 'back 14:00' (today), 'back 3 Jan 29' (another year). */
function backWord(now: Minute, t: Minute): string {
  if (dayStart(t) === dayStart(now)) return `back ${fmtTime(t)}`;
  const short = fmtDayShort(t);
  return toDate(t).getUTCFullYear() === toDate(now).getUTCFullYear() ? `back ${short.replace(/ \d\d$/, '')}` : `back ${short}`;
}

export function needsYou(g: GameState): Need[] {
  const out: Need[] = [];
  for (const s of shortFlights(g)) {
    const f = g.flights[s.flightId];
    if (!f) continue;
    const hours = (s.kind ?? 'short') === 'hours';
    const dep = f.std + (f.delay ?? 0);
    const [word, badge] = hours ? ['Out of hours', 'HOURS'] : seatWords(flightCrewStatus(g, f.id).missing);
    out.push({
      key: `crew:${f.id}`, tone: s.stage === 'red' ? 'bad' : 'warn', cat: 'crew',
      title: `${f.no} ${f.from}→${f.to}`,
      tag: `${word} · ${dayStart(dep) === dayStart(g.now) ? fmtTime(dep) : fmtWeekdayTime(dep)}`, badge,
      aircraftId: f.aircraftId || undefined, when: dep, open: { kind: 'crewControl', flightId: f.id },
    });
  }
  for (const ac of Object.values(g.fleet)) {
    if (ac.status !== 'aog') continue;
    const m = ac.maintId ? g.maintenance?.[ac.maintId] : undefined;
    const tag = m && m.end > g.now ? `AOG · ${backWord(g.now, m.end)}` : `AOG · ${ac.at}`;
    out.push({ key: `aog:${ac.id}`, tone: 'warn', cat: 'fleet', title: `${ac.reg} AOG at ${ac.at}`, tag, badge: 'AOG', aircraftId: ac.id, when: g.now, open: { kind: 'aircraft', aircraftId: ac.id } });
  }
  for (const d of g.decisions) {
    out.push({ key: `dec:${d.id}`, tone: 'warn', cat: 'other', title: d.title, tag: d.title, badge: '', when: d.t, open: { kind: 'decision', decisionId: d.id } });
  }
  if (g.company.cash < 0) out.push({ key: 'cash', tone: 'bad', cat: 'money', title: 'Cash below zero', tag: 'Cash below zero', badge: '', when: g.now, open: { kind: 'finance' } });
  const rank = (n: Need) => (n.tone === 'bad' ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.when - b.when || (a.key < b.key ? -1 : 1));
}

/** How a solved problem reads on its crossed-out line. */
export function solvedWord(g: GameState, key: string): string {
  if (key.startsWith('crew:')) {
    const f = g.flights[key.slice(5)];
    return f?.status === 'cancelled' ? 'cancelled' : 'fixed';
  }
  if (key.startsWith('aog:')) return 'back';
  if (key.startsWith('dec:')) return 'answered';
  return 'fixed';
}

/** A problem solved a moment ago: its map tag says so for a while. */
export interface Solved { key: string; word: string; aircraftId?: string; at: Minute }
/** How long (game minutes) a solved tag and a recent event stay on the map. */
export const TAG_MIN = 120;

/** The map's marks per aircraft: a need (ring and tag) beats a solved one (a green tag that fades). Pure. */
/** An aircraft's mark on the map and its card; `need` is what a tap on it opens (v0.27.8). */
export interface AcMark { tone: 'bad' | 'warn' | 'good'; tag: string; badge: string; fade: number; need?: Need; /** The tag's icon (v0.27.8). */ icon: 'crew' | 'fleet' | 'done' | 'alert' }

export function aircraftMarks(needs: Need[], solved: Solved[], now: Minute): Map<string, AcMark> {
  const out = new Map<string, AcMark>();
  for (const n of needs) {
    if (!n.aircraftId || out.has(n.aircraftId)) continue;
    out.set(n.aircraftId, { tone: n.tone, tag: n.tag, badge: n.badge, fade: 1, need: n, icon: n.cat === 'crew' ? 'crew' : n.cat === 'fleet' ? 'fleet' : 'alert' });
  }
  for (const s of solved) {
    if (!s.aircraftId || out.has(s.aircraftId) || now - s.at > TAG_MIN || now < s.at) continue;
    const w = s.word === 'cancelled' ? 'Cancelled' : s.word === 'back' ? 'Back in service' : s.key.startsWith('crew:') ? 'Crew fixed' : 'Fixed';
    out.set(s.aircraftId, { tone: 'good', tag: w, badge: '', fade: Math.max(0.25, 1 - (now - s.at) / TAG_MIN), icon: 'done' });
  }
  return out;
}

/**
 * v0.28.1 the fleet strip's order (the player: "put the affected aircraft first, then put it back"): aircraft that need
 * the player lead, most urgent first (the Needs-you order: red, then soonest), the rest keep the fleet's order. Solved
 * ones go back to their place at once. Pure.
 */
export function stripOrder<T extends { id: string }>(list: T[], needs: Need[]): T[] {
  const rank = new Map<string, number>();
  needs.forEach((n, i) => { if (n.aircraftId && !rank.has(n.aircraftId)) rank.set(n.aircraftId, i); });
  if (!rank.size) return list;
  const at = new Map(list.map((x, i) => [x.id, i]));
  return [...list].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9) || at.get(a.id)! - at.get(b.id)!);
}

// ---------------------------------------------------------------------------------------------------------------
// The day line: yesterday in three chips.

export interface DayLine { day: Minute; legs: number; onTimePct: number | null; cash?: number }

/** Revenue legs that landed on the day starting `day`, and how many on time. Pure. */
export function dayLine(g: GameState, day: Minute, cash?: number): DayLine {
  let legs = 0;
  let ok = 0;
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'done' || !isRevenue(f)) continue;
    const t = f.ata ?? f.sta;
    if (t < day || t >= day + DAY) continue;
    legs++;
    if (onTimeLeg(f)) ok++;
  }
  return { day, legs, onTimePct: legs ? Math.round((ok / legs) * 100) : null, ...(cash !== undefined ? { cash } : {}) };
}
export const dayOf = (t: Minute): Minute => dayStart(t);

// ---------------------------------------------------------------------------------------------------------------
// The sound diet.

export interface SoundDiet {
  /** The sound each kind makes ('off': silent). Needs you is never silent. */
  kinds: Record<SoundKind, SoundId | 'off'>;
  /** The same kind again within 2 minutes stays quiet (urgent ones excepted). */
  gap: boolean;
  /** Silent at 4× (urgent ones excepted). */
  quiet4x: boolean;
}
export const DEFAULT_DIET: SoundDiet = {
  kinds: { needs: 'hi3', problem: 'hi2', offer: 'hiLo', good: 'lo2', small: 'off', flights: 'off' },
  gap: true,
  quiet4x: true,
};
/** The sounds a kind can pick, in the panel's order. */
export const DIET_CHOICES: (SoundId | 'off')[] = ['hi3', 'alarm', 'hi2', 'hiLo', 'hi', 'lo2', 'lo', 'off'];
export const DIET_NAME: Record<string, string> = { hi3: '3 HI', alarm: 'Alarm', hi2: '2 HI', hiLo: 'HI-LO', hi: '1 HI', lo2: '2 LO', lo: '1 LO', off: 'Silent' };
export const KIND_LABEL: Record<SoundKind, string> = { needs: 'Needs you', problem: 'Problems', offer: 'New offers', good: 'Good news', small: 'Small news', flights: 'Departures and landings' };
export const KIND_TONE: Record<SoundKind, LogTone> = { needs: 'bad', problem: 'warn', offer: 'info', good: 'good', small: 'dim', flights: 'dim' };
/** Rank: the batch plays its highest kind once. */
const KIND_RANK: Record<SoundKind, number> = { needs: 5, problem: 4, offer: 3, good: 2, small: 1, flights: 0 };
/** Repeats of the same kind: 2 minutes apart (urgent ones: 20 s, so a burst is still one sound). */
export const GAP_MS = 120_000;
export const NEEDS_GAP_MS = 20_000;

/** A stored diet checked: every kind a known sound, Needs you never silent. Pure. */
export function dietFrom(d: Partial<SoundDiet> | undefined): SoundDiet {
  const kinds = { ...DEFAULT_DIET.kinds };
  for (const k of SOUND_KINDS) {
    const v = d?.kinds?.[k];
    if (v && DIET_CHOICES.includes(v)) kinds[k] = v;
  }
  if (kinds.needs === 'off') kinds.needs = DEFAULT_DIET.kinds.needs;
  return { kinds, gap: typeof d?.gap === 'boolean' ? d.gap : DEFAULT_DIET.gap, quiet4x: typeof d?.quiet4x === 'boolean' ? d.quiet4x : DEFAULT_DIET.quiet4x };
}

/**
 * The one sound a batch of events makes (or null): its highest kind, silent when that kind is off, at 4× (quiet4x),
 * or inside the 2-minute gap after the same kind. Needs you always sounds (20 s apart at most). Pure.
 */
export function dietPick(kinds: SoundKind[], diet: SoundDiet, last: Partial<Record<SoundKind, number>>, now: number, fast: boolean): { kind: SoundKind; id: SoundId } | null {
  let best: SoundKind | null = null;
  for (const k of kinds) if (best === null || KIND_RANK[k] > KIND_RANK[best]) best = k;
  if (!best) return null;
  const id = diet.kinds[best];
  if (best === 'needs') {
    const at = last.needs;
    if (at !== undefined && now - at < NEEDS_GAP_MS) return null;
    return { kind: 'needs', id: id === 'off' ? 'hi3' : id };
  }
  // Below an urgent one in the batch the lesser kinds wait; alone they follow the rules.
  if (id === 'off' || (diet.quiet4x && fast)) return null;
  const at = last[best];
  if (diet.gap && at !== undefined && now - at < GAP_MS) return null;
  return { kind: best, id };
}

/** Lines newer than `seen` (the newest id the player has looked at): the strip's unread count. */
export const unseenCount = (log: LogEntry[], seen: number): number => log.filter((x) => x.id > seen && x.tone !== 'dim').length;
