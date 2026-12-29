// v0.30.8 local charter markets: real operators outside Europe that take our legs on a sub-charter in their own
// region (player report: Australian legs went to the same European operators as Lisbon ones). Approximate 2026
// fleets, only the types the game knows. They never bid against us for contracts: sub-charter partners only.

import type { ContinentId } from './regions';

export interface LocalCharterSeed {
  id: string;
  name: string;
  country: string;
  base: string;
  continent: ContinentId;
  fleet: { typeId: string; count: number }[];
}

const F = (...xs: [string, number][]) => xs.map(([typeId, count]) => ({ typeId, count }));

export const LOCAL_CHARTER: LocalCharterSeed[] = [
  // Oceania
  { id: 'loc-network', name: 'Network Aviation', country: 'AU', base: 'PER', continent: 'OC', fleet: F(['a320ceo', 10]) },
  { id: 'loc-nauru', name: 'Nauru Airlines', country: 'NR', base: 'BNE', continent: 'OC', fleet: F(['b738', 2]) },
  { id: 'loc-niugini', name: 'Air Niugini', country: 'PG', base: 'POM', continent: 'OC', fleet: F(['b738', 3]) },
  { id: 'loc-solomon', name: 'Solomon Airlines', country: 'SB', base: 'HIR', continent: 'OC', fleet: F(['a320ceo', 1]) },
  { id: 'loc-aircalin', name: 'Aircalin', country: 'NC', base: 'NOU', continent: 'OC', fleet: F(['a339', 2], ['a320neo', 2]) },
  { id: 'loc-tahitinui', name: 'Air Tahiti Nui', country: 'PF', base: 'PPT', continent: 'OC', fleet: F(['b789', 4]) },
  // South America
  { id: 'loc-paranair', name: 'Paranair', country: 'PY', base: 'ASU', continent: 'SA', fleet: F(['a320ceo', 3]) },
  { id: 'loc-andes', name: 'Andes Líneas Aéreas', country: 'AR', base: 'AEP', continent: 'SA', fleet: F(['b738', 4]) },
  { id: 'loc-jetsmart', name: 'JetSMART', country: 'CL', base: 'SCL', continent: 'SA', fleet: F(['a320neo', 20], ['a321neo', 10]) },
  { id: 'loc-wingo', name: 'Wingo', country: 'CO', base: 'BOG', continent: 'SA', fleet: F(['b738', 6]) },
  { id: 'loc-boa', name: 'Boliviana de Aviación', country: 'BO', base: 'VVI', continent: 'SA', fleet: F(['b738', 6]) },
  // Africa
  { id: 'loc-safair', name: 'FlySafair', country: 'ZA', base: 'JNB', continent: 'AF', fleet: F(['b738', 20]) },
  { id: 'loc-global', name: 'Global Aviation', country: 'ZA', base: 'JNB', continent: 'AF', fleet: F(['b738', 3], ['b744', 1]) },
  { id: 'loc-maxair', name: 'Max Air', country: 'NG', base: 'KAN', continent: 'AF', fleet: F(['b744', 2]) },
  { id: 'loc-nouvelair', name: 'Nouvelair', country: 'TN', base: 'TUN', continent: 'AF', fleet: F(['a320ceo', 8]) },
  { id: 'loc-aircairo', name: 'Air Cairo', country: 'EG', base: 'CAI', continent: 'AF', fleet: F(['a320ceo', 8], ['a320neo', 6]) },
  // Middle East and Türkiye
  { id: 'loc-sunexpress', name: 'SunExpress', country: 'TR', base: 'AYT', continent: 'ME', fleet: F(['b738', 50]) },
  { id: 'loc-freebird', name: 'Freebird Airlines', country: 'TR', base: 'AYT', continent: 'ME', fleet: F(['a320ceo', 8], ['a321ceo', 2]) },
  { id: 'loc-tailwind', name: 'Tailwind Airlines', country: 'TR', base: 'IST', continent: 'ME', fleet: F(['b738', 6]) },
  { id: 'loc-airarabia', name: 'Air Arabia', country: 'AE', base: 'SHJ', continent: 'ME', fleet: F(['a320ceo', 50]) },
  { id: 'loc-flyadeal', name: 'flyadeal', country: 'SA', base: 'JED', continent: 'ME', fleet: F(['a320neo', 30]) },
  // Asia
  { id: 'loc-thailion', name: 'Thai Lion Air', country: 'TH', base: 'DMK', continent: 'AS', fleet: F(['b739', 15], ['a333', 2]) },
  { id: 'loc-batik', name: 'Batik Air', country: 'ID', base: 'CGK', continent: 'AS', fleet: F(['b738', 50]) },
  { id: 'loc-superairjet', name: 'Super Air Jet', country: 'ID', base: 'CGK', continent: 'AS', fleet: F(['a320ceo', 50]) },
  { id: 'loc-airasiax', name: 'AirAsia X', country: 'MY', base: 'KUL', continent: 'AS', fleet: F(['a333', 15]) },
  { id: 'loc-tway', name: 'T’way Air', country: 'KR', base: 'ICN', continent: 'AS', fleet: F(['b738', 25], ['a333', 3]) },
  // North America
  { id: 'loc-omni', name: 'Omni Air International', country: 'US', base: 'DFW', continent: 'NA', fleet: F(['b763', 6], ['b772', 4]) },
  { id: 'loc-flair', name: 'Flair Airlines', country: 'CA', base: 'YEG', continent: 'NA', fleet: F(['b738', 20]) },
  { id: 'loc-magni', name: 'Magnicharters', country: 'MX', base: 'MEX', continent: 'NA', fleet: F(['b738', 6]) },
];

/** Price level by market (Australia and the Pacific dear, Asia cheap). */
export const LOCAL_PRICE: Record<ContinentId, number> = { EU: 1, NA: 1.1, SA: 0.95, AF: 1.05, ME: 0.95, AS: 0.9, OC: 1.15 };
