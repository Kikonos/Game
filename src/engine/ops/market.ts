// Scarce aircraft market and lease lifecycle (B3). DESIGN.md §5.10. v0.7 (UPDATE-0.7.md §F6): a daily roll
// (about one offer a month, at most four open, each open 7–21 days), types gated by the Ladder (the next rung as a
// rare teaser), rare new-build slots, and a real handover site (lessor site, factory or previous operator's hub)
// from which the aircraft is ferried home.

import { ACMI_TYPES_LIST, ageFactor, floorRent, rentForAge, type AcmiType } from '../../data/acmiTypes';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { presetCabin } from '../../data/cabins';
import { checkRegistration, cleanAircraftName } from './registration';
import { EX_OPERATORS, FACTORIES, LESSOR_SITES, NEW_BUILD, STORAGE_SITES, type Site } from '../../data/market';
import { LESSOR_BY_ID } from '../../data/lessors';
import { airframeVariant, pickVariant } from '../../data/variants';
import { BAL } from '../core/balance';
import { flightsOf, nextId, touchFlights } from '../core/entities';
import { cashOnly, post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { requestPause } from '../core/pause';
import { runwayFit, typeOf } from '../core/perf';
import { schedule } from '../core/queue';
import { chance, gaussian, int, pick, range, weightedPick, type RngHolder } from '../core/rng';
import { DAY, fmtDate, fmtDay, monthKey, yearOf } from '../core/time';
import type { ActionResult, AgeBand, Aircraft, AircraftOffer, ApprovalId, Cabin, CreditGrade, GameState, Induction, LessorId, MarketPhase, MarketShock, Minute, OfferSource, SimEvent } from '../core/types';
import { antarcticSeason, nextHajj } from '../../data/worldCalendar';
import { clamp, hash } from '../core/util';
import { familyLabel } from '../crew/conversion';
import { fittedRest, migrateRest, rollRest } from '../crew/restPlan';
import { aircraftGate, APPROVALS, ratedPilots, type AircraftGate } from './company';
import { deliveryQuote, handoverMessage, planDeliveryFerry, type DeliveryQuote } from './delivery';
import { applyRentStep } from './leaseReturn';
import { usedHoursCycles } from './sale';
import { usd } from './util';
import { lockOf } from '../scenario/rules';
// v0.17 (UPDATE-0.17.md §Q.1): the market's hooks into engine/leasing (neutral in step 0).
import { dailyCalls, guaranteedCall, isCall, newBuildLead } from '../leasing/calls';
import { usesLoi } from '../leasing/deals';
import { inductionPlan } from '../leasing/induction';
import { monthlyLeasing } from '../leasing/index';
import { closingMonth, minHoursLines, quoteTerms } from '../leasing/terms';
import { hajjSupplyShock, supplyOutlook, supplyText, tightNow } from '../leasing/tightness';

/** Real operating lessors (names only; they also trade used aircraft). */
/**
 * v0.7: market rolls use their own stream of the engine PRNG (seeded from the game seed and a key: the day, the
 * offer id), so offers coming and going never shift the rest of the game's randomness. Deterministic, save-safe.
 */
const side = (g: GameState, key: string): RngHolder => ({ rng: hash(`${g.seed}:market:${key}`) | 0 });

const LESSORS = ['AerCap', 'Avolon', 'SMBC Aviation Capital', 'BOC Aviation', 'Carlyle Aviation Partners', 'Air Lease Corporation', 'Aviation Capital Group'];
const MONTH = 30.44 * DAY;
/** Out-of-production types sold as used aircraft too (widebodies included) and built in the old window. */
const OLD = ['b763', 'a332', 'a343', 'b752', 'b744', 'b753', 'a342', 'a345', 'a346', 'b741', 'b742', 'b743'];

/**
 * The cabin an offer comes with: the type's first preset; v0.27.6 a type with cabinRoll (A380) any of them, picked
 * from the offer id's own hash (the offer's random stream is untouched, so nothing else shifts). Deterministic.
 */
export const marketCabin = (t: AcmiType, id: string): Cabin => {
  const roll = t.cabins.filter((c) => !c.noRoll);
  const p = t.cabinRoll ? roll[(hash(`${id}:cabin`) >>> 0) % roll.length] : t.cabins[0];
  return presetCabin(p);
};

/** 'A330-200' from 'Airbus A330-200'. */
export const shortName = (t: AcmiType) => t.name.replace(/^(Airbus|Boeing) /, '');

/** Approvals still to file before these (their unmet prerequisites included): the 787 is two away without ETOPS 180. */
function rungsAway(g: GameState, missing: ApprovalId[]): number {
  const co = g.company;
  const have = (a: ApprovalId) => co.approvals.includes(a) || co.pendingApprovals.some((p) => p.id === a);
  const need = new Set<ApprovalId>();
  const add = (a: ApprovalId) => {
    if (have(a) || need.has(a)) return;
    need.add(a);
    for (const r of APPROVALS.find((x) => x.id === a)?.requires ?? []) add(r);
  };
  missing.forEach(add);
  return need.size;
}

/**
 * Types on offer now with their weight: unlocked (gate held or pending) 1 − scarcity; the next rung (exactly one
 * approval missing) a teaser at × 0.3; the rest are not offered.
 */
export function eligibleTypes(g: GameState): { t: AcmiType; w: number; teaser: boolean }[] {
  const out: { t: AcmiType; w: number; teaser: boolean }[] = [];
  const year = yearOf(g.now);
  for (const t of ACMI_TYPES_LIST) {
    // v0.10 never before the type exists (the 777-8 from about 2030); new-build-only types need a factory slot.
    if (!t.available || (t.firstYear ?? 0) > year) continue;
    if (t.newOnly && !(NEW_BUILD.includes(t.id) && FACTORIES[t.family])) continue;
    const miss = rungsAway(g, aircraftGate(g, t.id).missing);
    // v0.17 weighted by 1 − tightNow (step 0: tightNow is the type's scarcity, as before).
    const w = 1 - tightNow(g, t.id);
    if (miss === 0) out.push({ t, w, teaser: false });
    else if (miss === 1) out.push({ t, w: w * BAL.market7.teaserWeight, teaser: true });
  }
  return out;
}

/** Lessor sites the type can use (runway), else all. */
function lessorSites(t: AcmiType): Site[] {
  const ok = LESSOR_SITES.filter((s) => AIRPORT_BY_CODE[s.code] && runwayFit(t.id, s.code) === 'ok');
  return ok.length ? ok : LESSOR_SITES.filter((s) => AIRPORT_BY_CODE[s.code]);
}

const siteText = (s: Site) => `${s.name}, ${s.city} (${s.code})`;
/** 'Shannon', 'Tarbes', 'Malta' for our sites, else the airport's city. */
export const siteCity = (code: string) => LESSOR_SITES.find((s) => s.code === code)?.city ?? AIRPORT_BY_CODE[code]?.city ?? code;

/** Where a lease is redelivered: the delivery site when it is a lessor site, else one of them (stable per offer). Pure. */
export function returnSiteOf(o: Pick<AircraftOffer, 'id' | 'typeId' | 'site'>): string {
  if (o.site && LESSOR_SITES.some((s) => s.code === o.site)) return o.site;
  const sites = lessorSites(typeOf(o.typeId));
  return sites[hash(`${o.id}:return`) % sites.length].code;
}

/**
 * What makeOffer takes. v0.16: `lease` forces a dry lease (the guaranteed offers), `kind`, `newBuild`, a handover
 * `site`, `depositMonths`, `handoverAt`. v0.17 (UPDATE-0.17.md §D.4, §I, §J; with BAL.v017.on and a `source`): the
 * lessor, the age band, the term asked for, our grade, the request or batch it belongs to, how long it stays open,
 * the seller of a sale and a short-term sublease's airline.
 */
export interface OfferOpts {
  lease?: boolean; kind?: 'dryLeaseIn' | 'buy'; newBuild?: boolean; site?: string; depositMonths?: number; handoverAt?: number;
  // v0.17 supply
  source?: OfferSource; lessorId?: LessorId; band?: AgeBand; months?: number; grade?: CreditGrade; rfpId?: string; batchId?: string;
  /** Open for [min, max] days (else the market's 7–21). */
  days?: [number, number];
  /** Days from signing to the handover [min, max] (else the type's delivery days). */
  lead?: [number, number];
  /** A sale's seller ('Tarmac Aerosave', 'TAROM's administrator'): the offer's lessor shows '<seller> (used sale)'. */
  seller?: string;
  /** The previous operator (an `exop` lessor: the airline retiring it; a batch: the failed airline). */
  exOperator?: string;
  /** A short-term sublease: the airline, its base and the fixed return date. */
  spot?: { airline: string; base: string; returnAt: Minute };
}

/** One offer of type t (`opts.lease` forces a dry lease: the guaranteed offers). v0.17 exported for engine/leasing (calls, batches, requests). */
export function makeOffer(g: GameState, t: AcmiType, opts: OfferOpts = {}): AircraftOffer {
  // v0.17 an offer from the v0.17 market (a lessor call, a proposal, a batch, a short-term sublease, a new-build slot).
  if (BAL.v017.on && opts.source) return makeOffer017(g, t, opts);
  const M = BAL.market7;
  const id = nextId(g, 'mo');
  const r = side(g, id);
  const now = yearOf(g.now);
  const old = OLD.includes(t.id);
  const index = t.body === 'wide' ? g.market.wideIndex : g.market.narrowIndex;
  const canNew = NEW_BUILD.includes(t.id) && !!FACTORIES[t.family];
  // v0.10 the 777-9 / 777-8: new-build slots only (no used airframes exist yet).
  const newBuild = canNew && (!!t.newOnly || (opts.newBuild ?? (!opts.lease && !opts.kind && chance(r, M.newBuildChance))));
  let o: AircraftOffer;
  if (newBuild) {
    const lead = int(r, M.newBuildLead[0], M.newBuildLead[1]);
    const rent = Math.round(((t.rentNew ?? t.rentMonth) * range(r, M.newBuildRent[0], M.newBuildRent[1]) * index) / 1000) * 1000;
    const site = pick(r, FACTORIES[t.family]!.sites);
    o = {
      id, typeId: t.id, kind: 'dryLeaseIn', lessor: pick(r, LESSORS), builtYear: yearOf(g.now + lead * DAY), cabin: marketCabin(t, id), rentPerMonth: rent,
      reservesPerFH: Math.round((t.maintBH * range(r, 0.38, 0.46)) / 10) * 10, leaseMonths: int(r, M.newBuildMonths[0] / 12, M.newBuildMonths[1] / 12) * 12, price: 0,
      deposit: M.newBuildDepositMonths * rent, leadDays: lead, expires: 0, site: site.code, where: siteText(site), newBuild: true,
    };
  } else {
    // Within the type's production years (no A321neo before 2017, no 757 after 2004).
    const [lo, hi] = old ? [t.lastYear && t.lastYear < 2008 ? t.lastYear - 12 : 1996, 2008] : t.tier <= 1 ? [2005, 2017] : [now - 16, now - 6];
    const from = Math.max(lo, t.firstYear ?? lo);
    const to = Math.min(hi, t.lastYear ?? hi, now - 1);
    const built = from <= to ? int(r, from, to) : int(r, Math.min(t.firstYear ?? lo, now - 1), Math.min(t.lastYear ?? now - 1, now - 1));
    const age = now - built;
    // Steeper past 18 years (lessors price old jets down fast).
    const ageAdj = ageFactor(age);
    const canBuy = t.body === 'narrow' || old;
    const buy = opts.kind ? opts.kind === 'buy' && canBuy : !opts.lease && canBuy && chance(r, 0.3);
    // v0.14 the rent never below the type's floor for old airframes (rentForAge); v0.14.1 (M6) after the noise and the
    // index too (floorRent), so a weak market no longer quotes an old A330-200 at $96K.
    const rent = floorRent(t, Math.round((rentForAge(t, age) * range(r, 0.9, 1.15) * index) / 1000) * 1000);
    // v0.7.2 priced like a sale (the market index included), so buying and selling straight back loses the spread.
    const price = buy ? Math.round((t.valueUsed * range(r, 0.95, 1.12) * ageAdj * index) / 10_000) * 10_000 : 0;
    o = {
      id, typeId: t.id, kind: buy ? 'buy' : 'dryLeaseIn', lessor: buy ? `${pick(r, LESSORS)} (used sale)` : pick(r, LESSORS),
      builtYear: built, cabin: marketCabin(t, id), rentPerMonth: buy ? 0 : rent, reservesPerFH: buy ? 0 : Math.round((t.maintBH * range(r, 0.38, 0.46)) / 10) * 10,
      leaseMonths: buy ? 0 : int(r, BAL.leaseMonths[0] / 6, BAL.leaseMonths[1] / 6) * 6, price, deposit: buy ? price : (opts.depositMonths ?? 2) * rent,
      leadDays: t.body === 'wide' ? int(r, BAL.deliveryDaysWide[0], BAL.deliveryDaysWide[1]) : int(r, BAL.deliveryDays[0], BAL.deliveryDays[1]), expires: 0,
    };
    // Handover: a lessor site half the time, else the previous operator's hub.
    const ops = (EX_OPERATORS[t.id] ?? []).filter((x) => AIRPORT_BY_CODE[x.hub] && runwayFit(t.id, x.hub) !== 'no');
    if (!ops.length || chance(r, M.lessorSiteShare)) {
      const s = pick(r, lessorSites(t));
      o.site = s.code;
      o.where = siteText(s);
    } else {
      const x = pick(r, ops);
      o.site = x.hub;
      o.exOperator = x.airline;
      o.where = `ex-${x.airline}, ${AIRPORT_BY_CODE[x.hub].city} (${x.hub})`;
    }
  }
  // v0.17 (§E) every offer is priced through quoteTerms (step 0: the legacy terms rolled above come back unchanged).
  Object.assign(o, quoteTerms(g, {
    offerId: id, typeId: t.id, kind: o.kind, builtYear: o.builtYear, newBuild: !!o.newBuild,
    rentPerMonth: o.rentPerMonth, reservesPerFH: o.reservesPerFH, leaseMonths: o.leaseMonths, deposit: o.deposit, price: o.price,
  }));
  if (opts.site && AIRPORT_BY_CODE[opts.site] && opts.site !== o.site) {
    // Another site: the ex-operator only when it is that operator's hub.
    const x = (EX_OPERATORS[t.id] ?? []).find((e) => e.hub === opts.site);
    o.site = opts.site;
    if (x) o.exOperator = x.airline;
    else delete o.exOperator;
    const s = LESSOR_SITES.find((l) => l.code === opts.site);
    o.where = s ? siteText(s) : `${o.exOperator ? `ex-${o.exOperator}, ` : ''}${AIRPORT_BY_CODE[opts.site].city} (${opts.site})`;
  }
  if (opts.handoverAt !== undefined) o.leadDays = Math.max(BAL.deliveryDays[0], Math.round((opts.handoverAt - g.now) / DAY));
  o.index = index;
  o.expires = g.now + int(r, M.offerDays[0], M.offerDays[1]) * DAY;
  o.created = g.now;
  // v0.7.3 pilots' and cabin crew's rest facilities per airframe, rolled last on the offer's own stream.
  o.rest = rollRest(t.id, o.cabin.j, () => range(r, 0, 1));
  // v0.10 the airframe's variant (engines, door layout) where the art shows one, rolled after everything else.
  const variant = pickVariant(t.id, o.builtYear, range(r, 0, 1));
  if (variant) o.variant = variant;
  return o;
}

// ---------- v0.17 offers (UPDATE-0.17.md §D.4, §I, §J; lane `supply`) ----------

/** The built years of an age band for a type now (inside its production years), or null when the type has none there. Pure. */
export function bandYears(g: GameState, t: AcmiType, band: AgeBand): [number, number] | null {
  const now = yearOf(g.now);
  if (band === 'new') return t.newOnly || NEW_BUILD.includes(t.id) ? [now, now] : null;
  const [a, b] = BAL.v017.terms.bands[band];
  // Old: at most 26 years old where the type was built that recently (no 35-year-old A320s), else its last years.
  let lo = band === 'old' ? now - Math.min(b, 26) : now - b + 1;
  let hi = now - Math.max(1, a);
  lo = Math.max(lo, t.firstYear ?? 1960);
  hi = Math.min(hi, t.lastYear ?? hi);
  if (band === 'old' && lo > hi && (t.lastYear ?? now) <= now - a) {
    hi = Math.min(t.lastYear ?? now - a, now - a);
    lo = Math.max(t.firstYear ?? hi - 10, hi - 10);
  }
  return lo <= hi ? [lo, hi] : null;
}

/** The age bands a type can be had in now (used airframes; new builds when a factory slot exists). Pure. */
export function bandsFor(g: GameState, t: AcmiType): AgeBand[] {
  const out: AgeBand[] = [];
  if (!t.newOnly) for (const b of ['young', 'mid', 'old'] as AgeBand[]) if (bandYears(g, t, b)) out.push(b);
  if (NEW_BUILD.includes(t.id) && FACTORIES[t.family]) out.push('new');
  return out;
}

const storageSites = (t: AcmiType): Site[] => {
  const ok = STORAGE_SITES.filter((s) => AIRPORT_BY_CODE[s.code] && runwayFit(t.id, s.code) === 'ok');
  return ok.length ? ok : lessorSites(t);
};

/**
 * v0.17 one offer from the v0.17 market: the airframe rolled in its age band (or a new-build slot with a realistic
 * lead), the handover site (a lessor site, the previous operator's hub, a storage site, the factory, a short-term
 * lessor's base), priced through quoteTerms at our grade. On the side stream of its id, as makeOffer.
 */
function makeOffer017(g: GameState, t: AcmiType, opts: OfferOpts): AircraftOffer {
  const id = nextId(g, 'mo');
  const r = side(g, id);
  const now = yearOf(g.now);
  const index = t.body === 'wide' ? g.market.wideIndex : g.market.narrowIndex;
  const source = opts.source!;
  const canNew = NEW_BUILD.includes(t.id) && !!FACTORIES[t.family];
  const newBuild = canNew && (!!t.newOnly || !!opts.newBuild || opts.band === 'new');
  const def = opts.lessorId ? LESSOR_BY_ID[opts.lessorId] : undefined;
  const kind: AircraftOffer['kind'] = !newBuild && opts.kind === 'buy' ? 'buy' : 'dryLeaseIn';
  let builtYear: number;
  let band: AgeBand;
  let leadDays: number;
  let site: Site | null = null;
  let exOperator: string | undefined;
  let where: string;
  if (newBuild) {
    band = 'new';
    leadDays = newBuildLead(g, t.id, r);
    builtYear = yearOf(g.now + leadDays * DAY);
    site = pick(r, FACTORIES[t.family]!.sites);
    where = siteText(site);
  } else {
    const bands: AgeBand[] = bandsFor(g, t).filter((b) => b !== 'new');
    band = opts.band && bands.includes(opts.band) ? opts.band : bands.length ? bands[bands.length - 1] : 'old';
    const ys = bandYears(g, t, band) ?? [Math.min(t.firstYear ?? now - 20, now - 1), Math.min(t.lastYear ?? now - 1, now - 1)];
    builtYear = int(r, ys[0], Math.max(ys[0], ys[1]));
    const L = opts.lead ?? (t.body === 'wide' ? BAL.deliveryDaysWide : BAL.deliveryDays);
    leadDays = int(r, L[0], L[1]);
    const ops = (EX_OPERATORS[t.id] ?? []).filter((x) => AIRPORT_BY_CODE[x.hub] && runwayFit(t.id, x.hub) !== 'no');
    if (opts.spot && AIRPORT_BY_CODE[opts.spot.base]) {
      site = { code: opts.spot.base, name: opts.spot.airline, city: AIRPORT_BY_CODE[opts.spot.base].city };
      where = `${opts.spot.airline}, ${site.city} (${site.code})`;
    } else if (opts.lessorId === 'exop' && (opts.exOperator || ops.length)) {
      const x = (opts.exOperator && ops.find((o) => o.airline === opts.exOperator)) || pick(r, ops);
      exOperator = x.airline;
      where = `ex-${x.airline}, ${AIRPORT_BY_CODE[x.hub].city} (${x.hub})`;
      site = { code: x.hub, name: x.airline, city: AIRPORT_BY_CODE[x.hub].city };
    } else if (source === 'batch' || (band === 'old' && chance(r, 0.5))) {
      site = pick(r, storageSites(t));
      where = siteText(site);
      if (opts.exOperator) exOperator = opts.exOperator;
    } else if (!ops.length || chance(r, BAL.market7.lessorSiteShare)) {
      site = pick(r, lessorSites(t));
      where = siteText(site);
    } else {
      const x = pick(r, ops);
      exOperator = x.airline;
      site = { code: x.hub, name: x.airline, city: AIRPORT_BY_CODE[x.hub].city };
      where = `ex-${x.airline}, ${AIRPORT_BY_CODE[x.hub].city} (${x.hub})`;
    }
    if (source === 'batch' && opts.exOperator) where = `ex-${opts.exOperator}, ${where}`;
  }
  const age = Math.max(0, now - builtYear);
  const price = kind === 'buy' ? Math.round((t.valueUsed * range(r, 0.95, 1.12) * ageFactor(age) * index) / 10_000) * 10_000 : 0;
  const lessor = kind === 'buy'
    ? `${opts.seller ?? def?.name ?? exOperator ?? 'A lessor'} (used sale)`
    : opts.spot?.airline ?? (opts.lessorId === 'exop' ? exOperator ?? def?.name ?? 'The previous operator' : def?.name ?? 'A lessor');
  const o: AircraftOffer = {
    id, typeId: t.id, kind, lessor, builtYear, cabin: marketCabin(t, id), rentPerMonth: 0, reservesPerFH: 0, leaseMonths: 0, price, deposit: price,
    leadDays, expires: 0, site: site?.code, where, ...(newBuild ? { newBuild: true } : {}), ...(exOperator ? { exOperator } : {}),
    source, band, ...(opts.lessorId ? { lessorId: opts.lessorId } : {}), ...(opts.rfpId ? { rfpId: opts.rfpId } : {}), ...(opts.batchId ? { batchId: opts.batchId } : {}),
    ...(opts.spot ? { spot: { ...opts.spot } } : {}),
  };
  Object.assign(o, quoteTerms(g, {
    offerId: id, typeId: t.id, kind, builtYear, newBuild, source, lessorId: opts.lessorId, band, monthsWanted: opts.spot ? opts.months : opts.months,
    grade: opts.grade, depositMonths: opts.depositMonths, rentPerMonth: 0, reservesPerFH: 0, leaseMonths: 0, deposit: price, price,
  }));
  if (opts.handoverAt !== undefined) o.leadDays = Math.max(BAL.deliveryDays[0], Math.round((opts.handoverAt - g.now) / DAY));
  o.freeAt = g.now;
  o.index = index;
  const days = opts.days ?? (t.body === 'wide' ? BAL.v017.calls.wideDays : BAL.v017.calls.days);
  o.expires = g.now + int(r, days[0], days[1]) * DAY;
  o.created = g.now;
  o.rest = rollRest(t.id, o.cabin.j, () => range(r, 0, 1));
  const variant = pickVariant(t.id, o.builtYear, range(r, 0, 1));
  if (variant) o.variant = variant;
  return o;
}

const kindText = (o: AircraftOffer) => (o.newBuild ? 'new-build slot' : o.kind === 'buy' ? 'for sale' : 'for lease');

/** Posts an offer: one Inbox message (topic market; the UI may hide them) and a market pause request. v0.17 exported for engine/leasing. */
export function postOffer(g: GameState, o: AircraftOffer, opts: { quiet?: boolean } = {}): void {
  // v0.15 a scenario's fixed fleet: no aircraft on the market (the draw is made, so the day's other draws stay).
  if (lockOf(g, 'fleet')) return;
  const m = g.market;
  if (BAL.v017.on) {
    // v0.17 (§J.1) at most 6 lessor calls open, 2 of them widebodies (the oldest goes first); proposals, failure
    // batches and short-term offers are not counted.
    if (isCall(o)) {
      const C = BAL.v017.calls;
      const wide = typeOf(o.typeId).body === 'wide';
      const drop = (pred: (x: AircraftOffer) => boolean) => {
        const i = m.aircraft.findIndex(pred);
        if (i >= 0) m.aircraft.splice(i, 1);
      };
      while (m.aircraft.filter(isCall).length >= C.maxOpen) drop(isCall);
      if (wide) while (m.aircraft.filter((x) => isCall(x) && typeOf(x.typeId).body === 'wide').length >= C.maxWide) drop((x) => isCall(x) && typeOf(x.typeId).body === 'wide');
    }
    m.aircraft.push(o);
    if (opts.quiet) return;
  } else {
    // At most maxOpen: the oldest goes first.
    while (m.aircraft.length >= BAL.market7.maxOpen) m.aircraft.shift();
    m.aircraft.push(o);
  }
  const t = typeOf(o.typeId);
  const gate = aircraftGate(g, o.typeId);
  const weeks = Math.round(o.leadDays / 7);
  const lead = o.leadDays < 14 ? `${o.leadDays} days` : o.leadDays < 120 ? `about ${weeks} weeks` : `about ${Math.round(o.leadDays / 30.44)} months`;
  const terms = o.kind === 'buy' ? `Price ${usd(o.price)}` : `${usd(o.rentPerMonth)}/month for ${o.leaseMonths} months, deposit ${usd(o.deposit)}`;
  const city = o.site ? siteCity(o.site) : 'base';
  const who = o.newBuild
    ? `${o.lessor} offers a new-build ${shortName(t)} slot (delivery ${yearOf(g.now + o.leadDays * DAY)}, ${o.cabin.label})`
    : `${o.lessor.replace(' (used sale)', '')} offers ${o.exOperator ? `an ex-${o.exOperator}` : /^[AEIOU8]/.test(shortName(t)) ? 'an' : 'a'} ${shortName(t)} (${o.builtYear}, ${o.cabin.label})`;
  pushMessage(g, {
    tone: 'info', cat: 'company', topic: 'market', title: `Market: ${shortName(t)} ${kindText(o)}`,
    body: `${who}, handed over at ${city}. ${terms}. Handover ${lead} after signing. Open until ${fmtDate(o.expires)}.${gate.ok ? '' : ` ${gate.text} first.`}`,
    ref: { kind: 'market', id: o.id },
  });
  requestPause('marketOffer');
}

/** Monthly (and at the start): fuel and demand drift; the guaranteed narrowbody (month 1–2) and old widebody (month 4–6) leases. */
export function refreshMarket(g: GameState): void {
  const m = g.market;
  m.aircraft = m.aircraft.filter((o) => o.expires > g.now);
  // v0.8 the outlook's trend arrows compare against last month.
  m.prev = { narrow: m.narrowIndex, wide: m.wideIndex, fuel: m.fuelPrice };
  m.fuelPrice = Math.round(clamp(m.fuelPrice * (1 + gaussian(g) * 0.04) + (BAL.fuelPrice - m.fuelPrice) * 0.15, 550, 1250));
  // v0.8 (UPDATE-0.8.md §4.2): each index is pulled toward its phase target (+ the segment offset) with a little noise.
  stepCycle(g);
  const C = BAL.v08.market;
  const cy = m.cycle!;
  const tgt = C.target[cy.phase];
  m.narrowIndex = Math.round(clamp(m.narrowIndex + (tgt + cy.narrowOff - m.narrowIndex) * C.pull + gaussian(g) * C.noise, C.clamp[0], C.clamp[1]) * 1000) / 1000;
  m.wideIndex = Math.round(clamp(m.wideIndex + (tgt + cy.wideOff - m.wideIndex) * C.pull + gaussian(g) * C.noise, C.clamp[0], C.clamp[1]) * 1000) / 1000;
  m.shocks = (m.shocks ?? []).filter((x) => x.until > g.now);
  hajjShock(g);
  const month = monthKey(g.now) - monthKey(g.started);
  const r = side(g, `m${month}`);
  // v0.17 the guaranteed offers come as lessor calls priced at our grade (engine/leasing/calls.ts guaranteedCall).
  const v17 = BAL.v017.on;
  if (!m.gotNarrow && (month >= 1 || chance(r, 0.5))) {
    m.gotNarrow = true;
    const ty = typeOf(chance(r, 0.6) ? 'a320ceo' : 'b738');
    postOffer(g, v17 ? guaranteedCall(g, ty, r) : makeOffer(g, ty, { lease: true }));
  }
  // The old widebody lease shows as a teaser while the gate is still closed.
  if (!m.gotWide && month >= 3 && (month >= 5 || chance(r, 0.4))) {
    m.gotWide = true;
    const ty = typeOf(chance(r, 0.5) ? 'b763' : 'a332');
    postOffer(g, v17 ? guaranteedCall(g, ty, r, { band: 'old' }) : makeOffer(g, ty, { lease: true }));
  }
  // v0.17 the minimum-hours reserves of the closing month (refreshMarket runs before the month-end close).
  if (v17 && g.now > g.started) billMinHours(g);
  // v0.17 tightness moves monthly (engine/leasing).
  monthlyLeasing(g);
}

/**
 * v0.17 (§E.3) minimum hours: at the month end the hours under each v0.17 lease's minimum × its reserves rate are
 * posted as `reserves`, with one message when there is any ("Reserves on 45 unflown hours: $18K").
 */
function billMinHours(g: GameState): void {
  const lines = minHoursLines(g, closingMonth(g));
  const total = lines.reduce((x, l) => x + l.amount, 0);
  if (total <= 0) return;
  post(g, 'reserves', -total);
  const hours = lines.reduce((x, l) => x + l.hours, 0);
  if (g.leasing) g.leasing.stats.minHoursBilled += total;
  const who = lines.length === 1 ? ` (${lines[0].reg})` : `: ${lines.map((l) => `${l.reg} ${l.hours} h`).join(', ')}`;
  pushMessage(g, {
    tone: 'info', cat: 'finance', topic: 'market', title: `Reserves on ${hours} unflown hours: ${usd(total)}`,
    body: `New lessor leases bill a minimum of flight hours a month as maintenance reserves, flown or not${who}. Fly them more, or lease them out, to use the hours.`,
    ...(lines.length === 1 ? { ref: { kind: 'aircraft' as const, id: lines[0].aircraftId } } : {}),
  });
}

/**
 * Daily: lapsed offers leave; a new one with p = perMonth / 30.44 while fewer than maxOpen are open; within 45 days
 * of filing Widebody operations, one old 767/A330 lease when no unlocked widebody is on offer.
 */
export function dailyMarket(g: GameState): void {
  // v0.17 lessor calls (engine/leasing/calls.ts) while the v0.17 market is on; `--market=v16` keeps the v0.16 roll.
  if (BAL.v017.on) dailyCalls(g);
  else dailyMarketLegacy(g);
}

/** The v0.16 market's daily roll (the body of dailyMarket before v0.17). */
export function dailyMarketLegacy(g: GameState): void {
  const m = g.market;
  m.aircraft = m.aircraft.filter((o) => o.expires > g.now);
  const M = BAL.market7;
  const r = side(g, `d${Math.floor(g.now / DAY)}`);
  if (m.aircraft.length < M.maxOpen && chance(r, M.perMonth / 30.44)) {
    const x = weightedPick(r, eligibleTypes(g), (e) => e.w);
    if (x) postOffer(g, makeOffer(g, x.t));
  }
  postFiling(g, r, (ty, handoverAt) => makeOffer(g, typeOf(ty), { lease: true, depositMonths: 1, handoverAt }));
}

/**
 * Within 45 days of filing Widebody operations there is an unlocked widebody lease to sign: posted when none is open
 * (the one open on the filing day may lapse unsigned). v0.17 shared by the v0.16 roll and the lessor calls (`make`
 * builds the offer: legacy terms, or a v0.17 call at one month's deposit).
 */
export function postFiling(g: GameState, r: RngHolder, make: (typeId: string, handoverAt: Minute) => AircraftOffer): void {
  const m = g.market;
  const M = BAL.market7;
  const filed = g.company.pendingApprovals.find((p) => p.id === 'widebody');
  if (!m.gotWideFiled && filed) {
    const days = (g.now - filed.started) / DAY;
    // v0.8 only one handed over near the grant counts (one open on the filing day lapses months before it).
    // v0.12.1 one we can crew: of our widebody pilots' family when they fly the 767 or the A330 (a 747-400 on offer
    // left A330 pilots with nothing to fly).
    const want = postFilingType(g);
    const open = m.aircraft.some((o) => typeOf(o.typeId).body === 'wide' && o.kind === 'dryLeaseIn' && aircraftGate(g, o.typeId).ok && g.now + o.leadDays * DAY >= filed.done - 30 * DAY && (!want || typeOf(o.typeId).family === typeOf(want).family));
    if (days >= M.wideAfterFilingDays) m.gotWideFiled = true;
    else if (!open && (days >= M.wideAfterFilingDays - 1 || chance(r, 1 / 20))) {
      m.gotWideFiled = true;
      // A lessor keen to place an old widebody: one month's deposit, handed over around the approval's due date.
      // v0.12.1 the type our widebody pilots fly when they fly one of the two (filing needs 4 + 4 rated): a lessor
      // pitches what the operator can crew (the coin is still thrown, so the day's other draws stay as they were).
      const coin = chance(r, 0.5);
      postOffer(g, make(postFilingType(g) ?? (coin ? 'b763' : 'a332'), filed.done + int(r, -15, 15) * DAY));
    }
  }
}

/**
 * v0.12.1 the post-filing lessor's widebody: the 767-300ER or the A330-200 by the family most of our widebody pilots
 * (rated, joining or converting) fly; null when we have none of either (a coin decides). Pure.
 */
export function postFilingType(g: GameState): 'b763' | 'a332' | null {
  const a = ratedPilots(g, ['A330/340'], { booked: true });
  const b = ratedPilots(g, ['B757/767'], { booked: true });
  const na = Math.min(a.CPT, a.FO) * 1000 + a.CPT + a.FO;
  const nb = Math.min(b.CPT, b.FO) * 1000 + b.CPT + b.FO;
  if (na === nb) return null;
  return na > nb ? 'a332' : 'b763';
}

function registration(g: GameState): string {
  const used = new Set(Object.values(g.fleet).map((a) => a.reg));
  const prefix = g.company.regPrefix;
  const n = prefix.length <= 2 ? 4 : 3;
  for (;;) {
    let s = prefix === 'CS-' ? 'T' : '';
    while (s.length < n) s += String.fromCharCode(65 + int(g, 0, 25));
    if (!used.has(prefix + s)) return prefix + s;
  }
}

/** The player's choices when signing (registration, name, the ETOPS delivery way). */
export interface AcquireOpts {
  reg?: string; name?: string; /** v0.11 a delivery we may not ferry (ETOPS) */ delivery?: 'thisSide' | 'ferryCo';
  /** v0.17 sign a letter-of-intent lease straight, skipping the lessor's credit check: the bot's widebody-with-a-job
   * path and dev tools only (the player's dialogs always go through signLoi). */
  direct?: boolean;
}

/**
 * Signs a dry lease in (deposit) or a purchase (price). Refused when the Ladder's gate is closed (pending counts),
 * cash is short or the offer has lapsed. The aircraft is 'delivering' at the handover site until the handover; the
 * delivery ferry home is planned at once (the roster sends rated pilots out on airline tickets before it).
 */
export function acquireAircraft(g: GameState, offerId: string, opts: AcquireOpts = {}): ActionResult<{ aircraftId: string }> {
  // v0.15 a scenario's fleet is fixed.
  const lk = lockOf(g, 'fleet');
  if (lk) return { ok: false, error: lk };
  const i = g.market.aircraft.findIndex((o) => o.id === offerId);
  if (i < 0) return { ok: false, error: 'Offer not found' };
  const o = g.market.aircraft[i];
  // v0.17 a lessor's lease goes through the letter of intent and its credit check (leasing/deals.ts signLoi).
  if (usesLoi(g, o) && !opts.direct) return { ok: false, error: 'This lease starts with a letter of intent' };
  const gate = aircraftGate(g, o.typeId);
  if (!gate.ok) return { ok: false, error: `${gate.text}: apply under Company → Ladder` };
  // v0.17 the handover after the transition (engine/leasing/induction.ts; step 0: signing + the offer's lead days).
  const plan = inductionPlan(g, o);
  // v0.11 no legal ferry home on our certificate (ETOPS): the seller hands over on this side, or a ferry company
  // brings it to our base; both fly it under their own approval and charge for it (paid at signing).
  let site = o.site ?? g.company.homeBase;
  let handover = plan.ready;
  let where = o.where;
  let fee = 0;
  const block = deliveryQuote(g, o.typeId, site, handover, o.where).blocked;
  if (block) {
    if (opts.delivery === 'thisSide' && block.thisSide) {
      ({ site, where } = block.thisSide);
      handover += block.thisSide.days * DAY;
      fee = block.thisSide.fee;
    } else if (opts.delivery === 'ferryCo') {
      site = g.company.homeBase;
      handover = block.ferryCo.homeBy;
      where = `${AIRPORT_BY_CODE[site]?.city ?? site} (${site}), flown in by a ferry company`;
      fee = block.ferryCo.fee;
    } else return { ok: false, error: `No legal ferry home: every way crosses water more than ${block.capText} from an airport. Pick a handover on this side or a ferry company.` };
  }
  // v0.17 a v0.17 lease signed straight (no letter of intent): the transition and any reserves deposit are due too.
  const extra = (o.source ? o.transition ?? 0 : 0) + (o.reservesDeposit ?? 0);
  if (g.company.cash < o.deposit + fee + extra) return { ok: false, error: `Not enough cash: ${usd(o.deposit + fee + extra)} due at signing` };
  if (o.expires <= g.now) return { ok: false, error: 'This offer has expired' };
  // v0.10.2 the registration the player chose (the prefix is the registry's): in format and free; else generated
  let chosen: string | undefined;
  if (opts.reg !== undefined) {
    const prefix = g.company.regPrefix;
    const up = opts.reg.trim().toUpperCase();
    const chk = checkRegistration(g, up.startsWith(prefix) ? up.slice(prefix.length) : up);
    if (!chk.ok) return { ok: false, error: chk.reason };
    chosen = chk.reg;
  }
  g.market.aircraft.splice(i, 1);
  return signOffer(g, o, { site, handover, where, fee, pay: o.deposit, reg: chosen, name: opts.name, delivery: opts.delivery, induction: plan.induction, transition: o.source ? o.transition : undefined });
}

/** v0.17 what signOffer needs: the handover site and time, the fee and the cash due now, the registration and name. */
export interface SignOpts {
  site: string;
  handover: Minute;
  where?: string;
  /** A ferry company or the seller delivering (ETOPS), posted under `delivery`. */
  fee: number;
  /** Cash paid now (the deposit, the price; v0.17 the rest of a deposit after the holding deposit). */
  pay: number;
  /** A registration already checked (else generated). */
  reg?: string;
  name?: string;
  delivery?: 'thisSide' | 'ferryCo';
  /** v0.17 the transition plan stored on the aircraft. */
  induction?: Induction;
  /**
   * v0.17 supply: the transition cost to post now (`transition`, §G.3). acquireAircraft passes the offer's; a deal's
   * lease signing passes it when it has not posted it itself. The offer's `reservesDeposit` is always paid here.
   */
  transition?: number;
}

/**
 * v0.17 (UPDATE-0.17.md §F "Refactor") builds the signed aircraft from an offer: the cash due now, the aircraft
 * 'delivering' at the handover site, the handover and lease-end events, the delivery ferry and the message. No checks
 * (the caller made them): acquireAircraft (legacy offers, purchases) and the lease signing of a letter-of-intent deal.
 */
export function signOffer(g: GameState, o: AircraftOffer, s: SignOpts): ActionResult<{ aircraftId: string }> {
  const { site, handover, where, fee } = s;
  const chosen = s.reg;
  const opts = { delivery: s.delivery };
  const acName = cleanAircraftName(s.name ?? '');
  const t = typeOf(o.typeId);
  cashOnly(g, -s.pay, 'aircraft');
  if (fee) post(g, 'delivery', -fee);
  // v0.17 (§G.3, §E.3) the transition cost and an up-front reserves deposit (refunded at return).
  if (s.transition) post(g, 'transition', -s.transition);
  if (o.reservesDeposit && o.kind === 'dryLeaseIn') cashOnly(g, -o.reservesDeposit, 'aircraft');
  const age = Math.max(0, yearOf(g.now) - o.builtYear);
  // v0.7.2 hours and cycles on the sale model's norms (its adjustments average 1.0 on a fresh purchase).
  const w = t.body === 'wide' ? 1 : 0;
  // v0.8 pre-release: cycles on the type's own hours per cycle (a 747-400 about 1 per 8.5 h, not a narrowbody's 2 h).
  const { hours, cycles } = o.newBuild ? { hours: 0, cycles: 0 } : usedHoursCycles(o.typeId, age, range(g, 0.85, 1.15));
  // v0.10 the offer's variant (offers posted before v0.10 get a stable one).
  const variant = o.variant ?? airframeVariant(g.seed, o.id, o.typeId, o.builtYear);
  const ac: Aircraft = {
    id: nextId(g, 'a'), reg: chosen ?? registration(g), typeId: o.typeId, ...(acName ? { name: acName } : {}),
    ownership: o.kind === 'buy'
      ? { kind: 'owned', bookValue: o.price, boughtAt: g.now, boughtPrice: o.price, boughtIndex: o.index ?? (w ? g.market.wideIndex : g.market.narrowIndex), ...(o.newBuild ? { newBuild: true } : {}) }
      : {
          kind: 'dryLeaseIn', lessor: o.lessor, rentPerMonth: o.rentPerMonth, reservesPerFH: o.reservesPerFH, leaseStart: handover, leaseEnd: handover + Math.round(o.leaseMonths * MONTH), deposit: o.deposit,
          returnSite: o.spot?.base ?? returnSiteOf(o), deliveredLayout: o.cabin.layout, index: o.index ?? (t.body === 'wide' ? g.market.wideIndex : g.market.narrowIndex), ...(o.newBuild ? { newBuild: true } : {}),
          ...leaseTerms017(o, handover),
        },
    builtYear: o.builtYear, hours, cycles, ...(variant ? { variant } : {}),
    // Delivered fresh from a redelivery check (new-build: zero time).
    maint: o.newBuild
      ? { fhSinceA: 0, lastA: handover, fhSinceC: 0, lastC: handover, deferred: 0 }
      : { fhSinceA: 0, lastA: handover, fhSinceC: Math.round(range(g, 0.1, 0.4) * (t.body === 'wide' ? 6000 : 7500)), lastC: handover - int(g, 60, 300) * DAY, deferred: 0.03 },
    cabin: { ...o.cabin }, etops: t.body === 'wide' ? Math.min(180, t.etopsMax) : 0, rest: fittedRest(t.id, structuredClone(migrateRest(o)), t.rest.bunkShare === 0 && !t.rest.mro),
    // v0.9 round 3: in the v0.7.4 rest model from the start, as a reload would put it (restPlan.ts loadRest074): a save
    // made after a delivery played on with `restV` set and the straight game without it (bot --det, day 200).
    restV: 2,
    at: site, flightId: null, status: 'delivering', maintId: null, deliveredAt: handover,
    // Utilisation tracked from signing (a reload would set it at the load day otherwise: save/load determinism).
    bhSince: Math.floor(g.now / DAY),
    delivery: { site, where: where ?? `${AIRPORT_BY_CODE[site]?.city ?? site} (${site})`, handover, ferryIds: [] },
    ...(s.induction ? { induction: s.induction } : {}),
  };
  g.fleet[ac.id] = ac;
  schedule(g, handover, 'aircraft.delivery', ac.id);
  // v0.17 a short-term sublease ends on its fixed return date.
  if (ac.ownership.kind === 'dryLeaseIn' && o.spot) ac.ownership.leaseEnd = Math.max(handover + DAY, o.spot.returnAt);
  if (ac.ownership.kind === 'dryLeaseIn') schedule(g, ac.ownership.leaseEnd, 'lease.end', ac.id);
  const legs = planDeliveryFerry(g, ac.id);
  touchFlights(g);
  const rated = ratedPilots(g, [t.family]);
  const fam = familyLabel(t.family);
  const city = siteCity(site);
  const ferry = legs.length
    ? ` Handover at ${city}${o.exOperator ? ` (ex-${o.exOperator})` : ''} on ${fmtDay(handover)}; ferry home ${fmtDay(legs[0].std)}${fmtDay(legs[legs.length - 1].sta) !== fmtDay(legs[0].std) ? `–${fmtDay(legs[legs.length - 1].sta)}` : ''}${legs.length > 1 ? ` via ${legs.slice(0, -1).map((l) => AIRPORT_BY_CODE[l.to]?.city ?? l.to).join(', ')}` : ''}. Our pilots deadhead out on airline flights before that.`
    : ` Handover at ${city} on ${fmtDay(handover)}.`;
  // v0.11 flown in under someone else's approval (we may not ferry it across).
  const via = fee ? ` ${opts.delivery === 'ferryCo' ? 'A ferry company flies it to us' : `The seller ferries it to ${city}`} under its own ETOPS approval (${usd(fee)}).` : '';
  const crew = rated.CPT >= 1 && rated.FO >= 1 ? '' : ` No ${fam}-rated pilots yet: book a conversion before ${fmtDay(legs[0]?.std ?? handover)}.`;
  pushMessage(g, {
    tone: 'good', cat: 'company', title: `${shortName(t)} signed: ${ac.reg}`,
    body: `${o.kind === 'buy' ? `Bought for ${usd(o.price)}` : `Leased from ${o.lessor} at ${usd(o.rentPerMonth)}/month for ${o.leaseMonths} months`}.${ferry}${via}${crew}`,
    ref: { kind: 'aircraft', id: ac.id },
  });
  return { ok: true, msg: `${ac.reg} signed · handover at ${city} ${fmtDay(handover)}`, data: { aircraftId: ac.id } };
}

/**
 * v0.17 (§E, §I) the lease terms a v0.17 offer carries onto the lease: the lessor's id, minimum hours, the next
 * reserves escalation (a year after the handover), the half-life share at return, our grade, the up-front reserves
 * deposit, a short-term sublease's airline. Nothing for a legacy offer. Pure.
 */
export function leaseTerms017(o: AircraftOffer, handover: Minute): Partial<Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>> {
  if (!o.source) return {};
  return {
    ...(o.lessorId ? { lessorId: o.lessorId } : {}),
    ...(o.minFH ? { minFH: o.minFH, reservesEscAt: handover + Math.round(12 * MONTH) } : {}),
    ...(o.halfLifeShare !== undefined ? { halfLifeShare: o.halfLifeShare } : {}),
    ...(o.grade ? { grade: o.grade } : {}),
    ...(o.reservesDeposit ? { reservesDeposit: o.reservesDeposit } : {}),
    ...(o.spot ? { spot: { airline: o.spot.airline, base: o.spot.base } } : {}),
  };
}

/** v0.10.2 names (or renames) an aircraft; an empty name clears it. The registration stays as registered. */
export function renameAircraft(g: GameState, aircraftId: string, name: string): ActionResult {
  const ac = g.fleet[aircraftId];
  if (!ac) return { ok: false, error: 'Aircraft not found' };
  const n = cleanAircraftName(name);
  if (n) ac.name = n;
  else delete ac.name;
  return { ok: true, msg: n ? `${ac.reg} named ${n}` : `${ac.reg}: name removed` };
}

/** 'aircraft.delivery': on the AOC at the handover site (v0.6 deliveries without a site: at home base). */
export function onDelivery(g: GameState, ev: SimEvent): void {
  const ac = g.fleet[ev.id];
  if (!ac || ac.status !== 'delivering') return;
  ac.status = 'available';
  g.stats.deliveries = (g.stats.deliveries ?? 0) + 1;
  touchFlights(g);
  const dl = ac.delivery;
  if (dl && dl.site !== g.company.homeBase) {
    ac.at = dl.site;
    handoverMessage(g, ac);
    return;
  }
  ac.at = g.company.homeBase;
  if (dl) dl.arrived = g.now;
  pushMessage(g, { tone: 'good', cat: 'company', title: `${ac.reg} delivered`, body: `The ${typeOf(ac.typeId).name} is on the AOC at ${g.company.homeBase}.`, ref: { kind: 'aircraft', id: ac.id }, cue: 'delivered' });
}

/** 'lease.end': a booked return ends with its check (leaseReturn.ts); else return at base when free, or roll on a month at +10%. */
export function onLeaseEnd(g: GameState, ev: SimEvent): void {
  const ac = g.fleet[ev.id];
  // v0.14.1 (M3) an extension agreed earlier starts now (its rent).
  if (ac) applyRentStep(g, ac);
  if (!ac || ac.ownership.kind !== 'dryLeaseIn' || ac.ownership.leaseEnd > g.now || ac.returning) return;
  const busy = ac.status !== 'available' || ac.at !== g.company.homeBase || flightsOf(g, ac.id).some((f) => f.status === 'scheduled' || f.status === 'enroute')
    || Object.values(g.contracts).some((c) => (c.status === 'signed' || c.status === 'active') && c.aircraftIds.includes(ac.id));
  // v0.17 (§I.2) a short-term sublease not back on its date: a week more at twice the rent, until it is returned.
  if (ac.ownership.spot) {
    const own = ac.ownership;
    const sp = own.spot!;
    sp.rent ??= own.rentPerMonth;
    own.leaseEnd = g.now + 7 * DAY;
    own.prevRent = { until: g.now, rent: own.rentPerMonth };
    own.rentPerMonth = Math.round(sp.rent * BAL.v017.terms.spotReturn.lateX);
    schedule(g, own.leaseEnd, 'lease.end', ac.id);
    pushMessage(g, {
      tone: 'warn', cat: 'company', title: `${ac.reg} is late back to ${sp.airline}`,
      body: `The short-term lease ended. Until ${ac.reg} is back at ${siteCity(sp.base)}, ${sp.airline} charges twice the rent: ${usd(own.rentPerMonth)}/month. Book the return now.`,
      ref: { kind: 'aircraft', id: ac.id },
    });
    return;
  }
  // v0.12.1 a v0.7 lease (return site and return conditions) is never handed back for free: with no return booked
  // it rolls on a month at +10% and the lease-end choice comes again (the return check, its costs, the deposit).
  const terms = !!ac.ownership.returnSite;
  if (busy || terms) {
    ac.ownership.leaseEnd = g.now + Math.round(MONTH);
    // v0.14.1 (M3) the +10 % from today: the days of this month before the roll keep the old rent.
    ac.ownership.prevRent = { until: g.now, rent: ac.ownership.rentPerMonth };
    ac.ownership.rentPerMonth = Math.round(ac.ownership.rentPerMonth * 1.1);
    ac.ownership.noticeGiven = false;
    schedule(g, ac.ownership.leaseEnd, 'lease.end', ac.id);
    const why = busy ? `${ac.reg} is still working` : `No return is booked for ${ac.reg}`;
    pushMessage(g, { tone: 'warn', cat: 'company', title: `Lease extended: ${ac.reg}`, body: `${why}, so the lease rolls on a month at ${usd(ac.ownership.rentPerMonth)} (+10%). Book the return or extend.`, ref: { kind: 'aircraft', id: ac.id } });
    return;
  }
  if (ac.ownership.deposit) cashOnly(g, ac.ownership.deposit, 'aircraft');
  if (ac.ownership.reservesDeposit) cashOnly(g, ac.ownership.reservesDeposit, 'aircraft');
  delete g.fleet[ac.id];
  touchFlights(g);
  pushMessage(g, { tone: 'info', cat: 'company', title: `${ac.reg} returned`, body: `Redelivered to ${ac.ownership.lessor}.${ac.ownership.deposit ? ` Deposit ${usd(ac.ownership.deposit)} refunded.` : ''}` });
}

// ---------- v0.7 market view ----------

export interface MarketOfferView {
  offer: AircraftOffer; typeId: string; gate: AircraftGate; quote: DeliveryQuote;
  crew: { level: 'ok' | 'warn' | 'bad'; rated: number; text: string };
  /** Days until it lapses (whole days, for 'Open 9 more days'). */ daysLeft: number;
  /** 'Return at Shannon · 7-day check · cabin back to 18J/282Y' (leases). */
  returnText: string | null;
}

/** Open offers, newest first, with gate, delivery quote, crew and return terms. Pure. */
export function marketView(g: GameState): MarketOfferView[] {
  return g.market.aircraft
    .filter((o) => o.expires > g.now)
    .map((o) => {
      const t = typeOf(o.typeId);
      const site = o.site ?? g.company.homeBase;
      const handover = g.now + o.leadDays * DAY;
      const quote = deliveryQuote(g, o.typeId, site, handover, o.where);
      const r = ratedPilots(g, [t.family]);
      const n = r.CPT + r.FO;
      const fam = familyLabel(t.family);
      const convDays = BAL.conv.pilotDays;
      const ferryAt = quote.legs[0]?.std ?? handover;
      const crew = r.CPT >= 1 && r.FO >= 1
        ? { level: 'ok' as const, rated: n, text: `${n} ${fam} pilots` }
        : { level: (ferryAt - g.now > (convDays + BAL.conv.leadDays + 3) * DAY ? 'warn' : 'bad') as 'warn' | 'bad', rated: n, text: `No ${fam} pilots: convert or hire (${convDays} days)` };
      const back = returnSiteOf(o);
      const ret = o.kind !== 'dryLeaseIn' ? null
        : o.spot ? `Back to ${o.spot.airline} at ${siteCity(o.spot.base)} on ${fmtDay(o.spot.returnAt)} · 1-day inspection`
        : `Return at ${siteCity(back)} · ${BAL.leaseReturn.checkDays[t.body === 'wide' ? 1 : 0]}-day check · cabin back to ${o.cabin.label}${o.halfLifeShare !== undefined && o.halfLifeShare !== BAL.leaseReturn.halfLifeShare ? ` · half-life ${o.halfLifeShare}` : ''}`;
      return { offer: o, typeId: o.typeId, gate: aircraftGate(g, o.typeId), quote, crew, daysLeft: Math.max(0, Math.ceil((o.expires - g.now) / DAY)), returnText: ret };
    })
    .sort((a, b) => (b.offer.created ?? 0) - (a.offer.created ?? 0) || (a.offer.id < b.offer.id ? 1 : -1));
}

/** v0.7 dev: posts an offer now (type, kind, new-build, handover site); returns its id. */
export function devMarketOffer(g: GameState, typeId?: string, opts: { kind?: 'dryLeaseIn' | 'buy'; newBuild?: boolean; site?: string } = {}): string {
  const t = typeOf(typeId && ACMI_TYPES_LIST.some((x) => x.id === typeId) ? typeId : 'a320ceo');
  const o = makeOffer(g, t, { kind: opts.newBuild ? undefined : opts.kind ?? 'dryLeaseIn', newBuild: opts.newBuild ?? false, site: opts.site });
  postOffer(g, o);
  return o.id;
}

// ---------- v0.8 market cycle and outlook (UPDATE-0.8.md §4) ----------

const PHASE_NEXT: Record<MarketPhase, [MarketPhase, number][]> = {
  steady: [['boom', 0.35], ['soft', 0.45], ['steady', 0.2]],
  boom: [['steady', 0.6], ['soft', 0.4]],
  soft: [['slump', 0.35], ['steady', 0.65]],
  slump: [['soft', 0.5], ['steady', 0.5]],
};
const PHASE_TITLE: Record<MarketPhase, string> = {
  boom: 'The ACMI market is booming', steady: 'The ACMI market has steadied', soft: 'The ACMI market is softening', slump: 'The ACMI market is in a slump',
};
const PHASE_BODY: Record<MarketPhase, string> = {
  boom: 'Airlines want every spare aircraft: more offers and rates about 15 % higher for the next 6–12 months. Long contracts signed now keep their rates.',
  steady: 'Demand is back to normal: the usual number of offers at the usual rates.',
  soft: 'Airlines are taking fewer extra aircraft: fewer offers and rates about 8 % lower for the next 6–12 months. Long contracts signed now keep their rates.',
  slump: 'Airlines are parking aircraft, not leasing them: far fewer offers and rates about 18 % lower for the next 6–12 months. Long contracts signed now keep their rates.',
};
const MONTH_MIN = 30.44 * DAY;

/** A cycle for a game or save that has none: steady for 9 months. */
export function defaultCycle(t: number): NonNullable<GameState['market']['cycle']> {
  return { phase: 'steady', since: t, until: t + Math.round(9 * MONTH_MIN), narrowOff: 0, wideOff: 0 };
}

/** Monthly: the phase ends → the next one (side stream per month), new offsets, one message. */
function stepCycle(g: GameState): void {
  const m = g.market;
  m.cycle ??= defaultCycle(g.now);
  const cy = m.cycle;
  if (g.now < cy.until) return;
  const r = side(g, `cycle:${monthKey(g.now)}`);
  const C = BAL.v08.market;
  const phase = weightedPick(r, PHASE_NEXT[cy.phase], ([, w]) => w)![0];
  setPhase(g, phase, int(r, C.months[phase][0], C.months[phase][1]), r);
}

/** Sets the market phase for `months` (a recession forces a slump). One message when the phase changes. */
export function setPhase(g: GameState, phase: MarketPhase, months: number, r: RngHolder = side(g, `phase:${g.now}`)): void {
  const C = BAL.v08.market;
  const was = g.market.cycle?.phase;
  const off = () => Math.round(range(r, -C.offset, C.offset) * 1000) / 1000;
  g.market.cycle = { phase, since: g.now, until: g.now + Math.round(months * MONTH_MIN), narrowOff: off(), wideOff: off() };
  if (was && was !== phase) pushMessage(g, { tone: phase === 'boom' ? 'good' : phase === 'steady' ? 'info' : 'warn', cat: 'commercial', title: PHASE_TITLE[phase], body: PHASE_BODY[phase] });
}

/** A Hajj overlapping June raises widebody demand +0.08 for its weeks (added a month ahead, once). */
function hajjShock(g: GameState): void {
  const h = nextHajj(g.now, 1)[0];
  if (!h || g.now < h.pre[0] - 31 * DAY) return;
  const june = (t: number) => new Date(Date.UTC(2000, 0, 1) + t * 60_000).getUTCMonth() === 5;
  if (!june(h.pre[0]) && !june(h.pre[1]) && !june(h.post[0]) && !june(h.post[1])) return;
  const text = `Hajj ${h.ah} in June`;
  if ((g.market.shocks ?? []).some((x) => x.text === text)) return;
  addShock(g, { seg: 'wide', delta: 0.08, until: h.post[1], text });
  // v0.17 the Hajj weeks tighten widebody supply too (§A.3).
  hajjSupplyShock(g, h.post[1], text);
}

/** Demand index of a segment with today's shocks (pricing and offer volume read this). Pure. */
export function segIndex(g: GameState, seg: 'narrow' | 'wide'): number {
  let idx = seg === 'wide' ? g.market.wideIndex : g.market.narrowIndex;
  for (const s of g.market.shocks ?? []) if (s.until > g.now && (s.seg === 'all' || s.seg === seg)) idx += s.delta;
  return Math.round(idx * 1000) / 1000;
}

/** Adds a demand shock (world events, Hajj weeks). */
export function addShock(g: GameState, x: Omit<MarketShock, 'id'>): void {
  const list = (g.market.shocks ??= []);
  list.push({ id: nextId(g, 'sh'), ...x });
}

/**
 * v0.14 ordinary market offers a week (the player: far fewer, especially while earning a name): by company standing
 * (Newcomer 1.5, Established 3.1, Respected 4.6) for its usual fleet, a little more or less per aircraft. Pure.
 */
/** Seasonal demand by month, Jan–Dec (DESIGN §5.1.1; v0.14.1 here, so the outlook counts it as the offer draw does). */
export const SEASON_F = [0.7, 0.9, 1.1, 1.2, 1.1, 1.0, 1.0, 0.9, 0.9, 0.9, 0.8, 0.9];

export function marketPerWeek(g: GameState): number {
  const M = BAL.marketOffers;
  const s = Math.min(2, g.company.standing ?? 0);
  const n = Object.values(g.fleet).filter((a) => a.status !== 'stored' && a.status !== 'leasedOut').length;
  const fleetF = Math.max(M.fleetClamp[0], Math.min(M.fleetClamp[1], 1 + M.fleetSlope * (n - M.fleetRef[s])));
  return M.perWeek[s] * fleetF;
}

/** Fleet-weighted demand: offer volume × (index)² (slump ≈ 0.67, boom ≈ 1.32). Pure. */
export function demandFactor(g: GameState): number {
  let w = 0;
  let n = 0;
  for (const ac of Object.values(g.fleet)) {
    if (ac.status === 'stored') continue;
    w += segIndex(g, typeOf(ac.typeId).body === 'wide' ? 'wide' : 'narrow');
    n++;
  }
  const idx = n ? w / n : segIndex(g, 'narrow');
  return Math.round(idx * idx * 1000) / 1000;
}

export interface MarketOutlook {
  phase: MarketPhase;
  phaseText: string;
  narrow: { index: number; trend: -1 | 0 | 1; text: string };
  wide: { index: number; trend: -1 | 0 | 1; text: string };
  fuel: { price: number; trend: -1 | 0 | 1; text: string };
  season: { name: string; text: string };
  hajj: { arafah: number; pre: [number, number]; post: [number, number]; ah: number }[];
  antarctic: [number, number];
  shocks: { text: string; until: number }[];
  offersText: string;
  /** v0.17 (§A.4) aircraft supply: the three tightest and the two easiest types near us, with a trend (empty with the v0.16 market). */
  supply: { typeId: string; word: string; trend: -1 | 0 | 1; tight: number }[];
  /** 'A330-200 very tight ↑ · A320ceo normal ↓' ('' with the v0.16 market). */
  supplyText: string;
}

const trendOf = (now: number, prev: number | undefined, band: number): -1 | 0 | 1 => (prev === undefined || Math.abs(now - prev) <= band ? 0 : now > prev ? 1 : -1);
const levelWord = (i: number) => (i >= 1.12 ? 'high' : i >= 1.04 ? 'firm' : i >= 0.96 ? 'steady' : i >= 0.88 ? 'soft' : 'weak');
const arrow = (t: -1 | 0 | 1) => (t > 0 ? '↑' : t < 0 ? '↓' : '');
const PHASE_LINE: Record<MarketPhase, string> = {
  boom: 'Boom: airlines want every spare aircraft; more offers and rates about 15 % higher.',
  steady: 'Steady: the usual number of offers at the usual rates.',
  soft: 'Soft: airlines take fewer extra aircraft; fewer offers and rates about 8 % lower.',
  slump: 'Slump: airlines are parking aircraft; far fewer offers and rates about 18 % lower.',
};

/** The market outlook (§4.4): phase, segment demand, fuel, season, the next Hajj windows, shocks. Pure. */
export function marketOutlook(g: GameState): MarketOutlook {
  const m = g.market;
  const cy = m.cycle ?? defaultCycle(g.now);
  const n = segIndex(g, 'narrow');
  const w = segIndex(g, 'wide');
  const nt = trendOf(m.narrowIndex, m.prev?.narrow, 0.01);
  const wt = trendOf(m.wideIndex, m.prev?.wide, 0.01);
  const ft = trendOf(m.fuelPrice, m.prev?.fuel, 10);
  const mo = new Date(Date.UTC(2000, 0, 1) + g.now * 60_000).getUTCMonth();
  const season = mo >= 5 && mo <= 8 ? { name: 'Summer peak', text: 'Rates about 15 % up for summer starts; everyone is busy.' }
    : mo >= 10 || mo <= 2 ? { name: 'Winter trough', text: 'Rates about 15 % down for winter starts; aircraft sit idle.' }
    : mo <= 4 ? { name: 'Spring', text: 'Airlines are planning their summer: season bases are signed now.' }
    : { name: 'Autumn', text: 'The summer is ending: shorter programmes and winter sun.' };
  const hj = nextHajj(g.now, 3);
  const nextH = hj.find((h) => h.pre[0] > g.now);
  const hajjIn = nextH ? Math.ceil((nextH.pre[0] - g.now) / DAY) : 0;
  if (nextH && hajjIn <= 120) season.name = `${season.name} · Hajj in ${hajjIn} d`;
  // v0.14 the ordinary market offers a week at our standing and size (tenders, calls and leads come on top).
  // v0.14.1 with this month's season and the scenario's pace, as contracts/offers.ts offerRate draws them.
  const perWeek = marketPerWeek(g) * SEASON_F[mo] * demandFactor(g) * (g.scen?.rate ?? 1);
  return {
    phase: cy.phase, phaseText: PHASE_LINE[cy.phase],
    narrow: { index: n, trend: nt, text: `Narrowbody demand ${arrow(nt)} ${levelWord(n)}`.replace('  ', ' ') },
    wide: { index: w, trend: wt, text: `Widebody demand ${arrow(wt)} ${levelWord(w)}`.replace('  ', ' ') },
    fuel: { price: m.fuelPrice, trend: ft, text: `Fuel $${m.fuelPrice}/t ${arrow(ft)}`.trim() },
    season,
    hajj: hj.map((h) => ({ arafah: h.arafah, pre: h.pre, post: h.post, ah: h.ah })),
    antarctic: antarcticSeason(g.now),
    shocks: (m.shocks ?? []).filter((x) => x.until > g.now).map((x) => ({ text: `${x.text}: ${x.delta > 0 ? '+' : '−'}${Math.round(Math.abs(x.delta) * 100)} % ${x.seg === 'all' ? '' : `${x.seg}body `}demand until ${fmtDay(x.until)}`.replace('  ', ' '), until: x.until })),
    offersText: `About ${Math.round(perWeek * 10) / 10} new market offers a week at our standing and size; urgent calls, repeat work and leads come on top`,
    supply: supplyOutlook(g),
    supplyText: supplyText(g),
  };
}

/** v0.7 load: v0.6 offers hand over at base; leases return at base with today's cabin. v0.8: the market cycle. */
export function loadMarket(g: GameState): void {
  g.market.cycle ??= defaultCycle(g.now);
  g.market.shocks ??= [];
  for (const o of g.market.aircraft) {
    o.site ??= g.company.homeBase;
    // v0.27.6 an A380 offer with a cabin the type no longer lists (12J/459Y, 60J/411Y) takes one of today's. Our own
    // airframes keep theirs until a refit.
    const t = ACMI_TYPES_LIST.find((x) => x.id === o.typeId);
    if (t?.cabinRoll && !t.cabins.some((c) => c.label === o.cabin.label)) o.cabin = marketCabin(t, o.id);
  }
  for (const ac of Object.values(g.fleet)) {
    if (ac.ownership.kind !== 'dryLeaseIn') continue;
    ac.ownership.returnSite ??= g.company.homeBase;
    ac.ownership.deliveredLayout ??= ac.cabin.layout;
  }
}
