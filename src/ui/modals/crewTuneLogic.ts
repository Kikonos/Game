// Crew tuning panel (modals/CrewTuneModal.tsx): the main crew policies on one sheet, a draft the player moves, and what
// each would do, read from the engine's own functions: the morale target and the monthly per diem, hotel and ticket bill
// (crew/morale.ts policyPreview), the crew needed (crew/hr.ts staffing with the draft's extra cabin crew), sick calls
// and resignations at the target (crew/morale.ts sickMult, resignChance), the most crew on leave a day (crew/leave.ts
// capOf) and the 28-day FTL use now (crew/ftl.ts crewWindows). Applied through setPolicies and setLeavePolicy. Pure.

import { BAL } from '../../engine/core/balance';
import type { BuyBackMode, CrewMember, GameState, LeavePolicy, Policies } from '../../engine/core/types';
import { companyMorale, crewWindows, leaveCap, leavePolicy, LIMITS, moraleTarget, policyPreview, resignChance, setLeavePolicy, sickMult, staffing } from '../../engine/crew';
import { setPolicies } from '../../engine/ops';
import { isPilotRole } from '../screens/screenLogic';

export interface TuneDraft {
  perDiemPct: number;
  hotelTier: Policies['hotelTier'];
  rotationWeeks: Policies['rotationWeeks'];
  extraCabin: number;
  allowTight: boolean;
  buyBack: BuyBackMode;
  leaveAuto: boolean;
  leaveMax: number;
}

/** The slider ranges (the setters' own clamps). */
export const TUNE = {
  perDiem: { min: 80, max: 150, step: 10 },
  hotel: [3, 4, 5] as Policies['hotelTier'][],
  rotation: [4, 5, 6] as Policies['rotationWeeks'][],
  extraCabin: { min: 0, max: BAL.crewExtra.cabinMax },
  leave: { min: 0.04, max: 0.25, step: 0.01 },
};

export function draftOf(g: GameState): TuneDraft {
  const p = g.company.policies;
  const l = leavePolicy(g);
  return { perDiemPct: p.perDiemPct, hotelTier: p.hotelTier, rotationWeeks: p.rotationWeeks, extraCabin: p.extraCabin, allowTight: p.allowTight, buyBack: p.buyBack ?? 'auto', leaveAuto: l.auto, leaveMax: l.maxShare };
}

/** What changed against the game: the policy patch and the leave patch (empty when nothing). */
export function tunePatch(g: GameState, d: TuneDraft): { policies: Partial<Policies>; leave: Partial<LeavePolicy>; n: number } {
  const now = draftOf(g);
  const policies: Partial<Policies> = {};
  const leave: Partial<LeavePolicy> = {};
  if (d.perDiemPct !== now.perDiemPct) policies.perDiemPct = d.perDiemPct;
  if (d.hotelTier !== now.hotelTier) policies.hotelTier = d.hotelTier;
  if (d.rotationWeeks !== now.rotationWeeks) policies.rotationWeeks = d.rotationWeeks;
  if (d.extraCabin !== now.extraCabin) policies.extraCabin = d.extraCabin;
  if (d.allowTight !== now.allowTight) policies.allowTight = d.allowTight;
  if (d.buyBack !== now.buyBack) policies.buyBack = d.buyBack;
  if (d.leaveAuto !== now.leaveAuto) leave.auto = d.leaveAuto;
  if (Math.abs(d.leaveMax - now.leaveMax) > 1e-9) leave.maxShare = d.leaveMax;
  return { policies, leave, n: Object.keys(policies).length + Object.keys(leave).length };
}

/** Applies the draft through the engine's setters. */
export function applyTune(g: GameState, d: TuneDraft): { ok: true; msg?: string } | { ok: false; error: string } {
  const p = tunePatch(g, d);
  if (!p.n) return { ok: false, error: 'Nothing changed' };
  if (Object.keys(p.policies).length) {
    const r = setPolicies(g, p.policies);
    if (!r.ok) return r;
  }
  if (Object.keys(p.leave).length) {
    const r = setLeavePolicy(g, p.leave);
    if (!r.ok) return r;
  }
  return { ok: true, msg: `${p.n} crew polic${p.n === 1 ? 'y' : 'ies'} changed` };
}

/** A pair: the game now and the draft. */
export interface Pair {
  now: number;
  next: number;
}

export interface TuneView {
  /** Company morale now (null without crew), the target now and with the draft. */
  morale: number | null;
  target: Pair;
  /** Per diems, hotels and tickets a month (the last closed month scaled, else an estimate from the crew on the books). */
  cost: Pair;
  /** Crew needed and held, pilots and cabin (staffing). */
  pilots: { have: number; need: Pair };
  cabin: { have: number; need: Pair };
  /** Sick calls a month and resignations a year with everyone at the target. */
  sick: Pair;
  resign: Pair;
  /** Most crew on leave on one day (each rank's cap added up). */
  leave: Pair;
}

/** Days a month crew spend away from base in the estimate before the first closed month (Company › Policies). */
const AWAY_DAYS = 14;

/** Monthly per diems and hotels at policies p for the crew on the books (estimate before the first closed month). */
export function estPolicyCost(g: GameState, p: Pick<Policies, 'perDiemPct' | 'hotelTier'>): number {
  let v = 0;
  for (const c of Object.values(g.crew)) v += AWAY_DAYS * ((BAL.perDiem[c.role] ?? 54) * (p.perDiemPct / 100) + (BAL.hotelPerNight[p.hotelTier] ?? BAL.hotelPerNight[4]));
  return v;
}

/** Crew needed and held under a given extra cabin crew policy (the game itself when it is the same). */
function need(g: GameState, extraCabin: number): { pilots: number; cabin: number; havePilots: number; haveCabin: number } {
  const gg = extraCabin === g.company.policies.extraCabin ? g : { ...g, company: { ...g.company, policies: { ...g.company.policies, extraCabin } } };
  const out = { pilots: 0, cabin: 0, havePilots: 0, haveCabin: 0 };
  for (const l of staffing(gg)) {
    if (isPilotRole(l.role)) {
      out.pilots += l.need;
      out.havePilots += l.have;
    } else {
      out.cabin += l.need;
      out.haveCabin += l.have + (l.covered ?? 0);
    }
  }
  return out;
}

const working = (g: GameState): CrewMember[] => Object.values(g.crew).filter((c) => c.status !== 'joining' && !c.notice);

/** The meters for a draft. Pure. */
export function tuneView(g: GameState, d: TuneDraft): TuneView {
  const patch = { perDiemPct: d.perDiemPct, hotelTier: d.hotelTier, rotationWeeks: d.rotationWeeks };
  const pv = policyPreview(g, patch);
  const p = g.company.policies;
  const cost = g.finance.history.length
    ? { now: pv.costNow, next: pv.costPerMonth }
    : { now: Math.round(estPolicyCost(g, p)), next: Math.round(estPolicyCost(g, { ...p, ...patch })) };
  const a = need(g, p.extraCabin);
  const b = d.extraCabin === p.extraCabin ? a : need(g, d.extraCabin);
  const crew = working(g);
  const sickAt = (m: number) => Math.round(crew.length * BAL.sickPerMonth * sickMult(m) * 10) / 10;
  const resignAt = (m: number) => Math.round(crew.reduce((s, c) => s + resignChance(g, { ...c, morale: m }), 0) * 12 * 10) / 10;
  const target = { now: moraleTarget(p), next: moraleTarget({ ...p, ...patch }) };
  // Each rank (type and role) has its own cap on leave.
  const ranks = new Map<string, number>();
  for (const c of crew) {
    const k = `${c.ratings[0] ?? ''}:${c.role}`;
    ranks.set(k, (ranks.get(k) ?? 0) + 1);
  }
  const leaveAt = (share: number) => [...ranks.values()].reduce((s, n) => s + leaveCap(share, n), 0);
  return {
    morale: companyMorale(g) === null ? null : Math.round(companyMorale(g)!),
    target,
    cost,
    pilots: { have: a.havePilots, need: { now: a.pilots, next: b.pilots } },
    cabin: { have: a.haveCabin, need: { now: a.cabin, next: b.cabin } },
    sick: { now: sickAt(target.now), next: sickAt(target.next) },
    resign: { now: resignAt(target.now), next: resignAt(target.next) },
    leave: { now: leaveAt(leavePolicy(g).maxShare), next: leaveAt(d.leaveMax) },
  };
}

/** 28-day FTL use now: the crew's average and busiest share of the block and duty limits. Pure. */
export function ftlUse(g: GameState): { blockAvg: number; blockMax: number; dutyAvg: number; dutyMax: number; n: number } {
  const crew = working(g).filter((c) => c.status !== 'training');
  let b = 0;
  let bm = 0;
  let du = 0;
  let dm = 0;
  for (const c of crew) {
    const w = crewWindows(g, c, g.now);
    const x = w.block28d / LIMITS.block28d;
    const y = w.duty28d / LIMITS.duty28d;
    b += x;
    du += y;
    bm = Math.max(bm, x);
    dm = Math.max(dm, y);
  }
  const n = crew.length || 1;
  return { blockAvg: b / n, blockMax: bm, dutyAvg: du / n, dutyMax: dm, n: crew.length };
}
