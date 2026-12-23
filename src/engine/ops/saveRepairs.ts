// v0.30.4 one-off repairs of a player's save, applied once on load (each id kept in g.repairs).
import { typeOf } from '../core/perf';
import { DAY, fmtDayAt } from '../core/time';
import { pushMessage } from '../core/messages';
import type { GameState } from '../core/types';
import { crewShortCard } from '../crew/control';
import { subcharterLegs } from './flights';
import { rotationOf, subcharterQuotes } from './subcharter';
import { post } from '../core/ledger';
import { bumpReliable, usd } from './util';
import { bumpClient } from '../contracts/relations';
import { rivalFactor, subcharterCost } from './flights';
import { ticketPrice } from '../crew/timeline';
import { crewInPaxSeats } from '../core/perf';
import { setDutyAugment } from '../crew/explain';
import { unassignCrew } from '../crew/rosterActions';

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

/** '$143K' / '$1.2M' / '$714' after `re`'s match → dollars (0 when none). */
function usdAt(text: string, re: RegExp): number {
  const m = re.exec(text);
  if (!m) return 0;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n * (m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1)) : 0;
}
const AMT = '\\$([\\d.,]+)([KM]?)';

/**
 * v0.30.6 the player's Chevron save (bug report of 22 Dec 2026): the A380 CS-TIT for Saudia (from 31 Oct 2030) sat in
 * Lisbon. Its empty leg to Jeddah was stopped at the gate for "its type on our AOC" (an empty leg needs none), and each
 * time the Saudia legs behind it went to a rival at our cost. The leg was planned again, crewed, emptied and stopped,
 * about every two days, and the job had been signed with no warning that the A380 would be on our AOC only on 5 Dec.
 * Given back once: what the save shows it cost (hand-overs, the legs handed to GetJet on 16 Nov, compensation, days off
 * bought for those legs, crew tickets to Jeddah), the reliability and Saudia's relation.
 */
function chevronA380(g: GameState): void {
  const ID = 'v0.30.6-chevron-a380';
  if ((g.repairs ?? []).includes(ID)) return;
  if (g.seed !== 1667429833 || g.company.code !== 'CV') return;
  const k = g.contracts.keo69;
  if (!k) return;
  (g.repairs ??= []).push(ID);
  const from = k.start - 10 * DAY;
  const ours = /\b(SV50\d\d|CVE18\d\d)\b/;
  let sub = 0, comp = 0, days = 0, rel = 0;
  for (const m of g.messages) {
    if (m.t < from) continue;
    const text = `${m.title} ${m.body}`;
    if (!ours.test(m.title)) continue;
    const r = /reliability [−-](\d+(?:\.\d+)?)/.exec(m.body);
    if (/sub-chartered/.test(m.title) && /type on our AOC/.test(m.body)) {
      sub += usdAt(m.body, new RegExp(`for us \\(${AMT}\\)`));
      if (r) rel += Number(r[1]);
    } else if (/cancelled/.test(m.title)) {
      comp += usdAt(text, new RegExp(`${AMT} compensation`)) || usdAt(text, new RegExp(`Compensation ${AMT}`));
      if (r) rel += Number(r[1]);
    } else if (/works the day off|ends the day off/.test(m.title)) days += usdAt(m.title, new RegExp(`\\(\\+${AMT}\\)`));
  }
  // The legs handed to GetJet on 16 Nov in one go (the Ladder card's sub-charter, 1.5 times its price).
  const getjet = Object.values(g.flights).filter((f) => f.contractId === k.id && f.operatedBy === 'rv4y');
  sub += subcharterCost(g, getjet, 1.5 * rivalFactor(g, 'rv4y'));
  // Crew sent out to Jeddah and back for an aircraft that never came.
  let tickets = 0;
  for (const f of Object.values(g.flights)) if (f.kind === 'deadhead' && f.contractId === k.id && f.status !== 'cancelled') tickets += ticketPrice(f.from, f.to) * f.crewIds.length;
  const money = Math.round(sub + comp + days + tickets);
  if (money) post(g, 'refund', money);
  if (rel) bumpReliable(g, Math.round(rel * 100) / 100);
  const c = g.clients[k.clientId];
  let back = 0;
  for (const [t, d, why] of c?.log ?? []) if (t >= from && d < 0 && /^(Handed flights to|Cancelled SV50)/.test(why)) back -= d;
  back = Math.round(back * 100) / 100;
  if (back) bumpClient(g, k.clientId, back, 'We made good the A380 mix-up');
  const parts = [sub && `${usd(sub)} of hand-overs`, comp && `${usd(comp)} compensation`, days && `${usd(days)} of days off bought`, tickets && `${usd(tickets)} of crew tickets`].filter(Boolean);
  pushMessage(g, {
    tone: 'good', cat: 'company', cue: null,
    title: `A380 mix-up put right: ${usd(money)} back`,
    body: `CS-TIT's empty leg to Jeddah was stopped again and again by mistake, and the Saudia job was signed with no warning that the A380 joins our AOC on 5 Dec. Back to us: ${parts.join(', ')}. ${c?.name ?? 'The client'} forgets it (relation +${back.toFixed(1)}), reliability +${rel.toFixed(1)}.`,
  });
}

/**
 * v0.30.7 the player's Chevron save (bug report of 23 Dec 2026): CVE1869 OPO–PEK, a 12:40 day of 12:45, got a second
 * pair of pilots and six more cabin crew by hand. The pilots only rode along (no 4-pilot day) and the cabin crew went
 * past the jump seats. Now a 4-pilot day with those two pilots in its seats, and the cabin crew beyond the seats off.
 */
function chevronCve1869(g: GameState): void {
  const ID = 'v0.30.7-chevron-cve1869';
  if ((g.repairs ?? []).includes(ID)) return;
  if (g.seed !== 1667429833 || g.company.code !== 'CV') return;
  (g.repairs ??= []).push(ID);
  const f = Object.values(g.flights).find((x) => x.no === 'CVE1869' && x.status === 'scheduled' && x.contractId === 'kh8jd');
  const d = f?.dutyId ? g.duties[f.dutyId] : undefined;
  if (!f || !d || d.report <= g.now) return;
  const p = g.pairings[d.pairingId];
  const ac = f.aircraftId ? g.fleet[f.aircraftId] : undefined;
  if (!p || !ac) return;
  if (d.augment === 0 && p.slots.filter((s) => s.extra && s.crewId && (s.role === 'CPT' || s.role === 'FO')).length >= 2) setDutyAugment(g, d.id, 2);
  for (let i = p.slots.length - 1; i >= 0 && crewInPaxSeats(ac.typeId, p.slots.map((s) => s.role)) > 0; i--) {
    const s = p.slots[i];
    if (s && s.extra && s.role === 'CC' && s.crewId) unassignCrew(g, d.id, s.crewId, { force: true });
  }
}

/** Every one-off save repair, on load (after all modules loaded). */
export function repairPlayerSaves(g: GameState): void {
  chevron777(g);
  chevronA380(g);
  chevronCve1869(g);
}
