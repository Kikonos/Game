// v0.19 timetable and route flights (UPDATE-0.19.md §D, §H.5). A series makes dated rotations (out and back, every
// sector); rotations become real flights on a picked aircraft BAL.v019.ops.materialiseDays before departure, under the
// route's contract (archetype 'scheduled', a charter at price 0: trip moves, sub-charters, crew, positioning and the
// flight sheet work unchanged). The player moves or cancels single rotations or whole series at a small cost.

import { AIRPORT_BY_CODE } from '../../data/airports';
import { BAL } from '../core/balance';
import { inCurfew } from '../core/curfew';
import { addFlight, liveFlightsOf, nextId, removeFlights, retimeFlight, touchFlights } from '../core/entities';
import { cashOnly, post } from '../core/ledger';
import { blockMinutes, maxSectorNm, typeOf } from '../core/perf';
import { distanceNm } from '../core/geo';
import { schedule } from '../core/queue';
import { DAY, fmtDay, fmtTime } from '../core/time';
import type { Contract, Flight, GameState, Minute } from '../core/types';
import { relinkPositioning } from '../contracts/schedule';
import { anchorsOf } from '../contracts/plan';
import { autoRoster } from '../crew/roster';
import { noteRouteSub } from './costs';
import { cabinFor, localMonth, localToUtc, localWeekday, marketOfRoute, rotationTimes, seasonCode, usd } from './model';
import { bumpRoute } from './reputation';
import { pnlOf } from './revenue';
import { pushRouteNote } from './notes';
import { setRouteCabin } from './cabin';
import { chosenTails, reclaimTail, refundSub } from './tail';
import type { Rotation, Route, RouteSeries, SectorLoad } from './types';
import { rivalById } from '../ops/localCharter';

const HORIZON = () => BAL.v019.ops.horizonDays * DAY;

/** Dates (UTC of the first departure) a series makes between its dates, at its local departure time at the origin. */
export function seriesDates(g: GameState, route: Route, s: RouteSeries): Minute[] {
  const m = marketOfRoute(route);
  if (!m) return [];
  const out: Minute[] = [];
  const from = Math.max(s.from, g.started);
  const to = s.to;
  // Walk local days at the origin.
  for (let day = Math.floor(from / DAY) * DAY - DAY; day <= to + DAY; day += DAY) {
    const dep = localToUtc(m.from, day + 12 * 60, s.out);
    if (dep < from || dep > to) continue;
    // v0.23.2 a seasonal series flies only in its months.
    if (s.months !== undefined && !(s.months & (1 << localMonth(m.from, dep)))) continue;
    const wd = localWeekday(m.from, dep);
    if (s.monthly) {
      if (wd !== s.monthly.weekday) continue;
      const d = new Date(Date.UTC(2000, 0, 1) + (dep + 0) * 60_000);
      const dom = d.getUTCDate();
      const dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      const nth = Math.ceil(dom / 7);
      if (s.monthly.nth === -1 ? dom + 7 <= dim : nth !== s.monthly.nth) continue;
    } else {
      if (!(s.days & (1 << wd))) continue;
      if (s.every > 1) {
        const weeks = Math.floor((Math.floor(dep / DAY) - Math.floor(s.from / DAY)) / 7);
        if (weeks % s.every) continue;
      }
    }
    if (!out.includes(dep)) out.push(dep);
  }
  return out;
}

/** A fresh rotation of a series at a departure (sectors with the series' seats, nothing booked). */
export function newRotation(g: GameState, route: Route, s: RouteSeries, dep: Minute): Rotation | null {
  const m = marketOfRoute(route);
  if (!m) return null;
  const times = rotationTimes(m, s, dep);
  const ac = s.tail ? g.fleet[s.tail] : undefined;
  const cab = ac && ac.typeId === s.typeId ? { j: ac.cabin.j + ac.cabin.w, y: ac.cabin.y } : cabinFor(s.typeId, s.layout);
  const sectors: SectorLoad[] = times.map((x) => ({ from: x.from, to: x.to, capJ: cab.j, capY: cab.y, bookedJ: 0, bookedY: 0, cargoKg: 0 }));
  return { id: nextId(g, 'ro'), routeId: route.id, seriesId: s.id, dep, status: 'planned', sectors };
}

/** §D.2 the dated rotations a series makes (pure: new objects, not stored). */
export function seriesRotations(g: GameState, route: Route, s: RouteSeries): Rotation[] {
  const out: Rotation[] = [];
  for (const dep of seriesDates(g, route, s)) {
    const r = newRotation(g, route, s, dep);
    if (r) out.push(r);
  }
  return out;
}

/** The planned times of a rotation's sectors (its flights' when they exist, else from the series; `ours`: a sub-charter's at our own times). */
export function rotationSchedule(g: GameState, route: Route, rot: Rotation, ours = false): { std: Minute; sta: Minute }[] {
  const m = marketOfRoute(route);
  const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
  const base = m && s ? rotationTimes(m, s, rot.dep) : [];
  return rot.sectors.map((sec, i) => {
    const f = sec.flightId ? g.flights[sec.flightId] : undefined;
    if (f && f.status !== 'cancelled' && !(ours && f.operatedBy)) return { std: f.std, sta: f.sta };
    return base[i] ? { std: base[i].std, sta: base[i].sta } : { std: rot.dep, sta: rot.dep };
  });
}

/**
 * Files the timetable: rotations of every series inside the sales horizon (331 days), keeping the ones already on
 * sale (their bookings) and adding the new dates. Called when sales open and daily as the horizon rolls on.
 */
export function fileRotations(g: GameState, route: Route): number {
  if ((route.status !== 'onSale' && route.status !== 'operating') || route.closing) return 0;
  const until = g.now + HORIZON();
  rollSeries(route, until);
  let n = 0;
  // v0.24.1 a resumed route: the dates cancelled when it was suspended or wound down are sold again.
  const back = route.resumed;
  const have = new Set(route.rotations.filter((r) => !(back !== undefined && r.status === 'cancelled' && (r.notice ?? 0) <= back && r.dep >= (route.refileFrom ?? 0))).map((r) => `${r.seriesId}@${r.dep}`));
  for (const s of route.series) {
    if (s.from > until) continue;
    for (const dep of seriesDates(g, route, { ...s, to: Math.min(s.to, until) })) {
      if (dep <= g.now + 60 || dep < (route.refileFrom ?? 0) || have.has(`${s.id}@${dep}`)) continue;
      // A rotation moved by the player keeps its own date: no second one on its old slot.
      if (route.rotations.some((r) => r.seriesId === s.id && r.moved && Math.abs(r.dep - r.moved - dep) < 1)) continue;
      const r = newRotation(g, route, s, dep);
      if (!r) continue;
      route.rotations.push(r);
      n++;
    }
  }
  if (n) route.rotations.sort((a, b) => a.dep - b.dep);
  // Old flown and cancelled rotations: keep a year for the route page and trends.
  const keep = g.now - 400 * DAY;
  if (route.rotations.length > 60) route.rotations = route.rotations.filter((r) => r.dep >= keep || (r.status !== 'flown' && r.status !== 'cancelled'));
  return n;
}

/**
 * r3-fix a rolling series (the launch's) carries on: its end moves on 52 weeks at a time (the weekdays stay) to keep
 * ahead of the sales horizon, as an airline files each season's timetable on from the last.
 */
export function rollSeries(route: Route, until: Minute): void {
  for (const s of route.series) {
    if (!s.roll) continue;
    while (s.to < until + DAY) s.to += 364 * DAY;
  }
}

/** The route's contract (one per route): created at the first flights. */
export function routeContract(g: GameState, route: Route): Contract {
  const id = route.contractIds[route.contractIds.length - 1];
  const have = id ? g.contracts[id] : undefined;
  if (have) return have;
  const m = marketOfRoute(route);
  const used = new Set(Object.values(g.contracts).filter((c) => c.status === 'signed' || c.status === 'active').map((c) => c.color));
  let color = 0;
  while (used.has(color) && color < 7) color++;
  const season = seasonCode(g.now).code;
  const c: Contract = {
    id: nextId(g, 'k'), offerId: '', archetype: 'scheduled', clientId: route.model === 'partner' && route.partnerId ? route.partnerId : g.network!.ownClientId ?? 'own',
    title: `Scheduled: ${m ? `${m.from}–${m.to}` : route.marketId}`,
    product: { kind: 'charter', price: 0, depositPct: 0, balanceDaysBefore: 0, fuelEscalation: false },
    pattern: { kind: 'legs', legs: [] },
    requirements: { minSeats: 0, longestSectorNm: 0, minRunwayM: 0, etops: 0, approvals: [], extraCabin: 0 },
    penalties: { cancelScale: [], perDelay: 0, perCancelledLeg: 0 },
    payment: { basis: 'advance', dueDays: 0, depositPct: 0 },
    effects: {},
    aircraftIds: [], start: g.now, end: g.now + 400 * DAY, signed: g.now, status: 'active', generatedUntil: g.now,
    use: {}, billedMonths: [], color, balanceAt: null, invoiced: 0, accrued: 0, legsFlown: 0, legsOnTime: 0,
    sched: { routeId: route.id, season },
  };
  g.contracts[c.id] = c;
  route.contractIds.push(c.id);
  return c;
}

/** Flight number of a route sector: out sectors odd (the route's number), back sectors even. */
function flightNoOf(g: GameState, route: Route, out: boolean): string {
  const m = marketOfRoute(route);
  const pre = route.model === 'partner' && m?.partner ? m.partner.code : g.company.icao;
  return `${pre}${route.flightNo + (out ? 0 : 1)}`;
}

/**
 * Is the aircraft free from `a` to `b`: no flight, check or base programme (its days not generated yet included),
 * dry lease or held job in the way (contracts/plan anchorsOf)?
 */
export function freeBetween(g: GameState, aircraftId: string, a: Minute, b: Minute, ignore?: Set<string>): boolean {
  for (const x of anchorsOf(g, aircraftId)) {
    if (x.kind === 'start' || (x.kind === 'flight' && ignore?.has(x.id))) continue;
    if (x.std < b && x.sta > a) return false;
  }
  return true;
}

/** Time kept before a rotation for an aircraft that is elsewhere then to fly to its first airport. */
export const POSITION_MIN = 6 * 60;

/**
 * The window an aircraft needs for a rotation: a turn after it, and a turn before it plus time to fly to its first
 * airport (POSITION_MIN). v0.28 an aircraft already there then (back from another route's round trip) needs only
 * the turn: the player's CS-TEG, Lisbon–Casablanca in the morning, fits Lisbon–Frankfurt in the afternoon. Pure.
 */
export function windowOn(g: GameState, route: Route, rot: Rotation, aircraftId?: string): { a: Minute; b: Minute } {
  const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
  // v0.30.1 (seed 2 MLA routes, 9H-IHN) at our own times, as flyRotation plans them: a sub-charter's rival flies its
  // own slot (BM351 a day and a half later), and read so, Malta–Benghazi was taken back onto Ryanair's Dublin legs.
  const times = rotationSchedule(g, route, rot, true);
  const turn = typeOf(s?.typeId ?? '')?.turnMin ?? 60;
  const std = times[0].std;
  const b = times[times.length - 1].sta + turn;
  const origin = marketOfRoute(route)?.from;
  if (!aircraftId || !origin || !g.fleet[aircraftId]) return { a: std - turn - POSITION_MIN, b };
  // v0.30 and after it, the move on to the aircraft's next job when that leaves from elsewhere (MLA bot: 9H-ANZ took
  // Malta–Benghazi back to Malta at 09:35 before a Lisbon–São Tomé charter at 12:10; the empty Malta–Lisbon landed 13:35).
  const next = whereAfter(g, aircraftId, times[times.length - 1].sta, rot);
  const on = next && next !== origin ? Math.max(POSITION_MIN, blockMinutes(g.fleet[aircraftId].typeId, origin, next) + turn) : 0;
  return { a: std - turn - (whereBefore(g, aircraftId, std - turn, rot) === origin ? 0 : POSITION_MIN), b: b + on };
}

/** v0.30 where the aircraft's next job after `t` leaves from by its plan (flight, check or job; this rotation's own left out). Pure. */
function whereAfter(g: GameState, aircraftId: string, t: Minute, rot: Rotation): string | undefined {
  const own = new Set(rot.sectors.map((x) => x.flightId).filter((x): x is string => !!x));
  let next: { std: Minute; from: string } | undefined;
  for (const x of anchorsOf(g, aircraftId)) {
    if (x.kind === 'start' || (x.kind === 'flight' && own.has(x.id)) || x.std < t) continue;
    if (!next || x.std < next.std) next = x;
  }
  return next?.from;
}

/** Where the aircraft is at `t` by its plan (the last flight, check or job ending by then; this rotation's own left out). Pure. */
function whereBefore(g: GameState, aircraftId: string, t: Minute, rot: Rotation): string | undefined {
  const own = new Set(rot.sectors.map((x) => x.flightId).filter((x): x is string => !!x));
  let at: string | undefined = g.fleet[aircraftId]?.at;
  let end = -Infinity;
  for (const x of anchorsOf(g, aircraftId)) {
    if ((x.kind === 'flight' && own.has(x.id)) || x.sta > t || x.sta < end) continue;
    at = x.to;
    end = x.sta;
  }
  return at;
}

/** Aircraft that can fly the rotation (type, cabin, free), best first: the pinned tail, then the least used. */
export function candidates(g: GameState, route: Route, rot: Rotation, sameTypeOnly = false): string[] {
  const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
  if (!s) return [];
  const far = windowOn(g, route, rot);
  const use = (id: string) => (g.fleet[id].bhDays ?? []).reduce((x, d) => x + d[1], 0);
  const ok = Object.values(g.fleet).filter((ac) => {
    if (ac.status === 'leasedOut' || ac.status === 'stored' || ac.sale || ac.deliveredAt > far.a) return false;
    if (ac.typeId !== s.typeId && (sameTypeOnly || typeOf(ac.typeId)?.body !== typeOf(s.typeId)?.body)) return false;
    const { a, b } = windowOn(g, route, rot, ac.id);
    return freeBetween(g, ac.id, a, b);
  });
  const rank = (id: string) => (id === s.tail ? 0 : g.fleet[id].typeId === s.typeId ? (g.fleet[id].cabin.layout === s.layout ? 1 : 2) : 3);
  // v0.26 after the chosen aircraft: one that seats what was sold (business seats for the business passengers, then
  // enough seats in all), then one no other series chose (another route's chosen aircraft is its first choice).
  const needJ = Math.max(0, ...rot.sectors.map((x) => x.bookedJ));
  const need = Math.max(0, ...rot.sectors.map((x) => x.bookedJ + x.bookedY));
  const fit = (id: string) => {
    const c = g.fleet[id].cabin;
    return (c.j + c.w < needJ ? 1 : 0) + (c.total < need ? 2 : 0);
  };
  const others = chosenTails(g, s);
  const theirs = (id: string) => (id !== s.tail && others.has(id) ? 1 : 0);
  const key = (id: string) => [id === s.tail ? 0 : 1, fit(id), theirs(id), rank(id), use(id)];
  const cmp = (x: string, y: string) => {
    const kx = key(x);
    const ky = key(y);
    for (let i = 0; i < kx.length; i++) if (kx[i] !== ky[i]) return kx[i] - ky[i];
    return x < y ? -1 : 1;
  };
  return ok.map((x) => x.id).sort(cmp);
}

/** Creates a rotation's flights on an aircraft (and the positioning to and from it). */
export function flyRotation(g: GameState, route: Route, rot: Rotation, aircraftId: string): Flight[] {
  const m = marketOfRoute(route);
  const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
  if (!m || !s) return [];
  const c = routeContract(g, route);
  if (!c.aircraftIds.includes(aircraftId)) c.aircraftIds.push(aircraftId);
  const times = rotationTimes(m, { ...s, typeId: g.fleet[aircraftId].typeId }, rot.dep);
  const out: Flight[] = [];
  const outN = times.filter((x) => x.dir === 'out').length;
  times.forEach((x, i) => {
    const sec = rot.sectors[i];
    if (!sec) return;
    const f = addFlight(g, {
      no: flightNoOf(g, route, x.dir === 'out'), aircraftId, contractId: c.id, kind: x.tech ? 'techstop' : 'revenue',
      from: x.from, to: x.to, std: x.std, sta: x.sta, pax: Math.min(sec.capJ, sec.bookedJ) + Math.min(sec.capY, sec.bookedY),
    });
    f.sched = { routeId: route.id, rotId: rot.id, idx: i };
    sec.flightId = f.id;
    out.push(f);
  });
  void outN;
  rot.aircraftId = aircraftId;
  rot.status = 'flights';
  c.end = Math.max(c.end, times[times.length - 1].sta + DAY);
  relinkPositioning(g, aircraftId);
  return out;
}

/**
 * §D.2 daily: rotations within materialiseDays get their flights on the best free aircraft; one with none at 10 days
 * out gets a red card (the conflict choices), and at 3 days out it is sub-chartered (no penalty, only the price).
 */
export function materialise(g: GameState, route: Route): void {
  // v0.24.1 a suspended route still flies the rotations it kept (their passengers booked); it files nothing new.
  if (route.status !== 'onSale' && route.status !== 'operating' && route.status !== 'suspended') return;
  fileRotations(g, route);
  const O = BAL.v019.ops;
  // v0.26 rotations back on the series' chosen aircraft wherever it is free for them again.
  reclaimTail(g, route);
  const touched = new Set<string>();
  for (const rot of route.rotations) {
    if (rot.status !== 'planned' || rot.dep > g.now + O.materialiseDays * DAY || rot.dep <= g.now + 60) continue;
    const ac = candidates(g, route, rot)[0];
    if (ac) {
      flyRotation(g, route, rot, ac);
      touched.add(ac);
      continue;
    }
    const days = (rot.dep - g.now) / DAY;
    if (days <= O.noAircraftDays && !rot.carded) {
      rot.carded = true;
      pushRouteNote(g, route, 'bad', `No aircraft for ${route.marketId.replace('-', '–')} on ${fmtDay(rot.dep)}`, `No free aircraft can fly it. Free one (swap or move other work), or it is sub-chartered 3 days before departure (no penalty, only the price).`, 'noAircraft');
    }
    if (days <= 3) subcharterRotation(g, route, rot);
  }
  if (touched.size) autoRoster(g, { aircraftIds: [...touched] });
}

/** Sub-charters a rotation that has no flights yet (a rival flies it under our number): flights with no aircraft. */
export function subcharterRotation(g: GameState, route: Route, rot: Rotation, rivalId?: string): number {
  const m = marketOfRoute(route);
  const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
  if (!m || !s || rot.status !== 'planned') return 0;
  const rv = rivalId ?? subRival(g, s.typeId, jSold(route, rot));
  if (!rv) return 0;
  const c = routeContract(g, route);
  const times = rotationTimes(m, s, rot.dep);
  const cost = subCost(g, s.typeId, times.reduce((a, x) => a + (x.sta - x.std), 0), rot.dep);
  times.forEach((x, i) => {
    const sec = rot.sectors[i];
    const f = addFlight(g, { no: flightNoOf(g, route, x.dir === 'out'), aircraftId: null, contractId: c.id, kind: x.tech ? 'techstop' : 'revenue', from: x.from, to: x.to, std: x.std, sta: x.sta, pax: sec.bookedJ + sec.bookedY });
    f.operatedBy = rv;
    f.sched = { routeId: route.id, rotId: rot.id, idx: i };
    sec.flightId = f.id;
  });
  // Sub-chartered legs complete on 'flight.arr' (no aircraft of ours).
  for (const sec of rot.sectors) {
    const f = sec.flightId ? g.flights[sec.flightId] : undefined;
    if (f) {
      f.ev++;
      reqArr(g, f);
    }
  }
  rot.operatedBy = rv;
  rot.status = 'flights';
  // (Paid now; the route's share is booked as each sector flies: noteRouteSub.)
  const pre = noteRouteSub(g, rot.sectors.map((x) => (x.flightId ? g.flights[x.flightId] : undefined)).filter((x): x is Flight => !!x), cost);
  post(g, 'subcharter', -(cost - pre));
  cashOnly(g, -pre, 'bills');
  g.network!.stats.subs++;
  const name = rivalById(g, rv)?.name ?? 'another operator';
  pushRouteNote(g, route, 'info', `${name} flies ${fmtDay(rot.dep)} for us`, `Sub-chartered for ${usd(cost)}: the passengers keep their tickets, no penalty.`, null);
  touchFlights(g);
  return cost;
}

function reqArr(g: GameState, f: Flight): void {
  schedule(g, f.sta, 'flight.arr', f.id, f.ev);
}

/**
 * The rival that sub-charters a type (cheapest with that body), or undefined. v0.26 (route aircraft, open item) with
 * business seats sold (`needJ`) on a narrowbody: an operator that flies one with a business cabin first (a premium
 * ACMI such as KlasJet; tail.ts subCapJ), so the passengers keep the cabin they bought; the cheapest when none.
 */
export function subRival(g: GameState, typeId: string, needJ = false): string | undefined {
  const body = typeOf(typeId)?.body;
  const list = g.rivals.filter((r) => r.status !== 'ceased' && r.fleet.some((x) => typeOf(x.typeId)?.body === body));
  const order = (a: (typeof list)[number], b: (typeof list)[number]) => a.priceFactor - b.priceFactor || (a.id < b.id ? -1 : 1);
  const withJ = needJ && body !== 'wide' ? list.filter((r) => r.personality === 'premium').sort(order)[0] : undefined;
  return withJ?.id ?? list.sort(order)[0]?.id;
}

/** v0.26 business seats are sold on the rotation (its series is two-class): a sub-charter should have a business cabin. */
export const jSold = (route: Route, rot: Rotation): boolean => {
  const s = route.series.find((x) => x.id === rot.seriesId) ?? route.series[0];
  return !!s && s.layout !== 'all-economy' && rot.sectors.some((x) => x.bookedJ > 0);
};

/** §H.4 a rival's price for a rotation: its wet rate × block hours, +20 % inside 14 days, +40 % inside 3 (USD). */
export function subCost(g: GameState, typeId: string, blockMin: number, dep: Minute): number {
  const t = typeOf(typeId);
  const days = (dep - g.now) / DAY;
  const prem = days < 3 ? 1.4 : days < 14 ? 1.2 : 1;
  // The rival's ACMI rate plus the fuel and fees it now pays (we no longer do).
  const fuel = (t?.fuelTBH ?? 5) * g.market.fuelPrice;
  return Math.round(((t?.rateBH ?? 5_000) * 1.15 + fuel) * (blockMin / 60) * prem);
}

// ---------- moving and cancelling (§D.4, §H.5) ----------

export interface MoveQuote {
  ok: boolean;
  why?: string;
  /** New first departure (UTC). */
  dep: Minute;
  /** §H.5 passenger cost of the move. */
  cost: number;
  repDelta: number;
  pax: number;
  notes: string[];
  /** v0.26 a sub-chartered departure moved: the operator's change fee (USD). */
  subFee?: number;
}

/** The notice band of a departure: 0 (≥ 14 days), 1 (7–13), 2 (2–6), 3 (< 48 h). */
export function noticeBand(g: GameState, dep: Minute): number {
  const d = (dep - g.now) / DAY;
  const D = BAL.v019.pax.change.days;
  return d >= D[0] ? 0 : d >= D[1] ? 1 : d >= D[2] ? 2 : 3;
}

const bookedOf = (rot: Rotation) => Math.max(0, ...rot.sectors.map((s) => s.bookedJ + s.bookedY));

/** §D.4 what moving a rotation by `deltaMin` costs and whether it is legal (pure). */
export function quoteMoveRotation(g: GameState, rotId: string, deltaMin: number): MoveQuote {
  const at = findRotation(g, rotId);
  const none: MoveQuote = { ok: false, dep: 0, cost: 0, repDelta: 0, pax: 0, notes: [] };
  if (!at) return { ...none, why: 'This rotation is no longer planned.' };
  const { route, rot } = at;
  const dep = rot.dep + deltaMin;
  const pax = bookedOf(rot);
  if (rot.status !== 'planned' && rot.status !== 'flights') return { ...none, dep, pax, why: 'It has flown or been cancelled.' };
  const P = BAL.v019.pax.change;
  // v0.26 a small retime (up to an hour): a sub-charter moves too, for the operator's change fee; not inside 48 h.
  const small = Math.abs(deltaMin) <= P.smallMin;
  if (rot.operatedBy && !(small && noticeBand(g, Math.min(rot.dep, dep)) < 3)) return { ...none, dep, pax, why: 'Another operator flies it: it keeps its times.' };
  const times = rotationSchedule(g, route, rot);
  if (times[0].std <= g.now + 60 || g.flights[rot.sectors[0].flightId ?? '']?.status === 'enroute') return { ...none, dep, pax, why: 'It is about to leave or has left.' };
  if (dep <= g.now + 120) return { ...none, dep, pax, why: 'Too soon: at least 2 hours from now.' };
  const notes: string[] = [];
  // Curfews at each end of each sector.
  for (let i = 0; i < times.length; i++) {
    const s = rot.sectors[i];
    if (inCurfew(s.from, times[i].std + deltaMin, false)) return { ...none, dep, pax, why: `${s.from} is closed at night then (curfew).` };
    if (inCurfew(s.to, times[i].sta + deltaMin, false)) return { ...none, dep, pax, why: `It would land at ${s.to} in its night closure (curfew).` };
  }
  // The aircraft's other flights and checks.
  const acId = rot.aircraftId;
  if (acId && g.fleet[acId]) {
    const own = new Set(rot.sectors.map((s) => s.flightId).filter((x): x is string => !!x));
    const turn = typeOf(g.fleet[acId].typeId)?.turnMin ?? 60;
    const a = times[0].std + deltaMin - turn;
    const b = times[times.length - 1].sta + deltaMin + turn;
    for (const f of liveFlightsOf(g, acId)) {
      if (own.has(f.id) || f.status === 'cancelled' || f.kind === 'positioning' || f.kind === 'ferry') continue;
      if (f.std < b && f.sta > a) return { ...none, dep, pax, why: `${g.fleet[acId].reg} flies ${f.no} ${f.from}–${f.to} then (${fmtDay(f.std)} ${fmtTime(f.std)} UTC).` };
    }
    for (const mx of Object.values(g.maintenance)) {
      if (mx.aircraftId !== acId || (mx.status !== 'planned' && mx.status !== 'inWork')) continue;
      if (mx.start < b && mx.end > a) return { ...none, dep, pax, why: `${g.fleet[acId].reg} is in the hangar then (${mx.kind === 'refit' ? 'cabin refit' : `${mx.kind}-check`}).` };
    }
  }
  const band = noticeBand(g, Math.min(rot.dep, dep));
  const cost = Math.round(pax * (small ? P.smallMove[band] : P.move[band]));
  const repDelta = small ? P.smallRep[band] : P.rep[band];
  const subFee = rot.operatedBy ? Math.round(rot.sectors.reduce((a, s) => a + (s.accrued || s.voided ? 0 : s.subCost ?? 0), 0) * P.subMoveFee[band]) : 0;
  if (Math.abs(deltaMin) > BAL.v019.ops.slotFreeMin && route.model === 'own') notes.push(`More than an hour from the held slot: ${AIRPORT_BY_CODE[rot.sectors[0]?.from ?? '']?.city ?? 'the airport'} gives a new slot for it.`);
  if (pax) notes.push(small ? `${pax} booked passenger${pax === 1 ? '' : 's'} told of the new time.` : `${pax} booked passenger${pax === 1 ? '' : 's'} told and rebooked${band ? ' at short notice' : ''}.`);
  if (rot.operatedBy) notes.push(`${rot.operatedBy} flies it at the new time${subFee ? ` (change fee ${usd(subFee)})` : ''}.`);
  if (acId) notes.push('The crew are re-planned for the new times.');
  return { ok: true, dep, cost, repDelta, pax, notes, ...(subFee ? { subFee } : {}) };
}

/** §D.4 moves a whole rotation (all its sectors). False when refused. */
export function moveRotation(g: GameState, rotId: string, deltaMin: number, opt: { rep?: (d: number) => void } = {}): boolean {
  const q = quoteMoveRotation(g, rotId, deltaMin);
  if (!q.ok || !deltaMin) return false;
  const { route, rot } = findRotation(g, rotId)!;
  for (const s of rot.sectors) {
    const f = s.flightId ? g.flights[s.flightId] : undefined;
    if (f && f.status === 'scheduled') retimeFlight(g, f, f.std + deltaMin, f.sta + deltaMin);
  }
  rot.dep += deltaMin;
  rot.moved = (rot.moved ?? 0) + deltaMin;
  rot.notice = g.now;
  // r3-fix the route's own P&L carries its passenger costs too (as the on-the-day paths do).
  if (q.cost) {
    post(g, 'paxComp', -q.cost);
    pnlOf(route, g.now).direct += q.cost;
  }
  if (q.subFee) post(g, 'subcharter', -q.subFee);
  // (A timetable change moving many departures takes its reputation once: setSeries' reconcile collects it.)
  if (opt.rep) opt.rep(q.repDelta);
  else if (q.repDelta) bumpRoute(g, route.id, q.repDelta, 'A flight moved at short notice');
  g.network!.stats.moves++;
  route.rotations.sort((a, b) => a.dep - b.dep);
  if (rot.aircraftId) {
    relinkPositioning(g, rot.aircraftId);
    autoRoster(g, { aircraftIds: [rot.aircraftId] });
  }
  return true;
}

export interface CancelQuote {
  ok: boolean;
  why?: string;
  /** Passenger costs beyond the refunds (rebooking, re-protection on a rival). */
  cost: number;
  /** Ticket money paid back. */
  refunds: number;
  pax: number;
  /** Final debug round: another operator flies it for us: its price back (less its fee by notice), and the fee. */
  subBack?: number;
  subFee?: number;
}

/** Final debug round: a sub-chartered rotation cancelled: the rival's price back less its fee by notice (USD). Pure. */
function subRefund(g: GameState, rot: Rotation): { back: number; fee: number } {
  if (!rot.operatedBy) return { back: 0, fee: 0 };
  const paid = rot.sectors.reduce((a, s) => a + (s.accrued || s.voided ? 0 : s.subCost ?? 0), 0);
  const fee = Math.round(paid * (BAL.v019.pax.change.subCancelFee[noticeBand(g, rot.dep)] ?? 1));
  return { back: Math.max(0, paid - fee), fee };
}

/** §H.5 what cancelling a rotation costs (pure). */
export function quoteCancelRotation(g: GameState, rotId: string): CancelQuote {
  const at = findRotation(g, rotId);
  if (!at) return { ok: false, why: 'This rotation is no longer planned.', cost: 0, refunds: 0, pax: 0 };
  const { rot } = at;
  if (rot.status !== 'planned' && rot.status !== 'flights') return { ok: false, why: 'It has flown or been cancelled.', cost: 0, refunds: 0, pax: 0 };
  if (rot.sectors.some((s) => s.flightId && g.flights[s.flightId]?.status === 'enroute')) return { ok: false, why: 'It is in the air.', cost: 0, refunds: 0, pax: 0 };
  // Half flown: the aircraft and its passengers are away; the rest flies home as planned.
  if (rot.sectors.some((s) => s.accrued || (s.flightId && g.flights[s.flightId]?.status === 'done'))) return { ok: false, why: 'Its first flight has left: the rest flies as planned.', cost: 0, refunds: 0, pax: 0 };
  const pax = bookedOf(rot);
  const band = noticeBand(g, rot.dep);
  const P = BAL.v019.pax.change;
  const refunds = Math.round(rot.sectors.reduce((a, s) => a + (s.accrued ? 0 : s.sold ?? 0), 0));
  const cost = Math.round(pax * P.cancel[band] + pax * P.reprotect[band] * P.reprotectFare[band]);
  const sub = subRefund(g, rot);
  return { ok: true, cost, refunds, pax, ...(rot.operatedBy ? { subBack: sub.back, subFee: sub.fee } : {}) };
}

/** §H.5 cancels one rotation: refunds, re-protection, flights removed. False when refused. */
export function cancelRotation(g: GameState, rotId: string, why = 'Cancelled by us'): boolean {
  const q = quoteCancelRotation(g, rotId);
  if (!q.ok) return false;
  const { route, rot } = findRotation(g, rotId)!;
  const band = noticeBand(g, rot.dep);
  // Refunds: the ticket cash held for the sectors not flown goes back.
  for (const s of rot.sectors) {
    if (s.accrued || !s.sold) continue;
    cashOnly(g, -s.sold, 'clients');
    route.unearned = Math.max(0, Math.round(route.unearned - s.sold));
    s.sold = 0;
  }
  if (q.cost) {
    post(g, 'paxComp', -q.cost);
    pnlOf(route, g.now).direct += q.cost;
  }
  // Final debug round: another operator was to fly it: its price comes back less its fee (cash), and the statement ends
  // with the fee alone (a price not yet booked, subPre, books only the fee; one already booked is credited back).
  if (rot.operatedBy) refundSub(g, rot);
  const P = BAL.v019.pax.change;
  rot.reprotect = { ours: 0, rival: Math.round(q.pax * P.reprotect[band]), refunded: q.pax - Math.round(q.pax * P.reprotect[band]) };
  const ids = rot.sectors.map((s) => s.flightId).filter((x): x is string => !!x && g.flights[x]?.status === 'scheduled');
  const acId = rot.aircraftId;
  if (ids.length) removeFlights(g, ids);
  for (const s of rot.sectors) s.flightId = undefined;
  rot.status = 'cancelled';
  rot.notice = g.now;
  if (P.rep[band]) bumpRoute(g, route.id, P.rep[band], why);
  g.network!.stats.cancels++;
  if (acId && g.fleet[acId]) {
    relinkPositioning(g, acId);
    autoRoster(g, { aircraftIds: [acId] });
  }
  return true;
}

/** A rotation by id. */
export function findRotation(g: GameState, rotId: string): { route: Route; rot: Rotation } | undefined {
  for (const route of Object.values(g.network?.routes ?? {})) {
    const rot = route.rotations.find((r) => r.id === rotId);
    if (rot) return { route, rot };
  }
  return undefined;
}

/**
 * §D.1 adds or replaces a series (checked first). Rotations already on sale keep their passengers: a changed time
 * moves them (the small move cost), a day no longer flown cancels them (refunds); new dates are added. Null when done.
 */
export function setSeries(g: GameState, routeId: string, series: RouteSeries): string | null {
  const why = seriesProblem(g, routeId, series);
  if (why) return why;
  const route = g.network!.routes[routeId];
  const s: RouteSeries = { ...series, id: series.id || nextId(g, 'se') };
  const i = route.series.findIndex((x) => x.id === s.id);
  const old = i >= 0 ? route.series[i] : undefined;
  if (i >= 0) route.series[i] = s;
  else route.series.push(s);
  if (old) reconcile(g, route, old, s);
  fileRotations(g, route);
  // v0.23.1 a cabin with or without business: the whole route's departures on sale follow (cabin.ts: seats re-filed,
  // business passengers moved to economy now with their refund).
  if (old && (old.layout === 'all-economy') !== (s.layout === 'all-economy')) setRouteCabin(g, route.id, s.layout === 'all-economy' ? 'all-economy' : 'two-class');
  // v0.26 an aircraft chosen (or changed): its rotations already planned on another go to it where it is free.
  if (s.tail) {
    // The player saved the series with its aircraft: rotations moved by hand earlier follow that choice again.
    for (const r of route.rotations) if (r.seriesId === s.id) delete r.kept;
    reclaimTail(g, route);
  }
  touchNet(g);
  return null;
}

/** v0.26 why setSeries would refuse a series (pure; null: it would take it). The route edit sheet checks its draft with it. */
export function seriesProblem(g: GameState, routeId: string, series: RouteSeries): string | null {
  const route = g.network?.routes[routeId];
  if (!route) return 'This route no longer exists.';
  const m = marketOfRoute(route);
  if (!m) return 'Unknown market.';
  if (!typeOf(series.typeId)) return 'Unknown aircraft type.';
  if (!series.monthly && !(series.days & 127)) return 'Pick at least one day.';
  if (series.to <= series.from) return 'The end date is before the start.';
  if (series.from < g.now - DAY && !route.series.some((x) => x.id === series.id)) return 'A new series starts in the future.';
  // The sample rotation must turn legally and miss the curfews.
  const sample = rotationTimes(m, series, localToUtc(m.from, Math.max(g.now, series.from) + 2 * DAY, series.out));
  for (const x of sample) {
    if (inCurfew(x.from, x.std, false)) return `${x.from} is closed at night at ${fmtTime(x.std, x.from)} local (curfew).`;
    if (inCurfew(x.to, x.sta, false)) return `It would land at ${x.to} at ${fmtTime(x.sta, x.to)} local, in its night closure.`;
  }
  const rangeOk = sample.every((x) => blockOk(series.typeId, x.from, x.to));
  if (!rangeOk) return `${/^[AEIOU]/i.test(typeOf(series.typeId)!.short) ? 'An' : 'A'} ${typeOf(series.typeId)!.short} can't fly one of these sectors.`;
  return null;
}

function blockOk(typeId: string, from: string, to: string): boolean {
  return distanceNm(from, to) <= maxSectorNm(typeId, from, to) * 1.0;
}

/** After a series changed: rotations on sale move to the new time (or are cancelled when their day is gone). */
function reconcile(g: GameState, route: Route, old: RouteSeries, s: RouteSeries): void {
  const dates = new Set(seriesDates(g, route, s));
  // v0.26 one change of the timetable: the route's name takes the worst of its moves once, not once a departure
  // (LIS–CMN: 300 departures moved 15 minutes took its reputation from 4.6 to 0).
  let rep = 0;
  const noteRep = (d: number) => { rep = Math.min(rep, d); };
  for (const rot of [...route.rotations]) {
    if (rot.seriesId !== old.id || rot.dep <= g.now + 120) continue;
    const m = marketOfRoute(route)!;
    const moved = localToUtc(m.from, rot.dep - (rot.moved ?? 0) + 12 * 60 - (old.out - s.out), s.out);
    const target = [...dates].find((d) => Math.abs(d - moved) < DAY / 2);
    // v0.26 a departure cancelled earlier stays cancelled at the new time: it stands for its date (fileRotations' moved
    // check), so a retime does not put it back on sale empty.
    if (rot.status === 'cancelled') {
      if (target !== undefined && target !== rot.dep) rot.moved = rot.dep - target;
      continue;
    }
    if (rot.status !== 'planned' && rot.status !== 'flights') continue;
    if (target === undefined) {
      if (!rot.sectors.some((x) => x.bookedJ + x.bookedY)) {
        // Nothing booked: it just goes.
        const ids = rot.sectors.map((x) => x.flightId).filter((x): x is string => !!x && g.flights[x]?.status === 'scheduled');
        if (ids.length) removeFlights(g, ids);
        route.rotations.splice(route.rotations.indexOf(rot), 1);
      } else cancelRotation(g, rot.id, 'Timetable changed');
      continue;
    }
    // v0.26 a departure the player moved by hand keeps its own offset from the series time (LIS–CMN: one moved 10 h 45
    // was put back to the series time and, clashing there, cancelled with its 179 passengers, for a 15-minute retime).
    const own = rot.moved ?? 0;
    const delta = target + own - rot.dep;
    if (delta && moveRotation(g, rot.id, delta, { rep: noteRep })) {
      // (The filing date is now the target: the offset stays the player's own.)
      if (own) rot.moved = own;
      else delete rot.moved;
    } else if (delta) {
      // v0.26 a sub-charter that cannot move (inside 48 h) keeps its old time rather than being cancelled for it.
      // (It stands for the new date: no second departure is filed beside it, fileRotations' moved check.)
      if (rot.operatedBy && Math.abs(delta) <= BAL.v019.pax.change.smallMin) {
        rot.moved = own - delta;
        continue;
      }
      cancelRotation(g, rot.id, 'Timetable changed');
    }
    // Its seats follow the new type and cabin when it has no flights yet.
    if (rot.status === 'planned') {
      const cab = cabinFor(s.typeId, s.layout);
      for (const x of rot.sectors) {
        x.capJ = cab.j;
        x.capY = cab.y;
      }
    }
  }
  // Dates already covered by a moved rotation are not filed twice.
  void dates;
  if (rep) bumpRoute(g, route.id, rep, 'Timetable changed at short notice');
}

/** Ends a series from a date (its rotations after it are cancelled, refunds paid). Null when done. */
export function removeSeries(g: GameState, routeId: string, seriesId: string, from: Minute = g.now): string | null {
  const route = g.network?.routes[routeId];
  const s = route?.series.find((x) => x.id === seriesId);
  if (!route || !s) return 'This series no longer exists.';
  for (const rot of [...route.rotations]) {
    if (rot.seriesId !== seriesId || rot.dep < from || (rot.status !== 'planned' && rot.status !== 'flights')) continue;
    if (!rot.sectors.some((x) => x.bookedJ + x.bookedY) && rot.status === 'planned') route.rotations.splice(route.rotations.indexOf(rot), 1);
    else cancelRotation(g, rot.id, 'Series ended');
  }
  s.to = Math.max(s.from, from);
  s.roll = false;
  touchNet(g);
  return null;
}

function touchNet(g: GameState): void {
  if (g.network) g.network.rev = (g.network.rev ?? 0) + 1;
}
