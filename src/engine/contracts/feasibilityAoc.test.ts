// v0.30.6 an offer checks that its type is on our AOC by the job's start (Chevron signed an A380 job for Saudia from
// 31 Oct with the variation due 5 Dec: every leg was then stopped at the gate).

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import { feasibility } from './feasibility';
import { addAircraft, legsOffer, newGame } from './testkit';

describe('v0.30.6 the type on our AOC by the start', () => {
  it('a variation due after the start says no; granted before it, nothing about the AOC', () => {
    const g = newGame(2);
    const s = g.now + 40 * DAY;
    const o = legsOffer(g, [['LIS', 'FNC', s], ['FNC', 'LIS', s + 4 * 60]], 200);
    const ac = addAircraft(g, 'a333');
    ac.delivery = { ...(ac.delivery ?? {}), arrived: g.now - DAY } as never;
    g.company.approvals.push('widebody');
    g.company.aocFamilies = ['A320', 'B777'];
    g.company.aocVariations = [{ family: 'A330/340', filed: g.now - 60 * DAY, done: s + 30 * DAY, cost: 150_000 }] as never;
    const line = feasibility(g, o.id, ac.id).checks.find((c) => c.id === 'approvals');
    expect(line?.level).toBe('no');
    expect(line?.label).toMatch(/is on our AOC from .+, after the job starts$/);
    g.company.aocVariations = [{ family: 'A330/340', filed: g.now - 60 * DAY, done: g.now + DAY, cost: 150_000, granted: g.now }] as never;
    g.company.aocFamilies.push('A330/340');
    expect(feasibility(g, o.id, ac.id).checks.find((c) => c.id === 'approvals')?.label ?? '').not.toMatch(/AOC/);
  });
});
