// v0.26 negotiation: a counter-offer is a short haggle of up to three rounds. The client has a style and a situation
// the player reads as hints (urgency, rivals, season, budget, relation, client type), never as numbers. Each round we
// send a price and a few terms (MGH, positioning, cancellation); the client answers with a yes (sometimes to a bold
// ask), meets us partway, says yes with a condition, stands firm, threatens to go to a rival by a deadline, or walks
// away. Engine RNG only; the signing goes through acceptOffer with the price and terms on the table.
//
// v0.26 round 2 (the player: "take into account the current relationship with the airline"): the client's relation
// score drives every part of it, smoothly: room, patience and walking, bold yeses, how far a partway answer moves,
// the goodwill a failed push costs. The risk meter reads a sensed room (fuzzy, an honest guess that the hints and the
// relation narrow), losses rise smoothly past the real room, a "no" and a rival's deadline bind, and terms are worth
// their real money on the job (MGH against the planned hours, positioning against the job's own empty legs).

import { pushMessage } from '../core/messages';
import { requestPause } from '../core/pause';
import { schedule } from '../core/queue';
import { next, range } from '../core/rng';
import { DAY, fmtDay, fmtTime, toDate } from '../core/time';
import { clamp, hashUnit } from '../core/util';
import type { ClientKind, ContractOffer, GameState, Minute, Product } from '../core/types';
import { acceptOffer, askingPrice, closeOffer, setPrice } from './accept';
import { brokerCut } from './billing';
import { answerBy, counterBase, leftOf } from './counter';
import { rivalFor } from './clients';
import { feasibility } from './feasibility';
import { programmeOf } from './plan';
import { productValue } from './pricing';
import { bumpClient, levelOf } from './relations';
import { rivalTakes } from './rivals';
import { setShift, shiftCost } from './dateShift';

/** Terms traded besides the price. 1 = we ask (worth something to us), −1 = we give (eases the client). */
export interface NegTerms {
  /** Wet: monthly guaranteed hours +15 % (ask) or −15 % (give). */
  mgh?: 1 | -1;
  /** Wet: positioning billed to the client (ask, when it is not) or flown at our cost (give, when it is billed). */
  pos?: 1 | -1;
  /** Softer cancellation penalties for us (half the scale): ask only. */
  cancel?: 1;
  /** v0.28.2 the job moved this many days (later +, earlier −), same length (contracts/dateShift.ts): an ask. */
  shift?: number;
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
/** The chance the client reckons we cancel a signed job: what softer cancellation terms are worth to either side. */
export const CANCEL_ODDS = 0.06;
/** Rounds of our proposals before the client's answer is final. */
export const MAX_ROUNDS = 3;

export type NegStyle = 'rush' | 'shopper' | 'byTheBook' | 'budget' | 'loyal' | 'open';
export const NEG_STYLE_NAME: Record<NegStyle, string> = {
  rush: 'In a rush', shopper: 'Shops around', byTheBook: 'By the book', budget: 'Tight budget', loyal: 'Loyal', open: 'Open to talk',
};

/** The icon a tell shows on the sheet (Negotiation.tsx). */
export type TellIcon = 'clock' | 'rival' | 'first' | 'sun' | 'snow' | 'wallet' | 'heart' | 'broker' | 'gov' | 'memory';

export interface Tell {
  /** The full sentence (tooltip). */
  text: string;
  /** One or two words on the chip. */
  short: string;
  icon: TellIcon;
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
  /** The relationship, −1 (very poor) … 0 (neutral) … 1 (strong partner): relQ of the client's relation score. */
  rel: number;
  /** What the player senses of the room: a guess off the real one (per offer), ± `fuzz` of it. */
  sensed: number;
  fuzz: number;
  tells: Tell[];
}

const KIND_ROOM: Partial<Record<ClientKind, number>> = { sports: 0.02, music: 0.02, corporate: 0.02, government: -0.02, tourOperator: -0.01 };

/** The client's relation score (−100…100) as −1…1: −40 or worse = −1, 0 = 0, 70 or better = 1, linear between. Pure. */
export const relQ = (relation: number): number => (relation >= 0 ? Math.min(1, relation / 70) : Math.max(-1, relation / 40));

/** v0.26 the relationship band of a score, for the sheet and the balance runs: poor · neutral · good · partner. Pure. */
export function relBand(relation: number): 'poor' | 'neutral' | 'good' | 'partner' {
  return relation < -10 ? 'poor' : relation < 25 ? 'neutral' : relation < 55 ? 'good' : 'partner';
}

/** We pushed this client too hard (a walk-away) in the last half year. Pure. */
const pushedBefore = (g: GameState, clientId: string): boolean =>
  (g.clients[clientId]?.log ?? []).some(([t, d, why]) => d < 0 && /pushed too hard|after their no/.test(why) && g.now - t < 180 * DAY);

/** The client's negotiating style and situation for this offer. Pure. */
export function negProfile(g: GameState, o: ContractOffer): NegProfile {
  const cl = g.clients[o.clientId];
  const kind = cl?.kind;
  const lvl = levelOf(g, cl);
  const relation = cl?.relation ?? 0;
  const q = relQ(relation);
  const qp = Math.max(0, q), qn = Math.max(0, -q);
  const days = (o.start - g.now) / DAY;
  const b = o.rivalBid;
  const rival = !!b && !o.firstRefusal && b.at > g.now && b.at < Math.max(o.expires, o.counter?.replyAt ?? 0) + 1;
  const m = toDate(o.start).getUTCMonth();
  const tight = m >= 4 && m <= 8;
  const slack = m === 0 || m === 1 || m === 10;
  const broker = !!o.broker || kind === 'broker';
  const burnt = !!cl && pushedBefore(g, cl.id);
  const floor = o.floor + (o.depositAsk?.floorDelta ?? 0);
  // The relationship moves the room smoothly: about −8 points for a very poor relation to +6 for a strong partner (v0.26 fix: +10 put a partner's smart haggling at +18 %, now +14 %).
  let room = floor - 1 + 0.08 + (o.urgency === 'urgent' ? 0.16 : o.urgency === 'short' ? 0.05 : 0) + (tight ? 0.03 : slack ? -0.02 : 0) - (rival ? 0.03 : 0)
    + 0.06 * qp - 0.08 * qn + (KIND_ROOM[kind ?? 'airline'] ?? 0);
  room = clamp(room, 0.03, 0.45);
  const loyal = relation >= 30 && (lvl === 'trusted' || lvl === 'partner' || relation >= 45);
  const patience = clamp(0.55 + 0.25 * qp - 0.3 * qn - (broker ? 0.15 : 0) - (rival ? 0.1 : 0) + (kind === 'government' ? 0.1 : 0) - (burnt ? 0.1 : 0), 0.12, 0.92);
  const style: NegStyle = o.urgency === 'urgent' ? 'rush' : broker ? 'shopper' : kind === 'government' ? 'byTheBook' : loyal ? 'loyal' : floor < 1.08 ? 'budget' : 'open';
  const tells: Tell[] = [];
  const tell = (short: string, text: string, icon: TellIcon, tone: Tell['tone']) => tells.push({ short, text, icon, tone });
  if (o.urgency === 'urgent') tell(o.archetype === 'aogCover' ? 'AOG' : 'Needs it now', o.archetype === 'aogCover' ? 'Aircraft on the ground: they need cover now' : `Starts in ${days < 1.5 ? 'a day' : `${Math.round(days)} days`}: little time to look elsewhere`, 'clock', 'good');
  else if (o.urgency === 'short') tell('Starts soon', `Starts in ${Math.max(1, Math.round(days))} days: not much time to shop around`, 'clock', 'good');
  if (rival) tell('Rival quoting', 'Another operator is quoting: they may go with them', 'rival', 'bad');
  if (o.firstRefusal) tell('Asked us first', 'They asked us first: no one else is quoting yet', 'first', 'good');
  if (tight) tell('Peak season', 'Summer peak: spare aircraft are scarce', 'sun', 'good');
  else if (slack) tell('Quiet season', 'Quiet season: plenty of spare aircraft about', 'snow', 'bad');
  // The budget, read on the job's normal terms (an urgent job's need outweighs it: no 'tight' tell that points wrong).
  if (o.urgency !== 'urgent') {
    if (floor >= 1.13) tell('Budget room', 'Their budget has some room', 'wallet', 'good');
    else if (floor < 1.08) tell('Tight budget', 'Their budget looks tight', 'wallet', 'bad');
  }
  // The relationship, plainly (never a number).
  if (relation >= 55 || lvl === 'partner') tell('Partner', 'Long-standing partner: will go the extra mile', 'heart', 'good');
  else if (relation >= 25) tell('Trusts us', 'They trust us: more give, less walking away', 'heart', 'good');
  else if (relation < -10 || lvl === 'unhappy') tell('Unhappy', 'They are unhappy with us: tread carefully', 'heart', 'bad');
  else if (lvl === 'new' && !(cl?.jobs ?? 0)) tell('New to us', 'New to us: they do not know us yet', 'heart', 'info');
  else tell(relation >= 10 ? 'Know us' : 'Lukewarm', relation >= 10 ? 'They know us: a fair hearing' : 'Lukewarm: neither warm nor cold', 'heart', 'info');
  if (burnt) tell('Remember', 'They remember we pushed hard last time', 'memory', 'bad');
  if (broker) tell('Broker', 'A broker: shops our quote around and walks sooner', 'broker', 'bad');
  if (kind === 'government') tell('Gov budget', 'Government: a fixed budget line, slow to walk', 'gov', 'info');
  // The sensed room: an honest guess, off the real one by up to 60 % of the fuzz (per offer), narrowed by what the
  // hints tell (each one a little) and by knowing the client well.
  const said = tells.filter((t) => t.tone !== 'info').length;
  const fuzz = clamp(0.42 - 0.04 * Math.min(4, said) - 0.14 * qp - ((cl?.jobs ?? 0) > 0 ? 0.04 : 0), 0.12, 0.42);
  const sensed = room * (1 + (hashUnit(`${o.id}:room`) * 2 - 1) * 0.6 * fuzz);
  return { style, room, patience, rival, rel: q, sensed, fuzz, tells };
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

/** The offer's own terms before any round, without touching the offer. Pure. */
function origView(o: ContractOffer): NonNullable<NonNullable<ContractOffer['counter']>['orig']> {
  const k = o.counter;
  if (k?.orig) return k.orig;
  const p = o.product;
  return { cancel: o.penalties.cancelScale.map(([a, b]) => [a, b] as [number, number]), at: o.start, ...(p.kind === 'wet' ? { mgh: p.mghPerMonth, pos: p.positioningBillable } : {}) };
}

/** The moves on this offer, from its original terms (a client's proposal on the table may have changed them). Pure. */
export function offerTermOptions(o: ContractOffer): ReturnType<typeof termOptions> {
  const k = o.counter;
  const p = o.product;
  if (!k?.orig) return termOptions(o);
  const penalties = { ...o.penalties, cancelScale: k.orig.cancel };
  return termOptions({ product: p.kind === 'wet' ? { ...p, mghPerMonth: k.orig.mgh ?? p.mghPerMonth, positioningBillable: k.orig.pos ?? p.positioningBillable } : p, penalties });
}

/**
 * v0.26 round 2 what the terms are really worth on this job: its planned revenue hours (the timetable, not the MGH)
 * and its own empty positioning hours on the aircraft, and the cancellation penalty at stake.
 */
export interface NegBasis {
  revBH: number;
  posBH: number;
  /** Softer cancellation as a share of the price: CANCEL_ODDS × half the average penalty fraction. */
  cancelW: number;
  /** The job's value at the asking price on its own terms (after a broker's cut), for the money on the sheet. */
  value: number;
}

const cancelWOf = (o: ContractOffer): number => {
  const fr = origView(o).cancel.map(([, f]) => f);
  return fr.length ? CANCEL_ODDS * 0.5 * (fr.reduce((s, f) => s + f, 0) / fr.length) : 0;
};

/** The job's real hours on the aircraft (the countered one by default; none: the offer's estimate, no positioning). Pure. */
export function negBasis(g: GameState, o: ContractOffer, aircraftId: string | undefined = o.counter?.aircraftIds?.[0]): NegBasis {
  const cancelW = cancelWOf(o);
  const base = o.counter?.base ?? counterBase(o);
  const p = o.product;
  if (p.kind !== 'wet') return { revBH: o.estBH, posBH: 0, cancelW, value: Math.round(p.kind === 'charter' ? base * (1 - brokerCut(o)) : (base * Math.max(0, o.end - o.start)) / (30.44 * DAY)) };
  const ac = aircraftId ? g.fleet[aircraftId] : undefined;
  let revBH = o.estBH, posBH = 0;
  if (ac) {
    revBH = programmeOf(o, ac.typeId).revenueMin / 60;
    const k = o.counter;
    const rep = feasibility(g, o.id, ac.id, { paint: k ? k.paint !== false : true, cabin: k?.cabin, quick: true });
    const legs = rep.positionAll ?? [...rep.positionIn, ...rep.positionOut];
    posBH = legs.reduce((s, l) => s + (l.sta - l.std), 0) / 60;
  }
  const b: NegBasis = { revBH, posBH, cancelW, value: 0 };
  b.value = Math.round(base * wetUnits(o, b, undefined) * (1 - brokerCut(o)));
  return b;
}

/** A wet job's billed hours (MGH, excess at its rate) on the original terms with `t` applied: revenue per $1/BH. Pure. */
function wetUnits(o: ContractOffer, b: NegBasis, t: NegTerms | undefined): number {
  const p = o.product;
  if (p.kind !== 'wet') return 1;
  const orig = origView(o);
  const mgh0 = orig.mgh ?? p.mghPerMonth;
  const pos0 = orig.pos ?? p.positioningBillable;
  const mgh = Math.round(mgh0 * (1 + MGH_STEP * (t?.mgh ?? 0)));
  const pos = t?.pos === 1 ? true : t?.pos === -1 ? false : pos0;
  return productValue({ ...p, ratePerBH: 1, mghPerMonth: mgh }, b.revBH + (pos ? b.posBH : 0), o.start, o.end, o.terms);
}

/**
 * What our terms are worth on the job, as a share of its value at the asking price (asks +, gives −): MGH and
 * positioning by the hours they really bill, softer cancellation by the penalty expected. Pure.
 */
export function termsShare(o: ContractOffer, b: NegBasis, t: NegTerms | undefined): number {
  if (!t) return 0;
  let s = 0;
  if (o.product.kind === 'wet' && (t.mgh || t.pos)) {
    const u0 = wetUnits(o, b, undefined);
    s += u0 > 0 ? wetUnits(o, b, t) / u0 - 1 : 0;
  }
  if (t.cancel) s += b.cancelW;
  return s;
}

/** Each move's money on the job (price unchanged), for the sheet's term buttons and a client's condition. Pure. */
export function termMoney(o: ContractOffer, b: NegBasis, t: NegTerms | undefined): number {
  return Math.round(termsShare(o, b, t) * b.value);
}

/** The offer's original terms, kept from the first round (old saves: the terms on the offer). */
function origOf(o: ContractOffer): NonNullable<NonNullable<ContractOffer['counter']>['orig']> {
  const k = o.counter!;
  k.orig ??= origView(o);
  // v0.28.2 older saves: the original start (no proposal moved a job before).
  k.orig.at ??= o.start;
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
  // v0.28.2 the dates: the original ones moved by the proposal's days (none: back to the original).
  setShift(o, t?.shift ?? 0);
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

/**
 * The comparison value of a proposal: its price over the asking price (round one's), with the terms at their real
 * money on the job (`b`: negBasis; without it, the offer's own estimate and no positioning). Pure.
 */
export function proposalRatio(o: ContractOffer, price: number, t: NegTerms | undefined, b?: NegBasis): number {
  const base = o.counter?.base ?? counterBase(o);
  const r = price / Math.max(1, base);
  if (!t || !(t.mgh || t.pos || t.cancel || t.shift)) return r;
  const bb = b ?? { revBH: o.estBH, posBH: 0, cancelW: cancelWOf(o), value: o.estValue };
  const wet = o.product.kind === 'wet' && (t.mgh || t.pos) ? termsShare(o, bb, { mgh: t.mgh, pos: t.pos }) : 0;
  return r * (1 + wet) + (t.cancel ? bb.cancelW : 0) + shiftCost(o, t.shift);
}

/** Smooth 0→1 from x = lo to x = hi (cubic). */
const smooth = (x: number, lo: number, hi: number): number => {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * The client's answer odds for a proposal at `ratio` (proposalRatio) in round `round`. At or under the asking value:
 * always yes (and we are bound). The yes share falls as the ask grows and a partway answer takes most of the rest;
 * losses (walk-aways, a rival's deadline) rise smoothly through and past the client's hidden room, with no cliff. A
 * rush client still sometimes takes a bold ask. A low mood, later rounds and a poor relation walk sooner; a strong
 * relation forgives a hard ask (a partway answer or a condition instead). `stubborn`: we asked as much again after
 * their answer (1: after a partway or a condition, 2: after a firm no). Pure.
 */
export function negOdds(pr: Pick<NegProfile, 'style' | 'room' | 'rival'> & { rel?: number }, ratio: number, mood: number, round: number,
  opts: { condition?: boolean; acceptDelta?: number; stubborn?: 0 | 1 | 2 } = {}): NegOdds {
  if (ratio <= 1 + 1e-9) return { accept: 1, halfway: 0, condition: 0, refused: 0, threat: 0, walked: 0 };
  const q = pr.rel ?? 0, qp = Math.max(0, q), qn = Math.max(0, -q);
  const x = (ratio - 1) / Math.max(0.02, pr.room);
  const n = Math.max(0, round - 1);
  const rush = pr.style === 'rush';
  const m = mood - 0.5;
  // How far past the room, smoothly: 0 well inside, ½ at the room, 1 well past it.
  const s = smooth(x, 0.5, 1.7);
  let accept = (1 - s) * clamp(0.88 - 0.6 * Math.min(x, 1.5) + (rush ? 0.06 : 0), 0.05, 0.95) + s * ((rush ? 0.26 : 0.05) + 0.07 * qp)
    + 0.3 * m + 0.05 * q - 0.05 * n;
  accept = clamp(accept, 0.01, 0.95);
  let walk = 0.005 + 0.03 * Math.min(x, 1.5) + s * (0.22 + 0.45 * Math.max(0, x - 1)) + 0.03 * n;
  walk *= clamp(1 - 1.8 * m, 0.35, 1.9) * (1 - 0.65 * qp + 1.4 * qn) * (pr.style === 'shopper' ? 1.5 : 1);
  let threat = ((pr.rival ? 0.1 : 0.03) * Math.min(x, 1) + s * (pr.rival ? 0.12 : 0.05)) * (1 - 0.7 * qp + 1.0 * qn);
  const cond = opts.condition ? (0.14 * Math.min(x, 1) + 0.06 * s) * (1 + 0.6 * qp) : 0;
  let half = clamp(0.75 * (1 - s) + 0.45 * s + 0.15 * q - (pr.style === 'byTheBook' ? 0.3 : 0), 0.15, 0.92);
  // A 'no' binds: asking the same or more again is a likely walk-away (a partner forgives more of it).
  if (opts.stubborn) {
    walk += (opts.stubborn === 2 ? 0.45 : 0.18) * (1 - 0.45 * qp);
    accept *= opts.stubborn === 2 ? 0.35 : 0.7;
    half *= opts.stubborn === 2 ? 0.5 : 0.8;
  }
  if (opts.acceptDelta) accept = clamp(accept + opts.acceptDelta, 0.02, 0.95);
  if (pr.style === 'byTheBook') threat *= 0.3;
  walk = clamp(walk, 0, 0.88);
  // Accept first, then the rest share what is left in proportion.
  const rest = Math.max(0, 1 - accept);
  const fixed = Math.min(rest, walk + threat + cond);
  const scale = walk + threat + cond > 0 ? fixed / (walk + threat + cond) : 0;
  const left = rest - fixed;
  return { accept, walked: walk * scale, threat: threat * scale, condition: cond * scale, halfway: left * half, refused: left * (1 - half) };
}

/** Did this proposal ask as much again as the one they just answered (0 no, 1 after partway/condition, 2 after a no)? Pure. */
export function stubbornOf(o: ContractOffer, ratio: number): 0 | 1 | 2 {
  const last = o.counter?.last;
  if (!last || ratio < last.ratio - 0.004) return 0;
  return last.kind === 'refused' ? 2 : last.kind === 'halfway' || last.kind === 'condition' ? 1 : 0;
}

const lossOf = (pr: NegProfile, room: number, ratio: number, mood: number, round: number, o: ContractOffer, stubborn: 0 | 1 | 2): number => {
  const d = negOdds({ ...pr, room }, ratio, mood, round, { condition: true, acceptDelta: o.depositAsk?.acceptDelta, stubborn });
  return clamp(d.walked + d.threat * 0.5 + (pr.rival ? 0.05 : 0), 0, 1);
};

/**
 * The risk meter: the chance of losing the deal on this proposal (a walk-away, a rival's deadline counted half) as
 * the player can sense it, read on the sensed room: `mid`, and the band from its wide end (`lo`) to its narrow
 * end (`hi`). Never the real room. Pure.
 */
export function riskBand(g: GameState, o: ContractOffer, price: number, t: NegTerms | undefined, b?: NegBasis): { lo: number; mid: number; hi: number } {
  const pr = negProfile(g, o);
  const ratio = proposalRatio(o, price, t, b ?? negBasis(g, o));
  const mood = moodOf(g, o);
  const round = (o.counter?.round ?? 0) + 1;
  const st = stubbornOf(o, ratio);
  return {
    lo: lossOf(pr, pr.sensed * (1 + pr.fuzz), ratio, mood, round, o, st),
    mid: lossOf(pr, pr.sensed, ratio, mood, round, o, st),
    hi: lossOf(pr, pr.sensed * (1 - pr.fuzz), ratio, mood, round, o, st),
  };
}

/** The risk meter's middle reading (riskBand). Pure. */
export function lossRisk(g: GameState, o: ContractOffer, price: number, t: NegTerms | undefined, b?: NegBasis): number {
  return riskBand(g, o, price, t, b).mid;
}

export const riskLabel = (r: number): { text: string; tone: 'good' | 'warn' | 'bad'; level: number } =>
  r < 0.06 ? { text: 'Safe', tone: 'good', level: 1 } : r < 0.15 ? { text: 'Some risk', tone: 'warn', level: 2 } : r < 0.3 ? { text: 'Risky', tone: 'warn', level: 3 } : r < 0.5 ? { text: 'Very risky', tone: 'bad', level: 4 } : { text: 'Likely to lose it', tone: 'bad', level: 5 };

const step = (p: Product) => (p.kind === 'wet' ? 5 : p.kind === 'charter' ? 100 : 50);
const roundTo = (p: Product, v: number) => Math.round(v / step(p)) * step(p);
const money = (p: Product, v: number): string => {
  const s = `$${Math.round(v).toLocaleString('en-US')}`;
  return p.kind === 'wet' ? `${s}/BH` : p.kind === 'dry' ? `${s}/month` : s;
};

/** Plain words for a set of terms ('more guaranteed hours, positioning paid'). */
export function termsText(o: Pick<ContractOffer, 'product'>, t: NegTerms | undefined): string {
  if (!t) return '';
  const out: string[] = [];
  if (t.mgh === 1) out.push('more guaranteed hours');
  if (t.mgh === -1) out.push('fewer guaranteed hours');
  if (t.pos === 1) out.push('positioning paid');
  if (t.pos === -1) out.push('positioning on us');
  if (t.cancel) out.push('softer cancellation');
  if (t.shift) out.push(`dates ${Math.abs(t.shift)} day${Math.abs(t.shift) === 1 ? '' : 's'} ${t.shift > 0 ? 'later' : 'earlier'}`);
  void o;
  return out.join(', ');
}

const clean = (t: NegTerms | undefined): NegTerms | undefined => {
  if (!t) return undefined;
  const r: NegTerms = {};
  if (t.mgh) r.mgh = t.mgh;
  if (t.pos) r.pos = t.pos;
  if (t.cancel) r.cancel = 1;
  if (t.shift) r.shift = Math.round(t.shift);
  return Object.keys(r).length ? r : undefined;
};

/**
 * The condition a client sets on a yes at our price: one of our asks dropped or a give added, the smallest that
 * brings the deal inside its room and still leaves us above the asking value (a condition is never a trap). Null
 * when none does. Pure.
 */
function conditionFor(o: ContractOffer, t: NegTerms | undefined, price: number, room: number, b: NegBasis): NegTerms | null {
  const cur: NegTerms = { ...(t ?? {}) };
  const opt = offerTermOptions(o);
  const cands: NegTerms[] = [];
  if (cur.mgh === 1) cands.push({ ...cur, mgh: undefined });
  if (cur.pos === 1) cands.push({ ...cur, pos: undefined });
  if (cur.cancel) cands.push({ ...cur, cancel: undefined });
  if (cur.shift) cands.push({ ...cur, shift: undefined });
  if (opt.pos === -1 && cur.pos === undefined) cands.push({ ...cur, pos: -1 });
  if (opt.mgh && cur.mgh === undefined) cands.push({ ...cur, mgh: -1 });
  const now = proposalRatio(o, price, cur, b);
  let best: { t: NegTerms; r: number } | null = null;
  for (const c of cands) {
    const r = proposalRatio(o, price, clean(c), b);
    if (r > now - 0.005 || r < 1.005 || r > 1 + room) continue;
    if (!best || r > best.r) best = { t: c, r };
  }
  return best?.t ?? null;
}

/** How long the client gives us to answer after each reply (game minutes), before the offer's own clock. */
const answerWindow = (o: ContractOffer): number => (o.urgency === 'urgent' ? 120 : o.urgency === 'short' ? 8 * 60 : 24 * 60);

/** The goodwill a failed push costs, scaled by the relationship (a partner forgives more, an unhappy client less). */
const dentX = (q: number): number => 1 - 0.5 * Math.max(0, q) + 0.6 * Math.max(0, -q);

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
  const q = pr.rel;
  const mood = k.mood ?? pr.patience;
  const terms = clean(k.terms);
  const basis = negBasis(g, o);
  const ratio = proposalRatio(o, k.price, terms, basis);
  const stubborn = stubbornOf(o, ratio);
  const cond = noPaint ? null : conditionFor(o, terms, k.price, pr.room, basis);
  const odds = negOdds(pr, ratio, mood, k.round, { condition: !!cond, acceptDelta: o.depositAsk?.acceptDelta, stubborn });
  if (noPaint) {
    odds.refused += odds.halfway + odds.condition;
    odds.halfway = odds.condition = 0;
  }
  const x = (ratio - 1) / Math.max(0.02, pr.room);
  // Each push costs mood: less with a partner, more with an unhappy client, more again for asking as much after a no.
  k.mood = clamp(mood - (0.08 + 0.22 * clamp(x, 0, 1.5)) * (1 - 0.35 * Math.max(0, q) + 0.4 * Math.max(0, -q)) - (stubborn ? 0.1 : 0), 0, 1);
  const log = (k.log ??= []);
  const r = next(g);
  const final = k.round >= MAX_ROUNDS;
  const until = () => `${fmtDay(o.expires)} ${fmtTime(o.expires)} UTC`;
  const answered = (kind: NegReplyKind) => {
    k.result = kind;
    k.last = { ratio, kind };
  };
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
    answered('accepted');
    if (ratio > 1 + pr.room) k.bold = true;
    applyTerms(o, noPaint && o.paint?.required ? k.price * (1 - o.paint.declinePct) : k.price, terms);
    log.push({ t: g.now, who: 'them', price: k.price, ...(terms ? { terms } : {}), kind: 'accepted' });
    o.status = 'open';
    o.expires = Math.max(o.expires, g.now + 1);
    const res = acceptOffer(g, o.id, k.aircraftIds ?? [], { paint: !noPaint, cabin: k.cabin, crewExtra: k.crewExtra, priced: true });
    if (res.ok) {
      // A well-judged deal (inside their room, no pushing after a no) with a client who trusts us: a little goodwill.
      if ((g.clients[o.clientId]?.relation ?? 0) >= 30 && ratio > 1.005 && x <= 0.8 && !stubborn) bumpClient(g, o.clientId, 1, `A fair deal on ${o.title}`);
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
  // 2. Walk away: the deal is gone and the relation takes a dent (smaller for a partner, bigger for an unhappy client).
  if (r < odds.accept + odds.walked) {
    log.push({ t: g.now, who: 'them', price: 0, kind: 'walked' });
    const dent = -Math.round((2 + 4 * clamp(x, 0, 1.5) + (stubborn === 2 ? 2 : 0)) * dentX(q) * 10) / 10;
    bumpClient(g, o.clientId, dent, `We pushed too hard on ${o.title}`);
    lose(stubborn === 2 ? 'They had said no, and we asked again.' : x > 1 ? 'Our ask was too far from their budget.' : 'They ran out of patience with our haggling.');
    answered('walked');
    return;
  }
  // Asking as much again after a firm no, and they stay: still some goodwill gone.
  if (stubborn === 2) bumpClient(g, o.clientId, -Math.round(1.5 * dentX(q) * 10) / 10, `We kept pushing after their no on ${o.title}`);
  const prevTheirs = k.theirs?.price ?? k.base;
  // 3. A rival threat: their price stands (or a small move) until a short deadline, then a rival signs.
  if (r < odds.accept + odds.walked + odds.threat) {
    const rv = (o.rivalBid && g.rivals.find((x2) => x2.id === o.rivalBid!.rivalId)) || rivalFor(g, o);
    const price = roundTo(o.product, prevTheirs + (k.price - prevTheirs) * 0.2);
    table(price, k.theirs?.terms, 'threat');
    answered('threat');
    k.threat = rv?.name ?? 'a rival operator';
    const win = o.urgency === 'urgent' ? 60 : o.urgency === 'short' ? 4 * 60 : 8 * 60;
    if (!reopen(win)) return;
    const msg = `${k.threat} offered to fly it. ${client} holds ${money(o.product, price)} for us until ${until()}, then signs with them. Match it or let it go: a counter now is a no.`;
    pushMessage(g, { tone: 'warn', cat: 'commercial', title: `${client}: match it or lose it: ${o.title}`, body: msg, ref: { kind: 'offer', id: o.id }, problem: { kind: 'counterExpiry', ref: { kind: 'offer', id: o.id } }, hurt: { money: o.estValue, pax: 0, delayMin: 0, level: 'high' }, cue: 'counterReply' });
    requestPause('urgentOffer');
    return;
  }
  // 4. Yes with a condition: our price, but one of our asks dropped or a give added.
  if (cond && r < odds.accept + odds.walked + odds.threat + odds.condition) {
    table(k.price, clean(cond), 'condition');
    answered('condition');
    if (!reopen()) return;
    const what = cond.shift === undefined && terms?.shift ? 'the original dates' : cond.mgh === undefined && terms?.mgh === 1 ? 'the usual guaranteed hours' : cond.pos === undefined && terms?.pos === 1 ? 'positioning at our cost' : cond.cancel === undefined && terms?.cancel ? 'the usual cancellation terms' : cond.pos === -1 ? 'positioning at our cost' : 'fewer guaranteed hours';
    const cost = Math.abs(termMoney(o, basis, clean(cond)) - termMoney(o, basis, terms));
    const costText = cost >= 1000 ? ` (about $${Math.round(cost / 1000).toLocaleString('en-US')}K less on the job)` : '';
    pushMessage(g, {
      tone: 'warn', cat: 'commercial', title: `${client} says yes, with a condition: ${o.title}`,
      body: `${money(o.product, k.price)} is fine if we accept ${what}${costText}. Answer by ${until()}${final ? '' : ', or counter again'}.`,
      ref: { kind: 'offer', id: o.id }, problem: { kind: 'counterExpiry', ref: { kind: 'offer', id: o.id } }, hurt: { money: o.estValue, pax: 0, delayMin: 0, level: 'high' }, cue: 'counterReply',
    });
    if (o.urgency === 'urgent') requestPause('urgentOffer');
    return;
  }
  // 5. Partway: they move toward us (further with a good relation; never past their own room).
  if (r < odds.accept + odds.walked + odds.threat + odds.condition + odds.halfway) {
    const share = clamp(range(g, 0.4, 0.7) + 0.15 * Math.max(0, q) - 0.1 * Math.max(0, -q), 0.25, 0.85);
    const cap = k.base * (1 + pr.room * 0.95);
    const price = roundTo(o.product, Math.min(cap, prevTheirs + (k.price - prevTheirs) * share));
    if (price > prevTheirs) {
      const was = money(o.product, prevTheirs);
      // v0.28.2 the dates we asked for come with a partway price (they meet us on the dates, partway on the money).
      table(price, clean({ ...(k.theirs?.terms ?? {}), shift: terms?.shift }), 'halfway');
      answered('halfway');
      k.offer = price;
      if (!reopen()) return;
      pushMessage(g, {
        tone: 'warn', cat: 'commercial', title: `${client} met us partway: ${o.title}`,
        body: `They won't take our ${money(o.product, k.price)}, but move from ${was} to ${money(o.product, price)}${terms?.shift ? ' on the new dates' : ''}. Accept by ${until()}${final ? ', or let it go' : ', counter again, or let it go'}.`,
        ref: { kind: 'offer', id: o.id }, problem: { kind: 'counterExpiry', ref: { kind: 'offer', id: o.id } }, hurt: { money: o.estValue, pax: 0, delayMin: 0, level: 'high' }, cue: 'counterReply',
      });
      if (o.urgency === 'urgent') requestPause('urgentOffer');
      return;
    }
  }
  // 6. Firm: what they had on the table stands. Asking as much again is now a likely walk-away.
  answered('refused');
  log.push({ t: g.now, who: 'them', price: prevTheirs, kind: 'refused' });
  if (!reopen()) return;
  pushMessage(g, { tone: 'info', cat: 'commercial', title: `Counter refused: ${o.title}`, body: `${client} won't move${terms?.shift ? ' and keeps their dates' : ''}. ${money(o.product, askingPrice(o))} stands until ${until()}. Asking as much again risks them walking.`, ref: { kind: 'offer', id: o.id }, cue: 'counterReply' });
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

/** May the player send another round now? A rival's deadline is answered by matching it, not by a counter. Pure. */
export function canCounterAgain(o: ContractOffer): boolean {
  const k = o.counter;
  if (!k) return o.status === 'open';
  return o.status === 'open' && !!k.result && k.result !== 'accepted' && k.result !== 'walked' && k.result !== 'threat' && (k.round ?? 1) < MAX_ROUNDS;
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

/**
 * A counter sent against a rival's deadline (accept.ts counterOffer): the client takes it as a no and signs with
 * the rival now, and the relation takes a small dent. Returns the toast line.
 */
export function threatCountered(g: GameState, o: ContractOffer): string {
  const k = o.counter!;
  const name = k.threat ?? 'a rival operator';
  const rv = g.rivals.find((r) => r.name === name && (r.status ?? 'active') === 'active');
  if (rv) rivalTakes(g, o, rv, 'matched the client when we countered their deadline');
  else closeOffer(g, o, 'lost', name);
  k.result = 'walked';
  bumpClient(g, o.clientId, -Math.round(2 * dentX(negProfile(g, o).rel) * 10) / 10, `We pushed too hard on ${o.title}`);
  const client = g.clients[o.clientId]?.name ?? 'The client';
  pushMessage(g, { tone: 'info', cat: 'commercial', title: `${name} took it: ${o.title}`, body: `${client} had asked us to match ${name}. We countered instead, so they signed with ${name}.`, ref: { kind: 'offer', id: o.id }, cue: null });
  return `${client} signed with ${name}: a counter to their deadline is a no.`;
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
