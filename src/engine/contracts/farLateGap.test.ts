// v0.30 (the player's save, CS-TUA at Nadi, 3 Oct 2030) a late empty move out of a far outstation, planned when no crew
// can be there for days, was read as belonging to a later gap that starts and ends at that airport (between SYD–NAN
// and NAN–SYD): an orphan there, removed and planned anew on every pass, a new flight each hour drifting with the
// crew's ticket lead (replan-loop), and the farStranded card left pointing at a flight that was gone.

import { describe, expect, it } from 'vitest';
import { addFlight, flightsOf, ownFlightNo } from '../core/entities';
import { blockMinutes } from '../core/perf';
import { DAY } from '../core/time';
import type { Flight, GameState } from '../core/types';
import { farOutstation, relinkPositioning } from './schedule';
import { leased, newGame } from './testkit';

const H = 60;
const moves = (g: GameState, acId: string): Flight[] => flightsOf(g, acId).filter((f) => f.kind === 'positioning' && f.status === 'scheduled');

describe('v0.30 a late move out of a far outstation keeps its own gap', () => {
  it('planned once, then kept as the crew lead moves on: no new flight each pass', () => {
    const g = newGame(71);
    const ac = leased(g);
    ac.at = 'NAN';
    expect(farOutstation(g, 'NAN')).toBe(true);
    const leg = (from: string, to: string, std: number) => addFlight(g, { no: ownFlightNo(g), aircraftId: ac.id, contractId: null, kind: 'revenue', from, to, std, sta: std + blockMinutes(ac.typeId, from, to), pax: 150 });
    const t0 = Math.floor(g.now / DAY) * DAY;
    // Sydney–Nadi–Sydney tonight (the aircraft can't be in Sydney for it: no crew at Nadi for days), then Brisbane turns.
    const out = leg('SYD', 'NAN', t0 + DAY + 8 * H);
    leg('NAN', 'SYD', out.sta + 90);
    for (let d = 2; d < 8; d++) {
      const b = leg('SYD', 'BNE', t0 + d * DAY + 8 * H);
      leg('BNE', 'SYD', b.sta + 60);
    }
    relinkPositioning(g, ac.id);
    const first = moves(g, ac.id);
    // (An A320 stops for fuel on the way: Nadi, a stop, Sydney.)
    expect(first.length).toBeGreaterThan(0);
    expect(first[0].from).toBe('NAN');
    expect(first[first.length - 1].to).toBe('SYD');
    // Late: it leaves after the next morning's Nadi–Sydney would have.
    expect(first[0].std).toBeGreaterThan(out.sta + 90);
    // An hour on, the crew's lead from now is an hour later: the move is the same flight, not a new one.
    for (let i = 0; i < 4; i++) {
      g.now += H;
      expect(relinkPositioning(g, ac.id)).toEqual([]);
      const now = moves(g, ac.id);
      expect(now.map((f) => f.id)).toEqual(first.map((f) => f.id));
    }
  });
});
