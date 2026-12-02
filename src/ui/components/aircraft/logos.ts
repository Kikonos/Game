// Livery logos, drawn in a 0–100 box, motion facing right (the nose), at most two tones, every mark a plain fill built
// from a few shape helpers (rounded to 0.1). v0.26: the editor's set is 24 original airline-style marks (birds and wings,
// swooshes, a globe, compass roses, stars and ribbons, a propeller and jets, mountains, waves and suns for leisure
// carriers, a roundel, a crown, laurel), none traced from a real airline mark; the tones are kept apart by gaps so each
// reads in one colour too. The v0.5.1–v0.25 shapes stay only as the client marks ('cm-' ids) that the real clients'
// liveries use to evoke a carrier by colour and layout (a shamrock, a maple leaf...).

import { createElement, type ReactElement } from 'react';
import { CLIENT_MARK_IDS, LEGACY_LOGOS, LOGO_IDS, LOGO_NAMES, type ClientMarkId, type LogoId } from '../../../data/livery';
import type { LiveryLogo } from '../../../engine/core/types';
import { FONT_STACK, textInkEm, textWidthEm } from './fontMetrics';

export interface LogoDef { id: LogoId | ClientMarkId; name: string; paths: { d: string; tone: 1 | 2 }[] }

type P = readonly [number, number];
const r1 = (n: number) => String(Math.round(n * 10) / 10);
const pt = (p: P) => `${r1(p[0])} ${r1(p[1])}`;
const TAU = Math.PI * 2;
const deg = (d: number) => (d * Math.PI) / 180;

/** Closed polygon. */
const poly = (pts: readonly P[]) => `M${pts.map(pt).join('L')}Z`;
/** Full circle (two arcs); `ccw` reverses the winding (cut-outs under nonzero fill). */
const circle = (cx: number, cy: number, r: number, ccw = false) => {
  const s = ccw ? 0 : 1;
  return `M${r1(cx - r)} ${r1(cy)}A${r1(r)} ${r1(r)} 0 1 ${s} ${r1(cx + r)} ${r1(cy)}A${r1(r)} ${r1(r)} 0 1 ${s} ${r1(cx - r)} ${r1(cy)}Z`;
};
/** Points of an ellipse (rotated `rot` degrees) from angle a0 to a1. */
const ell = (cx: number, cy: number, rx: number, ry: number, rot: number, a0 = 0, a1 = TAU, n = 40): P[] => {
  const c = Math.cos(deg(rot)), s = Math.sin(deg(rot));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n, x = rx * Math.cos(a), y = ry * Math.sin(a);
    out.push([cx + x * c - y * s, cy + x * s + y * c]);
  }
  return out;
};
/** Elliptic band of width w between angles a0..a1 (closed ring when the full turn). */
const ellBand = (cx: number, cy: number, rx: number, ry: number, w: number, rot: number, a0 = 0, a1 = TAU) => {
  const o = ell(cx, cy, rx + w / 2, ry + w / 2, rot, a0, a1), i = ell(cx, cy, rx - w / 2, ry - w / 2, rot, a0, a1).reverse();
  return a1 - a0 >= TAU - 1e-9 ? `${poly(o)}${poly(i)}` : poly([...o, ...i]);
};
/** Sample a curve. */
const curve = (f: (t: number) => P, n = 32): P[] => Array.from({ length: n + 1 }, (_, i) => f(i / n));
const quad = (a: P, c: P, b: P) => (t: number): P => {
  const u = 1 - t;
  return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
};
/** Stroke outline of a polyline with width w(t) (t = 0..1 along the points). */
const band = (pts: readonly P[], w: (t: number) => number) => {
  const n = pts.length, L: P[] = [], R: P[] = [];
  pts.forEach((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
    const h = w(i / (n - 1)) / 2, nx = -dy / d, ny = dx / d;
    L.push([p[0] + nx * h, p[1] + ny * h]);
    R.push([p[0] - nx * h, p[1] - ny * h]);
  });
  return poly([...L, ...R.reverse()]);
};
/** Kite from centre c pointing at angle a (deg, screen: 0 = right, 90 = down): length l, half-width w. */
const kite = (c: P, a: number, l: number, w: number) => {
  const dx = Math.cos(deg(a)), dy = Math.sin(deg(a));
  return poly([[c[0] + dx * l, c[1] + dy * l], [c[0] - dy * w, c[1] + dx * w], [c[0] - dx * w * 0.6, c[1] - dy * w * 0.6], [c[0] + dy * w, c[1] - dx * w]]);
};
/** Ray (trapezoid) at angle a from radius r0 to r1, base width w0 tapering to w1. */
const ray = (c: P, a: number, r0: number, r1v: number, w0: number, w1: number) => {
  const dx = Math.cos(deg(a)), dy = Math.sin(deg(a)), nx = -dy, ny = dx;
  const at = (r: number, w: number, k: number): P => [c[0] + dx * r + nx * w * k / 2, c[1] + dy * r + ny * w * k / 2];
  return poly([at(r0, w0, 1), at(r1v, w1, 1), at(r1v, w1, -1), at(r0, w0, -1)]);
};
const taper = (lo: number, hi: number) => (t: number) => lo + (hi - lo) * Math.sin(Math.PI * t);

const C: P = [50, 50];
type OldId = ClientMarkId extends `cm-${infer X}` ? X : never;

const OLD_DEFS: Record<OldId, LogoDef['paths']> = {
  // thick rising arc with tapered ends, a slimmer echo under it
  arc: [
    { d: band(curve(quad([6, 88], [22, 20], [94, 14])), taper(2, 18)), tone: 1 },
    { d: band(curve(quad([34, 94], [46, 48], [94, 36])), taper(2, 10)), tone: 2 },
  ],
  // three swept strokes, heavy at the root, sharp toward the nose
  swift: [
    { d: band(curve(quad([6, 34], [52, 40], [95, 14])), (t) => 16 * (1 - t) + 1), tone: 1 },
    { d: band(curve(quad([16, 58], [56, 60], [88, 34])), (t) => 14 * (1 - t) + 1), tone: 2 },
    { d: band(curve(quad([28, 82], [60, 80], [80, 54])), (t) => 12 * (1 - t) + 1), tone: 1 },
  ],
  // circle with two meridians (one ellipse) and the equator
  globe: [
    { d: ellBand(50, 50, 42, 42, 10, 0), tone: 1 },
    { d: ellBand(50, 50, 18, 42, 9, 0), tone: 2 },
    { d: poly([[9, 45.5], [91, 45.5], [91, 54.5], [9, 54.5]]), tone: 2 },
  ],
  // four-point star with long horizontal arms, small sparkle
  polaris: [
    { d: 'M97 52Q57 58 50 90Q43 58 3 52Q43 46 50 14Q57 46 97 52Z', tone: 1 },
    { d: 'M96 18Q86 20 84 31Q82 20 72 18Q82 16 84 5Q86 16 96 18Z', tone: 2 },
  ],
  // eight-point rose: short diagonal points in tone 2 under the long cardinal points
  compass: [
    ...[45, 135, 225, 315].map((a) => ({ d: kite(C, a, 34, 10), tone: 2 as const })),
    ...[0, 90, 180, 270].map((a) => ({ d: kite(C, a, 47, 12), tone: 1 as const })),
  ],
  // half disc on a bar with five short rays
  sunrise: [
    { d: 'M22 72A28 28 0 0 1 78 72Z', tone: 1 },
    ...[-162, -126, -90, -54, -18].map((a) => ({ d: ray([50, 72], a, 35, 49, 10, 9), tone: 1 as const })),
    { d: poly([[4, 76], [96, 76], [96, 87], [4, 87]]), tone: 2 },
  ],
  // two stacked sine strokes
  wave: [
    { d: band(curve((t) => [5 + 90 * t, 36 - 10 * Math.sin(t * TAU * 1.25)], 48), () => 12), tone: 1 },
    { d: band(curve((t) => [5 + 90 * t, 66 - 10 * Math.sin(t * TAU * 1.25)], 48), () => 10), tone: 2 },
  ],
  // two overlapping mountain triangles
  peaks: [
    { d: poly([[4, 86], [42, 14], [80, 86]]), tone: 1 },
    { d: poly([[40, 86], [69, 36], [97, 86]]), tone: 2 },
  ],
  // three nested forward chevrons
  chevrons: [0, 24, 48].map((x, i) => ({
    d: poly([[x + 3, 14], [x + 16, 14], [x + 47, 50], [x + 16, 86], [x + 3, 86], [x + 34, 50]]),
    tone: (i === 1 ? 2 : 1) as 1 | 2,
  })),
  // band folded twice: the back of the band shows in tone 2
  ribbon: [
    { d: poly([[4, 64], [38, 22], [38, 46], [4, 88]]), tone: 1 },
    { d: poly([[38, 22], [62, 54], [62, 78], [38, 46]]), tone: 2 },
    { d: poly([[62, 54], [96, 12], [96, 36], [62, 78]]), tone: 1 },
  ],
  // diamond split on its long diagonal
  kite: [
    { d: poly([[64, 4], [16, 54], [36, 96]]), tone: 1 },
    { d: poly([[64, 4], [36, 96], [86, 44]]), tone: 2 },
  ],
  // one quill with three cuts in the trailing vane, the quill end in tone 2
  feather: [
    { d: feather(), tone: 1 },
    { d: band([[8, 95], [27, 74]], () => 9), tone: 2 },
  ],
  // eight-ray burst, alternate rays long, around a dot
  spark: [
    ...[22.5, 112.5, 202.5, 292.5].map((a) => ({ d: ray(C, a, 22, 48, 15, 3), tone: 1 as const })),
    ...[67.5, 157.5, 247.5, 337.5].map((a) => ({ d: ray(C, a, 22, 37, 12, 3), tone: 1 as const })),
    { d: circle(50, 50, 10), tone: 2 },
  ],
  // three round leaves on a short curved stem
  trefoil: [
    { d: circle(50, 26, 19), tone: 1 },
    { d: circle(29, 56, 19), tone: 1 },
    { d: circle(71, 56, 19), tone: 1 },
    { d: band(curve(quad([50, 60], [54, 80], [66, 95])), () => 7), tone: 2 },
  ],
  // a ring with a short bar across its lower half
  ring: [
    { d: ellBand(50, 50, 40, 40, 9, 0), tone: 1 },
    { d: poly([[30, 58], [70, 58], [70, 66], [30, 66]]), tone: 2 },
  ],
  // five-point crown on a band, a dot on each point
  crown: [
    { d: poly([[12, 74], [8, 30], [30, 52], [50, 22], [70, 52], [92, 30], [88, 74]]), tone: 1 },
    { d: poly([[12, 80], [88, 80], [88, 91], [12, 91]]), tone: 1 },
    ...[[8, 26], [50, 17], [92, 26]].map(([x, y]) => ({ d: circle(x + (x < 50 ? 4 : x > 50 ? -4 : 0), y + 4, 5.5), tone: 2 as const })),
  ],
  // five-point star
  star: [
    { d: poly(Array.from({ length: 10 }, (_, i) => { const a = deg(-90 + i * 36), r = i % 2 ? 19 : 46; return [50 + r * Math.cos(a), 54 + r * Math.sin(a)] as P; })), tone: 1 },
  ],
  // pointed leaf with a mid-rib
  leaf: [
    { d: poly([...curve(quad([50, 6], [94, 46], [50, 94]), 24), ...curve(quad([50, 94], [6, 46], [50, 6]), 24).slice(1)]), tone: 1 },
    { d: band([[50, 22], [50, 96]], () => 4), tone: 2 },
  ],
  // lotus: three petals over a bowl
  lotus: [
    { d: poly([...curve(quad([50, 8], [76, 40], [50, 70]), 20), ...curve(quad([50, 70], [24, 40], [50, 8]), 20).slice(1)]), tone: 1 },
    { d: poly([...curve(quad([12, 30], [44, 44], [44, 72]), 20), ...curve(quad([44, 72], [16, 66], [12, 30]), 20).slice(1)]), tone: 1 },
    { d: poly([...curve(quad([88, 30], [56, 44], [56, 72]), 20), ...curve(quad([56, 72], [84, 66], [88, 30]), 20).slice(1)]), tone: 1 },
    { d: 'M10 76Q50 98 90 76L84 86Q50 100 16 86Z', tone: 2 },
  ],
  // palm: a trunk under five fronds
  palm: [
    ...[-160, -125, -90, -55, -20].map((a) => ({ d: band(curve(quad([50, 34], [50 + 26 * Math.cos(deg(a)), 34 + 26 * Math.sin(deg(a)) - 6], [50 + 44 * Math.cos(deg(a)), 30 + 40 * Math.sin(deg(a)) + 18]), 16), taper(2, 12)), tone: 1 as const })),
    { d: band(curve(quad([50, 36], [44, 66], [52, 96]), 16), () => 7), tone: 2 },
  ],
  // a smile under two dots
  smile: [
    { d: band(curve(quad([12, 52], [50, 104], [88, 52]), 32), taper(5, 13)), tone: 1 },
    { d: circle(32, 28, 8), tone: 2 },
    { d: circle(68, 28, 8), tone: 2 },
  ],
  // disc with eight short rays
  sun: [
    { d: circle(50, 50, 22), tone: 1 },
    ...[0, 45, 90, 135, 180, 225, 270, 315].map((a) => ({ d: ray(C, a, 29, 46, 9, 4), tone: 2 as const })),
  ],
  // triangle split in two tones
  prism: [
    { d: poly([[50, 6], [4, 90], [60, 90]]), tone: 1 },
    { d: poly([[50, 6], [60, 90], [96, 90]]), tone: 2 },
  ],
};

/** Leaf-shaped vane along base → tip with three V cuts in its lower edge. */
function feather(): string {
  const b: P = [22, 80], t: P = [92, 8];
  const dx = t[0] - b[0], dy = t[1] - b[1], len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len, nx = uy, ny = -ux;
  const at = (u: number, off: number): P => [b[0] + dx * u + nx * off, b[1] + dy * u + ny * off];
  const w = (u: number) => 24 * Math.sin(Math.PI * Math.min(1, u)) ** 0.75 * (1 - 0.35 * u);
  const upper = Array.from({ length: 25 }, (_, i) => at(i / 24, -w(i / 24)));
  const cuts = [0.32, 0.52, 0.72];
  const lower: P[] = [];
  for (let i = 50; i >= 0; i--) {
    const u = i / 50;
    if (cuts.some((c) => u < c && u > c - 0.07)) continue;
    lower.push(at(u, w(u) * 0.8));
    // V cut: in toward the shaft and back toward the base
    const c = cuts.find((k) => u >= k && u - 1 / 50 < k);
    if (c !== undefined) lower.push(at(c - 0.035, w(c) * 0.12), at(c - 0.07, w(c - 0.07) * 0.8));
  }
  return poly([...upper, ...lower]);
}

// ---------- v0.26 aviation marks ----------

/** Points moved: rotated `a` degrees about the origin, scaled by k, then offset to o. */
const xf = (pts: readonly P[], o: P, a = 0, k = 1): P[] => {
  const c = Math.cos(deg(a)), s = Math.sin(deg(a));
  return pts.map(([x, y]) => [o[0] + k * (x * c - y * s), o[1] + k * (x * s + y * c)]);
};
/** Mirror across x = 50. */
const mirror = (pts: readonly P[]): P[] => pts.map(([x, y]): P => [100 - x, y]).reverse();
/** Smooth curve through the points (Catmull-Rom, n samples per span). */
const spline = (pts: readonly P[], n = 8): P[] => {
  const out: P[] = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let j = 1; j <= n; j++) {
      const t = j / n, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
};
/** Crescent between two curves from a to b (bulging through c1 then back through c2). */
const crescent = (a: P, c1: P, b: P, c2: P, n = 28) => poly([...curve(quad(a, c1, b), n), ...curve(quad(b, c2, a), n).slice(1, -1)]);
/** The part of a disc between heights y0 and y1 (y0 < y1). */
const discSlice = (cx: number, cy: number, r: number, y0: number, y1: number) => {
  const a0 = Math.asin(clampN((y0 - cy) / r)), a1 = Math.asin(clampN((y1 - cy) / r));
  const right = ell(cx, cy, r, r, 0, a0, a1, 16), left = ell(cx, cy, r, r, 0, Math.PI - a1, Math.PI - a0, 16);
  return poly([...right, ...left]);
};
const clampN = (v: number) => Math.max(-1, Math.min(1, v));
/** n-point star: outer radius R, inner r, first point at angle a0 (deg). */
const starPts = (c: P, R: number, r: number, n = 5, a0 = -90): P[] =>
  Array.from({ length: n * 2 }, (_, i) => { const a = deg(a0 + (i * 180) / n), d = i % 2 ? r : R; return [c[0] + d * Math.cos(a), c[1] + d * Math.sin(a)] as P; });
/** An airliner seen from above, nose along +x, about 92 long: fuselage, swept wings, tailplane. */
const PLANE_TOP: P[] = [
  [46, 0], [43, -3], [36, -5], [8, -5], [-8, -40], [-15, -40], [-6, -5], [-30, -5], [-38, -17], [-43, -17], [-40, -4], [-46, -2],
  [-46, 2], [-40, 4], [-43, 17], [-38, 17], [-30, 5], [-6, 5], [-15, 40], [-8, 40], [8, 5], [36, 5], [43, 3],
];
/** A delta-wing dart along +x: tip, swept trailing corners, a notch at the back. */
const dartPts = (l: number, w: number, notch: number): P[] => [[l / 2, 0], [-l / 2, -w], [-l / 2 + notch, 0], [-l / 2, w]];

/** Leaf points (lens) centred at c along angle a: length l, width w. */
const leafPts = (c: P, a: number, l: number, w: number): P[] => xf([...curve(quad([-l / 2, 0], [0, -w], [l / 2, 0]), 10), ...curve(quad([l / 2, 0], [0, w], [-l / 2, 0]), 10).slice(1, -1)], c, a);
/** One laurel branch rising round the left side (mirrored for the right): a stem with paired leaves. */
function laurelSide(flip: boolean): LogoDef['paths'] {
  const m = (pts: P[]) => (flip ? mirror(pts) : pts);
  const stem = curve((t) => { const a = deg(100 + 140 * t); return [50 + 37 * Math.cos(a), 52 + 37 * Math.sin(a)] as P; }, 24);
  const out: LogoDef['paths'] = [{ d: band(m(stem), (t) => (flip ? 1.8 + 1.6 * t : 3.4 - 1.6 * t)), tone: 1 }];
  for (let i = 3; i <= 23; i += 4) {
    const p = stem[i], o = stem[i - 1], q = stem[i + 1], a = (Math.atan2(q[1] - o[1], q[0] - o[0]) * 180) / Math.PI;
    for (const s of [-1, 1]) {
      const b = a + s * 40;
      out.push({ d: poly(m(leafPts([p[0] + 7 * Math.cos(deg(b)), p[1] + 7 * Math.sin(deg(b))], b, 14, 4.4))), tone: 1 });
    }
  }
  const e = stem[24], f = stem[23], a = (Math.atan2(e[1] - f[1], e[0] - f[0]) * 180) / Math.PI;
  out.push({ d: poly(m(leafPts([e[0] + 6 * Math.cos(deg(a)), e[1] + 6 * Math.sin(deg(a))], a, 13, 4.2))), tone: 1 });
  return out;
}
/** The arrowhead at the end of the meridian's flight path, along its last stretch. */
function orbitArrow(): string {
  const e = ell(50, 46, 46, 15, -24, deg(200), deg(352), 40), p = e[e.length - 1], q = e[e.length - 3];
  return poly(xf([[-4, -7.5], [9, 0], [-4, 7.5], [-1, 0]], p, (Math.atan2(p[1] - q[1], p[0] - q[0]) * 180) / Math.PI));
}

const NEW_DEFS: Record<LogoId, LogoDef['paths']> = {
  // two blades sweeping up toward the nose, the lower one shorter
  swoosh: [
    { d: crescent([4, 74], [44, 84], [97, 10], [46, 60]), tone: 1 },
    { d: crescent([20, 94], [64, 98], [97, 34], [62, 80]), tone: 2 },
  ],
  // three speed lines, thin at the back and full at the front, rising at the nose
  jetstream: [
    { d: band(curve(quad([4, 30], [58, 32], [96, 12]), 24), (t) => 2 + 12 * t), tone: 1 },
    { d: band(curve(quad([14, 54], [62, 56], [96, 36]), 24), (t) => 2 + 12 * t), tone: 2 },
    { d: band(curve(quad([24, 78], [66, 80], [96, 60]), 24), (t) => 2 + 12 * t), tone: 1 },
  ],
  // a globe (rim, one meridian, the equator) circled by a flight path that ends in an arrowhead
  meridian: [
    { d: ellBand(46, 54, 34, 34, 7, 0), tone: 1 },
    { d: ellBand(46, 54, 13, 34, 6, 0), tone: 1 },
    { d: poly([[12, 51], [80, 51], [80, 57], [12, 57]]), tone: 1 },
    { d: ellBand(50, 46, 46, 15, 5, -24, deg(200), deg(352)), tone: 2 },
    { d: orbitArrow(), tone: 2 },
  ],
  // a four-point star, the north point longest, with a small sparkle beside it (v0.26 review: no ring through the
  // points, which read as a rifle sight on the Chevron tail; the old Polaris mark maps here)
  northstar: [
    { d: 'M50 2Q55 47 92 56Q55 63 50 98Q45 63 8 56Q45 47 50 2Z', tone: 1 },
    { d: 'M94 20Q84 22 82 33Q80 22 70 20Q80 18 82 7Q84 18 94 20Z', tone: 2 },
  ],
  // eight-point compass rose, every point split down its spine in the two tones
  windrose: [
    ...[0, 45, 90, 135, 180, 225, 270, 315].flatMap((a) => {
      const l = a % 90 ? 30 : 48, w = a % 90 ? 8 : 11;
      const tip = xf([[l, 0]], C, a)[0], s1 = xf([[0, -w]], C, a)[0], s2 = xf([[0, w]], C, a)[0];
      return [{ d: poly([C, tip, s1]), tone: 1 as const }, { d: poly([C, s2, tip]), tone: 2 as const }];
    }),
    { d: ellBand(50, 50, 22, 22, 3.5, 0), tone: 1 },
  ],
  // a setting sun cut by widening bands, on the horizon
  horizon: [
    { d: discSlice(50, 58, 40, 18, 52), tone: 1 },
    { d: discSlice(50, 58, 40, 56, 64), tone: 1 },
    { d: discSlice(50, 58, 40, 68.5, 73.5), tone: 1 },
    { d: discSlice(50, 58, 40, 78, 81), tone: 1 },
    { d: poly([[4, 86], [96, 86], [96, 93], [4, 93]]), tone: 2 },
  ],
  // a breaking wave curling forward, a swell line under it
  surf: [
    { d: band(spline([[4, 80], [30, 74], [50, 58], [60, 36], [72, 20], [86, 18], [94, 28], [92, 40], [82, 44], [76, 36]], 8), (t) => 3 + 15 * Math.sin(Math.PI * Math.min(1, t * 1.3)) * (1 - t * 0.6)), tone: 1 },
    { d: band(curve((t) => [4 + 92 * t, 92 - 4 * Math.sin(t * TAU * 1.5)], 40), () => 5), tone: 2 },
  ],
  // a mountain with a snow cap (a gap between them), a lower peak behind
  summit: [
    { d: poly([[52, 92], [74, 46], [97, 92]]), tone: 2 },
    { d: poly([[3, 92], [27, 48], [34, 54], [41, 44], [48, 52], [55, 46], [72, 92]]), tone: 1 },
    { d: poly([[30, 42], [41, 10], [52, 40], [48, 46], [41, 38], [35, 47]]), tone: 1 },
  ],
  // three delta jets in a V
  formation: [
    { d: poly(xf(dartPts(42, 21, 9), [74, 50])), tone: 1 },
    { d: poly(xf(dartPts(30, 15, 7), [40, 20])), tone: 2 },
    { d: poly(xf(dartPts(30, 15, 7), [40, 80])), tone: 2 },
  ],
  // a windsock streaming aft from its mast and drooping a little: five bands, the tones apart by thin gaps
  windsock: [
    { d: poly([[88, 4], [93, 4], [93, 97], [88, 97]]), tone: 1 },
    ...[0, 1, 2, 3, 4].map((i) => {
      const x0 = 86 - i * 16, x1 = x0 - 14.4;
      const mid = (x: number) => 26 + ((86 - x) / 80) ** 1.6 * 22, h = (x: number) => 8 + ((x - 6) / 80) * 13;
      return { d: poly([[x0, mid(x0) - h(x0)], [x0, mid(x0) + h(x0)], [x1, mid(x1) + h(x1)], [x1, mid(x1) - h(x1)]]), tone: (i % 2 ? 2 : 1) as 1 | 2 };
    }),
  ],
  // a delta arrowhead climbing toward the nose, split down its spine
  dart: [
    { d: poly(xf([[46, 0], [-40, -36], [-22, 0]], [56, 40], -32, 0.9)), tone: 1 },
    { d: poly(xf([[46, 0], [-22, 0], [-40, 36]], [56, 40], -32, 0.9)), tone: 2 },
  ],
  // aviator's wings: four feathers a side round a roundel, a point under it
  wings: [
    { d: circle(50, 44, 12), tone: 2 },
    ...[0, 1, 2, 3].flatMap((i) => {
      const y = 38 + i * 8, l = 36 - i * 8, pts = curve(quad([63, y], [63 + l * 0.6, y + 1], [63 + l, y - 9 + i * 2]), 16);
      return [false, true].map((m) => ({ d: band(m ? mirror(pts) : pts, (t) => (m ? 2.5 + 4 * t : 6.5 - 4 * t)), tone: 1 as const }));
    }),
    { d: poly([[44, 60], [56, 60], [50, 74]]), tone: 1 },
  ],
  // an airliner from above climbing toward the nose, the climb line under it
  jet: [
    { d: poly(xf(PLANE_TOP, [60, 40], -38, 0.78)), tone: 1 },
    { d: band(curve(quad([4, 96], [36, 92], [58, 70]), 20), (t) => 1.5 + 6 * t), tone: 2 },
  ],
  // a swept fin, the upper rear in the second tone past a curved gap
  tailfin: [
    { d: poly([[34, 94], [97, 94], [68, 44], ...curve(quad([68, 44], [44, 52], [26, 78]), 12).slice(1)]), tone: 1 },
    { d: poly([[64, 37], [44, 4], [12, 4], [23, 66], ...curve(quad([23, 66], [42, 44], [64, 37]), 12).slice(1)]), tone: 2 },
  ],
  // three-blade propeller round a spinner (a gap between)
  propeller: [
    ...[-90, 30, 150].map((a) => ({ d: poly(xf([[13, 0], ...curve(quad([13, 0], [26, -15], [46, -6]), 12), ...curve(quad([46, -6], [48, 2], [44, 5]), 6).slice(1), ...curve(quad([44, 5], [26, 8], [13, 0]), 12).slice(1, -1)], [50, 59], a)), tone: 1 as const })),
    { d: circle(50, 59, 9.5), tone: 2 },
  ],
  // concentric roundel: ring, thin ring, centre disc
  roundel: [
    { d: ellBand(50, 50, 41, 41, 10, 0), tone: 1 },
    { d: ellBand(50, 50, 26, 26, 5, 0), tone: 2 },
    { d: circle(50, 50, 14), tone: 1 },
  ],
  // a crown on spread wings
  coronet: [
    { d: poly([[32, 60], [28, 26], [40, 40], [50, 18], [60, 40], [72, 26], [68, 60]]), tone: 1 },
    { d: poly([[32, 64], [68, 64], [68, 72], [32, 72]]), tone: 1 },
    ...[[28, 21], [50, 13], [72, 21]].map(([x, y]) => ({ d: circle(x, y, 4.5), tone: 2 as const })),
    ...[0, 1, 2].flatMap((i) => {
      const pts = curve(quad([70, 64 + i * 6], [86, 64 + i * 6], [97 - i * 7, 38 + i * 11]), 12);
      return [{ d: band(pts, (t) => 5.5 - 3.5 * t), tone: 2 as const }, { d: band(pts.map(([x, y]) => [100 - x, y] as P), (t) => 5.5 - 3.5 * t), tone: 2 as const }];
    }),
  ],
  // a star at the front trailing two ribbons
  starband: [
    { d: poly(starPts([68, 32], 29, 12)), tone: 1 },
    { d: crescent([4, 82], [34, 86], [52, 50], [34, 70]), tone: 2 },
    { d: crescent([14, 96], [50, 98], [64, 64], [46, 86]), tone: 2 },
  ],
  // laurel branches round a small star
  laurel: [...laurelSide(false), ...laurelSide(true), { d: poly(starPts([50, 47], 14, 5.8)), tone: 2 }],
  // a crane in flight: neck out to the nose, legs trailing, wings raised
  crane: [
    { d: poly(spline([[66, 6], [58, 22], [54, 40], [56, 52], [44, 54], [40, 40], [50, 22], [66, 6]], 6)), tone: 2 },
    { d: poly(spline([[22, 10], [34, 26], [46, 44], [50, 54], [36, 56], [30, 42], [24, 26], [22, 10]], 6)), tone: 1 },
    { d: poly(ell(48, 58, 17, 6.5, -6)), tone: 1 },
    { d: band(curve(quad([62, 56], [74, 50], [88, 50]), 12), (t) => 5 - 2 * t), tone: 1 },
    { d: poly([[86, 46.5], [98, 50], [86, 53.5]]), tone: 1 },
    { d: band([[34, 60], [4, 70]], () => 2.6), tone: 1 },
    { d: band([[34, 62], [6, 76]], () => 2.6), tone: 1 },
  ],
  // the sun over two waves
  sunwave: [
    { d: circle(50, 34, 26), tone: 1 },
    { d: band(curve((t) => [6 + 88 * t, 70 - 5 * Math.sin(t * TAU * 1.5)], 40), () => 7), tone: 2 },
    { d: band(curve((t) => [6 + 88 * t, 86 - 5 * Math.sin(t * TAU * 1.5)], 40), () => 7), tone: 2 },
  ],
  // a gull gliding, a smaller one behind
  gull: [
    { d: band(spline([[4, 44], [22, 30], [42, 32], [54, 46], [66, 26], [82, 20], [97, 30]], 8), (t) => 2 + 9 * Math.sin(Math.PI * t) ** 0.6), tone: 1 },
    { d: band(spline([[10, 78], [20, 70], [30, 72], [36, 80], [44, 68], [54, 64], [62, 70]], 8), (t) => 1.5 + 5.5 * Math.sin(Math.PI * t) ** 0.6), tone: 2 },
  ],
  // a disc and sixteen rays, alternate rays long
  sunburst: [
    { d: circle(50, 50, 20), tone: 1 },
    ...Array.from({ length: 16 }, (_, i) => ({ d: ray(C, i * 22.5, 25, i % 2 ? 38 : 48, 7, 1.5), tone: 2 as const })),
  ],
  // a dashed great-circle route from a dot to an airliner
  route: [
    { d: circle(12, 84, 8), tone: 2 },
    ...[0.12, 0.3, 0.48].map((t0) => ({ d: band(curve((t) => quad([12, 84], [30, 24], [74, 26])(t0 + t * 0.12), 8), () => 6.5), tone: 2 as const })),
    { d: poly(xf(PLANE_TOP, [77, 27], 3, 0.48)), tone: 1 },
  ],
};

/** Every mark by id: the editor's aviation set (LOGO_IDS) and the client marks (CLIENT_MARK_IDS, the old shapes). */
export const LOGOS = Object.fromEntries([
  ...LOGO_IDS.map((id) => [id, { id, name: LOGO_NAMES[id], paths: NEW_DEFS[id] }]),
  ...CLIENT_MARK_IDS.map((id) => { const old = id.slice(3) as OldId; return [id, { id, name: old[0].toUpperCase() + old.slice(1), paths: OLD_DEFS[old] }]; }),
]) as Record<LogoId | ClientMarkId, LogoDef>;

/** The mark to draw for a logo id: an old id (a save not yet loaded through normaliseLivery) its new counterpart. */
export const logoDef = (id: string): LogoDef => LOGOS[id as LogoId] ?? LOGOS[LEGACY_LOGOS[id] ?? 'swoosh'] ?? LOGOS.swoosh;

// ---------- colour ----------

function lumOf(c: string): number {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return 0.5;
  const h = m[1].length === 3 ? m[1].replace(/./g, (d) => d + d) : m[1];
  const n = parseInt(h, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Ink or white, whichever reads on `bg`. */
export const onColor = (bg: string) => (lumOf(bg) > 0.42 ? '#16213a' : '#ffffff');

// ---------- elements ----------

/** Roundel with 1–3 letters fitted inside (0–100 box). */
export function Monogram({ text, color, color2 }: { text: string; color: string; color2?: string }): ReactElement {
  const t = (text || '?').trim().toUpperCase().slice(0, 3) || '?';
  const wEm = textWidthEm(t, 700, 0), ink = textInkEm(t), hEm = ink.asc + ink.desc;
  const fs = Math.min(52 / hEm, 70 / wEm);
  const fill = color2 && color2.toLowerCase() !== color.toLowerCase() ? color2 : onColor(color);
  return createElement('g', null,
    createElement('circle', { cx: 50, cy: 50, r: 48, fill: color }),
    createElement('text', {
      x: 50, y: 50 + ((ink.asc - ink.desc) / 2) * fs, fontSize: Math.round(fs * 10) / 10, fill, textAnchor: 'middle',
      style: { fontFamily: FONT_STACK, fontWeight: 700 },
    }, t),
  );
}

/** A livery logo's marks in its 0–100 box (no transform). */
export function LogoGlyph({ logo }: { logo: LiveryLogo }): ReactElement {
  if (logo.id === 'mono') return createElement(Monogram, { text: logo.text ?? '', color: logo.color, color2: logo.color2 });
  const def = logoDef(logo.id);
  return createElement('g', null, def.paths.map((p, i) => createElement('path', { key: i, d: p.d, fill: p.tone === 2 ? logo.color2 ?? logo.color : logo.color })));
}
