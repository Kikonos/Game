// v0.8 invented world events (UPDATE-0.8.md §5, §14): zones and great circles, closures (held legs, reroutes, the
// airspace decision, force majeure), war-risk cover, the uninsurable decision, how often events come.

import { describe, expect, it } from 'vitest';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { TPL_BY_ID, WORLD_EVENT_TPLS } from '../../data/worldEvents';
import { ZONE_BY_ID } from '../../data/worldZones';
import { BAL } from '../core/balance';
import { takeCues } from '../core/cues';
import { DAY, fmtDay } from '../core/time';
import type { GameState } from '../core/types';
import { acceptOffer } from '../contracts';
import { feasibility } from '../contracts/feasibility';
import { warRiskCost } from '../contracts/missionChecks';
import { hamBase, leased, legsOffer, newGame, owned } from '../contracts/testkit';
import { resolveDecision } from './events';
import { advanceTo } from '../sim';
import { sweepOffersForClosure } from '../contracts/offers';
import { cancelForceMajeure, closedAirport, closedAtDeparture, resolveAirspace, resolveUninsurable, closureHits, crosses, dailyWorld, flightZone, isLive, onWorldEnd, payWarRisk, permitOf, setClosureOfferHook, startEvent, warRiskAt, worldEvent, worldEventPins, worldEvents, worldZones } from './world';
import { flightsOf } from '../core/entities';
import { blockMinutes, typeOf } from '../core/perf';

const iraq = ZONE_BY_ID.iraq;

/** A signed trip of these legs on this aircraft (ETOPS held so routing never blocks it); its revenue flights. */
function trip(g: GameState, acId: string, legs: [string, string, number][]) {
  if (!g.company.approvals.includes('etops120')) g.company.approvals.push('etops120');
  const o = legsOffer(g, legs, 150);
  const r = acceptOffer(g, o.id, [acId]);
  if (!r.ok) throw new Error(r.error);
  const c = g.contracts[r.data!.contractId];
  return { c, fl: Object.values(g.flights).filter((f) => f.contractId === c.id && f.kind === 'revenue').sort((a, b) => a.std - b.std) };
}

describe('zones (§5.1)', () => {
  it('great circles: LIS–DXB crosses Iraq, LIS–JFK does not; IST–DXB does', () => {
    expect(crosses(iraq, 'LIS', 'DXB')).toBe(true);
    expect(crosses(iraq, 'LIS', 'JFK')).toBe(false);
    expect(crosses(iraq, 'IST', 'DXB')).toBe(true);
    expect(crosses(iraq, 'LIS', 'FAO')).toBe(false);
  });
});

describe('closures (§5.4)', () => {
  it('holds legs into the zone, reroutes overflights once by the detour, asks Wait or Cancel; Wait retimes to the reopening + 3 h', () => {
    const g = newGame(31);
    const t = g.now + 3 * DAY;
    const over = trip(g, owned(g).id, [['IST', 'DXB', t], ['DXB', 'IST', t + 6 * 60]]);
    const into = trip(g, leased(g).id, [['AMM', 'BGW', t + DAY], ['BGW', 'AMM', t + DAY + 3 * 60]]);
    const sta0 = over.fl[0].sta;
    const e = startEvent(g, { ...TPL_BY_ID.airspaceIraq, closeP: 1 });
    expect(e.closed).toBe(true);
    // Overflight: +detour once (a second pass changes nothing).
    expect(over.fl[0].detour).toBe(iraq.detourMin);
    expect(over.fl[0].sta).toBe(sta0 + iraq.detourMin);
    dailyWorld(g);
    expect(over.fl[0].sta).toBe(sta0 + iraq.detourMin);
    expect(flightZone(g, over.fl[0].id)?.effect).toBe('detour');
    // Held: both legs touch Baghdad.
    for (const f of into.fl) expect(f.closedBy).toBe(e.id);
    expect(flightZone(g, into.fl[0].id)?.effect).toBe('held');
    const d = g.decisions.find((x) => x.kind === 'airspace');
    expect(d).toBeDefined();
    expect(d!.defaultOption).toBe('wait');
    const rel0 = g.clients[into.c.clientId].relation;
    const r = resolveDecision(g, d!.id, 'wait');
    expect(r.ok).toBe(true);
    expect(into.fl[0].std).toBe(e.end + 3 * 60);
    expect(into.fl[1].std).toBeGreaterThan(into.fl[0].std);
    expect(g.clients[into.c.clientId].relation).toBe(rel0);
    // A leg of the same programme caught later follows that answer: no second question. v0.12.1 once Wait has moved
    // the legs past the reopening they are no longer held (the label and the card's count follow the closure).
    delete into.fl[1].closedBy;
    dailyWorld(g);
    expect(g.decisions.some((x) => x.kind === 'airspace' && x.data?.contractId === into.c.id)).toBe(false);
    expect(into.fl[1].closedBy).toBeUndefined();
    // Views for the UI and map.
    expect(worldEvent(g, e.id)?.active).toBe(true);
    expect(worldEvents(g, { active: true }).map((x) => x.id)).toContain(e.id);
    expect(worldZones(g).some((z) => z.eventId === e.id && z.style === 'closed')).toBe(true);
    expect(worldZones(g)).toBe(worldZones(g));
    expect(worldEventPins(g).some((p) => p.eventId === e.id)).toBe(true);
  });

  it('v0.12.1 the closure-offers hook runs when a closure starts and when it is extended, not for an open event', () => {
    const seen: string[] = [];
    setClosureOfferHook((_g, e) => seen.push(e.id));
    try {
      const g0 = newGame(1);
      const open = startEvent(g0, { ...TPL_BY_ID.airspaceIraq, closeP: 0, airportDays: undefined });
      expect(open.closed).toBeUndefined();
      expect(seen).toEqual([]);
      for (let seed = 1; seed < 40; seed++) {
        seen.length = 0;
        const g = newGame(seed);
        const e = startEvent(g, { ...TPL_BY_ID.airspaceIraq, closeP: 1 });
        expect(seen).toEqual([e.id]);
        g.now = e.end;
        onWorldEnd(g, { t: g.now, seq: 0, type: 'world.end', id: e.id, v: e.ev ?? 0 });
        if (!e.extended) continue;
        expect(seen).toEqual([e.id, e.id]);
        return;
      }
      throw new Error('no extension in 40 seeds');
    } finally {
      setClosureOfferHook(sweepOffersForClosure);
    }
  });

  it('an extension re-retimes the waiting legs to the new reopening', () => {
    for (let seed = 1; seed < 40; seed++) {
      const g = newGame(seed);
      const t = g.now + 2 * DAY;
      const into = trip(g, leased(g).id, [['AMM', 'BGW', t], ['BGW', 'AMM', t + 3 * 60]]);
      const e = startEvent(g, { ...TPL_BY_ID.airspaceIraq, closeP: 1 });
      const d = g.decisions.find((x) => x.kind === 'airspace')!;
      resolveDecision(g, d.id, 'wait');
      g.now = e.end;
      takeCues();
      onWorldEnd(g, { t: g.now, seq: 0, type: 'world.end', id: e.id, v: e.ev ?? 0 });
      if (!e.extended) {
        expect(e.done).toBe(true);
        continue;
      }
      expect(isLive(g, e)).toBe(true);
      expect(into.fl[0].std).toBe(e.end + 3 * 60);
      // v0.9 round 4 (§S): our waiting legs moving again is a world event touching our flights: the double, once.
      expect(takeCues().filter((c) => c === 'worldEventOurs')).toEqual(['worldEventOurs']);
      return;
    }
    throw new Error('no extension in 40 seeds (30 % each)');
  });

  it('Cancel is force majeure: no compensation, minutes off the month, no relation or reliability change', () => {
    const g = newGame(32);
    const t = g.now + 3 * DAY;
    const into = trip(g, leased(g).id, [['AMM', 'BGW', t], ['BGW', 'AMM', t + 3 * 60]]);
    startEvent(g, { ...TPL_BY_ID.airspaceIraq, closeP: 1 });
    const d = g.decisions.find((x) => x.kind === 'airspace')!;
    const rel0 = g.clients[into.c.clientId].relation;
    const rep0 = { ...g.company.reputation };
    const pen0 = g.finance.current.lines.penalties ?? 0;
    expect(resolveDecision(g, d.id, 'cancel').ok).toBe(true);
    for (const f of into.fl) expect(f.status).toBe('cancelled');
    expect(g.clients[into.c.clientId].relation).toBe(rel0);
    expect(g.company.reputation.reliable).toBe(rep0.reliable);
    expect(g.finance.current.lines.penalties ?? 0).toBe(pen0);
    expect(g.stats.v08?.legsFm).toBe(2);
  });

  it('a base programme just drops the closed waves (force majeure), with one message', () => {
    const g = newGame(3);
    const o = hamBase(g, g.now + 20 * DAY, 40);
    const r = acceptOffer(g, o.id, [owned(g).id]);
    expect(r.ok).toBe(true);
    const first = Object.values(g.flights).filter((f) => f.contractId === (r.ok ? r.data!.contractId : '') && f.kind === 'revenue').sort((a, b) => a.std - b.std)[0];
    g.now = first.std - 6 * 60;
    const m0 = g.messages.length;
    // A national strike closing Hamburg for a day or two (an invented airport closure at the base).
    const e = startEvent(g, { ...TPL_BY_ID.airspaceIraq, id: 'hamClosed', kind: 'strike', at: 'HAM', country: 'DE', zoneId: undefined, closeP: 0, airportDays: [2, 2], title: 'Strike closes Hamburg', body: '' });
    const dropped = Object.values(g.flights).filter((f) => f.closedBy === e.id && f.status === 'cancelled');
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.every((f) => f.std < (e.airportClosedUntil ?? 0))).toBe(true);
    expect(g.decisions.some((x) => x.kind === 'airspace')).toBe(false);
    expect(g.messages.slice(0, g.messages.length - m0).some((m) => /dropped: Strike closes Hamburg/.test(m.title))).toBe(true);
  });

  // v0.11 debug (found with the Operations update on, in the v0.8 save test): a leg first stopped by a closure at the
  // gate (here the closure begins after its crew reported) used to be held an hour at a time; once it was overdue every
  // hold retimed the aircraft's chain and re-rostered its crew, every hour for the whole closure (the game slowed to
  // seconds per day).
  it('a leg stopped at the gate by a long closure waits for the reopening in one move, not hourly holds', () => {
    const g = newGame(31);
    const t = g.now + 2 * DAY;
    const into = trip(g, leased(g).id, [['AMM', 'BGW', t], ['BGW', 'AMM', t + 3 * 60]]);
    const f = into.fl[0];
    advanceTo(g, f.std - 30, new Set());
    expect(f.status).toBe('scheduled');
    const ev0 = f.ev;
    const e = startEvent(g, { ...TPL_BY_ID.airspaceIraq, closeP: 1 });
    // The player leaves the Wait/Cancel question open: the departure check meets the closure first.
    advanceTo(g, g.now + 3 * DAY, new Set());
    expect(f.closedBy).toBe(e.id);
    expect(f.status).toBe('scheduled');
    expect(f.std + f.delay).toBeGreaterThanOrEqual(e.end + 3 * 60);
    // One move (and a re-plan or two around it), not one per hour of the three days.
    expect(f.ev - ev0).toBeLessThanOrEqual(4);
    // The wait is force majeure: a crew wait elsewhere in the meantime never drops the waiting legs as "over 24 h late".
    advanceTo(g, e.end + DAY, new Set());
    for (const x of into.fl) expect(x.status, x.no).not.toBe('cancelled');
  });
});

describe('v0.29 a waiting trip and the next job on its aircraft', () => {
  // Seed 2 bot (CS-TWQ, Niger coup): Wait put AWL145 LAD–NIM on top of the next job's legs on the same aircraft.
  it('the next job moves a turn behind the waiting legs (excused, no penalty); nothing overlaps', () => {
    const g = newGame(31);
    const ac = leased(g);
    const t = g.now + 2 * DAY;
    const into = trip(g, ac.id, [['AMM', 'BGW', t], ['BGW', 'AMM', t + 3 * 60]]);
    const e = startEvent(g, { ...TPL_BY_ID.airspaceIraq, closeP: 1, days: [4, 4] });
    const b = e.end + 4 * 60;
    const next = trip(g, ac.id, [['AMM', 'CAI', b], ['CAI', 'AMM', b + 4 * 60]]);
    const pen0 = g.finance.current.lines.penalties ?? 0;
    resolveDecision(g, g.decisions.find((x) => x.kind === 'airspace')!.id, 'wait');
    expect(into.fl[0].std).toBe(e.end + 3 * 60);
    const turn = typeOf(ac.typeId).turnMin;
    expect(next.fl[0].status).toBe('scheduled');
    expect(next.fl[0].std).toBeGreaterThanOrEqual(into.fl[1].sta + turn);
    expect(next.fl[0].excused).toBeGreaterThan(0);
    const legs = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled').sort((x, y) => x.std - y.std);
    for (let i = 1; i < legs.length; i++) expect(legs[i].std, legs[i].no).toBeGreaterThanOrEqual(legs[i - 1].sta);
    expect(g.finance.current.lines.penalties ?? 0).toBe(pen0);
  });
});

describe('war-risk cover (§5.4)', () => {
  it('costs per landing by level, widebody × 1.8; a wet client is re-billed', () => {
    expect(warRiskCost(1, false)).toBe(8_000);
    expect(warRiskCost(3, false)).toBe(45_000);
    expect(warRiskCost(2, true)).toBe(Math.round(20_000 * BAL.v08.world.warRisk.wideMult));
    const g = newGame(3);
    expect(warRiskAt(g, 'SAH')).toBe(3);
    expect(warRiskAt(g, 'LIS')).toBe(0);
    const o = hamBase(g, g.now + 20 * DAY, 40);
    const r = acceptOffer(g, o.id, [owned(g).id]);
    if (!r.ok) throw new Error(r.error);
    const f = Object.values(g.flights).find((x) => x.contractId === r.data!.contractId && x.kind === 'revenue')!;
    f.to = 'SAH';
    const ledger0 = g.finance.current.lines.warRisk ?? 0;
    const recv0 = g.finance.receivables.length;
    payWarRisk(g, f);
    expect((g.finance.current.lines.warRisk ?? 0) - ledger0).toBe(-45_000);
    expect(f.warRisk).toBe(45_000);
    expect(g.finance.receivables.length).toBe(recv0 + 1);
    expect(g.finance.receivables[g.finance.receivables.length - 1].amount).toBe(45_000);
  });
});

describe('uninsurable (§5.4)', () => {
  it('about 10 % of legs into level-3 war risk lose cover 24–48 h out: Wait moves them a day, Cancel is force majeure', () => {
    let asked = 0;
    let legs = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const g = newGame(seed);
      const t = g.now + 36 * 60;
      const { fl } = trip(g, owned(g).id, [['JED', 'ADE', t], ['ADE', 'JED', t + 4 * 60]]);
      legs++;
      dailyWorld(g);
      const d = g.decisions.find((x) => x.kind === 'uninsurable');
      if (!d) {
        expect(fl[0].uninsured).toBe('ok');
        continue;
      }
      asked++;
      expect(d.defaultOption).toBe('cancel');
      if (asked === 1) {
        const std = fl[0].std;
        expect(resolveDecision(g, d.id, 'wait').ok).toBe(true);
        expect(fl[0].std).toBe(std + DAY);
        expect(fl[0].uninsured).toBe('wait');
      } else {
        const rel0 = g.clients[g.contracts[fl[0].contractId!].clientId].relation;
        expect(resolveDecision(g, d.id, 'cancel').ok).toBe(true);
        expect(fl.every((f) => f.status === 'cancelled')).toBe(true);
        expect(g.clients[g.contracts[fl[0].contractId!].clientId].relation).toBe(rel0);
      }
    }
    expect(asked).toBeGreaterThanOrEqual(2);
    expect(asked / legs).toBeLessThan(0.25);
  });
});

describe('generation (§5.2)', () => {
  it('1.5–3 events a month over 3 years, never more than 3 live, never closing our home country', () => {
    for (const seed of [41, 42]) {
      const g = newGame(seed);
      const home = AIRPORT_BY_CODE[g.company.homeBase].country;
      const days = 3 * 365;
      for (let i = 0; i < days; i++) {
        g.now += DAY;
        dailyWorld(g);
        const live = (g.world?.events ?? []).filter((e) => isLive(g, e));
        expect(live.length).toBeLessThanOrEqual(3);
        for (const e of live) {
          if (e.closed && e.zoneId) expect(ZONE_BY_ID[e.zoneId].countries).not.toContain(home);
          if (e.airportClosedUntil) expect(e.at).not.toBe(g.company.homeBase);
        }
      }
      const n = g.stats.v08?.worldEvents ?? 0;
      const perMonth = n / (days / 30.44);
      expect(perMonth).toBeGreaterThanOrEqual(1.5);
      expect(perMonth).toBeLessThanOrEqual(3);
    }
  });
});

describe('v0.8 fix round 1: event text and work', () => {
  it('a title or body that announces a closure belongs to a template that always closes, or has an open variant that does not', () => {
    const closes = /\b(closes?|closed|close Mitiga)\b/i;
    for (const t of WORLD_EVENT_TPLS) {
      if (!t.zoneId || !t.closeP || t.closeP >= 1) continue;
      if (closes.test(t.title) || (closes.test(t.body) && !/may close/.test(t.body))) {
        expect(t.open, t.id).toBeDefined();
        expect(/\b(closes|is closed|are closed)\b/.test(`${t.open!.title} ${t.open!.body}`), t.id).toBe(false);
      }
    }
  });

  it('the text follows the closure roll (Sudan: open → insurers, closed → closes its airspace)', () => {
    let open = 0;
    let shut = 0;
    for (let s = 1; s <= 12; s++) {
      const g = newGame(s);
      const e = startEvent(g, TPL_BY_ID.warSudan);
      if (e.closed) {
        shut++;
        expect(e.title).toMatch(/closes its airspace/);
      } else {
        open++;
        expect(e.title).not.toMatch(/clos/);
      }
    }
    expect(open + shut).toBe(12);
  });

  it("an evacuation the event created flies through the event's own closure", () => {
    for (let s = 1; s <= 8; s++) {
      const g = newGame(s);
      const e = startEvent(g, TPL_BY_ID.warLibya);
      if (!e.closed) continue;
      for (const id of e.offerIds) {
        const o = g.offers[id];
        for (const ac of Object.values(g.fleet)) {
          const rep = feasibility(g, id, ac.id);
          expect(rep.checks.some((c) => c.id === 'airspace' && c.level === 'no'), `${o.title}`).toBe(false);
        }
      }
    }
  });

  it('a failed rival reads at its own base and country', () => {
    const g = newGame(2);
    const e = startEvent(g, TPL_BY_ID.failRival);
    const r = g.rivals.find((x) => x.id === e.rivalId)!;
    expect(e.at).toBe(r.base);
    expect(e.country).toBe(AIRPORT_BY_CODE[r.base].country);
  });
});

// ---------- v0.12.1 Round F lane D ----------

describe('v0.12.1 airport closures follow the reopening', () => {
  /** A 1-day Brussels closure inside a 9-day event; one trip in it, one landing just after it, one a week later. */
  function bru() {
    const g = newGame(31);
    const t = g.now;
    const tp = trip(g, owned(g).id, [
      ['LIS', 'BRU', t + 8 * 60], ['BRU', 'LIS', t + 12 * 60],
      ['LIS', 'BRU', t + DAY - 60], ['BRU', 'LIS', t + DAY + 3 * 60],
      ['LIS', 'BRU', t + 7 * DAY], ['BRU', 'LIS', t + 7 * DAY + 4 * 60],
    ]);
    const e = startEvent(g, { ...TPL_BY_ID.strikeBelgium, days: [9, 9], airportDays: [1, 1] });
    return { g, e, ...tp };
  }

  it('D1 only legs leaving before the reopening, or landing before it, are held; Cancel leaves next week alone', () => {
    const { g, e, fl } = bru();
    const until = e.airportClosedUntil!;
    expect(e.end - until).toBe(8 * DAY);
    expect(fl.slice(0, 2).every((f) => f.closedBy === e.id)).toBe(true);
    // Lands an hour and a half after the reopening: not held; nor anything a week later.
    expect(fl[2].sta).toBeGreaterThan(until);
    for (const f of fl.slice(2)) expect(f.closedBy).toBeUndefined();
    const d = g.decisions.find((x) => x.kind === 'airspace')!;
    expect(d.title).toContain('2 legs');
    const r = resolveDecision(g, d.id, 'cancel');
    expect(r.ok && r.msg).toBe('2 legs cancelled (force majeure)');
    expect(fl.slice(0, 2).every((f) => f.status === 'cancelled')).toBe(true);
    expect(fl.slice(2).every((f) => f.status === 'scheduled')).toBe(true);
  });

  it('D1/D18 Wait moves the held legs after the reopening as the world\'s minutes (no penalty even if a later reason is ours)', async () => {
    const { latePenalty } = await import('./latePolicy');
    const { g, e, c, fl } = bru();
    const d = g.decisions.find((x) => x.kind === 'airspace')!;
    resolveDecision(g, d.id, 'wait');
    const until = e.airportClosedUntil!;
    expect(fl[0].std).toBe(until + 3 * 60);
    expect(fl[0].excused).toBeGreaterThan(0);
    fl[0].delayReason = 'Late inbound aircraft';
    expect(latePenalty(c, fl[0]).money).toBe(0);
    // Asking again moves nothing and says so.
    const again = resolveAirspace(g, d, 'wait');
    expect(again.ok && again.msg).toMatch(/Nothing had to move/);
  });

  it('D1 a leg landing at the airport after the reopening leaves on time (destination checked at arrival)', () => {
    const { g, e, fl } = bru();
    g.now = fl[2].std;
    expect(closedAtDeparture(g, fl[2])).toBeNull();
    g.now = fl[0].std;
    expect(closedAtDeparture(g, fl[0])?.id).toBe(e.id);
  });

  it('D2 the news says the airport\'s reopening, and "has reopened" comes then, once', () => {
    const { g, e } = bru();
    const until = e.airportClosedUntil!;
    expect(e.body).toContain(`closed until ${fmtDay(until)}`);
    for (const d of [...g.decisions]) resolveDecision(g, d.id, d.defaultOption);
    advanceTo(g, until + 30, new Set());
    const reopen = g.messages.filter((m) => m.ref?.id === e.id && /has reopened/.test(m.title));
    expect(reopen).toHaveLength(1);
    expect(reopen[0].t).toBe(until);
    expect(Object.values(g.flights).some((f) => f.closedBy === e.id && f.status === 'scheduled')).toBe(false);
    advanceTo(g, e.end + 60, new Set());
    expect(g.messages.filter((m) => m.ref?.id === e.id && /has reopened/.test(m.title))).toHaveLength(1);
  });

  it('D5 the event\'s ACMI cover waits for the airport like anyone; only rescue work flies on a permit', () => {
    const { g, e, c, fl } = bru();
    c.eventId = e.id;
    c.archetype = 'aogCover';
    expect(permitOf(g, fl[0])).toBeUndefined();
    expect(closureHits(g, e).held).toContain(fl[0]);
    c.archetype = 'evacuation';
    expect(permitOf(g, fl[0])).toBe(e.id);
    expect(closureHits(g, e).held).not.toContain(fl[0]);
  });

  it('D5 the airline cover a strike creates is offered once the airport reopens, starting after it', () => {
    const g = newGame(31);
    const e = startEvent(g, { ...TPL_BY_ID.strikeBelgium, days: [3, 3], airportDays: [1, 1] });
    expect(e.offerIds).toHaveLength(0);
    expect(e.workLeft).toContain('aogCover');
    advanceTo(g, e.airportClosedUntil! + 60, new Set());
    expect(e.offerIds.length).toBe(1);
    const o = g.offers[e.offerIds[0]];
    expect(o.start).toBeGreaterThanOrEqual(e.airportClosedUntil!);
  });

  it('D12 the card counts our legs hit so far and never says "none" next to it', () => {
    const { g, e } = bru();
    const v = worldEvent(g, e.id)!;
    expect(v.flightsHit).toBe(2);
    expect(v.effects.some((x) => x === '2 of our legs were affected so far')).toBe(true);
  });

  it('D4 a world closure on a wet leg comes off the MGH as force majeure, not as "we cancelled"', () => {
    const g = newGame(21);
    const o = hamBase(g, g.now + 2 * DAY, 30);
    const r = acceptOffer(g, o.id, [owned(g).id]);
    if (!r.ok) throw new Error(r.error);
    const c = g.contracts[r.data!.contractId];
    const f = Object.values(g.flights).filter((x) => x.contractId === c.id && x.kind === 'revenue').sort((a, b) => a.std - b.std)[0];
    cancelForceMajeure(g, [f], 'Closed: test');
    const u = Object.values(c.use)[0];
    expect(u.lostFmMin).toBe(f.block);
    expect(u.lostMin ?? 0).toBe(0);
  });
});

describe('v0.12.1 a reroute moves the next legs', () => {
  it('D3 the leg after a rerouted one leaves a turn after it lands; every later pair keeps the turn', () => {
    const g = newGame(31);
    const ac = owned(g);
    const t = g.now + 3 * DAY;
    const block = blockMinutes(ac.typeId, 'IST', 'DXB');
    const turn = typeOf(ac.typeId).turnMin;
    const { fl } = trip(g, ac.id, [['IST', 'DXB', t], ['DXB', 'IST', t + block + turn + 5]]);
    startEvent(g, { ...TPL_BY_ID.airspaceIraq, closeP: 1 });
    expect(fl[0].detour).toBe(iraq.detourMin);
    expect(fl[1].std).toBeGreaterThanOrEqual(fl[0].sta + turn);
    const legs = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled').sort((a, b) => a.std - b.std);
    for (let i = 1; i < legs.length; i++) expect(legs[i].std).toBeGreaterThanOrEqual(legs[i - 1].sta + turn);
    expect(fl[1].excused ?? 0).toBeGreaterThan(0);
  });
});

describe('v0.12.1 war-risk wait is not our delay', () => {
  it('D18 "Wait a day" for cover moves the legs with the minutes excused', async () => {
    const { latePenalty } = await import('./latePolicy');
    const g = newGame(31);
    const { c, fl } = trip(g, owned(g).id, [['LIS', 'FAO', g.now + 2 * DAY], ['FAO', 'LIS', g.now + 2 * DAY + 3 * 60]]);
    resolveUninsurable(g, { id: 'dx', t: g.now, kind: 'uninsurable', title: '', body: '', options: [], defaultOption: 'wait', expires: g.now + 60, data: { flightId: fl[0].id } }, 'wait');
    expect(fl[0].std - (fl[0].schedStd ?? fl[0].std)).toBe(DAY);
    fl[0].delayReason = 'Late inbound aircraft';
    expect(latePenalty(c, fl[0]).money).toBe(0);
  });
});

describe('v0.16.1 closedAirport with several permits', () => {
  it('any of the permits exempts the closing event', async () => {
    const { TPL_BY_ID } = await import('../../data/worldEvents');
    const { newGame } = await import('../contracts/testkit');
    const g = newGame(41);
    const e = startEvent(g, { ...TPL_BY_ID.coupNiger, days: [10, 10] });
    expect(closedAirport(g, 'NIM')?.id).toBe(e.id);
    expect(closedAirport(g, 'NIM', g.now, e.id)).toBeNull();
    expect(closedAirport(g, 'NIM', g.now, [undefined, e.id])).toBeNull();
    expect(closedAirport(g, 'NIM', g.now, [undefined, 'other'])?.id).toBe(e.id);
  });
});
