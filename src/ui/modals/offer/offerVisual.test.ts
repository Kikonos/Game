import { describe, expect, it } from 'vitest';
import { cancelSteps, chipText, moneySplit } from './offerVisual';

describe('offer visuals', () => {
  it('cancellation tiers as steps', () => {
    expect(cancelSteps([[60, 0.15], [30, 0.35], [14, 0.6], [0, 1]])).toEqual([
      { label: '60+ d', pct: 15 }, { label: '30+ d', pct: 35 }, { label: '14+ d', pct: 60 }, { label: '<14 d', pct: 100 },
    ]);
    expect(cancelSteps([[0, 0.5]])).toEqual([{ label: 'Any time', pct: 50 }]);
  });
  it('a chip drops the closing bracket only', () => {
    expect(chipText('All sectors direct (longest 939 nm of 2,565 nm)')).toBe('All sectors direct');
    expect(chipText('Cabin 189Y')).toBe('Cabin 189Y');
    expect(chipText('(odd)')).toBe('(odd)');
  });
  it('costs and margin of the revenue, or the loss past it', () => {
    expect(moneySplit(100, 40)).toEqual({ cost: 0.4, margin: 0.6, loss: 0 });
    expect(moneySplit(50, 100)).toEqual({ cost: 0.5, margin: 0, loss: 0.5 });
  });
});
