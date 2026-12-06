// v0.7 cabin reconfiguration (UPDATE-0.7.md §F7): layouts, refit stations and booking, the cabin rules of offers.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { flightsOf } from '../core/entities';
import { isPilot } from '../core/perf';
import { demoFlights } from '../dev';
import { DAY, fmtDay } from '../core/time';
import type { GameState } from '../core/types';
import { ACMI_TYPES, type CabinLayout } from '../../data/acmiTypes';
import { acceptOffer, feasibility } from '../contracts';
import { addAircraft, hamBase, legsOffer, newGame, owned, run } from '../contracts/testkit';
import { cancelCheck } from './maintenance';
import { bookRefit, loadRefits, restAfterRefit, bookRestSeats, cabinOptions, REST_SEATS, refitQuote, refitSlots, refitStations, refitTerms, restRefitOptions, restSeatsQuote } from './cabin';
import { leased } from '../contracts/testkit';

const line = (g: GameState, cat: 'refit') => [g.finance.current, ...g.finance.history].reduce((s, st) => s + (st.lines[cat] ?? 0), 0);

describe('cabin layouts', () => {
  it('v0.27.6 every type has only its own presets: no VIP layout', () => {
    expect(cabinOptions('a320ceo').map((p) => p.label)).toEqual(['180Y', '12J/156Y']);
    for (const t of Object.keys(ACMI_TYPES)) expect(cabinOptions(t).every((p) => (p.layout as string) !== 'vip')).toBe(true);
    expect(refitTerms('a320ceo', 'two-class')).toMatchObject({ days: 2, cost: 40_000, kind: 'quick' });
    expect(BAL.refit.leadDays).toBe(0);
  });
});

describe('refits', () => {
  it('stations: our own hangar at home base only (v0.7.2)', () => {
    const g = newGame(3);
    const nb = refitStations(g, owned(g).id);
    expect(nb).toEqual([{ code: 'LIS', name: `${g.company.name} hangar, Lisbon`, ferryBlock: 0 }]);
    const wb = addAircraft(g, 'a332');
    expect(refitStations(g, wb.id).map((s) => s.code)).toEqual(['LIS']);
    const q = refitQuote(g, wb.id, '330Y', 'VNO', g.now + 10 * DAY);
    expect(q.ok).toBe(false);
    expect(q.why).toBe('Cabin work is done in our own hangar at home base');
    expect(refitQuote(g, wb.id, '18J/282Y', 'LIS', g.now + 10 * DAY).why).toBe('Already 18J/282Y');
    expect(refitQuote(g, wb.id, '330Y', 'LIS', g.now - 2 * 60).why).toMatch(/^Hangar slots from /);
  });

  it('quote: days and cost by layout and body, seats and crew minimum, what it opens and closes, reinstatement on a lease', () => {
    const g = newGame(3);
    const ac = leased(g);
    const q = refitQuote(g, ac.id, '12J/156Y', 'LIS', g.now + 10 * DAY);
    // v0.7.4 the standard layouts are a quick 48 h reconfiguration (v0.27.6 the VIP retrofit is gone).
    expect(q).toMatchObject({ ok: true, kind: 'quick', days: 2, cost: 40_000, seatsFrom: 180, seatsTo: 168, cabinMinFrom: 4, cabinMinTo: 4, reinstateAtReturn: 30_000, ferryIn: [] });
    expect(q.opens).toContain('VIP, state and premium sports');
    // the business seats bring class 2 crew rest with them (economy seats were class 3)
    expect(q.opens).toContain('crew rest in business seats (class 2)');
    expect(q.closes).toEqual(['pilgrimage (180+)']);
    expect(q.end - q.start).toBe(2 * DAY);
    expect(q.parts).toEqual([]);
    expect(refitQuote(g, addAircraft(g, 'b772').id, '400Y', 'LIS', g.now + 10 * DAY)).toMatchObject({ kind: 'quick', days: 2, cost: 80_000 });
    expect(refitQuote(g, owned(g).id, '12J/156Y', 'LIS', g.now + 10 * DAY).reinstateAtReturn).toBeNull();
  });

  it('booked away from base: ferries in, posts the refit once at the start, changes the cabin at the end and re-rosters for the new complement', () => {
    const g = newGame(5);
    const ac = owned(g);
    ac.at = 'HAM';
    const start = g.now + 10 * DAY;
    const r = bookRefit(g, ac.id, '12J/156Y', 'LIS', start);
    if (!r.ok) throw new Error(r.error);
    const m = g.maintenance[r.data!.maintId];
    expect(m).toMatchObject({ kind: 'refit', at: 'LIS', start, end: start + 2 * DAY, cost: 40_000, refit: { cabin: { label: '12J/156Y', layout: 'two-class', total: 168 } } });
    expect(m.ferryIds?.length).toBeGreaterThan(0);
    expect(g.flights[m.ferryIds![m.ferryIds!.length - 1]]).toMatchObject({ kind: 'ferry', purpose: 'refit', to: 'LIS' });
    expect(g.messages[0].title).toBe(`Refit booked: ${ac.reg} to 12J/156Y`);
    run(g, start + 60);
    expect(m.status).toBe('inWork');
    expect(line(g, 'refit')).toBe(-40_000);
    run(g, m.end + 60);
    expect(m.status).toBe('done');
    expect(line(g, 'refit')).toBe(-40_000);
    expect(ac.cabin).toMatchObject({ label: '12J/156Y', layout: 'two-class', total: 168 });
    expect(ac.at).toBe('LIS');
    expect(g.stats.refits).toBe(1);
    expect(g.messages.some((x) => x.title === `${ac.reg} refitted: 12J/156Y`)).toBe(true);
    // New flying is crewed for 168 seats: 4 cabin crew at the minimum.
    demoFlights(g, ['FAO'], 1, 'revenue');
    run(g, g.now + 60);
    const f = flightsOf(g, ac.id).find((x) => x.status === 'scheduled' && x.kind === 'revenue' && x.dutyId)!;
    const p = g.pairings[g.duties[f.dutyId!].pairingId];
    expect(p.slots.filter((x) => !isPilot(x.role) && !x.above && !x.extra).length).toBe(4);
  });

  it('a refit that would shrink the cabin below signed work after it is refused and names the contract', () => {
    const g = newGame(3);
    const ac = owned(g);
    const t = g.now + 50 * DAY;
    const o = legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + DAY]], 174);
    o.title = 'Troop rotation to Mogadishu';
    const s = acceptOffer(g, o.id, [ac.id]);
    if (!s.ok) throw new Error(s.error);
    const q = refitQuote(g, ac.id, '12J/156Y', 'LIS', g.now + 10 * DAY);
    expect(q.ok).toBe(false);
    expect(q.breaks).toEqual(['Troop rotation to Mogadishu needs 174+ seats (refit gives 168)']);
    expect(q.why).toBe('Troop rotation to Mogadishu needs 174+ seats (refit gives 168)');
    expect(bookRefit(g, ac.id, '12J/156Y', 'LIS', g.now + 10 * DAY).ok).toBe(false);
    // After the last leg the same refit is fine.
    expect(refitQuote(g, ac.id, '12J/156Y', 'LIS', t + 3 * DAY)).toMatchObject({ ok: true, breaks: [] });
  });

  it('cancelled before the start: nothing paid, the ferry removed; in work it cannot be cancelled', () => {
    const g = newGame(6);
    const ac = owned(g);
    ac.at = 'MAD';
    const r = bookRefit(g, ac.id, '12J/156Y', 'LIS', g.now + 10 * DAY);
    if (!r.ok) throw new Error(r.error);
    const m = g.maintenance[r.data!.maintId];
    const ferries = [...m.ferryIds!];
    expect(ferries.length).toBeGreaterThan(0);
    expect(cancelCheck(g, m.id).ok).toBe(true);
    expect(m.status).toBe('cancelled');
    for (const id of ferries) expect(g.flights[id]).toBeUndefined();
    expect(line(g, 'refit')).toBe(0);
    ac.at = 'LIS';
    const r2 = bookRefit(g, ac.id, '12J/156Y', 'LIS', g.now + 8 * DAY);
    if (!r2.ok) throw new Error(r2.error);
    run(g, g.now + 8 * DAY + 60);
    expect(cancelCheck(g, r2.data!.maintId)).toEqual({ ok: false, error: 'The check is already in work' });
    expect(BAL.refit.leadDays).toBe(0);
  });
});


describe('v0.27.6 load: the VIP layout is gone', () => {
  const VIP = 'vip' as CabinLayout;
  it('a VIP cabin becomes the two-class cabin, free, with a message', () => {
    const g = newGame(12);
    const ac = owned(g);
    ac.cabin = { j: 24, w: 0, y: 90, total: 114, label: '24J/90Y', layout: VIP };
    loadRefits(g);
    expect(ac.cabin).toMatchObject({ label: '12J/156Y', layout: 'two-class', total: 168 });
    expect(g.messages[0].title).toBe(`${ac.reg} cabin now 12J/156Y`);
    const n = g.messages.length;
    loadRefits(g);
    expect(g.messages.length).toBe(n);
  });

  it('a VIP refit: not started takes the quick two-class terms; in work, the difference comes back once', () => {
    const g = newGame(12);
    const ac = owned(g);
    const start = g.now + 5 * DAY;
    const r = bookRefit(g, ac.id, '12J/156Y', 'LIS', start);
    if (!r.ok) throw new Error(r.error);
    const m = g.maintenance[r.data!.maintId];
    // As an older version booked it.
    const old = () => { m.refit!.cabin = { j: 24, w: 0, y: 90, total: 114, label: '24J/90Y', layout: VIP }; m.cost = 840_000; m.end = m.start + 9 * DAY; };
    old();
    loadRefits(g);
    expect(m.refit!.cabin.label).toBe('12J/156Y');
    expect(m.cost).toBe(40_000);
    expect(m.end - m.start).toBe(2 * DAY);
    old();
    run(g, start + 60);
    expect(m.status).toBe('inWork');
    expect(line(g, 'refit')).toBe(-840_000);
    const cash = g.company.cash;
    loadRefits(g);
    expect(g.company.cash).toBe(cash + 800_000);
    expect(line(g, 'refit')).toBe(-40_000);
    expect(m.end - m.start).toBe(2 * DAY);
    loadRefits(g);
    expect(g.company.cash).toBe(cash + 800_000);
    run(g, m.start + 2 * DAY + 60);
    expect(m.status).toBe('done');
    expect(ac.cabin.label).toBe('12J/156Y');
  });

  it('work that asked for VIP seats asks for a two-class or three-class cabin', () => {
    const g = newGame(8);
    const t = g.now + 40 * DAY;
    const o = legsOffer(g, [['LIS', 'NCE', t], ['NCE', 'LIS', t + 3 * DAY]], 80);
    o.requirements.layouts = [VIP];
    loadRefits(g);
    expect(o.requirements).toMatchObject({ layouts: ['two-class', 'three-class'], minPremium: 12 });
    const p = legsOffer(g, [['LIS', 'MAD', t], ['MAD', 'LIS', t + DAY]], 80);
    p.requirements.layouts = ['two-class', 'three-class', VIP];
    p.requirements.minPremium = 24;
    loadRefits(g);
    expect(p.requirements).toMatchObject({ layouts: ['two-class', 'three-class'], minPremium: 24 });
  });
});

describe('the cabin rules in feasibility', () => {
  it('a state visit on a 180Y A320: layout "no" with the quick two-class refit as the tip and a Plan refit action; a planned refit before the start counts', () => {
    const g = newGame(8);
    const ac = owned(g);
    const t = g.now + 40 * DAY;
    const o = legsOffer(g, [['LIS', 'NCE', t], ['NCE', 'LIS', t + 3 * DAY]], 80);
    o.requirements.layouts = ['two-class', 'three-class'];
    o.requirements.minPremium = 12;
    const rep = feasibility(g, o.id, ac.id);
    const c = rep.checks.find((x) => x.id === 'layout')!;
    expect(c).toMatchObject({ level: 'no', action: { kind: 'refit', layout: 'two-class' } });
    expect(c.detail).toBe('Quick reconfiguration to 12J/156Y in our hangar: 2 days, $40K');
    expect(bookRefit(g, ac.id, '12J/156Y', 'LIS', g.now + 10 * DAY).ok).toBe(true);
    const after = feasibility(g, o.id, ac.id).checks.find((x) => x.id === 'layout')!;
    expect(after.level).toBe('ok');
    expect(after.label).toMatch(/^Cabin 12J\/156Y after the refit /);
  });

  it('premium seats: 12J/156Y meets 12+, 180Y does not; a troop rotation (174+) fails seats on a two-class A320', () => {
    const g = newGame(9);
    const ac = owned(g);
    const t = g.now + 40 * DAY;
    const o = legsOffer(g, [['LIS', 'MAD', t], ['MAD', 'LIS', t + DAY]], 120);
    o.requirements.layouts = ['two-class', 'three-class'];
    o.requirements.minPremium = 12;
    expect(feasibility(g, o.id, ac.id).checks.find((x) => x.id === 'layout')!.action).toEqual({ kind: 'refit', layout: 'two-class' });
    ac.cabin = { j: 12, w: 0, y: 156, total: 168, label: '12J/156Y', layout: 'two-class' };
    expect(feasibility(g, o.id, ac.id).checks.find((x) => x.id === 'layout')!.level).toBe('ok');
    const troop = legsOffer(g, [['LIS', 'BKO', t]], 174);
    expect(feasibility(g, troop.id, ac.id).checks.find((x) => x.id === 'seats')).toMatchObject({ level: 'no', label: '168 seats: the client needs 174' });
  });
});

describe('v0.7.2 refits start straight away, at home base', () => {
  it('the first slot starts today when the aircraft is free; a signed job pushes it back and busyWhy names it', () => {
    const g = newGame(3);
    const ac = owned(g);
    const r = refitSlots(g, ac.id, '12J/156Y');
    expect(r.slots.length).toBe(6);
    expect(r.slots[0].start).toBeLessThanOrEqual(g.now + 90);
    expect(r.slots[0].end - r.slots[0].start).toBe(2 * DAY);
    expect(r.busyUntil).toBeNull();
    for (let i = 1; i < r.slots.length; i++) expect(r.slots[i].start).toBeGreaterThan(r.slots[i - 1].start);
    const t = g.now + DAY;
    // (v0.7.4 a 2-day reconfiguration fits between trips that leave a gap at home, so the job turns round in a day)
    const o = legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + DAY]], 150);
    o.title = 'TUI summer programme Lisbon–Faro';
    const s = acceptOffer(g, o.id, [ac.id]);
    if (!s.ok) throw new Error(s.error);
    const r2 = refitSlots(g, ac.id, '12J/156Y');
    expect(r2.slots[0].start).toBeGreaterThan(t + DAY);
    expect(r2.busyUntil).toBe(r2.slots[0].start);
    expect(r2.busyWhy).toMatch(/^Busy until .+: flies TUI summer programme Lisbon–Faro$/);
    expect(refitQuote(g, ac.id, '12J/156Y', 'LIS', r2.slots[0].start).ok).toBe(true);
  });

  it('no slot in 26 weeks: busyWhy names the signed work the new cabin cannot serve, not the first refusal', () => {
    const g = newGame(3);
    const ac = owned(g);
    const t = g.now + DAY;
    // Away at Faro for the whole horizon, on a job that needs more seats than 12J/156Y has.
    const o = legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 200 * DAY]], 150);
    const s = acceptOffer(g, o.id, [ac.id]);
    if (!s.ok) throw new Error(s.error);
    g.contracts[s.data!.contractId].requirements.minSeats = 175;
    const r = refitSlots(g, ac.id, '12J/156Y');
    expect(r.slots.length).toBe(0);
    expect(r.busyWhy).toMatch(/^The new cabin won't serve signed work: /);
  });

  it('v0.7.3/v0.7.4 crew rest refits: seats need none; recliners (class 2) on cabins without business seats; bunks only as a pair', () => {
    const g = newGame(4);
    g.company.approvals.push('augmented');
    // an A320: curtained economy seats come with the cabin; no refit to offer
    expect(restRefitOptions(g, owned(g).id)).toEqual([]);
    // the A321LR (all economy) can take class 2 recliners
    const lr = addAircraft(g, 'a321neo');
    expect(restRefitOptions(g, lr.id).map((o) => [o.id, o.cls, o.days, o.cost, o.seats])).toEqual([['recliners', 2, 3, 100_000, -3]]);
    // an A330-200 with bunks: nothing to add
    const wb = addAircraft(g, 'a332');
    expect(wb.rest).toEqual({ fc: { cls: 1, kind: 'fcrc', places: 2 }, cc: { cls: 1, kind: 'ldmcr', places: 7 } });
    expect(restRefitOptions(g, wb.id)).toEqual([]);
    // without bunks, two-class: the business seats are class 2 already; only the bunks (both crews) with a C-check
    wb.rest = { fc: null, cc: null };
    expect(restRefitOptions(g, wb.id).map((o) => [o.id, o.where, o.cls, o.side])).toEqual([['fcrc', 'cCheck', 1, 'both']]);
    expect(restAfterRefit(wb, 'fcrc').fitted).toEqual({ fc: { cls: 1, kind: 'fcrc', places: 2 }, cc: { cls: 1, kind: 'ldmcr', places: 7 } });
    // an old lower-deck module booking fits both kinds of bunks too
    expect(restAfterRefit(wb, 'ldmcr').fitted).toEqual(restAfterRefit(wb, 'fcrc').fitted);
    // all economy: recliners offered as well
    wb.cabin = { j: 0, w: 0, y: 330, total: 330, label: '330Y', layout: 'all-economy' };
    const opts = restRefitOptions(g, wb.id);
    expect(opts.map((o) => [o.id, o.where, o.cls, o.seats])).toEqual([['recliners', 'home', 2, -9], ['fcrc', 'cCheck', 1, 0]]);
    expect(opts[0].opens).toMatch(/^Opens: 15 h days with 3 pilots \(was 14 h\)/);
    // recliners on a 767 (all economy) cost 8 seats; the v0.7.2 wrappers fit and remove them
    const b767 = addAircraft(g, 'b763');
    expect(b767.rest).toEqual({ fc: null, cc: null });
    // 16J/251Y: business seats are class 2; the 767 never takes bunks
    expect(restRefitOptions(g, b767.id)).toEqual([]);
    b767.cabin = { j: 0, w: 0, y: 309, total: 309, label: '309Y', layout: 'all-economy' };
    const rq = restSeatsQuote(g, b767.id, true, refitSlots(g, b767.id, REST_SEATS).slots[0].start);
    expect(rq).toMatchObject({ ok: true, days: 4, cost: 220_000, seatsTo: b767.cabin.total - 8 });
    const rb = bookRestSeats(g, b767.id, true, rq.start);
    if (!rb.ok) throw new Error(rb.error);
    run(g, g.maintenance[rb.data!.maintId].end + 60);
    expect(b767.rest).toEqual({ fc: { cls: 2, kind: 'recliners', places: 2 }, cc: { cls: 2, kind: 'recliners', places: 4 } });
    expect(b767.cabin.total).toBe(rq.seatsTo);
    expect(g.stats.restRefits).toBe(1);
    expect(restRefitOptions(g, b767.id).map((o) => o.id)).toEqual(['removeRecliners']);
  });
});

describe('v0.12.1 cabin wording', () => {
  it('D17 "needs an all-economy cabin", "a two-class cabin"', async () => {
    const { cabinBreak } = await import('./cabin');
    const c = { total: 180, j: 12, w: 0, y: 168, layout: 'two-class', label: '12J 168Y' } as never;
    const req = { minSeats: 150, layout: 'all-economy' } as never;
    expect(cabinBreak(c, req)).toMatch(/^needs an all-economy cabin/);
    const c2 = { total: 180, j: 0, w: 0, y: 180, layout: 'all-economy', label: '180Y' } as never;
    expect(cabinBreak(c2, { minSeats: 150, layout: 'two-class' } as never)).toMatch(/^needs a two-class cabin/);
  });
});

describe('v0.14.1 (UI-7) busy until the programme ends', () => {
  it('a base deployment generated a few weeks ahead: busy until its last day, not its last generated leg', () => {
    const g = newGame(3);
    const ac = owned(g);
    const o = hamBase(g, g.now + 3 * DAY, 100);
    const s = acceptOffer(g, o.id, [ac.id]);
    if (!s.ok) throw new Error(s.error);
    const c = g.contracts[s.data!.contractId];
    expect(c.generatedUntil ?? 0).toBeLessThan(c.pattern.kind === 'base' ? c.pattern.to : 0);
    const r = refitSlots(g, ac.id, '12J/156Y');
    expect(r.slots[0].start).toBeGreaterThan(c.pattern.kind === 'base' ? c.pattern.to : 0);
    expect(r.busyWhy).toBe(`Busy until ${fmtDay(c.pattern.kind === 'base' ? c.pattern.to : 0)}: flies ${c.title}`);
  });
});
