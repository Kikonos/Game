// v0.27.1 the route edit sheet is the only place a route is changed (the route page's own controls are gone): a new
// series is added from the sheet, a winding-down or suspended route keeps its fares, marketing, overbooking and
// tankering there (its timetable fixed), and the monthly week and the start date go through the sheet.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { createGame } from '../newGame';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import {
  applyRouteEdit, devLaunchRoute, editBlock, editChanges, editDraft, forecastRouteEdit, newSeriesDraft, quoteRouteEdit, routeEditOpen, routeEditable, routeSalesOnly,
  suspendRoute, windDownRoute,
} from '.';

const newGame = (seed = 3) => createGame({ name: 'Atlântica Wings', code: 'AW', livery: { primary: '#0b1f4d', secondary: '#f5c451', tail: 'sweep' }, base: 'LIS', seed });
const biggest = (g: GameState) => Object.values(g.fleet).sort((a, b) => b.cabin.total - a.cabin.total)[0];
const run = (g: GameState, days: number) => {
  const end = g.now + days * DAY;
  while (g.now < end) advanceTo(g, Math.min(end, g.now + DAY), new Set());
};
let cached: string | null = null;
function setup(): { g: GameState; id: string } {
  if (!cached) {
    const g = newGame(21);
    devLaunchRoute(g, 'LIS-OXB', biggest(g).id);
    run(g, 75);
    cached = serialize(g);
  }
  const g = deserialize(cached);
  return { g, id: Object.keys(g.network!.routes)[0] };
}

describe('v0.27.1 the edit sheet is the only way to change a route', () => {
  it('adds a new series from the sheet: listed, quoted, forecast, and filed on confirm', () => {
    const { g, id } = setup();
    const r = g.network!.routes[id];
    const n0 = r.series.length;
    const d = editDraft(g, id)!;
    const ns = newSeriesDraft(g, id)!;
    expect(ns.id).toBe('');
    expect(ns.from).toBeGreaterThan(g.now);
    const draft = { ...d, series: [...d.series, ns] };
    expect(editBlock(g, id, draft)).toBeNull();
    const ch = editChanges(g, id, draft);
    expect(ch.map((c) => c.label)).toContain('New series');
    expect(forecastRouteEdit(g, id, draft)).not.toBeNull();
    const before = JSON.stringify(JSON.parse(serialize(g)).state);
    const q = quoteRouteEdit(g, id, draft);
    expect(q.ok).toBe(true);
    expect(JSON.stringify(JSON.parse(serialize(g)).state)).toBe(before);
    expect(applyRouteEdit(g, id, draft)).toBeNull();
    expect(r.series.length).toBe(n0 + 1);
    const added = r.series[n0];
    expect(added.id).not.toBe('');
    expect(r.rotations.some((x) => x.seriesId === added.id)).toBe(true);
  });

  it('a new series ahead of the route own ones, or one starting in the past, is refused', () => {
    const { g, id } = setup();
    const d = editDraft(g, id)!;
    const ns = newSeriesDraft(g, id)!;
    expect(editBlock(g, id, { ...d, series: [ns, ...d.series] })).toMatch(/changed meanwhile/);
    expect(editBlock(g, id, { ...d, series: [...d.series, { ...ns, from: g.now - 5 * DAY }] })).toMatch(/future/);
  });

  it('the start date and the monthly week are changes the sheet applies', () => {
    const { g, id } = setup();
    const d = editDraft(g, id)!;
    const s = d.series[0];
    const later = { ...d, series: [{ ...s, monthly: { nth: 2, weekday: 3 }, days: 1 << 3 }] };
    expect(editBlock(g, id, later)).toBeNull();
    expect(applyRouteEdit(g, id, later)).toBeNull();
    expect(g.network!.routes[id].series[0].monthly).toEqual({ nth: 2, weekday: 3 });
  });

  it('a winding-down route: sales and costs change in the sheet, the timetable does not', () => {
    const { g, id } = setup();
    expect(windDownRoute(g, id)).toBeNull();
    const r = g.network!.routes[id];
    expect(routeEditable(r)).toBe(false);
    expect(routeSalesOnly(r)).toBe(true);
    expect(routeEditOpen(r)).toBe(true);
    const d = editDraft(g, id)!;
    expect(d).not.toBeNull();
    const fares = { ...d, fares: 'low' as const, tanker: !d.tanker };
    expect(editBlock(g, id, fares)).toBeNull();
    const tt = { ...d, series: [{ ...d.series[0], out: d.series[0].out + 60 }] };
    expect(editBlock(g, id, tt)).toMatch(/winding down/);
    expect(editBlock(g, id, { ...d, series: [...d.series, newSeriesDraft(g, id)!] })).toMatch(/winding down/);
    expect(applyRouteEdit(g, id, fares)).toBeNull();
    expect(r.fares.level).toBe('low');
    expect(!!r.tanker).toBe(!d.tanker);
  });

  it('a suspended route: the same, sales and costs only', () => {
    const { g, id } = setup();
    expect(suspendRoute(g, id, true)).toBeNull();
    const r = g.network!.routes[id];
    expect(r.status).toBe('suspended');
    expect(routeSalesOnly(r)).toBe(true);
    const d = editDraft(g, id)!;
    expect(editBlock(g, id, { ...d, marketing: 'high' })).toBeNull();
    expect(editBlock(g, id, { ...d, series: [{ ...d.series[0], out: d.series[0].out + 60 }] })).toMatch(/suspended/);
    expect(applyRouteEdit(g, id, { ...d, marketing: 'high' })).toBeNull();
    expect(r.marketing).toBe('high');
  });
});
