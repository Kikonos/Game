// v0.30.10 report bmy97uaj84zgo: v0.30.9 kept a monthly backup in localStorage, a second 2.5 MB copy of a big airline
// that took Safari past its 5 MB and stopped every save. The copy now lives in IndexedDB; one left in localStorage is
// freed when the save list is read and whenever a write finds the storage full.

import { afterEach, describe, expect, it } from 'vitest';
import { createGame } from './newGame';
import { dropLegacyMonth, listSaves, MONTH_SLOT, saveToSlot, writeCompressedSlot, metaFor } from './save';

/** localStorage with a quota in characters (Safari: about 5 MB, counted as UTF-16). */
class QuotaStorage {
  m = new Map<string, string>();
  constructor(private quota: number) {}
  used() { let n = 0; for (const [k, v] of this.m) n += k.length + v.length; return n; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) {
    const was = this.m.get(k);
    if (this.used() - (was ? k.length + was.length : 0) + k.length + v.length > this.quota) throw new DOMException('full', 'QuotaExceededError');
    this.m.set(k, v);
  }
  removeItem(k: string) { this.m.delete(k); }
}

const game = () => createGame({ name: 'Room Air', code: 'RA', livery: { primary: '#0b1f4d', secondary: '#f5c451', tail: 'sweep' }, base: 'MLA', seed: 9 });
const install = (s: QuotaStorage) => ((globalThis as { localStorage?: unknown }).localStorage = s);

describe('v0.30.10 saving with a full storage', () => {
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });

  it('a full storage frees the old monthly copy and the save goes through', () => {
    const g = game();
    const probe = new QuotaStorage(1e9);
    install(probe);
    saveToSlot(g, 'auto');
    const one = probe.used();
    // Room for one save and a bit: the v0.30.9 monthly copy fills it.
    const st = new QuotaStorage(Math.round(one * 1.5));
    st.setItem(`contrail-acmi:save:${MONTH_SLOT}`, 'x'.repeat(Math.round(one * 0.9)));
    install(st);
    expect(saveToSlot(g, 'auto')).toBe(true);
    expect(st.getItem(`contrail-acmi:save:${MONTH_SLOT}`)).toBeNull();
    expect(st.getItem('contrail-acmi:save:auto')).not.toBeNull();
  });

  it('the worker path (a compressed text) frees it too', () => {
    const st = new QuotaStorage(5000);
    st.setItem(`contrail-acmi:save:${MONTH_SLOT}`, 'x'.repeat(4000));
    install(st);
    expect(writeCompressedSlot('auto', 'y'.repeat(3000), metaFor(game(), 'auto'))).toBe(true);
    expect(st.getItem(`contrail-acmi:save:${MONTH_SLOT}`)).toBeNull();
  });

  it('still full without one: false, nothing removed', () => {
    const st = new QuotaStorage(100);
    install(st);
    expect(saveToSlot(game(), '1')).toBe(false);
    expect(dropLegacyMonth()).toBe(false);
  });

  it('reading the save list removes the old monthly copy and never lists it', () => {
    const st = new QuotaStorage(1e9);
    install(st);
    saveToSlot(game(), MONTH_SLOT);
    saveToSlot(game(), 'auto');
    expect(listSaves().map((m) => m.slot)).toEqual(['auto']);
    expect(st.getItem(`contrail-acmi:save:${MONTH_SLOT}`)).toBeNull();
  });
});
