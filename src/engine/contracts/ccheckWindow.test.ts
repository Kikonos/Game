// v0.27.1 player report (Chevron, 2 Oct 2028): the Jetstar capacity lease (Dec 2028–Jul 2029) on CS-TSM read
// "C-check due 17 Sep 2030, inside the job". The aircraft is free until Feb 2031, so its ferry home sits at the end
// of that free time and the maintenance window ran to 2031. The window is now the job (and a ferry that follows it).
import { readFileSync } from 'node:fs';
import LZString from 'lz-string';
import { describe, expect, it } from 'vitest';
import { deserialize } from '../save';
import { feasibility } from './feasibility';

const g = () => deserialize(LZString.decompressFromBase64(readFileSync(new URL('../fixtures/save-v027-chevron-ccheck.lz.txt', import.meta.url), 'utf8'))!);

describe('maintenance window is the job, not the free time after it', () => {
  it('CS-TSM on the Jetstar capacity lease: no C-check inside the job', () => {
    const s = g();
    const ac = Object.values(s.fleet).find((a) => a.reg === 'CS-TSM')!;
    const r = feasibility(s, 'o2yel', ac.id);
    const m = r.checks.filter((c) => c.id === 'maintenance');
    expect(m.length).toBeGreaterThan(0);
    expect(m.every((c) => c.level !== 'no')).toBe(true);
    expect(m.some((c) => /inside the job/.test(c.label))).toBe(false);
  });
});
