// v0.30.8 the pure tables behind service on board and deferred defects (a leaf: crew/morale reads it without cycles).

import type { Aircraft, CateringTier, Contract, DefectItem } from '../core/types';

export interface DefectDef {
  item: DefectItem;
  label: string;
  /** MEL repair category: B 3 days, C 10 days, D 120 days. */
  cat: 'B' | 'C' | 'D';
  fix: number;
  /** Cost per departure while open (ground power, extra fuel, brakes). */
  perDep: number;
  /** Service score off each revenue leg while open. */
  service: number;
}

export const DEFECTS: Record<DefectItem, DefectDef> = {
  apu: { item: 'apu', label: 'APU inop', cat: 'C', fix: 18_000, perDep: 450, service: 0.05 },
  pack: { item: 'pack', label: 'One air pack inop', cat: 'C', fix: 12_000, perDep: 600, service: 0.1 },
  ife: { item: 'ife', label: 'Entertainment inop', cat: 'D', fix: 6_000, perDep: 0, service: 0.3 },
  lav: { item: 'lav', label: 'Lavatory inop', cat: 'C', fix: 2_000, perDep: 0, service: 0.15 },
  oven: { item: 'oven', label: 'Galley oven inop', cat: 'C', fix: 1_500, perDep: 0, service: 0.2 },
  reverser: { item: 'reverser', label: 'Thrust reverser locked out', cat: 'B', fix: 9_000, perDep: 300, service: 0 },
};

export const CATERING: Record<CateringTier, { label: string; perPax: number; service: number }> = {
  basic: { label: 'Basic', perPax: 0, service: 0 },
  standard: { label: 'Standard', perPax: 5, service: 0.15 },
  premium: { label: 'Premium', perPax: 14, service: 0.35 },
};

/** The service score taken off a revenue leg by open defects. Pure. */
export const defectService = (ac: Aircraft | undefined): number => (ac ? (ac.defects ?? []).reduce((s, d) => s + DEFECTS[d.item].service, 0) : 0);

/** Whether we cater this contract's legs (charters: in a wet lease the client caters). Pure. */
export const weCater = (k: Contract | undefined): boolean => !!k && k.product.kind === 'charter';

/** The catering tier of a contract (basic when unset or not ours). Pure. */
export const cateringOf = (k: Contract | undefined): CateringTier => (weCater(k) ? k!.catering ?? 'basic' : 'basic');

/** The service score the catering adds to a leg. Pure. */
export const cateringService = (k: Contract | undefined): number => CATERING[cateringOf(k)].service;
