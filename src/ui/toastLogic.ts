// v0.12.1 toast timing and the pop-up log (round D, the player: "notifications are still a bit too quick, and when I
// want to read the important ones they disappear"). Pure: the store keeps the timers, this decides how long, what the
// stack keeps and what the log holds.

import type { Cue } from '../engine/core/cues';
import type { Minute, Ref } from '../engine/core/types';

export type ToastKind = 'good' | 'bad' | 'warn' | 'info' | 'achievement';

/** Reading time by tone: news 8 s, a warning or bad news 15 s (v0.9.1: 5 s for all). */
export const TOAST_MS: Record<ToastKind, number> = { info: 8000, good: 8000, achievement: 8000, warn: 15000, bad: 15000 };
/** After a hover or a touch the toast keeps at least this long (time to move the eyes on). */
export const RESUME_MIN_MS = 3000;
/** Toasts on screen at once (lower right). */
export const STACK_MAX = 3;
/** Pop-ups the log keeps (Inbox › Recent pop-ups). */
export const LOG_MAX = 50;

/** Critical ones stay until closed: the urgent crew alarms and emergencies. */
const STICKY = new Set<Cue>(['crewShortage', 'crewOutOfHours', 'opsEmergency', 'evacuation', 'cashNegative', 'aog']);
export const stickyCue = (cue: Cue): boolean => STICKY.has(cue);

/** How long a toast stays: null = until closed. */
export function toastMs(kind: ToastKind, sticky = false): number | null {
  return sticky ? null : TOAST_MS[kind];
}

/** Time left after a pause (hover, touch): what was left, never under RESUME_MIN_MS. */
export const resumeMs = (left: number): number => Math.max(RESUME_MIN_MS, left);

/** v0.24 the toasts' clocks stop while a game is paused (not on the title screen, not once the game is over). */
export const toastsFreeze = (hasGame: boolean, paused: boolean, over: boolean): boolean => hasGame && paused && !over;
/** v0.24 after a pause a toast carries on with what it had left (a second at least, to see it go). */
export const resumeAfterPause = (left: number): number => Math.max(1000, left);

export interface StackToast { id: number; sticky?: boolean; leaving?: boolean; title?: string; body?: string }

/**
 * The stack after a new toast: at most STACK_MAX, the oldest that may go first (a sticky one only when all are).
 * v0.26 the same news again (same title and text) replaces the one on screen: never two alike in the stack.
 */
export function pushStack<T extends StackToast>(list: T[], t: T, max = STACK_MAX): T[] {
  const same = (x: T) => t.title !== undefined && x.title === t.title && (x.body ?? '') === (t.body ?? '');
  const out = [...list.filter((x) => !x.leaving && !same(x)), t];
  while (out.length > max) {
    const i = out.findIndex((x) => !x.sticky && x !== t);
    out.splice(i >= 0 ? i : 0, 1);
  }
  return out;
}

/** What a short screen (a phone on its side) shows of the stack: the urgent ones first, then the newest, in order. */
export function shownToasts<T extends StackToast>(list: T[], max: number): T[] {
  if (list.length <= max) return list;
  const keep = new Set<T>(list.filter((x) => x.sticky).slice(-max));
  for (let i = list.length - 1; i >= 0 && keep.size < max; i--) keep.add(list[i]);
  return list.filter((x) => keep.has(x));
}

export interface ToastLogEntry {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
  /** Game time it showed. */
  at: Minute;
  ref?: Ref;
  msgId?: string;
}

/** The log with the newest first, at most LOG_MAX (a repeat of the same title within a minute is one line). */
export function logToast(log: ToastLogEntry[], e: ToastLogEntry): ToastLogEntry[] {
  const rest = log.filter((x) => !(x.title === e.title && Math.abs(x.at - e.at) <= 1));
  return [e, ...rest].slice(0, LOG_MAX);
}

/**
 * v0.12.1 the toasts to draw while a dialog shows `open` (a decision's title, and what the dialog is about): a toast
 * about that same thing ("Decision: …", "New offer: …" over the offer) is the dialog itself, so it does not sit over
 * the dialog's title (iPad and iPhone: the stranded card, the Hajj offer).
 */
export function withoutOpenSubject<T extends { title: string; ref?: Ref }>(list: T[], open: { title?: string; ref?: Ref } | null | undefined): T[] {
  if (!open) return list;
  return list.filter((t) => !(open.title && t.title === `Decision: ${open.title}`) && !(open.ref && t.ref && t.ref.kind === open.ref.kind && t.ref.id === open.ref.id));
}

/** v0.25 toasts that ask for an answer to an offer ('New offer', 'Offer lapsing soon'). */
const ASKS_OFFER = /^(New offer|Offer lapsing soon): /;

/**
 * v0.25 the stack without the toasts asking about an offer that is no longer open (accepted, declined, lapsed,
 * gone to a rival): 'Offer lapsing soon' must not outlive its offer. Other offer news stays. Pure.
 */
export function withoutClosedOffers<T extends { title: string; ref?: Ref }>(list: T[], isOpen: (offerId: string) => boolean): T[] {
  return list.filter((t) => !(t.ref?.kind === 'offer' && ASKS_OFFER.test(t.title) && !isOpen(t.ref.id)));
}
