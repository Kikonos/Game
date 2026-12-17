// Debug round (Dec 2026), the player's save at 2 Jul 2030: KQ2020 NBO–BOM diverted to Goa. The duty, a plain day from
// Nairobi on which the set's relief first officer stood by there, now ended in Mumbai, and the relief pilot was put on
// GOI–BOM and BOM–NBO while still at Nairobi (invariants: 'teleport'). A relief pilot is where they stood by.

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { DAY } from '../core/time';
import type { Duty } from '../core/types';
import { deserialize } from '../save';
import { standsBy } from './timeline';

/** CP7040 MNL–KIX–MNL: a plain day of the Manila set, its two relief pilots standing by at Manila. */
function setup() {
  const g = deserialize(fixture('v0182-cp7040'));
  const out = g.flights.f3rxe;
  const d = g.duties[out.dutyId!];
  const p = g.pairings[d.pairingId];
  const relief = p.slots.filter((s) => s.crewId && s.role === 'FO').map((s) => s.crewId!).find((id) => standsBy(g, p, d, id))!;
  const flying = p.slots.filter((s) => s.crewId && s.role === 'FO').map((s) => s.crewId!).find((id) => !standsBy(g, p, d, id))!;
  expect(relief).toBeTruthy();
  expect(flying).toBeTruthy();
  return { g, d, p, out, relief, flying };
}

describe('a relief pilot left at the station (debug round, KQ2020 via Goa)', () => {
  it('a duty under way without them that now ends away keeps them standing by', () => {
    const { g, d, p, out, relief, flying } = setup();
    // The first leg is flown without the relief pilot, and the rest of the day re-planned to end away (a diversion).
    out.status = 'done';
    out.crewIds = out.crewIds.filter((id) => id !== relief);
    const back = g.flights[d.flightIds[1]];
    back.from = 'OKA';
    d.restAt = 'KIX';
    back.to = 'KIX';
    expect(standsBy(g, p, d, relief)).toBe(true);
    expect(standsBy(g, p, d, flying)).toBe(false);
  });

  it('the set away after a day they stood by for: the next duty from there is not theirs', () => {
    const { g, d, p, out, relief, flying } = setup();
    out.status = 'done';
    out.crewIds = out.crewIds.filter((id) => id !== relief);
    // The day now ends at Osaka; the leg home is a duty of its own the next day.
    const home = d.flightIds[1];
    d.flightIds = [d.flightIds[0]];
    d.restAt = 'KIX';
    const next: Duty = { ...d, id: 'duX', flightIds: [home], report: d.report + DAY, release: d.release + DAY, restAt: 'MNL', augment: 0 };
    delete (next as Partial<Duty>).done;
    g.duties[next.id] = next;
    p.dutyIds.push(next.id);
    expect(standsBy(g, p, next, relief)).toBe(true);
    expect(standsBy(g, p, next, flying)).toBe(false);
  });

  it('a plain day from the station still keeps the relief pilots there (unchanged)', () => {
    const { g, d, p, relief, flying } = setup();
    expect(standsBy(g, p, d, relief)).toBe(true);
    expect(standsBy(g, p, d, flying)).toBe(false);
  });
});
