import { describe, expect, it } from 'vitest';
import { DAY } from '../../engine/core/time';
import type { PlanRow } from '../../engine/crew';
import { newGame } from '../../engine/contracts/testkit';
import { trainingDash } from './trainingDash';

const row = (p: Partial<PlanRow>): PlanRow => ({ id: 'x', kind: 'upgrade', status: 'underway', who: 'A', people: 1, what: 'Command course', start: 0, end: 0, progress: 0, ...p });

describe('Crew › Training dashboard', () => {
  it('counts people in training, starts, finishes and a 12-week load', () => {
    const g = newGame(1);
    const t = g.now;
    const rows = [
      row({ id: 'a', status: 'underway', people: 3, start: t - DAY, end: t + 10 * DAY }),
      row({ id: 'b', status: 'booked', people: 2, start: t + 20 * DAY, end: t + 40 * DAY }),
      row({ id: 'c', kind: 'base', status: 'underway', people: 5, start: t - DAY, end: t + 5 * DAY }),
      row({ id: 'd', kind: 'next', status: 'planned', people: 9, start: t + DAY, end: t + 9 * DAY }),
    ];
    const d = trainingDash(g, rows, t);
    expect(d.inNow).toBeGreaterThanOrEqual(3);
    expect(d.starting).toBe(2);
    expect(d.finishing).toBe(3);
    expect(d.weeks).toHaveLength(12);
    expect(d.weeks[0]).toBe(3);
    expect(d.weeks[3]).toBe(2);
    expect(d.spendMonth).toBeGreaterThanOrEqual(0);
  });
});
