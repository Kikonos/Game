// Debug round (Dec 2026, bot seed 3 --wide, 16 Dec 2027): a duty at Jeddah released 22 min late, so Raquel Díaz's ticket
// home JED–LIS at 05:00 (check-in inside her rest) moved to the next seat, 18:00, landing 03:30. Her ticket on LIS–HAM
// at 08:00 for her next trip was kept as booked (retick's held ticket out read only the trip's FDP, not the rest before
// it): 3:30 rest after a 10:30 duty. Pinned: the ticket out leaves once the rest owed after the ticket home is over.

import { describe, expect, it } from 'vitest';
import type { Flight, GameState } from '../core/types';
import { fixture } from '../fixtures/compatKit';
import { resolveDecision } from '../ops';
import { deserialize } from '../save';
import { advanceTo } from '../sim';
import { minRest, posRestNeed, mkSeg } from './rules';

const H = 60;

function playTo(g: GameState, t: number): void {
  while (g.now < t) {
    for (const d of [...g.decisions]) if (d.expires <= g.now + 60) resolveDecision(g, d.id, d.defaultOption);
    advanceTo(g, Math.min(t, g.now + 15), new Set());
  }
}

describe('a ticket out kept as booked waits for the rest after a ticket home that moved later', () => {
  it('seed 3: Raquel Díaz flies LIS–HAM after her rest, not 3:30 after landing', () => {
    const g = deserialize(fixture('v030-s3jed'));
    const c = Object.values(g.crew).find((x) => x.first === 'Raquel' && x.last === 'Díaz')!;
    const mine = (): Flight[] => Object.values(g.flights).filter((f) => f.kind === 'deadhead' && f.status !== 'cancelled' && f.crewIds.includes(c.id) && f.sta > g.now - 3 * 24 * H).sort((a, b) => a.std - b.std);
    // (16 Dec 00:00: the duty at Jeddah releases about 18:12, its ticket home is then moved to the next day's seat.)
    playTo(g, g.now + 19 * H);
    const home = mine().find((f) => f.from === 'JED' && f.to === 'LIS')!;
    const out = mine().find((f) => f.from === 'LIS' && f.to === 'HAM')!;
    expect(home, 'a ticket home').toBeDefined();
    expect(out, 'a ticket out').toBeDefined();
    const duty = home.sta - (home.std - 60);
    // Rest before a ticket out on its own from home base: the away minimum, max(duty, 10 h).
    expect(out.std - 60 - home.sta).toBeGreaterThanOrEqual(Math.max(duty, 10 * H));
    // The trip she positions for is still legal and hers.
    const later = Object.values(g.pairings).filter((p) => p.status === 'planned' && p.slots.some((s) => s.crewId === c.id) && p.start < g.now + 4 * 24 * H);
    for (const p of later) expect(p.legality).not.toBe('illegal');
  });

  it('posRestNeed: the away minimum after work ending at home base, the seg rest otherwise', () => {
    const seg = (end: number, at: string, aug = false) => mkSeg({ kind: 'pos', start: 0, end, fdp: 0, maxFdp: 0, block: 0, sectors: 0, aug, disruptive: false, rest: minRest({ dutyMin: end, atHome: at === 'LIS', augmented: aug, tzShift: 0 }), at, from: 'JED', dutyId: undefined });
    expect(posRestNeed(seg(10.5 * H, 'LIS'), seg(10.5 * H, 'LIS').rest, 'LIS')).toBe(10.5 * H);
    expect(posRestNeed(seg(3 * H, 'LIS'), seg(3 * H, 'LIS').rest, 'LIS')).toBe(10 * H);
    expect(posRestNeed(seg(13 * H, 'LIS'), seg(13 * H, 'LIS').rest, 'LIS')).toBe(13 * H);
    // Away, or augmented: the seg's own rest.
    expect(posRestNeed(seg(3 * H, 'HAM'), 7 * H, 'LIS')).toBe(7 * H);
    expect(posRestNeed(seg(3 * H, 'LIS', true), 14 * H, 'LIS')).toBe(14 * H);
  });
});
