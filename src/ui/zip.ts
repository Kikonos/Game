// v0.27.2 (the player: the bug report export "exceeds 30 megabytes, which is the size allowed ... export it as zip
// compressed") a one-file .zip: the export's JSON deflated, about a seventh of the size. Readers (scripts/bugs.ts and the
// other bug scripts) open it with unzipFirst and node's inflateRawSync.
// v0.28.1 (the player's 7 Dec export: a 106 MB zip, 15 MB once the Files app zipped it again) the browser's
// CompressionStream failed on the iPad for a 108 MB file and the export stored it unpacked without a word. Now the
// stream is fed in 1 MB slices, a JavaScript deflate (fflate) takes over when the browser's fails, and a file that
// still could not be packed says so.

import { Deflate } from 'fflate';

let table: Uint32Array | null = null;

/** CRC-32 (the zip checksum) of `bytes`. Pure. */
export function crc32(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const SLICE = 1 << 20;

const join = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Raw deflate through the browser's CompressionStream, fed in 1 MB slices; null where it is missing or fails. */
export async function deflateNative(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    const parts: Uint8Array[] = [];
    const read = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        parts.push(value);
      }
    })();
    for (let i = 0; i < bytes.length; i += SLICE) await writer.write(bytes.subarray(i, i + SLICE) as Uint8Array<ArrayBuffer>);
    await writer.close();
    await read;
    const out = join(parts);
    return out.length ? out : null;
  } catch {
    return null;
  }
}

/** Raw deflate in JavaScript (fflate), 1 MB at a time with a pause between, so the page keeps drawing. Null on failure. */
export async function deflateJs(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const parts: Uint8Array[] = [];
    const d = new Deflate({ level: 6 }, (chunk) => { parts.push(chunk); });
    for (let i = 0; i < bytes.length; i += SLICE) {
      d.push(bytes.subarray(i, i + SLICE), i + SLICE >= bytes.length);
      await new Promise((r) => setTimeout(r, 0));
    }
    if (!bytes.length) d.push(new Uint8Array(0), true);
    const out = join(parts);
    return out.length ? out : null;
  } catch {
    return null;
  }
}

/** Raw deflate: the browser's own, else fflate's. Null only when both fail. */
export async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  return (await deflateNative(bytes)) ?? (await deflateJs(bytes));
}

/** MS-DOS date and time, as a zip entry keeps them. Pure. */
function dosTime(d: Date): { time: number; date: number } {
  const y = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** The bytes of a zip holding one file, `name`, from its already deflated (`method` 8) or plain (0) data. Pure. */
export function zipBytes(name: string, plain: Uint8Array, data: Uint8Array, method: 0 | 8, when: Date = new Date(0)): Uint8Array {
  const nameB = new TextEncoder().encode(name);
  const crc = crc32(plain);
  const { time, date } = dosTime(when);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, 20, true);
  local.setUint16(6, 0x0800, true); // the name is UTF-8
  local.setUint16(8, method, true);
  local.setUint16(10, time, true);
  local.setUint16(12, date, true);
  local.setUint32(14, crc, true);
  local.setUint32(18, data.length, true);
  local.setUint32(22, plain.length, true);
  local.setUint16(26, nameB.length, true);
  local.setUint16(28, 0, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, 20, true);
  central.setUint16(6, 20, true);
  central.setUint16(8, 0x0800, true);
  central.setUint16(10, method, true);
  central.setUint16(12, time, true);
  central.setUint16(14, date, true);
  central.setUint32(16, crc, true);
  central.setUint32(20, data.length, true);
  central.setUint32(24, plain.length, true);
  central.setUint16(28, nameB.length, true);
  // extra, comment, disk, attributes: 0; the local header is at offset 0.
  const localLen = 30 + nameB.length + data.length;
  const centralLen = 46 + nameB.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true);
  end.setUint16(10, 1, true);
  end.setUint32(12, centralLen, true);
  end.setUint32(16, localLen, true);
  const out = new Uint8Array(localLen + centralLen + 22);
  let at = 0;
  const put = (b: Uint8Array) => { out.set(b, at); at += b.length; };
  put(new Uint8Array(local.buffer));
  put(nameB);
  put(data);
  put(new Uint8Array(central.buffer));
  put(nameB);
  put(new Uint8Array(end.buffer));
  return out;
}

/** A zip holding one text file, deflated (`packed` false: it could not be, and is stored as it is). */
export async function zipTextInfo(name: string, text: string, when: Date = new Date()): Promise<{ bytes: Uint8Array; packed: boolean }> {
  const plain = new TextEncoder().encode(text);
  const packed = await deflateRaw(plain);
  if (packed && packed.length < plain.length) return { bytes: zipBytes(name, plain, packed, 8, when), packed: true };
  return { bytes: zipBytes(name, plain, plain, 0, when), packed: plain.length < 4096 };
}

/** A zip holding one text file, deflated where it can be. */
export async function zipText(name: string, text: string, when: Date = new Date()): Promise<Uint8Array> {
  return (await zipTextInfo(name, text, when)).bytes;
}

/** Whether `bytes` start like a zip. Pure. */
export const isZip = (bytes: Uint8Array): boolean => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

/** The first file in a zip: its name, method and stored data (sizes from the central directory). Pure. */
function firstEntry(bytes: Uint8Array): { name: string; method: number; data: Uint8Array } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let e = bytes.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not a zip file.');
  const cd = v.getUint32(e + 16, true);
  if (v.getUint32(cd, true) !== 0x02014b50) throw new Error('Broken zip file.');
  const method = v.getUint16(cd + 10, true);
  const csize = v.getUint32(cd + 20, true);
  const nlen = v.getUint16(cd + 28, true);
  const off = v.getUint32(cd + 42, true);
  const name = new TextDecoder().decode(bytes.subarray(cd + 46, cd + 46 + nlen));
  const start = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
  if (method !== 0 && method !== 8) throw new Error(`Zip method ${method} is not supported.`);
  return { name, method, data: bytes.subarray(start, start + csize) };
}

/**
 * The first file in a zip as text (`inflate`: raw inflate, e.g. node's zlib.inflateRawSync). Reads the sizes from the
 * central directory, so a zip written with a data descriptor (macOS Archive Utility re-zipping) opens too. Pure.
 */
export function unzipFirst(bytes: Uint8Array, inflate: (b: Uint8Array) => Uint8Array): { name: string; text: string } {
  const f = firstEntry(bytes);
  return { name: f.name, text: new TextDecoder().decode(f.method === 0 ? f.data : inflate(f.data)) };
}

/** Raw inflate through the browser's DecompressionStream. */
export async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open zip files. Unzip it first.');
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The first file in a zip as text, in the browser. */
export async function unzipFirstAsync(bytes: Uint8Array): Promise<{ name: string; text: string }> {
  const f = firstEntry(bytes);
  return { name: f.name, text: new TextDecoder().decode(f.method === 0 ? f.data : await inflateRaw(f.data)) };
}
