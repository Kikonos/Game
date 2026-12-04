// v0.27.2 the Chevron export of 4 Dec 2028: 7 crew alarms on TP2040/TP2042 to Funchal said "not qualified for Funchal
// (a Category C airport: train them in Crew)". The card now has the button: 'Train for Funchal' opens the bulk airport
// training on Funchal and the aircraft's type.

import { describe, expect, it } from 'vitest';
import { acceptOffer } from '../contracts';
import { legsOffer, newGame, owned } from '../contracts/testkit';
import { DAY, dayStart } from '../core/time';
import { typeOf } from '../core/perf';
import { advanceTo } from '../sim';
import { crewShortCard } from './control';
import { flightCrewStatus } from './index';

describe("a crew card short of Category C captains offers 'Train for Funchal' (v0.27.2)", () => {
  it('no captain qualified or booked: the card opens the airport training on FNC and the type', () => {
    const g = newGame(3);
    const ac = owned(g);
    const dep = dayStart(g.now) + 3 * DAY + 9 * 60;
    const o = legsOffer(g, [['LIS', 'FNC', dep], ['FNC', 'LIS', dep + 4 * 60]]);
    expect(acceptOffer(g, o.id, [ac.id]).ok).toBe(true);
    // Nobody trains: the simulator days are cancelled before they happen.
    g.training = g.training.filter((t) => !(t.kind === 'airport' && t.airport === 'FNC'));
    for (const c of Object.values(g.crew)) c.airports = (c.airports ?? []).filter((x) => x !== 'FNC');
    advanceTo(g, dep - 20 * 60);
    const f = Object.values(g.flights).find((x) => x.to === 'FNC' && x.std === dep)!;
    expect(['missing', 'illegal']).toContain(flightCrewStatus(g, f.id, { live: false }).level);
    const card = crewShortCard(g, f.id)!;
    expect(card.why).toMatch(/Category C/);
    const a = card.actions.find((x) => x.id === 'airportQual');
    expect(a?.label).toBe('Train for Funchal');
    expect(a && 'modal' in a.open! && a.open.id).toBe(`FNC|${typeOf(ac.typeId).family}`);
  });
});
