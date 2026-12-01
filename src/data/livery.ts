// Livery constants (v0.5.1, LIVERY.md §1.5). No React: the engine and the UI both read these.
// Logo artwork lives in src/ui/components/aircraft/logos.ts, keyed by LOGO_IDS. Client colours are generic
// pairs, not copies of any real airline scheme.

import type { Livery } from '../engine/core/types';
import { AIRPORT_BY_CODE } from './airports';

// v0.26 aviation marks (the player: "an airline vibe, not a collection of stickers"): the set the livery editor offers.
export const LOGO_IDS = [
  'swoosh', 'jetstream', 'meridian', 'northstar', 'windrose', 'horizon', 'surf', 'summit', 'formation', 'windsock', 'dart', 'wings',
  'jet', 'tailfin', 'propeller', 'roundel', 'coronet', 'starband', 'laurel', 'crane', 'sunwave', 'gull', 'sunburst', 'route',
] as const;
export type LogoId = (typeof LOGO_IDS)[number];

export const LOGO_NAMES: Record<LogoId, string> = {
  swoosh: 'Swoosh', jetstream: 'Jetstream', meridian: 'Meridian', northstar: 'North star', windrose: 'Wind rose', horizon: 'Horizon',
  surf: 'Surf', summit: 'Summit', formation: 'Formation', windsock: 'Windsock', dart: 'Dart', wings: 'Wings', jet: 'Jet',
  tailfin: 'Tail fin', propeller: 'Propeller', roundel: 'Roundel', coronet: 'Coronet', starband: 'Star ribbon', laurel: 'Laurel',
  crane: 'Crane', sunwave: 'Sun and sea', gull: 'Gull', sunburst: 'Sunburst', route: 'Route',
};

/** The v0.5.1–v0.25 marks, kept only for the real clients' liveries (data/clientLiveries.ts: a shamrock, a maple leaf,
 *  a smile...): never offered in the editor. Prefixed so a player's old id is always told apart from a client mark. */
export const CLIENT_MARK_IDS = [
  'cm-arc', 'cm-swift', 'cm-globe', 'cm-polaris', 'cm-compass', 'cm-sunrise', 'cm-wave', 'cm-peaks', 'cm-chevrons', 'cm-ribbon', 'cm-kite',
  'cm-feather', 'cm-spark', 'cm-prism', 'cm-trefoil', 'cm-ring', 'cm-crown', 'cm-star', 'cm-leaf', 'cm-lotus', 'cm-palm', 'cm-smile', 'cm-sun',
] as const;
export type ClientMarkId = (typeof CLIENT_MARK_IDS)[number];

/** v0.26 every mark the player could pick before (and the v0.11 orbit) and its new counterpart of a similar shape. */
export const LEGACY_LOGOS: Record<string, LogoId> = {
  arc: 'swoosh', swift: 'jetstream', globe: 'meridian', orbit: 'meridian', polaris: 'northstar', compass: 'windrose', sunrise: 'horizon',
  wave: 'surf', peaks: 'summit', chevrons: 'formation', ribbon: 'windsock', kite: 'dart', feather: 'wings', spark: 'jet', prism: 'tailfin',
  trefoil: 'propeller', ring: 'roundel', crown: 'coronet', star: 'starband', leaf: 'laurel', lotus: 'crane', palm: 'sunwave', smile: 'gull',
  sun: 'sunburst',
};

/** Logos a generated client livery may use (picked by client hash). */
export const CLIENT_LOGOS: readonly LogoId[] = ['meridian', 'windrose', 'swoosh', 'tailfin', 'northstar', 'dart', 'gull', 'jetstream'];

/** 16 generic primary/secondary pairs for client liveries. */
export const CLIENT_PALETTE: readonly [string, string][] = [
  ['#7a1f2b', '#e8b04a'], ['#0f4c5c', '#e36414'], ['#1d3557', '#e63946'], ['#2b2d42', '#8d99ae'],
  ['#14532d', '#facc15'], ['#4c1d95', '#f472b6'], ['#0c4a6e', '#38bdf8'], ['#7c2d12', '#fdba74'],
  ['#134e4a', '#5eead4'], ['#3f3f46', '#f59e0b'], ['#831843', '#fbcfe8'], ['#1e3a8a', '#fde047'],
  ['#365314', '#bef264'], ['#0f172a', '#22d3ee'], ['#9a3412', '#1e293b'], ['#155e75', '#f8fafc'],
];

export const WHITE_LIVERY: Livery = { primary: '#ffffff', secondary: '#c0c7d6', tail: 'solid', plain: true, stickers: [] };
/** Title screen and brand art. */
export const BRAND_LIVERY: Livery = { primary: '#1e4fd8', secondary: '#3ee6ff', tail: 'sweep' };
/** Aircraft-market cards (no operator yet). */
export const MARKET_LIVERY: Livery = { ...WHITE_LIVERY, stickers: [] };

/** Paint shops (MRO hangars that strip and paint airliners); unknown airports dropped at load. */
export const PAINT_SHOPS: readonly string[] = ['LIS', 'MAD', 'MLA', 'VNO', 'SNN', 'LDE', 'TLS', 'HAM', 'BUD', 'IST', 'AUH', 'SIN'].filter((c) => !!AIRPORT_BY_CODE[c]);

export const MAX_STICKERS = 6;
/** v0.10 fuselage stripes per livery. */
export const MAX_STRIPES = 3;
export const MAX_TITLE = 28;
export const MAX_CODE = 3;

// ---------- v0.10 body paint presets ----------

export type BodyPresetId = 'eurowhite' | 'cheatline' | 'fullColour' | 'bellyBand' | 'classicBelly' | 'twoTone';

export const BODY_PRESETS: { id: BodyPresetId; label: string; hint: string }[] = [
  { id: 'eurowhite', label: 'Eurowhite', hint: 'White fuselage, coloured tail and engines' },
  { id: 'cheatline', label: 'Classic cheatline', hint: 'A stripe along the windows, a thin one under it, grey belly' },
  { id: 'fullColour', label: 'Full colour', hint: 'The whole fuselage in the tail colour' },
  { id: 'bellyBand', label: 'Belly band', hint: 'White top, coloured belly below the windows with an accent line' },
  { id: 'classicBelly', label: 'Classic belly', hint: 'White top, light grey belly and cowls below the windows, a nose band and a fin-root stripe' },
  { id: 'twoTone', label: 'Two-tone', hint: 'Coloured top, white belly below the windows with a darker line at the split' },
];

/** Light grey of a painted belly (and its cowls). */
export const BELLY_GREY = '#c6cdd4';

/** A colour darkened toward black by t (0–1); hex in, hex out. */
function darker(c: string, t: number): string {
  const n = parseInt(c.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * (1 - t)));
  return `#${((1 << 24) | (ch[0] << 16) | (ch[1] << 8) | ch[2]).toString(16).slice(1)}`;
}

export function bodyPreset(id: BodyPresetId, lv: Livery): Livery['body'] {
  const p = lv.primary, s = lv.secondary;
  switch (id) {
    case 'eurowhite':
      return undefined;
    case 'cheatline':
      return { belly: { color: '#c9ced8', split: 0.7, tilt: 0 }, stripes: [{ color: p, y: 0.4, h: 0.1, windows: true }, { color: s, y: 0.56, h: 0.03 }] };
    case 'fullColour':
      return { color: p, engines: s, lip: '#ffffff' };
    case 'bellyBand':
      return { belly: { color: p, split: 0.62, tilt: 0, windows: true, line: { color: s, h: 0.03 } } };
    case 'classicBelly':
      return { belly: { color: BELLY_GREY, split: 0.62, tilt: 0, windows: true }, noseBand: { color: p, accent: s }, finRoot: s };
    case 'twoTone':
      return { color: p, belly: { color: '#ffffff', split: 0.62, tilt: 0, windows: true, line: { color: darker(p, 0.45), h: 0.018 } }, engines: '#ffffff' };
  }
}
