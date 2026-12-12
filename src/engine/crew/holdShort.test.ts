// v0.29.1 (player's KQ2020, Nairobi, 26 Aug 2030): KQ2000 left 18 minutes late and the captain's discretion ran the
// cabin crew's rest before KQ2020 short. The re-plan of another aircraft, worked first, ended in an auto-roster whose
// shortage ladder rang "KQ2020: crew out of hours". A moment later, in the same minute, KQ2020's own re-plan gave the
// duty to fresh crew. The ladder now waits for the whole change to be worked through and reads the settled plan once.

import { afterAll, describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { blockMinutes } from '../core/perf';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { escalateShortages } from './control';
import { buildDuties } from './duties';
import { fixtureGame } from './fixtures';
import { autoRoster, holdShortWarnings, onFlightsChanged, setShortHook } from './roster';

const H = 60;
const calls: string[] = [];
setShortHook(() => calls.push('ladder'));
afterAll(() => setShortHook((g) => escalateShortages(g)));

/** A flight tomorrow with nobody to fly it. */
function short(): GameState {
  const g = fixtureGame(5);
  const ac = Object.values(g.fleet)[0];
  ac.at = 'DUS';
  const std = Math.floor(g.now / DAY) * DAY + DAY + 9 * H;
  addFlight(g, { no: 'AW900', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'DUS', to: 'FNC', std, sta: std + blockMinutes(ac.typeId, 'DUS', 'FNC'), pax: 150 });
  for (const c of Object.values(g.crew)) {
    c.blocks = [{ from: g.now - DAY, to: g.now + 20 * DAY, why: 'leave' }];
    c.status = 'leave';
  }
  buildDuties(g, ac.id, g.now, g.now + 4 * DAY);
  return g;
}

describe('v0.29.1 the shortage ladder waits for a change to be worked through', () => {
  it('rings at once after a plain auto-roster', () => {
    const g = short();
    calls.length = 0;
    autoRoster(g);
    expect(calls).toEqual(['ladder']);
  });

  it('rings once, at the end, for every re-plan inside a held change (nested ones too)', () => {
    const g = short();
    const ac = Object.values(g.fleet)[0];
    calls.length = 0;
    holdShortWarnings(g, () => {
      autoRoster(g);
      calls.push('first re-plan');
      holdShortWarnings(g, () => {
        autoRoster(g);
        calls.push('nested');
      });
      onFlightsChanged(g, ac.id, g.now);
      calls.push('own re-plan');
    });
    expect(calls).toEqual(['first re-plan', 'nested', 'own re-plan', 'ladder']);
  });

  it('a change that fails does not ring, and leaves nothing held', () => {
    const g = short();
    calls.length = 0;
    expect(() => holdShortWarnings(g, () => {
      autoRoster(g);
      throw new Error('boom');
    })).toThrow('boom');
    expect(calls).toEqual([]);
    autoRoster(g);
    expect(calls).toEqual(['ladder']);
  });
});
