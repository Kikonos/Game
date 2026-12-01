import { describe, expect, it } from 'vitest';
import { CLIENT_MARK_IDS, LEGACY_LOGOS, LOGO_IDS } from '../../../data/livery';
import { CLIENT_LIVERIES } from '../../../data/clientLiveries';
import { logoDef, LOGOS } from './logos';

const ALL = [...LOGO_IDS, ...CLIENT_MARK_IDS];

describe('logos', () => {
  it('v0.26: 24 aviation marks for the editor and the 23 old shapes as client marks, keyed exactly by their ids', () => {
    expect(Object.keys(LOGOS).sort()).toEqual([...ALL].sort());
    expect(LOGO_IDS).toHaveLength(24);
    expect(CLIENT_MARK_IDS).toHaveLength(23);
    for (const id of ALL) expect(LOGOS[id].id).toBe(id);
  });

  it('unique names in the editor set', () => {
    const names = LOGO_IDS.map((id) => LOGOS[id].name);
    expect(new Set(names).size).toBe(LOGO_IDS.length);
  });

  it('every old id has a new counterpart, none of them an old id or a client mark', () => {
    for (const id of CLIENT_MARK_IDS) expect(LOGO_IDS).toContain(LEGACY_LOGOS[id.slice(3)]);
    expect(LEGACY_LOGOS.orbit).toBe('meridian');
    for (const id of LOGO_IDS) expect(LEGACY_LOGOS[id], id).toBeUndefined();
    // an unknown or old id still draws (its counterpart)
    expect(logoDef('polaris').id).toBe('northstar');
    expect(logoDef('nonsense').id).toBe('swoosh');
  });

  it('client recipes only use client marks, the new set or the monogram', () => {
    for (const [name, r] of Object.entries(CLIENT_LIVERIES)) {
      if (!('logo' in r.mark)) continue;
      const id = r.mark.logo[0];
      expect(id === 'mono' || (ALL as readonly string[]).includes(id), name).toBe(true);
    }
  });

  it('every path is non-empty, closed, at most two tones, coordinates within 0–100', () => {
    for (const id of ALL) {
      const def = LOGOS[id];
      expect(def.paths.length).toBeGreaterThan(0);
      for (const p of def.paths) {
        expect(p.d.length).toBeGreaterThan(8);
        expect(p.d.trim().endsWith('Z')).toBe(true);
        expect(p.d).not.toMatch(/NaN|Infinity/);
        expect([1, 2]).toContain(p.tone);
        for (const n of p.d.match(/-?\d*\.?\d+/g) ?? []) {
          expect(Number(n), `${id}: ${n}`).toBeGreaterThanOrEqual(0);
          expect(Number(n), `${id}: ${n}`).toBeLessThanOrEqual(100);
        }
      }
    }
  });

  it('every new mark uses both tones (two-colour liveries) and fills a fair share of its box', () => {
    for (const id of LOGO_IDS) {
      const tones = new Set(LOGOS[id].paths.map((p) => p.tone));
      expect(tones.size, id).toBe(2);
      const nums = LOGOS[id].paths.flatMap((p) => (p.d.match(/-?\d*\.?\d+/g) ?? []).map(Number));
      const xs = nums.filter((_, i) => i % 2 === 0), ys = nums.filter((_, i) => i % 2 === 1);
      expect(Math.max(...xs) - Math.min(...xs), id).toBeGreaterThan(55);
      expect(Math.max(...ys) - Math.min(...ys), id).toBeGreaterThan(40);
    }
  });
});
