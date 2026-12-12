// v0.29.1 staff numbers (player report bmxkb2ckscu3t): everyone who works for the company has one, in order of joining,
// as on a real airline ID card. Five digits shown with leading zeros (00001 is the first person hired). Numbers are
// never reused: g.stats.staffNo is the last one issued, and leavers keep theirs off the list.
//
// - issueStaffNo(g, c): the next number, given when someone is signed (a hire, a cadet joining).
// - staffNumbersOnLoad(g): anyone without one (an older save, a new game's crew) gets one in order of hire date, ties
//   by id, so the founding crew come first and a reload gives the same numbers.
// - fmtStaffNo(n), matchStaffNo(c, query): the display and the People search ('42', '00042' and '#00042' all find 42).

import type { CrewMember, GameState } from '../core/types';

/** Digits shown (leading zeros up to this). */
export const STAFF_DIGITS = 5;

/** '00042'. */
export const fmtStaffNo = (n: number): string => String(n).padStart(STAFF_DIGITS, '0');

/** The last number issued (the counter, never below the highest number on file). */
function lastIssued(g: GameState): number {
  let last = g.stats.staffNo ?? 0;
  for (const c of Object.values(g.crew)) if (c.staffNo !== undefined && c.staffNo > last) last = c.staffNo;
  return last;
}

/** Gives c the next staff number (no-op when they already hold one). */
export function issueStaffNo(g: GameState, c: CrewMember): number {
  if (c.staffNo !== undefined) return c.staffNo;
  const n = lastIssued(g) + 1;
  c.staffNo = n;
  g.stats.staffNo = n;
  return n;
}

/** Load and new game: crew without a number get one in order of hire date, ties by id (deterministic). */
export function staffNumbersOnLoad(g: GameState): void {
  const todo = Object.values(g.crew).filter((c) => c.staffNo === undefined);
  if (!todo.length) {
    g.stats.staffNo = lastIssued(g);
    return;
  }
  todo.sort((a, b) => a.hired - b.hired || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let n = lastIssued(g);
  for (const c of todo) c.staffNo = ++n;
  g.stats.staffNo = n;
}

/** The People search: a query of digits (with or without leading zeros, an optional '#') matches the staff number. */
export function matchStaffNo(c: CrewMember, query: string): boolean {
  const q = query.trim().replace(/^#/, '');
  if (!/^\d{1,9}$/.test(q) || c.staffNo === undefined) return false;
  return Number(q) === c.staffNo;
}
