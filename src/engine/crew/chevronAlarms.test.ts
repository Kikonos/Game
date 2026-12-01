// v0.26 the Chevron bug report (v0.24.2, 46 crew alarms filed by the game itself): the snapshot of 15 Jun 2028 01:00
// (alarm 35, CVE830 TLV–LIS), trimmed (inbox emptied, flown history to 40 days). Pinned:
//   - an early heads-up whose seats only days off stand in the way of, when the roster's own buy-back from 72 h crews
//     the trip (Settings › Buy back days off: automatically), is not raised: 13 of the report's heads-ups (17-65) flew
//     on time that way with no player move; the card says the roster asks them then;
//   - new hires who join after the trip are not listed as who stands in the way ("Teresa Silva is not joined yet
//     (joins 10 Jul); Diogo Vieira …; 9 more" for a 20 Jun trip);
//   - the rest before the NEXT work is named by that work (a ticket Jeddah–Warsaw on 19 Jun, not the Jeddah tour's
//     first flight on 27 Jun);
//   - Keflavík reopening on 17 Jun no longer reads "no crew can be flown in" for CVE870 KEF–JFK on 24 Jun;
//   - every card says what to do, with the button that does it (Crew Control on that row; Hire for a real shortage).

import { describe, expect, it } from 'vitest';
import type { GameState } from '../core/types';
import { EPOCH_MS } from '../core/time';
import { fixture } from '../fixtures/compatKit';
import { deserialize } from '../save';
import { advanceTo } from '../sim';
import { flightCrewStatus } from './index';
import { crewShortCard, escalateShortages } from './control';
import { takeCrewAlarmRecords } from './selfCheck';

const load = (): GameState => deserialize(fixture('v0242-cve874'));
const fl = (g: GameState, no: string, from: string) => Object.values(g.flights).find((f) => f.no === no && f.from === from && f.status === 'scheduled' && f.kind !== 'deadhead')!;

/** The early marks on the flight's trip cleared, so the hourly check reads it afresh. */
function unmark(g: GameState, id: string): void {
  const f = g.flights[id];
  const p = g.pairings[g.duties[f.dutyId!].pairingId];
  for (const did of p.dutyIds) {
    const d = g.duties[did];
    delete d.earlyRead;
    for (const x of d.flightIds) {
      delete g.flights[x].crewEarly;
      delete g.flights[x].crewAlert;
    }
  }
}

describe('Chevron crew alarms (v0.24.2 report)', () => {
  it('F37020 JED–PFO: no heads-up 6 days out when the roster buys the day back itself from 72 h, and it does', () => {
    const g = load();
    // (F37020 flies daily: the one of 21 Jun 03:00 UTC.)
    const f = Object.values(g.flights).find((x) => x.no === 'F37020' && x.std === (Date.UTC(2028, 5, 21, 3) - EPOCH_MS) / 60000)!;
    expect(['missing', 'illegal']).toContain(flightCrewStatus(g, f.id, { live: false }).level);
    const card = crewShortCard(g, f.id)!;
    expect(card.why).toMatch(/only a day off .* stands in the way: the roster asks them 3 days before, or ask now in Crew Control/);
    // The button does it: Crew Control opened on the buy-back.
    expect(card.actions[0]).toMatchObject({ label: 'Buy back a day off', open: { modal: 'crewControl', fix: 'buyBack' } });
    unmark(g, f.id);
    takeCrewAlarmRecords(g);
    escalateShortages(g, { reroster: true });
    expect(takeCrewAlarmRecords(g).filter((r) => r.no === 'F37020')).toEqual([]);
    expect(f.crewEarly).toBeUndefined();
    // Played on (no player move) to 2 days before: the roster has crewed it, no heads-up on the way.
    const report = g.duties[f.dutyId!].report;
    let alarms = 0;
    while (g.now < report - 48 * 60) {
      advanceTo(g, g.now + 60, new Set());
      if (g.selfCheck) g.selfCheck.pending = [];
      alarms += takeCrewAlarmRecords(g).filter((r) => r.no === 'F37020').length;
    }
    const y = g.flights[f.id];
    expect(flightCrewStatus(g, y.id, { live: false }).level).not.toBe('missing');
    expect(alarms).toBe(0);
  }, 120_000);

  it('CVE871 LIS–YYT: new hires joining 10 Jul are not who stands in the way of a 20 Jun trip', () => {
    const g = load();
    const why = crewShortCard(g, fl(g, 'CVE871', 'LIS').id)!.why;
    expect(why).not.toMatch(/not joined yet/);
    expect(why).toMatch(/Francisco Silva is in Lisbon and only a day off/);
  });

  it('CVE830 TLV–LIS: the short rest is before the ticket Jeddah–Warsaw on 19 Jun, not the tour flight of 27 Jun', () => {
    const g = load();
    const why = crewShortCard(g, fl(g, 'CVE830', 'TLV').id)!.why;
    expect(why).toMatch(/rostered next on a ticket Jeddah–Warsaw \(.*19 Jun 2028\): only 0:40 rest before it/);
    expect(why).not.toMatch(/27 Jun/);
  });

  it('CVE830 TLV–LIS: a real shortage says what to do, with the buttons', () => {
    const g = load();
    const card = crewShortCard(g, fl(g, 'CVE830', 'TLV').id)!;
    expect(card.why).toMatch(/Delay or sub-charter it in Crew Control; hire captains if this keeps happening\.$/);
    expect(card.actions.map((a) => a.label)).toEqual(expect.arrayContaining(['Crew Control', 'Hire']));
  });

  it('CVE870 KEF–JFK 24 Jun: Keflavík reopens 17 Jun, so the card no longer says no crew can be flown in', () => {
    const g = load();
    const why = crewShortCard(g, fl(g, 'CVE870', 'KEF').id)!.why;
    expect(why).not.toMatch(/closed/);
    expect(why).toMatch(/Diogo Oliveira could take it but is on a day off/);
  });
});
