// Save round (Dec 2026, the player's save on v0.29, 12 Sep 2030): Bruno Silva, a far base's reserve purser, stood by at
// Nairobi for his set's duty. The duty reported 6 h late, so his day ended at 19:05, not 13:05, and the 36 h before his
// next hotel standby fell to 33:55. The day planner read his timeline as clean from its memory of the day before (the
// day's work was not in the remembered signature), kept the window, and he went 227 h without a weekly recovery.

import { describe, expect, it } from 'vitest';
import { newGame } from '../contracts/testkit';
import { DAY } from '../core/time';
import { dayIndex, midnight, planStandby } from './dayPlan';
import { evalSegs } from './rules';
import { ctxOf, segsOf, touchCrewState } from './timeline';

const H = 60;

describe('save round: the weekly recovery after a day that ran late', () => {
  it('a standby window that a later end of the day before cuts into the 36 h goes the next morning', () => {
    const g = newGame(7);
    const c = Object.values(g.crew).find((x) => x.role === 'PUR' && x.base === 'LIS' && x.loc === 'LIS' && x.status === 'available' && !x.blocks?.length)!;
    expect(c).toBeTruthy();
    const T0 = midnight('LIS', dayIndex('LIS', g.now) + 2);
    g.now = T0 + 5 * H;
    // A duty that ended at 20:00 local the evening before, then the day's work (08:00–18:00) and a window two days on:
    // 38 h with two local nights in between, the recovery the 168 h since the last one needs.
    c.log = [{ start: T0 - 14 * H, end: T0 - 4 * H, fdp: 10 * H, block: 7 * H, sectors: 2, augmented: false, disruptive: false }];
    c.restUntil = T0 + 8 * H;
    c.lastRecovery = T0 - 5 * DAY;
    c.loc = c.base;
    const day = { from: T0 + 8 * H, to: T0 + 18 * H };
    const next = T0 + 2 * DAY + 8 * H;
    c.standby = [day, { from: next, to: next + 10 * H }];
    touchCrewState(g);
    const recovery = () => evalSegs(ctxOf(g, c), segsOf(g, c)).filter((i) => i.code === 'recovery' && i.level === 'illegal');
    planStandby(g);
    expect(recovery()).toEqual([]);
    expect(c.standby?.some((w) => w.from === next && w.kind !== 'reserve')).toBe(true);
    // The day runs 4 h late (the reserve's set reported late): 34 h left before the window, no recovery in 168 h.
    c.standby = c.standby!.map((w) => (w.from === day.from ? { ...w, to: T0 + 22 * H } : w));
    touchCrewState(g);
    expect(recovery().length).toBeGreaterThan(0);
    g.now += DAY;
    planStandby(g);
    expect(recovery()).toEqual([]);
    expect(c.standby?.some((w) => w.from === next && w.calledAt === undefined)).toBe(false);
  });
});
