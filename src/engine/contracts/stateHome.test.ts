// v0.28.1 (the player's "Repatriation airlift from Bissau", 20 Apr 2029: New Zealand flying 154 citizens Bissau–Lisbon
// "doesn't make any sense politically and geographically, scan for similar errors"): a state brings its citizens to its
// own capital, from a crisis within reach or one it has ties to, and its troops leave from its own capital too.

import { describe, expect, it } from 'vitest';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { distance } from '../core/geo';
import { newGame } from './testkit';
import { generateOffer } from './offers';
import { REPAT_KM, REPAT_TIES, repatCrises } from './flavor';
import { leadArchetypes } from '../commercial/sales';

describe('v0.28.1 a state works from its own capital', () => {
  it('New Zealand and Australia only bring citizens home from Dili; Portugal from Bissau and Dili too', () => {
    expect(repatCrises('WLG')).toEqual(['DIL']);
    expect(repatCrises('LIS')).toContain('OXB');
    expect(repatCrises('LIS')).toContain('DIL');
  });

  it('every repatriation flies to the paying state\'s capital, from a crisis within reach or of its ties', () => {
    let n = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const g = newGame(seed);
      const states = Object.values(g.clients).filter((c) => c.kind === 'government' && /Foreign/.test(c.name));
      for (const c of [undefined, ...states.slice(0, 8)]) {
        const o = generateOffer(g, 'repatriation', { client: c?.id, window: false, wide: false });
        if (!o || o.pattern.kind !== 'legs') continue;
        n++;
        const st = g.clients[o.clientId];
        for (const l of o.pattern.legs) {
          expect(l.to, o.title).toBe(st.base);
          const ties = REPAT_TIES[AIRPORT_BY_CODE[st.base].country] ?? [];
          expect(distance(st.base, l.from) <= REPAT_KM || ties.includes(l.from), `${st.name} ${o.title}`).toBe(true);
        }
        delete g.offers[o.id];
      }
    }
    expect(n).toBeGreaterThan(20);
  });

  it('a crisis airport given (a world event) goes to a state that would fly from there', () => {
    const g = newGame(4);
    for (let i = 0; i < 6; i++) {
      const o = generateOffer(g, 'repatriation', { airport: 'OXB', window: false, wide: false });
      if (!o || o.pattern.kind !== 'legs') continue;
      const st = g.clients[o.clientId];
      expect(repatCrises(st.base)).toContain('OXB');
      expect(st.name).not.toMatch(/New Zealand|Australia/);
      delete g.offers[o.id];
    }
  });

  it('a defence ministry\'s troops leave from its own capital', () => {
    let n = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const g = newGame(seed);
      const states = Object.values(g.clients).filter((c) => c.kind === 'government' && /Defen/.test(c.name));
      for (const c of states.slice(0, 6)) {
        const o = generateOffer(g, 'troopRotation', { client: c.id, window: false, wide: false });
        if (!o || o.pattern.kind !== 'legs' || o.clientId !== c.id) continue;
        n++;
        expect(o.pattern.legs[0].from, o.title).toBe(c.base);
        delete g.offers[o.id];
      }
    }
    expect(n).toBeGreaterThan(5);
  });

  it('a far state asks for no repatriation it could not make sense of', () => {
    const g = newGame(1);
    const nz = Object.values(g.clients).find((c) => /New Zealand Ministry of Foreign/.test(c.name));
    if (nz) expect(leadArchetypes(nz)).toContain('repatriation'); // Dili is within reach
    const fake = { ...(nz ?? Object.values(g.clients)[0]), kind: 'government' as const, base: 'AKL', name: 'New Zealand Ministry of Foreign Affairs and Trade' };
    expect(leadArchetypes(fake).length).toBeGreaterThan(0);
  });
});
