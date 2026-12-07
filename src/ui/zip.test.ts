// v0.27.2 the bug report export as one .zip (the player's plain file passed the 30 MB upload limit): a valid zip that
// node, the scripts and unzip tools open, back to the same text, much smaller; and the six 30 Nov reports fixed in
// v0.24 and v0.26 are now listed, so the game clears them when it opens.

import { inflateRawSync, crc32 as nodeCrc } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { FIXED_REPORTS } from '../data/fixedReports';
import { CURRENT } from '../data/whatsNew';
import { exportFileName, exportZipName, openCleanup, type BugReportMeta } from './bugReports';
import { crc32, deflateJs, deflateNative, isZip, unzipFirst, zipBytes, zipText, zipTextInfo } from './zip';

const inflate = (b: Uint8Array) => new Uint8Array(inflateRawSync(b));

describe('v0.27.2 bug report export as a zip', () => {
  it('crc32 matches zlib', () => {
    for (const t of ['', 'a', 'BLOCK HOURS', 'é ✈ 漢字'.repeat(50)]) {
      const b = new TextEncoder().encode(t);
      expect(crc32(b)).toBe(nodeCrc(b) >>> 0);
    }
  });

  it('a deflated zip opens back to the very same text, far smaller', async () => {
    const text = JSON.stringify({ format: 'blockhours-bugs', reports: Array.from({ length: 400 }, (_, i) => ({ id: `r${i}`, what: 'Crew needs qualification to fly there', n: i })) });
    const zip = await zipText('x.blockhours-bugs.json', text, new Date(2026, 11, 4, 9, 30));
    expect(isZip(zip)).toBe(true);
    expect(zip.length).toBeLessThan(text.length / 5);
    const back = unzipFirst(zip, inflate);
    expect(back.name).toBe('x.blockhours-bugs.json');
    expect(back.text).toBe(text);
  });

  it('v0.28.1 when the browser cannot pack it (the iPad, 7 Dec: 106 MB stored), JavaScript packs it instead', async () => {
    const text = JSON.stringify({ reports: Array.from({ length: 20000 }, (_, i) => ({ id: `r${i}`, what: 'Crew alarm: CVE1213 is missing 1 captain', n: i })) });
    const real = globalThis.CompressionStream;
    // A CompressionStream that fails part way (as Safari's did on a 108 MB file).
    (globalThis as { CompressionStream?: unknown }).CompressionStream = class { constructor() { throw new Error('boom'); } };
    try {
      const { bytes, packed } = await zipTextInfo('x.json', text);
      expect(packed).toBe(true);
      expect(bytes.length).toBeLessThan(text.length / 5);
      expect(unzipFirst(bytes, inflate).text).toBe(text);
    } finally {
      (globalThis as { CompressionStream?: unknown }).CompressionStream = real;
    }
  });

  it('v0.28.1 the browser stream fed in slices and fflate give the same text back, several MB at once', async () => {
    const text = 'BLOCK HOURS crew alarm snapshot line ✈\n'.repeat(150_000);
    const plain = new TextEncoder().encode(text);
    for (const packed of [await deflateNative(plain), await deflateJs(plain)]) {
      expect(packed).not.toBeNull();
      expect(packed!.length).toBeLessThan(plain.length / 20);
      expect(new TextDecoder().decode(inflate(packed!))).toBe(text);
    }
    expect(new TextDecoder().decode(inflate((await deflateJs(new Uint8Array(0)))!))).toBe('');
  });

  it('a stored zip (no CompressionStream) is valid too', () => {
    const plain = new TextEncoder().encode('{"a":1}');
    const zip = zipBytes('a.json', plain, plain, 0);
    expect(unzipFirst(zip, () => { throw new Error('not deflated'); }).text).toBe('{"a":1}');
  });

  it('the file names: a .zip holding the .json', () => {
    const at = new Date('2026-12-04T09:00:00Z');
    expect(exportFileName('Chevron', at)).toBe('chevron-bugreports-2026-12-04-0900.blockhours-bugs.json');
    expect(exportZipName('Chevron', at)).toBe('chevron-bugreports-2026-12-04-0900.blockhours-bugs.zip');
  });

  it('the six 30 Nov reports are listed as fixed and cleared when the game opens', () => {
    const ids = ['bmwfaqym763ac', 'bmwfcoyq86eiv', 'bmx0qtc99j5b6', 'bmx3oeqdq4853', 'bmx3ohcwu5cft', 'bmx3or06e96pn'];
    const list = ids.map((id, i) => ({ id, createdAt: i, title: 'Bug report', what: 'x', expected: '', size: 1, context: { version: 'v0.24.2' } }) as unknown as BugReportMeta);
    const plan = openCleanup(list, CURRENT.version, 1);
    expect(plan.remove.sort()).toEqual([...ids].sort());
    for (const id of ids) expect(FIXED_REPORTS[id].what).not.toMatch(/[—;]/);
  });
});
