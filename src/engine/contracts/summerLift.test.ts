// v0.27 (v27-ops) 'rest of summer' wet leases: an airline short of lift in the peak wet-leases an A320 or a 737 for
// 4–8 weeks at a week or two's notice, asked from 20 June to 31 July, over by 15 September.
import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { DAY, fromUTC } from '../core/time';
import type { GameState } from '../core/types';
import { acceptOffer } from '.';
import { dailySummerLift, SUMMER_CAUSES, summerAsking } from './summerLift';
import { leased, newGame } from './testkit';

/** A new game moved to `t` (its aircraft idle all summer). */
function at(t: number): GameState {
  const g = newGame(11);
  for (const o of Object.values(g.offers)) delete g.offers[o.id];
  g.now = t;
  return g;
}

/** Days until an offer comes (the daily roll), at most `n`. */
function firstOffer(g: GameState, n = 40) {
  for (let i = 0; i < n; i++) {
    const o = dailySummerLift(g);
    if (o) return o;
    g.now += DAY;
  }
  return null;
}

describe('v0.27 rest of summer leases', () => {
  it('asked from 20 June to 31 July only', () => {
    expect(summerAsking(fromUTC(2027, 6, 19, 23))).toBe(false);
    expect(summerAsking(fromUTC(2027, 6, 20))).toBe(true);
    expect(summerAsking(fromUTC(2027, 7, 31, 23))).toBe(true);
    expect(summerAsking(fromUTC(2027, 8, 1))).toBe(false);
    expect(dailySummerLift(at(fromUTC(2027, 5, 10)))).toBeNull();
  });

  it('a 4–8 week narrowbody wet lease starting 7–12 days out, over by 15 Sep, at the summer ACMI rate, marked with its weeks', () => {
    const g = at(fromUTC(2027, 6, 22));
    const o = firstOffer(g)!;
    expect(o).toBeTruthy();
    expect(o.archetype).toBe('seasonBase');
    expect(o.title).toMatch(/^Rest of summer at /);
    expect(o.summer!.weeks).toBeGreaterThanOrEqual(4);
    expect(o.summer!.weeks).toBeLessThanOrEqual(8);
    expect(SUMMER_CAUSES as readonly string[]).toContain(o.summer!.cause);
    expect(o.blurb).toContain(o.summer!.cause);
    expect(o.start - g.now).toBeGreaterThanOrEqual(6 * DAY);
    expect(o.start - g.now).toBeLessThanOrEqual(13 * DAY);
    expect(o.end).toBeLessThanOrEqual(fromUTC(2027, 9, 16));
    expect(o.requirements.body).toBe('narrow');
    expect(o.paint).toBeUndefined();
    expect(o.product.kind).toBe('wet');
    // Real 2023–2025 summer ACMI quotes for an A320 / 737-800: about $3,500–6,000 a block hour with crew.
    if (o.product.kind === 'wet') {
      expect(o.product.ratePerBH).toBeGreaterThanOrEqual(3500);
      expect(o.product.ratePerBH).toBeLessThanOrEqual(6000);
    }
    // Answered within days, not a week.
    expect(o.expires - g.now).toBeLessThanOrEqual(BAL.summerLift.answerDays[1] * DAY + 1);
    // One open at a time.
    expect(dailySummerLift(g)).toBeNull();
  });

  it('signed, the contract keeps the sun mark and the weeks; at most perYear a summer', () => {
    const g = at(fromUTC(2027, 6, 22));
    const o = firstOffer(g)!;
    const r = acceptOffer(g, o.id, [leased(g).id]);
    expect(r.ok).toBe(true);
    expect(r.ok && g.contracts[r.data!.contractId].summer).toEqual(o.summer);
    let n = 1;
    for (let i = 0; i < 40; i++) {
      for (const x of Object.values(g.offers)) if (x.summer) x.status = 'declined';
      if (dailySummerLift(g)) n++;
      g.now += DAY;
    }
    expect(n).toBeLessThanOrEqual(BAL.summerLift.perYear);
    expect(g.stats.summerLift!.n).toBe(n);
  });

  it('deterministic: the same game asks the same lease', () => {
    const a = firstOffer(at(fromUTC(2027, 6, 22)))!;
    const b = firstOffer(at(fromUTC(2027, 6, 22)))!;
    expect(b.title).toBe(a.title);
    expect(b.start).toBe(a.start);
    expect(b.summer).toEqual(a.summer);
  });
});
