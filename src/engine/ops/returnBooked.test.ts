// v0.27.2 the player (bmx87gq95dtji): "CS-TTA is not going back to the lessor at that time and is available to change
// a flight. I don't get it." A lease return booked a year ahead stopped every new use of the aircraft at once. Now it
// only stops work that would still run when the return starts.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import { acceptOffer } from '../contracts';
import { leased, legsOffer, newGame, owned } from '../contracts/testkit';
import { settle } from '../sim';
import { chooseLease } from './leaseReturn';
import { leavesBy, leavingSoon, returnStart } from './leaving';
import { quoteTripMove } from './tripMove';

describe('a lease return booked for later (v0.27.2, report bmx87gq95dtji)', () => {
  it('a trip next week moves to it; a trip after the return starts does not', () => {
    const g = newGame(3);
    const ac = leased(g);
    const src = owned(g);
    if (ac.ownership.kind !== 'dryLeaseIn') throw new Error('not leased');
    ac.ownership.leaseEnd = g.now + 150 * DAY;
    expect(chooseLease(g, ac.id, 'return').ok).toBe(true);
    expect(ac.returning).toBeDefined();
    const back = returnStart(g, ac)!;
    expect(back).toBeGreaterThan(g.now + 120 * DAY);
    expect(leavingSoon(g, ac)).toBe(false);
    expect(leavesBy(g, ac, back + 1)).toBe(true);
    const home = g.company.homeBase;
    const t0 = Math.floor(g.now / DAY) * DAY + 7 * DAY;
    const r = acceptOffer(g, legsOffer(g, [[home, 'PMI', t0 + 8 * 60], ['PMI', home, t0 + 12 * 60]], 150).id, [src.id]);
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    settle(g);
    const f = Object.values(g.flights).find((x) => x.contractId === (r.ok ? r.data!.contractId : '') && x.kind === 'revenue')!;
    const q = quoteTripMove(g, f.id, ac.id);
    expect(q.reasons.filter((x) => /lessor/.test(x))).toEqual([]);
    // The same trip after the return has started: blocked, with the date.
    const late = acceptOffer(g, legsOffer(g, [[home, 'FAO', back + DAY], [`FAO`, home, back + DAY + 4 * 60]], 150).id, [src.id]);
    expect(late.ok, late.ok ? '' : late.error).toBe(true);
    settle(g);
    const f2 = Object.values(g.flights).find((x) => x.contractId === (late.ok ? late.data!.contractId : '') && x.kind === 'revenue')!;
    expect(quoteTripMove(g, f2.id, ac.id).reasons.some((x) => /goes back to its lessor from/.test(x))).toBe(true);
  });
});
