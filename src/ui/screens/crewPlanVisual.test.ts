import { describe, expect, it } from 'vitest';
import { roleBar } from './crewPlanVisual';

describe('roleBar', () => {
  it('working, away and joining add up to have; the need is a tick on the same track', () => {
    const b = roleBar({ have: 22, need: 18, joining: 2, away: 1 });
    const top = 22 * 1.08;
    expect(b.work).toBeCloseTo((19 / top) * 100);
    expect(b.away).toBeCloseTo((1 / top) * 100);
    expect(b.joining).toBeCloseTo((2 / top) * 100);
    expect(b.need).toBeCloseTo((18 / top) * 100);
  });
  it('short: the need sets the track', () => {
    const b = roleBar({ have: 5, need: 10, joining: 0, away: 0 });
    expect(b.need).toBeCloseTo(100 / 1.08);
    expect(b.work).toBeCloseTo(50 / 1.08);
  });
  it('nothing needed, nothing held', () => {
    expect(roleBar({ have: 0, need: 0, joining: 0, away: 0 })).toEqual({ work: 0, away: 0, joining: 0, need: 0 });
  });
});
