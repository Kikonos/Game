// v0.7 cabin layouts per type (UPDATE-0.7.md §F7.1): the type's presets. v0.27.6: the VIP layout is gone (all-economy,
// two-class and three-class only).

import { ACMI_TYPES, type CabinPreset } from './acmiTypes';

/**
 * v0.27.6 a preset as a cabin (its First seats and crew rest compartment carried when it has them). Every place that
 * fits a preset uses this, so a new field is never dropped. Pure.
 */
export function presetCabin(p: CabinPreset): { j: number; w: number; y: number; total: number; label: string; layout: CabinPreset['layout']; f?: number; crc?: CabinPreset['crc'] } {
  return { j: p.j, w: p.w, y: p.y, total: p.j + p.w + p.y, label: p.label, layout: p.layout, ...(p.f ? { f: p.f } : {}), ...(p.crc ? { crc: p.crc } : {}) };
}

/**
 * v0.27.6 a cabin's label from its seats: '14F/76J/399Y', '58J/557Y', '500Y'. Pure.
 */
export const cabinLabel = (c: { f?: number; j: number; w: number; y: number }): string =>
  [c.f ? `${c.f}F` : '', c.j - (c.f ?? 0) ? `${c.j - (c.f ?? 0)}J` : '', c.w ? `${c.w}W` : '', c.y ? `${c.y}Y` : ''].filter(Boolean).join('/');

/** The type's presets (all-economy, two-class, three-class where listed). */
export function cabinPresets(typeId: string): CabinPreset[] {
  return ACMI_TYPES[typeId]?.cabins ?? [];
}
