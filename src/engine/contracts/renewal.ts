// v0.30.9 renewal: 60 days before a base programme ends, a reminder. A client that wants more of it (the repeat roll
// by its level: Known 30 %, Trusted 50 %, Partner 80 %) offers the same terms again from the day it ends, same
// aircraft, no rival bid; one tap signs it (renewContract). Otherwise the reminder says no renewal is coming.
// Deterministic: the roll is the repeat roll (side stream per contract), the offer id is the contract's.

import { pushMessage } from '../core/messages';
import { DAY, fmtDay } from '../core/time';
import type { ActionResult, Contract, ContractOffer, GameState } from '../core/types';
import { acceptOffer } from './accept';
import { repeatHit } from './missions';

export const RENEW_DAYS = 60;
const NOT_RENEWED: ReadonlySet<string> = new Set(['seasonBase', 'aogCover', 'hajj', 'dryLeaseOut', 'subcharterIn']);

/** Which contracts the reminder is for: active base programmes of 60 days or more, not a one-off. Pure. */
export function renewable(c: Contract): boolean {
  return c.status === 'active' && c.pattern.kind === 'base' && !c.dry && !c.eventId && !NOT_RENEWED.has(c.archetype) && c.end - c.start >= RENEW_DAYS * DAY && c.product.kind === 'wet';
}

/** The same terms again, from the day the contract ends, for as long again. Pure (builds, does not store). */
export function renewalOffer(g: GameState, c: Contract): ContractOffer | null {
  if (c.pattern.kind !== 'base' || c.product.kind !== 'wet') return null;
  const len = c.end - c.start;
  const start = c.end;
  const end = c.end + len;
  const months = len / (30 * DAY);
  const estBH = Math.round(c.pattern.targetBH * months);
  const was = g.offers[c.offerId];
  return {
    id: `${c.id}-renew`,
    archetype: c.archetype,
    clientId: c.clientId,
    ...(c.broker ? { broker: c.broker } : {}),
    title: c.title,
    blurb: `Renewal: the same aircraft and terms from ${fmtDay(start)}.`,
    product: { ...c.product },
    requirements: structuredClone(c.requirements),
    pattern: { ...c.pattern, from: start, to: end },
    start,
    end,
    created: g.now,
    expires: Math.max(g.now + 7 * DAY, c.end - 14 * DAY),
    urgency: 'normal',
    penalties: structuredClone(c.penalties),
    payment: structuredClone(c.payment),
    effects: structuredClone(c.effects),
    risk: was ? { ...was.risk } : { payment: 0, disruption: 0, politics: 0, permit: 0 },
    estBH,
    estValue: Math.round(c.product.ratePerBH * Math.max(estBH, c.product.mghPerMonth * months)),
    floor: 1,
    status: 'open',
    pin: c.pattern.base,
    hook: 'Renewal at the same terms',
    firstRefusal: true,
    repeatOf: c.id,
  };
}

/** Daily: the 60-day reminder, once per contract (it also takes the repeat roll, so no second repeat offer). */
export function dailyRenewals(g: GameState): void {
  for (const c of Object.values(g.contracts)) {
    if (c.renewalOffer !== undefined || c.repeatRolled || !renewable(c) || c.end - g.now > RENEW_DAYS * DAY || c.end <= g.now) continue;
    c.repeatRolled = true;
    const cl = g.clients[c.clientId];
    const o = repeatHit(g, c.id) ? renewalOffer(g, c) : null;
    if (!o || g.offers[o.id]) {
      c.renewalOffer = '';
      pushMessage(g, { tone: 'info', cat: 'commercial', title: `${c.title} ends ${fmtDay(c.end)}`, body: `${cl?.name ?? 'The client'} has not asked to renew. The aircraft is free from then.`, ref: { kind: 'contract', id: c.id }, topic: 'renewal', cue: null });
      continue;
    }
    g.offers[o.id] = o;
    c.renewalOffer = o.id;
    pushMessage(g, { tone: 'good', cat: 'commercial', title: `${cl?.name ?? 'The client'} wants to renew`, body: `${c.title} ends ${fmtDay(c.end)}. Same aircraft, same terms, for as long again. Renew before ${fmtDay(o.expires)}.`, ref: { kind: 'offer', id: o.id }, topic: 'renewal', cue: null });
  }
}

/** The open renewal of a contract, if any. */
export function openRenewal(g: GameState, contractId: string): ContractOffer | null {
  const id = g.contracts[contractId]?.renewalOffer;
  const o = id ? g.offers[id] : undefined;
  return o && (o.status === 'open' || o.status === 'countered') ? o : null;
}

/** One tap: sign the renewal with the contract's own aircraft. */
export function renewContract(g: GameState, contractId: string): ActionResult<{ contractId: string }> {
  const c = g.contracts[contractId];
  const o = openRenewal(g, contractId);
  if (!c || !o) return { ok: false, error: 'No renewal on the table' };
  return acceptOffer(g, o.id, [...c.aircraftIds]);
}
