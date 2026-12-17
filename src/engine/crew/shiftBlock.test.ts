// Debug round (bot seed 5 --aug, 1 Feb 2028): a later trip re-planned the set's shared ticket out a night earlier, into
// two cabin crew's recurrent check day at home. Training, leave and sick days are blocks, not timeline segs, so the
// limits shiftOk checked never saw them and both rode the ticket out while in training. A shared ticket moves into a
// block only if it was in it already (roster.ts shiftOk).

import { describe, expect, it } from 'vitest';
import { addDeadhead } from '../core/entities';
import { DAY } from '../core/time';
import { fixtureGame } from './fixtures';
import { shiftOk } from './roster';
import { touchCrew } from './timeline';

describe('a shared ticket never moves into a training day', () => {
  it('is refused when the new time falls in a block, allowed when clear of it', () => {
    const g = fixtureGame();
    const c = Object.values(g.crew)[0];
    c.loc = c.base;
    c.status = 'available';
    const day = Math.ceil(g.now / DAY) * DAY + 2 * DAY;
    c.blocks = [{ from: day, to: day + DAY, why: 'training', rc: true }];
    // Booked the morning after the check day.
    const f = addDeadhead(g, { crewIds: [c.id], from: c.base, to: 'LGW', std: day + DAY + 7 * 60, sta: day + DAY + 9 * 60, cost: 300 });
    touchCrew(g);
    // Moved to 21:00 on the check day: refused.
    expect(shiftOk(g, f, c.id, day + 21 * 60, day + 23 * 60)).toBe(false);
    // Moved later, past it: fine.
    expect(shiftOk(g, f, c.id, day + DAY + 10 * 60, day + DAY + 12 * 60)).toBe(true);
    // Leave counts the same.
    c.blocks = [{ from: day, to: day + DAY, why: 'leave' }];
    expect(shiftOk(g, f, c.id, day + 21 * 60, day + 23 * 60)).toBe(false);
    // A move within a block it already sat in is not a new clash.
    c.blocks = [{ from: day, to: day + 3 * DAY, why: 'training' }];
    expect(shiftOk(g, f, c.id, day + DAY + 8 * 60, day + DAY + 10 * 60)).toBe(true);
  });
});
