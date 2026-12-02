// v0.26 round 2 negotiation: the relationship drives the haggle, losses rise smoothly, the meter reads a sensed
// (fuzzy) room, a 'no' and a rival's deadline bind, terms are worth their real money, the tells point the right way.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { ContractOffer, GameState } from '../core/types';
import { askingPrice, counterOffer, feasibilityAll } from '.';
import {
  canCounterAgain, negBasis, negOdds, negProfile, proposalRatio, relQ, riskBand, stubbornOf, termMoney, termsShare,
} from './negotiation';
import { newGame, offer, run } from './testkit';

const fit = (g: GameState, o: ContractOffer) => feasibilityAll(g, o.id).find((r) => r.level !== 'no')!.aircraftId;

function wetOffer(seed: number): { g: GameState; o: ContractOffer; id: string } {
  const g = newGame(seed);
  const o = offer(g, 'seasonBase', { airport: 'HAM', dests: ['PMI'], waves: 2, start: g.now + 40 * DAY, days: 90 });
  o.urgency = 'short';
  o.rivalBid = undefined;
  o.expires = g.now + 4 * DAY;
  return { g, o, id: fit(g, o) };
}
const withRel = (g: GameState, o: ContractOffer, rel: number, jobs = rel >= 55 ? 5 : 0) => {
  const c = g.clients[o.clientId];
  c.relation = rel;
  c.jobs = jobs;
  c.level = undefined;
  return c;
};

describe('relationship drives the haggle', () => {
  it('same offer, rising relation: more room, more patience, fewer walk-aways, more yeses, ordered', () => {
    const { g, o } = wetOffer(11);
    const rels = [-60, -30, -10, 0, 20, 40, 70, 90];
    const ps = rels.map((r) => (withRel(g, o, r), negProfile(g, o)));
    for (let i = 1; i < ps.length; i++) {
      expect(ps[i].room).toBeGreaterThanOrEqual(ps[i - 1].room - 1e-12);
      expect(ps[i].patience).toBeGreaterThanOrEqual(ps[i - 1].patience - 1e-12);
    }
    // About −8 points for a very poor relation to +6 for a strong partner.
    const neutral = ps[3].room;
    expect(ps[0].room - neutral).toBeCloseTo(-0.08, 2);
    expect(ps[7].room - neutral).toBeCloseTo(0.06, 2);
    // The same +12 % ask: walk-away odds fall and yes odds rise with the relation.
    const odds = ps.map((p) => negOdds(p, 1.12, p.patience, 1, { condition: true }));
    for (let i = 1; i < odds.length; i++) {
      expect(odds[i].walked).toBeLessThanOrEqual(odds[i - 1].walked + 1e-12);
      expect(odds[i].accept).toBeGreaterThanOrEqual(odds[i - 1].accept - 1e-12);
    }
    expect(odds[0].walked).toBeGreaterThan(odds[7].walked * 5);
  });

  it('a partner past the room answers partway or with a condition, rarely walks or threatens; an unhappy client walks', () => {
    const p = { style: 'open' as const, room: 0.15, rival: true };
    const partner = negOdds({ ...p, rel: 1 }, 1.2, 0.8, 1, { condition: true });
    const unhappy = negOdds({ ...p, rel: -1 }, 1.2, 0.25, 1, { condition: true });
    expect(partner.walked + partner.threat).toBeLessThan(partner.halfway + partner.condition);
    expect(unhappy.walked + unhappy.threat).toBeGreaterThan(0.5);
    expect(negOdds({ ...p, rel: 1 }, 1.4, 0.5, 1).accept).toBeGreaterThan(negOdds({ ...p, rel: 0 }, 1.4, 0.5, 1).accept);
  });

  it('played out on the same offer: partners sign more and walk less than unhappy clients at the same ask', () => {
    const tally = (rel: number) => {
      let won = 0, walked = 0;
      for (let s = 1; s <= 40; s++) {
        const { g, o, id } = wetOffer(1200 + s);
        withRel(g, o, rel);
        counterOffer(g, o.id, askingPrice(o) * 1.1, [id]);
        run(g, o.counter!.replyAt + 1);
        if (o.counter!.result === 'accepted' || o.counter!.result === 'halfway' || o.counter!.result === 'condition') won++;
        if (o.counter!.result === 'walked') walked++;
      }
      return { won, walked };
    };
    const poor = tally(-35), mid = tally(0), part = tally(75);
    expect(part.won).toBeGreaterThanOrEqual(mid.won);
    expect(mid.won).toBeGreaterThanOrEqual(poor.won);
    expect(poor.walked).toBeGreaterThan(part.walked);
  });

  it('a walk-away dents a partner less than an unhappy client; a fair deal with a trusted client adds a little', () => {
    const dent = (rel: number) => {
      for (let s = 1; s <= 120; s++) {
        const { g, o, id } = wetOffer(1400 + s);
        const c = withRel(g, o, rel);
        counterOffer(g, o.id, askingPrice(o) * 1.45, [id]);
        run(g, o.counter!.replyAt + 1);
        if (o.counter!.result === 'walked') return c.log!.find(([, , why]) => /pushed too hard/.test(why))![1];
      }
      throw new Error('no walk-away');
    };
    expect(Math.abs(dent(75))).toBeLessThan(Math.abs(dent(0)));
    expect(Math.abs(dent(0))).toBeLessThan(Math.abs(dent(-35)));
    for (let s = 1; s <= 80; s++) {
      const { g, o, id } = wetOffer(1600 + s);
      const c = withRel(g, o, 45, 3);
      counterOffer(g, o.id, askingPrice(o) * 1.03, [id]);
      run(g, o.counter!.replyAt + 1);
      if (o.counter!.result !== 'accepted') continue;
      expect(c.log!.some(([, d, why]) => d > 0 && /A fair deal/.test(why))).toBe(true);
      return;
    }
    throw new Error('no accepted fair deal');
  });

  it('the tells say the relationship plainly, never a number', () => {
    const { g, o } = wetOffer(12);
    const heart = (rel: number, jobs?: number) => (withRel(g, o, rel, jobs), negProfile(g, o).tells.find((t) => t.icon === 'heart')!);
    expect(heart(80).text).toMatch(/Long-standing partner/);
    expect(heart(35, 3).text).toMatch(/trust us/);
    expect(heart(-30).text).toMatch(/unhappy with us: tread carefully/);
    expect(heart(2, 2).text).toMatch(/Lukewarm/);
    for (const r of [80, 35, -30, 2]) expect(heart(r).text).not.toMatch(/\d/);
  });
});

describe('the risk meter and the answers', () => {
  it('losses rise smoothly past the room: no cliff one step past it', () => {
    for (const room of [0.1, 0.15, 0.25, 0.35]) {
      const p = { style: 'open' as const, room, rival: false };
      let prev = negOdds(p, 1.0001, 0.55, 1, { condition: true }).walked;
      for (let s = 1; s <= 18; s++) {
        const w = negOdds(p, 1 + 0.025 * s, 0.55, 1, { condition: true }).walked;
        // A 2.5 % step is a quarter of a 10 % room: still no cliff (it was +40 % in one step).
        expect(w - prev).toBeLessThan(room <= 0.1 ? 0.18 : 0.12);
        prev = w;
      }
    }
  });

  it('the meter reads a sensed room, not the real one, with a band the relation narrows', () => {
    let off = 0;
    for (let s = 1; s <= 30; s++) {
      const { g, o } = wetOffer(1800 + s);
      const p = negProfile(g, o);
      if (Math.abs(p.sensed - p.room) > 0.004) off++;
      const b = negBasis(g, o);
      const band = riskBand(g, o, askingPrice(o) * (1 + p.room), {}, b);
      expect(band.lo).toBeLessThanOrEqual(band.mid);
      expect(band.mid).toBeLessThanOrEqual(band.hi);
    }
    expect(off).toBeGreaterThan(20);
    const { g, o } = wetOffer(1900);
    withRel(g, o, 0);
    const f0 = negProfile(g, o).fuzz;
    withRel(g, o, 80);
    expect(negProfile(g, o).fuzz).toBeLessThan(f0);
  });

  it('a no binds: asking the same again after a refusal is a likely walk-away and costs goodwill', () => {
    const p = { style: 'open' as const, room: 0.15, rival: false };
    expect(negOdds(p, 1.12, 0.45, 2, { stubborn: 2 }).walked).toBeGreaterThan(negOdds(p, 1.12, 0.45, 2).walked * 4);
    let walked = 0, tried = 0, goodwill = false;
    for (let s = 1; s <= 200 && tried < 25; s++) {
      const { g, o, id } = wetOffer(2000 + s);
      counterOffer(g, o.id, askingPrice(o) * 1.14, [id]);
      run(g, o.counter!.replyAt + 1);
      if (o.counter!.result !== 'refused') continue;
      const ask = o.counter!.price;
      expect(stubbornOf(o, proposalRatio(o, ask, undefined))).toBe(2);
      expect(counterOffer(g, o.id, ask, [id]).ok).toBe(true);
      run(g, o.counter!.replyAt + 1);
      tried++;
      if ((o.counter!.result as string) === 'walked') walked++;
      else if (g.clients[o.clientId].log?.some(([, d, why]) => d < 0 && /after their no/.test(why))) goodwill = true;
    }
    expect(tried).toBeGreaterThan(5);
    expect(walked / tried).toBeGreaterThan(0.3);
    expect(goodwill || walked === tried).toBe(true);
  });

  it("match it or lose it: no counter to a rival's deadline; one sent anyway loses the job to that rival", () => {
    for (let s = 1; s <= 200; s++) {
      const { g, o, id } = wetOffer(2300 + s);
      o.rivalBid = { rivalId: g.rivals[0].id, at: g.now + 20 * DAY, factor: 0.9, why: 'quoted lower' };
      counterOffer(g, o.id, askingPrice(o) * 1.3, [id]);
      run(g, o.counter!.replyAt + 1);
      if (o.counter!.result !== 'threat' || o.status !== 'open') continue;
      expect(canCounterAgain(o)).toBe(false);
      const r = counterOffer(g, o.id, askingPrice(o) + 50, [id]);
      expect(r.ok).toBe(true);
      expect(o.status).toBe('lost');
      expect(o.lostTo).toBe(o.counter!.threat);
      return;
    }
    throw new Error('no rival threat');
  });
});

describe('terms at their real money', () => {
  it('more MGH is worth only the hours the plan does not fly: no free lunch from −5 % with more MGH', () => {
    for (let s = 1; s <= 10; s++) {
      const { g, o, id } = wetOffer(2500 + s);
      const b = negBasis(g, o, id);
      const p = o.product as { mghPerMonth: number };
      const share = termsShare(o, b, { mgh: 1 });
      // Never more than the 15 % step, and only as much as the MGH outgrows the planned hours.
      expect(share).toBeLessThanOrEqual(0.15 + 1e-9);
      expect(share).toBeGreaterThanOrEqual(0);
      const ratio = proposalRatio(o, askingPrice(o) * 0.95, { mgh: 1 }, b);
      // The client's view of the deal is its real cost: −5 % with more MGH is worth less than the asking price
      // unless the extra hours really bill (then the client sees the same).
      expect(ratio).toBeCloseTo(0.95 * (1 + share), 9);
      void p;
    }
  });

  it('positioning at our cost on a far job costs what its empty legs bill; the money shows', () => {
    const g = newGame(31);
    const o = offer(g, 'aogCover');
    if (o.product.kind !== 'wet') return;
    o.product.positioningBillable = true;
    const id = fit(g, o);
    const b = negBasis(g, o, id);
    const give = termsShare(o, b, { pos: -1 });
    expect(give).toBeLessThanOrEqual(0);
    // With no guarantee to fill, every empty hour bills: giving positioning away costs exactly those hours.
    const mgh0 = o.product.mghPerMonth;
    o.product.mghPerMonth = 0;
    const flat = termsShare(o, { ...b }, { pos: -1 });
    if (b.posBH > 0) expect(flat).toBeCloseTo(-b.posBH / (b.revBH + b.posBH), 2);
    o.product.mghPerMonth = mgh0;
    expect(termMoney(o, b, { pos: -1 })).toBeCloseTo(give * b.value, -1);
  });

  it('a condition never leaves us under the asking value', () => {
    for (let s = 1; s <= 160; s++) {
      const { g, o, id } = wetOffer(2700 + s);
      counterOffer(g, o.id, askingPrice(o) * (1.06 + 0.02 * (s % 8)), [id], { terms: s % 2 ? { mgh: 1 } : undefined });
      run(g, o.counter!.replyAt + 1);
      if (o.counter!.result !== 'condition') continue;
      const k = o.counter!;
      expect(proposalRatio(o, k.theirs!.price, k.theirs!.terms, negBasis(g, o))).toBeGreaterThan(1);
    }
  });
});

describe('tells that point the right way', () => {
  it('an urgent job shows no "tight budget"; a broker walks sooner inside the room too; mood moves the odds', () => {
    const g = newGame(41);
    const o = offer(g, 'aogCover');
    o.urgency = 'urgent';
    o.floor = 1.03;
    expect(negProfile(g, o).tells.some((t) => /tight/.test(t.text))).toBe(false);
    const p = { style: 'open' as const, room: 0.2, rival: false };
    expect(negOdds({ ...p, style: 'shopper' }, 1.1, 0.5, 1).walked).toBeGreaterThan(negOdds(p, 1.1, 0.5, 1).walked * 1.3);
    const keen = negOdds(p, 1.15, 0.8, 1), cross = negOdds(p, 1.15, 0.2, 1);
    expect(keen.accept - cross.accept).toBeGreaterThan(0.15);
    expect(cross.walked).toBeGreaterThan(keen.walked * 2.5);
    expect(relQ(-80)).toBe(-1);
    expect(relQ(100)).toBe(1);
  });
});
