// v0.7.4 crew planning by aircraft type family: crew SETS (one full crew for one aircraft) needed, complete now and
// with the joiners, per role have / needed / joining / away / short or over, cabin crew on several types counted once,
// and the round-up hire that completes the sets. Sets count only our own crew: an aircraft away on a dry lease needs
// none, and the client's cabin crew on a v0.8 mixed-crew contract fly their seats. Pure.

import { ACMI_TYPES, type RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { isPilot, typeOf } from '../core/perf';
import { DAY, toDate } from '../core/time';
import type { Aircraft, Contract, GameState, Minute, Role } from '../core/types';
import { dropClientSeats } from './clientCrew';
import { restOf } from './restPlan';
import { conversionClasses, ratingsLost } from './conversion';
import { crewExtraFor, rolesWithExtra } from './extraSeats';
import { farBase, patternSets, reserveCarrier, reserveRoles, setsStaying } from './farBase';
import { payFor } from './generate';
import { hireQuote, type HireRequest } from './hr';

export const SET_ROLES: Role[] = ['CPT', 'FO', 'PUR', 'CC'];

/**
 * v0.9 the Planning view's one line on why 5 sets per aircraft still holds with v0.9 rostering (UPDATE-0.9.md §R.7):
 * ≈ 30.4 − 9 off − 2.3 leave − ≈ 1 sick/training ≈ 18 work days a person a month; 5 sets give ≈ 90 crew-days per seat
 * against 30–45 flying days, the rest is standby.
 */
export const SETS_WHY = 'At home 5 sets per aircraft Apr–Oct and 4 Nov–Mar (more when it flies more): each person has 8–10 days off a month in 2–3-day blocks and 4 weeks’ leave; every other day is flying or standby.';

/** v0.9 fix: the Planning view's line for a fleet with a detached aircraft (replaces 'its sets on station plus 2 at base'). */
export const SETS_DETACHED = 'A detached aircraft needs its sets on station plus one in five for leave and change-overs.';

/** v0.18.2 crew sizing by the flying (the player: "all crew have very little flying hours"). */
export const SIZING = {
  /** Leave, sickness, courses and tour change-overs on top of the sets that fly (one in five). */
  reserve: 1.2,
  /** Duties a set at home flies in a month (the rest: days off, home standby, leave). */
  homeDutiesMonth: 15,
  /** Block hours a person flies in a month at most when sizing (100 h in 28 days is the legal limit). */
  bhMonth: 85,
  /**
   * Sets an aircraft at home keeps whatever it flies: its charters come at a few days' notice (bots 1–2 with 3 or 4:
   * twice the red alarms and sub-charters). More when its duties or hours need them.
   */
  homeMin: 5,
};

/**
 * v0.9 fix: crew sets an aircraft on a deployment needs: its sets on station (their days off are taken at the hotel,
 * inside the tour) plus a fifth for leave, sickness and the change-overs (the same 1.20 as the home rule). v0.18.2 no
 * longer at least the home base's 5 (3 sets on station kept 5: two sets idle at home). Pure.
 */
export const setsForStation = (onStation: number): number => Math.max(1, Math.ceil(onStation * SIZING.reserve - 1e-9));

/**
 * v0.18.2 the flying each aircraft does away from a deployment, in duties and block hours a month: the larger of the
 * last 28 days flown, the next 28 days planned (duties) and days 28–60 ahead (signed legs, a day with a departure as a
 * duty). Pure.
 */
export function homeFlying(g: GameState): Map<string, { duties: number; bh: number }> {
  const past = new Map<string, [number, number]>();
  const next = new Map<string, [number, number]>();
  const far = new Map<string, Set<number>>();
  const farBh = new Map<string, number>();
  const add = (m: Map<string, [number, number]>, id: string, n: number, bh: number) => {
    const x = m.get(id) ?? [0, 0];
    x[0] += n;
    x[1] += bh;
    m.set(id, x);
  };
  const h = 28 * DAY;
  for (const p of Object.values(g.pairings)) {
    if (!p.aircraftId || p.deploymentId) continue;
    for (const id of p.dutyIds) {
      const d = g.duties[id];
      if (!d || d.report < g.now - h || d.report >= g.now + h || !d.sectors) continue;
      let bh = 0;
      for (const fid of d.flightIds) bh += g.flights[fid]?.block ?? 0;
      add(d.report < g.now ? past : next, p.aircraftId, 1, bh / 60);
    }
  }
  for (const f of Object.values(g.flights)) {
    if (!f.aircraftId || f.kind === 'deadhead' || f.status === 'cancelled' || f.std < g.now + h || f.std >= g.now + WINDOW) continue;
    const k = f.contractId ? g.contracts[f.contractId] : undefined;
    if (k?.pattern.kind === 'base') continue;
    const days = far.get(f.aircraftId) ?? new Set<number>();
    days.add(Math.floor(f.std / DAY));
    far.set(f.aircraftId, days);
    farBh.set(f.aircraftId, (farBh.get(f.aircraftId) ?? 0) + f.block / 60);
  }
  const out = new Map<string, { duties: number; bh: number }>();
  const month = 30.44 / 28;
  const farMonth = 30.44 / ((WINDOW - h) / DAY);
  for (const id of new Set([...past.keys(), ...next.keys(), ...far.keys()])) {
    const a = past.get(id) ?? [0, 0];
    const b = next.get(id) ?? [0, 0];
    out.set(id, {
      duties: Math.max(a[0], b[0]) * month || (far.get(id)?.size ?? 0) * farMonth,
      bh: Math.max(a[1] * month, b[1] * month, (farBh.get(id) ?? 0) * farMonth),
    });
  }
  return out;
}

/**
 * v0.27 (FINAL3 F1: Planning asked to hire while crew sat idle) the home floor by type and season: the sets an aircraft
 * at home keeps for the charters that come at a few days' notice, whatever it flies: 5 in the busy months and 4 in the
 * quiet ones (November to March: the charter market runs at about two thirds of its summer load). Per body: a
 * widebody keeps the same this round (4 and 3 broke the dual-rated fleet checks, and no bot flies widebodies at home
 * to tune it on). The quiet floor holds only
 * while the months `lookAhead` on (what hires take to join) are quiet too, so hires for the spring are asked for in time.
 */
export const HOME_FLOOR = { narrow: { busy: 5, quiet: 4 }, wide: { busy: 5, quiet: 4 }, quietMonths: [10, 11, 0, 1, 2] as number[], lookAhead: 60 * DAY };

/** v0.27 the home floor for an aircraft of `typeId` at `t` (HOME_FLOOR). Pure. */
export function homeFloor(typeId: string | undefined, t: Minute): number {
  const f = typeId && ACMI_TYPES[typeId] && typeOf(typeId).body === 'wide' ? HOME_FLOOR.wide : HOME_FLOOR.narrow;
  const quiet = (m: Minute) => HOME_FLOOR.quietMonths.includes(toDate(m).getUTCMonth());
  return quiet(t) && quiet(t + HOME_FLOOR.lookAhead) ? f.quiet : f.busy;
}

/**
 * v0.18.2 sets an aircraft based at home needs for its flying (was 5 whatever it flew): at least the home floor (v0.27
 * by type and season: homeFloor; `floor` defaults to SIZING.homeMin). Pure.
 */
export function setsForHome(fly: { duties: number; bh: number } | undefined, floor: number = SIZING.homeMin): number {
  if (!fly) return floor;
  return Math.max(floor, Math.ceil((fly.duties * SIZING.reserve) / SIZING.homeDutiesMonth - 1e-9), Math.ceil((fly.bh * SIZING.reserve) / SIZING.bhMonth - 1e-9));
}

export interface SetRole {
  role: Role;
  /** Crew in one set (may be fractional on a mixed family: an A320 and an A321 need different cabin crews). */
  perSet: number;
  /** For all the sets needed. */
  need: number;
  /** On the books for this family and staying (incl. joining, sick, on leave, training); each person counted once. */
  have: number;
  /** Of `have`: hired, not yet joined; v0.23 and people in a class onto this family (`inClass` of them). */
  joining: number;
  /** v0.23 of `joining`: in a booked or running class onto this family (they fly it when the course ends). */
  inClass: number;
  /** v0.30.3 of `joining`: on a command (purser) course on this family, counted in the rank it ends in. */
  up: number;
  /** v0.30.3 converting in: `inClass` + `up` (in `have`). */
  convIn: number;
  /** v0.30.3 converting out, not in `have`: going to a class on another type, or up a rank. */
  convOut: number;
  /** Of `have`: sick, on leave or in training now. */
  away: number;
  /** Of `have`: cabin crew (or pilots) who also hold another fleet type, counted here once. */
  shared: number;
  /** have − need after seniors fill junior seats (purser → cabin crew): < 0 short, > 0 over. */
  balance: number;
  /**
   * v0.11.2 seats of this role in the sets needed that spare seniors fill (pursers in cabin crew seats; counted in
   * `balance`); on the senior role, how many of its spare fill them.
   */
  covered: number;
  /** v0.11.2 crew in one set with the client's own cabin crew seats as ours (whole sets for the round-up). */
  perSetAll: number;
}

export interface TypeSet {
  typeId: string;
  short: string;
  aircraft: number;
  /** One set for this type: 'CPT 1 · FO 1 · PUR 1 · CC 3'. */
  set: Partial<Record<Role, number>>;
}

export interface FamilyPlan {
  family: RatingFamily;
  label: string;
  aircraft: number;
  types: TypeSet[];
  /** Sets per aircraft (5 normally; more for an aircraft on a deployment). */
  setsPerAircraft: number;
  setsNeeded: number;
  /** Complete sets with the crew working now (not joining); with the joiners. */
  setsNow: number;
  setsComplete: number;
  /** The role that decides the complete sets (null with no need). */
  limiting: Role | null;
  /** Extra pilots in the set (a third FO, or a second CPT + FO) because the fleet flies long (augmented) days. */
  augmented: boolean;
  /** v0.8 cabin crew places in the sets needed that clients' own cabin crew fly (mixed-crew contracts; not ours to staff). */
  clientCabin: number;
  /** v0.8 aircraft away on a dry lease (the lessee's crews fly them): no sets. */
  dryLeased: number;
  /** v0.30.7 of those, back within DRY_KEEP.days: their sets are kept. */
  dryKept: number;
  roles: SetRole[];
  /** v0.9: 'Short: 2 CPT, 1 PUR, 2 CC' / 'Complete · 2 spare' (the tiles above show the rest). */
  verdict: string;
  /**
   * v0.11 crew counted here who also hold another fleet type (a backup there; counted here only). `spill`: crew hired
   * for `family` counted here because it has all it needs.
   */
  alsoRated: Backup[];
  /** v0.11 crew counted in another family who also hold this one (a backup here; counted there only). `spill`: hired here. */
  backupFrom: Backup[];
}

const LABEL: Record<RatingFamily, string> = {
  A320: 'A320 family', B737: '737', 'B757/767': '757/767', 'A330/340': 'A330/A340', B777: '777', B787: '787', A350: 'A350', A380: 'A380', B747: '747',
};
export const familyName = (f: RatingFamily) => LABEL[f];

const count = (roles: Role[]) => roles.reduce<Partial<Record<Role, number>>>((m, r) => ((m[r] = (m[r] ?? 0) + 1), m), {});

/**
 * Augmented share of an aircraft's duties over the next 30 days and the most pilots any of them needs (1 → 3 pilots, 2 → 4).
 * v0.12.1 by pairing: a crew whose trip or tour has one augmented duty carries its relief pilots on every duty of it (the
 * seats are the pairing's), so all its duties count. Seed 4 --b744 --aug: four 747 sets at Jeddah, each with two
 * captains for its Bangalore days, were counted as 40 % augmented: 7 captains needed for the 8 on station, the tours
 * short and the legs sub-chartered or cancelled.
 */
function augOf(g: GameState, aircraftId: string): { share: number; level: 0 | 1 | 2 } {
  let n = 0;
  let a = 0;
  let level: 0 | 1 | 2 = 0;
  const to = g.now + 30 * DAY;
  // v0.12.1 a base signed ahead flies its relief pilots on every tour from its first day, but its duties roll in only
  // 28 days ahead: until then its programme says (rated widebody pilots take 40–60 days to hire; seed 4's 747 at Jeddah
  // hired its second captains the day the base started).
  const ac = g.fleet[aircraftId];
  let based = false;
  for (const k of Object.values(g.contracts)) {
    if ((k.status !== 'signed' && k.status !== 'active') || k.pattern.kind !== 'base' || k.end <= g.now || k.start > g.now + WINDOW || !k.aircraftIds.includes(aircraftId) || !ac) continue;
    const lv = baseAug(g, k, ac);
    if (lv > level) level = lv;
    if (lv) based = true;
  }
  for (const p of Object.values(g.pairings)) {
    if (p.aircraftId !== aircraftId || p.status === 'done' || p.status === 'broken') continue;
    let k = 0;
    let lv = 0;
    for (const id of p.dutyIds) {
      const d = g.duties[id];
      if (!d) continue;
      lv = Math.max(lv, d.augment);
      if (!d.done && d.report <= to) k++;
    }
    n += k;
    if (lv > 0 && k) {
      a += k;
      if (lv > level) level = lv as 1 | 2;
    }
  }
  return { share: based ? 1 : n ? a / n : 0, level };
}

/** The planning window: signed work over the next 60 days shapes each aircraft's crew. */
const WINDOW = 60 * DAY;
/** v0.18.2 a base signed this far ahead holds its crew already (hires join in 30–60 days). */
const AHEAD = 90 * DAY;

/** v0.12.1 the relief pilots a base programme's longest days need on an aircraft (0–2), memoised per game. */
const baseAugMemo = new WeakMap<GameState, Map<string, 0 | 1 | 2>>();
function baseAug(g: GameState, k: Contract, ac: Aircraft): 0 | 1 | 2 {
  const rest = restOf(g, ac.id);
  const key = `${k.id}:${ac.id}:${ac.typeId}:${g.company.approvals.includes('augmented')}:${JSON.stringify(rest)}`;
  let m = baseAugMemo.get(g);
  if (!m) baseAugMemo.set(g, (m = new Map()));
  let lv = m.get(key);
  if (lv === undefined) m.set(key, (lv = programmeAugHook(g, k, ac)));
  return lv;
}

/** Hook (contracts/offers.ts: the programme's longest chains through dutyNeed): the relief pilots a contract's days need. */
let programmeAugHook: (g: GameState, k: Contract, ac: Aircraft) => 0 | 1 | 2 = () => 0;
export function setProgrammeAugHook(f: typeof programmeAugHook): void {
  programmeAugHook = f;
}

/**
 * v0.8 an aircraft away on a dry lease out: from its delivery ferry's departure until the lease ends (status
 * 'leasedOut' while the lessee has it). The lessee's crews fly it; once the lease ends it needs our crews again.
 */
export function awayOnDryLease(g: GameState, ac: Aircraft): boolean {
  if (ac.status === 'leasedOut') return true;
  for (const k of Object.values(g.contracts)) {
    if (!k.dry || (k.status !== 'signed' && k.status !== 'active') || k.dry.returnedAt !== undefined || !k.aircraftIds.includes(ac.id)) continue;
    if (k.dry.leasedAt !== undefined) return true;
    if (k.dry.outIds.some((id) => { const f = g.flights[id]; return !!f && (f.status === 'enroute' || f.status === 'done'); })) return true;
  }
  return false;
}

/** v0.30.7 when an aircraft away on a dry lease comes back (the lease's end), or null when not known. Pure. */
export function dryLeaseBack(g: GameState, ac: Aircraft): Minute | null {
  for (const k of Object.values(g.contracts)) {
    if (!k.dry || (k.status !== 'signed' && k.status !== 'active') || k.dry.returnedAt !== undefined || !k.aircraftIds.includes(ac.id)) continue;
    return k.end;
  }
  return null;
}

/**
 * v0.30.7 an aircraft out on a dry lease that is back within this many days keeps its crew sets: the crew are kept
 * for its return (they take 30 to 60 days to hire and rate). Before, its sets dropped while it was away, the planning
 * screen read 'spare' and the crew desk hired again once it was back.
 */
export const DRY_KEEP = { days: 180 };

/** v0.30.7 away on a dry lease and back within DRY_KEEP.days (its sets are kept). Pure. */
export function dryKeptFor(g: GameState, ac: Aircraft): boolean {
  const back = dryLeaseBack(g, ac);
  return back !== null && back - g.now <= DRY_KEEP.days * DAY;
}

/**
 * v0.8 per role, the cabin crew a client's own crew fly on this aircraft, averaged over the planning window: each
 * mixed-crew contract's seats (CC first, the purser only when their senior leads) for the share of the window it
 * covers. Pure.
 */
function clientSeatsOf(g: GameState, aircraftId: string, roles: Role[]): Partial<Record<Role, number>> {
  const out: Partial<Record<Role, number>> = {};
  const from = g.now;
  const to = g.now + WINDOW;
  let covered = 0;
  for (const k of Object.values(g.contracts)) {
    const cc = k.requirements.clientCabin;
    if (!cc || cc.n <= 0 || (k.status !== 'signed' && k.status !== 'active') || !k.aircraftIds.includes(aircraftId)) continue;
    const span = Math.min(k.end, to) - Math.max(k.start, from);
    if (span <= 0) continue;
    const share = Math.min(span / WINDOW, 1 - covered);
    if (share <= 0) break;
    covered += share;
    const ours = count(dropClientSeats(roles.map((role) => ({ role })), cc).map((x) => x.role));
    const all = count(roles);
    for (const r of SET_ROLES) {
      const d = (all[r] ?? 0) - (ours[r] ?? 0);
      if (d > 0) out[r] = (out[r] ?? 0) + d * share;
    }
  }
  return out;
}

/**
 * Needs per family: aircraft, sets and the crew per role (each aircraft's complement × its sets, plus relief pilots).
 * v0.8 fix pack: the one source of truth for crew numbers (the Planning view here, staffing() for Hire and the bot).
 */
export function familyNeeds(g: GameState) {
  const onStation = new Map<string, number>();
  // v0.12.1 crew sets on station at a far base, each with its reserve (crew/farBase.ts).
  const farSets = new Map<string, number>();
  for (const dp of Object.values(g.deployments)) {
    if (dp.end < g.now || dp.start > g.now + WINDOW) continue;
    onStation.set(dp.aircraftId, Math.max(onStation.get(dp.aircraftId) ?? 0, setsStaying(dp)));
    // v0.18.2 one reserve per far station (shared by far stations within reach: farBase.ts reserveCarrier).
    if (reserveCarrier(g, dp)) farSets.set(dp.aircraftId, 1);
  }
  // v0.18.2 a base signed ahead whose deployment is not made yet (its duties come 28 days ahead) counts its sets on
  // station from its pattern (farBase.ts patternSets), so its crew are hired in time (rated crew take 30–60 days to
  // join). Bot seed 2: counted as an aircraft at home until then, it was hired for a month late and lost 60 legs.
  for (const k of Object.values(g.contracts)) {
    if ((k.status !== 'signed' && k.status !== 'active') || k.pattern.kind !== 'base' || k.end <= g.now || k.start > g.now + AHEAD) continue;
    for (const id of k.aircraftIds) {
      if (Object.values(g.deployments).some((dp) => dp.contractId === k.id && dp.aircraftId === id)) continue;
      const ac = g.fleet[id];
      if (!ac) continue;
      onStation.set(id, Math.max(onStation.get(id) ?? 0, patternSets(k.pattern, ac.typeId)));
      if (farBase(g.company.homeBase, k.pattern.base, k.start)) farSets.set(id, 1);
    }
  }
  // v0.11.2 `full`: the need with the client's cabin crew seats as ours (whole sets for the round-up).
  const fams = new Map<RatingFamily, { aircraft: number; sets: number; need: Partial<Record<Role, number>>; full: Partial<Record<Role, number>>; types: Map<string, TypeSet>; aug: boolean; client: number; dry: number; dryKept: number }>();
  const famOf = (f: RatingFamily) => {
    let x = fams.get(f);
    if (!x) fams.set(f, (x = { aircraft: 0, sets: 0, need: {}, full: {}, types: new Map<string, TypeSet>(), aug: false, client: 0, dry: 0, dryKept: 0 }));
    return x;
  };
  const dryAway: Aircraft[] = [];
  // v0.25 r2 the reserve of one in five on a family's sets on station together (rounded up once, a set each to the
  // aircraft with the most sets on station first): per aircraft it rounded 3 sets on station up to 4 (a third more),
  // and six detachments asked for 4 sets more than the flying needed (player's save: 'short 13 cabin crew' while they
  // flew 25 h in 28 days). One detachment alone: as before (setsForStation).
  const spare = new Map<string, number>();
  const byFam = new Map<RatingFamily, Aircraft[]>();
  for (const ac of Object.values(g.fleet)) {
    if (!onStation.get(ac.id) || awayOnDryLease(g, ac)) continue;
    const f = typeOf(ac.typeId).family;
    byFam.set(f, [...(byFam.get(f) ?? []), ac]);
  }
  for (const acs of byFam.values()) {
    const sum = acs.reduce((n, ac) => n + onStation.get(ac.id)!, 0);
    let extra = setsForStation(sum) - sum;
    acs.sort((a, b) => onStation.get(b.id)! - onStation.get(a.id)! || (a.id < b.id ? -1 : 1));
    for (let i = 0; extra > 0; i = (i + 1) % acs.length, extra--) spare.set(acs[i].id, (spare.get(acs[i].id) ?? 0) + 1);
  }
  let fly: Map<string, { duties: number; bh: number }> | undefined;
  for (const ac of Object.values(g.fleet)) {
    // v0.8 away on a dry lease: the lessee's crews fly it (no sets while it is away).
    if (awayOnDryLease(g, ac)) {
      dryAway.push(ac);
      if (!dryKeptFor(g, ac)) continue;
    }
    const t = typeOf(ac.typeId);
    // v0.18.2 by its flying: a deployment's sets on station plus one in five, else the duties and hours it flies at home.
    const st = onStation.get(ac.id);
    const sets = st ? st + (spare.get(ac.id) ?? 0) : setsForHome((fly ??= homeFlying(g)).get(ac.id), homeFloor(ac.typeId, g.now));
    // The most extra crew its long work over the next 60 days asks for (as the staffing model).
    let x = crewExtraFor(g, ac.id, null);
    for (const k of Object.values(g.contracts)) {
      if ((k.status !== 'signed' && k.status !== 'active') || k.end <= g.now || k.start > g.now + WINDOW || k.end - k.start < 30 * DAY || !k.aircraftIds.includes(ac.id)) continue;
      const kx = crewExtraFor(g, ac.id, k.id);
      if (kx.cabin + kx.pilot > x.cabin + x.pilot) x = kx;
    }
    const roles = rolesWithExtra(ac.typeId, ac.cabin.total, x);
    const per = count(roles);
    // v0.8 mixed crew: the client's cabin crew fly their seats while the contract runs; only ours are needed.
    const theirs = clientSeatsOf(g, ac.id, roles);
    const f = famOf(t.family);
    f.aircraft++;
    f.sets += sets;
    for (const r of SET_ROLES) {
      const own = (per[r] ?? 0) - (theirs[r] ?? 0);
      if (own > 0) f.need[r] = (f.need[r] ?? 0) + own * sets;
      if (per[r]) f.full[r] = (f.full[r] ?? 0) + per[r]! * sets;
      f.client += (theirs[r] ?? 0) * sets;
    }
    // Long days flown with 3 or 4 pilots: a third pilot (a first officer) or a second captain and first officer for
    // that share of the sets (v0.18.3: augmented crews are captains and first officers flying in pairs).
    const a = augOf(g, ac.id);
    if (a.level) {
      const extra = Math.ceil(sets * a.share - 1e-9);
      const roles: Role[] = a.level === 1 ? ['FO'] : ['CPT', 'FO'];
      for (const r of roles) {
        f.need[r] = (f.need[r] ?? 0) + extra;
        f.full[r] = (f.full[r] ?? 0) + extra;
      }
      f.aug = true;
    }
    // v0.12.1 a far base's reserve (v0.18.2 once per station, shared within reach).
    for (const r of farSets.has(ac.id) ? reserveRoles(ac.typeId) : []) {
      f.need[r] = (f.need[r] ?? 0) + farSets.get(ac.id)!;
      f.full[r] = (f.full[r] ?? 0) + farSets.get(ac.id)!;
    }
    const ts = f.types.get(ac.typeId) ?? { typeId: ac.typeId, short: t.short, aircraft: 0, set: per };
    ts.aircraft++;
    f.types.set(ac.typeId, ts);
  }
  // Noted on the family card only when the family still flies other aircraft (crew are kept for its return).
  for (const ac of dryAway) {
    const f = fams.get(typeOf(ac.typeId).family);
    if (f) f.dry++;
    if (f && dryKeptFor(g, ac)) f.dryKept++;
  }
  return fams;
}

/**
 * One family's crew on another family's rating, for the card's backup line. v0.11.2 `spill`: crew counted away from
 * the family they were hired for (it has all it needs): on the card where they are counted, `family` is the family
 * they were hired for; on that family's card, `family` is where they are counted.
 */
export interface Backup { family: RatingFamily; label: string; cabin: number; pilots: number; spill?: true }

/** Senior roles that fill a junior role's seats in the sets (pursers cabin crew seats; captains are not planned as FO). */
const SENIOR: Partial<Record<Role, Role>> = { CC: 'PUR' };

/** The family each person is counted in (crew/hr.ts staffing() and the peak forecast use the same). */
export type CrewHomes = Map<string, RatingFamily>;

/**
 * Crew per family and role, each person once. v0.11 fix: a person on several types counts first in their HOME family
 * (the type they were hired for: their first rating); only those beyond the home family's need for their role spill
 * to the other family with the largest shortfall (ties: rating order), and back home when no family is short. Was:
 * every multi-type person went to the largest shortfall, so cabin crew hired for the A320 family with an extra
 * widebody rating filled the widebody's sets and Round up offered the same A320 hires again. Single-type crew and
 * saves without multi-type crew count exactly as before. Also returns, per family, who is counted there while also
 * holding another fleet type (`backups`: the flexibility, never counted twice).
 * v0.11.2 fixes: a family's need for a role counts the spare seniors who fill its seats (pursers beyond their own
 * need fly cabin crew seats), so a multi-type cabin crew member is not kept home
 * for a seat a spare purser already fills; the seniors are placed first (roles in set order, then oldest first).
 * `homes`: the family each person is counted in (Hire view, peak forecast and offer checks count crew the same way).
 */
export function crewSupply(g: GameState, fams: Map<RatingFamily, { need: Partial<Record<Role, number>>; aircraft?: number }>) {
  const losing = new Map<string, RatingFamily[]>();
  // v0.23.1 a phase-out: who leaves a type for a class (pilots at its start, cabin crew giving it up at its end), by
  // type and rank, with when.
  const leavers = new Map<string, { id: string; at: Minute }[]>();
  for (const k of conversionClasses(g)) {
    for (const id of k.crewIds) {
      const c = g.crew[id];
      if (!c) continue;
      // v0.12.1 one rule for what a course ends (a CCQ keeps the old type).
      const lost = ratingsLost(c, k);
      if (lost.length) losing.set(id, [...(losing.get(id) ?? []), ...lost]);
      for (const f of lost) {
        const key = `${f}:${c.role}`;
        leavers.set(key, [...(leavers.get(key) ?? []), { id, at: k.group === 'pilot' ? k.start : k.end }]);
      }
    }
  }
  // v0.23.1 ... and those the type's own aircraft leaving first make spare: they count there until they go, so no hire
  // replaces them (the 737 card asked to hire the captains a phase-out was letting go). The rest leave it at booking,
  // as before. They count on the new type too (as joiners): each card reads its own need.
  const stays = new Map<string, RatingFamily[]>();
  for (const [key, xs] of leavers) {
    const [f, r] = key.split(':') as [RatingFamily, Role];
    const fam = fams.get(f);
    const need = Math.ceil((fam?.need[r] ?? 0) - 1e-9);
    const n = fam?.aircraft ?? 0;
    if (!n || !need) continue;
    const gone = (t: Minute) => Object.values(g.fleet).filter((a) => typeOf(a.typeId).family === f && a.status !== 'stored' && a.status !== 'delivering' && !awayOnDryLease(g, a) && (a.sale ? a.sale.closes : a.ownership.kind === 'dryLeaseIn' ? a.ownership.leaseEnd : Infinity) <= t).length;
    let kept = 0;
    for (const x of [...xs].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))) {
      const spare = need - Math.ceil((need * Math.max(0, n - gone(x.at))) / n - 1e-9);
      if (kept >= spare) continue;
      kept++;
      stays.set(x.id, [...(stays.get(x.id) ?? []), f]);
    }
  }
  // v0.23 the reverse, for the gain: a person in a booked or running class onto a family counts as its supply, as a
  // joiner does (in `have` and `joining`, and `inClass`), so the sets, Round up and the crew desk do not hire for a
  // seat that is already in training. Home first as for any second type: only those their own family can spare
  // count on the new one. `homes` stays the family they work in today (a type they hold).
  const gaining = new Map<string, RatingFamily[]>();
  for (const k of conversionClasses(g)) {
    if (!fams.has(k.family)) continue;
    for (const id of k.crewIds) {
      const c = g.crew[id];
      if (!c || c.ratings.includes(k.family) || gaining.get(id)?.includes(k.family)) continue;
      gaining.set(id, [...(gaining.get(id) ?? []), k.family]);
    }
  }
  // v0.30.3 the player: "I don't understand who's converting and if it's contributing to the sets." A first officer on a
  // command course (a cabin crew member on a purser course) counts as the rank the course ends in, on its fleet, as a
  // joiner (`up`); the rank they leave shows them as going (`upOut`). Those leaving a type for a class show as `out`.
  const promote = new Map<string, { to: Role; family: RatingFamily }>();
  for (const t of g.training) {
    if (t.classId || t.end <= g.now || (t.kind !== 'command' && t.kind !== 'sccm')) continue;
    const c = g.crew[t.crewId];
    if (!c || c.notice || !fams.has(t.family) || !c.ratings.includes(t.family)) continue;
    if (t.kind === 'command' ? c.role !== 'FO' : c.role !== 'CC') continue;
    promote.set(c.id, { to: t.kind === 'command' ? 'CPT' : 'PUR', family: t.family });
  }
  type Cell = { have: number; joining: number; away: number; shared: number; inClass: number; up: number; upOut: number; out: number };
  const out = new Map<string, Cell>();
  const homes: CrewHomes = new Map();
  const cell = (f: RatingFamily, r: Role) => {
    const k = `${f}:${r}`;
    let x = out.get(k);
    if (!x) out.set(k, (x = { have: 0, joining: 0, away: 0, shared: 0, inClass: 0, up: 0, upOut: 0, out: 0 }));
    return x;
  };
  const backups = new Map<RatingFamily, Map<string, Backup>>();
  const note = (on: RatingFamily, o: RatingFamily, pilot: boolean, spill: boolean) => {
    const m = backups.get(on) ?? new Map<string, Backup>();
    backups.set(on, m);
    const key = `${o}:${spill ? 1 : 0}`;
    const b = m.get(key) ?? { family: o, label: LABEL[o], cabin: 0, pilots: 0, ...(spill ? { spill: true as const } : {}) };
    if (pilot) b.pilots++;
    else b.cabin++;
    m.set(key, b);
  };
  const add = (f: RatingFamily, c: GameState['crew'][string], all: RatingFamily[]) => {
    const x = cell(f, c.role);
    x.have++;
    // The types held today (the ones still to come from a class are no backup yet).
    const fs = all.filter((o) => c.ratings.includes(o));
    if (!c.ratings.includes(f)) {
      // Counted on the type they are in class for: joining it. They work on a type they hold until then.
      x.joining++;
      x.inClass++;
      if (fs.length) homes.set(c.id, fs[0]);
      return;
    }
    homes.set(c.id, f);
    if (c.status === 'joining') x.joining++;
    else if (c.status === 'sick' || c.status === 'leave' || c.status === 'training') x.away++;
    if (fs.length > 1) {
      x.shared++;
      // Counted away from the family they were hired for: one 'spill' line (by that family); else each other rating.
      if (f !== fs[0]) note(f, fs[0], isPilot(c.role), true);
      else for (const o of fs) if (o !== f) note(f, o, isPilot(c.role), false);
    }
  };
  const need = (f: RatingFamily, r: Role) => Math.ceil((fams.get(f)!.need[r] ?? 0) - 1e-9);
  const gap = (f: RatingFamily, r: Role) => {
    const up = SENIOR[r];
    const spare = up ? Math.max(0, (out.get(`${f}:${up}`)?.have ?? 0) - need(f, up)) : 0;
    return need(f, r) - (out.get(`${f}:${r}`)?.have ?? 0) - spare;
  };
  const multi: { c: GameState['crew'][string]; fs: RatingFamily[] }[] = [];
  const gainers: { c: GameState['crew'][string]; fs: RatingFamily[]; gain: RatingFamily }[] = [];
  for (const c of Object.values(g.crew).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (c.notice) continue;
    for (const f of losing.get(c.id) ?? []) if (fams.has(f) && !stays.get(c.id)?.includes(f)) cell(f, c.role).out++;
    const pr = promote.get(c.id);
    if (pr) {
      const x = cell(pr.family, pr.to);
      x.have++;
      x.joining++;
      x.up++;
      cell(pr.family, c.role).upOut++;
      homes.set(c.id, pr.family);
      continue;
    }
    for (const f of stays.get(c.id) ?? []) add(f, c, [f]);
    const fs = [...c.ratings.filter((f) => fams.has(f) && !losing.get(c.id)?.includes(f)), ...(gaining.get(c.id) ?? [])];
    if (!fs.length) continue;
    // v0.30.4 the player: "From the moment I book a class they should stop counting for the fleet they're leaving and
    // start counting for the fleet they're joining." Was home first (only what their own fleet could spare counted on
    // the new one), so pursers booked onto the A380 still showed it short.
    const gain = gaining.get(c.id)?.[0];
    if (gain) {
      // Those giving the old type up count on the new one from booking. Those keeping it: decided once the rest are counted.
      if (!fs.some((f) => f !== gain && c.ratings.includes(f))) add(gain, c, fs);
      else gainers.push({ c, fs, gain });
      continue;
    }
    if (fs.length === 1) add(fs[0], c, fs);
    else multi.push({ c, fs });
  }
  // Seniors first (they fill the juniors' seats), then oldest first.
  multi.sort((a, b) => SET_ROLES.indexOf(a.c.role) - SET_ROLES.indexOf(b.c.role));
  // Home first (the first rating still held in the fleet); the rest wait to spill.
  const spill: typeof multi = [];
  for (const m of multi) {
    if (gap(m.fs[0], m.c.role) > 0) add(m.fs[0], m.c, m.fs);
    else spill.push(m);
  }
  // v0.30.4 crew in a class onto a new type who keep their old one (cabin crew, a pilot's CCQ) count on the new type
  // from booking, unless the type they fly today would be short without them (they still fly it). Was: spare ones spilled to whichever fleet wanted most, so 4
  // pursers booked onto the A380 showed it short by 1. Shown as going on the type they leave.
  for (const { c, fs, gain } of gainers) {
    const keep = fs.find((f) => f !== gain && c.ratings.includes(f))!;
    if (gap(keep, c.role) > 0) add(keep, c, fs);
    else {
      add(gain, c, fs);
      if (!losing.get(c.id)?.length) cell(keep, c.role).out++;
    }
  }
  // v0.23 a spare senior also counts for the junior seats nobody fills yet (a purser in a cabin crew seat), at home
  // first: three pursers beyond the 737's need sat there as spare while the 757/767 they were also booked onto read
  // 'short 3 cabin crew'.
  const junior = (r: Role): Role | undefined => SET_ROLES.find((j) => SENIOR[j] === r);
  const want = (f: RatingFamily, r: Role) => {
    const j = junior(r);
    return Math.max(0, gap(f, r)) + (j ? Math.max(0, gap(f, j)) : 0);
  };
  for (const { c, fs } of spill) {
    let best = fs[0];
    let most = want(fs[0], c.role);
    for (const f of fs.slice(1)) {
      const d = want(f, c.role);
      if (d > most) {
        most = d;
        best = f;
      }
    }
    add(best, c, fs);
  }
  return { cells: out, backups, homes };
}

/** Can `have` crew per role fill `t` sets of `perSet` (pursers fill cabin crew seats)? */
export function setsFit(perSet: Partial<Record<Role, number>>, have: Partial<Record<Role, number>>, t: number): boolean {
  return missingFor(perSet, have, t).every((m) => m.count === 0);
}

/**
 * Crew left over per role after filling `t` complete sets (< 0: short), seniors spilling into junior seats first, and
 * how many seniors sit in each junior role's seats (`moved`, by the junior role). Pure.
 */
export function leftover(perSet: Partial<Record<Role, number>>, have: Partial<Record<Role, number>>, t: number): { left: Record<Role, number>; moved: Partial<Record<Role, number>> } {
  const want = (r: Role) => Math.ceil((perSet[r] ?? 0) * t - 1e-9);
  const left = {} as Record<Role, number>;
  const moved: Partial<Record<Role, number>> = {};
  for (const r of SET_ROLES) left[r] = (have[r] ?? 0) - want(r);
  // Purser → cabin crew.
  for (const [from, to] of [['PUR', 'CC']] as const) {
    if (left[to] < 0 && left[from] > 0) {
      const m = Math.min(left[from], -left[to]);
      left[from] -= m;
      left[to] += m;
      moved[to] = m;
    }
  }
  return { left, moved };
}

/** Crew to hire per role for `t` complete sets (seniors spilling into junior seats first). Pure. */
export function missingFor(perSet: Partial<Record<Role, number>>, have: Partial<Record<Role, number>>, t: number): { role: Role; count: number }[] {
  const { left } = leftover(perSet, have, t);
  return SET_ROLES.map((r) => ({ role: r, count: Math.max(0, -left[r]) }));
}

/** The most complete sets these crew fill (≤ 500). Pure. */
export function completeSets(perSet: Partial<Record<Role, number>>, have: Partial<Record<Role, number>>): number {
  if (!SET_ROLES.some((r) => (perSet[r] ?? 0) > 0)) return 0;
  let lo = 0;
  let hi = 500;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (setsFit(perSet, have, mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}


/** v0.7.4 the Crew planning view, one entry per fleet family (largest fleet first). Pure. */
export function crewPlan(g: GameState): FamilyPlan[] {
  const fams = familyNeeds(g);
  const { cells: sup, backups } = crewSupply(g, fams);
  const out: FamilyPlan[] = [];
  for (const [family, f] of fams) {
    const perSet: Partial<Record<Role, number>> = {};
    for (const r of SET_ROLES) if (f.need[r]) perSet[r] = f.need[r]! / f.sets;
    const perAll: Partial<Record<Role, number>> = {};
    for (const r of SET_ROLES) if (f.full[r]) perAll[r] = f.full[r]! / f.sets;
    const have: Partial<Record<Role, number>> = {};
    const now: Partial<Record<Role, number>> = {};
    for (const r of SET_ROLES) {
      const x = sup.get(`${family}:${r}`);
      have[r] = x?.have ?? 0;
      now[r] = (x?.have ?? 0) - (x?.joining ?? 0);
    }
    const setsComplete = completeSets(perSet, have);
    const setsNow = completeSets(perSet, now);
    const miss = missingFor(perSet, have, f.sets);
    // v0.11.2 spare seniors in junior seats (the table shows them; the junior role is not short for those seats).
    const { moved } = leftover(perSet, have, f.sets);
    const roles: SetRole[] = [];
    for (const r of SET_ROLES) {
      const x = sup.get(`${family}:${r}`) ?? { have: 0, joining: 0, away: 0, shared: 0, inClass: 0, up: 0, upOut: 0, out: 0 };
      const need = Math.ceil((f.need[r] ?? 0) - 1e-9);
      if (!need && !x.have) continue;
      const short = miss.find((m) => m.role === r)!.count;
      // v0.11.2 fix: a junior role whose seats spare seniors fill is not short for them (was: 'short 2' cabin crew on a
      // complete card with 2 spare pursers).
      const inSeats = moved[r] ?? 0;
      const lent = r === 'PUR' ? moved.CC ?? 0 : 0;
      roles.push({ role: r, perSet: perSet[r] ?? 0, need, have: x.have, joining: x.joining, inClass: x.inClass, up: x.up, convIn: x.inClass + x.up, convOut: x.out + x.upOut, away: x.away, shared: x.shared, balance: short ? -short : x.have + inSeats - need, covered: inSeats || lent, perSetAll: perAll[r] ?? perSet[r] ?? 0 });
    }
    // The role that runs out first (the fewest whole sets with the seniors filling its seats). v0.11.2 fix: was each
    // role on its own, so 'limited by cabin crew' showed when spare pursers covered them and another role ran out.
    let limiting: Role | null = null;
    let lim = Infinity;
    for (const r of SET_ROLES) {
      if (!(perSet[r] ?? 0)) continue;
      const ok = (t: number) => missingFor(perSet, have, t).find((m) => m.role === r)!.count === 0;
      let lo = 0;
      let hi = 500;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (ok(mid)) lo = mid;
        else hi = mid - 1;
      }
      if (lo < lim) {
        lim = lo;
        limiting = r;
      }
    }
    const each = Math.round(f.sets / f.aircraft);
    const shortTxt = miss.filter((m) => m.count > 0).map((m) => `${m.count} ${m.role}`).join(', ');
    // v0.9 (§V.2) only what the tiles above don't show: the shortfall, or complete and any spare sets.
    const verdict = setsComplete >= f.sets
      ? `Complete${setsComplete > f.sets ? ` · ${setsComplete - f.sets} spare` : ''}`
      : `Short: ${shortTxt}`;
    out.push({
      family, label: LABEL[family], aircraft: f.aircraft, types: [...f.types.values()], setsPerAircraft: each, setsNeeded: f.sets, setsNow, setsComplete,
      limiting: setsComplete >= f.sets ? null : limiting, augmented: f.aug, clientCabin: Math.round(f.client), dryLeased: f.dry, dryKept: f.dryKept, roles, verdict,
      alsoRated: [...(backups.get(family)?.values() ?? [])].map((b) => ({ ...b })),
      backupFrom: [...backups].flatMap(([counted, m]) => (counted === family ? [] : [...m.values()].filter((b) => b.family === family).map((b) => ({ ...b, family: counted, label: LABEL[counted] })))),
    });
  }
  return out.sort((a, b) => b.aircraft - a.aircraft || a.label.localeCompare(b.label));
}

/**
 * The round-up choices: complete the sets needed (when short), and round a partial set up to whole sets (a role
 * held beyond the complete sets, e.g. one cabin crew more than 5 sets use). v0.11 fix: `next` is null when every set
 * is whole and complete: Round up then has nothing to offer ('Sets complete'), so pressing it twice never hires
 * twice. `spare`: one whole set more, offered only as its own choice. Pure.
 */
export function roundTargets(p: FamilyPlan): { complete: number | null; next: number | null; spare: number } {
  const complete = p.setsComplete < p.setsNeeded ? p.setsNeeded : null;
  const held = Math.max(p.setsNeeded, p.setsComplete);
  // v0.11.2 fix: what is left after the held sets, with spare pursers in cabin crew seats and whole sets
  // (a client's own cabin crew seats counted as ours). Was each role on its own against the
  // set without the client's seats: 2 spare pursers covering 2 cabin crew seats offered 'Round up to 12 sets' on a
  // complete A320 family, and a mixed-crew contract 'Round up to 14 sets' with 10 needed and complete.
  const per: Partial<Record<Role, number>> = {};
  const have: Partial<Record<Role, number>> = {};
  for (const r of p.roles) {
    per[r.role] = Math.max(r.perSet, r.perSetAll ?? 0);
    have[r.role] = r.have;
  }
  const { left } = leftover(per, have, held);
  let next = held;
  for (const r of SET_ROLES) if ((per[r] ?? 0) > 0 && left[r] > 0) next = Math.max(next, held + Math.ceil(left[r] / per[r]! - 1e-9));
  return { complete, next: next > held ? next : null, spare: held + 1 };
}

/** Crew per role to hire for `target` complete sets of a family. Pure. */
export function roundUpRoles(p: FamilyPlan, target: number): { role: Role; count: number }[] {
  const perSet: Partial<Record<Role, number>> = {};
  const have: Partial<Record<Role, number>> = {};
  for (const r of p.roles) {
    perSet[r.role] = r.perSet;
    have[r.role] = r.have;
  }
  return missingFor(perSet, have, target).filter((m) => m.count > 0);
}

export interface RoundUpLine { req: HireRequest; cost: number; readyAt: number; payroll: number; beyondPool: number }

/**
 * The hire orders that complete `target` sets of a family, each with its cost, join date and monthly payroll (salary
 * plus on-costs). Cabin crew and pursers hold `cabinTypes` (the family first; up to 3). Pure.
 */
export function roundUpQuote(g: GameState, p: FamilyPlan, target: number, cabinTypes: RatingFamily[] = [p.family]): { lines: RoundUpLine[]; cost: number; payroll: number } {
  const lines: RoundUpLine[] = [];
  const fams = [p.family, ...cabinTypes.filter((f) => f !== p.family)].slice(0, 3);
  for (const m of roundUpRoles(p, target)) {
    const req: HireRequest = isPilot(m.role) ? { role: m.role, family: p.family, base: g.company.homeBase, count: m.count } : { role: m.role, family: p.family, base: g.company.homeBase, count: m.count, families: fams };
    const q = hireQuote(g, req);
    const payroll = Math.round(payFor(g, m.role, p.family) * m.count * (1 + BAL.onCosts));
    lines.push({ req, cost: q.cost, readyAt: q.readyAt, payroll, beyondPool: q.beyondPool });
  }
  return { lines, cost: lines.reduce((s, l) => s + l.cost, 0), payroll: lines.reduce((s, l) => s + l.payroll, 0) };
}

/** A type's set in words: '1 CPT + 1 FO + 1 PUR + 3 CC'. */
export function setWords(set: Partial<Record<Role, number>>): string {
  return SET_ROLES.filter((r) => set[r]).map((r) => `${set[r]} ${r}`).join(' + ');
}

/** Known family for a type id (tests). */
export const familyOf = (typeId: string): RatingFamily | null => ACMI_TYPES[typeId]?.family ?? null;

/** v0.30.3 one line of who is converting on a fleet: in from a class, out to one, or up a rank. */
export interface FamilyMove {
  /** v0.30.4 'hire': hired, not joined yet. */
  dir: 'in' | 'out' | 'up' | 'hire';
  role: Role;
  /** The rank a course ends in ('up'). */
  to?: Role;
  n: number;
  /** The other fleet's label ('in': where they come from; 'out': where they go). */
  other?: string;
  /** 'in' and 'up': when they can fly it; 'out': when they stop flying here. */
  at: Minute;
}

/** v0.30.3 the player: "I don't understand who's converting." Per fleet family, grouped. Pure. */
export function familyMoves(g: GameState): Map<RatingFamily, FamilyMove[]> {
  const out = new Map<RatingFamily, FamilyMove[]>();
  const put = (f: RatingFamily, m: FamilyMove) => {
    const xs = out.get(f) ?? [];
    const same = xs.find((x) => x.dir === m.dir && x.role === m.role && x.other === m.other && x.to === m.to);
    if (same) {
      same.n += m.n;
      same.at = Math.max(same.at, m.at);
    } else xs.push(m);
    out.set(f, xs);
  };
  for (const k of conversionClasses(g)) {
    for (const id of k.crewIds) {
      const c = g.crew[id];
      if (!c || c.notice) continue;
      const lost = ratingsLost(c, k);
      // v0.30.4 cabin crew who keep their types still leave the fleet they work on today (the first one held).
      const leaves = lost.length ? lost : c.ratings.includes(k.family) ? [] : c.ratings.slice(0, 1);
      for (const f of leaves) put(f, { dir: 'out', role: c.role, n: 1, other: LABEL[k.family], at: k.group === 'pilot' ? k.start : k.end });
      if (!c.ratings.includes(k.family)) {
        const from = lost[0] ?? c.ratings[0];
        put(k.family, { dir: 'in', role: c.role, n: 1, ...(from ? { other: LABEL[from] } : {}), at: k.end });
      }
    }
  }
  for (const t of g.training) {
    if (t.classId || t.end <= g.now || (t.kind !== 'command' && t.kind !== 'sccm')) continue;
    const c = g.crew[t.crewId];
    if (!c || c.notice || !c.ratings.includes(t.family)) continue;
    if (t.kind === 'command' ? c.role !== 'FO' : c.role !== 'CC') continue;
    put(t.family, { dir: 'up', role: c.role, to: t.kind === 'command' ? 'CPT' : 'PUR', n: 1, at: t.end });
  }
  // v0.30.4 the player's 777 read 'complete with joiners' while its hires joined after the Sydney base began: when they
  // join, by rank (the last one's day).
  for (const c of Object.values(g.crew)) {
    if (c.status !== 'joining' || c.notice || !c.ratings[0]) continue;
    const at = c.blocks?.find((b) => b.why === 'joining')?.to ?? g.now;
    put(c.ratings[0], { dir: 'hire', role: c.role, n: 1, at });
  }
  return out;
}
