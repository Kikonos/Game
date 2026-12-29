// Flight execution state machine, ripple and recovery, AOG, cancellations and pruning (B3). DESIGN.md §5.5.

import { onboardSales } from './service';
import { afterEach, describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { AOG_FAULTS } from '../../data/opsData';
import { addFlight, flightsOf, removeFlights } from '../core/entities';
import { blockMinutes, typeOf } from '../core/perf';
import { DAY, monthKey } from '../core/time';
import type { Aircraft, Contract, Flight, GameState, LedgerCat, Minute } from '../core/types';
import { acceptOffer, relinkPositioning } from '../contracts';
import { hamBase, leased, legsOffer, newGame, owned, run } from '../contracts/testkit';
import { demoFlights } from '../dev';
import { serialize } from '../save';
import { advanceTo } from '../sim';
import { aogChance, delayFlight, resolveDecision } from '.';
import { cancelContract, cancelCost } from '../contracts';
import { cancelLegs, delayChain, holdFlight, legCostEstimate, pickRival, planHold, pruneFlights, settleOverlaps, subcharterCost, subcharterLegs, unitOf } from './flights';
import { breathe } from '../../test/breathe';
import { slowTimeout } from '../../test/perf';
import { takeCues } from '../core/cues';
import { closedWait } from '../crew/roster';
import { startEvent } from './world';
import { TPL_BY_ID } from '../../data/worldEvents';
import { delayOf, excusedLate, isOurDelay, latePenalty, onTimeLeg } from './latePolicy';

// ---------- helpers ----------

type Knobs = 'delayChance' | 'techDelayChance' | 'aogBase';
const bal = BAL as unknown as Record<Knobs, number>;
const saved = { delayChance: BAL.delayChance, techDelayChance: BAL.techDelayChance, aogBase: BAL.aogBase };
/** No random delays or AOGs unless a test turns them on (restored after each test). */
function calm(patch: Partial<Record<Knobs, number>> = {}) {
  Object.assign(bal, { delayChance: 0, techDelayChance: 0, aogBase: 0 }, patch);
}
afterEach(() => Object.assign(bal, saved));

/** Advances with no auto-pause honoured (decisions expire into their defaults). */
const skip = (g: GameState, t: Minute) => advanceTo(g, t, new Set());
const line = (g: GameState, cat: LedgerCat) => [g.finance.current, ...g.finance.history].reduce((s, st) => s + (st.lines[cat] ?? 0), 0);
const live = (g: GameState, ac: Aircraft) => flightsOf(g, ac.id).filter((f) => f.status === 'scheduled');
const isRev = (f: Flight) => f.kind === 'revenue' || f.kind === 'techstop';

function expectTurnMinima(g: GameState, ac: Aircraft) {
  const legs = flightsOf(g, ac.id).filter((f) => f.status !== 'cancelled');
  const turn = typeOf(ac.typeId).turnMin;
  for (let i = 1; i < legs.length; i++) expect(legs[i].std).toBeGreaterThanOrEqual(legs[i - 1].sta + turn);
}

function sign(g: GameState, offerId: string, ac: Aircraft): Contract {
  const r = acceptOffer(g, offerId, [ac.id]);
  if (!r.ok) throw new Error(r.error);
  return g.contracts[r.data!.contractId];
}

/** A HAM–PMI base (3 waves) on the owned A320, run to `day` days after its start, 2 h before a wave leaves HAM. */
function onBase(seed: number, day = 2) {
  const g = newGame(seed);
  const ac = owned(g);
  const c = sign(g, hamBase(g, g.now + 2 * DAY, 30, 3).id, ac);
  const p = c.pattern;
  const outs = () => live(g, ac).filter((f) => isRev(f) && f.from === 'HAM' && f.contractId === c.id);
  run(g, p.kind === 'base' ? p.from + day * DAY : g.now);
  const w1 = outs().find((f) => f.std > g.now + 3 * 60 && !f.delay)!;
  run(g, w1.std - 120);
  return { g, ac, c, outs };
}

// ---------- departure and arrival ----------

describe('departure and arrival', () => {
  it('flies a leg block to block: off-blocks at STD, eta with wind noise, parked at the destination with hours, cycles and costs', () => {
    calm();
    const g = newGame(3);
    const ac = owned(g);
    demoFlights(g, ['FAO'], 1);
    const [out] = live(g, ac);
    const { hours, cycles } = ac;
    const { deferred, fhSinceA } = ac.maint;
    const fuel0 = line(g, 'fuel');
    const fees0 = line(g, 'airportFees');
    const maint0 = line(g, 'maintenance');
    run(g, out.std);
    expect(out.status).toBe('enroute');
    expect(out.atd).toBe(out.std);
    expect(ac).toMatchObject({ status: 'flying', flightId: out.id, at: 'LIS' });
    expect(Math.abs(out.eta! - out.atd! - out.block)).toBeLessThanOrEqual(Math.ceil(out.block * BAL.windNoise));
    expect(g.stats.departures).toBe(Object.keys(g.fleet).length);
    run(g, out.eta!);
    expect(out).toMatchObject({ status: 'done', ata: out.eta });
    expect(ac).toMatchObject({ status: 'available', flightId: null, at: 'FAO', cycles: cycles + 1 });
    const fh = (out.ata! - out.atd! - 20) / 60;
    expect(ac.hours - hours).toBeCloseTo(fh, 6);
    expect(ac.maint.fhSinceA - fhSinceA).toBeCloseTo(fh, 6);
    expect(ac.maint.deferred).toBeGreaterThan(deferred);
    // A ferry is ours to pay: fuel, fees and maintenance reserves.
    expect(line(g, 'fuel')).toBeLessThan(fuel0);
    // Every ferry that has landed by now paid its fees (the other aircraft's may land first).
    const landed = Object.values(g.flights).filter((f) => f.kind === 'ferry' && f.status === 'done').length;
    expect(landed).toBeGreaterThanOrEqual(1);
    expect(line(g, 'airportFees')).toBe(fees0 - BAL.airportFees[0] * landed);
    expect(line(g, 'maintenance')).toBeLessThan(maint0);
  });

  it('v0.12.1 legCostEstimate gives the costs the arrival posts', () => {
    calm();
    const g = newGame(5);
    const ac = owned(g);
    const t = g.now + 2 * DAY;
    sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60]]).id, ac);
    const [a] = live(g, ac).filter(isRev);
    run(g, a.std + 1);
    expect(a.status).toBe('enroute');
    const m0 = line(g, 'maintenance');
    const f0 = line(g, 'fuel');
    const e0 = line(g, 'airportFees');
    run(g, a.eta!);
    expect(a.status).toBe('done');
    const est = legCostEstimate(g, a, ac, a.ata! - a.atd!);
    expect(est.reserves).toBe(0);
    expect(est.fees).toBe(BAL.airportFees[0] + BAL.catering[0]);
    expect(line(g, 'maintenance')).toBe(m0 - Math.round(est.maint));
    expect(line(g, 'fuel')).toBe(f0 - Math.round(est.fuel));
    expect(line(g, 'airportFees')).toBe(e0 - est.fees);
    // The planned block by default (the cash forecast's input).
    expect(legCostEstimate(g, a, ac).fuel).toBeCloseTo((typeOf(ac.typeId).fuelTBH * a.block * g.market.fuelPrice) / 60, 6);
  });

  it('v0.12.1 fuel at cost: the re-bill is revenue when flown, and a charter settlement leaves it alone', () => {
    calm();
    const g = newGame(5);
    const ac = owned(g);
    const t = g.now + 2 * DAY;
    const o = legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60]]);
    if (o.product.kind !== 'charter') throw new Error('charter expected');
    o.product.fuelAtCost = true;
    const c = sign(g, o.id, ac);
    const [a] = live(g, ac).filter(isRev);
    run(g, a.std + 1);
    const other0 = line(g, 'otherRevenue');
    run(g, a.eta! + 1);
    expect(a.status).toBe('done');
    const fuel = g.finance.receivables.find((r) => r.contractId === c.id && r.desc === `Fuel re-billed: ${a.no}`)!;
    expect(fuel).toBeTruthy();
    expect(fuel.amount).toBeGreaterThan(0);
    // v0.30.8 a holiday charter also sells drinks and snacks on board.
    expect(line(g, 'otherRevenue')).toBe(other0 + fuel.amount + onboardSales(g, a));
    // Cancelled after one leg: the charter's own excess is voided or refunded; the fuel debt stays as it was.
    const amount = fuel.amount;
    const openCharter = g.finance.receivables.filter((r) => r.contractId === c.id && r.paid === null && r.cat === 'charterRevenue').reduce((s, r) => s + r.amount, 0);
    const excess = (c.invoiced ?? 0) - Math.round(c.accrued ?? 0);
    const want = Math.max(0, excess - openCharter);
    expect(cancelCost(g, c.id).refund).toBe(Math.round(Math.max(0, (c.invoiced ?? 0) - openCharter - (c.accrued ?? 0))));
    const cash0 = g.company.cash;
    const pen = cancelCost(g, c.id).penalty;
    expect(cancelContract(g, c.id).ok).toBe(true);
    expect(g.finance.receivables.find((r) => r.id === fuel.id)).toMatchObject({ amount, paid: null });
    expect(c.invoiced).toBe(Math.round(c.accrued ?? 0));
    expect(cash0 - g.company.cash).toBe(want + pen);
  });

  it('waits for a late inbound aircraft: the next leg leaves a turn after on-blocks', () => {
    calm();
    const g = newGame(3);
    const ac = owned(g);
    demoFlights(g, ['FAO'], 1);
    const [out, back] = live(g, ac);
    // The out leg leaves 90 min late; the return was planned 50 min after its arrival.
    delayFlight(g, out.id, 90, 'Late VIP');
    run(g, back.std + 1);
    expect(back.std).toBeGreaterThanOrEqual(out.sta + typeOf(ac.typeId).turnMin);
    run(g, back.sta + 120);
    expect(back.status).toBe('done');
    expect(back.atd).toBeGreaterThanOrEqual(out.ata! + typeOf(ac.typeId).turnMin);
  });
});

// ---------- delays, ripple, recovery ----------

describe('v0.12.1 settleOverlaps by place (A5)', () => {
  it('a leg leaving from elsewhere waits for the empty move between; a copy of an empty leg pushes nothing', () => {
    calm();
    const g = newGame(3);
    const ac = owned(g);
    const t0 = Math.floor(g.now / DAY) * DAY + 2 * DAY;
    const b = (a: string, c: string) => blockMinutes(ac.typeId, a, c);
    const turn = typeOf(ac.typeId).turnMin;
    const a = addFlight(g, { no: 'T1', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'FAO', std: t0 + 39, sta: t0 + 39 + b('LIS', 'FAO'), pax: 150 });
    const x = addFlight(g, { no: 'T2', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'MAD', std: t0 + 60, sta: t0 + 60 + b('LIS', 'MAD'), pax: 150 });
    settleOverlaps(g, ac);
    expect(x.std).toBeGreaterThanOrEqual(a.sta + turn + b('FAO', 'LIS') + turn);
    // Two copies of one empty leg, then a passengers' leg from where they land: the copy is no anchor.
    const t1 = t0 + DAY;
    const p1 = addFlight(g, { no: 'P1', aircraftId: ac.id, contractId: null, kind: 'positioning', from: 'MAD', to: 'LIS', std: t1, sta: t1 + b('MAD', 'LIS') });
    const p2 = addFlight(g, { no: 'P2', aircraftId: ac.id, contractId: null, kind: 'positioning', from: 'MAD', to: 'LIS', std: t1 + 10, sta: t1 + 10 + b('MAD', 'LIS') });
    const r = addFlight(g, { no: 'R1', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'OPO', std: t1 + 30, sta: t1 + 30 + b('LIS', 'OPO'), pax: 150 });
    const p2std = p2.std;
    settleOverlaps(g, ac);
    expect(p2.std).toBe(p2std);
    expect(r.std).toBe(p1.sta + turn);
  });

  it("v0.27 a job's leg out of a station follows its own inbound there, past the late cap (MLA routes bot, BM351/BM352)", () => {
    calm();
    const g = newGame(3);
    const ac = owned(g);
    ac.at = 'LIS';
    const t0 = Math.floor(g.now / DAY) * DAY + 2 * DAY;
    const turn = typeOf(ac.typeId).turnMin;
    // Another job's long leg first: the route's outbound (held long, like a closure's wait) is pushed behind it, then
    // that job's next leg, and the route's return, left from elsewhere and over the cap, used to keep its time.
    const x = addFlight(g, { no: 'X1', aircraftId: ac.id, contractId: 'kX', kind: 'revenue', from: 'LIS', to: 'MAD', std: t0 + 60, sta: t0 + 60 + 30 * 60, pax: 150 });
    const out = addFlight(g, { no: 'R351', aircraftId: ac.id, contractId: 'kR', kind: 'revenue', from: 'LIS', to: 'FAO', std: t0 + 90, sta: t0 + 135, pax: 150 });
    out.lateOk = 10 * DAY;
    const y = addFlight(g, { no: 'X2', aircraftId: ac.id, contractId: 'kX', kind: 'revenue', from: 'MAD', to: 'BCN', std: t0 + 120, sta: t0 + 200, pax: 150 });
    y.lateOk = 10 * DAY;
    const back = addFlight(g, { no: 'R352', aircraftId: ac.id, contractId: 'kR', kind: 'revenue', from: 'FAO', to: 'LIS', std: t0 + 300, sta: t0 + 345, pax: 150 });
    settleOverlaps(g, ac);
    expect(out.std).toBeGreaterThan(x.sta);
    expect(back.std).toBeGreaterThanOrEqual(out.sta + turn);
    expect(back.std).toBeGreaterThanOrEqual(y.sta + turn);
  });

  it('the empty leg out of where the aircraft stands is never pushed behind legs that leave from where it is not', () => {
    calm();
    const g = newGame(3);
    const ac = owned(g);
    ac.at = 'OPO';
    const t0 = Math.floor(g.now / DAY) * DAY + 2 * DAY;
    const b = (x: string, y: string) => blockMinutes(ac.typeId, x, y);
    // A wave out of Lisbon still timed before the move that brings the aircraft there (it waits at its gate for it).
    addFlight(g, { no: 'W1', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'FAO', std: t0 + 4 * 60, sta: t0 + 4 * 60 + b('LIS', 'FAO'), pax: 150 });
    addFlight(g, { no: 'W2', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'FAO', to: 'LIS', std: t0 + 6 * 60, sta: t0 + 6 * 60 + b('FAO', 'LIS'), pax: 150 });
    const move = addFlight(g, { no: 'P1', aircraftId: ac.id, contractId: null, kind: 'positioning', from: 'OPO', to: 'LIS', std: t0 + 7 * 60, sta: t0 + 7 * 60 + b('OPO', 'LIS') });
    const std0 = move.std;
    settleOverlaps(g, ac);
    expect(move.std).toBe(std0);
  });
});

describe('v0.30.1 a hold at the gate pushes the legs it now overlaps (seed 2 CS-TIH, seed 3 CS-TBL)', () => {
  it('the empty leg home after a sub-chartered return moves behind the held inbound; the held leg keeps its schedule', () => {
    calm();
    const g = newGame(3);
    const ac = owned(g);
    ac.at = 'BCN';
    const t0 = Math.floor(g.now / DAY) * DAY + 2 * DAY;
    const b = (x: string, y: string) => blockMinutes(ac.typeId, x, y);
    const turn = typeOf(ac.typeId).turnMin;
    const out = addFlight(g, { no: 'VY1120', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'BCN', to: 'FNC', std: t0 + 5 * 60, sta: t0 + 5 * 60 + b('BCN', 'FNC'), pax: 150 });
    const home = addFlight(g, { no: 'AWL221', aircraftId: ac.id, contractId: null, kind: 'positioning', from: 'FNC', to: 'BCN', std: out.sta + turn, sta: out.sta + turn + b('FNC', 'BCN') });
    const next = addFlight(g, { no: 'VY1002', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'BCN', to: 'DJE', std: home.sta + 3 * 60, sta: home.sta + 3 * 60 + b('BCN', 'DJE'), pax: 150 });
    const nextStd = next.std;
    g.now = out.std;
    // Held for crew 30 min at a time: the hold stays a hold (std, sta kept), the empty leg follows its new arrival.
    holdFlight(g, out, 30);
    expect(out.std).toBe(t0 + 5 * 60);
    expect(out.delay).toBe(30);
    expect(home.std).toBe(out.sta + out.delay + turn);
    holdFlight(g, out, 30);
    expect(out.delay).toBe(60);
    expect(home.std).toBe(out.sta + out.delay + turn);
    // The leg after it still had room: untouched.
    expect(next.std).toBe(nextStd);
  });
});

describe('delays and ripple', () => {
  it('a player delay ripples to later legs with turn minima kept and moves a planned check behind them', async () => {
    calm();
    const { scheduleCheck } = await import('./maintenance');
    const g = newGame(4);
    const ac = owned(g);
    demoFlights(g, ['FAO', 'OPO'], 2);
    const legs = live(g, ac);
    const last = legs[legs.length - 1];
    const ck = scheduleCheck(g, ac.id, 'A', last.sta + 60, 'LIS');
    expect(ck.ok).toBe(true);
    const m = g.maintenance[ck.ok ? ck.data!.maintId : ''];
    const std0 = legs.map((f) => f.std);
    const r = delayFlight(g, legs[0].id, 10 * 60, 'VIP hold');
    expect(r.ok).toBe(true);
    expect(legs[0].std).toBe(std0[0] + 600);
    expect(legs[0].schedStd).toBe(std0[0]);
    expect(legs.every((f) => f.status === 'scheduled')).toBe(true);
    expect(legs[1].std).toBeGreaterThan(std0[1]);
    expectTurnMinima(g, ac);
    expect(m.start).toBeGreaterThanOrEqual(last.sta);
    expect(m.end - m.start).toBe(typeOf(ac.typeId).aCheckHours * 60);
  });

  it('v0.9 round 5: a delay rippled over legs the chain cannot follow leaves no two legs of the aircraft overlapping, and every duty in time order', () => {
    calm();
    const g = newGame(4);
    const ac = owned(g);
    // A shuttle today and another programme's legs tomorrow from a different station (the aircraft positions between them).
    const t = g.now + DAY;
    sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60], ['LIS', 'FAO', t + 6 * 60], ['FAO', 'LIS', t + 9 * 60]]).id, ac);
    sign(g, legsOffer(g, [['LIS', 'OPO', t + DAY + 2 * 60], ['OPO', 'LIS', t + DAY + 5 * 60]]).id, ac);
    const legs = live(g, ac);
    expect(legs.length).toBeGreaterThanOrEqual(6);
    // The shuttle's first leg waits 26 h for crew: it now departs after tomorrow's legs would have.
    delayChain(g, legs[0], legs[0].std + 26 * 60, 'Waiting for a legal crew', true, true);
    const after = live(g, ac).sort((a, b) => a.std - b.std);
    for (let i = 1; i < after.length; i++) expect(after[i].std, `${after[i - 1].no} → ${after[i].no}`).toBeGreaterThanOrEqual(after[i - 1].sta);
    for (const d of Object.values(g.duties)) {
      const fl = d.flightIds.map((id) => g.flights[id]).filter((f) => f && f.status === 'scheduled');
      for (let i = 1; i < fl.length; i++) expect(fl[i].std, d.id).toBeGreaterThanOrEqual(fl[i - 1].std);
      if (fl.length) expect(d.report, d.id).toBeLessThanOrEqual(fl[0].std);
    }
  });

  it('rejects delays on flights that left or are out of range', () => {
    calm();
    const g = newGame(4);
    const ac = owned(g);
    demoFlights(g, ['FAO'], 1);
    const [out] = live(g, ac);
    expect(delayFlight(g, out.id, 2, 'x').ok).toBe(false);
    expect(delayFlight(g, out.id, 25 * 60, 'x').ok).toBe(false);
    expect(delayFlight(g, 'nope', 30, 'x').ok).toBe(false);
    run(g, out.std + 5);
    expect(delayFlight(g, out.id, 30, 'x').ok).toBe(false);
  });

  it('random delays move on-time stats; a charter leg more than 3 h late costs perDelay', () => {
    calm({ delayChance: 1 });
    const g = newGame(5);
    const ac = owned(g);
    const t = g.now + 2 * DAY;
    const c = sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60]]).id, ac);
    const [a, b] = live(g, ac).filter(isRev);
    // Every departure rolls one operational delay (≤ 3 h), once.
    run(g, a.std + 1);
    expect(a.delayReason).toBeTruthy();
    expect(a.std - a.schedStd!).toBeGreaterThanOrEqual(5);
    expect(a.std - a.schedStd!).toBeLessThanOrEqual(BAL.delayCap);
    calm();
    // The player then holds the return 4 h (our reason): it leaves over 3 h late and the client is compensated.
    const pen0 = line(g, 'penalties');
    expect(delayFlight(g, b.id, 4 * 60, 'Held by operations').ok).toBe(true);
    run(g, b.sta + 60);
    expect(a.status).toBe('done');
    expect(b.status).toBe('done');
    expect(g.stats.legs).toBe(2);
    expect(g.stats.delayed).toBeGreaterThanOrEqual(1);
    expect(g.stats.onTime + g.stats.delayed).toBe(2);
    expect(line(g, 'penalties')).toBe(pen0 - c.penalties.perDelay);
  });

  it('v0.12.1 a delay that is not ours costs nothing on arrival; ours over 3 h costs perDelay', () => {
    calm();
    const fly = (why: string, min: number) => {
      const g = newGame(5);
      const ac = owned(g);
      const t = g.now + 2 * DAY;
      const c = sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60]]).id, ac);
      const [a] = live(g, ac).filter(isRev);
      const pen0 = line(g, 'penalties');
      const rel0 = g.clients[c.clientId].relation;
      expect(delayFlight(g, a.id, min, why).ok).toBe(true);
      run(g, a.sta + 30);
      expect(a.status).toBe('done');
      return { pen: line(g, 'penalties') - pen0, rel: g.clients[c.clientId].relation - rel0, c };
    };
    // A world wait of 400 min: the client is not compensated and the relation does not move.
    const w = fly('Waiting: Lisbon closed', 400);
    expect(w.pen).toBe(0);
    expect(w.rel).toBe(0);
    // 200 min for late ground handling (ours): perDelay and the relation hit.
    const o = fly('Late ground handling', 200);
    expect(o.pen).toBe(-o.c.penalties.perDelay);
    expect(o.rel).toBeLessThan(0);
  });

  it('v0.12.1 a Trusted client forgives a delay of ours of 15 min to 3 h (A17); over 3 h it always costs', () => {
    calm();
    const fly = (min: number) => {
      const g = newGame(5);
      const ac = owned(g);
      const t = g.now + 2 * DAY;
      const c = sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60]]).id, ac);
      const cl = g.clients[c.clientId];
      Object.assign(cl, { relation: 70, jobs: 6, level: 'partner' });
      const [a] = live(g, ac).filter(isRev);
      const pen0 = line(g, 'penalties');
      const rel0 = cl.relation;
      expect(delayFlight(g, a.id, min, 'Late ground handling').ok).toBe(true);
      run(g, a.sta + 30);
      return { a, pen: line(g, 'penalties') - pen0, rel: cl.relation - rel0, c, g, forgiven: g.messages.some((m) => /let it go/.test(m.title)) };
    };
    const big = fly(22 * 60);
    expect(big.forgiven).toBe(false);
    expect(big.pen).toBe(-big.c.penalties.perDelay);
    expect(big.rel).toBeLessThan(0);
    const small = fly(120);
    expect(small.forgiven).toBe(true);
    expect(small.pen).toBe(0);
    expect(small.a.excused).toBeGreaterThanOrEqual(115);
    expect(small.rel).toBeGreaterThanOrEqual(0);
    // v0.12.1 (review) on a charter it counts as on time for the job (else the perk changed nothing there).
    expect(small.a.forgiven).toBe(true);
    expect(small.c.legsFlown).toBe(1);
    expect(small.c.legsOnTime).toBe(1);
    expect(big.c.legsOnTime ?? 0).toBe(0);
  });

  it('v0.12.1 the delay-penalty chime only where the contract charges (A8): not for a world wait or 90 min', () => {
    calm();
    const g = newGame(5);
    const ac = owned(g);
    const t = g.now + 2 * DAY;
    sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60], ['LIS', 'OPO', t + DAY], ['OPO', 'LIS', t + DAY + 3 * 60]]).id, ac);
    const [a, , b] = live(g, ac).filter(isRev);
    takeCues();
    delayChain(g, a, a.std + 90, 'Late ground handling');
    expect(takeCues()).not.toContain('delayPenalty');
    delayChain(g, a, a.std + 400, 'Waiting: Lisbon closed');
    expect(takeCues()).not.toContain('delayPenalty');
    delayChain(g, b, b.std + 200, 'Late ground handling');
    expect(takeCues()).toContain('delayPenalty');
  });

  it('v0.12.1 a closure at the destination is read at the landing (A10); a wait that is not ours is excused', () => {
    calm();
    const g = newGame(5);
    const ac = owned(g);
    const t = g.now + 3 * DAY;
    sign(g, legsOffer(g, [['LIS', 'HAM', t], ['HAM', 'LIS', t + 5 * 60]]).id, ac);
    const [a, b] = live(g, ac).filter(isRev);
    // Hamburg closed until 90 minutes after LIS–HAM leaves: it lands after the reopening.
    const e = startEvent(g, { ...TPL_BY_ID.airspaceIraq, id: 'hamClosed', kind: 'strike', at: 'HAM', country: 'DE', zoneId: undefined, closeP: 0, airportDays: [1, 1], title: 'Strike closes Hamburg', body: '' });
    e.airportClosedUntil = a.std + 90;
    e.end = Math.max(e.end, a.std + 2 * DAY);
    for (const f of [a, b]) {
      delete f.closedBy;
      f.status = 'scheduled';
    }
    const std0 = a.std;
    expect(a.block).toBeGreaterThan(120);
    expect(closedWait(g, a.id)).toBe(false);
    expect(a.std).toBe(std0);
    // Landing inside the closure: held to the reopening + 3 h, the wait and its knock-on excused.
    e.airportClosedUntil = a.std + a.block + 60;
    expect(closedWait(g, a.id)).toBe(true);
    expect(a.std).toBeGreaterThan(std0);
    expect(a.excused ?? 0).toBeGreaterThanOrEqual(a.std - std0 - 1);
    if (b.std > (b.schedStd ?? b.std)) expect(b.excused ?? 0).toBeGreaterThan(0);
  });

  it('v0.12.1 latePenalty: not ours costs 0; charter over 3 h perDelay; VIP over 30 min × 3 and −3; excused minutes come off', () => {
    calm();
    const g = newGame(5);
    const ac = owned(g);
    const t = g.now + 2 * DAY;
    const c = sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60]]).id, ac);
    const [a] = live(g, ac).filter(isRev);
    const at = (min: number, why: string, extra: Partial<Flight> = {}): Flight => ({ ...a, schedStd: a.std, atd: a.std + min, delayReason: why, ...extra });
    expect(c.product.kind).toBe('charter');
    for (const why of ['Waiting: Hurricane Melissa', 'ATC slot', 'Weather at FAO']) expect(latePenalty(c, at(400, why))).toEqual({ money: 0, relation: 0, ours: false });
    expect(latePenalty(c, at(200, 'Late ground handling'))).toEqual({ money: c.penalties.perDelay, relation: BAL.v08.rel.lateLeg, ours: true });
    expect(latePenalty(c, at(170, 'Late ground handling')).money).toBe(0);
    const vip: Contract = { ...c, requirements: { ...c.requirements, standards: 'vip' } };
    expect(latePenalty(vip, at(60, 'Late inbound aircraft'))).toEqual({ money: 3 * c.penalties.perDelay, relation: -3, ours: true });
    // A day of it was a world wait (excused), the last 60 min ours: under the threshold.
    const f = at(1440 + 60, 'Late inbound aircraft', { excused: 1440 });
    expect(delayOf(f)).toBe(1500);
    expect(excusedLate(f)).toBe(60);
    expect(latePenalty(c, f).money).toBe(0);
    expect(onTimeLeg(at(15, 'x'))).toBe(true);
    expect(onTimeLeg(at(16, 'x'))).toBe(false);
    expect(isOurDelay(at(10, 'Closed: ash'))).toBe(false);
    // A wet lease pays no delay compensation (the relation still counts).
    const wet = { ...c, product: { kind: 'wet' } } as unknown as Contract;
    expect(latePenalty(wet, at(200, 'Late ground handling'))).toEqual({ money: 0, relation: BAL.v08.rel.lateLeg, ours: true });
  });

  it('reliability follows on-time performance', () => {
    calm();
    const g = newGame(5);
    const ac = owned(g);
    const t = g.now + DAY;
    sign(g, legsOffer(g, [['LIS', 'FAO', t], ['FAO', 'LIS', t + 3 * 60]]).id, ac);
    const r0 = g.company.reputation.reliable;
    run(g, t + 8 * 60);
    expect(g.stats.onTime).toBe(2);
    expect(g.company.reputation.reliable).toBeGreaterThan(r0);
  });
});

describe('schedule recovery', () => {
  it('drops the one wave that would leave over the cap and keeps the next on time', () => {
    calm();
    // v0.7: seed moved (the market's own RNG stream shifted the main sequence; 30 now builds a 2-wave day).
    const { g, ac, outs } = onBase(31);
    const [w1, w2] = outs();
    const back1 = unitOf(g, ac, w1)[1];
    expect(back1).toMatchObject({ from: w1.to, to: 'HAM' });
    const std2 = w2.std;
    delayChain(g, w1, w1.std + BAL.holdMax + 60, 'Test hold');
    expect(w1.status).toBe('cancelled');
    expect(back1.status).toBe('cancelled');
    expect(w1.delayReason).toBe('Recovery: Test hold');
    expect(w2).toMatchObject({ status: 'scheduled', std: std2 });
    expect(g.messages[0].title).toMatch(/2 legs cancelled/);
  });

  it('a shorter hold moves the wave and only pushes the next one as far as the turn needs', () => {
    calm();
    const { g, ac, outs } = onBase(31);
    const [w1, w2] = outs();
    const std2 = w2.std;
    const n = delayChain(g, w1, w1.std + 3 * 60, 'Test hold');
    expect(w1.status).toBe('scheduled');
    expect(n).toBeGreaterThanOrEqual(1);
    expect(w2.status).toBe('scheduled');
    expect(w2.std).toBeGreaterThanOrEqual(std2);
    expect(w2.std - std2).toBeLessThan(3 * 60);
    expectTurnMinima(g, ac);
  });

  it("away from the station a wave's return waits (the aircraft must come home); the waves after it are dropped", () => {
    calm();
    const { g, ac, outs } = onBase(32);
    const [w1] = outs();
    const back1 = unitOf(g, ac, w1)[1];
    run(g, w1.std + w1.block + 30);
    expect(ac.at).toBe(w1.to);
    const later = outs().filter((f) => f.std < g.now + 12 * 60);
    delayChain(g, back1, g.now + 10 * 60, 'Waiting for a rescue crew');
    expect(back1.status).toBe('scheduled');
    expect(back1.std).toBeGreaterThanOrEqual(g.now + 10 * 60);
    for (const f of later) expect(f.status).toBe('cancelled');
    expectTurnMinima(g, ac);
  });

  it('a player-held leg is never dropped by later recovery for the lateness the player accepted', () => {
    calm();
    const { g, outs } = onBase(31);
    const [w1] = outs();
    expect(delayFlight(g, w1.id, BAL.holdMax + 60, 'VIP').ok).toBe(true);
    expect(w1.status).toBe('scheduled');
    delayChain(g, w1, w1.std + 20, 'ATC slot');
    expect(w1.status).toBe('scheduled');
  });
});

// ---------- AOG ----------

describe('v0.12.1 recovery across a break in the chain (A6)', () => {
  it('the legs the aircraft can no longer reach are dropped at the decision, not at the gate', () => {
    calm();
    const g = newGame(4);
    const ac = owned(g);
    const t0 = Math.floor(g.now / DAY) * DAY + 2 * DAY;
    const b = (x: string, y: string) => blockMinutes(ac.typeId, x, y);
    ac.at = 'AYT';
    const l1 = addFlight(g, { no: 'R1', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'AYT', to: 'AMS', std: t0 + 120, sta: t0 + 120 + b('AYT', 'AMS'), pax: 150 });
    const l2 = addFlight(g, { no: 'R2', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'FAO', std: t0 + 20 * 60, sta: t0 + 20 * 60 + b('LIS', 'FAO'), pax: 150 });
    const plan = planHold(g, ac, 'AYT', t0 + 72 * 60);
    const touched = [...plan.cancels, ...plan.moves.map((m) => m.f)];
    expect(touched).toContain(l1);
    // R2 leaves Lisbon long before the aircraft could get there from Antalya: it is in the plan (dropped or moved).
    expect(touched).toContain(l2);
    const m2 = plan.moves.find((m) => m.f === l2);
    if (m2) expect(m2.std).toBeGreaterThanOrEqual(t0 + 72 * 60 + b('AMS', 'LIS'));
  });

  it('a leg out of the maintenance airport is not swallowed by unplanned work: relink plans nothing beside it', () => {
    calm();
    const g = newGame(4);
    const ac = owned(g);
    const t0 = Math.floor(g.now / DAY) * DAY + 2 * DAY;
    const b = (x: string, y: string) => blockMinutes(ac.typeId, x, y);
    addFlight(g, { no: 'E1', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'OPO', std: t0 + 8 * 60 + 20, sta: t0 + 8 * 60 + 20 + b('LIS', 'OPO'), pax: 150 });
    addFlight(g, { no: 'E2', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'OPO', to: 'LIS', std: t0 + 12 * 60 + 25, sta: t0 + 12 * 60 + 25 + b('OPO', 'LIS'), pax: 150 });
    relinkPositioning(g, ac.id);
    g.now = t0 + 7 * 60 + 43;
    g.maintenance.mxt = { id: 'mxt', aircraftId: ac.id, kind: 'line', at: 'LIS', start: g.now, end: g.now + 4 * 60, cost: 0, status: 'inWork', planned: false, cause: 'Ramp inspection', ev: 0 };
    expect(relinkPositioning(g, ac.id)).toEqual([]);
  });
});

describe('AOG', () => {
  it('pauses, posts the 5-option decision, holds departures until resolved; maint.end restores the aircraft', () => {
    calm({ aogBase: 10 });
    const g = newGame(6);
    const ac = owned(g);
    demoFlights(g, ['FAO'], 1);
    removeFlights(g, live(g, leased(g)).map((f) => f.id));
    const [out] = live(g, ac);
    const r = advanceTo(g, out.std + 10);
    expect(r.pause).toBe('aog');
    expect(ac.status).toBe('aog');
    const m = g.maintenance[ac.maintId!];
    expect(m).toMatchObject({ kind: 'AOG', status: 'inWork', at: 'LIS' });
    // v0.25 each fault has its own repair time (AOG_FAULTS).
    const fault = AOG_FAULTS.find((x) => x.cause === m.cause)!;
    expect(m.end - m.start).toBeGreaterThanOrEqual(fault.hours[0] * 60);
    expect(m.cost).toBeGreaterThanOrEqual(fault.cost[0]);
    expect(m.cost).toBeLessThanOrEqual(fault.cost[1]);
    // APU and bleed faults are MEL items (a delay), never an AOG.
    expect(AOG_FAULTS.some((x) => /APU|bleed/i.test(x.cause))).toBe(false);
    expect(g.stats.aogs).toBe(1);
    const d = g.decisions.find((x) => x.kind === 'aog')!;
    expect(d.options.map((o) => o.id)).toEqual(['courier', 'team', 'swap', 'subcharter', 'cancel']);
    calm();
    // Departures stay blocked while the decision is open.
    for (let t = g.now + 30; t < d.expires - 5; t += 30) {
      advanceTo(g, t, new Set());
      expect(out.status).toBe('scheduled');
      expect(out.atd).toBeUndefined();
    }
    const deferred = ac.maint.deferred;
    const maint0 = line(g, 'maintenance');
    expect(resolveDecision(g, d.id, 'courier').ok).toBe(true);
    expect(out.std).toBeGreaterThanOrEqual(m.end);
    expectTurnMinima(g, ac);
    skip(g, m.end);
    expect(m.status).toBe('done');
    expect(ac).toMatchObject({ status: 'available', maintId: null });
    expect(ac.maint.deferred).toBeCloseTo(deferred * 0.7, 9);
    expect(line(g, 'maintenance')).toBe(maint0 - m.cost);
    // Back in service, the leg is no longer held for the aircraft: it leaves, or (when the crew that reported
    // before the AOG is now out of hours) waits for crew re-rostering (B2).
    skip(g, out.std + 1);
    // (v0.7: or held a few minutes at the gate while a re-rostered crew boards.)
    expect(out.status === 'enroute' || out.status === 'done' || out.delayReason === 'Waiting for crew' || (!!out.crewHeld && out.delay > 0 && out.delay <= 30), `${out.status} ${out.delayReason} ${out.delay} ${out.crewHeld}`).toBe(true);
  });

  // v0.25.1 calibrated down (balance.ts aogBase): an overnight-or-longer AOG is well under once a year for a decent operator.
  it('the AOG chance is one roll per departure at well under one a year for the startup fleet', () => {
    const g = newGame(7);
    // ~120 departures a month on a season base (DESIGN §5.6), deferred defects mid-interval.
    for (const ac of Object.values(g.fleet)) {
      const perYear = aogChance(g, { ...ac, maint: { ...ac.maint, deferred: 0.15 } }, g.company.homeBase) * 120 * 12;
      expect(perYear).toBeGreaterThan(0.15);
      expect(perYear).toBeLessThan(1);
    }
    const ac = owned(g);
    // Outstations without our engineers are riskier; deferred defects raise it.
    expect(aogChance(g, ac, 'TFS')).toBeCloseTo(aogChance(g, ac, 'LIS') * BAL.aogOutstation, 12);
    expect(aogChance(g, { ...ac, maint: { ...ac.maint, deferred: 0.5 } }, 'LIS')).toBeGreaterThan(aogChance(g, { ...ac, maint: { ...ac.maint, deferred: 0.1 } }, 'LIS'));
  });

  it('technical delays never become an AOG', () => {
    calm({ techDelayChance: 1 });
    const g = newGame(8);
    const ac = owned(g);
    demoFlights(g, ['FAO'], 1);
    const [out] = live(g, ac);
    run(g, out.std + 1);
    expect(out.delayReason).toMatch(/^Technical/);
    expect(ac.status).not.toBe('aog');
    skip(g, out.std + 6 * 60);
    expect(out.status).not.toBe('scheduled');
    expect(g.stats.aogs ?? 0).toBe(0);
  });

  it('an AOG hold ripples a wave\'s return past a stale positioning leg the planner left between its legs (v0.7.1 fix 2)', () => {
    calm();
    const g = newGame(34);
    const ac = owned(g);
    removeFlights(g, live(g, ac).map((f) => f.id));
    ac.at = 'FLR';
    const turn = typeOf(ac.typeId).turnMin;
    const t0 = g.now + 3 * 60;
    const b = (a: string, c: string) => blockMinutes(ac.typeId, a, c);
    const inbound = addFlight(g, { no: 'AT842', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'FLR', to: 'CMN', std: t0, sta: t0 + b('FLR', 'CMN'), pax: 150 });
    const out = addFlight(g, { no: 'AT1102', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'CMN', to: 'VCE', std: t0 + 14 * 60, sta: t0 + 14 * 60 + b('CMN', 'VCE'), pax: 150 });
    // The planner's soft leg against the AOG's maintenance node: FLR→CMN, departing between the wave's two legs.
    const stale = addFlight(g, { no: 'AWL129', aircraftId: ac.id, contractId: null, kind: 'positioning', from: 'FLR', to: 'CMN', std: t0 + 14 * 60 + 20, sta: t0 + 14 * 60 + 20 + b('FLR', 'CMN') });
    const back = addFlight(g, { no: 'AT1103', aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'VCE', to: 'CMN', std: t0 + 18 * 60, sta: t0 + 18 * 60 + b('VCE', 'CMN'), pax: 150 });
    const plan = planHold(g, ac, 'FLR', t0 + 14 * 60);
    const moved = new Map(plan.moves.map((m) => [m.f.id, m.std]));
    expect(moved.get(inbound.id)).toBe(t0 + 14 * 60);
    const outStd = moved.get(out.id)!;
    expect(outStd).toBeGreaterThanOrEqual(t0 + 14 * 60 + b('FLR', 'CMN') + turn);
    // The return leg follows its outbound (it used to stay at its old time, reversing the chain).
    expect(moved.get(back.id)).toBeGreaterThanOrEqual(outStd + b('CMN', 'VCE') + turn);
    expect(plan.moves.some((m) => m.f.id === stale.id)).toBe(false);
    expect(plan.cancels).toEqual([]);
  });

  it('waiting for the part keeps the legs within the fix window and drops base waves over the cap', () => {
    calm();
    const { g, ac, outs } = onBase(33);
    const [w1] = outs();
    const plan = planHold(g, ac, 'HAM', g.now + 20 * 60);
    expect(plan.cancels).toContain(w1);
    for (const { f, std } of plan.moves) expect(std).toBeGreaterThanOrEqual(Math.max(f.std, g.now));
  });
});

// ---------- cancellations and sub-charter ----------

describe('cancellations and sub-charter', () => {
  it('cancelLegs compensates per revenue leg, costs relation −2 a leg and reliability, removes empty legs', () => {
    calm();
    const g = newGame(9);
    const ac = leased(g);
    const c = sign(g, hamBase(g, g.now + 3 * DAY, 30, 2).id, ac);
    const pos = live(g, ac).find((f) => f.kind === 'positioning')!;
    const legs = live(g, ac).filter(isRev).slice(0, 2);
    const client = g.clients[c.clientId];
    const rel0 = client.relation;
    const rep0 = g.company.reputation.reliable;
    const pen0 = line(g, 'penalties');
    const pen = cancelLegs(g, [pos, ...legs], 'Test', 1);
    expect(pen).toBe(2 * c.penalties.perCancelledLeg);
    expect(line(g, 'penalties')).toBe(pen0 - pen);
    // v0.8: −3 a leg we cancel (§1.3).
    expect(client.relation).toBe(rel0 + 2 * BAL.v08.rel.cancelLeg);
    expect(g.stats.cancelled).toBe(2);
    expect(g.company.reputation.reliable).toBeLessThan(rep0 - 2);
    expect(legs.every((f) => f.status === 'cancelled' && f.delayReason === 'Test')).toBe(true);
    expect(g.flights[pos.id]).toBeUndefined();
  });

  it('agreed drops (notice) cost nothing here', () => {
    calm();
    const g = newGame(9);
    const ac = leased(g);
    const c = sign(g, hamBase(g, g.now + 3 * DAY, 30, 2).id, ac);
    const legs = live(g, ac).filter(isRev).slice(0, 2);
    const rel0 = g.clients[c.clientId].relation;
    expect(cancelLegs(g, legs, 'A-check', 0, true)).toBe(0);
    expect(g.clients[c.clientId].relation).toBe(rel0);
    expect(g.stats.cancelled).toBe(0);
  });

  it('sub-chartered legs keep their contract and billing, leave our aircraft and post the cost', () => {
    calm();
    const g = newGame(10);
    const ac = owned(g);
    const c = sign(g, hamBase(g, g.now + 2 * DAY, 30, 2).id, ac);
    const legs = live(g, ac).filter(isRev).slice(0, 2);
    const rival = pickRival(g, ac.typeId);
    const cost = subcharterCost(g, legs, 1.5);
    expect(cost).toBeGreaterThan(0);
    const sub0 = line(g, 'subcharter');
    expect(subcharterLegs(g, legs, rival, cost)).toBe(2);
    expect(line(g, 'subcharter')).toBe(sub0 - cost);
    for (const f of legs) expect(f).toMatchObject({ aircraftId: null, operatedBy: rival, contractId: c.id, status: 'scheduled' });
    skip(g, legs[1].sta + 60);
    for (const f of legs) expect(f.status).toBe('done');
    const use = c.use[monthKey(legs[0].std)];
    expect(use.blockMin).toBeGreaterThanOrEqual(legs[0].block + legs[1].block);
    expect(g.stats.subchartered).toBe(2);
  });
});

// ---------- housekeeping and determinism ----------

describe('pruning', () => {
  it('drops done flights a week after on-blocks, not before', () => {
    calm();
    const g = newGame(12);
    const ac = owned(g);
    demoFlights(g, ['FAO'], 1);
    const ids = live(g, ac).map((f) => f.id);
    const lastOn = Math.max(...ids.map((id) => g.flights[id].sta));
    skip(g, lastOn + 6 * DAY);
    expect(ids.every((id) => g.flights[id]?.status === 'done')).toBe(true);
    skip(g, lastOn + 9 * DAY);
    // v0.12.1 (review) all but the aircraft's last leg flown (it says how the aircraft got where it stands).
    const left = ids.filter((id) => g.flights[id]);
    expect(left.length).toBe(1);
    expect(g.flights[left[0]].sta).toBe(lastOn);
    pruneFlights(g);
  });
});

describe('determinism', () => {
  async function play(seed: number): Promise<string> {
    const g = newGame(seed);
    sign(g, hamBase(g, g.now + 3 * DAY, 60, 3).id, owned(g));
    demoFlights(g, ['FAO', 'OPO'], 2);
    const end = g.now + 90 * DAY;
    while (g.now < end && !g.gameOver) {
      advanceTo(g, Math.min(end, g.now + DAY), new Set(['decision', 'aog']));
      for (const d of [...g.decisions]) resolveDecision(g, d.id, d.defaultOption);
      await breathe();
    }
    const save = JSON.parse(serialize(g));
    delete save.meta.savedAt;
    return JSON.stringify(save);
  }

  it('90 days with the same seed and actions give identical saves', async () => {
    const a = await play(41);
    expect((await play(41)) === a).toBe(true);
    expect((await play(42)) === a).toBe(false);
  }, slowTimeout(60_000));
});
