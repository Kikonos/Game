// Courses round (the player: "After the trip, of course, duty comes first, always."). A command, purser or airport
// course booked for someone on a trip or a tour starts after it: after their last duty of that trip, once they are
// home and rested, from the next midnight. Until then they fly the trip and the course shows as booked in Crew › Plans.
// Approved annual leave inside the course's dates: the person is offered the course and strongly encouraged to take
// it (hr.ts trainCrew asks, leave.ts moveLeave moves the leave to right after the course).
//
// API (all pure): tripEnd(g, c), ceilDay(t), courseWindow(g, c, kind, days, day?), leaveIn(c, from, to),
// courseStartLine(w), courseLeaveLine(b, c).

import { DAY, dayStart, fmtDate } from '../core/time';
import type { CrewMember, GameState, Minute, TrainingItem, TrainingKind } from '../core/types';
import { guestOn } from './avail';
import { isAnnual } from './leaveTrips';
import { crewIx, segsOf } from './timeline';
import { tourEndKnown, tourSpan } from './tours';

type Block = NonNullable<CrewMember['blocks']>[number];

/** A trip reporting within this counts as the current one (the crew know it, some are already on their way). */
export const TRIP_SOON = 24 * 60;

/** The first midnight at or after t (the course calendar is in whole days, as before). */
export const ceilDay = (t: Minute): Minute => dayStart(t - 1) + DAY;

export interface TripEnd {
  /** Home and rested (with `rest` false: the last duty or the trip home done). */
  end: Minute;
  /** A tour (deployment rotation), not a base to base trip. */
  tour: boolean;
}

/**
 * The end of crew member c's current trip or tour: the trip under way or reporting within TRIP_SOON (its ticket out
 * counted), with its ticket home and the rest after it. A tour whose last duty is not known yet ends a day after its
 * period. Null when they have no current trip and are home. Pure.
 */
export function tripEnd(g: GameState, c: CrewMember, rest = true): TripEnd | null {
  const soon = g.now + TRIP_SOON;
  const duties = new Set<string>();
  const tickets = new Set<string>();
  let end = -Infinity;
  let tour = false;
  for (const p of crewIx(g).pairingsOf.get(c.id) ?? []) {
    if (p.status === 'done' || p.status === 'broken' || !p.slots.some((s) => s.crewId === c.id)) continue;
    const span = p.tour && !guestOn(p, c.id) ? tourSpan(g, p) : null;
    let from = span ? Math.min(p.start, span.from) : p.start;
    const ids: string[] = [];
    for (const id of p.dutyIds) {
      const d = g.duties[id];
      if (!d) continue;
      for (const f of d.deadheadIds) {
        const x = g.flights[f];
        if (!x || x.status === 'cancelled' || !(x.crewIds.includes(c.id) || x.riders?.includes(c.id))) continue;
        ids.push(f);
        from = Math.min(from, x.std);
      }
    }
    if (from > soon && p.status !== 'active') continue;
    for (const id of p.dutyIds) duties.add(id);
    for (const f of ids) tickets.add(f);
    if (span && span.to > g.now) {
      tour = true;
      if (!tourEndKnown(g, p)) end = Math.max(end, span.to + DAY);
    }
  }
  const any = duties.size > 0;
  for (const s of segsOf(g, c)) {
    if (s.kind === 'log' || s.kind === 'sby' || s.leave) continue;
    const r = rest ? s.rest : 0;
    if (s.end + r <= g.now) continue;
    // A loose ticket home starting soon (a trip done, the ride home still to come).
    const home = s.kind === 'pos' && !s.dutyId && s.at === c.base && s.start <= soon && c.loc !== c.base;
    if (!(s.dutyId && duties.has(s.dutyId)) && !(s.ticketId && tickets.has(s.ticketId)) && !home) continue;
    // (A trip that ends away with no ticket home known yet: a day to get home.)
    end = Math.max(end, s.end + r + (s.at && s.at !== c.base ? DAY : 0));
  }
  if ((any || end > -Infinity) && rest && c.restUntil > g.now) end = Math.max(end, c.restUntil);
  return end > g.now ? { end, tour } : null;
}

/** Approved annual leave touching [from, to), earliest first. */
export function leaveIn(c: CrewMember, from: Minute, to: Minute): Block[] {
  return (c.blocks ?? []).filter((b) => isAnnual(b) && b.to > from && b.from < to).sort((a, b) => a.from - b.from);
}

export type CourseAfter = NonNullable<TrainingItem['after']>;

export interface CourseWindow {
  start: Minute;
  end: Minute;
  /** Why it starts later than it would: after the current trip, tour, or leave kept. */
  after?: CourseAfter;
  /** Approved annual leave inside the dates: the person is asked to move it (command and purser courses). */
  leave: Block[];
}

/**
 * When a course for c would run: today (an airport qualification: tomorrow or `day`), or from the midnight after their
 * current trip or tour once home and rested. An airport day also skips their annual leave (the training department
 * picks another day); a command or purser course lists the leave it lands on (`leave`). Pure.
 */
export function courseWindow(g: GameState, c: CrewMember, kind: TrainingKind, days: number, day?: Minute): CourseWindow {
  const t = tripEnd(g, c);
  let after: CourseAfter | undefined;
  let start: Minute;
  if (kind === 'airport') {
    start = Math.max(dayStart(g.now) + DAY, day !== undefined ? dayStart(day) : 0);
    if (t && ceilDay(t.end) > start) {
      start = ceilDay(t.end);
      after = t.tour ? 'tour' : 'trip';
    }
    for (let i = 0; i < 8; i++) {
      const b = leaveIn(c, start, start + days * DAY)[0];
      if (!b) break;
      start = ceilDay(b.to);
      after = 'leave';
    }
    return { start, end: start + days * DAY, ...(after ? { after } : {}), leave: [] };
  }
  start = g.now;
  let end = dayStart(g.now) + days * DAY;
  if (t) {
    start = ceilDay(t.end);
    end = start + days * DAY;
    after = t.tour ? 'tour' : 'trip';
  }
  return { start, end, ...(after ? { after } : {}), leave: leaveIn(c, start, end) };
}

/** '18 Sep' (the year left off). */
export const dayMonth = (t: Minute): string => fmtDate(t).replace(/ \d{4}$/, '');

const AFTER_WORD: Record<CourseAfter, string> = { trip: 'after their trip', tour: 'after their tour', leave: 'after their leave' };

/** 'Starts 18 Sep, after their trip' (or 'Starts today'). */
export function courseStartLine(g: GameState, w: Pick<CourseWindow, 'start' | 'after'>): string {
  if (w.start <= g.now) return 'Starts today';
  return `Starts ${dayMonth(w.start)}${w.after ? `, ${AFTER_WORD[w.after]}` : ''}`;
}

/** 'On leave 11–18 Sep: asked to move it' (the leave's last day shown). */
export function courseLeaveLine(g: GameState, b: Block): string {
  const a = dayMonth(b.from + 12 * 60);
  const z = dayMonth(b.to - 12 * 60);
  const [da, ma] = a.split(' ');
  const range = ma === z.split(' ')[1] ? `${da}–${z}` : `${a} – ${z}`;
  return b.from <= g.now ? `On leave until ${z}: kept` : `On leave ${range}: asked to move it`;
}

/** Plans row phase for a booked course. */
export const afterPhase = (a: CourseAfter | undefined): string | undefined => (a ? `Booked, ${AFTER_WORD[a]}` : undefined);
