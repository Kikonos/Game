// v0.26 the player (Summer wet lease, Honiara): "it says they want an A320 size aircraft, but then it says no runway
// available". Honiara's 2,200 m runway takes a 737-800 or an A320; the 'not possible' was the positioning: an empty
// move longer than two fuel stops (Lisbon–Honiara) had no route at all, and the line blamed "range or runway".

import { describe, expect, it } from 'vitest';
import { AIRPORTS } from '../../data/airports';
import { BAL } from '../core/balance';
import { planSector, runwayFit } from '../core/perf';
import { isRerouted, noRouteText, route } from './plan';

describe('far positioning (v0.26)', () => {
  it('an A320-size aircraft can use Honiara', () => {
    expect(runwayFit('b738', 'HIR')).not.toBe('no');
    expect(runwayFit('a320ceo', 'HIR')).not.toBe('no');
  });

  it('Lisbon–Honiara on a 737 is flown as ferry days, every leg within a ferry day', () => {
    expect(planSector('b738', 'LIS', 'HIR').ok).toBe(false);
    for (const t of ['b738', 'b739', 'a320ceo']) {
      const r = route(t, 'LIS', 'HIR', 120, 13 * 60);
      expect(r, t).not.toBeNull();
      expect(r![0].from).toBe('LIS');
      expect(r![r!.length - 1].to).toBe('HIR');
      expect(isRerouted(r!)).toBe(true);
      for (const l of r!) expect(l.block).toBeLessThanOrEqual(BAL.delivery.dayBlockMax);
    }
  });

  it('a runway the type cannot use still has no route, and says so plainly', () => {
    const short = AIRPORTS.find((a) => runwayFit('b744', a.code) === 'no' && !a.narrow)!;
    expect(route('b744', 'LIS', short.code, Infinity, 13 * 60)).toBeNull();
    expect(noRouteText('b744', 'LIS', short.code).line).toMatch(new RegExp(`^The B744 cannot use ${short.city}: runway [\\d,]+ m, it needs about [\\d,]+ m$`));
    const far = noRouteText('b738', 'LIS', 'HIR');
    expect(far.line).toMatch(/No way to ferry the .* from Lisbon to Honiara/);
    expect(far.line).not.toMatch(/range or runway/);
  });
});
