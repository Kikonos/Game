// v0.27.2 the player (bmx4ytzkleq3d, 5 Aug 2028): "CS-TSM is AOG and CS-TTB is available but not shown as an option to
// swap aircraft, why?" The swap only looked at the 737 family, and had to fly every leg up to the repair (10 legs to
// 10 Aug) while CS-TTB has its own Casablanca day on 8 Aug. Now another type the client takes swaps in (a 757 for a
// charter of 135 passengers), and it may fly only the first legs: the repaired CS-TSM ferries to the rest.

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { deserialize } from '../save';
import { aogDecision, resolveDecision } from './events';

describe('AOG swap: another type, part of the legs (v0.27.2, report bmx4ytzkleq3d)', () => {
  it('CS-TTB (B753) is offered for CS-TSM (B738) at Praia, flies the rotation home, CS-TSM ferries to Lisbon after', () => {
    const g = deserialize(fixture('v0242-aog-tsm'));
    const tsm = Object.values(g.fleet).find((a) => a.reg === 'CS-TSM')!;
    const ttb = Object.values(g.fleet).find((a) => a.reg === 'CS-TTB')!;
    const m = Object.values(g.maintenance).find((x) => x.aircraftId === tsm.id && x.status === 'inWork')!;
    const first = Object.values(g.flights).filter((f) => f.aircraftId === tsm.id && f.status === 'scheduled').sort((a, b) => a.std - b.std)[0];
    g.decisions = g.decisions.filter((d) => d.kind !== 'aog');
    aogDecision(g, tsm, first, m);
    const d = g.decisions.find((x) => x.kind === 'aog')!;
    const swap = d.options.find((o) => o.id === 'swap')!;
    expect(swap.label).toBe('Swap in CS-TTB');
    expect(swap.desc).toMatch(/B753 with its own crew/);
    expect(swap.desc).toMatch(/CS-TSM flies the rest after the part, from Lisbon/);
    expect(d.defaultOption).toBe('swap');
    const r = resolveDecision(g, d.id, 'swap');
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    const ttbLegs = Object.values(g.flights).filter((f) => f.aircraftId === ttb.id && f.contractId === first.contractId && f.kind === 'revenue');
    expect(ttbLegs.map((f) => `${f.from}-${f.to}`)).toEqual(['RAI-TMS', 'TMS-RAI', 'RAI-LIS']);
    // CS-TSM keeps the Madrid work and ferries Praia–Lisbon after the repair, not before.
    const ferry = Object.values(g.flights).find((f) => f.aircraftId === tsm.id && f.kind === 'ferry' && f.from === 'RAI' && f.to === 'LIS');
    expect(ferry).toBeDefined();
    expect(ferry!.std).toBeGreaterThanOrEqual(m.end);
    // CS-TTB's own Casablanca flights are untouched.
    expect(Object.values(g.flights).some((f) => f.aircraftId === ttb.id && f.to === 'CMN' && f.status === 'scheduled')).toBe(true);
  });
});
