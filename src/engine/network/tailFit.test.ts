// v0.28 one aircraft, two routes (the player's Chevron save, 28 Jul 2029): CS-TEG flies Lisbon–Casablanca every
// morning (back at 12:55) and was chosen for Lisbon–Frankfurt at 14:30, yet the planner put Frankfurt on CS-TEA and
// CS-TTB. It held 6 h before every round trip to fly the aircraft in, even when it was already in Lisbon.

import { readFileSync } from 'node:fs';
import LZString from 'lz-string';
import { beforeAll, describe, expect, it } from 'vitest';
import type { GameState } from '../core/types';
import { deserialize, serialize } from '../save';
import { fitReport, POSITION_MIN, seriesProblem, windowOn } from '.';
import { TAIL_LOCK_MIN } from './tail';

const raw = () => LZString.decompressFromBase64(readFileSync(new URL('../fixtures/save-v0279-chevron-teg.lz.txt', import.meta.url), 'utf8'))!;
const TEG = 'a4kg6';
let g: GameState;

beforeAll(() => {
  g = deserialize(raw());
}, 60_000);

describe('v0.28 a chosen aircraft already at the first airport', () => {
  it('the save as exported: Frankfurt round trips CS-TEG is free for fly on other aircraft (the bug)', () => {
    const s = (JSON.parse(raw()).state as GameState);
    const fra = s.network!.routes.rt4;
    expect(fra.series[0].tail).toBe(TEG);
    const off = fra.rotations.filter((x) => x.status === 'flights' && !x.kept && x.aircraftId !== TEG);
    expect(off.length).toBeGreaterThan(5);
  });

  it('on load every Frankfurt round trip with flights goes to CS-TEG; Casablanca stays on it', () => {
    const fra = g.network!.routes.rt4;
    const live = fra.rotations.filter((x) => x.status === 'flights' && x.dep > g.now + TAIL_LOCK_MIN);
    expect(live.length).toBeGreaterThan(8);
    expect(live.every((x) => x.aircraftId === TEG)).toBe(true);
    const cmn = g.network!.routes.rt2.rotations.filter((x) => x.status === 'flights' && x.dep > g.now + TAIL_LOCK_MIN);
    // (Two in the first week were sub-chartered already while CS-TEG flies a job: they stay as they were.)
    const off = cmn.filter((x) => x.aircraftId !== TEG);
    expect(off.map((x) => x.id).sort()).toEqual(['ro2prk', 'ro2qmb']);
    expect(off.every((x) => !!x.operatedBy)).toBe(true);
  });

  it('the window holds a turn before when the aircraft is there, a turn and positioning time when it is not', () => {
    const fra = g.network!.routes.rt4;
    const rot = fra.rotations.find((x) => x.status === 'flights' && x.dep > g.now + TAIL_LOCK_MIN)!;
    const here = windowOn(g, fra, rot, TEG);
    const any = windowOn(g, fra, rot);
    expect(here.b).toBe(any.b);
    expect(here.a - any.a).toBe(POSITION_MIN);
  });

  it('a load and a save change nothing more (the repair is done)', () => {
    const g2 = deserialize(serialize(g));
    const on = (x: GameState) => x.network!.routes.rt4.rotations.map((r) => `${r.id}:${r.aircraftId}`).join(',');
    expect(on(g2)).toBe(on(g));
  });
});

describe('v0.28 departure times that fit the chosen aircraft', () => {
  const ok = (s: Parameters<typeof seriesProblem>[2]) => !seriesProblem(g, 'rt4', s);

  it('14:30 fits every sample day: no tips', () => {
    const r = g.network!.routes.rt4;
    const rep = fitReport(g, r, r.series[0], TEG, ok);
    expect(rep.total).toBe(16);
    expect(rep.fits).toBe(16);
    expect(rep.tips).toEqual([]);
  });

  it('11:30 clashes with Casablanca every day; the nearest time that fits is 13:45, then an hour apart', () => {
    const r = g.network!.routes.rt4;
    const before = JSON.stringify(g.network);
    const rep = fitReport(g, r, { ...r.series[0], out: 11 * 60 + 30 }, TEG, ok);
    expect(rep.fits).toBe(0);
    expect(rep.days[0].clash.map((w) => w.label)).toContain('CMN');
    expect(rep.tips.map((t) => t.out)).toEqual([13 * 60 + 45, 14 * 60 + 45, 15 * 60 + 45]);
    expect(rep.tips.every((t) => t.fits === t.total)).toBe(true);
    // Pure: the game is unchanged.
    expect(JSON.stringify(g.network)).toBe(before);
  });

  it('a time it suggests is one the planner takes: CS-TEG first in line for it', () => {
    const r = g.network!.routes.rt4;
    const s = { ...r.series[0], out: 11 * 60 + 30 };
    const tip = fitReport(g, r, s, TEG, ok).tips[0];
    const days = fitReport(g, r, { ...s, out: tip.out, back: tip.back }, TEG, ok);
    expect(days.fits).toBe(days.total);
  });
});
