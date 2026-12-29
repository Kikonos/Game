// v0.30.9 an offer's routes at a glance: a static Mercator fitted to its airports, the land, a great-circle arc per
// city pair and a dot per airport (a ring on the base or first departure). Built once per offer (memo).

import { geoMercator, geoPath } from 'd3-geo';
import { useMemo } from 'react';
import { AIRPORT_BY_CODE } from '../../data/airports';
import type { SchedulePattern } from '../../engine/core/types';
import { landPathFor } from './mapData';

const FS = 10.5;

/** The city pairs of a pattern (each pair once, in first-flown order) and the airport the job starts from. Pure. */
export function routePairs(p: SchedulePattern): { home: string; pairs: [string, string][] } {
  if (p.kind === 'base') return { home: p.base, pairs: p.dests.map((d) => [p.base, d] as [string, string]) };
  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const l of [...p.legs].sort((a, b) => a.dep - b.dep)) {
    const k = [l.from, l.to].sort().join('-');
    if (seen.has(k) || l.from === l.to) continue;
    seen.add(k);
    pairs.push([l.from, l.to]);
  }
  return { home: [...p.legs].sort((a, b) => a.dep - b.dep)[0]?.from ?? '', pairs };
}

export function RouteMap({ pattern, width = 420 }: { pattern: SchedulePattern; width?: number }) {
  const height = Math.round(width * 0.42);
  const key = JSON.stringify(pattern.kind === 'base' ? [pattern.base, pattern.dests] : pattern.legs.map((l) => [l.from, l.to]));
  const b = useMemo(() => {
    const { home, pairs } = routePairs(pattern);
    const codes = [...new Set([home, ...pairs.flat()])].filter((c) => AIRPORT_BY_CODE[c]);
    if (!codes.length) return null;
    const pts = codes.map((c) => [AIRPORT_BY_CODE[c].lon, AIRPORT_BY_CODE[c].lat] as [number, number]);
    // A lone airport or a close pair still gets a few degrees around it.
    const lons = pts.map((p) => p[0]);
    const lats = pts.map((p) => p[1]);
    const pad = Math.max(2, (Math.max(...lons) - Math.min(...lons) + Math.max(...lats) - Math.min(...lats)) * 0.12);
    const box: GeoJSON.MultiPoint = { type: 'MultiPoint', coordinates: [[Math.min(...lons) - pad, Math.min(...lats) - pad], [Math.max(...lons) + pad, Math.max(...lats) + pad]] };
    const proj = geoMercator().fitExtent([[14, 14], [width - 14, height - 14]], box).precision(0.5);
    const path = geoPath(proj);
    const arcs = pairs.flatMap(([a, z]) => {
      const A = AIRPORT_BY_CODE[a];
      const Z = AIRPORT_BY_CODE[z];
      return A && Z ? [path({ type: 'LineString', coordinates: [[A.lon, A.lat], [Z.lon, Z.lat]] }) ?? ''] : [];
    });
    const aps = codes.flatMap((code) => {
      const a = AIRPORT_BY_CODE[code];
      const p = proj([a.lon, a.lat]);
      return p ? [{ code, x: p[0], y: p[1], home: code === home }] : [];
    });
    return { land: landPathFor(proj), arcs, aps };
  }, [key, width]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!b) return null;
  return (
    <svg className="minimap routemap" width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Routes: ${b.aps.map((a) => a.code).join(', ')}`}>
      <rect className="mm-sea" width={width} height={height} rx={10} />
      <path className="mm-land" d={b.land} />
      {b.arcs.map((d, i) => <path key={i} className="mm-leg rm-leg" d={d} />)}
      {b.aps.map((a) => (
        <g key={a.code} transform={`translate(${a.x.toFixed(1)} ${a.y.toFixed(1)})`} className={`mm-ap${a.home ? ' dep' : ''}`}>
          {a.home && <circle className="mm-ring" r={7} />}
          <circle className="mm-dot" r={3.5} />
          <text className="mm-code" x={a.x > width - 40 ? -30 : 7} y={a.y > height - 16 ? -6 : FS + 1} fontSize={FS}>{a.code}</text>
        </g>
      ))}
    </svg>
  );
}
