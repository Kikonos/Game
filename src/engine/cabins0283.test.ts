// v0.28.3 widebody cabins: one, two, three and four classes on every widebody, every preset drawn, and any multi-class
// cabin meets a multi-class ask (bmxgy3h571jua: Corsair's two-class job refused a 30J/24W/239Y 777-200).
import { describe, expect, it } from 'vitest';
import { ACMI_TYPES_LIST, layoutMeets } from '../data/acmiTypes';
import { AIRCRAFT_BY_ID, isWidebody } from '../data/aircraft';
import { seatMap } from '../ui/specs/seatMap';
import { cabinQuote } from './contracts/cabinTerms';
import { cabinFits } from './ops/cabin';
import { clientsOf } from './contracts/clients';
import { newGame } from './contracts/testkit';
import { leadArchetypes } from './commercial/sales';

const wide = ACMI_TYPES_LIST.filter((t) => AIRCRAFT_BY_ID[t.id] && isWidebody(AIRCRAFT_BY_ID[t.id]));

describe('v0.28.3 widebody cabins', () => {
  it('every widebody offers 1, 2, 3 and 4 classes', () => {
    expect(wide.length).toBeGreaterThan(20);
    for (const t of wide) {
      const ls = new Set(t.cabins.map((c) => c.layout));
      expect([t.id, [...ls].sort()]).toEqual([t.id, ['all-economy', 'four-class', 'three-class', 'two-class']]);
    }
  });
  it('the 777-200 has a two-class cabin, and the default cabin stays first', () => {
    const t = ACMI_TYPES_LIST.find((x) => x.id === 'b772')!;
    expect(t.cabins[0].label).toBe('30J/24W/239Y');
    expect(t.cabins.some((c) => c.layout === 'two-class')).toBe(true);
  });
  it('the class count names the layout, and First sits inside the business count', () => {
    for (const t of wide) for (const c of t.cabins) {
      const n = (c.f ? 1 : 0) + (c.j - (c.f ?? 0) > 0 ? 1 : 0) + (c.w > 0 ? 1 : 0) + (c.y > 0 ? 1 : 0);
      expect([t.id, c.label, c.layout]).toEqual([t.id, c.label, ['', 'all-economy', 'two-class', 'three-class', 'four-class'][n]]);
    }
  });
  it('every widebody preset draws at airline pitch (28 in or more)', () => {
    for (const t of wide) for (const c of t.cabins) {
      const m = seatMap(t.id, c);
      expect([t.id, c.label, m.ok && !m.tight]).toEqual([t.id, c.label, true]);
    }
  });
  it('any multi-class cabin meets a multi-class ask, economy only meets economy only', () => {
    expect(layoutMeets('three-class', ['two-class'])).toBe(true);
    expect(layoutMeets('four-class', ['two-class'])).toBe(true);
    expect(layoutMeets('two-class', ['three-class'])).toBe(true);
    expect(layoutMeets('all-economy', ['two-class'])).toBe(false);
    expect(layoutMeets('two-class', ['all-economy'])).toBe(false);
    expect(layoutMeets('all-economy', ['all-economy'])).toBe(true);
    expect(layoutMeets('all-economy', null)).toBe(true);
  });
  it('bmxgy3h571jua: a 30J/24W/239Y 777-200 fits a two-class job with no refit cost', () => {
    expect(cabinFits({ j: 30, w: 24, layout: 'three-class' }, { layout: 'two-class', layouts: undefined, minPremium: 0 } as never)).toBe(true);
    expect(cabinQuote({ layout: 'two-class', days: 10, cost: 100_000 } as never, 'b772', 'three-class').cost).toBe(0);
    expect(cabinFits({ j: 0, w: 0, layout: 'all-economy' }, { layout: 'two-class', layouts: undefined, minPremium: 0 } as never)).toBe(false);
  });
});

describe('v0.28.3 polar operators (bmxgxr4y1be9d)', () => {
  it('Antarctic Logistics & Expeditions brings Antarctic work only, never holiday flights', () => {
    const g = newGame(1);
    const ale = Object.values(g.clients).find((c) => c.name === 'Antarctic Logistics & Expeditions')!;
    expect(ale).toBeTruthy();
    expect(leadArchetypes(ale)).toEqual(['antarctic']);
    expect(clientsOf(g, ['agency', 'tourOperator']).some((c) => c.id === ale.id)).toBe(false);
    expect(clientsOf(g, ['agency', 'tourOperator'], () => true, true).some((c) => c.id === ale.id)).toBe(true);
  });
});
