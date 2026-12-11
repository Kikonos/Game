// Records round: crew of the month. At each month close the best records of the month just ended (crew/record.ts,
// that month alone) are put up in the Inbox as a choice of three (one message, no pause, no decision budget). The
// player's pick gets a bonus through the ledger (salaries), a morale lift ('recognition') and a small one for the
// colleagues of their fleet. Ignored, the choice closes after BAL.records.award.days without effect; the next month
// close replaces it.

import { BAL } from '../core/balance';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { DAY, fmtMonth, monthKey } from '../core/time';
import type { ActionResult, GameState, MonthKey } from '../core/types';
import { crewName } from './generate';
import { moraleShock } from './morale';
import { recordOf, warningOf } from './record';

const A = () => BAL.records.award;

/** The Inbox message's ref id: opening it shows the choice (ui: the crew of the month dialog). */
export const AWARD_REF = 'crewOfMonth';

export interface Nominee {
  id: string;
  score: number;
  legs: number;
}

/**
 * The month's nominees, best first: crew who flew at least minLegs legs in it, are staying, have no warning on file and
 * were not picked in the last againMonths; ranked by the month's record score, then legs, then id. Pure.
 */
export function nominees(g: GameState, mk: MonthKey): Nominee[] {
  const out: Nominee[] = [];
  const again = g.now - A().againMonths * 30 * DAY;
  for (const c of Object.values(g.crew)) {
    if (c.notice || c.status === 'joining' || warningOf(c, g.now).level || (c.cotm !== undefined && c.cotm > again)) continue;
    const legs = c.rec?.[mk]?.l ?? 0;
    if (legs < A().minLegs) continue;
    out.push({ id: c.id, score: recordOf(g, c.id, { upTo: mk, months: 1 }).score, legs });
  }
  out.sort((a, b) => b.score - a.score || b.legs - a.legs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out.slice(0, A().nominees);
}

/** Month close (crew monthly): the choice for the month just ended, when anyone qualifies. */
export function crewOfMonth(g: GameState): void {
  const mk = monthKey(g.now - 1);
  if (g.crewAward?.mk === mk) return;
  const list = nominees(g, mk);
  if (!list.length) {
    delete g.crewAward;
    return;
  }
  g.crewAward = { mk, ids: list.map((n) => n.id), until: g.now + A().days * DAY };
  const n = list.length;
  pushMessage(g, {
    tone: 'good', cat: 'crew', title: `Crew of the month: ${fmtMonth(mk)}`,
    body: `${n === 1 ? 'One crew member' : `${n} crew`} stood out. Pick one for a $${A().usd.toLocaleString('en-US')} bonus.`,
    ref: { kind: 'crew', id: AWARD_REF },
  });
}

/** The choice still open to pick from (not picked, not closed). */
export const awardOpen = (g: GameState): boolean => !!g.crewAward && !g.crewAward.picked && g.now < g.crewAward.until;

/** The player picks crew of the month: the bonus (salaries), morale for them and a lift for their fleet's crews. */
export function pickCrewOfMonth(g: GameState, crewId: string): ActionResult {
  const aw = g.crewAward;
  if (!aw) return { ok: false, error: 'No crew of the month to pick' };
  if (aw.picked) return { ok: false, error: 'Already picked' };
  if (g.now >= aw.until) return { ok: false, error: 'This choice has closed' };
  const c = g.crew[crewId];
  if (!c || !aw.ids.includes(crewId)) return { ok: false, error: 'Not on the list' };
  aw.picked = crewId;
  c.cotm = g.now;
  post(g, 'salaries', -A().usd);
  moraleShock(g, c, 'recognition', A().morale);
  const fam = c.ratings[0];
  if (fam) for (const o of Object.values(g.crew)) if (o.id !== c.id && o.status !== 'joining' && o.ratings.includes(fam)) moraleShock(g, o, 'recognition', A().colleagues);
  pushMessage(g, {
    cue: null, tone: 'good', cat: 'crew', title: `${crewName(c)} is crew of the month`,
    body: `Bonus $${A().usd.toLocaleString('en-US')}. Morale +${A().morale}${fam ? `, and a lift for the ${fam} crews` : ''}.`,
    ref: { kind: 'crew', id: c.id },
  });
  return { ok: true, msg: `${crewName(c)} is crew of the month` };
}
