// v0.26 the route edit sheet (player: "when editing an already flying route, I want an edit screen with all the
// possible changes consolidated ... a compact forecast with visuals about profits, loss, and how I can optimize it.
// And then a confirm changes button"). A draft of every change a live route allows (the timetable series, aircraft,
// cabin and tail, dates and months, fares, overbooking, marketing, a sale, tankering); its one-off cost (a dry run of
// the confirm on a copy of the game); the next 12 months now and after it from the business case's own projection
// (launch.project), calibrated on the route's flown months; a few one-tap hints; and the confirm, which applies the
// whole draft through the existing actions (setSeries, setFareLevel …) all or nothing. All pure except applyRouteEdit.

import { BAL } from '../core/balance';
import { liveFlightsOf } from '../core/entities';
import { typeOf } from '../core/perf';
import { isolatePauses } from '../core/pause';
import { DAY, monthKey, monthStart } from '../core/time';
import type { GameState, Minute, MonthKey } from '../core/types';
import { atomic, previewCopy } from '../crew/atomic';
import { businessCaseX, project, type ProjectOpt, type Projection } from './launch';
import { cabinFor, freqPerWeek, localToUtc, marketOfRoute, rotationTimes, seasonMonths, usd } from './model';
import { pushRouteNote } from './notes';
import { aircraftCostBH } from './pnl';
import { runSale, saleBlock, setFareLevel, setMarketing, setOverbook, setTanker } from './sales';
import { seriesProblem, setSeries } from './timetable';
import type { FareLevel, MarketingLevel, Route, RoutePlan, RouteSeries } from './types';

/** Every change a live route allows, as one draft. */
export interface RouteEdit {
  /** The route's series as drafted (same ids, same order). */
  series: RouteSeries[];
  fares: FareLevel;
  overbook: boolean;
  marketing: MarketingLevel;
  tanker: boolean;
  /** Start a sale on confirm (Saver fares −25 % for 10 days, $5K of advertising). */
  sale: boolean;
}

/** A route the sheet can edit: on sale or flying, not winding down or suspended. */
export function routeEditable(r: Pick<Route, 'status' | 'closing' | 'series'> | undefined): boolean {
  return !!r && (r.status === 'onSale' || r.status === 'operating') && !r.closing && r.series.length > 0;
}

/**
 * v0.27.1 (the player: "make the new editing feature the only way to edit a route") a route winding down or suspended
 * keeps its fares, marketing, overbooking and tankering in the sheet (the route page's own controls are gone); its
 * timetable stays as it is.
 */
export function routeSalesOnly(r: Pick<Route, 'status' | 'closing' | 'series'> | undefined): boolean {
  return !!r && !routeEditable(r) && r.series.length > 0 && (r.status === 'suspended' || ((r.status === 'onSale' || r.status === 'operating') && !!r.closing));
}

/** The sheet opens for this route (the whole route, or its sales and costs only). */
export function routeEditOpen(r: Pick<Route, 'status' | 'closing' | 'series'> | undefined): boolean {
  return routeEditable(r) || routeSalesOnly(r);
}

/** v0.27.1 a new series in the draft (no id yet: setSeries gives it one on confirm). */
export const isNewSeries = (s: RouteSeries): boolean => !s.id;

/** v0.27.1 a new series for the draft: the route's first series' days, times and aircraft type (any tail), from 60 days on, for 180 days. Pure. */
export function newSeriesDraft(g: GameState, routeId: string): RouteSeries | null {
  const r = g.network?.routes[routeId];
  const base = r?.series[0];
  if (!r || !base) return null;
  const from = Math.floor((g.now + 60 * DAY) / DAY) * DAY;
  const { tail: _tail, ...rest } = base;
  return { ...rest, ...(base.monthly ? { monthly: { ...base.monthly } } : {}), id: '', from, to: from + 180 * DAY - 1, roll: false };
}

/** The draft as the route stands (nothing changed). Pure. */
export function editDraft(g: GameState, routeId: string): RouteEdit | null {
  const r = g.network?.routes[routeId];
  if (!r || !routeEditOpen(r)) return null;
  return { series: r.series.map((s) => ({ ...s, ...(s.monthly ? { monthly: { ...s.monthly } } : {}) })), fares: r.fares.level, overbook: !!r.fares.overbook, marketing: r.marketing, tanker: !!r.tanker, sale: false };
}

const DAY3 = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const LAYOUT: Record<string, string> = { 'all-economy': 'all economy', 'two-class': 'business and economy', 'three-class': 'three classes', 'four-class': 'four classes' };
const FARE: Record<FareLevel, string> = { low: 'low', market: 'market', high: 'high' };
const typeName = (id: string) => typeOf(id)?.short ?? id;

/** 'Mon Wed Fri', 'Daily', 'Every 2 weeks: Sat', 'Monthly'. */
export function daysWords(s: Pick<RouteSeries, 'days' | 'every' | 'monthly'>): string {
  if (s.monthly) return `Monthly, ${DAY3[s.monthly.weekday]}`;
  const d = DAY3.filter((_, i) => s.days & (1 << i));
  const w = (s.days & 127) === 127 ? 'Daily' : d.join(' ');
  return s.every > 1 ? `Every ${s.every} wk: ${w}` : w;
}

/** The same series (fields left undefined count as absent). */
const norm = (s: RouteSeries) => JSON.stringify(Object.keys(s).filter((k) => (s as unknown as Record<string, unknown>)[k] !== undefined).sort().map((k) => [k, (s as unknown as Record<string, unknown>)[k]]));
const sameSeries = (a: RouteSeries, b: RouteSeries) => norm(a) === norm(b);

/** One line of the change summary. */
export interface EditChange { key: string; label: string; from: string; to: string }

/** What the draft changes, in short words (empty: nothing). Pure. */
export function editChanges(g: GameState, routeId: string, d: RouteEdit): EditChange[] {
  const r = g.network?.routes[routeId];
  if (!r) return [];
  const out: EditChange[] = [];
  const many = r.series.length > 1;
  for (const s of d.series) {
    if (isNewSeries(s)) {
      const ends = s.roll ? 'no end' : `to ${new Date(Date.UTC(2000, 0, 1) + s.to * 60_000).toISOString().slice(0, 10)}`;
      out.push({ key: `new:${out.length}`, label: 'New series', from: 'none', to: `${daysWords(s)} ${hhmm(s.out)}, ${new Date(Date.UTC(2000, 0, 1) + s.from * 60_000).toISOString().slice(0, 10)} ${ends}` });
      continue;
    }
    const o = r.series.find((x) => x.id === s.id);
    if (!o || sameSeries(o, s)) continue;
    const tag = many ? ` (${daysWords(o)})` : '';
    const add = (key: string, label: string, from: string, to: string) => { if (from !== to) out.push({ key: `${s.id}:${key}`, label: label + tag, from, to }); };
    add('days', 'Days', `${daysWords(o)} · ${freqPerWeek(o).toFixed(freqPerWeek(o) % 1 ? 1 : 0)}/wk`, `${daysWords(s)} · ${freqPerWeek(s).toFixed(freqPerWeek(s) % 1 ? 1 : 0)}/wk`);
    add('out', 'Leaves', hhmm(o.out), hhmm(s.out));
    add('back', 'Back', hhmm(o.back), hhmm(s.back));
    add('nights', 'Nights away', o.nights ? String(o.nights) : 'same day', s.nights ? String(s.nights) : 'same day');
    add('type', 'Aircraft', typeName(o.typeId), typeName(s.typeId));
    add('layout', 'Cabin', LAYOUT[o.layout] ?? o.layout, LAYOUT[s.layout] ?? s.layout);
    add('tail', 'Tail', o.tail ? g.fleet[o.tail]?.reg ?? o.tail : 'any', s.tail ? g.fleet[s.tail]?.reg ?? s.tail : 'any');
    const mw = (x: RouteSeries) => (x.months === undefined || (x.months & 4095) === 4095 ? 'all year' : 'season');
    add('months', 'Months', mw(o), mw(s));
    const ends = (x: RouteSeries) => (x.roll ? 'no end' : new Date(Date.UTC(2000, 0, 1) + x.to * 60_000).toISOString().slice(0, 10));
    add('to', 'Runs to', ends(o), ends(s));
    const from = (x: RouteSeries) => new Date(Date.UTC(2000, 0, 1) + x.from * 60_000).toISOString().slice(0, 10);
    add('from', 'Runs from', from(o), from(s));
  }
  if (d.fares !== r.fares.level) out.push({ key: 'fares', label: 'Fares', from: FARE[r.fares.level], to: FARE[d.fares] });
  if (d.overbook !== !!r.fares.overbook) out.push({ key: 'overbook', label: 'Overbook 3 %', from: r.fares.overbook ? 'on' : 'off', to: d.overbook ? 'on' : 'off' });
  if (d.marketing !== r.marketing) out.push({ key: 'marketing', label: 'Marketing', from: r.marketing, to: d.marketing });
  if (d.tanker !== !!r.tanker) out.push({ key: 'tanker', label: 'Tanker fuel', from: r.tanker ? 'on' : 'off', to: d.tanker ? 'on' : 'off' });
  if (d.sale) out.push({ key: 'sale', label: 'Sale', from: 'none', to: '10 days, −25 %' });
  return out;
}

/** Why the draft cannot be confirmed (null: it can). Pure. */
export function editBlock(g: GameState, routeId: string, d: RouteEdit): string | null {
  const r = g.network?.routes[routeId];
  if (!r) return 'This route no longer exists.';
  const full = routeEditable(r);
  if (!full && !routeSalesOnly(r)) return r.closing ? 'The route is winding down.' : r.status === 'suspended' ? 'The route is suspended: resume it first.' : 'Only a route on sale or flying can be changed here.';
  // The route's own series first, in order; new ones (no id yet) after them.
  const kept = d.series.filter((s) => !isNewSeries(s));
  if (kept.length !== r.series.length || kept.some((s, i) => s.id !== r.series[i].id) || d.series.slice(0, kept.length).some(isNewSeries)) return 'The timetable changed meanwhile: open the sheet again.';
  if (!full && (kept.length !== d.series.length || kept.some((s, i) => !sameSeries(r.series[i], s)))) return r.closing ? 'The route is winding down: its timetable stays as it is.' : 'The route is suspended: resume it to change the timetable.';
  for (const s of d.series) {
    const o = r.series.find((x) => x.id === s.id);
    if (o && sameSeries(o, s)) continue;
    if (s.tail) {
      const ac = g.fleet[s.tail];
      if (!ac) return 'That aircraft is no longer in the fleet.';
      if (ac.typeId !== s.typeId) return `${ac.reg} is a ${typeName(ac.typeId)}, not a ${typeName(s.typeId)}.`;
      if (ac.status === 'leasedOut') return `${ac.reg} is leased out.`;
    }
    const why = seriesProblem(g, routeId, s);
    if (why) return why;
  }
  const own = r.model !== 'partner';
  if (!own && (d.fares !== r.fares.level || d.overbook !== !!r.fares.overbook || d.marketing !== r.marketing || d.sale)) return 'The partner sets the fares and sells the seats.';
  if (d.sale) {
    const why = saleBlock(g, routeId);
    if (why) return why;
  }
  return null;
}

const linesSum = (g: GameState) => Object.values(g.finance.current.lines).reduce((a, v) => a + (v ?? 0), 0);

/**
 * Applies the whole draft (changes the game), all or nothing: each series through setSeries (rotations on sale move,
 * or are cancelled with refunds when their day is gone), then the fares, overbooking, marketing, tankering and the sale
 * through their own setters. Its costs are the actions' own ledger posts; one Inbox note sums it up. Null when done.
 */
export function applyRouteEdit(g: GameState, routeId: string, d: RouteEdit): string | null {
  const why = editBlock(g, routeId, d);
  if (why) return why;
  const r = g.network!.routes[routeId];
  const changes = editChanges(g, routeId, d);
  if (!changes.length) return 'Nothing to change.';
  const cash0 = g.company.cash;
  const lines0 = linesSum(g);
  const rots0 = new Map(r.rotations.map((x) => [x.id, { status: x.status, dep: x.dep }] as const));
  return atomic(g, 'applyRouteEdit', (msg) => msg, () => {
    for (const s of d.series) {
      const o = r.series.find((x) => x.id === s.id);
      // v0.27.1 a new series (no id) is added; an unchanged one is left alone.
      if (!isNewSeries(s) && (!o || sameSeries(o, s))) continue;
      const w = setSeries(g, routeId, { ...s });
      if (w) return w;
    }
    if (d.fares !== r.fares.level) setFareLevel(g, routeId, d.fares);
    if (d.overbook !== !!r.fares.overbook) setOverbook(g, routeId, d.overbook);
    if (d.marketing !== r.marketing) setMarketing(g, routeId, d.marketing);
    if (d.tanker !== !!r.tanker) setTanker(g, routeId, d.tanker);
    if (d.sale) {
      const w = runSale(g, routeId);
      if (w) return w;
    }
    const cost = -(linesSum(g) - lines0);
    const refunds = Math.max(0, -(g.company.cash - cash0) - cost);
    let moved = 0;
    let cancelled = 0;
    for (const x of r.rotations) {
      const o = rots0.get(x.id);
      if (!o) continue;
      if (x.status === 'cancelled' && o.status !== 'cancelled') cancelled++;
      else if (x.dep !== o.dep) moved++;
    }
    const name = marketOfRoute(r)?.city ?? r.marketId;
    const what = changes.slice(0, 4).map((c) => `${c.label.replace(/ \(.*\)$/, '')} ${c.to}`).join(', ') + (changes.length > 4 ? ` and ${changes.length - 4} more` : '');
    const money = [cost > 0 ? `cost ${usd(cost)}` : '', refunds > 0 ? `${usd(refunds)} refunded` : ''].filter(Boolean).join(', ');
    const rots = [moved ? `${moved} departure${moved === 1 ? '' : 's'} moved` : '', cancelled ? `${cancelled} cancelled` : ''].filter(Boolean).join(', ');
    pushRouteNote(g, r, 'info', `${name}: route changed`, `${what}.${rots ? ` ${rots}.` : ''}${money ? ` ${money[0].toUpperCase()}${money.slice(1)}.` : ''}`, null, 'silent');
    if (g.network) g.network.rev = (g.network.rev ?? 0) + 1;
    return null;
  }, (res) => res !== null);
}

/** The one-off effect of confirming the draft (a dry run on a copy of the game). */
export interface EditQuote {
  ok: boolean;
  why?: string;
  /** Booked through the statement (passenger costs of moves and cancellations, the sale's advertising), USD. */
  cost: number;
  /** Ticket money paid back to passengers (cash), USD. */
  refunds: number;
  /** Departures on sale moved, cancelled (with passengers), dropped (none booked) and added. */
  moved: number;
  cancelled: number;
  dropped: number;
  added: number;
  /** Booked passengers told of a new time or refunded. */
  pax: number;
  /** Moves of more than an hour at a slot airport (a new slot each). */
  newSlots: number;
  /** The route's reputation after the change, less before. */
  rep: number;
}

const NO_QUOTE: EditQuote = { ok: true, cost: 0, refunds: 0, moved: 0, cancelled: 0, dropped: 0, added: 0, pax: 0, newSlots: 0, rep: 0 };

/** What confirming would cost and do now (pure: the confirm itself runs on a copy). */
export function quoteRouteEdit(g: GameState, routeId: string, d: RouteEdit): EditQuote {
  const why = editBlock(g, routeId, d);
  if (why) return { ...NO_QUOTE, ok: false, why };
  if (!editChanges(g, routeId, d).length) return NO_QUOTE;
  const r = g.network!.routes[routeId];
  const h = previewCopy(g);
  const res = isolatePauses(() => applyRouteEdit(h, routeId, d));
  if (res) return { ...NO_QUOTE, ok: false, why: res };
  const hr = h.network!.routes[routeId];
  const before = new Map(r.rotations.map((x) => [x.id, x] as const));
  const q: EditQuote = { ...NO_QUOTE, cost: Math.round(-(linesSum(h) - linesSum(g))), rep: Math.round((hr.reputation - r.reputation) * 10) / 10 };
  q.refunds = Math.max(0, Math.round(-(h.company.cash - g.company.cash) - q.cost));
  const slotX = r.model === 'own' ? BAL.v019.ops.slotFreeMin : Infinity;
  const booked = (x: Route['rotations'][number]) => Math.max(0, ...x.sectors.map((s) => s.bookedJ + s.bookedY));
  const after = new Set(hr.rotations.map((x) => x.id));
  for (const x of hr.rotations) {
    const o = before.get(x.id);
    if (!o) { q.added++; continue; }
    if (x.status === 'cancelled' && o.status !== 'cancelled') { q.cancelled++; q.pax += booked(o); }
    else if (x.dep !== o.dep) {
      q.moved++;
      q.pax += booked(o);
      if (Math.abs(x.dep - o.dep) > slotX) q.newSlots++;
    }
  }
  for (const o of r.rotations) if (!after.has(o.id)) q.dropped++;
  return q;
}

// ---------- the forecast: the next 12 months now and after the draft ----------

/** The route's flown months set against the model: the demand multiple and the yield that match them. */
export interface EditCalibration {
  /** Closed months used (up to six). */
  months: number;
  /** The demand multiple the forecast uses (the study's view when nothing has flown). */
  x: number;
  /** Ticket money a passenger flown, against the model's (1 = as modelled). */
  yieldX: number;
  lfActual: number | null;
  lfModel: number | null;
  yieldActual: number | null;
  yieldModel: number | null;
}

/** One side of the comparison: a year from today. */
export interface EditSide {
  result: number;
  rev: number;
  cost: number;
  /** Seats filled (every sector). */
  lf: number;
  /** Ticket money a passenger, and revenue a seat flown (a sector). */
  farePax: number;
  revSeat: number;
  /** Passengers and seats a flight. */
  paxFlight: number;
  seatsFlight: number;
  bh: number;
  rotations: number;
  /** Of one aircraft's year, the time away on the route (out, the turn or nights, back). */
  acShare: number;
  /** Result by month (`EditForecast.keys`). */
  months: number[];
}

export interface EditForecast {
  keys: MonthKey[];
  now: EditSide;
  after: EditSide;
  cal: EditCalibration;
}

const planOf = (r: Route, s: RouteSeries, fares: FareLevel, marketing: MarketingLevel): RoutePlan => ({
  model: r.model, days: s.days, every: s.every, monthly: s.monthly, out: s.out, back: s.back, nights: s.nights, typeId: s.typeId, layout: s.layout, fares, marketing,
});

/** The projection's options for a series: dates, months, the pinned aircraft's own seats and cost. */
function seriesOpt(g: GameState, s: RouteSeries, rampFrom: Minute): ProjectOpt {
  const ac = s.tail ? g.fleet[s.tail] : undefined;
  const own = ac && ac.typeId === s.typeId ? ac : undefined;
  const cab = own
    ? (s.layout === 'all-economy' ? { j: 0, y: own.cabin.total, total: own.cabin.total } : { j: own.cabin.j + own.cabin.w, y: own.cabin.y, total: own.cabin.total })
    : undefined;
  return {
    rampFrom, from: s.from, ...(s.roll ? {} : { until: s.to }), ...(s.months !== undefined ? { months: s.months } : {}),
    ...(cab ? { cabin: cab, acBH: aircraftCostBH(g, own!.id, s.typeId) } : {}),
  };
}

/** The year of a set of series from `start` (their projections added, the route's fixed costs once). */
function yearOf(g: GameState, r: Route, series: RouteSeries[], fares: FareLevel, marketing: MarketingLevel, tanker: boolean, start: Minute, x: number): Projection[] {
  const view = { ...r, tanker: tanker || undefined };
  const rampFrom = r.firstFlight ?? start;
  return series.filter((s) => typeOf(s.typeId)).map((s) => project(g, view, planOf(r, s, fares, marketing), start, x, seriesOpt(g, s, rampFrom)));
}

/** The route's flown months against the model (pure). */
export function editCalibration(g: GameState, routeId: string): EditCalibration {
  const r = g.network?.routes[routeId];
  const x0 = r ? businessCaseX(g, r) : 1;
  const none: EditCalibration = { months: 0, x: x0, yieldX: 1, lfActual: null, lfModel: null, yieldActual: null, yieldModel: null };
  if (!r || !marketOfRoute(r) || !r.firstFlight || !r.series.length) return none;
  const kNow = monthKey(g.now);
  const keys = Object.keys(r.pnl).map(Number).filter((k) => k < kNow && (r.pnl[k].sectors ?? 0) > 0 && (r.pnl[k].seats ?? 0) > 0).sort((a, b) => a - b).slice(-6);
  if (!keys.length) return none;
  const use = new Set(keys);
  let pax = 0, paxSec = 0, seats = 0, tickets = 0;
  for (const k of keys) {
    const p = r.pnl[k];
    pax += p.pax;
    paxSec += p.paxSec ?? p.pax;
    seats += p.seats;
    tickets += p.tickets;
  }
  const lfActual = seats > 0 ? paxSec / seats : 0;
  const start = Math.max(monthStart(keys[0]), r.firstFlight);
  const model = (x: number) => {
    let ms = 0, ls = 0, mp = 0, mt = 0;
    for (const pr of yearOf(g, r, r.series, r.fares.level, r.marketing, !!r.tanker, start, x)) for (const m of pr.months) {
      if (!use.has(m.k)) continue;
      ms += m.seats;
      ls += m.lf * m.seats;
      mp += m.pax;
      mt += m.tickets ?? 0;
    }
    return { lf: ms > 0 ? ls / ms : 0, yieldPax: mp > 0 ? mt / mp : 0 };
  };
  // The demand multiple whose loads match the flown ones (more demand never lowers the load): halving on a log scale.
  let lo = Math.log(x0 / 5);
  let hi = Math.log(x0 * 5);
  if (model(Math.exp(hi)).lf <= lfActual) lo = hi;
  else if (model(Math.exp(lo)).lf >= lfActual) hi = lo;
  for (let i = 0; i < 16 && hi - lo > 1e-3; i++) {
    const mid = (lo + hi) / 2;
    if (model(Math.exp(mid)).lf < lfActual) lo = mid;
    else hi = mid;
  }
  const x = Math.round(Math.exp((lo + hi) / 2) * 1000) / 1000;
  const fit = model(x);
  const yieldActual = pax > 0 ? tickets / pax : 0;
  const yieldX = fit.yieldPax > 0 && yieldActual > 0 ? Math.min(1.6, Math.max(0.6, yieldActual / fit.yieldPax)) : 1;
  return { months: keys.length, x, yieldX: Math.round(yieldX * 1000) / 1000, lfActual, lfModel: fit.lf, yieldActual, yieldModel: fit.yieldPax };
}

function sideOf(g: GameState, r: Route, series: RouteSeries[], fares: FareLevel, marketing: MarketingLevel, tanker: boolean, start: Minute, cal: EditCalibration, keys: MonthKey[]): EditSide {
  const P = yearOf(g, r, series, fares, marketing, tanker, start, cal.x);
  const byK = new Map<MonthKey, number>();
  let rev = 0, cost = 0, tickets = 0, pax = 0, paxSec = 0, seatSec = 0, bh = 0, rot = 0, sectors = 0, away = 0;
  const m = marketOfRoute(r)!;
  P.forEach((pr, i) => {
    for (const mo of pr.months) {
      // The route's fixed costs (station, marketing, office) once, with the first series.
      const fixedBack = i > 0 ? mo.fixed ?? 0 : 0;
      const adj = (cal.yieldX - 1) * (mo.tickets ?? 0);
      byK.set(mo.k, (byK.get(mo.k) ?? 0) + mo.result + fixedBack + adj);
      rev += mo.rev + adj;
      cost += mo.cost - fixedBack;
    }
    tickets += pr.parts.tickets * cal.yieldX;
    pax += pr.pax;
    paxSec += pr.paxSec;
    seatSec += pr.seatSec;
    bh += pr.bh;
    rot += pr.rotations;
    sectors += pr.sectors;
    const s = series[i];
    const t = rotationTimes(m, s, localToUtc(m.from, start + 2 * 1440, s.out));
    if (t.length) away += pr.rotations * (t[t.length - 1].sta - t[0].std + (typeOf(s.typeId)?.turnMin ?? 60));
  });
  return {
    result: Math.round(rev - cost), rev: Math.round(rev), cost: Math.round(cost), lf: seatSec > 0 ? paxSec / seatSec : 0,
    farePax: pax > 0 ? tickets / pax : 0, revSeat: seatSec > 0 ? rev / seatSec : 0, paxFlight: sectors > 0 ? paxSec / sectors : 0, seatsFlight: sectors > 0 ? seatSec / sectors : 0,
    bh: Math.round(bh), rotations: rot, acShare: away / (365 * 1440), months: keys.map((k) => Math.round(byK.get(k) ?? 0)),
  };
}

/** The calendar months of a year from `start` (13 when it starts inside a month: the first and last are part months). */
function yearKeys(start: Minute): MonthKey[] {
  const k0 = monthKey(start);
  const n = start > monthStart(k0) ? 13 : 12;
  return Array.from({ length: n }, (_, i) => k0 + i);
}

/** The next 12 months as the route stands and with the draft (pure, deterministic). */
export function forecastRouteEdit(g: GameState, routeId: string, d: RouteEdit, cal?: EditCalibration): EditForecast | null {
  const r = g.network?.routes[routeId];
  if (!r || !marketOfRoute(r) || !r.series.length || !d.series.length) return null;
  const c = cal ?? editCalibration(g, routeId);
  const start = Math.max(g.now, r.firstFlight ?? g.now);
  const keys = yearKeys(start);
  return {
    keys,
    now: sideOf(g, r, r.series, r.fares.level, r.marketing, !!r.tanker, start, c, keys),
    after: sideOf(g, r, d.series, d.fares, d.marketing, d.tanker, start, c, keys),
    cal: c,
  };
}

/**
 * Of an aircraft's next 60 days, the share already taken by other work (pure): its flights that are not this route's
 * (with a turn each) and the series of other routes pinned to it.
 */
export function tailBusy(g: GameState, acId: string, routeId: string): number {
  const ac = g.fleet[acId];
  if (!ac) return 1;
  const a = g.now;
  const b = g.now + 60 * DAY;
  const turn = typeOf(ac.typeId)?.turnMin ?? 60;
  let used = 0;
  for (const f of liveFlightsOf(g, acId)) {
    if (f.sched?.routeId === routeId || f.kind === 'positioning' || f.kind === 'ferry') continue;
    if (f.sched && g.network?.routes[f.sched.routeId]?.series.some((x) => x.tail === acId)) continue;
    const s0 = Math.max(a, f.std);
    const s1 = Math.min(b, f.sta + turn);
    if (s1 > s0) used += s1 - s0;
  }
  for (const r of Object.values(g.network?.routes ?? {})) {
    if (r.id === routeId || r.status === 'closed' || r.status === 'suspended') continue;
    const m = marketOfRoute(r);
    if (!m) continue;
    for (const s of r.series) {
      if (s.tail !== acId || (!s.roll && s.to < a)) continue;
      const t = rotationTimes(m, s, localToUtc(m.from, a + 2 * DAY, s.out));
      if (t.length) used += (t[t.length - 1].sta - t[0].std + turn) * freqPerWeek(s) * (60 / 7);
    }
  }
  return Math.min(1, used / (b - a));
}

// ---------- hints: a few changes the model says pay ----------

export interface EditHint {
  id: string;
  kind: 'days' | 'fares' | 'marketing' | 'aircraft' | 'cabin' | 'season' | 'tanker';
  /** 'Drop Tue', 'Fares high', 'Use CS-TTB'. */
  label: string;
  /** A year's result after the hint, less the draft's (USD). */
  gain: number;
  /** The load after it. */
  lf: number;
  /** The draft with the hint applied. */
  edit: RouteEdit;
}

/** 2–4 one-tap changes to the draft the forecast says pay (pure). The main series (the first) is the one changed. */
export function editHints(g: GameState, routeId: string, d: RouteEdit, cal?: EditCalibration, max = 3): EditHint[] {
  const r = g.network?.routes[routeId];
  const m = r ? marketOfRoute(r) : undefined;
  if (!r || !m || !d.series.length) return [];
  const c = cal ?? editCalibration(g, routeId);
  const start = Math.max(g.now, r.firstFlight ?? g.now);
  const keys = yearKeys(start);
  const yearOfEdit = (e: RouteEdit) => sideOf(g, r, e.series, e.fares, e.marketing, e.tanker, start, c, keys);
  const base = yearOfEdit(d);
  const s0 = d.series[0];
  const withS = (x: Partial<RouteSeries>): RouteEdit => ({ ...d, series: [{ ...s0, ...x }, ...d.series.slice(1)] });
  const ok = (e: RouteEdit) => !seriesProblem(g, routeId, e.series[0]);
  const out: EditHint[] = [];
  const consider = (id: string, kind: EditHint['kind'], label: string, e: RouteEdit) => {
    if (!ok(e)) return null;
    const y = yearOfEdit(e);
    const h: EditHint = { id, kind, label, gain: Math.round(y.result - base.result), lf: y.lf, edit: e };
    return h;
  };
  const keep = (h: EditHint | null) => { if (h) out.push(h); };
  const best = (list: (EditHint | null)[]) => list.filter((h): h is EditHint => !!h).sort((a, b) => b.gain - a.gain || (a.id < b.id ? -1 : 1))[0] ?? null;
  // Days: the weakest one or two dropped, or the best one added (a weekly pattern).
  if (!s0.monthly) {
    const on = DAY3.map((_, i) => i).filter((i) => s0.days & (1 << i));
    if (on.length > 1) {
      const one = best(on.map((i) => consider(`drop:${i}`, 'days', `Drop ${DAY3[i]}`, withS({ days: s0.days & ~(1 << i) }))));
      if (one && one.gain > 0 && on.length > 2) {
        const i0 = Number(one.id.split(':')[1]);
        const d1 = s0.days & ~(1 << i0);
        const two = best(on.filter((i) => i !== i0).map((i) => consider(`drop:${Math.min(i, i0)},${Math.max(i, i0)}`, 'days', `Drop ${DAY3[Math.min(i, i0)]} and ${DAY3[Math.max(i, i0)]}`, withS({ days: d1 & ~(1 << i) }))));
        keep(two && two.gain > one.gain * 1.25 ? two : one);
      } else keep(one);
    }
    const off = DAY3.map((_, i) => i).filter((i) => !(s0.days & (1 << i)));
    if (off.length) keep(best(off.map((i) => consider(`add:${i}`, 'days', `Add ${DAY3[i]}`, withS({ days: s0.days | (1 << i) })))));
  }
  if (r.model !== 'partner') {
    keep(best((['low', 'market', 'high'] as FareLevel[]).filter((f) => f !== d.fares).map((f) => consider(`fares:${f}`, 'fares', `Fares ${FARE[f]}`, { ...d, fares: f }))));
    keep(best((['low', 'normal', 'high'] as MarketingLevel[]).filter((f) => f !== d.marketing).map((f) => consider(`mkt:${f}`, 'marketing', `Marketing ${f}`, { ...d, marketing: f }))));
  }
  // Aircraft: each of our own that could fly it (its type, its cabin), pinned.
  // Only one with the time free for it (its other work and the route's share of its year under 90 %).
  const tails = Object.values(g.fleet).filter((a) => a.status !== 'leasedOut' && a.id !== s0.tail && typeOf(a.typeId)).sort((a, b) => (a.id < b.id ? -1 : 1));
  keep(best(tails.map((a) => {
    const layout = a.cabin.j + a.cabin.w > 0 ? (s0.layout === 'all-economy' && a.typeId === s0.typeId ? 'all-economy' : 'two-class') : 'all-economy';
    const e = withS({ typeId: a.typeId, tail: a.id, layout });
    const h = consider(`tail:${a.id}`, 'aircraft', `Use ${a.reg}`, e);
    if (!h) return null;
    const share = sideOf(g, r, [e.series[0]], e.fares, e.marketing, e.tanker, start, c, keys).acShare;
    return tailBusy(g, a.id, routeId) + share <= 0.9 ? h : null;
  })));
  const cabJ = s0.tail && g.fleet[s0.tail] ? g.fleet[s0.tail].cabin.j + g.fleet[s0.tail].cabin.w : cabinFor(s0.typeId, 'two-class').j;
  if (r.model !== 'partner' && cabJ > 0) keep(consider(`cabin:${s0.layout === 'all-economy' ? 'two' : 'eco'}`, 'cabin', s0.layout === 'all-economy' ? 'Sell business' : 'Economy only', withS({ layout: s0.layout === 'all-economy' ? 'two-class' : 'all-economy' })));
  const season = seasonMonths(m);
  if (season) keep(consider(`season:${s0.months !== undefined ? 'off' : 'on'}`, 'season', s0.months !== undefined ? 'Fly all year' : 'Fly the season only', withS({ months: s0.months !== undefined ? undefined : season })));
  keep(consider(`tanker:${d.tanker ? 'off' : 'on'}`, 'tanker', d.tanker ? 'Tanker off' : 'Tanker fuel', { ...d, tanker: !d.tanker }));
  const floor = Math.max(5_000, Math.abs(base.result) * 0.02);
  const seen = new Set<string>();
  return out.filter((h) => h.gain >= floor).sort((a, b) => b.gain - a.gain || (a.id < b.id ? -1 : 1))
    .filter((h) => (seen.has(h.kind) ? false : (seen.add(h.kind), true))).slice(0, Math.max(0, max));
}
