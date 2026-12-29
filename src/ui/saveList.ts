// v0.30.10 one save list from localStorage (the autosaves) and IndexedDB (slots 1-5, the monthly backup): a slot found
// in both shows its newer copy.
import type { SaveMeta } from '../engine/save';

export function mergeSaves(local: SaveMeta[], idb: SaveMeta[]): SaveMeta[] {
  const by = new Map<string, SaveMeta>();
  for (const m of [...local, ...idb]) {
    const was = by.get(m.slot);
    if (!was || m.savedAt > was.savedAt) by.set(m.slot, m);
  }
  return [...by.values()];
}

/** The newest save to continue from, or null. */
export const newestSave = (local: SaveMeta[], idb: SaveMeta[]): SaveMeta | null =>
  mergeSaves(local, idb).filter((m) => m.slot !== 'month').sort((a, b) => b.savedAt - a.savedAt)[0] ?? null;
