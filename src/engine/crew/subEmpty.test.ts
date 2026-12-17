// Debug round (16 Dec 2026): Crew Control's sub-charter on an empty leg the aircraft still has to fly. The hand-over
// took the job after the leg and dropped the leg with it; the planner made the leg anew at once, crewless, and the next
// card handed over the next job too (seed 5: CS-TCP's MUC–MAN re-made 4 times in a day; seed 4: CS-TMH's CHQ–BCN).

import { describe, expect, it } from 'vitest';
import { acceptOffer } from '../contracts';
import { leased, legsOffer, newGame } from '../contracts/testkit';
import { flightsOf } from '../core/entities';
import { DAY } from '../core/time';
import type { Aircraft, GameState } from '../core/types';
import { rotationOf, subcharterQuotes } from '../ops/subcharter';
import { crewControl, emptyStillFlown } from './control';

function sign(g: GameState, ac: Aircraft, legs: [string, string, number][]): void {
  const o = legsOffer(g, legs, 150);
  o.broker = undefined;
  const r = acceptOffer(g, o.id, [ac.id]);
  if (!r.ok) throw new Error(r.error);
}

/** A one-way LIS–FUE, then LIS–MAD–LIS the same evening (the empty FUE–LIS leads into it), then `next`. */
function setup(next: [string, string, number][] | null) {
  const g = newGame(6);
  const ac = leased(g);
  const t0 = Math.floor(g.now / DAY) * DAY + 3 * DAY;
  sign(g, ac, [['LIS', 'FUE', t0 + 8 * 60]]);
  sign(g, ac, [['LIS', 'MAD', t0 + 18 * 60], ['MAD', 'LIS', t0 + 21 * 60]]);
  if (next) sign(g, ac, next.map(([a, b, h]) => [a, b, t0 + h * 60] as [string, string, number]));
  const empty = flightsOf(g, ac.id).find((f) => f.kind === 'positioning' && f.from === 'FUE' && f.status === 'scheduled');
  return { g, ac, t0, empty };
}

describe('sub-charter on an empty leg the aircraft still flies', () => {
  it('not offered when the aircraft still has to leave after the hand-over (the next job starts elsewhere)', () => {
    const { g, empty } = setup([['LIS', 'OPO', 48], ['OPO', 'LIS', 51]]);
    expect(empty?.to).toBe('LIS');
    const rot = rotationOf(g, empty!.id).map((f) => f.id);
    expect(rot).toContain(empty!.id);
    expect(rot.length).toBeGreaterThan(1);
    expect(emptyStillFlown(g, empty!, rot)).toBe(true);
    // Tagged to the job it flies into (as a move into a live job is): a rival can quote the hand-over.
    const job = g.flights[rot[1]];
    empty!.contractId = job.contractId;
    expect(subcharterQuotes(g, rot).some((q) => q.available)).toBe(true);
    const v = crewControl(g, empty!.id, { only: ['subcharter'], noCard: true });
    const s = v?.solutions.find((x) => x.id === 'subcharter');
    expect(s?.available).toBe(false);
    expect(s?.why).toMatch(/still has to leave/);
  });

  it('nor with nothing after it while the leg leaves away from base (the aircraft still goes home)', () => {
    const { g, empty } = setup(null);
    expect(emptyStillFlown(g, empty!, rotationOf(g, empty!.id).map((f) => f.id))).toBe(true);
  });

  it('offered when the hand-over leaves the aircraft where the next job starts (the leg is no longer needed)', () => {
    const { g, empty } = setup([['FUE', 'LIS', 48]]);
    expect(empty).toBeDefined();
    expect(emptyStillFlown(g, empty!, rotationOf(g, empty!.id).map((f) => f.id))).toBe(false);
  });

  it('a revenue leg is never held back by it', () => {
    const { g, ac } = setup([['LIS', 'OPO', 48], ['OPO', 'LIS', 51]]);
    const rev = flightsOf(g, ac.id).find((f) => f.kind === 'revenue' && f.from === 'LIS' && f.to === 'MAD')!;
    expect(emptyStillFlown(g, rev, rotationOf(g, rev.id).map((f) => f.id))).toBe(false);
  });
});
