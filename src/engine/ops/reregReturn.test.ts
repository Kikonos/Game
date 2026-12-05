// v0.27.3 the player (bmx9j4h1thma6, CS-TSM, 15 Nov 2028): "It says I can't re-register because it's going back to the
// lessor but that doesn't make any sense. It's in two years." A booked return blocks new marks only inside the lessor's
// consent window (180 days), as the lease end does when no return is booked.

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { deserialize } from '../save';
import { DAY } from '../core/time';
import { returnStart } from './leaving';
import { reregBlocked } from './rereg';

describe('a lease return far ahead does not block new marks (v0.27.3)', () => {
  it('CS-TSM, its return booked for Feb 2031: re-registration is open; a return 3 months ahead still blocks it', () => {
    const g = deserialize(fixture('v0273-jetstar-mel'));
    const ac = Object.values(g.fleet).find((a) => a.reg === 'CS-TSM')!;
    expect(ac.returning).toBeDefined();
    expect(returnStart(g, ac)! - g.now).toBeGreaterThan(700 * DAY);
    expect(reregBlocked(g, ac.id)).toBeNull();
    g.maintenance[ac.returning!.maintId].start = g.now + 90 * DAY;
    for (const id of ac.returning!.ferryIds) delete g.flights[id];
    expect(reregBlocked(g, ac.id)).toMatch(/^Going back to the lessor /);
  });
});
