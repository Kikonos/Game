// v0.27 (visuals over text) the Inbox card's tile: which icon a message wears (its topic first, then its category).
// Pure.

import { AWARD_REF } from '../../engine/crew/crewMonth';
import type { Message } from '../../engine/core/types';

export type MsgGlyph = 'hours' | 'crewRed' | 'trophy' | 'head' | 'market' | 'world' | 'route' | 'ladder' | 'scenario' | Message['cat'];

export function msgGlyph(m: Pick<Message, 'topic' | 'cat' | 'problem'> & { ref?: Message['ref'] }): MsgGlyph {
  // Records round: crew of the month wears the trophy.
  if (m.ref?.kind === 'crew' && m.ref.id === AWARD_REF) return 'trophy';
  if (m.topic === 'crewHours' || m.problem?.kind === 'crewHours') return 'hours';
  if (m.topic === 'crewRed') return 'crewRed';
  if (m.topic === 'achievement') return 'trophy';
  if (m.topic === 'head') return 'head';
  if (m.topic === 'market') return 'market';
  if (m.topic === 'world') return 'world';
  if (m.topic === 'network') return 'route';
  if (m.topic === 'ladder') return 'ladder';
  if (m.topic === 'scenario') return 'scenario';
  return m.cat;
}

/** The share of a decision's time still left (1 when just posted, 0 at expiry). */
export function timeLeftShare(now: number, posted: number, expires: number): number {
  const span = expires - posted;
  if (span <= 0) return 0;
  return Math.max(0, Math.min(1, (expires - now) / span));
}
