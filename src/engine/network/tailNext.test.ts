// v0.30 (MLA bot, 9H-ANZ) a round trip put on an aircraft must leave it time to fly on to its next job. Malta–Benghazi
// back at 09:35 was given to 9H-ANZ before a Lisbon–São Tomé charter at 12:10: the empty Malta–Lisbon landed 13:35,
// the charter planned to leave before it landed (ac-plan-overlap). The window held only a turn after the round trip.

import { readFileSync } from 'node:fs';
import LZString from 'lz-string';
import { beforeAll, describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { blockMinutes, typeOf } from '../core/perf';
import type { GameState } from '../core/types';
import { deserialize } from '../save';
import { freeBetween, marketOfRoute, POSITION_MIN, rotationSchedule, windowOn } from '.';
import { TAIL_LOCK_MIN } from './tail';

const TEG = 'a4kg6';
let g: GameState;

beforeAll(() => {
  g = deserialize(LZString.decompressFromBase64(readFileSync(new URL('../fixtures/save-v0279-chevron-teg.lz.txt', import.meta.url), 'utf8'))!);
}, 60_000);

describe('v0.30 the move on to the next job after a round trip', () => {
  it('a job from elsewhere soon after the round trip lands: the window holds the move to it, the aircraft is not free', () => {
    const fra = g.network!.routes.rt4;
    const rot = fra.rotations.find((x) => x.status === 'flights' && x.dep > g.now + TAIL_LOCK_MIN && x.aircraftId === TEG)!;
    const origin = marketOfRoute(fra)!.from;
    const times = rotationSchedule(g, fra, rot);
    const end = times[times.length - 1].sta;
    const turn = typeOf(g.fleet[TEG].typeId).turnMin;
    const own = new Set(rot.sectors.map((x) => x.flightId!).filter(Boolean));
    const w0 = windowOn(g, fra, rot, TEG);
    expect(w0.b).toBe(end + turn);
    // A charter out of Porto 2 h after the round trip lands.
    const away = origin === 'OPO' ? 'FAO' : 'OPO';
    const f = addFlight(g, { no: 'T1', aircraftId: TEG, contractId: null, kind: 'revenue', from: away, to: 'FNC', std: end + 120, sta: end + 220 });
    const w1 = windowOn(g, fra, rot, TEG);
    expect(w1.b).toBe(end + turn + Math.max(POSITION_MIN, blockMinutes(g.fleet[TEG].typeId, origin, away) + turn));
    expect(freeBetween(g, TEG, w1.a, w1.b, own)).toBe(false);
    // Out of the round trip's own airport: a turn is enough.
    f.from = origin;
    expect(windowOn(g, fra, rot, TEG).b).toBe(end + turn);
  });
});

describe('v0.30.1 a sub-charter taken back is judged at our own times (seed 2 MLA routes, 9H-IHN)', () => {
  it("the rival's slot (a day and a half later) never makes the aircraft look free for the times we would fly", () => {
    const fra = g.network!.routes.rt4;
    const rot = fra.rotations.find((x) => x.status === 'flights' && x.dep > g.now + TAIL_LOCK_MIN + 3 * 24 * 60 && x.aircraftId === TEG)!;
    const w0 = windowOn(g, fra, rot, TEG);
    // Sub-chartered: the rival flies its own slot 36 h later.
    for (const s of rot.sectors) {
      const f = g.flights[s.flightId!];
      f.operatedBy = 'rv1';
      f.aircraftId = null;
      f.std += 36 * 60;
      f.sta += 36 * 60;
    }
    expect(rotationSchedule(g, fra, rot)[0].std).toBe(g.flights[rot.sectors[0].flightId!].std);
    const w1 = windowOn(g, fra, rot, TEG);
    expect(w1.a).toBeLessThanOrEqual(rot.dep);
    expect(w1.b).toBeLessThan(w0.b + 60);
  });
});
