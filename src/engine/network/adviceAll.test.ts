// v0.27.3 the player, save "Chevron" (LIS–FRA business case, Nov 2028): "Each time I try a new suggestion and confirm
// it, then I press again and it gives me new suggestions and different profits." The levers pull on each other: a
// business cabin makes high fares pay, and more seats want more days. The analyst now follows the best change until
// none is left and offers the whole plan in one tap.

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { deserialize } from '../save';
import { businessCase, caseDraft } from './launch';
import { caseAdvice } from './advice';
import type { RoutePlan } from '../core/types';

describe('route advice settles (v0.27.3, LIS–FRA)', () => {
  const g = deserialize(fixture('v0273-jetstar-mel'));
  const r = g.network!.routes.rt3;
  r.status = 'case';
  const d0 = caseDraft(g, 'rt3')!;

  it('one tap gives the plan the one-by-one advice reaches, and then there is nothing left to change', () => {
    const a = caseAdvice(g, 'rt3', d0);
    expect(a.all?.steps.length).toBeGreaterThanOrEqual(2);
    const plan = { ...d0, ...a.all!.plan } as RoutePlan;
    const p0 = businessCase(g, 'rt3', d0)!.p50.result;
    const p1 = businessCase(g, 'rt3', plan)!.p50.result;
    expect(Math.round(p1 - p0)).toBe(a.all!.gain);
    const after = caseAdvice(g, 'rt3', plan);
    expect(after.list.filter((x) => x.patch)).toEqual([]);
    expect(after.all).toBeUndefined();
    // Applying the top advice one at a time ends at the same plan.
    let d = { ...d0 } as RoutePlan;
    for (let i = 0; i < 10; i++) {
      const top = caseAdvice(g, 'rt3', d).list.find((x) => x.patch);
      if (!top) break;
      d = { ...d, ...top.patch };
    }
    expect(businessCase(g, 'rt3', d)!.p50.result).toBeCloseTo(p1, 0);
  });
});
