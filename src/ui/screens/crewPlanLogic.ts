// v0.14 crew sets in plain words (Crew › People strip, Planning cards, the crew card): one sentence per fleet, a dual-rated
// person's home fleet, and the three lines behind a card's "i". Pure.

import type { RatingFamily } from '../../data/acmiTypes';
import type { Role } from '../../engine/core/types';
import { HOME_FLOOR, UTIL_TYPICAL, type FamilyPlan } from '../../engine/crew';

const SHORT: Record<RatingFamily, string> = {
  A320: 'A320', B737: '737', 'B757/767': '757/767', 'A330/340': 'A330', B777: '777', B787: '787', A350: 'A350', A380: 'A380', B747: '747',
};

/** A fleet's short name as crews say it ('A320', 'A330', '737'); the A330/340 rating reads 'A340' for an A340-only fleet. */
export function fleetShort(f: RatingFamily, typeIds: string[] = []): string {
  if (f === 'A330/340' && typeIds.length && typeIds.every((t) => t.startsWith('a34'))) return 'A340';
  return SHORT[f] ?? f;
}

const ROLE_WORDS: Record<Role, [string, string]> = {
  CPT: ['captain', 'captains'], FO: ['first officer', 'first officers'], PUR: ['purser', 'pursers'], CC: ['cabin crew', 'cabin crew'],
};
/** '6 cabin crew', '1 captain', '2 first officers'. */
export const roleCount = (role: Role, n: number) => `${n} ${ROLE_WORDS[role][n === 1 ? 0 : 1]}`;

/**
 * v0.14 the strip's one sentence for a fleet: 'A320: 2 of 5 full crews · short 6 cabin crew', or complete:
 * 'A320: 25 of 25 full crews · 6 spare' (· 3 joining when some only exist once joiners start).
 */
export function planSentence(p: Pick<FamilyPlan, 'family' | 'types' | 'setsNeeded' | 'setsComplete' | 'setsNow' | 'roles'>): string {
  const name = fleetShort(p.family, p.types.map((t) => t.typeId));
  const of = Math.min(p.setsComplete, p.setsNeeded);
  const parts = [`${name}: ${of} of ${p.setsNeeded} full crew${p.setsNeeded === 1 ? '' : 's'}`];
  if (p.setsComplete < p.setsNeeded) {
    const miss = p.roles.filter((r) => r.balance < 0).map((r) => roleCount(r.role, -r.balance));
    if (miss.length) parts.push(`short ${miss.join(', ')}`);
  } else if (p.setsComplete > p.setsNeeded) parts.push(`${p.setsComplete - p.setsNeeded} spare`);
  const joining = Math.max(0, of - p.setsNow);
  if (joining) parts.push(`${joining} joining`);
  return parts.join(' · ');
}

/**
 * v0.14 a person's fleets on their card: the home fleet (where the sets count them) and any others in brackets,
 * 'A320 (also A330)'; an Airbus CCQ pilot counted on the A330 reads 'A330 (also A320)'. `home`: the family the sets
 * count them in (crewSupply's homes), else their first rating. Pure.
 */
export function ratingLine(ratings: RatingFamily[], home?: RatingFamily, fleetTypes: string[] = []): string {
  if (!ratings.length) return 'no rating';
  const h = home && ratings.includes(home) ? home : ratings[0];
  const others = ratings.filter((f) => f !== h);
  const name = (f: RatingFamily) => fleetShort(f, fleetTypes.filter((t) => familyOfType(t) === f));
  return others.length ? `${name(h)} (also ${others.map(name).join(', ')})` : name(h);
}

/** Rough family of a type id for the A330/A340 split (only the a33x / a34x ids matter here). */
const familyOfType = (t: string): RatingFamily | null => (t.startsWith('a33') || t.startsWith('a34') ? 'A330/340' : null);

/**
 * v0.14 the sets card's "i": short lines: why N per aircraft, v0.25 r3 why standby keeps them needed in a quiet month,
 * what limits the full crews, who fills which seats.
 */
export function setsWhyLines(p: Pick<FamilyPlan, 'setsPerAircraft' | 'limiting'> & { augmented?: boolean }): [string, string, string, string] {
  const n = p.setsPerAircraft;
  // v0.27 (F1) the home floor by type and season (sets.ts HOME_FLOOR): 5 / 4 for a narrowbody, 4 / 3 for a widebody.
  const why = n > HOME_FLOOR.narrow.busy
    ? `${n} crews per aircraft: on a detachment, its crews on station plus one in five for leave and change-overs.`
    : `At home at least ${HOME_FLOOR.narrow.busy} crews per aircraft Apr–Oct, ${HOME_FLOOR.narrow.quiet} Nov–Mar, when charters are fewer; more when it flies more.`;
  // v0.25 r3 (FINAL2 F1) standby is why the floor stays when the flying is thin; v0.27 the gauge hatches the idle crew.
  const standby = `Charters come at a few days’ notice, so crews stand by at home. Standby flies no hours: hatched on the bar, crew under ${UTIL_TYPICAL.idle28} h in 28 days.`;
  const limit = `The role you have fewest of sets how many full crews you have${p.limiting ? `: here, ${ROLE_WORDS[p.limiting][1]}` : ''}.`;
  const seats = `A captain can’t be planned as first officer; spare pursers fill cabin crew seats; dual-rated crew count once, in their home fleet.`;
  return [why, standby, limit, seats];
}

/** v0.25 sets per aircraft as the player reads it: one decimal when it is not whole ('4.5'), else the whole number. Pure. */
export function perAircraftText(setsNeeded: number, aircraft: number, fallback: number): string {
  if (aircraft <= 0) return String(fallback);
  const v = Math.round((setsNeeded / aircraft) * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** bmxi1b1w24vte the People view's busy-month lines before "+N more". */
export const PEAK_LINES = 2;

/** bmxkazb4aet70 the busy-month line's "?": what it means and what happens if it is left. */
export const PEAK_WHY = 'Next month your signed flying needs more crew at work than you will have after days off and leave. Leave it and some flights wait for crew or go to another airline on the busiest days.';

/**
 * bmxi1b1w24vte which busy-month lines show: Planning (`full`) every one in the forecast's order; People the serious
 * ones first, PEAK_LINES of them until opened, and how many more wait behind "+N more". Pure.
 */
export function peakShown<T extends { serious: boolean }>(rows: T[], full: boolean, open: boolean): { shown: T[]; more: number } {
  const order = full ? rows : [...rows.filter((r) => r.serious), ...rows.filter((r) => !r.serious)];
  const shown = full || open ? order : order.slice(0, PEAK_LINES);
  return { shown, more: order.length - shown.length };
}
