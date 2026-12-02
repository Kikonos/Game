// v0.7.1 one reason per person (UPDATE-0.7.1.md §6): a crew member's legality issues reduced to the ROOT cause,
// in plain words, with the full list behind it. A pilot on another trip is "busy", never "at LIS, not DUS".

import { AIRPORT_BY_CODE } from '../../data/airports';
import { typeOf } from '../core/perf';
import { DAY, fmtDateTime, fmtDay, fmtTime } from '../core/time';
import type { CrewMember, Flight, GameState, Minute, Pairing } from '../core/types';
import { openDuties, otherTrip } from './check';
import { LIMIT_NAME } from './outOfHours';
import { LIMITS, type LegalityIssue } from './rules';
import { crewIx, typeIdOf } from './timeline';

export type ReasonCode = 'place' | 'rest' | 'fdp' | 'busy' | 'sick' | 'leave' | 'joining' | 'training' | 'rating' | 'hours' | 'recovery'
  /** v0.12.1 only days off stand in the way (a published day off, the month's minimum): before, it read as 'place'. */
  | 'daysOff';

export interface Reason {
  code: ReasonCode;
  /** Short, after a name: 'busy on AWQ815 to London until 10:30', 'resting until 09:10', 'in Lisbon, landing 11:40 at the earliest'. */
  text: string;
  /** The full list for 'tap the person'. */
  all: string[];
  /** The moment the reason ends, when known (rest ends, trip ends, sick until). */
  until?: Minute;
}

/** Root-cause order: a later code never wins over an earlier one present in the issues. */
// v0.12.1 days off last: the softest blocker (a buy-back lifts it), named only when nothing harder is in the way.
const ORDER: ReasonCode[] = ['busy', 'sick', 'leave', 'joining', 'training', 'rating', 'rest', 'fdp', 'hours', 'recovery', 'place', 'daysOff'];

export const city = (code: string): string => AIRPORT_BY_CODE[code]?.city ?? code;
const at = (t: Minute, now: Minute) => (Math.floor(t / DAY) === Math.floor(now / DAY) ? fmtTime(t) : fmtDateTime(t));
const HM = /(\d+):(\d+)\s*(?:>|of)\s*(\d+):(\d+)/;
const toH = (h: string, m: string) => Math.round((Number(h) + Number(m) / 60) * 10) / 10;

/**
 * v0.25 a legality issue's text in plain words for the Inbox ('Block 28d 102:07 > 100:00' → 'Over 100 block hours in 28
 * days'); any other text is kept as it is. Pure.
 */
export function plainWhy(why: string): string {
  const m = /^(Duty|Block) (7d|14d|28d|year|12 months) [\d:]+ > (\d+):\d\d/.exec(why);
  if (m) {
    const span = m[2] === 'year' ? 'this year' : m[2] === '12 months' ? 'in 12 months' : `in ${parseInt(m[2], 10)} days`;
    return `Over ${Number(m[3]).toLocaleString('en-US')} ${m[1] === 'Duty' ? 'duty' : 'block'} hours ${span}`;
  }
  const r = /^Rest(?: before next duty)? ([\d:]+) < ([\d:]+)/.exec(why);
  if (r) return `Short of rest (${r[1]} of ${r[2]})`;
  const f = /^FDP ([\d:]+) > ([\d:]+)/.exec(why);
  if (f) return `Day too long (${f[1]}, limit ${f[2]})`;
  if (/^No 36 h recovery/.test(why)) return 'Due a weekly rest (36 h off)';
  // v0.25 where they are: 'Ticket DEL–MLA clashes with the trip', 'At MLA, not NTE' (the plan has them elsewhere).
  const tk = /^Ticket (\w+)[–-](\w+) clashes with the trip/.exec(why);
  if (tk) return `Their flight ${tk[1]} to ${tk[2]} no longer fits the trip`;
  const loc = /^At (\w+), not (\w+)( for the ticket to \w+)?$/.exec(why);
  if (loc) return `Not in ${city(loc[2])} in time (planned to be in ${city(loc[1])})`;
  return why;
}

/** The reason behind a 'status' issue (the block the trip touches), else the status itself. */
function statusCode(c: CrewMember, from: Minute, to: Minute): { code: ReasonCode; until?: Minute } {
  const b = c.blocks?.find((x) => x.from < to && x.to > from);
  const why = b?.why ?? (c.status === 'sick' || c.status === 'leave' || c.status === 'training' || c.status === 'joining' ? c.status : 'leave');
  return { code: why, until: b?.to };
}

/**
 * The one reason a crew member can't (or barely can) take pairing p, from their legality issues (FDP issues are the
 * duty's own and ignored). Null when nothing is wrong. Pure.
 */
export function rootReason(g: GameState, issues: LegalityIssue[], c: CrewMember, p?: Pairing, subjectNo?: string): Reason | null {
  const bad = issues.filter((i) => i.code !== 'fdp' && i.level !== 'legal');
  const fdp = issues.find((i) => i.code === 'fdp' && i.level !== 'legal');
  if (!bad.length && !fdp) return null;
  const all = [...new Set([...bad, ...(fdp ? [fdp] : [])].map((i) => i.text))];
  const has = (code: LegalityIssue['code']) => bad.find((i) => i.code === code);
  const open = p ? openDuties(g, p) : [];
  const from = open[0]?.report ?? g.now;
  const to = open[open.length - 1]?.release ?? g.now + DAY;
  const codes = new Map<ReasonCode, Reason>();
  const set = (code: ReasonCode, text: string, until?: Minute) => codes.set(code, { code, text, all, until });
  if (has('overlap')) {
    const q = p ? otherTrip(g, c, p, from, to, false) : null;
    const qd = q ? openDuties(g, q) : [];
    const f = qd.length ? g.flights[qd[0].flightIds[0]] : undefined;
    const end = qd.length ? qd[qd.length - 1].release : undefined;
    // Flight numbers repeat day by day: another day's leg is dated, and a leg with the subject's own number is
    // called "another day's", so nobody reads "busy on the flight he is missing from".
    const subject = p ? g.flights[openDuties(g, p)[0]?.flightIds[0] ?? '']?.no : undefined;
    const sameNo = !!f && f.no === (subjectNo ?? subject);
    const today = !!f && Math.floor(f.std / DAY) === Math.floor(g.now / DAY);
    const which = f ? `${sameNo ? "another day's " : ''}${f.no} to ${city(f.to)}${!today && !sameNo ? ` on ${fmtDay(f.std)}` : ''}` : '';
    // v0.25 a set's base tour reads as the tour ('busy on V73062 until 2 Oct' named one leg of five weeks on station).
    const dep = q?.tour && q.deploymentId ? g.deployments[q.deploymentId] : undefined;
    const tourEnd = dep ? Math.max(end ?? -Infinity, q!.tour!.to <= dep.end ? q!.tour!.to : dep.end) : undefined;
    if (dep && tourEnd !== undefined) set('busy', `busy on the ${city(dep.base)} tour until ${fmtDay(tourEnd)}`, tourEnd);
    else set('busy', f ? `busy on ${which} until ${end !== undefined ? at(end, g.now) : fmtDay(q!.end)}` : `busy on another ${q?.tour ? 'tour' : 'trip'}${end !== undefined ? ` until ${at(end, g.now)}` : ''}`, end);
  }
  if (has('status')) {
    const s = statusCode(c, from, to);
    const until = s.until !== undefined ? ` until ${fmtDay(s.until)}` : '';
    set(s.code, s.code === 'joining' ? `not joined yet${s.until !== undefined ? ` (joins ${fmtDay(s.until)})` : ''}` : s.code === 'training' ? `in training${until}` : s.code === 'sick' ? `sick${until}` : `on leave${until}`, s.until);
  }
  if (has('rating')) {
    // v0.26 a Category C airport the captain is not qualified for ('Not qualified for Funchal (Category C airport)').
    const q = bad.find((i) => i.code === 'rating' && i.text.startsWith('Not qualified for '));
    set('rating', q && !bad.some((i) => i.code === 'rating' && i.text.startsWith('Not rated')) ? `not qualified for ${q.text.slice('Not qualified for '.length).replace(' (Category C airport)', '')} (a Category C airport: train them in Crew)` : `not rated on the ${p ? typeOf(typeIdOf(g, p)).family : 'type'}`);
  }
  const rest = has('rest');
  if (rest) {
    const until = c.restUntil > from ? c.restUntil : undefined;
    // v0.12.1 the rest before their NEXT trip: name it (BLU1570: 'short of rest before it' read as resting now, while the
    // captain was simply rostered on BLU755 that evening).
    const next = /^Rest before next duty (\d+:\d\d) < (\d+:\d\d)/.exec(rest.text);
    const qf = next && p ? nextWork(g, c, p, to) : undefined;
    if (qf && next) set('rest', `rostered next on ${qf.kind === 'deadhead' ? 'a ticket' : qf.no} ${city(qf.from)}–${city(qf.to)} (${fmtDay(qf.std)}): only ${next[1]} rest before it, ${next[2]} needed`);
    else {
      // Crew round (Nov 2026): plain words, not the rule's shorthand ('short of rest before it (rest 0:25 < 12:00)').
      const m = /^Rest (?:before next duty )?(\d+:\d\d) < (\d+:\d\d)$/.exec(rest.text);
      set('rest', until !== undefined ? `resting until ${at(until, g.now)}` : m ? `left with only ${m[1]} of rest before ${next ? 'their next duty' : 'it'} (${m[2]} needed)` : `short of rest before it (${rest.text.toLowerCase()})`, until);
    }
  }
  if (fdp) {
    const m = HM.exec(fdp.text);
    set('fdp', m ? `over the day-length limit (${m[1]}:${m[2]} of ${m[3]}:${m[4]})` : 'over the day-length limit');
  }
  const hours = has('block28d') ?? has('duty7d') ?? has('duty14d') ?? has('duty28d') ?? has('blockYear');
  if (hours) {
    const m = HM.exec(hours.text);
    // v0.9 round 4 (§V): the one name of each limit (crew/outOfHours.ts LIMIT_NAME).
    const what = hours.code === 'blockYear' && /12 months/.test(hours.text) ? LIMIT_NAME.block12m : LIMIT_NAME[hours.code as 'block28d' | 'blockYear' | 'duty7d' | 'duty14d' | 'duty28d'];
    set('hours', m ? `at ${toH(m[1], m[2])} of ${toH(m[3], m[4])} h ${what}` : `over the ${what} limit`);
  }
  if (has('recovery')) set('recovery', `due a weekly rest (${LIMITS.recovery / 60} h off) first`);
  // v0.7.3 rules (UPDATE-0.7.3.md §3): extension / night sectors / standby read as the day limit, the rest rules as rest.
  const day = has('ext7d') ?? has('nightSectors') ?? has('standby');
  if (day && !codes.has('fdp')) {
    // The standby's start from the rule's own words ('On standby from 06:00: …').
    const since = day.code === 'standby' ? /from (\d\d:\d\d)/.exec(day.text)?.[1] : undefined;
    set('fdp', day.code === 'ext7d' ? 'at 2 extended days this week already' : day.code === 'standby' ? `on standby since ${since ?? 'early morning'}: standby plus the day would pass 18 h awake` : 'on a second night in a row with more than 4 sectors');
  }
  const rest2 = has('lateEarly') ?? has('tzRest');
  if (rest2 && !codes.has('rest')) set('rest', rest2.code === 'lateEarly' ? 'finished late: needs a whole local night before an early start' : 'back from a trip across time zones: needs local nights at home first');
  if (has('twoDays') && !codes.has('recovery')) set('recovery', 'due a 2-day weekend off this month');
  const loc = has('location');
  // v0.12.1 a later trip's ticket out that leaves from elsewhere: said as that ticket, never as where they are now
  // (BLU1574: "In Goma: Lucía Torres is in Lisbon, not Goma" while she was in Goma).
  const laterD = loc?.dutyId && p && !p.dutyIds.includes(loc.dutyId) ? g.duties[loc.dutyId] : undefined;
  const laterF = laterD ? g.flights[laterD.flightIds[0]] : undefined;
  const laterT = laterD ? laterD.deadheadIds.map((id) => g.flights[id]).find((f) => !!f && f.kind === 'deadhead' && f.status === 'scheduled' && f.crewIds.includes(c.id)) : undefined;
  // v0.14.1 (CREW-7) worded to follow 'X is …' as every reason is ('In Chania: Nuno Rodrigues is their ticket out …').
  if (loc && laterF && laterT) set('place', `due in ${city(laterT.from)} for their ticket out to ${laterF.no} on ${fmtDay(laterF.std)}`);
  else if (loc) {
    const arr = /earliest arrival (\w{3}) ([^,]+), (?:must land by|after the crew reported)/i.exec(loc.text);
    const where = /^At (\w{3}), not (\w{3})/.exec(loc.text);
    const resting = /^Resting at (\w{3}) until ([^;]+);/.exec(loc.text);
    if (arr) set('place', `in ${city(resting?.[1] ?? c.loc)}, landing ${arr[2].trim()} at the earliest`);
    else if (where) set('place', `in ${city(where[1])}, not ${city(where[2])}`);
    else if (/FDP/.test(loc.text)) set('place', `in ${city(resting?.[1] ?? c.loc)}: flown in the same day the day runs too long`);
    else set('place', `in ${city(c.loc)}, can't get there in time`);
  }
  // v0.12.1 a day off (published, or the month's minimum): its own words, never the 'place' fallback (BLU1565: Lisbon
  // captains on days off read as 'free in Lisbon, flown in the same day the day runs too long').
  const off = has('daysOff');
  if (off) set('daysOff', offText(off.text));
  for (const code of ORDER) {
    const r = codes.get(code);
    if (r) return r;
  }
  return { code: 'place', text: all[0] ?? 'not available', all };
}

/**
 * v0.12.1 a 'daysOff' issue in plain words: 'on a day off Tue 26 Oct (published)', 'short of days off in October (6 of
 * 7 with this trip)'. Pure.
 */
export function offText(text: string): string {
  const m = /^Days off in (\S+) would fall to (\d+) \(minimum (\d+)\)/.exec(text);
  if (m) return `short of days off in ${m[1]} (${m[2]} of ${m[3]} with this trip)`;
  const d = /^Day off (\w{3} \d+ \w{3})(?: \((published)\))?/.exec(text);
  if (d) return `on a day off ${d[1]}${d[2] ? ' (published)' : ''}`;
  return text.charAt(0).toLowerCase() + text.slice(1);
}


/**
 * v0.12.1 c's next work after p (what a short rest after p bites on). v0.26 (the Chevron report, CVE845 LXR–JED 5 Jun)
 * the next duty or ticket after p's release, the tour they are on included: the next trip STARTING after p named the
 * Tenerife trip of 20 Jun ("only 6:10 rest before it") for a captain whose next duty was on his Jeddah tour that day.
 */
function nextWork(g: GameState, c: CrewMember, p: Pairing, after: Minute): Flight | undefined {
  let best: Flight | undefined;
  let t = Infinity;
  for (const q of crewIx(g).pairingsOf.get(c.id) ?? []) {
    if (q.id === p.id || q.status === 'done' || q.status === 'broken') continue;
    for (const d of openDuties(g, q)) {
      for (const id of d.deadheadIds) {
        const tk = g.flights[id];
        if (tk && tk.status === 'scheduled' && tk.crewIds.includes(c.id) && tk.std >= after && tk.std < t) [best, t] = [tk, tk.std];
      }
      const f = g.flights[d.flightIds[0] ?? ''];
      if (f && d.report >= after && d.report < t) [best, t] = [f, d.report];
    }
  }
  return best;
}
