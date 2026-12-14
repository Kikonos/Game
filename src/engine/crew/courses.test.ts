// Courses round (the player: "After the trip, of course, duty comes first, always." "For question 2, it should be offered
// and highly encouraged to take it. That's how it is in real life."). A course booked for someone on a trip waits for
// it: they fly it, then the course starts the midnight after they are home and rested, booked in Crew › Plans until then
// (cancel: all of the fee back). A course over approved annual leave is offered: most move their leave to right after
// it (game RNG), a few keep it and the course waits for them. An airport day skips leave.

import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { BAL } from '../core/balance';
import { blockMinutes } from '../core/perf';
import { DAY, yearOf } from '../core/time';
import type { GameState, SimEvent } from '../core/types';
import { advanceTo } from '../sim';
import { ceilDay, courseLeaveLine, courseStartLine, courseWindow, tripEnd } from './courseStart';
import { dayIndex, midnight } from './dayPlan';
import { buildDuties } from './duties';
import { addCrew, everyTypeOnAoc, fixtureContract, fixtureGame } from './fixtures';
import { onTrainingDone, slideCourses, trainCrew } from './hr';
import { leaveYearOf } from './leave';
import { cancelPlan, crewPlans, planCancelQuote } from './plans';
import { autoRoster } from './roster';
import { touchCrew } from './timeline';

const H = 60;
const training = (g: GameState) => g.finance.current.lines.training ?? 0;
const career = BAL.career as { leaveAccept: number };

/** A DUS–FNC–DUS trip reporting in a few hours, crewed by the roster; `fo` is its first officer (6,000 h). */
function onTrip(): { g: GameState; flightId: string; backId: string; fo: string } {
  const g = everyTypeOnAoc(fixtureGame(5));
  g.company.cash = 20_000_000;
  const ac = Object.values(g.fleet)[0];
  ac.at = 'DUS';
  const std = Math.floor(g.now / DAY) * DAY + DAY + 17 * H;
  const b = blockMinutes(ac.typeId, 'DUS', 'FNC');
  const k = fixtureContract(g, { pattern: { kind: 'legs', legs: [] }, aircraftIds: [ac.id], start: std - DAY, end: std + 2 * DAY, product: { kind: 'charter', price: 120_000, depositPct: 0.3, balanceDaysBefore: 7, fuelEscalation: false }, penalties: { cancelScale: [], perDelay: 2_500, perCancelledLeg: 15_000 } });
  const f = addFlight(g, { no: 'AW816', aircraftId: ac.id, contractId: k.id, kind: 'revenue', from: 'DUS', to: 'FNC', std, sta: std + b, pax: 170 });
  const back = addFlight(g, { no: 'AW817', aircraftId: ac.id, contractId: k.id, kind: 'revenue', from: 'FNC', to: 'DUS', std: std + b + 50, sta: std + 2 * b + 50, pax: 160 });
  buildDuties(g, ac.id, g.now, g.now + 8 * DAY);
  autoRoster(g);
  // The trip reports within the day (as the player's Nairobi tour was under way).
  g.now = Math.max(g.now, std - 20 * H);
  const fo = g.pairings[g.duties[f.dutyId!].pairingId].slots.find((s) => s.role === 'FO' && s.crewId)!.crewId!;
  g.crew[fo].totalHours = 6_000;
  touchCrew(g);
  return { g, flightId: f.id, backId: back.id, fo };
}

const seated = (g: GameState, flightId: string, id: string) => g.pairings[g.duties[g.flights[flightId].dutyId!].pairingId].slots.some((s) => s.crewId === id);

describe('a course waits for the trip', () => {
  it('a first officer on a trip flies it: the command course is booked from the midnight after they are home and rested', () => {
    const { g, flightId, backId, fo } = onTrip();
    const c = g.crew[fo];
    const t = tripEnd(g, c)!;
    expect(t.end).toBeGreaterThan(g.flights[backId].sta);
    const w = courseWindow(g, c, 'command', BAL.commandUpgrade.days);
    expect(w).toMatchObject({ start: ceilDay(t.end), end: ceilDay(t.end) + BAL.commandUpgrade.days * DAY, after: 'trip' });
    expect(courseStartLine(g, w)).toMatch(/^Starts \d+ [A-Z][a-z]{2}, after their trip$/);
    const cash = training(g);
    const r = trainCrew(g, fo, 'command', c.ratings[0]);
    expect(r.ok).toBe(true);
    expect(r.ok && r.msg).toMatch(/starts \d+ [A-Z][a-z]{2}, after their trip$/);
    const item = g.training.find((x) => x.crewId === fo)!;
    expect(item).toMatchObject({ start: w.start, end: w.end, after: 'trip' });
    // Still on the trip, nothing short, not in training yet.
    expect(seated(g, flightId, fo)).toBe(true);
    expect(seated(g, backId, fo)).toBe(true);
    expect(g.flights[flightId].crewLost).toBeUndefined();
    expect(c.status).not.toBe('training');
    // Crew › Plans: booked, after their trip; cancel gives all of the fee back.
    const row = crewPlans(g).find((x) => x.id === `course:${item.id}`)!;
    expect(row).toMatchObject({ status: 'booked', progress: 0, phase: 'Booked, after their trip' });
    expect(planCancelQuote(g, row.id)).toMatchObject({ block: null, refund: item.cost, lost: 0 });
    expect(training(g)).toBe(cash - item.cost);
    expect(cancelPlan(g, row.id).ok).toBe(true);
    expect(training(g)).toBe(cash);
    expect(g.training.some((x) => x.id === item.id)).toBe(false);
    expect((c.blocks ?? []).some((b) => b.why === 'training')).toBe(false);
  });

  it('played on: they fly both legs, then the course begins on its day', () => {
    const { g, flightId, backId, fo } = onTrip();
    expect(trainCrew(g, fo, 'command', g.crew[fo].ratings[0]).ok).toBe(true);
    const item = g.training.find((x) => x.crewId === fo)!;
    advanceTo(g, item.start + 2 * H, new Set());
    expect(g.now).toBeGreaterThan(item.start);
    // (Someone else's sick call may change a seat: never the first officer's course.)
    for (const id of [flightId, backId]) expect(g.flights[id]?.crewLost?.crewId).not.toBe(fo);
    const now = g.training.find((x) => x.id === item.id)!;
    expect(now.start).toBeGreaterThan(g.flights[backId]?.sta ?? 0);
    expect(g.crew[fo].status).toBe('training');
    expect(crewPlans(g).find((x) => x.id === `course:${item.id}`)?.status).toBe('underway');
  }, 60_000);

  it('a trip that runs later moves the course with it, end event and all', () => {
    const { g, fo } = onTrip();
    expect(trainCrew(g, fo, 'command', g.crew[fo].ratings[0]).ok).toBe(true);
    const c = g.crew[fo];
    const item = g.training.find((x) => x.crewId === fo)!;
    const len = item.end - item.start;
    // As if booked before the trip grew: the course would begin before the trip's work is done.
    const early = ceilDay(g.now);
    const blk = c.blocks!.find((b) => b.why === 'training' && b.from === item.start)!;
    blk.from = early;
    blk.to = early + len;
    const oldEnd = early + len;
    item.start = early;
    item.end = oldEnd;
    touchCrew(g);
    expect(slideCourses(g)).toBe(1);
    const t = tripEnd(g, c)!;
    expect(item.start).toBe(ceilDay(t.end));
    expect(item.end).toBe(item.start + len);
    expect(c.blocks!.some((b) => b.why === 'training' && b.from === item.start && b.to === item.end)).toBe(true);
    expect(g.messages.some((m) => /: command course moved to \d+ [A-Z][a-z]{2}$/.test(m.title))).toBe(true);
    // The old end event finds the course still to come: nothing happens.
    g.now = oldEnd;
    onTrainingDone(g, { t: oldEnd, type: 'training.done', id: item.id } as SimEvent);
    expect(g.training.some((x) => x.id === item.id)).toBe(true);
    expect(c.role).toBe('FO');
    expect(slideCourses(g)).toBe(0);
  });
});

/** A cabin crew member at home (purser course ready) with approved annual leave from day `inDays`, `days` long. */
function withLeave(seed = 6, inDays = 2, days = 7): { g: GameState; id: string; from: number; to: number } {
  const g = everyTypeOnAoc(fixtureGame(seed));
  g.company.cash = 20_000_000;
  const [id] = addCrew(g, { CC: 1 }, 'A320');
  const c = g.crew[id];
  c.totalHours = 2_000;
  c.hired = g.now - 3 * 365 * DAY;
  const k = dayIndex(c.base, g.now) + inDays;
  const from = midnight(c.base, k);
  const to = midnight(c.base, k + days);
  (c.blocks ??= []).push({ from, to, why: 'leave', annual: true });
  leaveYearOf(g, c, yearOf(from + 720), true).booked += days;
  (g.leaveRequests ??= []).push({ id: `lv-${id}`, crewId: id, from, days, made: g.now - 30 * DAY, status: 'approved', decided: g.now - 20 * DAY, by: 'rules' });
  touchCrew(g);
  return { g, id, from, to };
}

const withAccept = <T,>(p: number, f: () => T): T => {
  const was = career.leaveAccept;
  career.leaveAccept = p;
  try {
    return f();
  } finally {
    career.leaveAccept = was;
  }
};

const bookedDays = (g: GameState, id: string) => Object.values(g.crew[id].leaveYears ?? {}).reduce((s, y) => s + y.booked, 0);

describe('a course over approved leave', () => {
  it('the dialog shows the leave the course lands on', () => {
    const { g, id } = withLeave();
    const w = courseWindow(g, g.crew[id], 'sccm', BAL.sccmCourse.days);
    expect(w.start).toBe(g.now);
    expect(w.leave.length).toBe(1);
    expect(courseLeaveLine(g, w.leave[0])).toMatch(/^On leave (\d+–\d+ [A-Z][a-z]{2}|\d+ [A-Z][a-z]{2} – \d+ [A-Z][a-z]{2}): asked to move it$/);
  });

  it('accepted: the leave moves to right after the course, same days, approved, the year still adds up', () => {
    const { g, id, from, to } = withLeave();
    const c = g.crew[id];
    const days0 = bookedDays(g, id);
    expect(withAccept(1, () => trainCrew(g, id, 'sccm', 'A320')).ok).toBe(true);
    const item = g.training.find((x) => x.crewId === id)!;
    expect(item.start).toBe(g.now);
    expect(item.after).toBeUndefined();
    expect(c.blocks!.some((b) => b.annual && b.from === from)).toBe(false);
    const moved = c.blocks!.find((b) => b.annual)!;
    expect(moved.from).toBe(midnight(c.base, dayIndex(c.base, item.end - 1) + 1));
    expect(moved.to - moved.from).toBe(to - from);
    expect(moved.from).toBeGreaterThanOrEqual(item.end - DAY);
    expect(bookedDays(g, id)).toBe(days0);
    expect(g.leaveRequests!.find((q) => q.crewId === id)).toMatchObject({ status: 'approved', from: moved.from });
    expect(g.messages.some((m) => m.title === `${c.first} ${c.last} moves leave for the purser course`)).toBe(true);
  });

  it('declined: they keep their leave and the course starts after it', () => {
    const { g, id, from, to } = withLeave();
    const c = g.crew[id];
    expect(withAccept(0, () => trainCrew(g, id, 'sccm', 'A320')).ok).toBe(true);
    const item = g.training.find((x) => x.crewId === id)!;
    expect(item).toMatchObject({ start: ceilDay(to), end: ceilDay(to) + BAL.sccmCourse.days * DAY, after: 'leave' });
    expect(c.blocks!.some((b) => b.annual && b.from === from && b.to === to)).toBe(true);
    expect(c.status).not.toBe('training');
    expect(g.messages.some((m) => m.title === `${c.first} ${c.last} keeps their leave`)).toBe(true);
    expect(crewPlans(g).find((r) => r.id === `course:${item.id}`)).toMatchObject({ status: 'booked', phase: 'Booked, after their leave' });
  });

  it('most say yes, drawn from the game RNG: the same seed, the same answer', () => {
    let yes = 0;
    const n = 20;
    for (let s = 1; s <= n; s++) {
      const a = withLeave(s);
      const b = withLeave(s);
      trainCrew(a.g, a.id, 'sccm', 'A320');
      trainCrew(b.g, b.id, 'sccm', 'A320');
      const moved = (x: typeof a) => !x.g.crew[x.id].blocks!.some((bl) => bl.annual && bl.from === x.from);
      expect(moved(a)).toBe(moved(b));
      if (moved(a)) yes++;
    }
    expect(yes).toBeGreaterThanOrEqual(14);
  }, 60_000);

  it('an airport day skips annual leave (no need to move it for one simulator day)', () => {
    const g = everyTypeOnAoc(fixtureGame(6));
    g.company.cash = 20_000_000;
    const [id] = addCrew(g, { CPT: 1 }, 'A320');
    const c = g.crew[id];
    delete c.airports;
    const k = dayIndex(c.base, g.now) + 1;
    const to = midnight(c.base, k + 5);
    (c.blocks ??= []).push({ from: midnight(c.base, k), to, why: 'leave', annual: true });
    expect(trainCrew(g, id, 'airport', 'A320', 'FNC').ok).toBe(true);
    const item = g.training.find((x) => x.crewId === id)!;
    expect(item.start).toBe(ceilDay(to));
    expect(item.after).toBe('leave');
    expect(c.blocks!.some((b) => b.annual && b.to === to)).toBe(true);
  });
});
