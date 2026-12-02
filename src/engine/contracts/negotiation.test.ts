// v0.26 negotiation: each answer type, terms at signing, rounds, a rival's deadline, determinism, save/load mid-haggle.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { ContractOffer, GameState } from '../core/types';
import { deserialize, serialize } from '../save';
import { askingPrice, counterOffer, counterView, feasibilityAll } from '.';
import { canCounterAgain, lossRisk, MAX_ROUNDS, negOdds, negProfile, proposalRatio } from './negotiation';
import { newGame, offer, run } from './testkit';

const fit = (g: GameState, o: ContractOffer) => feasibilityAll(g, o.id).find((r) => r.level !== 'no')!.aircraftId;
const prof = { style: 'open' as const, room: 0.15, rival: false };

/** A clean wet offer (no rival, a day and more to answer). */
function wetOffer(seed: number, urgency: ContractOffer['urgency'] = 'short'): { g: GameState; o: ContractOffer; id: string } {
  const g = newGame(seed);
  const o = offer(g, 'seasonBase', { airport: 'HAM', dests: ['PMI'], waves: 2, start: g.now + 40 * DAY, days: 90 });
  o.urgency = urgency;
  o.rivalBid = undefined;
  o.expires = g.now + 4 * DAY;
  return { g, o, id: fit(g, o) };
}

describe('negotiation odds', () => {
  it('at or under the asking value the client always says yes; the shares sum to one', () => {
    expect(negOdds(prof, 1, 0.5, 1).accept).toBe(1);
    expect(negOdds(prof, 0.95, 0.5, 1).accept).toBe(1);
    for (const r of [1.02, 1.08, 1.15, 1.25, 1.5]) {
      const d = negOdds(prof, r, 0.5, 1, { condition: true });
      expect(d.accept + d.halfway + d.condition + d.refused + d.threat + d.walked).toBeCloseTo(1, 9);
    }
  });
  it('pushing harder: fewer yeses, more walk-aways; later rounds and a low mood walk sooner', () => {
    const a = negOdds(prof, 1.05, 0.5, 1), b = negOdds(prof, 1.3, 0.5, 1);
    expect(b.accept).toBeLessThan(a.accept);
    expect(b.walked).toBeGreaterThan(a.walked * 5);
    expect(negOdds(prof, 1.1, 0.2, 3).walked).toBeGreaterThan(negOdds(prof, 1.1, 0.7, 1).walked);
  });
  it('a rush client takes a bold ask far more often than a calm one', () => {
    const rush = negOdds({ ...prof, style: 'rush', room: 0.3 }, 1.35, 0.5, 1);
    const calm = negOdds(prof, 1.35, 0.5, 1);
    expect(rush.accept).toBeGreaterThan(0.12);
    expect(calm.accept).toBeLessThan(0.07);
  });
  it('an urgent AOG client has more room and the tells say why; a rival quoting is a bad sign', () => {
    const g = newGame(5);
    const o = offer(g, 'aogCover');
    o.urgency = 'urgent';
    const p = negProfile(g, o);
    expect(p.style).toBe('rush');
    expect(p.room).toBeGreaterThan(0.2);
    expect(p.tells.some((t) => t.tone === 'good' && /cover now|little time/.test(t.text))).toBe(true);
    o.rivalBid = { rivalId: g.rivals[0].id, at: g.now + 60, factor: 0.9, why: 'quoted lower' };
    o.firstRefusal = undefined;
    expect(negProfile(g, o).tells.some((t) => /Another operator/.test(t.text))).toBe(true);
    expect(negProfile(g, o).room).toBeLessThan(p.room);
  });
  it('terms count on the client side: asks raise the ratio, gives lower it; the risk meter follows', () => {
    const { g, o } = wetOffer(3);
    const p = askingPrice(o);
    expect(proposalRatio(o, p, { mgh: 1 })).toBeGreaterThan(proposalRatio(o, p, {}));
    expect(proposalRatio(o, p * 1.1, { mgh: -1 })).toBeLessThan(proposalRatio(o, p * 1.1, {}));
    expect(lossRisk(g, o, p * 1.4, {})).toBeGreaterThan(lossRisk(g, o, p * 1.05, {}));
  });
});

describe('negotiation answers', () => {
  it('every answer type happens, each with a message, card status and the right offer state', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 160 && seen.size < 7; seed++) {
      const { g, o, id } = wetOffer(300 + seed, seed % 3 === 0 ? 'urgent' : 'short');
      if (seed % 3 === 0) o.expires = g.now + 3 * 60;
      // A spread of asks (5 % to 45 %), with terms on half of them.
      const ask = askingPrice(o) * (1.05 + 0.05 * (seed % 9));
      if (seed % 5 === 0) o.rivalBid = { rivalId: g.rivals[0].id, at: g.now + 10 * DAY, factor: 0.9, why: 'quoted lower' };
      expect(counterOffer(g, o.id, ask, [id], { terms: seed % 2 ? { mgh: 1, cancel: 1 } : undefined }).ok).toBe(true);
      const at = o.counter!.replyAt;
      run(g, at + 1);
      const k = o.counter!;
      const key = k.result === 'accepted' && k.bold ? 'bold' : k.result!;
      seen.add(key);
      expect(g.messages.some((m) => m.t >= at && m.cat === 'commercial' && m.title.includes(o.title)), key).toBe(true);
      const v = counterView(g, o.id)!;
      expect(v.state).toBe(k.result);
      if (k.result === 'accepted') expect(o.status).toBe('accepted');
      else if (k.result === 'walked') {
        expect(o.status).toBe('lost');
        expect(g.clients[o.clientId].log?.some(([, d, why]) => d < 0 && /pushed too hard/.test(why))).toBe(true);
      } else {
        expect(o.status).toBe('open');
        // A rival's deadline is matched or lost: no counter to it.
        expect(canCounterAgain(o)).toBe(k.result !== 'threat');
        if (k.result !== 'refused') expect(askingPrice(o)).toBe(k.theirs!.price);
        if (k.result === 'threat') expect(k.threat).toBeTruthy();
      }
    }
    expect([...seen].sort()).toEqual(['accepted', 'bold', 'condition', 'halfway', 'refused', 'threat', 'walked']);
  });

  it('a counter under the asking price is accepted and binds us at that price', () => {
    const { g, o, id } = wetOffer(41);
    const low = Math.round(askingPrice(o) * 0.95);
    expect(counterOffer(g, o.id, low, [id]).ok).toBe(true);
    run(g, o.counter!.replyAt + 1);
    expect(o.counter!.result).toBe('accepted');
    const c = Object.values(g.contracts).find((x) => x.offerId === o.id)!;
    expect((c.product as { ratePerBH: number }).ratePerBH).toBe(low);
  });

  it('accepted terms reach the contract: more MGH, positioning paid, softer cancellation', () => {
    const { g, o, id } = wetOffer(42);
    const p = o.product as { mghPerMonth: number; positioningBillable: boolean };
    p.positioningBillable = false;
    const mgh = p.mghPerMonth;
    const scale = o.penalties.cancelScale.map(([, f]) => f);
    expect(counterOffer(g, o.id, askingPrice(o), [id], { terms: { mgh: 1, pos: 1, cancel: 1 } }).ok).toBe(true);
    // Terms alone are an ask: force the yes to check what is signed.
    o.counter!.base = askingPrice(o) * 2;
    run(g, o.counter!.replyAt + 1);
    expect(o.counter!.result).toBe('accepted');
    const c = Object.values(g.contracts).find((x) => x.offerId === o.id)!;
    const cp = c.product as { mghPerMonth: number; positioningBillable: boolean };
    expect(cp.mghPerMonth).toBe(Math.round(mgh * 1.15));
    expect(cp.positioningBillable).toBe(true);
    expect(c.penalties.cancelScale.map(([, f]) => f)).toEqual(scale.map((f) => Math.round(f * 500) / 1000));
  });

  it('three rounds at most; a later round must ask more than their offer, and its answer comes sooner', () => {
    let done = 0;
    for (let seed = 1; seed <= 200 && !done; seed++) {
      const { g, o, id } = wetOffer(500 + seed);
      counterOffer(g, o.id, askingPrice(o) * 1.12, [id]);
      run(g, o.counter!.replyAt + 1);
      if (!canCounterAgain(o)) continue;
      const theirs = o.counter!.theirs?.price ?? askingPrice(o);
      if (o.counter!.result === 'halfway') expect(counterOffer(g, o.id, theirs, [id]).ok).toBe(false);
      expect(counterOffer(g, o.id, theirs + 20, [id]).ok).toBe(true);
      expect(o.counter!.round).toBe(2);
      // Short notice answers in 3–8 h; a later round in half that.
      expect(o.counter!.replyAt - g.now).toBeLessThanOrEqual(240);
      run(g, o.counter!.replyAt + 1);
      if (!canCounterAgain(o)) continue;
      const t2 = o.counter!.theirs?.price ?? askingPrice(o);
      expect(counterOffer(g, o.id, t2 + 20, [id]).ok).toBe(true);
      expect(o.counter!.round).toBe(MAX_ROUNDS);
      run(g, o.counter!.replyAt + 1);
      if (o.status !== 'open') continue;
      expect(canCounterAgain(o)).toBe(false);
      expect(counterOffer(g, o.id, askingPrice(o) + 100, [id]).ok).toBe(false);
      expect(counterView(g, o.id)!.again).toBe(false);
      done++;
    }
    expect(done).toBe(1);
  });

  it("a rival's deadline: no answer by then and that rival signs the job", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { g, o, id } = wetOffer(700 + seed);
      o.rivalBid = { rivalId: g.rivals[0].id, at: g.now + 20 * DAY, factor: 0.9, why: 'quoted lower' };
      counterOffer(g, o.id, askingPrice(o) * 1.3, [id]);
      run(g, o.counter!.replyAt + 1);
      if (o.counter!.result !== 'threat') continue;
      expect(o.expires - g.now).toBeLessThanOrEqual(4 * 60);
      run(g, o.expires + 1);
      expect(o.status).toBe('lost');
      expect(o.lostTo).toBe(o.counter!.threat);
      return;
    }
    throw new Error('no rival threat in 200 seeds');
  });

  it('a rival can sign while we wait for the answer', () => {
    const { g, o, id } = wetOffer(61);
    counterOffer(g, o.id, askingPrice(o) * 1.05, [id]);
    // The rival decides before the client's (paused-clock) answer.
    o.rivalBid = { rivalId: g.rivals[0].id, at: g.now + 30, factor: 0.9, why: 'quoted lower' };
    g.queue.push({ t: g.now + 30, type: 'rival.bid', id: o.id } as never);
    g.queue.sort((a, b) => a.t - b.t);
    run(g, o.counter!.replyAt + 1);
    expect(o.status).toBe('lost');
  });

  it('is deterministic for a seed', () => {
    const play = () => {
      const { g, o, id } = wetOffer(77);
      counterOffer(g, o.id, askingPrice(o) * 1.1, [id], { terms: { cancel: 1 } });
      run(g, o.counter!.replyAt + 1);
      if (canCounterAgain(o)) {
        counterOffer(g, o.id, (o.counter!.theirs?.price ?? askingPrice(o)) + 40, [id]);
        run(g, o.counter!.replyAt + 1);
      }
      return JSON.stringify([o.status, o.counter, askingPrice(o), g.rng]);
    };
    expect(play()).toBe(play());
  });

  it('save and load mid-negotiation: the haggle continues exactly as without the save', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const { g, o, id } = wetOffer(900 + seed);
      counterOffer(g, o.id, askingPrice(o) * 1.12, [id]);
      run(g, o.counter!.replyAt + 1);
      if (!canCounterAgain(o)) continue;
      const g2 = deserialize(serialize(g));
      const o2 = g2.offers[o.id];
      expect(o2.counter).toEqual(o.counter);
      const next = (gg: GameState) => {
        const x = gg.offers[o.id];
        expect(counterOffer(gg, x.id, (x.counter!.theirs?.price ?? askingPrice(x)) + 30, [id]).ok).toBe(true);
        run(gg, x.counter!.replyAt + 1);
        return JSON.stringify([x.status, x.counter, askingPrice(x)]);
      };
      expect(next(g2)).toBe(next(g));
      return;
    }
    throw new Error('no open answer in 60 seeds');
  });

  it('an old save: a pending counter without the v0.26 fields gets them on load and is answered', () => {
    const { g, o, id } = wetOffer(88);
    counterOffer(g, o.id, askingPrice(o) * 1.06, [id]);
    const k = o.counter!;
    delete k.round;
    delete k.base;
    delete k.log;
    const g2 = deserialize(serialize(g));
    const k2 = g2.offers[o.id].counter!;
    expect(k2.round).toBe(1);
    expect(k2.base).toBe(askingPrice(o));
    run(g2, k2.replyAt + 1);
    expect(k2.result).toBeTruthy();
    // An old 'met halfway': its proposal is on the table, the base rebuilt from it.
    const { g: g3, o: o3, id: id3 } = wetOffer(89);
    counterOffer(g3, o3.id, 7000, [id3]);
    Object.assign(o3.counter!, { result: 'halfway', offer: 6500 });
    delete o3.counter!.round;
    delete o3.counter!.base;
    o3.status = 'open';
    const g4 = deserialize(serialize(g3));
    const k4 = g4.offers[o3.id].counter!;
    expect(k4.table).toBe(true);
    expect(k4.base).toBe(6000);
    expect(canCounterAgain(g4.offers[o3.id])).toBe(true);
  });
});
