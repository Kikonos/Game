// v0.30.4 one-off repairs of a player's save, applied once on load (each id kept in g.repairs).
import { typeOf } from '../core/perf';
import { DAY, fmtDayAt } from '../core/time';
import { pushMessage } from '../core/messages';
import type { GameState } from '../core/types';
import { crewShortCard } from '../crew/control';
import { subcharterLegs } from './flights';
import { rotationOf, subcharterQuotes } from './subcharter';

/**
 * The player's Chevron save (bug report of 18 Dec 2026): its 777 Sydney base began on 28 Sep 2030 while the 777 hires
 * joined 8 to 18 Oct, and the planning screens did not say so. Every 777 flight short of crew until the last 777 pilot
 * joins (and two days to reach the station) goes to another operator: free, and the clients do not hold it against us.
 */
function chevron777(g: GameState): void {
  const ID = 'v0.30.4-chevron-777';
  if ((g.repairs ?? []).includes(ID)) return;
  if (g.seed !== 1667429833 || g.company.code !== 'CV') return;
  (g.repairs ??= []).push(ID);
  const joins = Object.values(g.crew).filter((c) => c.status === 'joining' && (c.role === 'CPT' || c.role === 'FO') && c.ratings.includes('B777')).map((c) => c.hired);
  const until = (joins.length ? Math.max(...joins) : g.now) + 2 * DAY;
  const short = Object.values(g.flights)
    .filter((f) => f.status === 'scheduled' && f.std >= g.now && f.std < until && f.aircraftId && g.fleet[f.aircraftId] && typeOf(g.fleet[f.aircraftId].typeId).family === 'B777')
    .sort((a, b) => a.std - b.std || (a.id < b.id ? -1 : 1))
    .filter((f) => crewShortCard(g, f.id));
  const done = new Set<string>();
  let legs = 0;
  const who = new Set<string>();
  for (const f of short) {
    if (done.has(f.id) || g.flights[f.id]?.status !== 'scheduled') continue;
    const rot = rotationOf(g, f.id).filter((x) => x.status === 'scheduled');
    const unit = rot.length ? rot : [f];
    for (const x of unit) done.add(x.id);
    const qs = subcharterQuotes(g, unit.map((x) => x.id));
    const q = qs.find((x) => x.available) ?? qs[0];
    if (!q) continue;
    legs += subcharterLegs(g, unit, q.rivalId, 0, undefined, true);
    who.add(q.rivalName);
  }
  if (!legs) return;
  pushMessage(g, {
    tone: 'good', cat: 'ops', cue: null,
    title: `${legs} 777 flights handed over, free`,
    body: `The 777 had too few pilots until the new hires join (last one ${fmtDayAt(g.company.homeBase, until - 2 * DAY)}). ${[...who].join(', ')} ${who.size === 1 ? 'flies' : 'fly'} those ${legs} legs at no cost to us, and the clients don't count it against us.`,
  });
}

/** Every one-off save repair, on load (after all modules loaded). */
export function repairPlayerSaves(g: GameState): void {
  chevron777(g);
}
