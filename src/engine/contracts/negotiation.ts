// v0.26 negotiation: a counter-offer is a short haggle of up to three rounds. The client has a style and a situation
// the player reads as hints (urgency, rivals, season, budget, relation, client type), never as numbers. Each round we
// send a price and a few terms (MGH, positioning, cancellation, deposit); the client answers with a yes (sometimes to
// a bold ask), meets us partway, says yes with a condition, stands firm, threatens to go to a rival by a deadline, or
// walks away. Engine RNG only; the signing goes through acceptOffer with the price and terms on the table.

import { pushMessage } from '../core/messages';
import { requestPause } from '../core/pause';
import { schedule } from '../core/queue';
import { next, range } from '../core/rng';
import { DAY, fmtDay, fmtTime, toDate } from '../core/time';
import { clamp } from '../core/util';
import type { ClientKind, ContractOffer, GameState, Minute, Product } from '../core/types';
import { acceptOffer, askingPrice, closeOffer, setPrice } from './accept';
import { answerBy, counterBase, leftOf } from './counter';
import { rivalFor } from './clients';
import { bumpClient, levelOf } from './relations';
import { rivalTakes } from './rivals';

/** Terms traded besides the price. 1 = we ask (worth something to us), −1 = we give (eases the client). */
export interface NegTerms {
  /** Wet: monthly guaranteed hours +15 % (ask) or −15 % (give). */
  mgh?: 1 | -1;
  /** Wet: positioning billed to the client (ask, when it is not) or flown at our cost (give, when it is billed). */
  pos?: 1 | -1;
  /** Softer cancellation penalties for us (half the scale): ask only. */
  cancel?: 1;
}

export type NegReplyKind = 'accepted' | 'halfway' | 'condition' | 'refused' | 'threat' | 'walked';

export interface NegLogEntry {
  t: Minute;
  who: 'us' | 'them';
  price: number;
  terms?: NegTerms;
  kind?: NegReplyKind;
}

/** The share of the guaranteed hours a 'more MGH' / 'less MGH' move changes. */
export const MGH_STEP = 0.15;
/** What each move is worth on the client's side, as a share of the price (asks count as a higher price). */
export const TERM_WEIGHT = { mghUp: 0.04, mghDown: -0.03, posUp: 0.03, posDown: -0.025, cancel: 0.02 } as const;
/** Rounds of our proposals before the client's answer is final. */
export const MAX_ROUNDS = 3;

export type NegStyle = 'rush' | 'shopper' | 'byTheBook' | 'budget' | 'loyal' | 'open';
export const NEG_STYLE_NAME: Record<NegStyle, string> = {
  rush: 'In a rush', shopper: 'Shops around', byTheBook: 'By the book', budget: 'Tight budget', loyal: 'Loyal', open: 'Open to talk',
};

export interface Tell {
  text: string;
  /** good = helps us push, bad = they have the upper hand. */
  tone: 'good' | 'bad' | 'info';
}

export interface NegProfile {
  style: NegStyle;
  /** Hidden: how far over the asking value the client would go (0.2 = 20 %). */
  room: number;
  /** Hidden: patience 0–1 at the start (mood falls with each push). */
  patience: number;
  rival: boolean;
  tells: Tell[];
}

const KIND_ROOM: Partial<Record<ClientKind, number>> = { sports: 0.02, music: 0.02, corporate: 0.02, government: -0.02, tourOperator: -0.01 };

/** The client's negotiating style and situation for this offer. Pure. */
export function negProfile(g: GameState, o: ContractOffer): NegProfile {
  const cl = g.clients[o.clientId];
  const kind = cl?.kind;
  const lvl = levelOf(g, cl);
  const days = (o.start - g.now) / DAY;
  const b = o.rivalBid;
  const rival = !!b && !o.firstRefusal && b.at > g.now && b.at < Math.max(o.expires, o.counter?.replyAt ?? 0) + 1;
  const m = toDate(o.start).getUTCMonth();
  const tight = m >= 4 && m <= 8;
  const slack = m === 0 || m === 1 || m === 10;
  const broker = !!o.broker || kind === 'broker';
  const floor = o.floor + (o.depositAsk?.floorDelta ?? 0);
  let room = floor - 1 + 0.08 + (o.urgency === 'urgent' ? 0.16 : o.urgency === 'short' ? 0.05 : 0) + (tight ? 0.03 : slack ? -0.02 : 0) - (rival ? 0.03 : 0)
    + (lvl === 'partner' ? 0.03 : lvl === 'trusted' ? 0.02 : lvl === 'unhappy' ? -0.03 : 0) + (KIND_ROOM[kind ?? 'airline'] ?? 0);
  room = clamp(room, 0.04, 0.4);
  const loyal = lvl === 'trusted' || lvl === 'partner';
  const patience = clamp(0.55 + (loyal ? 0.2 : 0) - (broker ? 0.15 : 0) - (rival ? 0.1 : 0) + (kind === 'government' ? 0.1 : 0) - (lvl === 'unhappy' ? 0.15 : 0), 0.15, 0.9);
  const style: NegStyle = o.urgency === 'urgent' ? 'rush' : broker ? 'shopper' : kind === 'government' ? 'byTheBook' : loyal ? 'loyal' : o.floor < 1.08 || kind === 'tourOperator' ? 'budget' : 'open';
  const tells: Tell[] = [];
  if (o.urgency === 'urgent') tells.push({ text: o.archetype === 'aogCover' ? 'Aircraft on the ground: they need cover now' : `Starts in ${days < 1.5 ? 'a day' : `${Math.round(days)} days`}: little time to look elsewhere`, tone: 'good' });
  else if (o.urgency === 'short') tells.push({ text: `Starts in ${Math.max(1, Math.round(days))} days`, tone: 'good' });
  if (rival) tells.push({ text: 'Another operator is quoting', tone: 'bad' });
  if (o.firstRefusal) tells.push({ text: 'They asked us first', tone: 'good' });
  if (tight) tells.push({ text: 'Summer peak: spare aircraft are scarce', tone: 'good' });
  else if (slack) tells.push({ text: 'Quiet season: plenty of spare aircraft', tone: 'bad' });
  if (floor >= 1.13) tells.push({ text: 'Their budget has some room', tone: 'good' });
  else if (floor < 1.08) tells.push({ text: 'Their budget looks tight', tone: 'bad' });
  if (loyal) tells.push({ text: 'They know and trust us', tone: 'good' });
  else if (lvl === 'unhappy') tells.push({ text: 'They are unhappy with us', tone: 'bad' });
  else if (lvl === 'new') tells.push({ text: 'New to us', tone: 'info' });
  if (broker) tells.push({ text: 'A broker: walks fast to another quote', tone: 'bad' });
  if (kind === 'government') tells.push({ text: 'Government: a fixed budget line, slow to walk', tone: 'info' });
  return { style, room, patience, rival, tells };
}

/** The moves this offer allows (wet: MGH and positioning; any flown job: cancellation). Pure. */
export function termOptions(o: Pick<ContractOffer, 'product' | 'penalties'>): { mgh: boolean; pos: 1 | -1 | null; cancel: boolean } {
  const p = o.product;
  return {
    mgh: p.kind === 'wet' && p.mghPerMonth > 0,
    pos: p.kind === 'wet' ? (p.positioningBillable ? -1 : 1) : null,
    cancel: p.kind !== 'dry' && o.penalties.cancelScale.some(([, f]) => f > 0),
  };
}

/** The moves on this offer, from its original terms (a client's proposal on the table may have changed them). Pure. */
export function offerTermOptions(o: ContractOffer): ReturnType<typeof termOptions> {
  const k = o.counter;
  const p = o.product;
  if (!k?.orig) return termOptions(o);
  const penalties = { ...o.penalties, cancelScale: k.orig.cancel };
  return termOptions({ product: p.kind === 'wet' ? { ...p, mghPerMonth: k.orig.mgh ?? p.mghPerMonth, positioningBillable: k.orig.pos ?? p.positioningBillable } : p, penalties });
}

/** What our terms add to the client's side of the price (asks +, gives −). Pure. */
export function termsWeight(t: NegTerms | undefined): number {
  if (!t) return 0;
  const W = TERM_WEIGHT;
  return (t.mgh === 1 ? W.mghUp : t.mgh === -1 ? W.mghDown : 0) + (t.pos === 1 ? W.posUp : t.pos === -1 ? W.posDown : 0) + (t.cancel ? W.cancel : 0);
}

/** The offer's original terms, kept from the first round (old saves: the terms on the offer). */
function origOf(o: ContractOffer): NonNullable<NonNullable<ContractOffer['counter']>['orig']> {
  const k = o.counter!;
  if (!k.orig) {
    const p = o.product;
    k.orig = { cancel: o.penalties.cancelScale.map(([a, b]) => [a, b] as [number, number]), ...(p.kind === 'wet' ? { mgh: p.mghPerMonth, pos: p.positioningBillable } : {}) };
  }
  return k.orig;
}

/** Puts the price and terms on the offer (what a signing then takes), from the original terms. */
export function applyTerms(o: ContractOffer, price: number, t: NegTerms | undefined): void {
  const orig = origOf(o);
  setPrice(o, price);
  const p = o.product;
  if (p.kind === 'wet') {
    const mgh = orig.mgh ?? p.mghPerMonth;
    p.mghPerMonth = Math.round(mgh * (1 + MGH_STEP * (t?.mgh ?? 0)));
    p.positioningBillable = t?.pos === 1 ? true : t?.pos === -1 ? false : orig.pos ?? p.positioningBillable;
  }
  o.penalties.cancelScale = orig.cancel.map(([d, f]) => [d, t?.cancel ? Math.round(f * 500) / 1000 : f] as [number, number]);
}

export interface NegOdds {
  accept: number;
  halfway: number;
  condition: number;
  refused: number;
  threat: number;
  walked: number;
}

/** The client's mood now: its patience, less what our pushing cost (0–1). */
export const moodOf = (g: GameState, o: ContractOffer): number => o.counter?.mood ?? negProfile(g, o).patience;

export const moodLabel = (m: number): { text: string; tone: 'good' | 'warn' | 'bad' } =>
  m >= 0.65 ? { text: 'Keen', tone: 'good' } : m >= 0.45 ? { text: 'Open', tone: 'good' } : m >= 0.28 ? { text: 'Guarded', tone: 'warn' } : { text: 'Losing patience', tone: 'bad' };

/** The comparison value of a proposal: its price over the asking price (round one's), plus its terms. Pure. */
export function proposalRatio(o: ContractOffer, price: number, t: NegTerms | undefined): number {
  const base = o.counter?.base ?? counterBase(o);
  return price / Math.max(1, base) + termsWeight(t);
}

/**
 * The client's answer odds for a proposal at `ratio` (proposalRatio) in round `round`. At or under the asking value:
 * always yes (and we are bound). Inside the client's hidden room the yes share falls as the ask grows and a partway
 * answer takes most of the rest; past it a rush client still sometimes takes a bold ask, the rest stand firm, threaten
 * with a rival, or walk. Mood and later rounds make walking likelier. Pure.
 */
export function negOdds(pr: Pick<NegProfile, 'style' | 'room' | 'rival'>, ratio: number, mood: number, round: number, opts: { condition?: boolean; acceptDelta?: number } = {}): NegOdds {
  if (ratio <= 1 + 1e-9) return { accept: 1, halfway: 0, condition: 0, refused: 0, threat: 0, walked: 0 };
  const x = (ratio - 1) / Math.max(0.02, pr.room);
  const n = Math.max(0, round - 1);
  const rush = pr.style === 'rush';
  let accept: number, walk: number, threat: number, cond: number, half: number;
  if (x <= 1) {
    accept = clamp(0.85 - 0.55 * x + 0.12 * (mood - 0.5) + (rush ? 0.08 : 0) - 0.05 * n, 0.05, 0.95);
    walk = 0.005 + 0.05 * x * (1 - mood) + 0.03 * n;
    threat = (pr.rival ? 0.12 : 0.04) * x;
    cond = opts.condition ? 0.16 * x : 0;
    half = pr.style === 'byTheBook' ? 0.4 : 0.75;
  } else {
    const e = x - 1;
    accept = rush ? clamp(0.24 - 0.35 * e + 0.1 * (mood - 0.5), 0.02, 0.26) : clamp(0.06 - 0.1 * e, 0, 0.06);
    walk = clamp(0.16 + 0.5 * e + 0.25 * (1 - mood) + 0.05 * n + (pr.style === 'shopper' ? 0.1 : 0), 0, 0.85);
    threat = pr.rival ? 0.2 : 0.08;
    cond = opts.condition ? 0.05 : 0;
    half = 0.5;
  }
  if (opts.acceptDelta) accept = clamp(accept + opts.acceptDelta, 0.02, 0.95);
  if (pr.style === 'byTheBook') threat *= 0.3;
  if (pr.style === 'loyal') walk *= 0.5;
  // Accept first, then the rest share what is left in proportion.
  const rest = Math.max(0, 1 - accept);
  const raw = { walk, threat, cond, mid: 1 };
  const fixed = Math.min(rest, raw.walk + raw.threat + raw.cond);
  const scale = raw.walk + raw.threat + raw.cond > 0 ? fixed / (raw.walk + raw.threat + raw.cond) : 0;
  const left = rest - fixed;
  return { accept, walked: walk * scale, threat: threat * scale, condition: cond * scale, halfway: left * half, refused: left * (1 - half) };
}

/** A rough chance of losing the deal on this proposal (walk-away, a rival's threat counted half), for the risk meter. Pure. */
export function lossRisk(g: GameState, o: ContractOffer, price: number, t: NegTerms | undefined): number {
  const pr = negProfile(g, o);
  const d = negOdds(pr, proposalRatio(o, price, t), moodOf(g, o), (o.counter?.round ?? 0) + 1, { condition: true, acceptDelta: o.depositAsk?.acceptDelta });
  return clamp(d.walked + d.threat * 0.5 + (pr.rival ? 0.05 : 0), 0, 1);
}

export const riskLabel = (r: number): { text: string; tone: 'good' | 'warn' | 'bad'; level: number } =>
  r < 0.06 ? { text: 'Safe', tone: 'good', level: 1 } : r < 0.15 ? { text: 'Some risk', tone: 'warn', level: 2 } : r < 0.3 ? { text: 'Risky', tone: 'warn', level: 3 } : r < 0.5 ? { text: 'Very risky', tone: 'bad', level: 4 } : { text: 'Likely to lose it', tone: 'bad', level: 5 };

const step = (p: Product) => (p.kind === 'wet' ? 5 : p.kind === 'charter' ? 100 : 50);
const roundTo = (p: Product, v: number) => Math.round(v / step(p)) * step(p);
const money = (p: Product, v: number): string => {
  const s = `$${Math.round(v).toLocaleString('en-US')}`;
  return p.kind === 'wet' ? `${s}/BH` : p.kind === 'dry' ? `${s}/month` : s;
};

/** Plain words for a set of terms ('MGH +15 %, positioning paid'). */
export function termsText(o: Pick<ContractOffer, 'product'>, t: NegTerms | undefined): string {
  if (!t) return '';
  const out: string[] = [];
  if (t.mgh === 1) out.push('more guaranteed hours');
  if (t.mgh === -1) out.push('fewer guaranteed hours');
  if (t.pos === 1) out.push('positioning paid');
  if (t.pos === -1) out.push('positioning on us');
  if (t.cancel) out.push('softer cancellation');
  void o;
  return out.join(', ');
}

/** The condition a client sets on a yes: it drops one of our asks, or asks a give. Null when it has nothing to ask. */
function conditionFor(o: ContractOffer, t: NegTerms | undefined): NegTerms | null {
  const cur: NegTerms = { ...(t ?? {}) };
  if (cur.mgh === 1) return { ...cur, mgh: undefined };
  if (cur.pos === 1) return { ...cur, pos: undefined };
  if (cur.cancel) return { ...cur, cancel: undefined };
  const opt = termOptions(o);
  if (opt.pos === -1 && cur.pos === undefined) return { ...cur, pos: -1 };
  if (opt.mgh && cur.mgh === undefined) return { ...cur, mgh: -1 };
  return null;
}

const clean = (t: NegTerms | undefined): NegTerms | undefined => {
  if (!t) return undefined;
  const r: NegTerms = {};
  if (t.mgh) r.mgh = t.mgh;
  if (t.pos) r.pos = t.pos;
  if (t.cancel) r.cancel = 1;
  return Object.keys(r).length ? r : undefined;
};

/** How long the client gives us to answer after each reply (game minutes), before the offer's own clock. */
const answerWindow = (o: ContractOffer): number => (o.urgency === 'urgent' ? 120 : o.urgency === 'short' ? 8 * 60 : 24 * 60);

/**
 * The client's answer to our proposal ('offer.reply'): signs, puts its own proposal on the table, stands firm,
 * sets a rival deadline, or walks. `noPaint`: the counter drops a client paint (no partway answer then).
 */
export function negotiationReply(g: GameState, o: ContractOffer, noPaint: boolean): void {
  const k = o.counter!;
  const client = g.clients[o.clientId]?.name ?? 'The client';
  k.round ??= 1;
  k.base ??= counterBase(o);
  origOf(o);
  const pr = negProfile(g, o);
  const mood = k.mood ?? pr.patience;
  const terms = clean(k.terms);
  const ratio = proposalRatio(o, k.price, terms);
  const cond = conditionFor(o, terms);
  const odds = negOdds(pr, ratio, mood, k.round, { condition: !!cond && !noPaint, acceptDelta: o.depositAsk?.acceptDelta });
  if (noPaint) {
    odds.refused += odds.halfway + odds.condition;
    odds.halfway = odds.condition = 0;
  }
  const x = (ratio - 1) / Math.max(0.02, pr.room);
  k.mood = clamp(mood - 0.08 - 0.22 * clamp(x, 0, 1.5), 0, 1);
  const log = (k.log ??= []);
  const r = next(g);
  const final = k.round >= MAX_ROUNDS;
  const until = () => `${fmtDay(o.expires)} ${fmtTime(o.expires)} UTC`;
  const table = (price: number, t: NegTerms | undefined, kind: NegReplyKind) => {
    k.theirs = { price, ...(t ? { terms: t } : {}) };
    k.table = true;
    applyTerms(o, price, t);
    log.push({ t: g.now, who: 'them', price, ...(t ? { terms: t } : {}), kind });
  };
  const reopen = (window = answerWindow(o)): boolean => {
    o.status = 'open';
    o.expires = Math.min(g.now + leftOf(o), g.now + window, answerBy(g, o, k.aircraftIds ?? [], k.paint !== false, k.cabin));
    if (o.expires > g.now + 10) {
      schedule(g, o.expires, 'offer.expire', o.id);
      return true;
    }
    lose(`They wouldn't take our counter and the job couldn't wait any longer.`);
    return false;
  };
  const lose = (why: string) => {
    k.result = 'walked';
    closeOffer(g, o, 'lost', rivalFor(g, o)?.name ?? 'a rival operator');
    o.lostWhy = 'took it when we kept haggling';
    pushMessage(g, { tone: 'info', cat: 'commercial', title: `${client} went elsewhere: ${o.title}`, body: `${why} ${o.lostTo} is flying it.`, ref: { kind: 'offer', id: o.id }, cue: 'counterReply' });
  };
  // 1. Yes: signed at our proposal (bound, even under the asking price).
  if (r < odds.accept) {
    k.result = 'accepted';
    if (ratio > 1 + pr.room) k.bold = true;
    applyTerms(o, noPaint && o.paint?.required ? k.price * (1 - o.paint.declinePct) : k.price, terms);
    log.push({ t: g.now, who: 'them', price: k.price, ...(terms ? { terms } : {}), kind: 'accepted' });
    o.status = 'open';
    o.expires = Math.max(o.expires, g.now + 1);
    const res = acceptOffer(g, o.id, k.aircraftIds ?? [], { paint: !noPaint, cabin: k.cabin, crewExtra: k.crewExtra, priced: true });
    if (res.ok) {
      const tt = termsText(o, terms);
      const head = k.bold ? `Bold ask accepted: ${o.title}` : `Counter accepted: ${o.title}`;
      const body = `${client} agreed to ${money(o.product, askingPrice(o))}${tt ? ` with ${tt}` : ''}${noPaint ? ', without their colours on the aircraft' : ''}.${k.bold ? ' They needed it badly.' : ''} The contract is signed.`;
      pushMessage(g, { tone: 'good', cat: 'commercial', title: head, body, ref: { kind: 'contract', id: res.data!.contractId }, cue: 'counterReply' });
    } else {
      closeOffer(g, o, 'lost', rivalFor(g, o)?.name ?? 'a rival operator');
      pushMessage(g, { tone: 'warn', cat: 'commercial', title: `Deal fell through: ${o.title}`, body: `${client} accepted, but we can no longer fly it (${res.error}). ${o.lostTo} stepped in.`, ref: { kind: 'offer', id: o.id }, cue: 'counterReply' });
    }
    return;
  }
  // 2. Walk away: the deal is gone and the relation takes a dent.
  if (r < odds.accept + odds.walked) {
    log.push({ t: g.now, who: 'them', price: 0, kind: 'walked' });
    const dent = -Math.round(2 + 4 * clamp(x, 0, 1.5));
    bumpClient(g, o.clientId, dent, `We pushed too hard on ${o.title}`);
    lose(x > 1 ? 'Our ask was too far from their budget.' : 'They ran out of patience with our haggling.');
    k.result = 'walked';
    return;
  }
  const prevTheirs = k.theirs?.price ?? k.base;
  // 3. A rival threat: their price stands (or a small move) until a short deadline, then a rival signs.
  if (r < odds.accept + odds.walked + odds.threat) {
    const rv = (o.rivalBid && g.rivals.find((x2) => x2.id === o.rivalBid!.rivalId)) || rivalFor(g, o);
    const price = roundTo(o.product, prevTheirs + (k.price - prevTheirs) * 0.2);
    table(price, k.theirs?.terms, 'threat');
    k.result = 'threat';
    k.threat = rv?.name ?? 'a rival operator';
    const win = o.urgency === 'urgent' ? 60 : o.urgency === 'short' ? 4 * 60 : 8 * 60;
    if (!reopen(win)) return;
    const msg = `${k.threat} offered to fly it. ${client} holds ${money(o.product, price)} for us until ${until()}, then signs with them.`;
    pushMessage(g, { tone: 'warn', cat: 'commercial', title: `${client}: match it or lose it: ${o.title}`, body: msg, ref: { kind: 'offer', id: o.id }, problem: { kind: 'counterExpiry', ref: { kind: 'offer', id: o.id } }, hurt: { money: o.estValue, pax: 0, delayMin: 0, level: 'high' }, cue: 'counterReply' });
    requestPause('urgentOffer');
    return;
  }
  // 4. Yes with a condition: our price, but one of our asks dropped or a give added.
  if (cond && r < odds.accept + odds.walked + odds.threat + odds.condition) {
    table(k.price, clean(cond), 'condition');
    k.result = 'condition';
    if (!reopen()) return;
    const what = cond.mgh === undefined && terms?.mgh === 1 ? 'the usual guaranteed hours' : cond.pos === undefined && terms?.pos === 1 ? 'positioning at our cost' : cond.cancel === undefined && terms?.cancel ? 'the usual cancellation terms' : cond.pos === -1 ? 'positioning at our cost' : 'fewer guaranteed hours';
    pushMessage(g, {
      tone: 'warn', cat: 'commercial', title: `${client} says yes, with a condition: ${o.title}`,
      body: `${money(o.product, k.price)} is fine if we accept ${what}. Answer by ${until()}${final ? '' : ', or counter again'}.`,
      ref: { kind: 'offer', id: o.id }, problem: { kind: 'counterExpiry', ref: { kind: 'offer', id: o.id } }, hurt: { money: o.estValue, pax: 0, delayMin: 0, level: 'high' }, cue: 'counterReply',
    });
    if (o.urgency === 'urgent') requestPause('urgentOffer');
    return;
  }
  // 5. Partway: they move toward us (never past their own room).
  if (r < odds.accept + odds.walked + odds.threat + odds.condition + odds.halfway) {
    const share = range(g, 0.4, 0.7);
    const cap = k.base * (1 + pr.room * 0.95);
    const price = roundTo(o.product, Math.min(cap, prevTheirs + (k.price - prevTheirs) * share));
    if (price > prevTheirs) {
      const was = money(o.product, prevTheirs);
      table(price, k.theirs?.terms, 'halfway');
      k.result = 'halfway';
      k.offer = price;
      if (!reopen()) return;
      pushMessage(g, {
        tone: 'warn', cat: 'commercial', title: `${client} met us partway: ${o.title}`,
        body: `They won't take our ${money(o.product, k.price)}, but move from ${was} to ${money(o.product, price)}. Accept by ${until()}${final ? ', or let it go' : ', counter again, or let it go'}.`,
        ref: { kind: 'offer', id: o.id }, problem: { kind: 'counterExpiry', ref: { kind: 'offer', id: o.id } }, hurt: { money: o.estValue, pax: 0, delayMin: 0, level: 'high' }, cue: 'counterReply',
      });
      if (o.urgency === 'urgent') requestPause('urgentOffer');
      return;
    }
  }
  // 6. Firm: what they had on the table stands.
  k.result = 'refused';
  log.push({ t: g.now, who: 'them', price: prevTheirs, kind: 'refused' });
  if (!reopen()) return;
  pushMessage(g, { tone: 'info', cat: 'commercial', title: `Counter refused: ${o.title}`, body: `${client} won't move. ${money(o.product, askingPrice(o))} stands until ${until()}.`, ref: { kind: 'offer', id: o.id }, cue: 'counterReply' });
  if (o.urgency === 'urgent') requestPause('urgentOffer');
}

/**
 * When a rival is quoting and its decision would land before the client's answer, the client usually hurries its
 * reply to beat it (80 %, engine RNG); otherwise the rival may sign while we wait. Returns the reply time to use.
 */
export function hurryReply(g: GameState, o: ContractOffer, replyAt: Minute): Minute {
  const b = o.rivalBid;
  if (!b || o.firstRefusal || b.at <= g.now || b.at >= replyAt) return replyAt;
  if (next(g) >= 0.8) return replyAt;
  return Math.max(g.now + 15, b.at - 15 - Math.floor(next(g) * 45));
}

/** May the player send another round now? Pure. */
export function canCounterAgain(o: ContractOffer): boolean {
  const k = o.counter;
  if (!k) return o.status === 'open';
  return o.status === 'open' && !!k.result && k.result !== 'accepted' && k.result !== 'walked' && (k.round ?? 1) < MAX_ROUNDS;
}

/** A rival threat's deadline passed with no answer: that rival signs (offers.ts onOfferExpire). */
export function threatLapse(g: GameState, o: ContractOffer): boolean {
  const k = o.counter;
  if (!k || k.result !== 'threat' || !k.threat) return false;
  const rv = g.rivals.find((r) => r.name === k.threat && (r.status ?? 'active') === 'active');
  if (rv) rivalTakes(g, o, rv, 'matched the client when we did not answer');
  else closeOffer(g, o, 'lost', k.threat);
  pushMessage(g, { tone: 'info', cat: 'commercial', title: `${k.threat} took it: ${o.title}`, body: `${g.clients[o.clientId]?.name ?? 'The client'} waited for our answer until the deadline, then signed with ${k.threat}.`, ref: { kind: 'offer', id: o.id }, cue: null });
  return true;
}

/** Load (pre-0.26 saves): a counter's round, base price and table flag. */
export function loadNegotiation(g: GameState): void {
  for (const o of Object.values(g.offers)) {
    const k = o.counter;
    if (!k) continue;
    k.round ??= 1;
    if (k.base === undefined && (o.status === 'open' || o.status === 'countered')) k.base = k.result === 'halfway' && k.offer ? Math.max(1, 2 * k.offer - k.price) : counterBase(o);
    if (k.result === 'halfway') k.table ??= true;
  }
}
