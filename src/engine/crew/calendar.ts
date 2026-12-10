// Crew calendar (v0.5.2): everything that blocks a person over a window, for the crew card's "Next 14 days"
// strip and its tap-for-details: duties (with each leg's flight type), positioning on our aircraft, airline
// deadheads, rest, sickness, joining, training, leave and days off. Plus the card header's status line.
// Pure read APIs (no RNG, no writes).

import { BAL } from '../core/balance';
import { deadheadFlights, flightsRev } from '../core/entities';
import { DAY, fmtDate, fmtDateTime, fmtDay, fmtDuration, fmtTime } from '../core/time';
import type { CrewMember, Duty, Flight, FlownDuty, GameState, Legality, Minute, Pairing, StandbyKind, TrainingKind } from '../core/types';
import { commercialItinerary } from '../ops/commercial';
import { FLIGHT_TYPE_LABEL, flightType, type FlightType } from '../ops/flightType';
import { classBlockText } from './conversion';
import { rosterOf } from './roster';
import { dayIndex, midnight, offOn, publishDayOf, rosterHorizon } from './dayPlan';
import { offsetAt, tzDeltaH } from './rules';
import { crewIx, dutyFlights, reserveStation, revenueRide, segsOf, standsBy } from './timeline';
import { coversOther } from './tours';
import { checkBlockWhat } from './recurrent';

export type CalKind = 'duty' | 'positioning' | 'deadhead' | 'sick' | 'joining' | 'training' | 'leave' | 'off' | 'standby' | 'rest';

/** Strip labels (one word). v0.7.3 'standby': home standby ("Standby 06:00–18:00 at home"). */
export const CAL_LABEL: Record<CalKind, string> = {
  duty: 'Duty', positioning: 'Positioning', deadhead: 'Deadhead', sick: 'Sick', joining: 'Joining', training: 'Training',
  leave: 'Leave', off: 'Day off', standby: 'Standby', rest: 'Rest',
};

export interface CalFlight {
  id: string;
  no: string;
  from: string;
  to: string;
  std: Minute;
  sta: Minute;
  type: FlightType;
}

export interface CalBlock {
  kind: CalKind;
  start: Minute;
  end: Minute;
  /** Short label for the strip ('Duty', 'Ferry duty', 'Sick'…). */
  label: string;
  /** One or two lines for the tap-for-details panel. */
  detail: string;
  /** Flights of the block (duty legs, the ticket or the ridden leg). */
  flightIds?: string[];
  flights?: CalFlight[];
  dutyId?: string;
  legality?: Legality;
  /** Station (rest, day off, v0.9 hotel standby) when away from base. */
  at?: string;
  /** v0.9 the standby kind of a 'standby' block, and a home window's shift (early 05–17, late 12–24). */
  sby?: StandbyKind;
  shift?: 'E' | 'L';
  /** v0.9 a planned day off inside the published roster (a change needs a confirm and costs morale). */
  protected?: true;
  /** v0.9 a day off planned by the v0.9 rules (false: an old save's free day before they took over). */
  planned?: boolean;
  /** v0.18.1 a rest block: the minimum rest (minutes) and why it is that long ('5 h time change', '12 h at home'…). */
  minRest?: number;
  restWhy?: string;
  /** v0.19.3 a trip home on the first day of annual leave begun away, or back out on its last: drawn on the leave. */
  leaveTrip?: 'home' | 'back';
}

/** v0.9 strip labels per standby kind (§R.14). */
export const SBY_LABEL: Record<StandbyKind, string> = { home: 'Home standby', hotel: 'Hotel standby', airport: 'Airport standby', reserve: 'Reserve' };

const KIND_ORDER: CalKind[] = ['joining', 'sick', 'training', 'leave', 'duty', 'positioning', 'deadhead', 'standby', 'rest', 'off'];

const hhmm = (t: Minute) => fmtTime(t);
const span = (a: Minute, b: Minute) => (Math.floor(a / DAY) === Math.floor(b / DAY) ? `${fmtDay(a)} ${hhmm(a)}–${hhmm(b)}` : `${fmtDateTime(a)} – ${fmtDateTime(b)}`);
const calFlight = (g: GameState, f: Flight): CalFlight => ({ id: f.id, no: f.no, from: f.from, to: f.to, std: f.atd ?? f.std, sta: f.ata ?? f.sta, type: flightType(g, f) });

/** v0.7.1: ' (chartered for AWQ816)' from the duty the jet positions for. */
function jetFor(g: GameState, t: Flight): string {
  const did = crewIx(g).ticketDuty.get(t.id);
  const d = did ? g.duties[did] : undefined;
  const f = d ? g.flights[d.flightIds[0]] : undefined;
  return f ? ` (chartered for ${f.no})` : '';
}

const TRAINING_WHAT: Record<TrainingKind, string> = { typeRating: 'type rating', conversion: 'conversion course', command: 'Command upgrade', sccm: 'Purser course', airport: 'Airport qualification' };

function trainingWhat(g: GameState, c: CrewMember, from: Minute, to: Minute): string {
  const it = g.training.find((x) => x.crewId === c.id && x.start < to && x.end > from);
  if (!it) return checkBlockWhat(c, from, to) ?? 'Training';
  return it.kind === 'typeRating' || it.kind === 'conversion' ? `${it.family} ${TRAINING_WHAT[it.kind]}` : TRAINING_WHAT[it.kind];
}

/** Joining date of a crew member still to join (hire order, block or the old saves' future `hired`), else null. */
export function joinsAt(g: GameState, c: CrewMember): Minute | null {
  if (c.status !== 'joining') return null;
  return g.hires.find((h) => h.crewId === c.id)?.ready ?? c.blocks?.find((b) => b.why === 'joining')?.to ?? Math.max(c.hired, c.restUntil);
}

/** Sick, joining, training and leave windows (blocks, plus a hire order without one). */
function statusBlocks(g: GameState, c: CrewMember): CalBlock[] {
  const out: CalBlock[] = [];
  const blocks = [...(c.blocks ?? [])];
  const joins = joinsAt(g, c);
  if (joins !== null && !blocks.some((b) => b.why === 'joining')) {
    const h = g.hires.find((x) => x.crewId === c.id);
    blocks.push({ from: Math.min(h?.ordered ?? g.now, g.now), to: joins, why: 'joining' });
  }
  for (const b of blocks) {
    if (b.why === 'joining') {
      out.push({ kind: 'joining', start: b.from, end: b.to, label: 'Joining', detail: `Joins ${fmtDate(b.to)} at ${c.base}. Notice period, then company induction; no flying before.` });
    } else if (b.why === 'sick') {
      out.push({ kind: 'sick', start: b.from, end: b.to, label: 'Sick', detail: `Off sick from ${fmtDay(b.from)}, expected back ~${fmtDay(b.to)}. Rostered work was re-crewed.` });
    } else if (b.why === 'training') {
      // v0.6: a conversion class reads 'Conversion A330' with its class and phase.
      const cls = classBlockText(g, c.id, b.from, b.to);
      if (cls) out.push({ kind: 'training', start: b.from, end: b.to, label: cls.label, detail: cls.detail });
      else out.push({ kind: 'training', start: b.from, end: b.to, label: 'Training', detail: `${trainingWhat(g, c, b.from, b.to)} until ${fmtDate(b.to)}.` });
    } else if (c.notice && b.from >= c.notice.leaves) {
      out.push({ kind: 'leave', start: b.from, end: b.to, label: 'Left', detail: `${c.notice.redundant ? 'Made redundant' : 'Resigned'}: last day ${fmtDate(c.notice.leaves - 1)}.` });
    } else {
      out.push({ kind: 'leave', start: b.from, end: b.to, label: 'Leave', detail: b.annual ? `Annual leave until ${fmtDate(b.to - 1)}.` : `On leave until ${fmtDate(b.to)}.` });
    }
  }
  return out;
}

function dutyBlock(g: GameState, d: Duty): CalBlock {
  const fl = dutyFlights(g, d).filter((f) => f.status !== 'cancelled');
  const flights = fl.map((f) => calFlight(g, f));
  const types = new Set(flights.map((f) => f.type));
  const label = types.size === 1 && types.has('ferry') ? 'Ferry duty' : types.size === 1 && types.has('positioning') ? 'Positioning duty' : 'Duty';
  const route = fl.length ? [fl[0].from, ...fl.map((f) => f.to)].join('–') : d.restAt;
  const legs = flights.map((f) => `${f.no} ${f.from}–${f.to} ${hhmm(f.std)}–${hhmm(f.sta)} ${FLIGHT_TYPE_LABEL[f.type]}`).join(' · ');
  const fdp = `FDP ${fmtDuration(d.fdp, true)} of ${fmtDuration(d.maxFdp + (d.discretion ?? 0), true)}${d.discretion ? ` (commander's discretion +${fmtDuration(d.discretion, true)})` : ''}`;
  // v0.18.1 a duty flown whose flights were pruned before its legs were recorded: its log line.
  if (!fl.length && d.done) return { kind: 'duty', start: d.report, end: d.release, label, flights, dutyId: d.id, legality: d.legality, detail: `Flown: ${d.sectors} sector${d.sectors === 1 ? '' : 's'}` };
  return {
    kind: 'duty', start: d.report, end: d.release, label, flightIds: fl.map((f) => f.id), flights, dutyId: d.id, legality: d.legality,
    detail: `${route} · report ${hhmm(d.report)}, release ${hhmm(d.release)} · ${fdp}${d.augment ? ` · augmented +${d.augment}` : ''}${d.legality !== 'legal' ? ` · ${d.legality}` : ''}\n${legs}`,
  };
}

/** Bug 1108b #3: standing by at the station while the set flies duty d (reserve, or relief pilot on a plain day). */
function standbyDutyBlock(g: GameState, c: CrewMember, p: Pairing, d: Duty): CalBlock {
  const at = reserveStation(g, p, d);
  const fl = dutyFlights(g, d).filter((f) => f.status !== 'cancelled');
  const route = fl.length ? [fl[0].from, ...fl.map((f) => f.to)].join('–') : d.restAt;
  const reserve = p.slots.some((s) => s.crewId === c.id && s.reserve);
  const t = (x: Minute) => fmtTime(x, at);
  return {
    kind: 'standby', start: d.report, end: d.release, label: reserve ? 'Reserve' : 'Relief pilot', sby: 'hotel', ...(at !== c.base ? { at } : {}), dutyId: d.id,
    detail: `${reserve ? 'Reserve' : 'Relief pilot'} on hotel standby at ${at} ${t(d.report)}–${t(d.release)} local while the set flies ${fl[0]?.no ?? 'its duty'} ${route}${reserve ? ': called only if someone falls sick' : ': not needed on this day (no in-flight rest)'} · ready in 45 min`,
  };
}

/** v0.18.1 a duty or journey flown, from its record (crew/flown.ts). */
function flownBlock(x: FlownDuty, base?: string): CalBlock {
  const flights: CalFlight[] = x.legs.map(([no, from, to, std, sta, type], i) => ({ id: `flown:${x.s}:${i}`, no, from, to, std, sta, type }));
  const legs = flights.map((f) => `${f.no} ${f.from}–${f.to} ${hhmm(f.std)}–${hhmm(f.sta)} ${FLIGHT_TYPE_LABEL[f.type]}`).join(' · ');
  const route = [flights[0].from, ...flights.map((f) => f.to)].join('–');
  if (x.pax) {
    const air = flights.every((f) => f.type === 'deadhead');
    const lv = x.lv ? (flights[flights.length - 1].to === base ? 'home' : 'back') : undefined;
    return { kind: air ? 'deadhead' : 'positioning', start: x.s, end: x.e, label: air ? 'Deadhead' : 'Positioning', flights, detail: `${route} as a passenger${lv ? ` on a leave day (${lv === 'home' ? 'home on its first day' : 'back on its last day'})` : ''}\n${legs}`, ...(lv ? { leaveTrip: lv } : {}) };
  }
  const types = new Set(flights.map((f) => f.type));
  const label = types.size === 1 && types.has('ferry') ? 'Ferry duty' : types.size === 1 && types.has('positioning') ? 'Positioning duty' : 'Duty';
  return { kind: 'duty', start: x.s, end: x.e, label, flights, detail: `${route} · report ${hhmm(x.s)}, release ${hhmm(x.e)}\n${legs}` };
}

/** Tickets on airlines and rides on our own empty legs that carry the crew member. */
function travelBlocks(g: GameState, c: CrewMember, from: Minute, to: Minute): CalBlock[] {
  const out: CalBlock[] = [];
  // v0.6: from the shared per-crew travel index (the roster board reads many rows at once).
  const mine = travelOf(g, c.id);
  for (const f of mine) {
    if (f.kind !== 'deadhead' || f.status === 'cancelled' || f.sta <= from || f.std >= to || !f.crewIds.includes(c.id)) continue;
    const legs = commercialItinerary(g, f);
    const via = legs.map((l) => `${l.no} ${l.from}–${l.to} ${hhmm(l.dep)}–${hhmm(l.arr)} (${l.airline})`).join(' · ');
    out.push({
      // v0.18.1 an airline ticket lists the airline's own legs (TP 1342 LIS–FRA, LH 400 FRA–JFK).
      kind: 'deadhead', start: f.std - (f.charter ? BAL.crewControl.jet.checkInMin : BAL.deadheadCheckIn), end: f.sta, label: f.charter ? 'Private jet' : 'Deadhead', flightIds: [f.id],
      flights: !f.charter && legs.length ? legs.map((l, i) => ({ id: `${f.id}:${i}`, no: l.no, from: l.from, to: l.to, std: l.dep, sta: l.arr, type: 'deadhead' as const })) : [calFlight(g, f)],
      detail: f.charter
        ? `${f.charter.operator} ${f.charter.model} ${f.from}–${f.to} ${hhmm(f.std)}–${hhmm(f.sta)}${jetFor(g, f)}`
        : `${f.from}–${f.to} as a passenger, check-in ${hhmm(f.std - BAL.deadheadCheckIn)}${f.leaveTrip ? ` · on a leave day: ${f.leaveTrip === 'home' ? 'home on the first day of annual leave' : 'back out on its last day'}, not duty` : ''}\n${via}`,
      ...(f.leaveTrip ? { leaveTrip: f.leaveTrip } : {}),
    });
  }
  for (const f of mine) {
    if (f.kind === 'deadhead' || !f.riders?.includes(c.id) || f.status === 'cancelled' || f.sta <= from || f.std >= to) continue;
    const reg = f.aircraftId ? g.fleet[f.aircraftId]?.reg : undefined;
    // v0.12.1 a seat on one of our passenger flights reads as such (no ticket bought).
    const what = revenueRide(f) ? `Riding ${f.no} ${f.from}–${f.to} · own flight, no ticket` : `Riding our ${FLIGHT_TYPE_LABEL[flightType(g, f)].toLowerCase()} leg ${f.no} ${f.from}–${f.to}`;
    out.push({
      kind: 'positioning', start: f.std - BAL.deadheadCheckIn, end: f.ata ?? f.sta, label: 'Positioning', flightIds: [f.id], flights: [calFlight(g, f)],
      detail: `${what}${reg ? ` · ${reg}` : ''}, ${span(f.std, f.sta)}`,
    });
  }
  return out;
}

const overlaps = (a: { start: Minute; end: Minute }, b: { start: Minute; end: Minute }) => a.start < b.end && b.start < a.end;

/**
 * Everything that blocks crew member `crewId` in [from, to), by start: duties (legs typed Operating / Positioning /
 * Ferry), positioning rides on our aircraft, airline deadheads, rest after duties and travel, sick / joining /
 * training / leave windows and days off (base-local days with nothing else). Blocks don't overlap except that a
 * status window (sick, training…) can sit over planned work it is about to replace. Pure.
 */
export function crewCalendar(g: GameState, crewId: string, from: Minute, to: Minute): CalBlock[] {
  const c = g.crew[crewId];
  if (!c || to <= from) return [];
  const status = statusBlocks(g, c).filter((b) => overlaps(b, { start: from, end: to }));
  // Bug 1108b #3: a duty they stand by for at the station (a far base's reserve, a tour's relief pilot on a plain day)
  // reads as hotel standby; one stood by already is on record as a standby window (below).
  const work: CalBlock[] = [];
  for (const d of rosterOf(g, crewId, from, to)) {
    const p = g.pairings[d.pairingId];
    if (!p || !standsBy(g, p, d, crewId)) {
      const b = dutyBlock(g, d);
      // v0.23 one duty (or a few) flown for another set: theirs like any duty, and said plainly.
      if (p?.tour && coversOther(g, p, crewId)) {
        const dep = p.deploymentId ? g.deployments[p.deploymentId] : undefined;
        b.detail = `Covering a seat of set ${p.tour.set + 1}${dep ? ` at ${dep.base}` : ''} · ${b.detail ?? ''}`;
      }
      work.push(b);
    } else if (!d.done) work.push(standbyDutyBlock(g, c, p, d));
  }
  const travel = travelBlocks(g, c, from, to);
  // v0.18.1 past duties and journeys no longer in the plan (pruned trips and flights) from the record of legs flown.
  for (const x of c.flown ?? []) {
    if (x.e <= from || x.s >= to) continue;
    const b = { start: x.s, end: x.e };
    if (x.pax ? travel.some((w) => overlaps(w, b)) || work.some((w) => w.kind === 'duty' && overlaps(w, b)) : work.some((w) => w.kind === 'duty' && !!w.flights?.length && overlaps(w, b))) continue;
    // A duty still on record whose flights were pruned (a long tour's early days) takes the legs from the record.
    const i = x.pax ? -1 : work.findIndex((w) => w.kind === 'duty' && !w.flights?.length && overlaps(w, b));
    const fb = flownBlock(x, c.base);
    if (i >= 0) work[i] = { ...fb, dutyId: work[i].dutyId, legality: work[i].legality };
    else work.push(fb);
  }
  // Older saves: past duties flown before the legs were recorded come from the log (sectors and block only).
  for (const e of c.log) {
    if (e.end <= from || e.start >= to || e.sectors === 0) continue;
    const b = { start: e.start, end: e.end };
    if (work.some((w) => overlaps(w, b))) continue;
    work.push({ kind: 'duty', start: e.start, end: e.end, label: 'Duty', detail: `Flown: ${e.sectors} sector${e.sectors > 1 ? 's' : ''}, block ${fmtDuration(e.block, true)}, FDP ${fmtDuration(e.fdp, true)}` });
  }
  work.push(...travel);
  // v0.7.3 standby windows (a planned duty that took one over shows as the duty). v0.9: every kind, station-local times.
  for (const w of c.standby ?? []) {
    const end = w.calledAt ?? w.to;
    if (end <= from || w.from >= to || (w.calledAt === undefined && work.some((x) => x.kind === 'duty' && overlaps(x, { start: w.from, end: w.to })))) continue;
    const kind = w.kind ?? 'home';
    const at = w.at ?? c.base;
    const shift = kind === 'home' ? w.shift ?? ((w.from + offsetAt(c.base, w.from)) % DAY < 12 * 60 ? 'E' : 'L') : undefined;
    const t = (x: Minute) => fmtTime(x, at);
    const where = kind === 'home' ? `at home (${shift === 'E' ? 'early' : 'late'})` : kind === 'hotel' ? `at the hotel in ${at}` : kind === 'airport' ? `at ${at} airport` : 'reserve, 10 h notice';
    const ready = kind === 'airport' ? 'ready in 20 min' : kind === 'hotel' ? 'ready in 45 min' : kind === 'home' ? 'ready in 1:30' : 'no contact 22:00–06:00';
    work.push({
      kind: 'standby', start: w.from, end, label: SBY_LABEL[kind], sby: kind, ...(shift ? { shift } : {}), ...(at !== c.base ? { at } : {}),
      detail: `${SBY_LABEL[kind]} ${t(w.from)}–${t(w.to)} ${at} local, ${where} · ${ready}${w.calledAt !== undefined ? ` · called out ${t(w.calledAt)}` : ''}`,
    });
  }
  work.sort((a, b) => a.start - b.start);

  // Rest after each duty and journey (planned timeline), and the rest running now.
  const rest: CalBlock[] = [];
  const segs = segsOf(g, c);
  const restEnds = new Set<Minute>();
  const addRest = (start: Minute, end: Minute, at: string, why = '') => {
    restEnds.add(end);
    if (end <= start || end <= from || start >= to) return;
    const next = [...work, ...status].filter((w) => w.start >= start && w.start < end).reduce((m, w) => Math.min(m, w.start), end);
    if (next <= start) return;
    const away = at && at !== c.base;
    rest.push({ kind: 'rest', start, end: next, label: 'Rest', at: away ? at : undefined, minRest: end - start, ...(why ? { restWhy: why } : {}), detail: `Minimum rest until ${fmtDateTime(end)}${away ? ` at ${at}` : ''}` });
  };
  for (const s of segs) if (s.kind !== 'log' && s.rest > 0) addRest(s.end, s.end + s.rest, s.at, restReason(c, s));
  const lastLog = c.log.length ? c.log[c.log.length - 1] : undefined;
  // The rest running now when the plan has none ending then (same end = the planned one, possibly after a ticket).
  if (c.status !== 'joining' && c.restUntil > g.now && lastLog && !restEnds.has(c.restUntil) && !rest.some((r) => r.start <= g.now && r.end > g.now)) {
    addRest(lastLog.end, c.restUntil, locAtTime(c, segs, lastLog.end));
  }

  // Days off: base-local days with nothing on them (rest spilling into the morning is cut off the front).
  const busy = [...work, ...status];
  const off: CalBlock[] = [];
  const horizon = g.now + BAL.rosterHorizonDays * DAY;
  // Past days: where they last landed before the day (v0.28.3: their flown log, the roster and tickets), else where
  // the first movement after it left from (the timeline only knows where they are now).
  let moves: { std: Minute; from: string; sta: Minute; to: string }[] | null = null;
  const pastAt = (t: Minute): string => {
    if (!moves) {
      moves = [];
      for (const d of rosterOf(g, crewId, from - 3 * DAY, g.now + DAY)) {
        for (const f of dutyFlights(g, d)) if (f.status !== 'cancelled') moves.push({ std: f.std, from: f.from, sta: f.sta, to: f.to });
      }
      // v0.18 like the duties, only travel up to tomorrow: a ticket home from a trip next week (JFK–LIS) does not put
      // last week's days off at JFK.
      for (const f of travelOf(g, crewId)) if (f.status !== 'cancelled' && f.std <= g.now + DAY) moves.push({ std: f.std, from: f.from, sta: f.sta, to: f.to });
      // v0.28.3 (bmxgxup2yfy5k) the log of what they flew: a ticket or a duty already gone from the roster still says
      // where they were (LIS before EK 17 to DXB, not DXB the whole month).
      for (const fd of c.flown ?? []) for (const l of fd.legs) if (!moves.some((m) => m.std === l[3])) moves.push({ std: l[3], from: l[1], sta: l[4], to: l[2] });
      moves.sort((a, b) => a.std - b.std);
    }
    let last: (typeof moves)[number] | undefined;
    for (const m of moves) if (m.sta <= t) last = m; else break;
    // In the air at t (left, not landed): where it left from.
    const air = moves.find((m) => m.std <= t && m.sta > t);
    if (air) return air.from;
    return last?.to ?? moves.find((m) => m.std >= t)?.from ?? c.loc;
  };
  // v0.9 (§R): from the first day the v0.9 rules plan, a day off is a planned one; a published day with nothing on it is
  // rest the limits asked for; before, an old save's free days read as days off as they did.
  const v09 = g.dayPlan ? g.dayPlan.from : Infinity;
  const pub = g.dayPlan ? g.dayPlan.publishedTo : horizon;
  // Base-local days (k), each from its own local midnight: a clock change moves the day's UTC edges with it.
  const pubK = g.dayPlan ? dayIndex(c.base, pub) : Infinity;
  for (let k = dayIndex(c.base, from); midnight(c.base, k) < to; k++) {
    const d = midnight(c.base, k);
    const dEnd = midnight(c.base, k + 1);
    const day = { start: d, end: dEnd };
    const plannedOff = d >= v09 - 60 && !!c.off && offOn(c, k);
    if (busy.some((w) => overlaps(w, day)) && !(plannedOff && !busy.some((w) => w.kind !== 'standby' && overlaps(w, day)))) continue;
    let start = Math.max(d, from);
    for (const r of rest) if (r.start <= start && r.end > start) start = r.end;
    const end = Math.min(dEnd, to);
    if ((end - start < 6 * 60 && !plannedOff) || start >= end) continue;
    const at = start < g.now ? pastAt(start) : locAtTime(c, segs, start);
    const away = at !== c.base;
    if (d >= v09 - 60) {
      if (plannedOff) {
        const prot = k < pubK;
        off.push({
          kind: 'off', start, end, label: 'Day off', at: away ? at : undefined, planned: true, ...(prot ? { protected: true as const } : {}),
          detail: `Day off${away ? ` at ${at} (hotel)` : ' at home'}${prot ? ' (published): protected. Changing it costs morale.' : ' (not published yet)'}`,
        });
      } else if (k < pubK) {
        off.push({ kind: 'rest', start, end, label: 'Rest (limits)', at: away ? at : undefined, detail: 'No standby today: rest the duty limits ask for.' });
      } else off.push({ kind: 'off', start, end, label: 'Free', at: away ? at : undefined, planned: false, detail: `Roster out on ${fmtDay(publishDayOf(g, k))}: this month is not published yet.` });
      continue;
    }
    const planned = d < horizon;
    off.push({
      kind: 'off', start, end, label: planned ? 'Day off' : 'Free', at: away ? at : undefined, planned: false,
      detail: planned ? `Day off${away ? ` at ${at} (hotel)` : ' at home'}` : 'Not rostered yet (beyond the published roster)',
    });
  }
  const all = [...status, ...work, ...rest, ...off];
  return all.sort((a, b) => a.start - b.start || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

/**
 * v0.18.1 why a minimum rest is as long as it is (ORO.FTL.235): 14 h away after a time change of 4 h or more (CS
 * FTL.1.235(b)(3)) or after an augmented duty, else at least the duty, 12 h at home, 10 h away; +4 h after an extension.
 */
function restReason(c: CrewMember, s: { start: Minute; end: Minute; rest: number; at: string; aug: boolean; from?: string }): string {
  const H = 60;
  const home = s.at === c.base;
  const tz = home ? 0 : tzDeltaH(c.base, s.at, s.end);
  const duty = s.end - s.start;
  if (s.rest >= 14 * H && s.rest <= Math.max(duty, 14 * H) + 30 && !home && tz >= 4) return `${Math.round(tz)} h time change`;
  if (s.rest >= 14 * H && s.aug && s.rest <= Math.max(duty, 14 * H) + 30) return 'after an augmented duty';
  if (s.rest > (home ? 12 : 10) * H && Math.abs(s.rest - duty) <= 30) return 'as long as the duty';
  if (s.rest === (home ? 12 : 10) * H) return home ? '12 h at home' : '10 h away from base';
  return '';
}

function locAtTime(c: CrewMember, segs: ReturnType<typeof segsOf>, t: Minute): string {
  let at = c.loc;
  for (const s of segs) {
    if (s.end > t) break;
    if (s.kind !== 'log' && s.at) at = s.at;
  }
  return at;
}

// ---------- header ----------

export interface CrewTravelNow {
  kind: 'deadhead' | 'positioning';
  /** Our ticket (deadhead) or our own leg ridden (positioning). */
  flightId: string;
  /** Flight number of the leg now (airline 'TP 1342' or ours), its ends and times. */
  no: string;
  from: string;
  to: string;
  dep: Minute;
  arr: Minute;
  /** Journey ends (a connection: `to` is the hub, `dest` the final airport) and final arrival. */
  dest: string;
  end: Minute;
  phase: 'checkIn' | 'air' | 'connecting';
  /** v0.12.1 a seat on one of our own passenger flights (no ticket). */
  own?: true;
}

export interface CrewStatusView {
  /** Badge: 'Joining', 'Sick', 'Training', 'Deadheading', 'Positioning', 'On duty', 'Resting', 'Available', 'Leave'. */
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'info';
  /** Line with the right date: 'Joins 26 May 2027', 'Sick · back ~12 Mar', 'Training until 3 Apr 2027'… */
  text: string;
  /** When the state ends (null when open-ended). */
  until: Minute | null;
  /** A real rest after work (null while joining, sick, training or on leave: no fake "Rest until"). */
  restUntil: Minute | null;
  /** 'Joins' for crew still to join (with the future date), else 'Hired'. */
  startLabel: 'Joins' | 'Hired';
  startDate: Minute;
  /** Where they are now for 'Now at' and the list row: 'LIS', 'in the air CFU→LIS', 'FRA (connecting)'. */
  nowAt: string;
  /** Travelling as a passenger now (airline deadhead or riding our empty leg), else null. */
  travel: CrewTravelNow | null;
  /** v0.6: last day of a crew member on notice (resigned). */
  leaves?: Minute;
}

const arrow = (a: string, b: string) => `${a}→${b}`;

/** Tickets and rides per crew member, once per flight revision (membership only; times and status are read live). */
const travelIx = new WeakMap<GameState, { rev: number; by: Map<string, Flight[]> }>();
function travelOf(g: GameState, crewId: string): Flight[] {
  const rev = flightsRev(g);
  let ix = travelIx.get(g);
  if (!ix || ix.rev !== rev) {
    const by = new Map<string, Flight[]>();
    const add = (id: string, f: Flight) => (by.get(id) ?? by.set(id, []).get(id)!).push(f);
    for (const f of deadheadFlights(g)) for (const id of f.crewIds) add(id, f);
    for (const f of Object.values(g.flights)) for (const id of f.riders ?? []) add(id, f);
    travelIx.set(g, (ix = { rev, by }));
  }
  return ix.by.get(crewId) ?? [];
}

/** The journey carrying c now (check-in to arrival): an airline ticket or a ride on our own leg. Pure. */
export function crewTravelNow(g: GameState, c: CrewMember): CrewTravelNow | null {
  const now = g.now;
  const mine = travelOf(g, c.id);
  for (const f of mine) {
    if (f.kind !== 'deadhead' || f.status === 'cancelled' || f.sta <= now || f.std - BAL.deadheadCheckIn > now || !f.crewIds.includes(c.id)) continue;
    const legs = commercialItinerary(g, f);
    if (!legs.length) continue;
    const i = legs.findIndex((l) => l.arr > now);
    const l = legs[Math.max(0, i)];
    const phase = now < legs[0].dep ? 'checkIn' : now >= l.dep ? 'air' : 'connecting';
    return { kind: 'deadhead', flightId: f.id, no: l.no, from: l.from, to: l.to, dep: l.dep, arr: l.arr, dest: f.to, end: f.sta, phase };
  }
  for (const f of mine) {
    if (f.kind === 'deadhead' || !f.riders?.includes(c.id) || f.status === 'cancelled' || f.status === 'done') continue;
    const dep = f.atd ?? f.std;
    const arr = f.ata ?? f.eta ?? f.sta;
    if (dep - BAL.deadheadCheckIn > now || arr <= now) continue;
    const phase = f.status === 'enroute' ? 'air' : 'checkIn';
    return { kind: 'positioning', flightId: f.id, no: f.no, from: f.from, to: f.to, dep, arr, dest: f.to, end: arr, phase, ...(revenueRide(f) ? { own: true as const } : {}) };
  }
  return null;
}

function travelView(c: CrewMember, t: CrewTravelNow, base: Pick<CrewStatusView, 'startLabel' | 'startDate'>): CrewStatusView {
  const on = t.dest !== t.to ? ` · on to ${t.dest}` : '';
  const what = t.kind === 'deadhead' ? 'Deadheading' : 'Positioning';
  const ride = t.kind === 'positioning' ? `Riding ${t.no}` : t.no;
  // v0.12.1 a seat on our own passenger flight: no ticket.
  const own = t.own ? ' · own flight, no ticket' : '';
  const text =
    t.phase === 'air' ? `${ride} ${arrow(t.from, t.to)} · lands ${fmtTime(t.arr)}${on}${own}`
      : t.phase === 'connecting' ? `Connecting at ${t.from} · ${t.no} to ${t.to} dep ${fmtTime(t.dep)}`
        : `${what} · ${ride} ${arrow(t.from, t.to)} dep ${fmtTime(t.dep)}${on}${own}`;
  const nowAt = t.phase === 'air' ? `in the air ${arrow(t.from, t.to)}` : t.phase === 'connecting' ? `${t.from} (connecting)` : `${c.loc} (check-in)`;
  return { ...base, label: what, tone: 'info', text, until: t.end, restUntil: null, nowAt, travel: t };
}

/** Crew card header: status with the right date, start date wording, and rest only when it is a rest. Pure. */
export function crewStatusView(g: GameState, crewId: string): CrewStatusView {
  const v = statusView(g, crewId);
  const c = g.crew[crewId];
  // v0.6: crew on notice: the leave date on the status line.
  if (c?.notice) return { ...v, leaves: c.notice.leaves, text: `${v.text ? `${v.text} · ` : ''}Leaves ${fmtDay(c.notice.leaves - 1)}` };
  return v;
}

function statusView(g: GameState, crewId: string): CrewStatusView {
  const c = g.crew[crewId];
  if (!c) return { label: '—', tone: 'info', text: '', until: null, restUntil: null, startLabel: 'Hired', startDate: g.now, nowAt: '', travel: null };
  const joins = joinsAt(g, c);
  const startLabel: CrewStatusView['startLabel'] = joins !== null ? 'Joins' : 'Hired';
  const startDate = joins ?? Math.min(c.hired, g.now);
  const base = { startLabel, startDate, nowAt: c.loc, travel: null };
  if (joins !== null) return { ...base, label: 'Joining', tone: 'warn', text: `Joins ${fmtDate(joins)}`, until: joins, restUntil: null };
  const now = g.now;
  const block = c.blocks?.find((b) => b.from <= now && b.to > now);
  const why = block?.why ?? (c.status === 'sick' || c.status === 'training' || c.status === 'leave' ? c.status : null);
  if (why === 'sick') {
    const to = block?.to ?? null;
    return { ...base, label: 'Sick', tone: 'bad', text: to ? `Sick · back ~${fmtDay(to)}` : 'Sick', until: to, restUntil: null };
  }
  if (why === 'training') {
    const to = block?.to ?? g.training.find((x) => x.crewId === c.id)?.end ?? null;
    const cls = classBlockText(g, c.id, now, now + 1);
    if (cls) return { ...base, label: 'Training', tone: 'info', text: `${cls.label}${to ? ` · until ${fmtDay(to - 1)}` : ''}`, until: to, restUntil: null };
    return { ...base, label: 'Training', tone: 'info', text: to ? `${trainingWhat(g, c, now, now + 1)} until ${fmtDate(to)}` : 'Training', until: to, restUntil: null };
  }
  if (why === 'leave') {
    // v0.19.3 travelling home (or back out) on a leave day: where they are reads from the journey.
    const t = crewTravelNow(g, c);
    const leg = t ? ` · ${t.phase === 'air' ? `flying ${arrow(t.from, t.to)}` : `${t.no} ${arrow(t.from, t.to)} dep ${fmtTime(t.dep)}`}` : '';
    return { ...base, label: 'Leave', tone: 'info', text: `${block ? `On leave until ${fmtDate(block.to)}` : 'On leave'}${leg}`, until: block?.to ?? null, restUntil: null, ...(t ? { nowAt: travelView(c, t, base).nowAt, travel: t } : {}) };
  }
  // Travelling as a passenger (before the duty check: a ticket inside a duty still reads as travel).
  const travel = crewTravelNow(g, c);
  if (travel) return travelView(c, travel, base);
  const sickSoon = c.blocks?.find((b) => b.why === 'sick' && b.from > now && b.from < now + DAY);
  const duty = rosterOf(g, c.id, now, now + 1).find((d) => d.report <= now && d.release > now);
  if (c.status === 'onDuty' || duty) {
    const rel = duty?.release ?? null;
    return { ...base, label: 'On duty', tone: 'good', text: rel ? `On duty · release ${fmtTime(rel)}` : 'On duty', until: rel, restUntil: null };
  }
  // Round 4: the rest the timeline books (the gauge and the calendar read it: after an uncalled standby too), when the
  // crew record itself holds none, so the pill, 'Rest until' and the gauge agree.
  let restUntil = c.restUntil > now ? c.restUntil : null;
  if (restUntil === null) for (const s of segsOf(g, c)) if (s.kind !== 'log' && s.rest > 0 && s.end <= now && s.end + s.rest > now) restUntil = Math.max(restUntil ?? 0, s.end + s.rest);
  if (sickSoon) return { ...base, label: 'Sick', tone: 'bad', text: `Off sick from ${fmtDay(sickSoon.from)} · back ~${fmtDay(sickSoon.to)}`, until: sickSoon.to, restUntil };
  if (restUntil) return { ...base, label: 'Resting', tone: 'info', text: `Resting until ${fmtDateTime(restUntil)}${c.loc !== c.base ? ` at ${c.loc}` : ''}`, until: restUntil, restUntil };
  const next = rosterOf(g, c.id, now, rosterHorizon(g)).find((d) => d.report > now);
  return { ...base, label: 'Available', tone: 'good', text: next ? `Next duty ${fmtDateTime(next.report)}` : `Available at ${c.loc}`, until: null, restUntil: null };
}
