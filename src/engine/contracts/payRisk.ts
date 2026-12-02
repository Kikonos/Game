// v0.25 (comm-tail) a client's payment behaviour by its country's risk. A leaf module (no engine imports), so the
// load repair in relations.ts can use it without an import cycle.

import type { Client } from '../core/types';

/**
 * Low risk: the EU/EEA, the UK and Switzerland (the EU late-payment directive holds public bodies to 30 days), North
 * America, Australia and New Zealand, Japan, Korea, Singapore, the UAE and Qatar. Higher everywhere else.
 */
const LOW_RISK = new Set([
  'PT', 'ES', 'LT', 'LV', 'MT', 'DE', 'IE', 'SE', 'HR', 'FR', 'GB', 'CH', 'NO', 'IT', 'NL', 'BE', 'AT', 'DK', 'FI', 'PL', 'CZ', 'BG', 'EE', 'SK',
  'RO', 'HU', 'IS', 'LU', 'GR', 'CY', 'SI', 'LI', 'US', 'CA', 'AU', 'NZ', 'JP', 'KR', 'SG', 'AE', 'QA',
]);
export type RiskTier = 'low' | 'high';
export const riskTier = (country: string): RiskTier => (LOW_RISK.has(country) ? 'low' : 'high');

/**
 * v0.26 (player: "I always have a ton of receivables overdue ... reduce late paying significantly but not all the
 * way") how each kind of client pays: most within terms, a minority a few days to weeks late, a rare few (aid
 * agencies, governments of higher-risk countries) much later. On-time odds and the range of days late. Pure.
 * (v0.25 had airlines 0.92 / 0.7, governments 0.85 / 0.2, tour operators 0.85: about one invoice in four late.)
 */
export const PAY = {
  airlineLow: { payReliability: 0.96, lateDays: [2, 10] },
  airlineHigh: { payReliability: 0.84, lateDays: [5, 30] },
  governmentLow: { payReliability: 0.93, lateDays: [1, 12] },
  governmentHigh: { payReliability: 0.45, lateDays: [20, 75] },
  tourOperator: { payReliability: 0.91, lateDays: [3, 15] },
  aid: { payReliability: 0.62, lateDays: [10, 45] },
  agency: { payReliability: 0.89, lateDays: [3, 18] },
  sports: { payReliability: 0.94, lateDays: [2, 12] },
  music: { payReliability: 0.86, lateDays: [3, 20] },
  corporate: { payReliability: 0.97, lateDays: [1, 8] },
  operator: { payReliability: 0.92, lateDays: [3, 14] },
  other: { payReliability: 0.91, lateDays: [3, 15] },
} satisfies Record<string, Pick<Client, 'payReliability' | 'lateDays'>>;
type Pay = Pick<Client, 'payReliability' | 'lateDays'>;
export const pay = (p: Pay): Pay => ({ payReliability: p.payReliability, lateDays: [p.lateDays[0], p.lateDays[1]] });

/** On-time odds and days late for an airline or a government of that country (RESEARCH §4.3: governments 30–90 days late; a low-risk state mostly on time). Pure. */
export function riskPay(kind: 'airline' | 'government', country: string): Pick<Client, 'payReliability' | 'lateDays'> {
  const low = riskTier(country) === 'low';
  if (kind === 'airline') return pay(low ? PAY.airlineLow : PAY.airlineHigh);
  return pay(low ? PAY.governmentLow : PAY.governmentHigh);
}

/** v0.25 behaviour (on time, days late) → v0.26: a client from an older save pays as a new one would. */
const OLD_PAY: [number, number, number, Pay][] = [
  [0.92, 3, 12, PAY.airlineLow], [0.7, 7, 40, PAY.airlineHigh], [0.85, 0, 15, PAY.governmentLow], [0.2, 25, 90, PAY.governmentHigh],
  [0.85, 5, 20, PAY.tourOperator], [0.4, 15, 60, PAY.aid], [0.8, 5, 25, PAY.agency], [0.9, 3, 15, PAY.sports],
  [0.75, 5, 30, PAY.music], [0.95, 2, 10, PAY.corporate], [0.88, 5, 20, PAY.operator],
];

/**
 * Load: a client still on the v0.25 payment behaviour gets the v0.26 one (matched on the exact old figures, which no
 * new figure repeats, so a save from this version loads unchanged). Route partners keep their agreed terms.
 */
export function retunePay(c: Client): boolean {
  if (c.id.startsWith('cn')) return false;
  const hit = OLD_PAY.find(([r, a, b]) => c.payReliability === r && c.lateDays?.[0] === a && c.lateDays?.[1] === b);
  if (hit) Object.assign(c, pay(hit[3]));
  return !!hit;
}

/** Load: a client from an older save gets its country's tier and, for an airline or a government, the payment
 *  behaviour that goes with it. Once: the tier marks it done. True when its payment behaviour changed (v0.26: a save
 *  straight from v0.24 has its open invoices pulled in like a retuned client's, REVIEW-fun 1). */
export function seedRisk(c: Client): boolean {
  if (c.risk !== undefined) return false;
  c.risk = riskTier(c.country);
  // A route partner (id 'cn…', network/launch.ts) settles on its own agreed terms: keep them, so a save and load
  // does not change how it pays (the loaded game must play the same as the one never saved).
  if (c.id.startsWith('cn')) return false;
  if (c.kind !== 'airline' && c.kind !== 'government') return false;
  const was = `${c.payReliability}|${c.lateDays?.[0]}|${c.lateDays?.[1]}`;
  Object.assign(c, riskPay(c.kind, c.country));
  return was !== `${c.payReliability}|${c.lateDays[0]}|${c.lateDays[1]}`;
}

