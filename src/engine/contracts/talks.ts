// v0.27.2 the player (bmx875499i5t9, 3 Oct 2028): "When I send the counter with a specific aircraft in a contract, I
// want that to show as blocked off in the aircraft timeline as a current negotiation and not let me accept two
// contracts that collide in time." An aircraft named in a live negotiation is held for that job's dates: another job
// over those dates can't be signed on it (feasibility 'availability'), and the Schedule shows the hold.

import { blockMinutes } from '../core/perf';
import type { ContractOffer, GameState, Minute } from '../core/types';

/** An aircraft held for a job we are negotiating. */
export interface TalkHold {
  offerId: string;
  aircraftId: string;
  from: Minute;
  to: Minute;
  title: string;
  /** Where the aircraft is at the end of the hold. */
  at: string;
  /** Our counter waits for the client's answer (else their proposal or refusal is with us). */
  waiting: boolean;
}

/** A negotiation still running: our counter is out, or the client answered and the offer is still open. Pure. */
export function inTalks(o: ContractOffer): boolean {
  if (!o.counter?.aircraftIds?.length) return false;
  if (o.status === 'countered') return true;
  return o.status === 'open' && o.counter.result !== 'walked' && o.counter.result !== 'accepted';
}

/** Room kept around a held leg for the turn and the empty legs in and out. */
const PAD = 3 * 60;
/** Legs closer than this are one hold (the aircraft would not get other work in between). */
const JOIN = 12 * 60;

/**
 * The spans of a job: a base programme (or a held world tour) from start to end; a run of charter legs leg by leg
 * (padded, joined when close), so a week between an outbound and its return stays free. Pure.
 */
function spans(o: ContractOffer, typeId: string): { from: Minute; to: Minute; at: string }[] {
  const p = o.pattern;
  if (p.kind === 'base') return [{ from: o.start, to: o.end, at: p.base }];
  if (p.kind !== 'legs' || !p.legs.length) return [{ from: o.start, to: o.end, at: '' }];
  if (p.hold) return [{ from: o.start, to: o.end, at: p.legs[p.legs.length - 1].to }];
  const out: { from: Minute; to: Minute; at: string }[] = [];
  for (const l of [...p.legs].sort((a, b) => a.dep - b.dep)) {
    const from = l.dep - PAD;
    const to = l.dep + blockMinutes(typeId, l.from, l.to) + PAD;
    const last = out[out.length - 1];
    if (last && from - last.to < JOIN) {
      last.to = Math.max(last.to, to);
      last.at = l.to;
    } else out.push({ from, to, at: l.to });
  }
  return out;
}

/** Every aircraft hold of a live negotiation (optionally one aircraft's), earliest first. Pure. */
export function talkHolds(g: GameState, aircraftId?: string): TalkHold[] {
  const out: TalkHold[] = [];
  for (const o of Object.values(g.offers)) {
    if (!inTalks(o) || o.end <= g.now) continue;
    for (const id of o.counter!.aircraftIds!) {
      const ac = g.fleet[id];
      if (!ac || (aircraftId && id !== aircraftId)) continue;
      for (const s of spans(o, ac.typeId)) if (s.to > g.now) out.push({ offerId: o.id, aircraftId: id, ...s, title: o.title, waiting: o.status === 'countered' });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** The first hold of another negotiation on this aircraft that the offer's own spans overlap (`since`: its positioning in). Pure. */
export function talkClash(g: GameState, aircraftId: string, o: ContractOffer, since: Minute = o.start): TalkHold | undefined {
  const ac = g.fleet[aircraftId];
  if (!ac) return undefined;
  const mine = spans(o, ac.typeId);
  if (mine.length) mine[0].from = Math.min(mine[0].from, since);
  return talkHolds(g, aircraftId).find((h) => h.offerId !== o.id && mine.some((m) => h.from < m.to && h.to > m.from));
}
