// v0.26 the player's old report (01, v0.23.1): "Virgin flies widebodies and wouldn't fly such short routes" —
// "Overflow: Virgin Atlantic at London" asked for a narrowbody to Milan and Frankfurt. v0.24's client-fleet rule (an
// end client only hands over the body it flies) covers it: checked here on the rivals' daily requests, many days.

import { describe, expect, it } from 'vitest';
import { distance as km } from '../core/geo';
import { DAY } from '../core/time';
import type { ContractOffer } from '../core/types';
import { clientTakes } from './fleetFit';
import { dailySubIn } from './missions';
import { newGame } from './testkit';

describe('sub-charter in: the end client flies the body (v0.26 check of report 01)', () => {
  it('no narrowbody overflow for a widebody-only airline; widebody work flies long sectors', () => {
    const seen: ContractOffer[] = [];
    for (const seed of [1, 2, 9]) {
      const g = newGame(seed);
      for (let d = 0; d < 300; d++) {
        const o = dailySubIn(g);
        if (o) {
          seen.push(o);
          const end = Object.values(g.clients).find((c) => o.title.endsWith(`: ${c.name} at ${o.title.split(' at ').pop()}`) && !c.rivalId);
          expect(end, o.title).toBeDefined();
          const body = o.requirements.body!;
          expect(clientTakes(end!, body), `${end!.name} ${body}`).toBe(true);
          if (end!.name === 'Virgin Atlantic') expect(body).toBe('wide');
          if (body === 'wide' && o.pattern.kind === 'base') for (const x of o.pattern.dests) expect(km(o.pattern.base, x)).toBeGreaterThanOrEqual(2500);
          delete g.offers[o.id];
        }
        g.now += DAY;
      }
    }
    expect(seen.length).toBeGreaterThan(3);
  });
});
