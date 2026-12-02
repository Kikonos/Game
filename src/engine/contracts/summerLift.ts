// v0.27 'rest of summer' wet leases (balance3-v025: aircraft sat idle in July and August once a spring base ended).
// The real pattern: an airline short of lift in the peak (a late delivery, a grounded type, a pilot shortage, a sold-out
// programme) wet-leases A320s and 737s for 4–8 weeks at a week or two's notice, paying the summer ACMI block-hour
// rate. Asked from 20 June to 31 July, starting 7–12 days out and over by 15 September, one open at a time and at most
// BAL.summerLift.perYear a summer. Fitted to an aircraft of ours idle 4 weeks or more when there is one (the client near
// it); a third as often without one (a reason to lease an aircraft in).

import { BAL } from '../core/balance';
import { typeOf } from '../core/perf';
import { chance, int, next, type RngHolder } from '../core/rng';
import { DAY, fromUTC, toDate } from '../core/time';
import type { ContractOffer, GameState, Minute } from '../core/types';
import { isQuiet } from '../ops/director';
import { generateOffer, idleWindows, type IdleWindow } from './offers';
import { sideRng } from './paintTerms';
import { SUMMER_CAUSES } from './flavor';

export { SUMMER_CAUSES };


const at = (y: number, [m, d]: [number, number]): Minute => fromUTC(y, m, d);

/** Inside the asking window (20 Jun – 31 Jul, UTC). Pure. */
export function summerAsking(t: Minute): boolean {
  const y = toDate(t).getUTCFullYear();
  const S = BAL.summerLift;
  return t >= at(y, S.from) && t < at(y, S.until) + DAY;
}

/** The start and weeks for a lease fitted to window w (or none), or null when under 4 weeks fit before 15 Sep. Pure. */
export function summerSlot(g: GameState, r: RngHolder, w?: IdleWindow): { start: Minute; weeks: number } | null {
  const S = BAL.summerLift;
  const y = toDate(g.now).getUTCFullYear();
  const start = Math.max(g.now + int(r, S.lead[0], S.lead[1]) * DAY, w ? w.from + DAY : 0);
  const until = Math.min(at(y, S.endBy), w ? w.to - DAY : Infinity);
  const room = Math.floor((until - start) / (7 * DAY));
  if (room < S.weeks[0]) return null;
  return { start, weeks: Math.min(room, int(r, S.weeks[0], S.weeks[1])) };
}

/** Daily: perhaps one 'rest of summer' offer. Returns it when made. */
export function dailySummerLift(g: GameState): ContractOffer | null {
  if (g.gameOver || !summerAsking(g.now) || isQuiet(g)) return null;
  const S = BAL.summerLift;
  const y = toDate(g.now).getUTCFullYear();
  const st = (g.stats.summerLift ??= { year: y, n: 0, total: 0 });
  if (st.year !== y) Object.assign(st, { year: y, n: 0 });
  if (st.n >= S.perYear) return null;
  if (Object.values(g.offers).some((o) => o.summer && (o.status === 'open' || o.status === 'countered'))) return null;
  // A side stream (day-keyed): the main RNG moves only when an offer is drawn.
  const r = sideRng(g, `summer:${Math.floor(g.now / DAY)}`);
  const ws = idleWindows(g, 7 * S.weeks[0], 75).filter((w) => w.from < g.now + 14 * DAY && g.fleet[w.aircraftId] && typeOf(g.fleet[w.aircraftId].typeId).body === 'narrow');
  if (!chance(r, ws.length ? S.chance : S.chance / 3)) return null;
  const w = ws.length ? ws[Math.floor(next(r) * ws.length)] : undefined;
  const slot = summerSlot(g, r, w);
  if (!slot) return null;
  const cause = SUMMER_CAUSES[Math.floor(next(r) * SUMMER_CAUSES.length)];
  const o = generateOffer(g, 'seasonBase', { start: slot.start, days: slot.weeks * 7, wide: false, window: w ?? false, paint: false, cabin: false, summer: { weeks: slot.weeks, cause } });
  if (!o?.summer) return null;
  st.n++;
  st.total++;
  return o;
}
