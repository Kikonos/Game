// v0.27.2 the Chevron self-checks of 4 Dec 2028 (VJ2001 four times, VJ2041 twice, SY2041): "CREW SHORTAGE: VJ2001 in
// 2 h", withheld, "claimed in the wrong place: Amílcar Varela (PUR): fine". Varela is the tour's reserve purser, on
// standby at the Ho Chi Minh City station; the check for crew joining a duty under way asked where he was for the
// leg back from Kuala Lumpur ("At SGN, not KUL") and made the whole trip illegal. A reserve joins only when called.

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { deserialize } from '../save';
import { crewIssuesFor, flightCrewStatus } from './index';

describe('a set reserve at the tour station is never "in the wrong place" (v0.27.2)', () => {
  it('VJ2001 KUL–SGN, its crew flying VJ2000 in: legal, no issue for the reserve purser', () => {
    const g = deserialize(fixture('v027-vj2001-reserve'));
    const f = Object.values(g.flights).find((x) => x.no === 'VJ2001' && x.status === 'scheduled')!;
    expect(f.from).toBe('KUL');
    const p = g.pairings[g.duties[f.dutyId!].pairingId];
    const res = p.slots.find((s) => s.reserve && s.crewId)!;
    expect(g.crew[res.crewId!].loc).toBe('SGN');
    expect(crewIssuesFor(g, g.duties[f.dutyId!])).toEqual([]);
    expect(flightCrewStatus(g, f.id, { live: true }).level).toBe('ok');
  });
});
