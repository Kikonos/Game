// Exits round: pay scales. Pilots are paid by steps of years served (BAL.payScale), as Portuguese collective
// agreements set them, on top of the rank's scale for the type (BAL.salary: narrowbody and widebody pilots keep their
// range). Courses round: cabin crew and pursers are on one flat rate each (BAL.salary), no steps. The union's
// agreements (crew/union.ts) put a factor on every scale and rate. Salaries follow at the start of a month (hr.ts
// dailyPay) as pilots pass a step. An older save's salary above its step or rate is kept (CrewMember.payKeep): nobody's
// pay is cut.
//
// API: yearsServed, stepIndex, stepFactor, flatPay, scaleSteps (the chart), entryPay, payScaleTable (Crew › Pay).

import type { RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { isPilot } from '../core/perf';
import { DAY } from '../core/time';
import type { CrewMember, GameState, Minute, Role } from '../core/types';

const YEAR = 365.25 * DAY;
const P = () => BAL.payScale;

/** Whole and part years served at `now` (0 for someone not yet joined). */
export const yearsServed = (now: Minute, hired: Minute): number => Math.max(0, (now - hired) / YEAR);

/** The step a number of years served is on (0 = entry). */
export function stepIndex(years: number): number {
  const ys = P().years;
  let i = 0;
  while (i + 1 < ys.length && years >= ys[i + 1]) i++;
  return i;
}

/** Cabin crew and pursers: one flat rate, no steps (courses round). */
export const flatPay = (role: Role): boolean => !isPilot(role);

/** The factor on the rank's scale for years served (1 for the cabin's flat rate). */
export function stepFactor(role: Role, years: number): number {
  return flatPay(role) ? 1 : P().pilot[stepIndex(years)];
}

/** The union agreements' factor on every scale (1 = none yet). */
export const unionRise = (g: GameState): number => g.union?.rise ?? 1;

/** A scale's pay at a step: the step-2 pay × the step × the agreements, rounded to $10. */
export function stepPay(g: GameState, role: Role, base: number, years: number): number {
  const r = P().round;
  return Math.round((base * stepFactor(role, years) * unionRise(g)) / r) * r;
}

/** The years at which each step begins after `years` (for "next step in 5 months"); null at the top. */
export function nextStep(years: number): number | null {
  const ys = P().years;
  const i = stepIndex(years);
  return i + 1 < ys.length ? ys[i + 1] : null;
}

export interface StepView {
  /** From this many years served. */
  years: number;
  pay: number;
}

/** The steps of a scale (the person card's chart and the pay scale table); one step for a flat rate. */
export function scaleSteps(g: GameState, role: Role, base: number): StepView[] {
  if (flatPay(role)) return [{ years: 0, pay: stepPay(g, role, base, 0) }];
  return P().years.map((y) => ({ years: y, pay: stepPay(g, role, base, y) }));
}

export interface PayScaleRow {
  role: Role;
  /** 'Narrowbody' / 'Widebody' for pilots; 'All types' for the cabin. */
  label: string;
  base: number;
  steps: StepView[];
  /** People on the books on this scale now, and how many sit on each step. */
  people: number;
  onStep: number[];
  /** One flat rate (cabin crew, pursers): `steps` holds it alone. */
  flat: boolean;
}

/** The company's pay scales (Crew › People › Pay): each rank's steps, and how many people sit on each. Pure. */
export function payScaleTable(g: GameState, baseOf: (c: CrewMember) => number): PayScaleRow[] {
  const rows: PayScaleRow[] = [];
  for (const role of ['CPT', 'FO', 'PUR', 'CC'] as Role[]) {
    const [n, w] = BAL.salary[role];
    const scales = n === w ? [{ label: 'All types', base: n }] : [{ label: 'Narrowbody', base: n }, { label: 'Widebody', base: w }];
    for (const s of scales) {
      const flat = flatPay(role);
      const onStep = flat ? [0] : P().years.map(() => 0);
      let people = 0;
      for (const c of Object.values(g.crew)) {
        if (c.role !== role || baseOf(c) !== s.base) continue;
        people++;
        onStep[flat ? 0 : stepIndex(yearsServed(g.now, c.hired))]++;
      }
      rows.push({ role, label: s.label, base: s.base, steps: scaleSteps(g, role, s.base), people, onStep, flat });
    }
  }
  return rows;
}

/**
 * The pay a crew member is due: the scale for their best-paid type (`base`) at their step, or what they kept above it
 * (an older save's salary over its step, while still on the same scale). Pure.
 */
export function dueFromBase(g: GameState, c: Pick<CrewMember, 'role'> & Partial<Pick<CrewMember, 'hired' | 'payKeep'>>, base: number): number {
  const pay = stepPay(g, c.role, base, c.hired === undefined ? 0 : yearsServed(g.now, c.hired));
  const k = c.payKeep;
  return k && k.role === c.role && k.base === base ? Math.max(pay, k.pay) : pay;
}

/** A family's scale label for a person sheet ('A320 scale', 'Flat rate'). */
export const scaleWord = (role: Role, family: RatingFamily | undefined): string => (isPilot(role) ? `${family ?? ''} scale`.trim() : 'Flat rate');
