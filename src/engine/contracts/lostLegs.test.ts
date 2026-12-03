// v0.27 (v27-ops) a signed job's client legs are never silently gone (Chevron CVE871/874/879/896/899), and an older
// save that lost one gets it back on the plan, or flagged on the job.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addFlight, flightsOf, removeFlights } from '../core/entities';
import { fixture } from '../fixtures/compatKit';
import { DAY } from '../core/time';
import { acceptOffer } from '.';
import { deserialize, serialize } from '../save';
import { leased, newGame, offer } from './testkit';
import { lostLegsOf } from './lostLegs';
import { applyCrewFix, crewControl } from '../crew/control';
import type { Flight, GameState } from '../core/types';

const revOf = (g: GameState, kId: string): Flight[] => Object.values(g.flights).filter((f) => f.contractId === kId && (f.kind === 'revenue' || f.kind === 'techstop')).sort((a, b) => a.std - b.std);

function signed() {
  const g = newGame(31);
  const ac = leased(g);
  const o = offer(g, 'adhoc', { start: g.now + 10 * DAY });
  const r = acceptOffer(g, o.id, [ac.id]);
  expect(r.ok).toBe(true);
  const k = Object.values(g.contracts).find((c) => c.offerId === o.id)!;
  return { g, ac, k };
}

describe('v0.27 lost contract legs', () => {
  it('a signed job lists no lost legs while its flights are on the plan', () => {
    const { g, k } = signed();
    expect(revOf(g, k.id).length).toBeGreaterThan(0);
    expect(lostLegsOf(g, k)).toEqual([]);
  });

  it('an older save that lost a future client leg gets it back on load, on the free aircraft, with an Inbox card', () => {
    const { g, k, ac } = signed();
    const lost = revOf(g, k.id).at(-1)!;
    const no = lost.no;
    removeFlights(g, revOf(g, k.id).filter((f) => f.no === no).map((f) => f.id));
    expect(lostLegsOf(g, k).map((t) => t.flightNo)).toEqual([no]);
    const h = deserialize(serialize(g));
    const kk = h.contracts[k.id];
    const back = revOf(h, k.id).filter((f) => f.no === no);
    expect(back.length).toBeGreaterThan(0);
    expect(back[0].aircraftId).toBe(ac.id);
    expect(back[0].from).toBe(lost.from);
    expect(lostLegsOf(h, kk)).toEqual([]);
    expect(kk.lostLegs).toBeUndefined();
    expect(h.messages[0].title).toBe(`${k.title}: ${no} back on the plan`);
    // Idempotent: a second load changes nothing and posts nothing.
    const z = deserialize(serialize(h));
    expect(Object.keys(z.flights).length).toBe(Object.keys(h.flights).length);
    expect(z.messages[0].id).toBe(h.messages[0].id);
  });

  it('flagged on the job (red mark) when its aircraft is busy, once, and back on the plan when the aircraft is free', () => {
    const { g, k, ac } = signed();
    const legs = revOf(g, k.id).filter((f) => f.no === revOf(g, k.id)[0].no);
    const no = legs[0].no;
    const keep = legs.map((f) => ({ ...f }));
    removeFlights(g, legs.map((f) => f.id));
    // Something else of ours now sits in that slot on the aircraft.
    const blocker = addFlight(g, { no: 'AW9999', aircraftId: ac.id, contractId: null, kind: 'ferry', from: keep[0].from, to: keep[0].to, std: keep[0].std, sta: keep[0].sta });
    const h = deserialize(serialize(g));
    const kk = h.contracts[k.id];
    expect(kk.lostLegs?.map((t) => t.flightNo)).toEqual([no]);
    expect(h.messages[0].tone).toBe('bad');
    expect(h.messages[0].title).toBe(`${k.title}: ${no} has no aircraft`);
    const z = deserialize(serialize(h));
    expect(z.messages[0].id).toBe(h.messages[0].id);
    // The slot frees up: the next load (or day) puts it back.
    removeFlights(z, [blocker.id]);
    const y = deserialize(serialize(z));
    expect(revOf(y, k.id).some((f) => f.no === no && f.aircraftId === ac.id)).toBe(true);
    expect(y.contracts[k.id].lostLegs).toBeUndefined();
  });

  const CHEVRON = '/home/user/work/v026/chevron.json';
  it.skipIf(!existsSync(CHEVRON))('the Chevron save (when at hand) loads with no lost legs and no new card', () => {
    const text = readFileSync(CHEVRON, 'utf8');
    const g = deserialize(text);
    for (const k of Object.values(g.contracts)) expect(lostLegsOf(g, k)).toEqual([]);
    expect(g.messages.some((m) => / back on the plan$| has no aircraft$| legs have no aircraft$/.test(m.title))).toBe(false);
  });
});

describe('v0.27 Crew Control never cancels a job for a delivery ferry, and names the client flight it cancels', () => {
  it('Chevron CVE830 (delivery ferry TLV–LIS): no Cancel; CVE871 (empty leg into CVE869): the card says CVE869 and the job', () => {
    // The report's snapshot of 15 Jun 2028 01:00 (crew/chevronAlarms.test.ts): the player's Cancel on CVE830's card on
    // 18 Jun cancelled CVE869 JFK–SPU of the pilgrimage 3 days later, left the ferry as short, and read 'CVE830 cancelled'.
    const g = deserialize(fixture('v0242-cve874'));
    const v = crewControl(g, 'f1z07', { previews: false });
    const c = v!.solutions.find((s) => s.id === 'cancel')!;
    expect(c.available).toBe(false);
    expect(c.why).toMatch(/delivery ferry waits/);
    expect(applyCrewFix(g, 'f1z07', 'cancel', { confirmed: true }).ok).toBe(false);
    expect(g.flights.f22cy.status).toBe('scheduled');
    const r = applyCrewFix(g, 'f22d6', 'cancel', { confirmed: true });
    expect(r.ok).toBe(true);
    expect(g.flights.f22cy.status).toBe('cancelled');
    expect(g.messages[0].title).toBe('CVE869 cancelled with 1 more: crew shortage');
    expect(g.messages[0].body).toMatch(/^Pilgrimage New York–Medjugorje: CVE869 JFK–KEF, CVE869 KEF–SPU/);
    expect(flightsOf(g, 'a1qrb').some((f) => f.id === 'f22d2' && f.status === 'scheduled')).toBe(true);
  });
});
