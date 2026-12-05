// v0.27.3 the player, save "Chevron" (CVE1063 MSP–YFB, 25 Nov 2028, "missing 1 first officer"): a first officer based in
// Lisbon, on a Minneapolis tour, had his ticket home from Iqaluit planned after 10 h of rest (Iqaluit and Minneapolis
// share a time zone). His timeline reads time zones from Lisbon and asks 14 h, so the plan read illegal and nobody
// tried the later flight. The ticket home now waits for the rest the crew member's own timeline asks.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import { planHome } from './timeline';

const DAY0 = Math.floor((Date.UTC(2028, 10, 25) / 60000 - Date.UTC(2000, 0, 1) / 60000) / DAY);

describe('a ticket home waits for the rest the crew member needs (v0.27.3, CVE1063)', () => {
  // 19:50 to 00:55 UTC, resting at Iqaluit.
  const d = { report: DAY0 * DAY + 19 * 60 + 50, release: DAY0 * DAY + 24 * 60 + 55, restAt: 'YFB', augment: 0 } as never;

  it('based in Lisbon: 14 h at Iqaluit before the ride to Minneapolis', () => {
    const h = planHome(d, 'MSP', 0, 0, 'LIS');
    expect(h.std - 60 - (DAY0 * DAY + 24 * 60 + 55)).toBeGreaterThanOrEqual(14 * 60 - 30);
  });

  it('based in Minneapolis: the plain rest, as before', () => {
    expect(planHome(d, 'MSP', 0, 0, 'MSP')).toEqual(planHome(d, 'MSP'));
    expect(planHome(d, 'MSP', 0, 0, 'LIS').std).toBeGreaterThan(planHome(d, 'MSP').std);
  });
});
