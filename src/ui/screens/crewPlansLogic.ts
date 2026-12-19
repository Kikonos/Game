// Crew › Plans (CrewPlans.tsx): the groups rows fall in, their order, the status words and how many rows a group
// shows before "N more". Pure.

import type { PlanKind, PlanRow, PlanStatus } from '../../engine/crew';

/** The groups the list shows: purser courses with the upgrades, the next classes with the type changes. */
export type PlanGroup = 'upgrade' | 'class' | 'hire' | 'base' | 'cadets' | 'airport' | 'check';
export const KIND_ORDER: PlanGroup[] = ['upgrade', 'class', 'hire', 'base', 'cadets', 'airport', 'check'];

export function groupOf(k: PlanKind): PlanGroup {
  return k === 'purser' ? 'upgrade' : k === 'next' ? 'class' : k;
}

export const STATUS_WORD: Record<PlanStatus, string> = { planned: 'To book', booked: 'Booked', underway: 'Under way' };

/** v0.30.3 the player asked what Booked and Planned mean: one short tip each. */
export const STATUS_TIP: Record<PlanStatus, string> = {
  underway: 'Started. Off the line until it ends.',
  booked: 'Date and seat fixed. Not started yet.',
  planned: 'From Plan classes. Not booked yet. Books itself when the training centre opens the class.',
};

/** A group's rows: all when open, else the first `fold` (those that ask for a look always shown). */
export function planRowsShown(rows: PlanRow[], open: boolean, fold: number): { rows: PlanRow[]; more: number } {
  if (open || rows.length <= fold) return { rows, more: 0 };
  const attn = rows.filter((r) => r.attention);
  const vis = [...attn, ...rows.filter((r) => !r.attention).slice(0, Math.max(0, fold - attn.length))];
  return { rows: vis, more: rows.length - vis.length };
}
