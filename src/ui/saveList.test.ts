import { describe, expect, it } from 'vitest';
import type { SaveMeta } from '../engine/save';
import { mergeSaves, newestSave } from './saveList';

const m = (slot: string, savedAt: number, company = 'A'): SaveMeta => ({ slot, savedAt, company, code: 'AA', now: 0, date: '', cash: 0, fleet: 1 } as SaveMeta);

describe('v0.30.10 one save list from localStorage and IndexedDB', () => {
  it('a slot in both shows its newer copy', () => {
    const out = mergeSaves([m('auto', 5), m('1', 1, 'old')], [m('1', 3, 'new'), m('month', 9)]);
    expect(out.map((x) => `${x.slot}:${x.company}`).sort()).toEqual(['1:new', 'auto:A', 'month:A']);
  });
  it('Continue takes the newest save, never the monthly backup', () => {
    expect(newestSave([m('auto', 5)], [m('2', 7), m('month', 9)])?.slot).toBe('2');
    expect(newestSave([], [])).toBeNull();
  });
});
