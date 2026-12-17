// Debug round (Dec 2026, the player's save cur.json): Rui Martins rode CVE1380 BRU–LIS at 19:55, his ride straight on
// after TB4023 DJE–BRU, while TB4023 was still in the air (it landed 20:06): aboard two flights at once. Riders not at
// the departure when our flight leaves miss it and are re-planned; those there keep their seat.

import { describe, expect, it } from 'vitest';
import { addFlight, ownFlightNo } from '../core/entities';
import { DAY, dayStart } from '../core/time';
import type { GameState } from '../core/types';
import { addAircraft, newGame } from '../contracts/testkit';
import { seatRiders } from './roster';
import { noteRiders, touchCrew } from './timeline';

const H = 60;

function setup() {
  const g: GameState = newGame(21);
  const [a, b] = Object.values(g.crew).filter((x) => x.role === 'CC' && x.status === 'available');
  const t = dayStart(g.now) + DAY + 19 * H;
  const inbound = addFlight(g, { no: ownFlightNo(g), aircraftId: addAircraft(g, 'a320ceo').id, contractId: null, kind: 'revenue', from: 'DJE', to: 'BRU', std: t - 2 * H, sta: t + H, pax: 150 });
  const ride = addFlight(g, { no: ownFlightNo(g), aircraftId: addAircraft(g, 'a320ceo').id, contractId: null, kind: 'positioning', from: 'BRU', to: 'LIS', std: t, sta: t + 160 });
  inbound.crewIds = [a.id];
  inbound.status = 'enroute';
  a.loc = 'BRU';
  b.loc = 'BRU';
  ride.riders = [a.id, b.id];
  noteRiders(g, ride);
  touchCrew(g);
  return { g, a, b, ride };
}

describe('a ride leaving while a rider is still in the air on another flight', () => {
  it('the rider still flying misses it; the one at the departure keeps the seat', () => {
    const { g, a, b, ride } = setup();
    seatRiders(g, ride);
    expect(ride.riders ?? []).not.toContain(a.id);
    expect(ride.riders ?? []).toContain(b.id);
  });

  it('a rider elsewhere misses it too', () => {
    const { g, b, ride } = setup();
    b.loc = 'LIS';
    seatRiders(g, ride);
    expect(ride.riders ?? []).not.toContain(b.id);
  });
});
