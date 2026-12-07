// v0.27.4 the Ops screen (the player: "like the OCC ... those rooms filled with screens", and an MCC tab for "anything
// maintenance related"). The pure parts: what each wall card shows, read from the game as it stands. No React.

import { C_HUBS } from '../../../data/mro';
import { typeOf, isPilot } from '../../../engine/core/perf';
import { DAY, dayStart } from '../../../engine/core/time';
import { techReliability } from '../../../engine/core/techLog';
import type { Aircraft, CrewMember, CrewStatus, Flight, GameState, MaintenanceEvent, Minute, MonthKey, TechCause } from '../../../engine/core/types';
import { checkStatus } from '../../../engine/ops/maintenance';

// ---------- OCC ----------

export type AcState = 'air' | 'ground' | 'check' | 'aog' | 'away';

export interface WallStats {
  fleet: number;
  air: number;
  ground: number;
  check: number;
  aog: number;
  /** Revenue legs landed today and on time of those. */
  landed: number;
  onTime: number;
  /** Legs still to leave today (UTC day). */
  toGo: number;
  cancelledToday: number;
}

const inService = (a: Aircraft) => a.status !== 'delivering' && a.status !== 'stored' && a.status !== 'leasedOut';
const isRev = (f: Flight) => f.kind === 'revenue' || f.kind === 'techstop';
const opLeg = (f: Flight) => f.kind !== 'deadhead' && !!f.aircraftId;
/** Off blocks within 15 min of the schedule (the strip's rule). */
const onTimeLeg = (f: Flight) => (f.atd ?? f.std + f.delay) - f.std <= 15;

/** The whole wall's headline numbers. Pure. */
export function wallStats(g: GameState): WallStats {
  const s: WallStats = { fleet: 0, air: 0, ground: 0, check: 0, aog: 0, landed: 0, onTime: 0, toGo: 0, cancelledToday: 0 };
  for (const a of Object.values(g.fleet)) {
    if (!inService(a)) continue;
    s.fleet++;
    const st = acState(g, a);
    if (st === 'air') s.air++;
    else if (st === 'check') s.check++;
    else if (st === 'aog') s.aog++;
    else s.ground++;
  }
  const today = dayStart(g.now);
  for (const f of Object.values(g.flights)) {
    if (!opLeg(f)) continue;
    if (f.status === 'done' && isRev(f) && (f.ata ?? f.sta) >= today && (f.ata ?? f.sta) <= g.now) {
      s.landed++;
      if (onTimeLeg(f)) s.onTime++;
    }
    if (f.status === 'scheduled' && f.std + f.delay >= g.now && f.std + f.delay < today + DAY) s.toGo++;
    if (f.status === 'cancelled' && isRev(f) && f.std >= today && f.std < today + DAY) s.cancelledToday++;
  }
  return s;
}

/** What an aircraft is doing, in one word. Pure. */
export function acState(g: GameState, a: Aircraft): AcState {
  if (!inService(a)) return 'away';
  if (a.status === 'aog') return 'aog';
  if (a.status === 'maintenance') return 'check';
  if (a.status === 'flying' || (a.flightId && g.flights[a.flightId]?.status === 'enroute')) return 'air';
  return 'ground';
}

export interface FleetRow {
  id: string;
  reg: string;
  type: string;
  state: AcState;
  /** Where it is ('LIS'), or the leg it flies ('DSS→LOS'). */
  where: string;
  /** In the air: share of the leg flown (0–1); in a check or AOG: share of the work done. */
  progress: number | null;
  /** Landing, release or next departure time, and what it is. */
  next: { t: Minute; what: 'lands' | 'leaves' | 'back' } | null;
  /** Next leg ('LIS→MAD'), when on the ground. */
  nextLeg?: string;
  /** Minutes late on the current or next leg (0 on time). */
  late: number;
}

/** One line per aircraft in service, AOG first, then by registration (each keeps its place). Pure. */
export function fleetRows(g: GameState): FleetRow[] {
  const nextLeg = new Map<string, Flight>();
  for (const f of Object.values(g.flights)) {
    if (!opLeg(f) || f.status !== 'scheduled') continue;
    const cur = nextLeg.get(f.aircraftId!);
    if (!cur || f.std < cur.std) nextLeg.set(f.aircraftId!, f);
  }
  const rows: FleetRow[] = [];
  for (const a of Object.values(g.fleet)) {
    if (!inService(a)) continue;
    const state = acState(g, a);
    const row: FleetRow = { id: a.id, reg: a.reg, type: typeOf(a.typeId).name, state, where: a.at, progress: null, next: null, late: 0 };
    const nx = nextLeg.get(a.id);
    if (state === 'air' && a.flightId && g.flights[a.flightId]) {
      const f = g.flights[a.flightId];
      const dep = f.atd ?? f.std + f.delay;
      const arr = f.eta ?? dep + (f.sta - f.std);
      row.where = `${f.from}→${f.to}`;
      row.progress = clamp01((g.now - dep) / Math.max(1, arr - dep));
      row.next = { t: arr, what: 'lands' };
      row.late = Math.max(0, Math.round(arr - f.sta));
    } else if ((state === 'check' || state === 'aog') && a.maintId && g.maintenance[a.maintId]) {
      const m = g.maintenance[a.maintId];
      row.progress = clamp01((g.now - m.start) / Math.max(1, m.end - m.start));
      row.next = { t: m.end, what: 'back' };
    } else if (nx) {
      row.next = { t: nx.std + nx.delay, what: 'leaves' };
      row.nextLeg = `${nx.from}→${nx.to}`;
      row.late = Math.max(0, nx.delay);
    }
    rows.push(row);
  }
  // v0.28.2 (player: the panels flicker) each aircraft keeps its line: AOG on top, then by registration (the icon and
  // the bar show the state). Sorting by state and time moved every line at each take-off and landing.
  return rows.sort((a, b) => (a.state === 'aog' ? 0 : 1) - (b.state === 'aog' ? 0 : 1) || (a.reg < b.reg ? -1 : a.reg > b.reg ? 1 : 0));
}

export type BoardStatus = 'onTime' | 'late' | 'boarding' | 'gone' | 'cancelled';

export interface BoardRow {
  id: string;
  t: Minute;
  /** Scheduled time when it moved. */
  sched: Minute;
  no: string;
  from: string;
  to: string;
  reg: string;
  kind: 'pax' | 'empty';
  status: BoardStatus;
  late: number;
}

/** The departures board: legs leaving from 30 min ago to `hours` ahead, by expected time. Pure. */
export function departures(g: GameState, hours = 8, max = 12): BoardRow[] {
  const rows: BoardRow[] = [];
  for (const f of Object.values(g.flights)) {
    if (!opLeg(f)) continue;
    const t = f.atd ?? f.std + f.delay;
    if (t < g.now - 30 || t > g.now + hours * 60) continue;
    if (f.status === 'done' && (f.ata ?? f.sta) < g.now) continue;
    const late = Math.max(0, Math.round(t - f.std));
    const status: BoardStatus = f.status === 'cancelled' ? 'cancelled' : f.status !== 'scheduled' ? 'gone' : t - g.now <= 40 ? 'boarding' : late > 15 ? 'late' : 'onTime';
    rows.push({ id: f.id, t, sched: f.std, no: f.no, from: f.from, to: f.to, reg: g.fleet[f.aircraftId!]?.reg ?? '', kind: isRev(f) ? 'pax' : 'empty', status, late });
  }
  return rows.sort((a, b) => a.t - b.t || (a.no < b.no ? -1 : 1)).slice(0, max);
}

// ---------- crew ----------

export type CrewBucket = 'duty' | 'rest' | 'ready' | 'off' | 'sick' | 'leave' | 'training';

export const CREW_BUCKETS: CrewBucket[] = ['duty', 'rest', 'ready', 'off', 'training', 'leave', 'sick'];

const BUCKET_OF: Record<CrewStatus, CrewBucket> = {
  onDuty: 'duty', resting: 'rest', available: 'ready', off: 'off', sick: 'sick', leave: 'leave', training: 'training', joining: 'training',
};

export interface CrewPulse {
  total: number;
  pilots: Record<CrewBucket, number>;
  cabin: Record<CrewBucket, number>;
  /** Away from home base now (on a trip or a tour). */
  away: number;
  /** Who is sick, on leave or training, soonest back first. */
  out: { id: string; name: string; role: string; bucket: 'sick' | 'leave' | 'training'; until: Minute | null }[];
}

const zero = (): Record<CrewBucket, number> => ({ duty: 0, rest: 0, ready: 0, off: 0, sick: 0, leave: 0, training: 0 });

/** Crew by what they are doing now, pilots and cabin apart. Pure. */
export function crewPulse(g: GameState): CrewPulse {
  const p: CrewPulse = { total: 0, pilots: zero(), cabin: zero(), away: 0, out: [] };
  for (const c of Object.values(g.crew)) {
    p.total++;
    const b = BUCKET_OF[c.status] ?? 'off';
    (isPilot(c.role) ? p.pilots : p.cabin)[b]++;
    if (c.loc !== c.base) p.away++;
    if (b === 'sick' || b === 'leave' || b === 'training') p.out.push({ id: c.id, name: `${c.first} ${c.last}`, role: c.role, bucket: b, until: blockEnd(c, g.now) });
  }
  p.out.sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity) || (a.name < b.name ? -1 : 1));
  return p;
}

/** The end of the block a crew member is in now (sick, leave, training), else null. Pure. */
function blockEnd(c: CrewMember, now: Minute): Minute | null {
  let end: Minute | null = null;
  for (const b of c.blocks ?? []) if (b.from <= now && b.to > now && (end === null || b.to > end)) end = b.to;
  return end;
}

// ---------- far bases ----------

export interface BaseRow {
  id: string;
  base: string;
  client: string;
  reg: string;
  /** Crew on station now. */
  crew: number;
  sets: number;
  start: Minute;
  end: Minute;
  /** The next crew change (a tour period's end) still ahead, before the base closes. */
  change: Minute | null;
}

/** Crew bases running or about to open. Pure. */
export function baseRows(g: GameState): BaseRow[] {
  const rows: BaseRow[] = [];
  for (const d of Object.values(g.deployments)) {
    if (d.end <= g.now || d.start > g.now + 14 * DAY) continue;
    const k = g.contracts[d.contractId];
    // A base whose job was cancelled or finished early (its deployment keeps the old end).
    if (!k || k.status === 'cancelled' || k.status === 'completed') continue;
    let change: Minute | null = null;
    const crew = new Set<string>();
    for (const id of d.pairingIds) {
      const p = g.pairings[id];
      if (!p?.tour || p.status === 'broken') continue;
      if (p.tour.to > g.now && p.tour.to < d.end && (change === null || p.tour.to < change)) change = p.tour.to;
      if (p.tour.from <= g.now && p.tour.to > g.now) for (const s of p.slots) if (s.crewId && g.crew[s.crewId]?.loc === d.base) crew.add(s.crewId);
    }
    rows.push({ id: d.id, base: d.base, client: k ? g.clients[k.clientId]?.name ?? '' : '', reg: g.fleet[d.aircraftId]?.reg ?? '', crew: crew.size, sets: d.setsOnStation, start: d.start, end: d.end, change });
  }
  return rows.sort((a, b) => a.start - b.start);
}

// ---------- MCC ----------

export interface CheckRow {
  id: string;
  reg: string;
  type: string;
  state: AcState;
  aUsed: number;
  cUsed: number;
  aDue: Minute;
  cDue: Minute;
  aHoursLeft: number;
  cHoursLeft: number;
  nextA: MaintenanceEvent | null;
  nextC: MaintenanceEvent | null;
  /** Open (deferred) defects, 0–1. */
  defects: number;
  grounded: boolean;
  /** Leased out dry: the lessee does the line and A-checks. */
  out: boolean;
}

/** Every aircraft's check clocks, the most urgent first. Pure. */
export function checkRows(g: GameState): CheckRow[] {
  const rows: CheckRow[] = [];
  for (const a of Object.values(g.fleet)) {
    if (a.status === 'delivering' || a.status === 'stored') continue;
    let cs;
    try {
      cs = checkStatus(g, a);
    } catch {
      continue;
    }
    rows.push({
      id: a.id, reg: a.reg, type: typeOf(a.typeId).name, state: acState(g, a), aUsed: cs.aUsed, cUsed: cs.cUsed, aDue: cs.aDue, cDue: cs.cDue,
      aHoursLeft: cs.aHoursLeft, cHoursLeft: cs.cHoursLeft, nextA: cs.nextA ? g.maintenance[cs.nextA] ?? null : null, nextC: cs.nextC ? g.maintenance[cs.nextC] ?? null : null,
      defects: clamp01(a.maint.deferred), grounded: cs.grounded, out: a.status === 'leasedOut',
    });
  }
  const urgency = (r: CheckRow) => Math.max(r.nextA ? 0 : r.aUsed, r.nextC ? 0 : r.cUsed);
  return rows.sort((a, b) => urgency(b) - urgency(a) || (a.reg < b.reg ? -1 : 1));
}

/** Work in the hangar now and booked ahead, in start order. Pure. */
export function hangarWork(g: GameState, days = 90): { now: MaintenanceEvent[]; ahead: MaintenanceEvent[] } {
  const now: MaintenanceEvent[] = [];
  const ahead: MaintenanceEvent[] = [];
  for (const m of Object.values(g.maintenance)) {
    if (!g.fleet[m.aircraftId]) continue;
    if (m.status === 'inWork') now.push(m);
    else if (m.status === 'planned' && m.start < g.now + days * DAY) ahead.push(m);
  }
  const by = (a: MaintenanceEvent, b: MaintenanceEvent) => a.start - b.start || (a.id < b.id ? -1 : 1);
  return { now: now.sort((a, b) => a.end - b.end || (a.id < b.id ? -1 : 1)), ahead: ahead.sort(by) };
}

export interface SpendMonth {
  month: MonthKey;
  /** Checks, and line maintenance with AOG repairs and the programme's fees (both positive: money spent). */
  checks: number;
  line: number;
}

/** Maintenance spend by month: the last `n` closed months and this one. Pure. */
export function spendByMonth(g: GameState, n = 6): SpendMonth[] {
  const list = [...g.finance.history.slice(-n), g.finance.current];
  return list.map((m) => ({ month: m.month, checks: Math.max(0, -(m.lines.checks ?? 0)), line: Math.max(0, -(m.lines.maintenance ?? 0)) }));
}

export interface Finding {
  t: Minute;
  reg: string;
  no: string;
  cause: TechCause;
  /** Minutes late (null: the leg was cancelled). */
  late: number | null;
}

/** Technical failures of the last `days` days, newest first (the tech log). Pure. */
export function findings(g: GameState, days = 90, max = 8): Finding[] {
  const from = g.now - days * DAY;
  const out: Finding[] = [];
  for (const f of g.stats.techFails ?? []) {
    if (f.t < from) continue;
    out.push({ t: f.t, reg: g.fleet[f.ac]?.reg ?? f.ac, no: f.no, cause: f.cause, late: f.late ?? null });
  }
  return out.sort((a, b) => b.t - a.t).slice(0, max);
}

/** Technical dispatch reliability, last 30 and 90 days (null under the minimum sample). Pure. */
export const reliability = (g: GameState) => ({ d30: techReliability(g, 30).pct, d90: techReliability(g, 90).pct });

/** The C-check hubs for the fleet's type families (each hub once, the families it serves). Pure. */
export function fleetHubs(g: GameState): { code: string; name: string; city: string; price: number; families: string[] }[] {
  const fams = new Set<string>();
  for (const a of Object.values(g.fleet)) fams.add(typeOf(a.typeId).family);
  const out = new Map<string, { code: string; name: string; city: string; price: number; families: string[] }>();
  for (const fam of fams) {
    for (const h of C_HUBS[fam as keyof typeof C_HUBS] ?? []) {
      const cur = out.get(h.code) ?? { ...h, families: [] };
      cur.families.push(fam);
      out.set(h.code, cur);
    }
  }
  return [...out.values()].sort((a, b) => a.price - b.price || (a.code < b.code ? -1 : 1));
}

export interface WorldRow {
  id: string;
  title: string;
  at: string;
  kind: string;
  start: Minute;
  end: Minute;
  /** Live now (else coming). */
  live: boolean;
  /** Airspace or an airport closed. */
  closed: boolean;
}

/** World events live now or starting within two days, live first. Pure. */
export function worldRows(g: GameState, max = 5): WorldRow[] {
  const out: WorldRow[] = [];
  for (const e of g.world?.events ?? []) {
    if (e.done || e.end <= g.now || e.start > g.now + 2 * DAY) continue;
    const live = e.start <= g.now;
    out.push({ id: e.id, title: e.title, at: e.at, kind: e.kind, start: e.start, end: e.end, live, closed: !!e.closed || (e.airportClosedUntil ?? 0) > g.now });
  }
  return out.sort((a, b) => Number(b.live) - Number(a.live) || Number(b.closed) - Number(a.closed) || a.start - b.start).slice(0, max);
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0));
