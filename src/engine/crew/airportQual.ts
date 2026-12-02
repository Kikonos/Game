// v0.26 Category C aerodromes (data/catC.ts): a captain flies into or out of one only once qualified for it (EASA
// AMC1 ORO.FC.105(c): a briefing and a simulator session). The roster's legality check reads it (check.ts), the
// offer shows it, training qualifies a captain (hr.ts trainCrew 'airport'); older saves give it to the captains who
// already flew there or are rostered there.

import { CAT_C, isCatC } from '../../data/catC';
import { AIRPORT_BY_CODE } from '../../data/airports';
import type { CrewMember, Duty, GameState, SchedulePattern } from '../core/types';
import { typeOf } from '../core/perf';

/** Whether this crew member's seat needs the qualification (the commander: captains). */
export const needsAirportQual = (c: Pick<CrewMember, 'role'>): boolean => c.role === 'CPT';

export const airportQualified = (c: Pick<CrewMember, 'airports'>, code: string): boolean => !!c.airports?.includes(code);

/** The Category C airports these duties fly into or out of (flown legs and positioning legs we fly). */
export function catCOfDuties(g: GameState, duties: readonly Duty[]): string[] {
  const out: string[] = [];
  for (const d of duties) for (const id of d.flightIds) {
    const f = g.flights[id];
    if (!f) continue;
    if (isCatC(f.from) && !out.includes(f.from)) out.push(f.from);
    if (isCatC(f.to) && !out.includes(f.to)) out.push(f.to);
  }
  return out;
}

/** The Category C airports a job's pattern touches. Pure. */
export function catCOfPattern(p: SchedulePattern): string[] {
  const codes = p.kind === 'base' ? [p.base, ...p.dests] : p.legs.flatMap((l) => [l.from, l.to]);
  return [...new Set(codes.filter(isCatC))];
}

export const catCCity = (code: string): string => AIRPORT_BY_CODE[code]?.city ?? code;
export const catCWhy = (code: string): string => CAT_C[code] ?? '';

/** Captains qualified for this airport (not on notice). */
export function qualifiedCaptains(g: GameState, code: string, family?: string): CrewMember[] {
  return Object.values(g.crew).filter((c) => c.role === 'CPT' && !c.notice && airportQualified(c, code) && (!family || c.ratings.includes(family as never)));
}

export function grantAirport(c: CrewMember, code: string): void {
  if (!airportQualified(c, code)) c.airports = [...(c.airports ?? []), code];
}

/**
 * Load, once (an older save): pilots who flew into or out of a Category C airport (their flown record, the flights
 * still kept, the jobs there done or under way), and captains rostered there now, hold its qualification (they were
 * briefed when it was not a rule).
 */
export function seedAirportQuals(g: GameState): void {
  const v = (g.stats.v026 ??= {});
  if (v.catC) return;
  v.catC = true;
  for (const c of Object.values(g.crew)) {
    if (c.role !== 'CPT' && c.role !== 'FO') continue;
    for (const fd of c.flown ?? []) for (const l of fd.legs) {
      if (l[5] === 'deadhead' || fd.pax) continue;
      if (isCatC(l[1])) grantAirport(c, l[1]);
      if (isCatC(l[2])) grantAirport(c, l[2]);
    }
  }
  // v0.26 review (REVIEW-ui 7, Chevron: AMS–FNC flown ~6 months ago and NTE base work to FNC, yet none of 33 captains
  // held Funchal): a job into one, done or under way, briefed the pilots rated on its type who were with us then.
  for (const k of Object.values(g.contracts)) {
    if (k.status !== 'completed' && k.status !== 'active') continue;
    const codes = catCOfPattern(k.pattern);
    if (!codes.length) continue;
    const fams = new Set(k.aircraftIds.map((id) => g.fleet[id]).filter((a) => !!a).map((a) => typeOf(a.typeId).family));
    for (const c of Object.values(g.crew)) {
      if ((c.role !== 'CPT' && c.role !== 'FO') || c.hired > k.end || !c.ratings.some((r) => fams.has(r))) continue;
      for (const code of codes) grantAirport(c, code);
    }
  }
  for (const f of Object.values(g.flights)) {
    if (!isCatC(f.from) && !isCatC(f.to)) continue;
    for (const id of f.crewIds ?? []) {
      const c = g.crew[id];
      if (!c || (c.role !== 'CPT' && c.role !== 'FO')) continue;
      if (isCatC(f.from)) grantAirport(c, f.from);
      if (isCatC(f.to)) grantAirport(c, f.to);
    }
  }
}
