// Crew › Plans list logic (crewPlansLogic.ts): groups, and the fold that never hides a row asking for a look.

import { describe, expect, it } from 'vitest';
import type { PlanRow } from '../../engine/crew';
import { groupOf, KIND_ORDER, planRowsShown } from './crewPlansLogic';

const row = (i: number, attention?: string): PlanRow => ({ id: `check:${i}`, kind: 'check', status: 'booked', who: `P${i}`, people: 1, what: 'Sim check', start: i, end: i + 1, progress: 0, ...(attention ? { attention } : {}) });

describe('Crew › Plans list', () => {
  it('purser courses sit with upgrades, next classes with classes, every group in the order', () => {
    expect(groupOf('purser')).toBe('upgrade');
    expect(groupOf('next')).toBe('class');
    for (const k of ['class', 'upgrade', 'base', 'cadets', 'airport', 'check'] as const) expect(KIND_ORDER).toContain(groupOf(k));
  });

  it('folds long groups but always shows rows that ask for a look', () => {
    const rows = [...Array.from({ length: 10 }, (_, i) => row(i)), row(10, 'Grounded until done'), row(11, 'Grounded until done')];
    const f = planRowsShown(rows, false, 6);
    expect(f.rows).toHaveLength(6);
    expect(f.more).toBe(6);
    expect(f.rows.filter((r) => r.attention)).toHaveLength(2);
    expect(planRowsShown(rows, true, 6)).toEqual({ rows, more: 0 });
    expect(planRowsShown(rows.slice(0, 4), false, 6).more).toBe(0);
  });
});
