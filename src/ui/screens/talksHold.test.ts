// v0.27.2 the player (bmx875499i5t9): an aircraft named in a counter is held for that job: shown on the Schedule and
// not signable for another job over the same days.

import { describe, expect, it } from 'vitest';
import { DAY } from '../../engine/core/time';
import { acceptOffer, askingPrice, counterOffer, feasibility } from '../../engine/contracts';
import { legsOffer, newGame, owned } from '../../engine/contracts/testkit';
import { talkHolds } from '../../engine/contracts/talks';
import { rowBlocks } from './scheduleLogic';

describe('a counter holds its aircraft (v0.27.2, report bmx875499i5t9)', () => {
  it('a clashing job is blocked with "In talks", a job in the gap is fine, the hold shows and lifts', () => {
    const g = newGame(5);
    const ac = owned(g);
    const t0 = Math.floor(g.now / DAY) * DAY + 6 * DAY;
    const home = g.company.homeBase;
    const y = legsOffer(g, [[home, 'PMI', t0 + 8 * 60], ['PMI', home, t0 + 7 * DAY + 12 * 60]], 150);
    y.broker = undefined;
    const r = counterOffer(g, y.id, Math.round(askingPrice(y) * 1.05), [ac.id]);
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    const holds = talkHolds(g, ac.id);
    // The outbound and the return are held, the week between is not.
    expect(holds.length).toBe(2);
    // Same morning as the outbound: blocked.
    const x = legsOffer(g, [[home, 'FAO', t0 + 9 * 60], ['FAO', home, t0 + 13 * 60]], 150);
    x.broker = undefined;
    const fx = feasibility(g, x.id, ac.id);
    expect(fx.level).toBe('no');
    expect(fx.checks.some((c) => c.level === 'no' && c.label.startsWith('In talks: '))).toBe(true);
    expect(acceptOffer(g, x.id, [ac.id]).ok).toBe(false);
    // Mid-week, between the outbound and the return: no talks line.
    const z = legsOffer(g, [[home, 'FAO', t0 + 3 * DAY + 9 * 60], ['FAO', home, t0 + 3 * DAY + 13 * 60]], 150);
    z.broker = undefined;
    expect(feasibility(g, z.id, ac.id).checks.some((c) => c.label.startsWith('In talks'))).toBe(false);
    // The Schedule row shows the hold.
    const blocks = rowBlocks(g, ac.id, g.now, t0 + 9 * DAY);
    expect(blocks.filter((b) => b.kind === 'talks').map((b) => b.refs[0].id)).toEqual([y.id, y.id]);
    // Declined: the hold lifts.
    y.status = 'declined';
    expect(talkHolds(g, ac.id).length).toBe(0);
    expect(feasibility(g, x.id, ac.id).checks.some((c) => c.label.startsWith('In talks'))).toBe(false);
  });
});
