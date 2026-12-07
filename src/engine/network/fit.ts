// v0.28 one aircraft, several routes. The player's CS-TEG flies Lisbon–Casablanca every morning and has the afternoon
// free; the route edit sheet shows that aircraft's day beside the new route's round trip and proposes departure times
// that fit between its other work (the same rule the planner uses: a turn either side, and time to fly to the first
// airport when the aircraft is elsewhere then). Pure: nothing here changes the game.

import { DAY } from '../core/time';
import { typeOf } from '../core/perf';
import type { GameState, Minute } from '../core/types';
import { anchorsOf } from '../contracts/plan';
import { localToUtc, marketOfRoute, rotationTimes } from './model';
import { POSITION_MIN, rotationSchedule, seriesDates } from './timetable';
import type { Route, RouteSeries } from './types';

export type TailWorkKind = 'route' | 'job' | 'maint' | 'move';

/** One piece of the aircraft's other work (a round trip of another route, a job's flight, a check, a positioning hop). */
export interface TailWork {
  std: Minute;
  sta: Minute;
  /** Where it ends (the aircraft is there after it). */
  to: string;
  kind: TailWorkKind;
  /** Short label: the far airport of a round trip, the arrival of a flight, MX for a check. */
  label: string;
  /** The route it belongs to (for its colour). */
  routeId?: string;
}

/** The aircraft's work outside this series: flights, checks, jobs, and other series' round trips not yet given flights. */
export function tailWork(g: GameState, tailId: string, routeId: string, seriesId: string): TailWork[] {
  const out: TailWork[] = [];
  const mine = (rid: string | undefined, rotId: string | undefined) => {
    if (rid !== routeId || !rotId) return false;
    const rot = g.network?.routes[rid]?.rotations.find((x) => x.id === rotId);
    return !!rot && (rot.seriesId === seriesId || !seriesId);
  };
  const byRot = new Map<string, TailWork>();
  for (const x of anchorsOf(g, tailId)) {
    if (x.kind === 'start') continue;
    if (x.kind === 'maint') {
      out.push({ std: x.std, sta: x.sta, to: x.to, kind: 'maint', label: 'MX' });
      continue;
    }
    const f = x.kind === 'flight' ? g.flights[x.id] : undefined;
    if (f?.sched) {
      if (mine(f.sched.routeId, f.sched.rotId)) continue;
      const key = `${f.sched.routeId}|${f.sched.rotId}`;
      const r = g.network?.routes[f.sched.routeId];
      const w = byRot.get(key);
      if (w) {
        w.std = Math.min(w.std, x.std);
        if (x.sta >= w.sta) {
          w.sta = x.sta;
          w.to = x.to;
        }
      } else {
        const nw: TailWork = { std: x.std, sta: x.sta, to: x.to, kind: 'route', label: (r && marketOfRoute(r)?.to) ?? x.to, routeId: f.sched.routeId };
        byRot.set(key, nw);
        out.push(nw);
      }
      continue;
    }
    const move = f && (f.kind === 'positioning' || f.kind === 'ferry');
    out.push({ std: x.std, sta: x.sta, to: x.to, kind: move ? 'move' : 'job', label: x.kind === 'base' ? x.to : x.to });
  }
  // Other series that chose this aircraft: their round trips with no flights yet go to it too.
  for (const r of Object.values(g.network?.routes ?? {})) {
    if (r.status === 'closed' || r.status === 'study' || r.status === 'case') continue;
    const m = marketOfRoute(r);
    if (!m) continue;
    for (const rot of r.rotations) {
      if (rot.status !== 'planned' || rot.dep < g.now) continue;
      const s = r.series.find((x) => x.id === rot.seriesId) ?? r.series[0];
      if (!s || s.tail !== tailId || (r.id === routeId && (s.id === seriesId || !seriesId))) continue;
      const t = rotationSchedule(g, r, rot);
      out.push({ std: t[0].std, sta: t[t.length - 1].sta, to: m.from, kind: 'route', label: m.to, routeId: r.id });
    }
  }
  return out.sort((a, b) => a.std - b.std || a.sta - b.sta);
}

/** One sample day of the series on the aircraft. */
export interface FitDay {
  /** The round trip's first departure (UTC). */
  dep: Minute;
  /** Its legs. */
  legs: { std: Minute; sta: Minute }[];
  /** The time it holds the aircraft (a turn either side, positioning time before when it is elsewhere). */
  a: Minute;
  b: Minute;
  /** Where the aircraft is before it. */
  at: string;
  /** The other work in its way (empty: it fits). */
  clash: TailWork[];
}

const SAMPLE = 16;
const SAMPLE_DAYS = 120;

/** The series' next departures to check (up to 16, within 120 days of its start or of today). Pure. */
function sampleDeps(g: GameState, route: Route, s: RouteSeries): Minute[] {
  const start = Math.max(g.now + 2 * DAY, s.from);
  return seriesDates(g, route, s).filter((d) => d >= start && d <= start + SAMPLE_DAYS * DAY).slice(0, SAMPLE);
}

/** How the series sits on the aircraft on each sample day. Pure. */
export function fitDays(g: GameState, route: Route, s: RouteSeries, tailId: string, work = tailWork(g, tailId, route.id, s.id), deps = sampleDeps(g, route, s)): FitDay[] {
  const m = marketOfRoute(route);
  const ac = g.fleet[tailId];
  if (!m || !ac) return [];
  const turn = typeOf(s.typeId)?.turnMin ?? 60;
  return deps.map((dep) => {
    const legs = rotationTimes(m, s, dep).map((x) => ({ std: x.std, sta: x.sta }));
    const std = legs[0].std;
    const b = legs[legs.length - 1].sta + turn;
    let at = ac.at;
    let end = -Infinity;
    for (const w of work) if (w.sta <= std - turn && w.sta >= end) { at = w.to; end = w.sta; }
    const a = std - turn - (at === m.from ? 0 : POSITION_MIN);
    return { dep, legs, a, b, at, clash: work.filter((w) => w.std < b && w.sta > a) };
  });
}

export interface FitTip {
  /** Local departure and back times (the far-end stay kept as it is). */
  out: number;
  back: number;
  /** Sample days it fits, of `total`. */
  fits: number;
  total: number;
}

export interface FitReport {
  days: FitDay[];
  /** The aircraft's other work (for drawing its day). */
  work: TailWork[];
  fits: number;
  total: number;
  /** Better departure times, best first (all days fit first, then nearest the time set). Empty when it fits already. */
  tips: FitTip[];
}

const STEP = 15;
const wrap = (x: number) => ((x % DAY) + DAY) % DAY;

/**
 * v0.28 does the series fit on its chosen aircraft, and which departure times would (every 15 minutes of the day,
 * the stay at the far end kept, nights and curfews checked by `ok`). Pure.
 */
export function fitReport(g: GameState, route: Route, s: RouteSeries, tailId: string, ok: (s: RouteSeries) => boolean = () => true): FitReport {
  const m = marketOfRoute(route);
  const work = tailWork(g, tailId, route.id, s.id);
  const deps = sampleDeps(g, route, s);
  const days = fitDays(g, route, s, tailId, work, deps);
  const fits = days.filter((d) => !d.clash.length).length;
  const total = days.length;
  if (!m || !total || fits === total) return { days, work, fits, total, tips: [] };
  // A day turn keeps its time on the ground at the far end; a stay of nights keeps its back time.
  const legs0 = rotationTimes(m, s, deps[0]);
  const arr0 = legs0.filter((x) => x.dir === 'out').slice(-1)[0];
  const back0 = legs0.find((x) => x.dir === 'back');
  const ground = arr0 && back0 ? back0.std - arr0.sta : 0;
  const scored: (FitTip & { dist: number })[] = [];
  for (let out = 0; out < DAY; out += STEP) {
    if (out === s.out) continue;
    // The same local days at the new time.
    const d2 = deps.map((d) => localToUtc(m.from, d + 12 * 60 - s.out, out));
    let back = s.back;
    if (!s.nights && arr0) {
      const t = arr0.sta + (d2[0] - deps[0]) + ground;
      back = wrap(t - localToUtc(m.to, t, 0));
    }
    const s2: RouteSeries = { ...s, out, back };
    const n = fitDays(g, route, s2, tailId, work, d2).filter((d) => !d.clash.length).length;
    if (n <= fits) continue;
    const dist = Math.min(Math.abs(out - s.out), DAY - Math.abs(out - s.out));
    scored.push({ out, back: s2.back, fits: n, total, dist });
  }
  scored.sort((x, y) => y.fits - x.fits || x.dist - y.dist || x.out - y.out);
  const tips: FitTip[] = [];
  for (const t of scored) {
    if (tips.length >= 3) break;
    if (tips.some((x) => Math.min(Math.abs(x.out - t.out), DAY - Math.abs(x.out - t.out)) < 60)) continue;
    if (!ok({ ...s, out: t.out, back: t.back })) continue;
    tips.push({ out: t.out, back: t.back, fits: t.fits, total: t.total });
  }
  return { days, work, fits, total, tips };
}
