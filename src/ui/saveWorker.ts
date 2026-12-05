// Compresses an autosave off the main thread (lz-string, the same format as engine/save.ts saveToSlot).
// v0.27.3 (perf) also a crew alarm's snapshot: the whole game, or the changes from `base` (snapDelta), compressed.

import LZString from 'lz-string';
import { deltaText } from './snapDelta';

const ctx = self as unknown as { onmessage: ((e: MessageEvent<{ id: number; text: string; base?: string }>) => void) | null; postMessage(m: unknown): void };

ctx.onmessage = (e) => {
  try {
    const text = e.data.base !== undefined ? deltaText(e.data.base, e.data.text) : e.data.text;
    ctx.postMessage({ id: e.data.id, data: LZString.compressToUTF16(text) });
  } catch (err) {
    ctx.postMessage({ id: e.data.id, error: String(err) });
  }
};
