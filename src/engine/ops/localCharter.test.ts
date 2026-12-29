// v0.30.8 local charter markets: a leg out of Sydney goes to an Australian or Pacific operator, Lisbon as before.
import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { DAY } from '../core/time';
import { fixtureGame } from '../crew/fixtures';
import { rivalsFor, pickRival } from './flights';
import { continentAt, isLocalCharter, rivalById } from './localCharter';

function legFrom(from: string, to: string) {
  const g = fixtureGame(3);
  const ac = Object.values(g.fleet)[0];
  const f = addFlight(g, { no: 'AW1', aircraftId: ac.id, contractId: null, kind: 'revenue', from, to, std: g.now + 3 * DAY, sta: g.now + 3 * DAY + 90, pax: 150 });
  return { g, ac, f };
}

describe('v0.30.8 local charter markets', () => {
  it('out of Sydney: only Oceania operators, the nearest picked', () => {
    const { g, ac, f } = legFrom('SYD', 'MEL');
    const pool = rivalsFor(g, ac.typeId, [f]);
    expect(pool.length).toBeGreaterThan(0);
    expect(pool.every((r) => continentAt(r.base) === 'OC')).toBe(true);
    const id = pickRival(g, ac.typeId, [f]);
    expect(isLocalCharter(id)).toBe(true);
    expect(rivalById(g, id)?.name).toBeTruthy();
  });

  it('out of São Paulo and Johannesburg: their own markets', () => {
    for (const [from, to, c] of [['GRU', 'EZE', 'SA'], ['JNB', 'CPT', 'AF']] as const) {
      const { g, ac, f } = legFrom(from, to);
      expect(rivalsFor(g, ac.typeId, [f]).every((r) => continentAt(r.base) === c)).toBe(true);
    }
  });

  it('out of Lisbon: the European rivals as before, no local operators', () => {
    const { g, ac, f } = legFrom('LIS', 'FAO');
    const pool = rivalsFor(g, ac.typeId, [f]);
    expect(pool.some((r) => isLocalCharter(r.id))).toBe(false);
    expect(pool.every((r) => g.rivals.includes(r))).toBe(true);
  });
});
