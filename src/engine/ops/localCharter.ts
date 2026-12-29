// v0.30.8 local charter markets (data/localCharter.ts): sub-charter partners outside Europe, kept out of g.rivals so
// they never bid for contracts. rivalById finds either kind by id.

import { AIRPORT_BY_CODE } from '../../data/airports';
import { LOCAL_CHARTER, LOCAL_PRICE } from '../../data/localCharter';
import type { ContinentId } from '../../data/regions';
import type { GameState, Rival } from '../core/types';

const LOCAL: Rival[] = LOCAL_CHARTER.map((s) => ({
  id: s.id, name: s.name, country: s.country, base: s.base, fleet: s.fleet.map((x) => ({ ...x })),
  priceFactor: LOCAL_PRICE[s.continent], quality: 0.75, personality: 'steady', status: 'active',
}));
const BY_ID = new Map(LOCAL.map((r) => [r.id, r]));
const CONT = new Map(LOCAL_CHARTER.map((s) => [s.id, s.continent]));

/** A rival or a local charter operator by id. Pure. */
export const rivalById = (g: GameState, id: string | undefined | null): Rival | undefined => (id ? g.rivals.find((r) => r.id === id) ?? BY_ID.get(id) : undefined);

/** Whether this id is a local charter operator (sub-charter only). */
export const isLocalCharter = (id: string): boolean => BY_ID.has(id);

/** The local charter operators of a continent (none for Europe: the rivals are its market). Pure. */
export const localCharterOf = (c: ContinentId): Rival[] => LOCAL.filter((r) => CONT.get(r.id) === c);

/** The continent an airport sits on (null when unknown). Pure. */
export const continentAt = (code: string | undefined): ContinentId | null => (code && AIRPORT_BY_CODE[code] ? AIRPORT_BY_CODE[code].continent : null);
