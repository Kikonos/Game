// v0.18 the seat map (top-down layout of passenger accommodation, a "LOPA") of a cabin on a type: the deck geometry
// of data/lopa.ts filled with the cabin's seats class by class, front to back (business, premium economy, then
// economy), row by row at each class's pitch. Economy takes the longest pitch that still fits (34 in at most, 36 VIP;
// 28 in at least, then the dense layout down to 27 in). Every seat of the cabin is drawn: a short last row of a class
// loses its window seats (economy) or a middle seat (business, premium). Pure, cached; the SVG is a string.

import { lopaOf, type Anchor, type DeckGeo, type MonKind, type Side } from '../../data/lopa';
import { ACMI_TYPES, type CabinCrc, type CabinLayout } from '../../data/acmiTypes';
import { upperDeckSeats } from '../../engine/core/perf';
import { nacelles, silSpec, tailplaneOutline, wingOutline } from '../map/silhouettes';

export type SeatCls = 'F' | 'J' | 'W' | 'Y' | 'R';
export interface SeatRect { x: number; y: number; w: number; h: number; cls: SeatCls; row: number; letter: string; exit: boolean }
export interface RowInfo { n: number; y: number; cls: SeatCls; exit: boolean; seats: number }
export interface DoorMark { y: number; label: string; kind: string; ow: boolean }
export interface MonRect { x: number; y: number; w: number; h: number; kind: MonKind }
export interface RestMark { y: number; h: number; where: 'overhead' | 'lower' | 'room'; who: 'fc' | 'cc'; x: number; w: number }

export interface DeckMap {
  id: 'main' | 'upper';
  width: number;
  /** Cabin length (inches, from the first item behind the flight deck); nose and tail drawn beyond it. */
  len: number;
  nose: number;
  tail: number;
  seats: SeatRect[];
  rows: RowInfo[];
  doors: DoorMark[];
  mons: MonRect[];
  rest: RestMark[];
  dividers: number[];
  wing?: { le: number; te: number };
  counts: Record<SeatCls, number>;
  /** Seats abreast per class on this deck ('2-4-2'). */
  abreast: Partial<Record<SeatCls, string>>;
}

export interface ClassPlan { cls: SeatCls; n: number; pitch: number }

export interface SeatMap {
  ok: true;
  typeId: string;
  decks: DeckMap[];
  counts: { F: number; J: number; W: number; Y: number };
  /** Pitch per class (inches). */
  pitch: Partial<Record<SeatCls, number>>;
  /** Economy in its dense layout (e.g. 3-3-3 on an A330). */
  dense: boolean;
  /** Below 28 in: drawn, but tighter than any airline flies. */
  tight: boolean;
}
export type SeatMapResult = SeatMap | { ok: false; typeId: string; reason: string };

/** `f`: First suites, inside `j` (Cabin.f); `crc`: 'md' draws the main-deck crew rest, which takes cabin length. */
export interface CabinIn { j: number; w: number; y: number; layout: CabinLayout; f?: number; crc?: CabinCrc }
export interface MapOpts { variant?: string; /** Crew rest recliner seats fitted (drawn as their own block). */ restSeats?: number; /** Bunks fitted: draw the compartments. */ bunks?: boolean }

const J_PITCH = (typeId: string, wide: boolean, pat: number[]): number => {
  if (!wide) return 36;
  // Lie-flat: 1-2-1 staggered or 2-2-2 angled at 44-45 in (Euro Atlantic 767, 777, A330); the 747's upper deck 2-2
  // recliners and the A380's full-flat suites longer.
  if (typeId === 'a388') return 52;
  // 747-100/-200 short upper deck: 2-2 recliners; -300/-400/-8 stretched upper deck: 2-2 angled sleepers.
  if ((typeId === 'b741' || typeId === 'b742') && pat.length === 2) return 38;
  if (typeId === 'b743' && pat.length === 2) return 42;
  if (typeId.startsWith('b74') && pat.length === 2) return 48;
  return 45;
};
const W_PITCH = 37;
/** v0.27.6 A380 First suites (Emirates: 1-2-1 private suites at about 86 in); v0.28.3 other types' suites about 78 in. */
const F_PITCH_A388 = 86;
const fPitchOf = (typeId: string) => (typeId === 'a388' ? F_PITCH_A388 : 78);
/** v0.27.6 the A380 main-deck crew rest (MD-CRC): about three economy rows at the back of the main deck. */
const MD_CRC_LEN = 104;
/** v0.27.6 the most economy seats the A380 main deck takes (Emirates 14F/76J/429Y): more go upstairs behind business. */
const A388_MAIN_Y = 429;
const R_PITCH = 36;
const Y_MAX = (layout: CabinLayout) => (layout === 'all-economy' ? 32 : 34);
const DIVIDER = 6;
const WALL = 6;

const sum = (a: readonly number[]) => a.reduce((s, x) => s + x, 0);

/** A pattern reduced to at most `max` seats abreast: the fullest block loses a seat first (the outer ones on a tie). */
export function capPattern(p: readonly number[], max?: number): number[] {
  const out = [...p];
  if (!max) return out;
  const order = out.length === 3 ? [0, 2, 1] : out.map((_, i) => i);
  while (sum(out) > max) {
    let k = order[0];
    for (const i of order) if (out[i] > out[k]) k = i;
    if (out[k] <= 1) break;
    out[k]--;
  }
  return out;
}

/**
 * v0.28.3 a short row kept symmetric on a three-block cabin ([2,3,2] of a 2-4-2 economy row, [1,0,1] of a 1-2-1
 * business row): the outer blocks alike, each block about as full as the others. First keeps its window suites.
 * Null when no symmetric split exists.
 */
function symRow(p: number[], n: number, cls: SeatCls): number[] | null {
  if (p.length !== 3 || p[0] !== p[2]) return null;
  const [a, b] = p;
  let best: number[] | null = null;
  let score = Infinity;
  for (let o = Math.min(a, Math.floor(n / 2)); o >= 0; o--) {
    const c = n - 2 * o;
    if (c < 0 || c > b) continue;
    const s = cls === 'F' ? -o : Math.abs(o / a - c / b);
    if (s < score - 1e-9) {
      score = s;
      best = [o, c, o];
    }
  }
  return best;
}

/** The seats of a short row: economy loses window seats (outer blocks), business and premium a middle seat. */
function shortRow(p: number[], n: number, cls: SeatCls): number[] {
  const sym = symRow(p, n, cls);
  if (sym) return sym;
  const out = [...p];
  let guard = 0;
  let i = 0;
  // v0.27.6 First keeps its window suites (the middle pair goes first).
  const order = cls === 'F' && out.length === 3 ? [1, 1, 0, 2] : cls === 'Y' || cls === 'R' ? (out.length === 3 ? [0, 2, 1] : [0, 1]) : out.length === 3 ? [1, 0, 2] : [0, 1];
  while (sum(out) > n && guard++ < 40) {
    const k = order[i++ % order.length];
    if (out[k] > 0) out[k]--;
  }
  return out;
}

const LETTERS: Record<string, string[]> = {
  '2-2': ['A', 'C', 'D', 'F'], '3-3': ['A', 'B', 'C', 'D', 'E', 'F'], '1-2-1': ['A', 'E', 'F', 'K'], '2-2-2': ['A', 'C', 'D', 'G', 'H', 'K'],
  '2-3-2': ['A', 'C', 'D', 'E', 'G', 'H', 'K'], '2-4-2': ['A', 'C', 'D', 'E', 'F', 'G', 'H', 'K'], '3-3-3': ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'J', 'K'],
  '3-4-3': ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K'], '1-1-1': ['A', 'E', 'K'], '2-1-2': ['A', 'C', 'E', 'H', 'K'],
};
const letterOf = (pat: number[], i: number) => LETTERS[pat.join('-')]?.[i] ?? String.fromCharCode(65 + i);

interface Zone { y0: number; y1: number; max?: number; exitFirst: boolean }

/** Positions along the deck: each seg's start (and end of the cabin). */
function layoutSegs(d: DeckGeo) {
  let y = 0;
  const starts: number[] = [];
  for (const s of d.segs) {
    starts.push(y);
    y += s.len;
  }
  return { starts, len: y };
}

function anchorY(d: DeckGeo, starts: number[], a: Anchor): number {
  const [k, n, off] = a;
  let c = 0;
  for (let i = 0; i < d.segs.length; i++) {
    const s = d.segs[i];
    if ((k === 'd' && s.k === 'door') || (k === 'o' && s.k === 'ow')) {
      if (++c === n) return starts[i] + off;
    }
  }
  return off;
}

function zonesOf(d: DeckGeo, starts: number[]): Zone[] {
  const out: Zone[] = [];
  let exitNext = false;
  d.segs.forEach((s, i) => {
    if (s.k === 'seats') {
      out.push({ y0: starts[i], y1: starts[i] + s.len, max: s.max, exitFirst: exitNext });
      exitNext = false;
    } else if (s.k === 'ow') exitNext = true;
    else exitNext = false;
  });
  return out;
}

interface Placed { y: number; cls: SeatCls; n: number; pat: number[]; pitch: number; exit: boolean; zone: number }

/**
 * Rows of every class at these pitches into the zones, front to back; null when they do not fit. Business, premium
 * and crew rest seats run on row by row; economy (the last class) is spread over the zones left, as evenly as the
 * pitch allows, each zone's spare length shared out ahead of and behind its rows (bulkhead and door legroom). An exit
 * row stays at its exit.
 */
function fill(zones: Zone[], plan: { cls: SeatCls; n: number; pat: number[]; pitch: number }[]): { rows: Placed[]; dividers: number[] } | null {
  const rows: Placed[] = [];
  const dividers: number[] = [];
  let z = 0;
  let cur = zones[0]?.y0 ?? 0;
  let first = true;
  let prev: SeatCls | null = null;
  const todo = plan.filter((c) => c.n > 0);
  for (const [ci, c] of todo.entries()) {
    let left = c.n;
    if (prev && z < zones.length && cur > zones[z].y0 + 0.01) {
      dividers.push(cur + DIVIDER / 2);
      cur += DIVIDER;
    }
    prev = c.cls;
    if (ci === todo.length - 1 && c.cls === 'Y') {
      // Economy: rows per zone, then thinned evenly until one fewer row would not seat everyone.
      const zs = zones.slice(z).map((zone, k) => {
        const y0 = k === 0 ? Math.max(cur, zone.y0) : zone.y0;
        const shared = k === 0 && y0 > zone.y0 + 0.01;
        const ab = sum(capPattern(c.pat, zone.max));
        const len = zone.y1 - y0;
        return { zone, zi: z + k, y0, len, ab, shared, cap: Math.max(0, Math.floor((len + 0.01) / c.pitch)) };
      });
      const r = zs.map((x) => x.cap);
      const seats = () => zs.reduce((s2, x, k) => s2 + r[k] * x.ab, 0);
      if (seats() < left) return null;
      for (;;) {
        let best = -1;
        let dens = -1;
        const have = seats();
        zs.forEach((x, k) => {
          if (r[k] <= 0 || have - x.ab < left) return;
          const d = (r[k] * c.pitch) / Math.max(1, x.len);
          if (d > dens + 1e-9) {
            dens = d;
            best = k;
          }
        });
        if (best < 0) break;
        r[best]--;
      }
      zs.forEach((x, k) => {
        if (!r[k] || left <= 0) return;
        const slack = x.len - r[k] * c.pitch;
        let y = x.y0 + (x.shared || x.zone.exitFirst ? 0 : Math.max(0, slack / 2));
        for (let i = 0; i < r[k] && left > 0; i++) {
          const pat = capPattern(c.pat, x.zone.max);
          const n = Math.min(left, sum(pat));
          rows.push({ y, cls: c.cls, n, pat, pitch: c.pitch, exit: i === 0 && x.zone.exitFirst, zone: x.zi });
          left -= n;
          y += c.pitch;
        }
      });
      return left > 0 ? null : { rows, dividers };
    }
    while (left > 0) {
      while (z < zones.length && cur + c.pitch > zones[z].y1 + 0.01) {
        z++;
        if (z < zones.length) {
          cur = zones[z].y0;
          first = true;
        }
      }
      if (z >= zones.length) return null;
      const zone = zones[z];
      const pat = capPattern(c.pat, zone.max);
      const cap = sum(pat);
      // v0.27.6 First: the short row goes first (Emirates' row 1 has only the window suites, 1A and 1K), so the
      // cabin closes full against business with no hole.
      const n = c.cls === 'F' && left === c.n && c.n % cap ? c.n % cap : Math.min(left, cap);
      rows.push({ y: cur, cls: c.cls, n, pat, pitch: c.pitch, exit: first && zone.exitFirst, zone: z });
      first = false;
      left -= n;
      cur += c.pitch;
    }
  }
  return { rows, dividers };
}

/** Seat widths (inches) to draw per class; aisles at least this wide. */
const SEAT_W: Record<SeatCls, number> = { F: 36, J: 27, W: 20, Y: 18, R: 19 };
const AISLE: Record<SeatCls, number> = { F: 22, J: 20, W: 19, Y: 18, R: 18 };

function rowSeats(width: number, row: Placed, num: number): SeatRect[] {
  const base = row.pat;
  const pat = row.n < sum(base) ? shortRow(base, row.n, row.cls) : base;
  const aisles = base.length - 1;
  const avail = width - 2 * WALL - aisles * AISLE[row.cls];
  const sw = Math.min(SEAT_W[row.cls] * (base.length === 2 && row.cls === 'J' && width > 200 ? 1.15 : 1), avail / sum(base));
  const depth = row.cls === 'F' ? Math.min(row.pitch * 0.8, 72) : row.cls === 'J' ? Math.min(row.pitch * 0.82, 60) : Math.min(row.pitch * 0.72, 26);
  const out: SeatRect[] = [];
  let letterI = 0;
  // v0.27.6 First suites stand apart (a wall between the middle pair).
  const gap = row.cls === 'F' ? 6 : 0;
  base.forEach((b, bi) => {
    const full = b * sw + (b - 1) * gap;
    const x0 = bi === 0 ? WALL : bi === base.length - 1 ? width - WALL - full : (width - full) / 2;
    const have = pat[bi];
    // A short block keeps its aisle seats (economy: the window seat goes; business: the outer seat).
    const skip = b - have;
    for (let i = 0; i < b; i++) {
      const letter = letterOf(base, letterI++);
      const keep = bi === 0 ? i >= skip : bi === base.length - 1 ? i < have : i >= Math.floor(skip / 2) && i < Math.floor(skip / 2) + have;
      if (!keep) continue;
      out.push({ x: x0 + i * (sw + gap) + 0.8, y: row.y + 2, w: sw - 1.6, h: depth, cls: row.cls, row: num, letter, exit: row.exit });
    }
  });
  return out;
}

const MON_X: Record<Side, [number, number]> = { L: [0, 0.3], R: [0.7, 1], C: [0.33, 0.67], LC: [0, 0.62], CR: [0.38, 1], LCR: [0, 1] };

/** v0.28.3 the x extent (inches from the left wall) of each seat block of a pattern, as rowSeats draws it. */
function blockSpans(width: number, pat: number[], cls: SeatCls): [number, number][] {
  const avail = width - 2 * WALL - (pat.length - 1) * AISLE[cls];
  const sw = Math.min(SEAT_W[cls], avail / sum(pat));
  return pat.map((b, bi) => {
    const full = b * sw;
    const x0 = bi === 0 ? WALL : bi === pat.length - 1 ? width - WALL - full : (width - full) / 2;
    return [x0, x0 + full];
  });
}

/**
 * v0.28.3 a monument row as drawn: in mid cabin a galley or lavatory across two or three blocks splits at the aisles
 * (the aisles stay open to the doors), a closet reads as a lavatory, and on a widebody a lavatory or galley on one
 * side gets its twin on the other (both sides alike). The nose and tail rows keep their full-width galleys. Pure.
 */
export function monRow(items: [MonKind, Side][], blocks: number, edge: boolean): [MonKind, Side][] {
  const out: [MonKind, Side][] = [];
  for (const [k0, s] of items) {
    const k: MonKind = k0 === 'CL' ? 'WC' : k0;
    if (edge || blocks < 3 || k === 'ST' || k === 'CR') out.push([k, s]);
    else if (s === 'LC') out.push([k, 'L'], [k, 'C']);
    else if (s === 'CR') out.push([k, 'C'], [k, 'R']);
    else if (s === 'LCR') out.push([k, 'L'], [k, 'C'], [k, 'R']);
    else out.push([k, s]);
  }
  if (blocks >= 3) {
    const side = (x: Side) => out.find(([k, s]) => s === x && k !== 'ST' && k !== 'CR');
    const busy = (x: Side) => out.some(([, s]) => s === x || s.includes(x) && s.length > 1);
    const l = side('L');
    const r = side('R');
    if (l && !busy('R')) out.push([l[0], 'R']);
    if (r && !busy('L')) out.push([r[0], 'L']);
  }
  return out;
}

/** The x extent of a monument side over the seat blocks (L from the wall to the aisle, C the middle block). */
function monSpan(width: number, spans: [number, number][], side: Side): [number, number] {
  const n = spans.length;
  if (n < 3 || side === 'LCR') {
    const [a, b] = MON_X[side];
    return [WALL + a * (width - 2 * WALL), WALL + b * (width - 2 * WALL)];
  }
  const L: [number, number] = [WALL, spans[0][1]];
  const R: [number, number] = [spans[n - 1][0], width - WALL];
  const C: [number, number] = [spans[1][0], spans[n - 2][1]];
  return side === 'L' ? L : side === 'R' ? R : side === 'C' ? C : side === 'LC' ? [L[0], C[1]] : [C[0], R[1]];
}

interface DeckPlan { deck: DeckGeo; plan: { cls: SeatCls; n: number; pat: number[]; pitch: number }[] }

/** Splits the cabin over the decks: on a two-deck type the upper deck takes its share of seats, business first. */
type DeckSeats = { F: number; J: number; W: number; Y: number };
function splitDecks(typeId: string, decks: DeckGeo[], cab: CabinIn, upJ?: number[]): Record<'main' | 'upper', DeckSeats> {
  const total = cab.j + cab.w + cab.y;
  const f = cab.f ?? 0;
  if (decks.length < 2) return { main: { F: f, J: cab.j - f, W: cab.w, Y: cab.y }, upper: { F: 0, J: 0, W: 0, Y: 0 } };
  // v0.27.6 the Emirates A380 plan: First and business fill the upper deck (a bar behind them), premium economy and
  // economy the main deck; economy beyond what the main deck takes goes upstairs behind business (the 615-seat cabin).
  if (typeId === 'a388' && (f > 0 || cab.j >= 50)) {
    const upY = Math.max(0, cab.y + cab.w - A388_MAIN_Y);
    return { main: { F: 0, J: 0, W: cab.w, Y: cab.y - upY }, upper: { F: f, J: cab.j - f, W: 0, Y: upY } };
  }
  let u = upperDeckSeats(typeId, total);
  const up = { F: 0, J: 0, W: 0, Y: 0 };
  // v0.28.3 no more business seats upstairs than its rows hold at business pitch (the rest stay on the main deck).
  const ud = decks.find((d) => d.id === 'upper');
  const jp = upJ ?? [2, 2];
  const capJ = ud ? ud.segs.reduce((n, s) => n + (s.k === 'seats' ? Math.floor(s.len / J_PITCH(typeId, true, jp)) * sum(capPattern(jp, s.max)) : 0), 0) : Infinity;
  // v0.28.3 a 747's First stays in the nose of the main deck; business takes the upper deck.
  for (const k of (typeId.startsWith('b74') ? ['J', 'W', 'Y'] : ['F', 'J', 'W', 'Y']) as ('F' | 'J' | 'W' | 'Y')[]) {
    const have = k === 'F' ? f : k === 'J' ? cab.j - f : k === 'W' ? cab.w : cab.y;
    up[k] = Math.min(have, u, k === 'J' || k === 'F' ? capJ : Infinity);
    u -= up[k];
    // A full business deck takes nothing else.
    if (up[k] < have && (k === 'J' || k === 'F')) break;
  }
  return { main: { F: f - up.F, J: cab.j - f - up.J, W: cab.w - up.W, Y: cab.y - up.Y }, upper: up };
}

const cache = new Map<string, SeatMapResult>();

export function seatMap(typeId: string, cab: CabinIn, opts: MapOpts = {}): SeatMapResult {
  const key = `${typeId}|${opts.variant ?? ''}|${cab.f ?? 0}/${cab.j}/${cab.w}/${cab.y}|${cab.layout}|${cab.crc ?? ''}|${opts.restSeats ?? 0}|${opts.bunks ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = build(typeId, cab, opts);
  if (cache.size > 200) cache.clear();
  cache.set(key, r);
  return r;
}

function build(typeId: string, cab: CabinIn, opts: MapOpts): SeatMapResult {
  const L = lopaOf(typeId, opts.variant);
  if (!L) return { ok: false, typeId, reason: 'No cabin drawing for this type' };
  if (L.noMap || !L.decks.length) return { ok: false, typeId, reason: L.noMap ?? 'No cabin drawing for this type' };
  const wide = ACMI_TYPES[typeId]?.body === 'wide';
  const split = splitDecks(typeId, L.decks, cab, L.upper?.j);
  const decksIn = L.decks.map((d) => {
    const pats = d.id === 'upper' && L.upper ? L.upper : L;
    const { starts, len } = layoutSegs(d);
    const zones = zonesOf(d, starts);
    // v0.27.6 the main-deck crew rest takes the back of the last seat zone (drawn there, below).
    const crc = cab.crc === 'md' && d.id === 'main' && zones.length ? { y: zones[zones.length - 1].y1 - MD_CRC_LEN, h: MD_CRC_LEN } : null;
    if (crc) zones[zones.length - 1] = { ...zones[zones.length - 1], y1: crc.y - DIVIDER };
    return { d, pats, starts, len, zones, n: split[d.id], crc };
  });
  // v0.27.6 business behind First suites at Emirates' 48 in (the bar fits behind it).
  const jPitch = (jp: number[]) => (cab.f && typeId === 'a388' ? 48 : J_PITCH(typeId, wide, jp));
  // v0.28.3 First suites: the type's own pattern (1-1-1 on a 767), else 1-2-1 on a widebody.
  const F_PITCH = fPitchOf(typeId);
  const fPat = (jp: number[]) => L.f ?? (wide && jp.length === 3 ? [1, 2, 1] : jp);
  type DeckRes = { rows: Placed[]; dividers: number[]; plan: DeckPlan['plan']; pitch: number; dense: boolean; tight: boolean };
  const tryDeck = (x: (typeof decksIn)[number], py: number, dense: boolean): Omit<DeckRes, 'pitch' | 'dense' | 'tight'> | null => {
    const jp = x.pats.j;
    const yp = dense && x.d.id === 'main' && L.yDense ? L.yDense : x.pats.y;
    const plan = [
      { cls: 'F' as const, n: x.n.F, pat: fPat(jp), pitch: F_PITCH },
      { cls: 'J' as const, n: x.n.J, pat: jp, pitch: jPitch(jp) },
      { cls: 'W' as const, n: x.n.W, pat: x.pats.w ?? (L.w ?? yp), pitch: W_PITCH },
      ...(x.d.id === 'main' && opts.restSeats ? [{ cls: 'R' as const, n: opts.restSeats, pat: yp, pitch: R_PITCH }] : []),
      { cls: 'Y' as const, n: x.n.Y, pat: yp, pitch: py },
    ];
    const f = fill(x.zones, plan);
    return f ? { ...f, plan } : null;
  };
  // Each deck its own economy pitch: the longest that fits (standard layout, then dense, then tighter than airlines fly).
  const hi = Y_MAX(cab.layout);
  const solve = (x: (typeof decksIn)[number]): DeckRes | null => {
    const denseOk = !!L.yDense && x.d.id === 'main';
    for (const d of denseOk ? [false, true] : [false]) {
      for (let p = hi; p >= (d ? 27 : 28) - 1e-9; p -= 0.5) {
        const r = tryDeck(x, p, d);
        if (r) return { ...r, pitch: p, dense: d, tight: false };
      }
    }
    for (let p = 26.5; p >= 20; p -= 0.5) {
      const r = tryDeck(x, p, denseOk);
      if (r) return { ...r, pitch: p, dense: denseOk, tight: true };
    }
    return null;
  };
  const res: DeckRes[] = [];
  for (const x of decksIn) {
    const r = solve(x);
    if (!r) return { ok: false, typeId, reason: 'This cabin does not fit the drawing' };
    res.push(r);
  }
  const pitchY = (res.find((_, i) => decksIn[i].n.Y > 0) ?? res[0]).pitch;
  const dense = res.some((r) => r.dense);
  const tight = res.some((r, i) => r.tight && decksIn[i].n.Y > 0);
  // Row numbers: main deck from 1, no row 13; the upper deck from the next ten.
  let num = 0;
  const nextNum = () => {
    num++;
    if (num === 13) num++;
    return num;
  };
  const decks: DeckMap[] = decksIn.map((x, di) => {
    const r = res[di];
    const d = x.d;
    if (d.id === 'upper') num = Math.ceil((num + 1) / 10) * 10;
    const seats: SeatRect[] = [];
    const rows: RowInfo[] = [];
    for (const row of r.rows) {
      const n = nextNum();
      const s = rowSeats(d.width, row, n);
      seats.push(...s);
      rows.push({ n, y: row.y, cls: row.cls, exit: row.exit, seats: s.length });
    }
    const counts: Record<SeatCls, number> = { F: 0, J: 0, W: 0, Y: 0, R: 0 };
    for (const s of seats) counts[s.cls]++;
    const doors: DoorMark[] = [];
    const mons: MonRect[] = [];
    let dn = 0;
    const pre = d.id === 'upper' ? 'U' : typeId === 'a388' ? 'M' : '';
    // v0.28.3 galleys and lavatories line up with the economy seat blocks (the aisles stay clear).
    const spans = blockSpans(d.width, x.pats.y, 'Y');
    d.segs.forEach((s, i) => {
      const y0 = x.starts[i];
      if (s.k === 'door') {
        dn++;
        doors.push({ y: y0 + s.len / 2, label: `${pre}${dn}`, kind: s.kind, ow: false });
      } else if (s.k === 'ow') doors.push({ y: y0 + s.len / 2, label: 'Overwing exit', kind: 'III', ow: true });
      else if (s.k === 'mon') {
        // v0.27.6 lavatories beside a long flight of stairs keep a lavatory's depth (about 44 in), at the aft end.
        const stairs = s.items.some(([k]) => k === 'ST');
        const edge = i === 0 || i === d.segs.length - 1;
        for (const [kind, side] of monRow(s.items, spans.length, edge)) {
          const [xa, xb] = monSpan(d.width, spans, side);
          const h = stairs && kind === 'WC' ? Math.min(s.len - 4, 44) : s.len - 4;
          mons.push({ x: xa + 1, y: y0 + s.len - 2 - h, w: xb - xa - 2, h, kind });
        }
      }
    });
    // Crew rest compartments (when the airframe has bunks): overhead in the crown, under the floor, or a room.
    const rest: RestMark[] = [];
    // v0.27.6 the main-deck crew rest of the cabin (part of the layout, so drawn on every tab).
    if (x.crc) rest.push({ y: x.crc.y, h: x.crc.h, where: 'room', who: 'cc', x: WALL, w: d.width - 2 * WALL });
    // The bar behind business on an A380 upper deck without economy (Emirates' onboard lounge).
    if (d.id === 'upper' && typeId === 'a388' && x.n.F + x.n.J > 0 && !x.n.Y && r.rows.length) {
      const last = r.rows[r.rows.length - 1];
      const z = x.zones[last.zone];
      const y0 = last.y + last.pitch + 4;
      if (z && z.y1 - y0 >= 60) mons.push({ x: WALL + 14, y: y0, w: d.width - 2 * WALL - 28, h: z.y1 - y0 - 4, kind: 'BAR' });
    }
    if (opts.bunks && L.rest) {
      for (const who of ['fc', 'cc'] as const) {
        const sp = L.rest[who];
        if (!sp || sp.deck !== d.id) continue;
        // The cabin's own crew rest (cab.crc) replaces the drawing's compartment for the cabin crew.
        if (who === 'cc' && cab.crc === 'md') continue;
        let y = 0;
        // A room (pilots' bunks behind the flight deck) sits over the first galley and lavatory block.
        if (sp.where === 'room') {
          const first = d.segs[0];
          rest.push({ y: 2, h: (first?.k === 'mon' ? first.len : sp.len) - 4, where: 'room', who, x: WALL, w: (d.width - 2 * WALL) * 0.3 });
          continue;
        }
        if (sp.door > 0) {
          let c = 0;
          d.segs.forEach((s, i) => { if (s.k === 'door' && ++c === sp.door) y = x.starts[i]; });
          if (sp.where === 'overhead' && sp.door > 1) y -= sp.len * 0.6;
        }
        rest.push({ y, h: sp.len, where: sp.where, who, x: WALL + 10, w: d.width - 2 * WALL - 20 });
      }
    }
    const wing = d.wing ? { le: anchorY(d, x.starts, d.wing[0]), te: anchorY(d, x.starts, d.wing[1]) } : undefined;
    const abreast: Partial<Record<SeatCls, string>> = {};
    for (const p of r.plan) if (p.n > 0) abreast[p.cls] = p.pat.join('-');
    return { id: d.id, width: d.width, len: x.len, nose: d.nose, tail: d.tail, seats, rows, doors, mons, rest, dividers: r.dividers, wing, counts, abreast };
  });
  const counts = { F: 0, J: 0, W: 0, Y: 0 };
  for (const d of decks) {
    counts.F += d.counts.F;
    counts.J += d.counts.J;
    counts.W += d.counts.W;
    counts.Y += d.counts.Y;
  }
  const pitch: Partial<Record<SeatCls, number>> = {};
  if (cab.f) pitch.F = fPitchOf(typeId);
  if (cab.j - (cab.f ?? 0) > 0) pitch.J = jPitch(L.j);
  if (cab.w) pitch.W = W_PITCH;
  if (cab.y) pitch.Y = pitchY;
  if (opts.restSeats) pitch.R = R_PITCH;
  return { ok: true, typeId, decks, counts, pitch, dense, tight };
}

// ---------- SVG ----------

const f1 = (v: number) => Math.round(v * 10) / 10;

const MON_LABEL: Record<MonKind, string> = { G: 'G', WC: 'WC', ST: 'Stairs', CR: 'Crew rest', CL: '', BAR: 'BAR' };

/**
 * v0.28.3 the type's own planform under the cabin, from the map icon's geometry (ui/map/silhouettes.ts): the wing
 * with its real sweep, kink and tip, the engines where they hang, the tailplane, scaled so the fuselage is the
 * cabin's width. The wing sits where the deck's anchors put it (over the overwing exits); the tailplane on the
 * tail cone. Returns the shapes and how far out from the centreline to show (the inboard engines, then a fade).
 */
function planform(typeId: string, d: DeckMap, cx: number, W: number, yC: number, yE: number) {
  const sp = silSpec(typeId);
  const k = W / sp.fw;
  const wing = wingOutline(sp);
  const rootLE = wing[0][1];
  const wy = (y: number) => yC + (d.wing?.le ?? 0) + (y - rootLE) * k;
  const tailK = d.tail / sp.tail;
  const ty = (y: number) => yE + (y - (sp.L - sp.tail)) * tailK;
  const poly = (pts: [number, number][], fy: (y: number) => number, sx: number) => `M${pts.map(([x, y]) => `${f1(cx + sx * x * k)} ${f1(fy(y))}`).join('L')}Z`;
  const shapes: string[] = [];
  const engs = nacelles(sp);
  for (const sx of [-1, 1]) {
    // The engines first: seen from above, only the nacelle ahead of the wing shows.
    for (const nc of engs) {
      const x0 = cx + sx * nc.x * k - (nc.w * k) / 2;
      const w = nc.w * k;
      const y0 = wy(nc.y);
      const h = nc.l * k;
      shapes.push(`<rect class="sm-eng" x="${f1(x0)}" y="${f1(y0)}" width="${f1(w)}" height="${f1(h)}" rx="${f1(w * 0.42)}"/>`);
      shapes.push(`<rect class="sm-intake" x="${f1(x0 + w * 0.12)}" y="${f1(y0 + 1.5)}" width="${f1(w * 0.76)}" height="${f1(Math.min(h * 0.12, 10))}" rx="${f1(w * 0.3)}"/>`);
    }
    shapes.push(`<path class="sm-wing" d="${poly(wing, wy, sx)}"/>`);
    shapes.push(`<path class="sm-wing" d="${poly(tailplaneOutline(sp), ty, sx)}"/>`);
  }
  // Show out to the inboard engine and a little beyond, then fade (the cabin stays the size of the drawing).
  const inner = engs[0] ? (engs[0].x + engs[0].w / 2) * k : W;
  const solid = Math.max(W / 2 + W * 0.6, inner + W * 0.05);
  const vis = solid + W * 0.35;
  return { shapes: shapes.join(''), solid, vis, hump: sp.deck && sp.deck < 0.8 ? sp : null };
}

/** One deck as an SVG group at x offset `ox` (inches); returns its markup and the width it takes. */
let clipN = 0;
function deckSvg(typeId: string, d: DeckMap, ox: number, withWing: boolean): { svg: string; w: number; h: number } {
  const clip = `smc${++clipN}`;
  const hull = 7;
  const W = d.width + 2 * hull;
  const top = 10;
  const yC0 = top + d.nose;
  const pf = withWing && d.wing ? planform(typeId, d, 0, W, yC0, yC0 + d.len) : null;
  const vis = pf ? pf.vis : W / 2;
  const cx = ox + vis + 26;
  const x0 = cx - W / 2;
  const yC = yC0; // cabin start
  const yE = yC + d.len; // cabin end
  const yT = yE + d.tail;
  const parts: string[] = [];
  const defs: string[] = [];
  // The wings, engines and tailplane behind the fuselage, fading out past the inboard engines.
  if (pf) {
    const g = planform(typeId, d, cx, W, yC, yE);
    const m = `${clip}m`;
    const fadeA = f1((g.vis - g.solid) / (2 * g.vis));
    defs.push(`<linearGradient id="${m}g" x1="${f1(cx - g.vis)}" x2="${f1(cx + g.vis)}" y1="0" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="${fadeA}" stop-color="#fff" stop-opacity="1"/><stop offset="${f1(1 - +fadeA)}" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`);
    defs.push(`<mask id="${m}" maskUnits="userSpaceOnUse" x="${f1(cx - g.vis)}" y="0" width="${f1(2 * g.vis)}" height="${f1(yT + 20)}"><rect x="${f1(cx - g.vis)}" y="0" width="${f1(2 * g.vis)}" height="${f1(yT + 20)}" fill="url(#${m}g)"/></mask>`);
    parts.push(`<g mask="url(#${m})">${g.shapes}</g>`);
  }
  // The hull, as the map icon draws it: an ogive nose, a parallel cabin, a tail cone up to the APU exhaust (an upper
  // deck without a cone ends rounded).
  const n = d.nose;
  const h = W / 2;
  const end = h * 0.24;
  const hullPath = d.id === 'upper'
    ? `M${f1(x0)} ${f1(yC - n * 0.3)} Q${f1(x0)} ${f1(top)} ${f1(cx)} ${f1(top)} Q${f1(x0 + W)} ${f1(top)} ${f1(x0 + W)} ${f1(yC - n * 0.3)} L${f1(x0 + W)} ${f1(yE)} Q${f1(x0 + W)} ${f1(yT)} ${f1(cx)} ${f1(yT)} Q${f1(x0)} ${f1(yT)} ${f1(x0)} ${f1(yE)} Z`
    : `M${f1(cx)} ${f1(top)} C${f1(cx + h * 0.62)} ${f1(top)} ${f1(cx + h)} ${f1(top + n * 0.38)} ${f1(cx + h)} ${f1(yC)} L${f1(cx + h)} ${f1(yE)} C${f1(cx + h)} ${f1(yE + d.tail * 0.55)} ${f1(cx + end * 2)} ${f1(yT - d.tail * 0.12)} ${f1(cx + end)} ${f1(yT)} L${f1(cx - end)} ${f1(yT)} C${f1(cx - end * 2)} ${f1(yT - d.tail * 0.12)} ${f1(cx - h)} ${f1(yE + d.tail * 0.55)} ${f1(cx - h)} ${f1(yE)} L${f1(cx - h)} ${f1(yC)} C${f1(cx - h)} ${f1(top + n * 0.38)} ${f1(cx - h * 0.62)} ${f1(top)} ${f1(cx)} ${f1(top)} Z`;
  parts.push(`<path class="sm-hull" d="${hullPath}"/>`);
  // A 747's upper deck seen from the main deck: the hump over the nose, a faint outline.
  if (pf?.hump) {
    const sp = pf.hump;
    const v = h * 0.86;
    const yAt = (y: number) => (y <= sp.nose ? top + (y / sp.nose) * n : yC + ((y - sp.nose) / (sp.L - sp.nose - sp.tail)) * d.len);
    const y0 = yAt(sp.nose * 0.45);
    const dl = yAt(sp.deck! * sp.L);
    parts.push(`<path class="sm-hump" d="M${f1(cx)} ${f1(y0)} C${f1(cx + v * 1.1)} ${f1(y0)} ${f1(cx + v)} ${f1(yAt(sp.nose * 0.8))} ${f1(cx + v)} ${f1(y0 + (dl - y0) * 0.55)} C${f1(cx + v)} ${f1(y0 + (dl - y0) * 0.85)} ${f1(cx + v * 0.3)} ${f1(dl)} ${f1(cx)} ${f1(dl)} C${f1(cx - v * 0.3)} ${f1(dl)} ${f1(cx - v)} ${f1(y0 + (dl - y0) * 0.85)} ${f1(cx - v)} ${f1(y0 + (dl - y0) * 0.55)} C${f1(cx - v)} ${f1(yAt(sp.nose * 0.8))} ${f1(cx - v * 1.1)} ${f1(y0)} ${f1(cx)} ${f1(y0)} Z"/>`);
  }
  parts.push(`<rect class="sm-floor" x="${f1(x0 + hull)}" y="${f1(yC)}" width="${f1(d.width)}" height="${f1(d.len)}"/>`);
  // Flight deck windows on the main deck.
  if (d.id === 'main' || typeId.startsWith('b74')) {
    if (!(d.id === 'main' && typeId.startsWith('b74'))) {
      // v0.28.3 the windscreen: a band of six panes across the nose, curved like the real thing.
      const yb = top + n * 0.34;
      const span = W * 0.3;
      const panes = 6;
      for (let p = 0; p < panes; p++) {
        const a = -1 + (2 * p) / panes + 0.04;
        const b = -1 + (2 * (p + 1)) / panes - 0.04;
        const yOf = (u: number) => yb + Math.abs(u) ** 2 * n * 0.07;
        const xa = cx + a * span;
        const xb = cx + b * span;
        const hgt = n * 0.05;
        parts.push(`<path class="sm-cockpit" d="M${f1(xa)} ${f1(yOf(a))} L${f1(xb)} ${f1(yOf(b))} L${f1(xb)} ${f1(yOf(b) + hgt)} L${f1(xa)} ${f1(yOf(a) + hgt)} Z"/>`);
      }
    }
  }
  const fx = x0 + hull;
  // Crew rest compartments under the seats (dashed).
  for (const r of d.rest) {
    parts.push(`<rect class="sm-rest ${r.where}" x="${f1(fx + r.x)}" y="${f1(yC + r.y)}" width="${f1(r.w)}" height="${f1(r.h)}" rx="6"><title>${r.who === 'fc' ? 'Pilots' : 'Cabin crew'} bunks${r.where === 'overhead' ? ' (overhead)' : r.where === 'lower' ? ' (lower deck)' : ''}</title></rect>`);
    const lbl = r.where === 'room' ? (r.who === 'cc' ? 'CREW REST' : 'PILOTS REST') : `${r.who === 'fc' ? 'PILOTS' : 'CREW'} BUNKS ${r.where === 'overhead' ? 'ABOVE' : 'BELOW'}`;
    parts.push(`<text class="sm-rest-t ${r.where}" x="${f1(fx + r.x + r.w / 2)}" y="${f1(yC + r.y + (r.where === 'room' ? r.h / 2 + 3 : -3))}">${lbl}</text>`);
  }
  for (const m of d.mons) {
    parts.push(`<rect class="sm-mon ${m.kind}" x="${f1(fx + m.x)}" y="${f1(yC + m.y)}" width="${f1(m.w)}" height="${f1(m.h)}" rx="3"/>`);
    const lbl = MON_LABEL[m.kind];
    if (lbl && m.w > 22 && m.h > 14) parts.push(`<text class="sm-mon-t" x="${f1(fx + m.x + m.w / 2)}" y="${f1(yC + m.y + m.h / 2 + 3.5)}">${m.w > 60 && m.kind === 'G' ? 'GALLEY' : lbl}</text>`);
  }
  for (const y of d.dividers) parts.push(`<line class="sm-div" x1="${f1(fx + 4)}" x2="${f1(fx + d.width - 4)}" y1="${f1(yC + y)}" y2="${f1(yC + y)}"/>`);
  for (const s of d.seats) {
    // v0.27.6 a First suite: its walls around the seat (private suites with doors).
    if (s.cls === 'F') parts.push(`<rect class="sm-suite" x="${f1(fx + s.x - 3)}" y="${f1(yC + s.y - 3)}" width="${f1(s.w + 6)}" height="${f1(s.h + 8)}" rx="4"/>`);
    parts.push(`<rect class="sm-seat ${s.cls}${s.exit ? ' x' : ''}" x="${f1(fx + s.x)}" y="${f1(yC + s.y)}" width="${f1(s.w)}" height="${f1(s.h)}" rx="${s.cls === 'J' || s.cls === 'F' ? 4 : 3}"><title>${s.row}${s.letter}</title></rect>`);
    // The backrest (seats face the nose, up).
    const bh = Math.min(7, s.h * 0.28);
    parts.push(`<rect class="sm-back" x="${f1(fx + s.x + 1)}" y="${f1(yC + s.y + s.h - bh)}" width="${f1(s.w - 2)}" height="${f1(bh)}" rx="2"/>`);
  }
  for (const r of d.rows) parts.push(`<text class="sm-row${r.exit ? ' x' : ''}" x="${f1(x0 - 4)}" y="${f1(yC + r.y + 13)}">${r.n}</text>`);
  for (const dm of d.doors) {
    const y = yC + dm.y;
    const cls = dm.ow ? 'sm-ow' : 'sm-door';
    const a = dm.ow ? 7 : 10;
    parts.push(`<path class="${cls}" d="M${f1(x0 - 1)} ${f1(y - a)} L${f1(x0 - 1 - a * 1.2)} ${f1(y)} L${f1(x0 - 1)} ${f1(y + a)} Z"><title>${dm.ow ? 'Overwing exit' : `Door ${dm.label}L`}</title></path>`);
    parts.push(`<path class="${cls}" d="M${f1(x0 + W + 1)} ${f1(y - a)} L${f1(x0 + W + 1 + a * 1.2)} ${f1(y)} L${f1(x0 + W + 1)} ${f1(y + a)} Z"><title>${dm.ow ? 'Overwing exit' : `Door ${dm.label}R`}</title></path>`);
    if (!dm.ow) parts.push(`<text class="sm-door-t" x="${f1(x0 + W + 16)}" y="${f1(y + 4)}">${dm.label}</text>`);
  }
  return { svg: `<defs>${defs.join('')}</defs><g clip-path="url(#${clip})">${parts.join('')}</g><clipPath id="${clip}"><rect x="${f1(cx - vis - 26)}" y="0" width="${f1(2 * vis + 52)}" height="${f1(yT + 12)}"/></clipPath>`, w: vis * 2 + 52, h: yT + 10 };
}

const svgCache = new Map<SeatMap, string>();

/** The whole seat map as an SVG string (decks side by side, the main deck first); styled by CSS classes. */
export function seatMapSvg(m: SeatMap): string {
  const hit = svgCache.get(m);
  if (hit) return hit;
  let ox = 30;
  let h = 0;
  const parts: string[] = [];
  for (const [i, d] of m.decks.entries()) {
    const g = deckSvg(m.typeId, d, ox, i === 0);
    if (m.decks.length > 1) parts.push(`<text class="sm-deck" x="${f1(ox + g.w / 2)}" y="-6">${d.id === 'upper' ? 'Upper deck' : 'Main deck'}</text>`);
    parts.push(`<g>${g.svg}</g>`);
    ox += g.w + 50;
    h = Math.max(h, g.h);
  }
  const top = m.decks.length > 1 ? -22 : 0;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${top} ${f1(ox - 20)} ${f1(h - top)}" class="sm-svg" preserveAspectRatio="xMidYMin meet">${parts.join('')}</svg>`;
  if (svgCache.size > 60) svgCache.clear();
  svgCache.set(m, svg);
  return svg;
}
