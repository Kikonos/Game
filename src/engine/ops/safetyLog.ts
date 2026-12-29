// v0.30.8 the safety office's report log (a leaf: crew code files reports without import cycles). ops/safety.ts has
// the gauges and the player's actions.

import { DAY } from '../core/time';
import type { GameState, Minute, Ref, SafetyKind, SafetyState } from '../core/types';

export const CAMPAIGN_DAYS = 90;

export const safetyOf = (g: GameState): SafetyState => (g.safety ??= { reports: [] });

/** Files a report (newest first, the last 400). */
export function fileReport(g: GameState, kind: SafetyKind, text: string, ref?: Ref): void {
  const s = safetyOf(g);
  s.reports.unshift({ t: g.now, kind, text, ...(ref ? { ref } : {}) });
  if (s.reports.length > 400) s.reports.length = 400;
}

export const campaignOn = (g: GameState, kind: SafetyKind, at: Minute = g.now) => (g.safety?.campaigns ?? []).some((c) => c.kind === kind && c.t <= at && at < c.t + CAMPAIGN_DAYS * DAY);

/** The fatigue call odds factor: a fatigue campaign and peer support each lower it. Pure. */
export const fatigueCallMult = (g: GameState): number => (campaignOn(g, 'fatigue') ? 0.7 : 1) * (g.safety?.peer ? 0.85 : 1);
