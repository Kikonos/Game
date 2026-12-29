// v0.30.9 renewal: the 60-day reminder, the same-terms offer and the one-tap renew.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { acceptOffer } from './accept';
import { dailyRenewals, openRenewal, renewable, renewalOffer, renewContract, RENEW_DAYS } from './renewal';
import { dubBase, newGame, owned } from './testkit';

function signedBase(g: GameState, days = 120) {
  const o = dubBase(g, g.now + 10 * DAY, days);
  const r = acceptOffer(g, o.id, [owned(g).id]);
  if (!r.ok) throw new Error(r.error);
  const c = g.contracts[r.data!.contractId];
  // A long-term ACMI base (a season base is never renewed).
  c.archetype = 'capacityLease';
  c.status = 'active';
  return c;
}

describe('v0.30.9 renewal', () => {
  it('only active wet base programmes of 60 days or more, not a season base or a one-off', () => {
    const g = newGame(21);
    const c = signedBase(g);
    expect(renewable(c)).toBe(true);
    expect(renewable({ ...c, archetype: 'seasonBase' })).toBe(false);
    expect(renewable({ ...c, status: 'completed' })).toBe(false);
    expect(renewable({ ...c, end: c.start + 30 * DAY })).toBe(false);
    expect(renewable({ ...c, eventId: 'x' })).toBe(false);
  });

  it('the renewal keeps the terms and starts the day the contract ends, for as long again', () => {
    const g = newGame(21);
    const c = signedBase(g);
    const o = renewalOffer(g, c)!;
    expect(o.start).toBe(c.end);
    expect(o.end - o.start).toBe(c.end - c.start);
    expect(o.product).toEqual(c.product);
    expect(o.clientId).toBe(c.clientId);
    expect(o.repeatOf).toBe(c.id);
    expect(o.pattern.kind === 'base' && o.pattern.from).toBe(c.end);
    expect(o.expires).toBeGreaterThan(g.now);
  });

  it('nothing before 60 days out; then one reminder, once, that takes the repeat roll', () => {
    const g = newGame(21);
    const c = signedBase(g);
    g.now = c.end - (RENEW_DAYS + 5) * DAY;
    const n0 = g.messages.length;
    dailyRenewals(g);
    expect(c.renewalOffer).toBeUndefined();
    g.now = c.end - RENEW_DAYS * DAY + 60;
    dailyRenewals(g);
    expect(c.renewalOffer).toBeDefined();
    expect(c.repeatRolled).toBe(true);
    expect(g.messages.length).toBe(n0 + 1);
    expect(g.messages[0].topic).toBe('renewal');
    dailyRenewals(g);
    expect(g.messages.length).toBe(n0 + 1);
  });

  it('a client that asks to renew: one tap signs it with the same aircraft', () => {
    // Find a seed whose client wants more (the roll is per contract).
    for (let seed = 1; seed < 40; seed++) {
      const g = newGame(seed);
      const c = signedBase(g);
      const cl = g.clients[c.clientId];
      cl.relation = 95;
      cl.level = 'partner';
      g.now = c.end - RENEW_DAYS * DAY + 60;
      dailyRenewals(g);
      if (!c.renewalOffer) continue;
      expect(openRenewal(g, c.id)).not.toBeNull();
      const r = renewContract(g, c.id);
      if (!r.ok) throw new Error(r.error);
      const k = g.contracts[r.data!.contractId];
      expect(k.aircraftIds).toEqual(c.aircraftIds);
      expect(k.start).toBe(c.end);
      expect(openRenewal(g, c.id)).toBeNull();
      return;
    }
    throw new Error('no seed renewed');
  });

  it('renewContract without an offer says so', () => {
    const g = newGame(21);
    const c = signedBase(g);
    expect(renewContract(g, c.id).ok).toBe(false);
  });
});
