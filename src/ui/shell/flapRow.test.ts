import { describe, expect, it } from 'vitest';
import { flapPath, MAX_FLAPS, rowChars } from './flapRow';

describe('split-flap board cells (v0.28.2)', () => {
  it('a cell turns forward through the drum to its new letter, a short run at most', () => {
    expect(flapPath('A', 'A')).toEqual([]);
    expect(flapPath('A', 'D')).toEqual(['B', 'C', 'D']);
    const p = flapPath(' ', 'Z');
    expect(p.length).toBe(MAX_FLAPS);
    expect(p[p.length - 1]).toBe('Z');
    // Off the drum: shown at once.
    expect(flapPath('A', 'é')).toEqual(['é']);
    expect(flapPath('é', 'C').at(-1)).toBe('C');
    expect(flapPath('é', 'C').length).toBe(MAX_FLAPS);
  });
  it('the row always fills every cell', () => {
    expect(rowChars('CS-TEE', 9)).toEqual(['C', 'S', '-', 'T', 'E', 'E', ' ', ' ', ' ']);
    expect(rowChars('ABCDEFG', 3)).toEqual(['A', 'B', 'C']);
  });
});
