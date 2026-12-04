// v0.27.2 (bmx87mbgslacs) the sub-lease day list shows every day left, by week.
import { describe, expect, it } from 'vitest';
import { DAY, dayIndex, fromUTC, toDate } from '../../engine/core/time';
import { daysByWeek } from './SubcharterModal';

describe('sub-lease days by week (v0.27.2, report bmx87mbgslacs)', () => {
  it('weeks start on Monday and no day is dropped', () => {
    // 12 Oct 2028 (a Thursday) for 28 days, in game days (the game's EPOCH, not 1970).
    const d0 = dayIndex(fromUTC(2028, 10, 12));
    const days = Array.from({ length: 28 }, (_, i) => ({ day: d0 + i }));
    const weeks = daysByWeek(days);
    expect(weeks.flatMap((w) => w.days).length).toBe(28);
    expect(weeks.map((w) => toDate(w.week * DAY).getUTCDay())).toEqual(weeks.map(() => 1));
    expect(weeks[0].days.length).toBe(4);
    expect(weeks.length).toBe(5);
  });
});
