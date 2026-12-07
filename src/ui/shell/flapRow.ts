// v0.28.2 (player: "the letter slots always shown in full on the board, each letter flipping through when news comes
// in, like the real ones") the split-flap logic: the drum of characters a cell turns through, and the short run of
// flaps a cell shows on its way from one letter to the next. Pure.

/** The drum, in the order a Solari cell turns. Anything else is shown at once. */
export const DRUM = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,-/:·…×+%$#&()\'';

/** The most flaps a cell shows on one change (a real drum turns them all; a short run reads the same). */
export const MAX_FLAPS = 6;

/**
 * The characters a cell shows going from `from` to `to`, the new letter last: the drum's order forward, the last
 * MAX_FLAPS of the way. [] when nothing changes; [to] when either is off the drum.
 */
export function flapPath(from: string, to: string): string[] {
  if (from === to) return [];
  const a = DRUM.indexOf(from), b = DRUM.indexOf(to);
  if (b < 0) return [to];
  const n = DRUM.length;
  const start = a < 0 ? (b - MAX_FLAPS + n) % n : a;
  const out: string[] = [];
  for (let i = (start + 1) % n; ; i = (i + 1) % n) {
    out.push(DRUM[i]);
    if (i === b) break;
  }
  return out.slice(-MAX_FLAPS);
}

/** A row of `cells` characters: the text cut to fit, blank cells after it. */
export function rowChars(text: string, cells: number): string[] {
  const out = [...text].slice(0, cells);
  while (out.length < cells) out.push(' ');
  return out;
}
