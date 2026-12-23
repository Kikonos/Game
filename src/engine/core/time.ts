// Game clock: integer minutes since EPOCH (UTC). Calendar helpers, formatting, airport local time
// and the real-time speed table. See DESIGN.md §3.

import { AIRPORT_BY_CODE } from '../../data/airports';
import { dstRule, standardOffsetHours } from '../../data/timezones';
import type { Minute, MonthKey } from './types';

export const EPOCH_MS = Date.UTC(2000, 0, 1);
export const HOUR = 60;
export const DAY = 1440;
export const WEEK = 7 * DAY;

/** Real milliseconds per game day at each speed (1× = 60 s, 2× = 30 s, 4× = 15 s). */
export type GameSpeed = 1 | 2 | 4;
export const SPEEDS: GameSpeed[] = [1, 2, 4];
export const MS_PER_DAY: Record<GameSpeed, number> = { 1: 60_000, 2: 30_000, 4: 15_000 };
/** Game minutes advanced per real millisecond. */
export const minutesPerMs = (s: GameSpeed) => DAY / MS_PER_DAY[s];
/** Clock label granularity per speed (minutes) so the clock ticks calmly (≈3 Hz or slower). */
export const CLOCK_STEP: Record<GameSpeed, number> = { 1: 10, 2: 15, 4: 30 };

export function toDate(t: Minute): Date {
  return new Date(EPOCH_MS + Math.floor(t) * 60_000);
}

/** UTC calendar time → game minute (month 1–12). */
export function fromUTC(y: number, m: number, d: number, hh = 0, mm = 0): Minute {
  return Math.round((Date.UTC(y, m - 1, d, hh, mm) - EPOCH_MS) / 60_000);
}

/** Default scenario start: 1 Mar 2027 00:00 UTC. */
export const START: Minute = fromUTC(2027, 3, 1);

export const dayIndex = (t: Minute) => Math.floor(t / DAY);
export const dayStart = (t: Minute): Minute => Math.floor(t / DAY) * DAY;
export const nextDayStart = (t: Minute): Minute => dayStart(t) + DAY;
export const minuteOfDay = (t: Minute) => ((Math.floor(t) % DAY) + DAY) % DAY;

/** Speed: the UTC month last asked ([from, to) in minutes and its key), so most calls need no Date. */
let mk = { from: 0, to: -1, k: 0 };
export function monthKey(t: Minute): MonthKey {
  if (t >= mk.from && t < mk.to) return mk.k;
  const d = toDate(t);
  const k = d.getUTCFullYear() * 12 + d.getUTCMonth();
  // (toDate floors t: the month holds every t in [from, to).)
  mk = { from: monthStart(k), to: monthStart(k + 1), k };
  return k;
}

export function monthStart(k: MonthKey): Minute {
  return fromUTC(Math.floor(k / 12), (k % 12) + 1, 1);
}

export function nextMonthStart(t: Minute): Minute {
  return monthStart(monthKey(t) + 1);
}

export function daysInMonth(k: MonthKey): number {
  return (monthStart(k + 1) - monthStart(k)) / DAY;
}

let yr = { from: 0, to: -1, y: 0 };
export function yearOf(t: Minute): number {
  if (t >= yr.from && t < yr.to) return yr.y;
  const y = toDate(t).getUTCFullYear();
  yr = { from: fromUTC(y, 1, 1), to: fromUTC(y + 1, 1, 1), y };
  return y;
}

// ---------- local time ----------

const dstCache = new Map<string, [Minute, Minute]>();

/** Last Sunday of a month (1–12) at hh UTC. */
function lastSunday(y: number, m: number, hh: number): Minute {
  const last = new Date(Date.UTC(y, m, 0));
  return fromUTC(y, m, last.getUTCDate() - last.getUTCDay(), hh);
}

/** n-th Sunday of a month (1–12) at hh UTC. */
function nthSunday(y: number, m: number, n: number, hh: number): Minute {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return fromUTC(y, m, 1 + ((7 - first) % 7) + 7 * (n - 1), hh);
}

/** v0.12.1 last given weekday (0 = Sunday) of a month (1–12) at hh UTC. */
function lastWeekday(y: number, m: number, wd: number, hh: number): Minute {
  const last = new Date(Date.UTC(y, m, 0));
  return fromUTC(y, m, last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7), hh);
}

function dstWindow(rule: 'eu' | 'us' | 'eg' | 'au' | 'nz', y: number): [Minute, Minute] {
  const key = `${rule}${y}`;
  let w = dstCache.get(key);
  if (!w) {
    // Egypt: from 00:00 local on the last Friday of April (22:00 UTC the evening before) to 24:00 local summer time on
    // the last Thursday of October (21:00 UTC).
    // v0.30.6 southern summer time spans the new year: [start in the spring (Oct / Sep), end in April] of year y, the
    // offset is summer time outside (end, start). Australia: first Sunday of October 02:00 to first Sunday of April
    // 03:00 local (16:00 UTC the Saturday); New Zealand: last Sunday of September to first Sunday of April (14:00 UTC).
    w = rule === 'au' ? [nthSunday(y, 10, 1, -8), nthSunday(y, 4, 1, -8)]
      : rule === 'nz' ? [lastSunday(y, 9, -10), nthSunday(y, 4, 1, -10)]
      : rule === 'eu' ? [lastSunday(y, 3, 1), lastSunday(y, 10, 1)]
      : rule === 'eg' ? [lastWeekday(y, 4, 5, 0) - 120, lastWeekday(y, 10, 4, 21)]
      : [nthSunday(y, 3, 2, 7), nthSunday(y, 11, 1, 6)];
    dstCache.set(key, w);
  }
  return w;
}

/**
 * Speed: per airport, its standard offset and summer-time rule, and the summer window of the year last asked (with
 * that year's bounds): an offset is then two comparisons, no Date and no string key.
 */
interface TzOf { std: number; rule: 'eu' | 'us' | 'eg' | 'au' | 'nz' | null; yFrom: Minute; yTo: Minute; s: Minute; e: Minute }
const tzOf = new Map<string, TzOf | null>();

/** UTC offset of an airport at time t, in minutes (standard time + summer time, v0.30.6 southern too). */
export function localOffset(code: string, t: Minute): number {
  let z = tzOf.get(code);
  if (z === undefined) {
    const a = AIRPORT_BY_CODE[code];
    z = a ? { std: standardOffsetHours(code, a.country, a.lon) * 60, rule: dstRule(code, a.country, a.lon) ?? null, yFrom: 0, yTo: -1, s: 0, e: 0 } : null;
    tzOf.set(code, z);
  }
  if (!z) return 0;
  if (!z.rule) return z.std;
  if (t < z.yFrom || t >= z.yTo) {
    const y = yearOf(t);
    [z.s, z.e] = dstWindow(z.rule, y);
    z.yFrom = fromUTC(y, 1, 1);
    z.yTo = fromUTC(y + 1, 1, 1);
  }
  if (z.s > z.e) return t >= z.s || t < z.e ? z.std + 60 : z.std;
  return t >= z.s && t < z.e ? z.std + 60 : z.std;
}

/** Local wall-clock minute (still on the game-minute axis) at an airport. */
export const toLocal = (code: string, t: Minute): Minute => t + localOffset(code, t);
/** Minutes after local midnight at an airport. */
export const localMinuteOfDay = (code: string, t: Minute) => minuteOfDay(toLocal(code, t));

// ---------- formatting ----------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const p2 = (n: number) => String(n).padStart(2, '0');

/** '1 Mar 2027' or 'Mon 1 Mar 2027'. */
export function fmtDate(t: Minute, weekday = false): string {
  const d = toDate(t);
  const s = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  return weekday ? `${WEEKDAYS[d.getUTCDay()]} ${s}` : s;
}

/** '1 Mar 2027': v0.24.1 every calendar date shown to the player carries its year (the player asked: always). */
export function fmtDay(t: Minute): string {
  return fmtDate(t);
}

/** v0.24.1 '1 Mar 27': the compact form for narrow columns and chips (still with the year). */
export function fmtDayShort(t: Minute): string {
  const d = toDate(t);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${p2(d.getUTCFullYear() % 100)}`;
}

/**
 * v0.11 a span of days: '4–7 Nov 2027' in one month, '28 Oct–3 Nov 2027' in one year, '28 Dec 2027–3 Jan 2028'
 * across a new year, just '4 Nov 2027' when both ends fall on the same day (v0.24.1 always with the year).
 */
export function fmtDayRange(a: Minute, b: Minute): string {
  const x = toDate(a), y = toDate(b);
  const yx = x.getUTCFullYear(), yy = y.getUTCFullYear();
  if (yx !== yy) return `${fmtDate(a)}–${fmtDate(b)}`;
  if (x.getUTCMonth() !== y.getUTCMonth()) return `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}–${fmtDate(b)}`;
  return x.getUTCDate() === y.getUTCDate() ? fmtDate(a) : `${x.getUTCDate()}–${fmtDate(b)}`;
}

/**
 * v0.24.1 a date inside a sentence that already names `ref`'s year (a check's span, a series): '23 Aug' in that year,
 * '23 Aug 2027' otherwise, so the year shows once ('ferry 23 Aug, check 24 Aug–7 Sep 2027').
 */
export function fmtDayIn(t: Minute, ref: Minute): string {
  const d = toDate(t);
  return yearOf(t) === yearOf(ref) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : fmtDate(t);
}

/** v0.24.1 two written dates as a span, the year once when both carry the same one: '1 Jun – 31 Aug 2027'. */
export function joinDays(a: string, b: string, sep = ' – '): string {
  if (a === b) return a;
  const ya = / \d{4}$/.exec(a)?.[0];
  return ya && b.endsWith(ya) ? `${a.slice(0, -ya.length)}${sep}${b}` : `${a}${sep}${b}`;
}

/**
 * v0.19.2 a span of whole numbers: '5 weeks' when both ends are equal, '5–7 weeks' when they differ (never '5–5 weeks');
 * `unit` is the plural word, made singular for exactly one ('1 week'). Pure.
 */
export function fmtSpan(lo: number, hi: number, unit = ''): string {
  const a = Math.min(lo, hi), b = Math.max(lo, hi);
  const n = a === b ? `${a}` : `${a}–${b}`;
  if (!unit) return n;
  return `${n} ${b === 1 && unit.endsWith('s') ? unit.slice(0, -1) : unit}`;
}

/** '1 Mar 2027' on the local calendar at an airport (home-base dates in messages: classes, leave dates). */
export const fmtDayAt = (code: string, t: Minute): string => fmtDay(toLocal(code, t));
export const fmtDateAt = (code: string, t: Minute): string => fmtDate(toLocal(code, t));

/** '14:05' (UTC unless an airport is given). */
export function fmtTime(t: Minute, airport?: string): string {
  const m = airport ? localMinuteOfDay(airport, t) : minuteOfDay(t);
  return `${p2(Math.floor(m / 60))}:${p2(m % 60)}`;
}

/** v0.12.1 'Fri 07:20' (UTC): a time in the next few days, short enough for a chip. */
export function fmtWeekdayTime(t: Minute): string {
  return `${WEEKDAYS[toDate(t).getUTCDay()]} ${fmtTime(t)}`;
}

/** v0.12.1 a date relative to now; v0.24.1 every date carries its year now ('28 Nov 2028'), so this is fmtDate. */
export function fmtDayRel(t: Minute, _now: Minute): string {
  return fmtDate(t);
}

/** '1 Mar 2027 14:05' */
export function fmtDateTime(t: Minute): string {
  return `${fmtDay(t)} ${fmtTime(t)}`;
}

/** Duration as '2h 35m' (or 'h:mm' with clock = true). */
export function fmtDuration(min: number, clock = false): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  if (clock) return `${h}:${p2(m % 60)}`;
  return h ? `${h}h ${p2(m % 60)}m` : `${m % 60}m`;
}

/** 'Oct 2027'; v0.24.1 always with the full year unless `short` ('Oct 27', narrow columns and chart axes). */
export function fmtMonth(k: MonthKey, short = false): string {
  const y = Math.floor(k / 12);
  return short ? `${MONTHS[k % 12]} ${String(y).slice(2)}` : `${MONTHS[k % 12]} ${y}`;
}
