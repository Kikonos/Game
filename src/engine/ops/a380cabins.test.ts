// v0.27.6 the Emirates A380 cabins: a random one in the market, the crew rest by cabin, refits between them, the range.
import { describe, expect, it } from 'vitest';
import { ACMI_TYPES } from '../../data/acmiTypes';
import { cabinPresets, currentCabin, MERGED_CABINS, presetCabin } from '../../data/cabins';
import { newGame } from '../contracts/testkit';
import { DAY } from '../core/time';
import { distanceNm } from '../core/geo';
import { usableRangeNm } from '../core/perf';
import { bunksFor, effectiveRest } from '../crew/restPlan';
import { loadMergedCabins, refitTerms, restRefitOptions } from './cabin';
import { marketCabin } from './market';

const t = ACMI_TYPES.a388;
const preset = (label: string) => cabinPresets('a388').find((p) => p.label === label)!;

describe('A380 cabins', () => {
  it('market offers come with the three-class or the two-class cabin, the same one for the same offer', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(marketCabin(t, `off${i}`).label);
    expect([...seen].sort()).toEqual(['14F/76J/427Y', '58J/557Y']);
    expect(marketCabin(t, 'off7')).toEqual(marketCabin(t, 'off7'));
    // Other types keep their first cabin.
    expect(marketCabin(ACMI_TYPES.b77w, 'off7').label).toBe(ACMI_TYPES.b77w.cabins[0].label);
  });

  it('First counts inside the premium seats and the cabin carries it', () => {
    const c = presetCabin(preset('14F/76J/427Y'));
    expect(c).toEqual({ f: 14, j: 90, w: 0, y: 427, total: 517, label: '14F/76J/427Y', layout: 'three-class' });
    expect(presetCabin(preset('14F/76J/56W/338Y'))).toMatchObject({ f: 14, j: 90, w: 56, total: 484, crc: 'md' });
  });

  it('bmxiyuo6848r6 every cabin has bunks for pilots and cabin crew', () => {
    const fitted = bunksFor('a388');
    for (const p of cabinPresets('a388')) {
      const r = effectiveRest('a388', presetCabin(p), fitted);
      expect([p.label, r.fc?.kind, r.fc?.cls, r.cc?.kind, r.cc?.cls]).toEqual([p.label, 'fcrc', 1, 'ccrc', 1]);
    }
    // An old save's stale 'none' no longer takes the cabin crew's bunks away.
    expect(effectiveRest('a388', { j: 90, crc: 'none' }, fitted).cc).toMatchObject({ cls: 1, kind: 'ccrc' });
  });

  it('bmxiyuo6848r6 both crews on bunks: no upgrade, said as the best rest', () => {
    const g = newGame(3);
    const ac = Object.values(g.fleet)[0];
    ac.typeId = 'a388';
    ac.cabin = presetCabin(preset('14F/76J/427Y'));
    ac.rest = bunksFor('a388');
    expect(restRefitOptions(g, ac.id)).toEqual([]);
  });

  it('bmxiyxh94fe6d one three-class cabin; the near copies map to it', () => {
    expect(cabinPresets('a388').filter((p) => p.layout === 'three-class').map((p) => p.label)).toEqual(['14F/76J/427Y']);
    for (const old of ['14F/76J/399Y', '14F/76J/401Y', '14F/76J/429Y']) {
      expect(MERGED_CABINS.a388[old]).toBe('14F/76J/427Y');
      expect(currentCabin('a388', { j: 90, w: 0, y: 1, total: 1, label: old, layout: 'three-class', f: 14, crc: 'none' })).toEqual(presetCabin(preset('14F/76J/427Y')));
    }
    // A kept cabin loses a stale crc; other types' cabins come back as they are.
    expect(currentCabin('a388', { ...presetCabin(preset('58J/557Y')), crc: 'none' })).toEqual(presetCabin(preset('58J/557Y')));
    const b = presetCabin(ACMI_TYPES.b77w.cabins[0]);
    expect(currentCabin('b77w', b)).toBe(b);
  });

  it('bmxiyxh94fe6d an old save: the A380 on a removed cabin loads on the kept one, its refit to it called off', () => {
    const g = newGame(4);
    const ac = Object.values(g.fleet)[0];
    ac.typeId = 'a388';
    ac.cabin = { j: 90, w: 0, y: 429, total: 519, label: '14F/76J/429Y', layout: 'three-class', f: 14, crc: 'none' };
    g.maintenance.mx1 = { id: 'mx1', aircraftId: ac.id, kind: 'refit', status: 'planned', start: g.now + 10 * DAY, end: g.now + 13 * DAY, station: g.company.homeBase, cost: 140_000, ev: 0, refit: { cabin: { j: 90, w: 0, y: 427, total: 517, label: '14F/76J/427Y', layout: 'three-class', f: 14, crc: 'none' } } } as never;
    loadMergedCabins(g);
    expect(ac.cabin).toEqual(presetCabin(preset('14F/76J/427Y')));
    expect(g.maintenance.mx1.status).toBe('cancelled');
    expect(g.messages.some((m) => m.title === `${ac.reg} cabin now 14F/76J/427Y`)).toBe(true);
    // Idempotent: a second load changes nothing and says nothing.
    const n = g.messages.length;
    loadMergedCabins(g);
    expect(g.messages.length).toBe(n);
  });

  it('adding First suites is a full retrofit; moving economy seats a quick one', () => {
    const from = presetCabin(preset('58J/557Y'));
    const full = refitTerms('a388', 'three-class', preset('14F/76J/427Y'), from)!;
    expect(full.kind).toBe('full');
    // 14 suites at $250K, 18 more business seats at $85K, $300K engineering.
    expect(full.cost).toBe(14 * 250_000 + 18 * 85_000 + 300_000);
    const quick = refitTerms('a388', 'four-class', preset('14F/76J/56W/338Y'), presetCabin(preset('14F/76J/427Y')))!;
    expect(quick.kind).toBe('quick');
    // Taking the suites out: a full retrofit, 130 new economy seats.
    const out = refitTerms('a388', 'two-class', preset('58J/557Y'), presetCabin(preset('14F/76J/427Y')))!;
    expect(out.kind).toBe('full');
    expect(out.cost).toBe(130 * 3_500 + 300_000);
  });

  it('the range flies Emirates Dubai–Auckland and Dubai–Los Angeles nonstop', () => {
    expect(distanceNm('DXB', 'AKL')).toBeLessThanOrEqual(usableRangeNm('a388'));
    expect(distanceNm('DXB', 'LAX')).toBeLessThanOrEqual(usableRangeNm('a388'));
    expect(distanceNm('LAX', 'MEL')).toBeLessThanOrEqual(usableRangeNm('b744'));
  });
});
