// v0.27.2 a bug report export as the scripts read it: the .zip Export all saves (its one .json inside), or a plain
// .json from an older version.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { isZip, unzipFirst } from '../src/ui/zip';

export function readBugsText(file: string): string {
  const bytes = new Uint8Array(readFileSync(file));
  return isZip(bytes) ? unzipFirst(bytes, (b) => new Uint8Array(inflateRawSync(b))).text : new TextDecoder().decode(bytes);
}
