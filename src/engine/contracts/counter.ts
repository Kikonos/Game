// Counter-offers (v0.5.2): reply timing, the client's odds and the card/inbox wording. The client always answers
// before the offer lapses: its expiry clock is paused while a counter is pending and resumes on the reply.

import { int } from '../core/rng';
import { fmtDay, fmtTime } from '../core/time';
import { clamp } from '../core/util';
import type { ContractOffer, GameState, Minute, Product } from '../core/types';
import { askingPrice } from './accept';
import { feasibility } from './feasibility';
import { termsProduct } from './cabinTerms';

/** Client leverage-for-us: urgent jobs need an answer now (1), short notice some (0.5), normal none. */
export const leverage = (o: Pick<ContractOffer, 'urgency'>): number => (o.urgency === 'urgent' ? 1 : o.urgency === 'short' ? 0.5 : 0);

/** Reply delay (minutes, engine RNG): urgent 1–3 h, short notice 3–8 h, normal 16–30 h (about a day). */
export function replyDelay(g: GameState, o: Pick<ContractOffer, 'urgency'>): number {
  return o.urgency === 'urgent' ? int(g, 60, 180) : o.urgency === 'short' ? int(g, 180, 480) : int(g, 16 * 60, 30 * 60);
}

/**
 * The latest moment a deal is still workable: the first departure of the job on the countered aircraft (the
 * positioning leg in, planned as late as possible, else the job's start). Replies and the reopened clock stay
 * before it, so an answer never leaves an offer open past the job's start. Pure.
 */
export function answerBy(g: GameState, o: ContractOffer, aircraftIds: string[], paint = true, cabin?: boolean): Minute {
  let t = o.start;
  for (const id of aircraftIds) {
    if (!g.fleet[id]) continue;
    // v0.12.1 the countered cabin choice (a refit before the start moves the positioning).
    const d = feasibility(g, o.id, id, { paint, cabin }).positionIn[0]?.std;
    if (d !== undefined) t = Math.min(t, d);
  }
  return t;
}

/** Reply time for a counter sent now: the client's delay, capped an hour before answerBy (at least 15 min away). */
export function replyTime(g: GameState, o: ContractOffer, aircraftIds: string[], paint = true, cabin?: boolean): Minute {
  const delay = replyDelay(g, o);
  return g.now + Math.min(delay, Math.max(15, answerBy(g, o, aircraftIds, paint, cabin) - 60 - g.now));
}

/**
 * The counter's comparison price: the asking price, without the client's paint when the counter drops it, and
 * v0.12.1 without an optional cabin the counter declines (the price the player saw on the Accept button).
 */
export function counterBase(o: ContractOffer): number {
  const noPaint = !!o.paint && o.counter?.paint === false && !o.paint.required;
  return askingPrice({ product: termsProduct(o, { paint: !noPaint, cabin: o.counter?.cabin }) });
}

/** v0.12.1 the rate lift a countered client-paid extra crew adds at signing (1 when none): the stepper shows it. */
export function counterLift(o: Pick<ContractOffer, 'counter' | 'requirements'>): number {
  const paid = o.requirements.extraCabinPaid, x = o.counter?.crewExtra;
  return paid && x && x.cabin >= o.requirements.extraCabin + paid.n ? 1 + paid.pct : 1;
}

export interface CounterOdds {
  accept: number;
  halfway: number;
  refuse: number;
}

/**
 * The client's answer odds for a counter at `ratio` × asking. Under the asking price: always yes. Inside the hidden
 * walk-away (`floor`, stretched for urgent clients) the yes share falls as the ask grows and "meet halfway" takes
 * most of the rest; beyond it a yes is rare. Urgent and short-notice clients concede more. Pure.
 */
export function counterOdds(o: Pick<ContractOffer, 'urgency' | 'floor'> & { depositAsk?: ContractOffer['depositAsk'] }, ratio: number, halfwayOk = true): CounterOdds {
  if (ratio <= 1) return { accept: 1, halfway: 0, refuse: 0 };
  const L = leverage(o);
  // v0.16 a deposit under the client's norm eases its walk-away floor; one above it lowers the yes share (engine/finance).
  const dep = o.depositAsk;
  const floor = o.floor + (dep?.floorDelta ?? 0);
  const x = (ratio - 1) / Math.max(0.01, floor + 0.06 * L - 1);
  let accept = x <= 1 ? clamp(0.8 - 0.7 * x + 0.15 * L, 0.02, 0.95) : clamp(0.08 + 0.1 * L - 0.08 * (x - 1), 0, 0.2);
  if (dep?.acceptDelta) accept = clamp(accept + dep.acceptDelta, 0.02, 0.95);
  const h = halfwayOk ? clamp(0.7 + 0.2 * L - 0.3 * Math.max(0, x - 1), 0.15, 0.9) : 0;
  const halfway = (1 - accept) * h;
  return { accept, halfway, refuse: Math.max(0, 1 - accept - halfway) };
}

/** Halfway between the asking price and our counter, rounded like the market quotes (per BH: $5, totals: $100). */
export function halfwayPrice(p: Product, asking: number, counter: number): number {
  const mid = (asking + counter) / 2;
  const step = p.kind === 'wet' ? 5 : p.kind === 'charter' ? 100 : 50;
  return Math.round(mid / step) * step;
}

/** Expiry minutes left that the paused clock keeps (old saves: what was left when the counter was sent, ≥ 2 h). */
export const leftOf = (o: ContractOffer): number => o.counter?.left ?? Math.max(120, o.expires - (o.counter?.at ?? o.expires));

export interface CounterView {
  state: 'pending' | 'accepted' | 'refused' | 'halfway' | 'condition' | 'threat' | 'walked';
  /** v0.26 the round (1–3) and whether another may be sent. */
  round: number;
  again: boolean;
  /** Our counter, and the price now on the table (the halfway price after 'halfway'), in counter units. */
  price: number;
  asking: number;
  /** Pending: when the client answers. */
  replyBy: Minute | null;
  /** When the offer lapses (paused while pending: now + the time left). */
  expiresAt: Minute;
  /** Card line. */
  text: string;
  tone: 'info' | 'good' | 'warn' | 'bad';
}

const money = (p: Product, v: number): string => {
  const k = v >= 10_000 ? `$${(v / 1000).toFixed(v >= 100_000 ? 0 : 1).replace(/\.0$/, '')}K` : `$${Math.round(v).toLocaleString('en-US')}`;
  return p.kind === 'wet' ? `${k}/BH` : p.kind === 'dry' ? `${k}/month` : k;
};
const when = (t: Minute) => `${fmtDay(t)} ${fmtTime(t)} UTC`;

/** Offer-card status of the counter (null when none). Pure. */
export function counterView(g: GameState, offerId: string): CounterView | null {
  const o = g.offers[offerId];
  const k = o?.counter;
  if (!o || !k) return null;
  const asking = askingPrice(o);
  const round = k.round ?? 1;
  const open = o.status === 'open';
  const again = open && !!k.result && k.result !== 'accepted' && k.result !== 'walked' && k.result !== 'threat' && round < 3;
  const base = { price: k.price, asking, round, again };
  if (o.status === 'countered' && !k.result) {
    const expiresAt = g.now + leftOf(o);
    return { ...base, state: 'pending', replyBy: k.replyAt, expiresAt, text: `${round > 1 ? `Round ${round}: ` : 'Counter '}${money(o.product, k.price)}${o.depositAsk ? ` · deposit ${Math.round(o.depositAsk.pct * 100)} %` : ''} sent · reply by ${when(k.replyAt)} · clock paused`, tone: 'info' };
  }
  const client = g.clients[o.clientId]?.name ?? 'The client';
  const r = k.result ?? 'refused';
  const until = `accept by ${when(o.expires)}`;
  if (r === 'halfway' || r === 'condition' || r === 'threat') {
    const text = !open ? `${client} offered ${money(o.product, asking)}`
      : r === 'halfway' ? `${client} met us partway: ${money(o.product, asking)} · ${until}`
        : r === 'condition' ? `${client}: yes at ${money(o.product, asking)}, with a condition · ${until}`
          : `${client}: ${money(o.product, asking)} or ${k.threat ?? 'a rival'} gets it · by ${when(o.expires)}`;
    return { ...base, state: r, replyBy: null, expiresAt: o.expires, tone: open ? (r === 'threat' ? 'bad' : 'warn') : 'info', text };
  }
  if (r === 'accepted') return { ...base, state: 'accepted', replyBy: null, expiresAt: o.expires, text: `Counter ${money(o.product, k.price)} accepted`, tone: 'good' };
  if (r === 'walked') return { ...base, state: 'walked', replyBy: null, expiresAt: o.expires, text: `${client} walked away`, tone: 'bad' };
  return {
    ...base, state: 'refused', replyBy: null, expiresAt: o.expires, tone: open ? 'warn' : 'bad',
    text: open ? `Counter refused · ${money(o.product, asking)} stands until ${when(o.expires)}` : `Counter ${money(o.product, k.price)} refused`,
  };
}
