// v0.27.3 root cause of the Jetstar alarms (save "Chevron", Melbourne lease 30 Nov 2028 to 3 Jul 2029): the lease was
// signed on 3 Oct, months ahead. The programme's own flights roll in 28 days ahead, and the ferry out came from
// another airport (Minneapolis), so it flew as a trip. The one duty the base saw was the ferry home in July, and the
// base took that day as its start. A later repair resized the base but never moved its start. Every programme flight
// then fell before the base and flew as a trip from Lisbon.

import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { blockMinutes } from '../core/perf';
import { DAY } from '../core/time';
import { planAircraft } from './duties';
import { fixtureContract, fixtureGame } from './fixtures';
import { lateDeployments } from './depRefund';

describe('a crew base signed months ahead starts with its programme (v0.27.3)', () => {
  // The player's geometry: an A320 away at Bangkok when signed, a Melbourne base flying to Auckland, a four-day ferry
  // home by Denpasar, Chennai and Erbil.
  const build = () => {
    const g = fixtureGame();
    const ac = Object.values(g.fleet).find((a) => a.typeId.startsWith('a32'))!;
    ac.at = 'BKK';
    const start = Math.ceil((g.now + 70 * DAY) / DAY) * DAY + 14 * 60;
    const end = start + 150 * DAY;
    const c = fixtureContract(g, { aircraftIds: [ac.id], start, end, pattern: { kind: 'base', base: 'MEL', dests: ['AKL'], from: start, to: end, targetBH: 250, waves: [8 * 60], prefix: 'NB', maintEvery: 7 } });
    let no = 1;
    const leg = (from: string, to: string, std: number) => addFlight(g, { no: `NB${no++}`, aircraftId: ac.id, contractId: c.id, kind: 'positioning', from, to, std, sta: std + blockMinutes(ac.typeId, from, to) });
    // The ferries out and home are planned at signing; the programme's flights come 28 days ahead.
    leg('BKK', 'DPS', start - 2 * DAY);
    leg('DPS', 'MEL', start - DAY);
    const home = end + 60;
    [['MEL', 'DPS'], ['DPS', 'MAA'], ['MAA', 'EBL'], ['EBL', 'LIS']].forEach(([a, b], i) => leg(a, b, home + i * DAY));
    return { g, ac, c };
  };

  it('made on the ferries alone, the base starts on the contract day, not at the ferry home', () => {
    const { g, ac, c } = build();
    planAircraft(g, ac.id, g.now);
    const dep = Object.values(g.deployments).find((d) => d.contractId === c.id)!;
    expect(dep).toBeDefined();
    expect(dep.start).toBeLessThanOrEqual(c.start + DAY);
  });

  it('when the programme rolls in, its flights join tours at the base and none is left before it', () => {
    const { g, ac, c } = build();
    planAircraft(g, ac.id, g.now);
    const fly = blockMinutes(ac.typeId, 'MEL', 'AKL');
    for (let k = 0; k < 20; k++) {
      const std = c.start + k * DAY + 2 * 60;
      addFlight(g, { no: `NB${100 + 2 * k}`, aircraftId: ac.id, contractId: c.id, kind: 'revenue', from: 'MEL', to: 'AKL', std, sta: std + fly });
      addFlight(g, { no: `NB${101 + 2 * k}`, aircraftId: ac.id, contractId: c.id, kind: 'revenue', from: 'AKL', to: 'MEL', std: std + fly + 45, sta: std + 2 * fly + 45 });
    }
    planAircraft(g, ac.id, g.now);
    const dep = Object.values(g.deployments).find((d) => d.contractId === c.id)!;
    expect(lateDeployments(g)).toEqual([]);
    const toured = Object.values(g.pairings).filter((p) => p.deploymentId === dep.id && p.tour && p.start < c.start + 20 * DAY);
    expect(toured.length).toBeGreaterThan(0);
  });
});
