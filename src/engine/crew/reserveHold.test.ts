// v0.28.1 the player's save (Chevron, 17 Sep 2029): CS-TEC's ferry CVE1396 Douala–Johannesburg held "Waiting for crew"
// since 14 Sep for a reserve purser standing by at home in Lisbon. The gate no longer waits for crew who stand by, and
// the sub-charters the hold cost are given back once, on load.

import { readFileSync } from 'node:fs';
import LZString from 'lz-string';
import { describe, expect, it } from 'vitest';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import { absentCrew, crewBlocked } from '../ops/flights';

const raw = () => LZString.decompressFromBase64(readFileSync(new URL('../fixtures/save-v028-chevron-tec.lz.txt', import.meta.url), 'utf8'))!;

describe('v0.28.1 a ferry held for a reserve on standby (CS-TEC DLA–JNB)', () => {
  it('leaves, and the hold is given back once on load', () => {
    const text = raw();
    const before = JSON.parse(text).state;
    const g = deserialize(text);
    const f = g.flights['f6l1j'];
    // The reserve purser (Joana Almeida, at home in Lisbon) is not crew the gate waits for.
    expect(g.crew.ct.loc).toBe('LIS');
    expect(absentCrew(g, f)).toEqual([]);
    expect(crewBlocked(g, f)).toBe(false);
    // The four sub-charters of South African Airways' legs since 14 Sep: $76,426, reliability +5.0, the relation back.
    expect(g.stats.reserveHold?.money).toBe(76426);
    expect(g.company.cash - before.company.cash).toBe(76426);
    expect(g.clients.cxr.relation).toBeGreaterThan(before.clients.cxr.relation + 4);
    const msg = g.messages.find((m) => m.title.startsWith('Fixed: CS-TEC CVE1396'));
    expect(msg?.body).toMatch(/Joana Almeida/);
    expect(`${msg?.title} ${msg?.body}`).not.toMatch(/[—;]/);
    // It leaves at the next check and lands in Johannesburg for SA2102 at 14:45.
    const t0 = g.now;
    advanceTo(g, g.now + 12 * 60, new Set());
    expect(f.status).toBe('done');
    expect(f.atd! - t0).toBeLessThan(60);
    expect(g.flights.f68c7.status).toBe('done');
    expect(g.flights.f68c7.aircraftId).toBe(f.aircraftId);
    // Once: a reload pays nothing more.
    const g2 = deserialize(serialize(g));
    expect(g2.company.cash).toBe(g.company.cash);
    expect(g2.messages.filter((m) => m.title.startsWith('Fixed: CS-TEC')).length).toBe(1);
  }, 120000);
});
