// v0.28.1 why the clock stopped, on the departure board (the player: no separate PAUSED chip). Was PauseBadge in Shell.

import type { PauseReason } from '../../engine/core/pause';
import { shortFlights } from '../../engine/crew';
import { refTarget } from '../screens/screenLogic';
import { store } from '../store';

export const PAUSE_LABEL: Record<PauseReason, string> = {
  decision: 'Decision waiting', urgentOffer: 'Urgent offer', aog: 'Aircraft AOG', monthEnd: 'Month closed', contractStart: 'Contract starts', crewShortage: 'Crew shortage',
  marketOffer: 'Market offer', crewHours: 'Crew out of hours', rule: 'Your rule', network: 'Network news',
};

/** The reason the clock is held (null: running, or paused by hand), and its label. */
export function pauseNow(s: typeof store = store): { reason: PauseReason; label: string } | null {
  const reason: PauseReason | null = s.blocked ? 'decision' : s.paused ? s.pauseReason : null;
  if (!reason) return null;
  // v0.15 a 'decision' pause with no card left to answer (a late lease return clashing with our flights): its note is
  // in the Inbox, never a 'Decision waiting' that opens nothing.
  const none = reason === 'decision' && !s.game?.decisions.length;
  return { reason, label: none ? 'See the Inbox' : PAUSE_LABEL[reason] };
}

/** A tap on a held board: goes where the reason lives. */
export function pauseGo(s: typeof store = store) {
  const p = pauseNow(s);
  if (!p) return;
  const { reason } = p;
  const none = p.label === 'See the Inbox';
  const g = s.game;
  if (none) return s.navigate('inbox');
  if (reason === 'decision' && s.settings.autoPause.decision && !s.decisionOpen) return s.reopenDecision();
  // v0.15 a call put away unanswered: the badge brings it back.
  const call = reason === 'urgentOffer' ? s.heldCall : null;
  if (call) return s.openModal({ kind: 'offerCall', offerId: call });
  if (reason === 'urgentOffer') s.navigate('contracts', { view: 'market' });
  else if (reason === 'monthEnd') s.navigate('finance');
  else if (reason === 'crewShortage' || reason === 'crewHours') {
    // v0.7.1: Crew Control for the soonest short flight (v0.9: of that kind first); else the newest crew message's flight sheet.
    const all = g ? shortFlights(g) : [];
    const short = all.find((x) => (x.kind ?? 'short') === (reason === 'crewHours' ? 'hours' : 'short')) ?? all[0];
    if (short) return s.openModal({ kind: 'crewControl', flightId: short.flightId });
    const ref = g?.messages.find((m) => m.cat === 'crew' && m.ref?.kind === 'flight' && g.flights[m.ref.id]?.status === 'scheduled')?.ref;
    const link = g && ref ? refTarget(g, ref) : null;
    if (!ref || !link) return s.navigate('crew');
    s.navigate(link.tab, { sel: link.sel, view: link.view });
    s.openModal({ kind: 'sheet', refs: [ref] });
  }
  else if (reason === 'contractStart') s.navigate('schedule');
  else if (reason === 'network') s.navigate('network');
  else if (reason === 'rule') s.navigate('company', { view: 'team', sel: { kind: 'head', id: 'watch' } });
  else if (reason === 'marketOffer') {
    // v0.7.2: straight to the newest offer.
    const o = g?.market.aircraft.filter((x) => x.expires > g.now).at(-1);
    s.navigate('fleet', { view: 'market', sel: o ? { kind: 'market', id: o.id } : undefined });
  }
  else s.navigate('inbox');
}
