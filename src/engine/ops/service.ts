// v0.30.8 in-flight service: the catering we load on a charter (basic, standard, premium), onboard sales on leisure
// and fan charters, and the leg scores behind the contract's service meter (crew/morale.ts legService). Hard landings
// written up after a flight feed the safety office. Side streams only: the game's own draws stay as they were.

import { post } from '../core/ledger';
import { chance } from '../core/rng';
import type { ActionResult, Aircraft, CateringTier, Contract, Flight, GameState } from '../core/types';
import { sideRng } from '../contracts/paintTerms';
import { fileReport, riskMult } from './safety';
import { CATERING, cateringOf, weCater } from './serviceTables';

export { CATERING, cateringOf, cateringService, weCater } from './serviceTables';


export const SERVICE = {
  /** Onboard sales per passenger and block hour on leisure and fan charters. */
  salesPerPaxH: 1.6,
  /** Premium catering sells less (meals are included). */
  salesPremiumCut: 0.5,
  hardLanding: 0.002,
  hardLandingCheck: 6_000,
  logN: 20,
};




/** Whether onboard sales run on this contract (a charter for a tour operator or a fan club). Pure. */
export function salesOn(g: GameState, k: Contract | undefined): boolean {
  if (!k || k.product.kind !== 'charter') return false;
  const kind = g.clients[k.clientId]?.kind;
  return kind === 'tourOperator' || kind === 'sports' || kind === 'music';
}

/** Sets a charter's catering tier. */
export function setCatering(g: GameState, contractId: string, tier: CateringTier): ActionResult {
  const k = g.contracts[contractId];
  if (!k) return { ok: false, error: 'Contract not found' };
  if (!weCater(k)) return { ok: false, error: 'The client caters this one' };
  k.catering = tier;
  return { ok: true, msg: `${CATERING[tier].label} catering` };
}

/** Departure of a revenue leg: the catering bill. */
export function serviceDep(g: GameState, f: Flight): number {
  if (f.kind !== 'revenue' || !f.contractId || !f.pax) return 0;
  const k = g.contracts[f.contractId];
  const c = Math.round(CATERING[cateringOf(k)].perPax * f.pax);
  if (c) post(g, 'airportFees', -c);
  return c;
}

/** What a landed leg sold on board (leisure and fan charters; less with premium catering). Pure. */
export function onboardSales(g: GameState, f: Flight): number {
  const k = f.contractId ? g.contracts[f.contractId] : undefined;
  if (f.kind !== 'revenue' || !f.pax || !salesOn(g, k)) return 0;
  return Math.round(f.pax * (f.block / 60) * SERVICE.salesPerPaxH * (cateringOf(k) === 'premium' ? SERVICE.salesPremiumCut : 1));
}

/** Landing: onboard sales, and a hard landing may be written up (an inspection, a safety report). */
export function serviceArr(g: GameState, f: Flight, ac: Aircraft): void {
  if (f.kind === 'deadhead') return;
  const v = onboardSales(g, f);
  if (v > 0) post(g, 'otherRevenue', v);
  if (chance(sideRng(g, `hard:${f.id}:${f.std}`), SERVICE.hardLanding * riskMult(g))) {
    post(g, 'maintenance', -SERVICE.hardLandingCheck);
    fileReport(g, 'hardLanding', `${f.no}: hard landing at ${f.to}, ${ac.reg} inspected`, { kind: 'aircraft', id: ac.id });
  }
}


/** −1..+1 service score as 0–5 stars (0 = 2.5 stars). Pure. */
export const serviceStars = (s: number): number => Math.max(0, Math.min(5, Math.round((2.5 + s * 2.5) * 2) / 2));
