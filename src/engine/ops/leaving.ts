// v0.27.2 the player (bmx87gq95dtji, 12 Oct 2028): "CS-TTA is not going back to the lessor at that time and is
// available to change a flight. I don't get it." Booking a lease return (CS-TTA's for Nov 2029, a year ahead) set
// `returning`, and every check that read it treated the aircraft as leaving at once: no trip moved to it, no AOG swap,
// no positioning, no refit, no dry lease out, no client repaint after a job. A booked return now only stops work that
// would still be running when the aircraft leaves (its return ferry, else its return check).

import type { Aircraft, GameState, Minute } from '../core/types';

/** How soon a booked return counts as leaving now (parking, sending an idle aircraft home, new work in the market). */
export const RETURN_SOON = 14 * 24 * 60;

/** When the booked return takes the aircraft away: its first return ferry still to fly, else the return check. Pure. */
export function returnStart(g: GameState, ac: Aircraft): Minute | null {
  const r = ac.returning;
  if (!r) return null;
  const fs = r.ferryIds.map((id) => g.flights[id]).filter((f) => f && f.status === 'scheduled');
  if (fs.length) return Math.min(...fs.map((f) => f.std));
  return g.maintenance[r.maintId]?.start ?? g.now;
}

/** The aircraft leaves the fleet (sold and handed over, or its booked return starts) before `until`. Pure. */
export function leavesBy(g: GameState, ac: Aircraft, until: Minute): boolean {
  if (ac.sale && ac.sale.closes < until) return true;
  const r = returnStart(g, ac);
  return r !== null && r < until;
}

/** Going back to the lessor within RETURN_SOON (or sold): no new work for it. Pure. */
export const leavingSoon = (g: GameState, ac: Aircraft): boolean => !!ac.sale || leavesBy(g, ac, g.now + RETURN_SOON);
