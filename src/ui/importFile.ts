// v0.27.2 (the player: "make sure ... when I want to import a new file that it's compatible") Import takes every file the
// game writes: a save (.json), a zipped save, and a bug report export (the zip Export all writes, or an older .json),
// whose current save is loaded.

import { BUGS_FORMAT } from './bugReports';
import { isZip, unzipFirstAsync } from './zip';

/** The save text inside a file the player picked (throws with a plain reason when there is none). */
export async function saveTextOf(bytes: Uint8Array): Promise<string> {
  const text = isZip(bytes) ? (await unzipFirstAsync(bytes)).text : new TextDecoder().decode(bytes);
  // A bug report export: its current save (looked for at the start only; a save is never this format).
  if (text.slice(0, 200).includes(`"${BUGS_FORMAT}"`)) {
    let save: unknown;
    try { save = (JSON.parse(text) as { currentSave?: unknown }).currentSave; } catch { throw new Error('This bug report file could not be read.'); }
    if (typeof save !== 'string' || !save) throw new Error('This bug report export has no save in it.');
    return save;
  }
  return text;
}

/** The file types Import offers (a save, a zip, a bug report export). */
export const IMPORT_ACCEPT = '.json,.zip,application/json,application/zip';
