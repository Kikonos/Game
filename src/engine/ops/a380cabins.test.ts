// v0.27.6 the Emirates A380 cabins: a random one in the market, the crew rest by cabin, refits between them, the range.
import { describe, expect, it } from 'vitest';
import { ACMI_TYPES } from '../../data/acmiTypes';
import { cabinPresets, presetCabin } from '../../data/cabins';
import { distanceNm } from '../core/geo';
import { usableRangeNm } from '../core/perf';
import { bunksFor, effectiveRest } from '../crew/restPlan';
import { refitTerms } from './cabin';
import { marketCabin } from './market';

const t = ACMI_TYPES.a388;
const preset = (label: string) => cabinPresets('a388').find((p) => p.label === label)!;

describe('A380 cabins', () => {
  it('market offers come with any of the five cabins, the same one for the same offer', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(marketCabin(t, `off${i}`).label);
    expect([...seen].sort()).toEqual(['14F/76J/399Y', '14F/76J/401Y', '14F/76J/427Y', '14F/76J/429Y', '58J/557Y']);
    expect(marketCabin(t, 'off7')).toEqual(marketCabin(t, 'off7'));
    // Other types keep their first cabin.
    expect(marketCabin(ACMI_TYPES.b77w, 'off7').label).toBe(ACMI_TYPES.b77w.cabins[0].label);
  });

  it('First counts inside the premium seats and the cabin carries it', () => {
    const c = presetCabin(preset('14F/76J/399Y'));
    expect(c).toMatchObject({ f: 14, j: 90, w: 0, y: 399, total: 489, crc: 'md' });
  });

  it('cabin crew bunks only where the cabin has the main-deck crew rest; pilots always keep theirs', () => {
    const fitted = bunksFor('a388');
    const md = effectiveRest('a388', presetCabin(preset('14F/76J/399Y')), fitted);
    expect(md.cc).toMatchObject({ cls: 1, kind: 'ccrc' });
    const none = effectiveRest('a388', presetCabin(preset('14F/76J/427Y')), fitted);
    expect(none.fc).toMatchObject({ cls: 1, kind: 'fcrc' });
    expect(none.cc).toMatchObject({ kind: 'jSeats', cls: 2 });
  });

  it('adding First suites is a full retrofit; moving economy seats a quick one', () => {
    const from = presetCabin(preset('58J/557Y'));
    const full = refitTerms('a388', 'three-class', preset('14F/76J/399Y'), from)!;
    expect(full.kind).toBe('full');
    // 14 suites at $250K, 18 more business seats at $85K, $300K engineering.
    expect(full.cost).toBe(14 * 250_000 + 18 * 85_000 + 300_000);
    const quick = refitTerms('a388', 'three-class', preset('14F/76J/427Y'), presetCabin(preset('14F/76J/399Y')))!;
    expect(quick.kind).toBe('quick');
    // Taking the suites out: a full retrofit, 158 new economy seats.
    const out = refitTerms('a388', 'two-class', preset('58J/557Y'), presetCabin(preset('14F/76J/399Y')))!;
    expect(out.kind).toBe('full');
    expect(out.cost).toBe(158 * 3_500 + 300_000);
  });

  it('the range flies Emirates Dubai–Auckland and Dubai–Los Angeles nonstop', () => {
    expect(distanceNm('DXB', 'AKL')).toBeLessThanOrEqual(usableRangeNm('a388'));
    expect(distanceNm('DXB', 'LAX')).toBeLessThanOrEqual(usableRangeNm('a388'));
    expect(distanceNm('LAX', 'MEL')).toBeLessThanOrEqual(usableRangeNm('b744'));
  });
});
