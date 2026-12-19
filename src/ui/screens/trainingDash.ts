// Crew › Training (the player: "imitate a training department like in real airlines"): the dashboard's numbers.
// From the plan rows (crew/plans.ts), the crew, the recurrent checks and the month statements. Pure.

import { DAY } from '../../engine/core/time';
import type { GameState, Minute } from '../../engine/core/types';
import { checksSummary, type PlanRow } from '../../engine/crew';
import { isPilotRole } from './screenLogic';

export interface TrainingDash {
  /** People in a course, class or check right now. */
  inNow: number;
  pilotsIn: number;
  cabinIn: number;
  /** Share of all crew away from the line for training now, 0 to 1. */
  share: number;
  /** People starting / finishing within 30 days. */
  starting: number;
  finishing: number;
  /** Recurrent checks: due in 30 days, booked, lapsed, failed in 12 months. */
  due: number;
  booked: number;
  lapsed: number;
  fails: number;
  /** Training cost this month and the last 12 closed months (positive). */
  spendMonth: number;
  spendYear: number;
  /** People in training each of the next 12 weeks. */
  weeks: number[];
}

/** Rows that take people off the line (a base move and an unbooked plan do not). */
const busy = (r: PlanRow) => r.kind !== 'base' && r.kind !== 'next' && r.kind !== 'hire' && r.status !== 'planned';

export function trainingDash(g: GameState, rows: PlanRow[], now: Minute = g.now): TrainingDash {
  const crew = Object.values(g.crew);
  const inCrew = crew.filter((c) => c.status === 'training');
  const live = rows.filter((r) => busy(r) && r.status === 'underway');
  const inNow = Math.max(inCrew.length, live.reduce((s, r) => s + r.people, 0));
  const pilotsIn = inCrew.filter((c) => isPilotRole(c.role)).length;
  const soon = now + 30 * DAY;
  const starting = rows.filter((r) => busy(r) && r.status === 'booked' && r.start <= soon).reduce((s, r) => s + r.people, 0);
  const finishing = rows.filter((r) => busy(r) && r.status === 'underway' && r.end <= soon).reduce((s, r) => s + r.people, 0);
  const ck = checksSummary(g);
  const spend = (v: number | undefined) => Math.max(0, -(v ?? 0));
  const hist = g.finance.history.slice(-12);
  const weeks = Array.from({ length: 12 }, (_, i) => {
    const a = now + i * 7 * DAY;
    const b = a + 7 * DAY;
    return rows.filter((r) => busy(r) && r.start < b && r.end > a).reduce((s, r) => s + r.people, 0);
  });
  return {
    inNow,
    pilotsIn,
    cabinIn: inCrew.length - pilotsIn,
    share: crew.length ? inNow / crew.length : 0,
    starting,
    finishing,
    due: ck.due,
    booked: ck.booked,
    lapsed: ck.lapsed,
    fails: ck.fails,
    spendMonth: spend(g.finance.current.lines.training),
    spendYear: hist.reduce((s, m) => s + spend(m.lines.training), 0),
    weeks,
  };
}
