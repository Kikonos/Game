// v0.26 (REVIEW-engine 4) two games in one page play alike: the early-home note's one-line-per-person memory is kept
// per game, so a second copy (a preview, a game saved and loaded again) never hides a note of the first. The v0.7.2
// trip save diverged after two days when a loaded game and its save-and-load copy ran side by side.
import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { resolveDecision } from '../ops';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';

describe('early-home note per game', () => {
  it('a loaded game and its saved-and-loaded copy stay identical side by side', () => {
    const g1 = deserialize(fixture('v0721-trip'));
    const g2 = deserialize(serialize(g1));
    const t0 = g1.now;
    for (let m = 1; m <= 3 * 24 * 4; m++) {
      for (const g of [g1, g2]) {
        for (const d of [...g.decisions]) resolveDecision(g, d.id, d.defaultOption);
        advanceTo(g, t0 + m * 15);
      }
    }
    expect(g1.seq).toBe(g2.seq);
    expect(g1.messages.map((m) => m.title)).toEqual(g2.messages.map((m) => m.title));
    const st = (g: typeof g1) => JSON.stringify(JSON.parse(serialize(g, 'x')).state);
    expect(st(g1) === st(g2)).toBe(true);
  }, 120_000);
});
