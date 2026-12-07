// v0.28.2 (player, Sal wet lease) a negotiation term that moves the job a few days so an aircraft fits.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import { deserialize, serialize } from '../save';
import { counterOffer } from './accept';
import { moveDates, shiftCost, shiftNow, shiftRange, withShift } from './dateShift';
import { applyTerms, proposalRatio, termsText } from './negotiation';
import { newGame, offer } from './testkit';

describe('new dates in a negotiation', () => {
  it('moves the whole job and puts it back exactly', () => {
    const g = newGame(3);
    const o = offer(g, 'seasonBase');
    const p0 = o.pattern, s0 = o.start, e0 = o.end;
    const seen = withShift(o, 5, () => ({ start: o.start, end: o.end, from: o.pattern.kind === 'base' ? o.pattern.from : 0 }));
    expect(seen.start - s0).toBe(5 * DAY);
    expect(seen.end - e0).toBe(5 * DAY);
    if (p0.kind === 'base') expect(seen.from - p0.from).toBe(5 * DAY);
    // The very same pattern object comes back (plan.ts caches rotations by it).
    expect(o.pattern).toBe(p0);
    expect([o.start, o.end]).toEqual([s0, e0]);
  });

  it('only on work whose dates can move, a week either way, and the client feels it like a small ask', () => {
    const g = newGame(3);
    const base = offer(g, 'seasonBase');
    expect(shiftRange(g, base)).toMatchObject({ max: 7 });
    expect(shiftRange(g, { ...base, archetype: 'sports' })).toBeNull();
    expect(shiftRange(g, { ...base, archetype: 'aogCover' })).toBeNull();
    expect(shiftRange(g, { ...base, urgency: 'urgent' })).toBeNull();
    const asking = base.product.kind === 'wet' ? base.product.ratePerBH : 0;
    expect(proposalRatio(base, asking, { shift: 3 })).toBeCloseTo(1 + shiftCost(base, 3), 6);
    expect(shiftCost(base, 7)).toBeLessThan(0.08);
    // A lower price can pay for the move.
    expect(proposalRatio(base, asking * 0.94, { shift: 7 })).toBeLessThan(1);
    expect(termsText(base, { shift: -2 })).toBe('dates 2 days earlier');
  });

  it('a counter with new dates is checked on those dates, and the dates go with the terms on the table', () => {
    const g = newGame(3);
    const o = offer(g, 'seasonBase');
    const ac = Object.keys(g.fleet)[0];
    const asking = o.product.kind === 'wet' ? o.product.ratePerBH : 0;
    expect(counterOffer(g, o.id, asking, [ac], { terms: { shift: 30 } }).ok).toBe(false);
    const s0 = o.start;
    const r = counterOffer(g, o.id, asking, [ac], { terms: { shift: 4 } });
    expect(r.ok).toBe(true);
    // Nothing moves until the client answers.
    expect(o.start).toBe(s0);
    applyTerms(o, asking, { shift: 4 });
    expect(o.start - s0).toBe(4 * DAY);
    expect(shiftNow(o)).toBe(4);
    // Their proposal without the move puts the original dates back.
    applyTerms(o, asking, undefined);
    expect(o.start).toBe(s0);
    // Saves keep the original start.
    applyTerms(o, asking, { shift: -1 });
    const b = deserialize(serialize(g)).offers[o.id];
    expect(b.counter?.orig?.at).toBe(s0);
    expect(b.start).toBe(s0 - DAY);
  });

  it('moveDates shifts legs and billing windows', () => {
    const g = newGame(3);
    const o = offer(g, 'tourSeries');
    const legs = o.pattern.kind === 'legs' ? o.pattern.legs.map((l) => l.dep) : [];
    o.terms = [[o.start, o.end]];
    moveDates(o, 2 * DAY);
    if (o.pattern.kind === 'legs') expect(o.pattern.legs.map((l) => l.dep - 2 * DAY)).toEqual(legs);
    expect(o.terms[0][0]).toBe(o.start);
  });
});
