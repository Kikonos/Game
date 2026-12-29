// v0.30.10 save slots in IndexedDB (report bmy97uaj84zgo). Safari gives a web app about 5 MB of localStorage, and a
// big airline's save is 2.5 MB compressed: the autosave plus one more copy (a save slot, v0.30.9's monthly backup)
// cannot fit, so "Save game" failed with "Could not save". IndexedDB has room for many. Here live slots 1-5 and the
// monthly backup ("Start of the month"); the autosave stays in localStorage, which a closing page can still write.
// Slots already in localStorage move here once (moveSlotsToIdb), which also frees the autosave's room.

import { deleteSlot, listSaves, MONTH_SLOT, rawSlot, SLOTS, textOfRaw, deserialize, type SaveMeta } from '../engine/save';
import type { GameState } from '../engine/core/types';

const DB = 'blockhours-saves';
const STORE = 'slots';

/** One slot: its list line and the save, as text or as the stored localStorage value it was moved from. */
interface Rec { slot: string; meta: SaveMeta; text?: string; raw?: string }

export const hasIdb = (): boolean => typeof indexedDB !== 'undefined';

function open(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'slot' });
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => no(req.error ?? new Error('IndexedDB could not be opened'));
    req.onblocked = () => no(new Error('IndexedDB is blocked'));
  });
}

function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then((db) => new Promise<T>((ok, no) => {
    const t = db.transaction(STORE, mode);
    const r = f(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); ok(r.result); };
    t.onerror = () => { db.close(); no(t.error ?? new Error('IndexedDB failed')); };
    t.onabort = t.onerror;
  }));
}

/** Writes a slot (text as serialize() wrote it); a copy of it in localStorage is then removed. False when it could not. */
export async function writeIdbSave(slot: string, text: string, meta: SaveMeta): Promise<boolean> {
  if (!hasIdb()) return false;
  try {
    await run('readwrite', (s) => s.put({ slot, meta: { ...meta, slot }, text } satisfies Rec));
  } catch {
    return false;
  }
  if (slot !== MONTH_SLOT && rawSlot(slot) !== null) deleteSlot(slot);
  return true;
}

/** The list lines of every slot here. */
export async function idbSaveMetas(): Promise<SaveMeta[]> {
  if (!hasIdb()) return [];
  try {
    const all = await run<Rec[]>('readonly', (s) => s.getAll());
    return all.map((r) => ({ ...r.meta, slot: r.slot }));
  } catch {
    return [];
  }
}

/** The game in a slot here, or null. Throws on an unreadable save (the caller toasts). */
export async function loadIdbSave(slot: string): Promise<GameState | null> {
  if (!hasIdb()) return null;
  const r = await run<Rec | undefined>('readonly', (s) => s.get(slot));
  const text = r ? (r.text ?? (r.raw ? textOfRaw(r.raw) : null)) : null;
  return text ? deserialize(text) : null;
}

export async function deleteIdbSave(slot: string): Promise<void> {
  if (!hasIdb()) return;
  try {
    await run('readwrite', (s) => s.delete(slot));
  } catch {
    // nothing to delete
  }
}

/** The monthly backup's list line, or null. */
export const monthBackupMeta = async (): Promise<SaveMeta | null> => (await idbSaveMetas()).find((m) => m.slot === MONTH_SLOT) ?? null;

let moving: Promise<number> | null = null;
/**
 * Moves slots 1-5 from localStorage here, once per session: each is stored as it was (no decompressing), read back,
 * then removed from localStorage. A slot already here and newer is kept and the old copy just removed. Resolves the
 * number moved.
 */
export function moveSlotsToIdb(): Promise<number> {
  if (!hasIdb()) return Promise.resolve(0);
  return (moving ??= (async () => {
    let n = 0;
    const metas = listSaves();
    const here = new Map((await idbSaveMetas()).map((m) => [m.slot, m]));
    for (const slot of SLOTS) {
      const raw = rawSlot(slot);
      const meta = metas.find((m) => m.slot === slot);
      if (!raw || !meta) continue;
      try {
        const have = here.get(slot);
        if (!have || have.savedAt < meta.savedAt) {
          await run('readwrite', (s) => s.put({ slot, meta, raw } satisfies Rec));
          const back = await run<Rec | undefined>('readonly', (s) => s.get(slot));
          if (back?.raw !== raw) continue;
        }
        deleteSlot(slot);
        n++;
      } catch {
        // left where it is
      }
    }
    return n;
  })());
}
