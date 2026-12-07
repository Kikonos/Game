import { describe, expect, it } from 'vitest';
import { boardAbbr } from './boardAbbr';
import { stripOrder, type Need } from './opsLog';

describe('v0.28.1 board shorthand (player report bmxddpugr77h7)', () => {
  it('swaps cabins, passengers and ops words', () => {
    expect(boardAbbr('CVE12: 5 business passengers downgraded')).toBe('CVE12: 5 J PAX DOWNGR');
    expect(boardAbbr('CVE12: 9 passengers denied boarding')).toBe('CVE12: 9 PAX DENIED BRDG');
    expect(boardAbbr('TS1000 delayed 1h 20m')).toBe('TS1000 DLY 1H 20M');
    expect(boardAbbr('CVE40 is missing 1 captain and 1 first officer')).toBe('CVE40 SHORT 1 CPT & 1 FO');
    expect(boardAbbr('3 crew off sick from tomorrow')).toBe('3 CREW SICK FROM TMRW');
    expect(boardAbbr('Premium economy and economy')).toBe('W & Y');
  });
  it('keeps words inside other words, names and codes', () => {
    expect(boardAbbr('Sandra Anderson')).toBe('SANDRA ANDERSON');
    expect(boardAbbr('Economyplus')).toBe('ECONOMYPLUS');
    expect(boardAbbr('Contracts signed')).toBe('CTR SIGNED');
  });
});

const need = (aircraftId: string, tone: 'bad' | 'warn' = 'bad'): Need => ({
  key: `crew:${aircraftId}`, tone, cat: 'crew', title: 'X', tag: 'Crew short', badge: 'CREW', aircraftId, when: 0, open: { kind: 'finance' },
});

describe('v0.28.1 fleet strip order (player report bmxde15t216g)', () => {
  const fleet = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  it('aircraft that need the player lead, in the needs order', () => {
    expect(stripOrder(fleet, [need('d'), need('b', 'warn')]).map((x) => x.id)).toEqual(['d', 'b', 'a', 'c']);
  });
  it('back in place once solved', () => {
    expect(stripOrder(fleet, []).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(stripOrder(fleet, [{ ...need('x'), aircraftId: undefined }]).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});
