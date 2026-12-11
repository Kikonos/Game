// Crew tuning panel logic: the draft starts at the game's policies, its meters come from the engine's own functions,
// a draft leaves the game untouched until applied, and applying goes through the policy setters.

import { describe, expect, it } from 'vitest';
import { BAL } from '../../engine/core/balance';
import { fixtureGame } from '../../engine/crew/fixtures';
import { leavePolicy, moraleTarget, policyPreview, staffing } from '../../engine/crew';
import { applyTune, draftOf, ftlUse, tunePatch, tuneView } from './crewTuneLogic';

describe('crew tuning panel', () => {
  it('the draft starts at the game and changes nothing until applied', () => {
    const g = fixtureGame();
    const d = draftOf(g);
    expect(d.perDiemPct).toBe(g.company.policies.perDiemPct);
    expect(d.leaveMax).toBe(leavePolicy(g).maxShare);
    expect(tunePatch(g, d).n).toBe(0);
    const before = JSON.stringify(g.company.policies);
    const v = tuneView(g, { ...d, perDiemPct: 150, extraCabin: 2, leaveMax: 0.2 });
    expect(JSON.stringify(g.company.policies)).toBe(before);
    expect(v.target.next).toBeGreaterThan(v.target.now);
  });

  it('meters read the engine: morale target and cost from policyPreview, need from staffing', () => {
    const g = fixtureGame();
    const d = { ...draftOf(g), perDiemPct: 130, hotelTier: 5 as const, rotationWeeks: 4 as const };
    const v = tuneView(g, d);
    expect(v.target.next).toBe(moraleTarget({ perDiemPct: 130, rotationWeeks: 4 }));
    expect(v.target.next).toBe(policyPreview(g, { perDiemPct: 130, hotelTier: 5, rotationWeeks: 4 }).target);
    // No closed month yet: the estimate from the crew on the books, dearer with better hotels and per diems.
    expect(v.cost.next).toBeGreaterThan(v.cost.now);
    const lines = staffing(g);
    expect(v.pilots.need.now).toBe(lines.filter((l) => l.role === 'CPT' || l.role === 'FO').reduce((s, l) => s + l.need, 0));
    // A higher target: fewer sick calls and resignations (never more).
    expect(v.sick.next).toBeLessThanOrEqual(v.sick.now);
    expect(v.resign.next).toBeLessThanOrEqual(v.resign.now);
  });

  it('more extra cabin crew raise the cabin crew needed, not the pilots', () => {
    const g = fixtureGame();
    const d = draftOf(g);
    const v = tuneView(g, { ...d, extraCabin: BAL.crewExtra.cabinMax });
    expect(v.cabin.need.next).toBeGreaterThan(v.cabin.need.now);
    expect(v.pilots.need.next).toBe(v.pilots.need.now);
    // The game's own policy is still the old one.
    expect(g.company.policies.extraCabin).toBe(d.extraCabin);
  });

  it('a wider leave share lets more crew off a day', () => {
    const g = fixtureGame();
    const d = draftOf(g);
    const v = tuneView(g, { ...d, leaveMax: 0.25 });
    expect(v.leave.next).toBeGreaterThanOrEqual(v.leave.now);
  });

  it('apply writes through the setters (their clamps hold) and only what changed', () => {
    const g = fixtureGame();
    const d = { ...draftOf(g), perDiemPct: 120, rotationWeeks: 6 as const, leaveMax: 0.5, allowTight: !g.company.policies.allowTight };
    expect(tunePatch(g, d).n).toBe(4);
    const r = applyTune(g, d);
    expect(r.ok).toBe(true);
    expect(g.company.policies.perDiemPct).toBe(120);
    expect(g.company.policies.rotationWeeks).toBe(6);
    expect(g.company.policies.allowTight).toBe(d.allowTight);
    // setLeavePolicy keeps the share at 25 % at most.
    expect(leavePolicy(g).maxShare).toBe(0.25);
    expect(applyTune(g, draftOf(g)).ok).toBe(false);
  });

  it('FTL use is a share of the 28-day limits', () => {
    const g = fixtureGame();
    const f = ftlUse(g);
    expect(f.n).toBeGreaterThan(0);
    expect(f.blockAvg).toBeGreaterThanOrEqual(0);
    expect(f.blockMax).toBeGreaterThanOrEqual(f.blockAvg);
  });
});
