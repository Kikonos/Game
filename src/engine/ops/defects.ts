// v0.30.8 deferred defects (MEL): a fault found after a flight that may be carried for a few days under the Minimum
// Equipment List. The aircraft keeps flying with a cost or a service limit until fixed on a night stop; on its due day
// it must be fixed where it stands (a rush job and a late departure). Rolls on a side stream: the game's draws stay.

import { flightsOf } from '../core/entities';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { chance, pick } from '../core/rng';
import { DAY, fmtDay } from '../core/time';
import type { ActionResult, Aircraft, Defect, DefectItem, Flight, GameState } from '../core/types';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { sideRng } from '../contracts/paintTerms';
import { engineersAt } from './maintenance';
import { fileReport, riskMult } from './safety';
import { DEFECTS } from './serviceTables';

export { DEFECTS, defectService } from './serviceTables';
export type { DefectDef } from './serviceTables';

export const CAT_DAYS: Record<'B' | 'C' | 'D', number> = { B: 3, C: 10, D: 120 };
export const DEFECT = {
  /** Per landing, times the safety risk multiplier. */
  perLanding: 0.005,
  maxOpen: 3,
  /** Ground time a night-stop fix needs. */
  fixGroundMin: 6 * 60,
  /** A fix away from our engineers (a contracted line station at a big airport). */
  awayMult: 1.3,
  /** On its due day, fixed where it stands: dearer, and the next leg waits. */
  rushMult: 2.5,
  rushDelayMin: 240,
};

/** Open defects of an aircraft. Pure. */
export const defectsOf = (ac: Aircraft): Defect[] => ac.defects ?? [];


/** Landing: a new defect may be written up (side stream, keyed by the flight). */
export function rollDefect(g: GameState, f: Flight, ac: Aircraft): Defect | null {
  if (f.kind === 'deadhead' || defectsOf(ac).length >= DEFECT.maxOpen) return null;
  const r = sideRng(g, `defect:${f.id}:${f.std}`);
  if (!chance(r, DEFECT.perLanding * riskMult(g))) return null;
  const open = new Set(defectsOf(ac).map((d) => d.item));
  const pool = (Object.keys(DEFECTS) as DefectItem[]).filter((k) => !open.has(k));
  if (!pool.length) return null;
  const item = pick(r, pool);
  const D = DEFECTS[item];
  const d: Defect = { id: `df-${f.id}-${item}`, item, cat: D.cat, found: g.now, due: g.now + CAT_DAYS[D.cat] * DAY, at: f.to };
  (ac.defects ??= []).push(d);
  pushMessage(g, { tone: 'info', cat: 'ops', title: `${ac.reg}: ${D.label}`, body: `Deferred under the MEL, due ${fmtDay(d.due)}. Fix it on a night stop.`, ref: { kind: 'aircraft', id: ac.id }, cue: null });
  return d;
}

/** Departure: what open defects cost this leg (ground power, extra fuel, brakes). */
export function defectDepCost(g: GameState, f: Flight, ac: Aircraft): number {
  if (f.kind === 'deadhead') return 0;
  const c = defectsOf(ac).reduce((s, d) => s + DEFECTS[d.item].perDep, 0);
  if (c) post(g, 'maintenance', -c);
  return c;
}

/** Where a defect can be fixed: our engineers, else a contracted line station at a big airport. Pure. */
export function fixStation(g: GameState, ac: Aircraft): { ok: boolean; mult: number } {
  if (engineersAt(g, ac.id, ac.at)) return { ok: true, mult: 1 };
  const a = AIRPORT_BY_CODE[ac.at];
  return a && a.size >= 4 ? { ok: true, mult: DEFECT.awayMult } : { ok: false, mult: 1 };
}

/** The ground time before the aircraft's next departure (Infinity with none). Pure. */
export function groundTime(g: GameState, ac: Aircraft): number {
  const fl = flightsOf(g, ac.id);
  if (fl.some((f) => f.status === 'enroute')) return 0;
  const next = fl.filter((f) => f.status === 'scheduled' && f.std >= g.now).sort((a, b) => a.std - b.std)[0];
  return next ? next.std + (next.delay ?? 0) - g.now : Infinity;
}

function fixNow(g: GameState, ac: Aircraft, d: Defect, mult: number, why: string): number {
  const cost = Math.round(DEFECTS[d.item].fix * mult);
  post(g, 'maintenance', -cost);
  const left = defectsOf(ac).filter((x) => x.id !== d.id);
  ac.defects = left.length ? left : undefined;
  pushMessage(g, { tone: 'good', cat: 'ops', title: `${ac.reg}: ${DEFECTS[d.item].label} fixed`, body: `${why} $${Math.round(cost / 100) / 10}K.`, ref: { kind: 'aircraft', id: ac.id }, cue: null });
  return cost;
}

/** The player books the fix for the next night stop (or unbooks it). */
export function bookDefectFix(g: GameState, aircraftId: string, defectId: string, on = true): ActionResult {
  const d = g.fleet[aircraftId]?.defects?.find((x) => x.id === defectId);
  if (!d) return { ok: false, error: 'Defect not found' };
  if (on) d.fixNext = true;
  else d.fixNext = undefined;
  return { ok: true, msg: on ? 'Fix booked for the next night stop' : 'Fix unbooked' };
}

/** Why the fix can't be done now (null: it can). Pure. */
export function fixNowWhy(g: GameState, ac: Aircraft): string | null {
  if (!fixStation(g, ac).ok) return `No engineers at ${ac.at}`;
  if (groundTime(g, ac) < DEFECT.fixGroundMin) return 'Needs 6 h on the ground';
  return null;
}

/** Fix now while on the ground long enough at a station (the player's button). */
export function fixDefectNow(g: GameState, aircraftId: string, defectId: string): ActionResult {
  const ac = g.fleet[aircraftId];
  const d = ac?.defects?.find((x) => x.id === defectId);
  if (!ac || !d) return { ok: false, error: 'Defect not found' };
  const why = fixNowWhy(g, ac);
  if (why) return { ok: false, error: why };
  fixNow(g, ac, d, fixStation(g, ac).mult, 'Fixed on the ground.');
  return { ok: true, msg: 'Fixed' };
}

/**
 * Hourly: a booked fix (or every fix, with the maintenance planner) is done once on the ground 6 h at a station; a
 * defect on its due day is fixed where the aircraft stands, dearer, and its next leg waits. Returns the fixes made.
 */
export function defectsHour(g: GameState, auto: (ac: Aircraft, d: Defect) => boolean, delay?: (f: Flight, std: number, why: string) => void): number {
  let n = 0;
  for (const ac of Object.values(g.fleet)) {
    if (!ac.defects?.length || ac.status === 'leasedOut') continue;
    for (const d of [...ac.defects]) {
      const ground = groundTime(g, ac);
      if (g.now >= d.due) {
        if (ground === 0) continue; // in the air: once it lands
        fixNow(g, ac, d, DEFECT.rushMult, `Due today: engineers flown to ${ac.at}.`);
        fileReport(g, 'defect', `${ac.reg}: ${DEFECTS[d.item].label} ran to its MEL limit`, { kind: 'aircraft', id: ac.id });
        const next = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled' && f.std >= g.now).sort((a, b) => a.std - b.std)[0];
        if (next && delay && next.std + (next.delay ?? 0) < g.now + DEFECT.rushDelayMin) delay(next, g.now + DEFECT.rushDelayMin, `${ac.reg}: MEL repair`);
        n++;
        continue;
      }
      if (!(d.fixNext || auto(ac, d)) || ground < DEFECT.fixGroundMin) continue;
      const st = fixStation(g, ac);
      if (!st.ok) continue;
      fixNow(g, ac, d, st.mult, d.fixNext ? 'Booked fix on the night stop.' : 'The maintenance planner fixed it on the night stop.');
      n++;
    }
  }
  return n;
}
