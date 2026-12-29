// v0.30.8 the safety office (an operator's safety management manual in game terms): crew and engineering file reports,
// a few gauges show the trend, a risk index from the last 90 days raises the odds of defects and hard landings and is
// noticed by the big clients. Campaigns and the emergency response drill are the player's tools. Money via the ledger.

import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { DAY } from '../core/time';
import type { ActionResult, GameState, Minute, SafetyKind, SafetyReport } from '../core/types';
import { bumpClient } from '../contracts/relations';
import { CAMPAIGN_DAYS, campaignOn, safetyOf } from './safetyLog';

export { campaignOn, fatigueCallMult, fileReport, safetyOf } from './safetyLog';

/** Weight of each report kind in the risk index. */
export const SAFETY_WEIGHT: Record<SafetyKind, number> = { fatigue: 3, defect: 4, discretion: 2, hardLanding: 3, unruly: 1, medical: 0.5, incident: 8 };
export const SAFETY_LABEL: Record<SafetyKind, string> = { fatigue: 'Fatigue', defect: 'Defects', discretion: 'Discretion', hardLanding: 'Hard landings', unruly: 'Unruly', medical: 'Medical', incident: 'Incidents' };
/** The kinds a campaign can target (the rest are not in our hands). */
export const CAMPAIGN_KINDS: SafetyKind[] = ['fatigue', 'defect', 'discretion', 'hardLanding'];
export const SAFETY = {
  window: 90 * DAY,
  campaignDays: CAMPAIGN_DAYS,
  campaignCost: 40_000,
  /** A campaign halves its kind's weight. */
  campaignCut: 0.5,
  drillBase: 25_000,
  drillPerAircraft: 4_000,
  drillDays: 365,
  /** An incident's reputation and relation damage with a drill held in the last year. */
  drillDamp: 0.5,
  peerBase: 2_000,
  peerPerCrew: 4,
  /** Clients of prestige 4 notice a risk index from this. */
  noticeAt: 70,
};


/** Reports per kind in a window ending at `to`. Pure. */
export function reportCounts(g: GameState, from: Minute, to: Minute): Record<SafetyKind, number> {
  const out = Object.fromEntries(Object.keys(SAFETY_WEIGHT).map((k) => [k, 0])) as Record<SafetyKind, number>;
  for (const r of g.safety?.reports ?? []) if (r.t >= from && r.t < to) out[r.kind]++;
  return out;
}

/** 0 (calm) to 100: weighted reports of the last 90 days per aircraft, campaigns halving their kind. Pure. */
export function riskIndex(g: GameState, at: Minute = g.now): number {
  const n = Math.max(1, Object.values(g.fleet).filter((a) => a.status !== 'leasedOut').length);
  let w = 0;
  for (const r of g.safety?.reports ?? []) {
    if (r.t > at || r.t < at - SAFETY.window) continue;
    w += SAFETY_WEIGHT[r.kind] * (campaignOn(g, r.kind, at) ? SAFETY.campaignCut : 1);
  }
  return Math.max(0, Math.min(100, Math.round((w / n) * 6)));
}

/** What drives the risk index: each kind's weighted share of the last 90 days (campaigns halving theirs). Pure. */
export function riskDrivers(g: GameState): { kind: SafetyKind; w: number }[] {
  const by = new Map<SafetyKind, number>();
  for (const r of g.safety?.reports ?? []) {
    if (r.t > g.now || r.t < g.now - SAFETY.window) continue;
    by.set(r.kind, (by.get(r.kind) ?? 0) + SAFETY_WEIGHT[r.kind] * (campaignOn(g, r.kind) ? SAFETY.campaignCut : 1));
  }
  return [...by.entries()].map(([kind, w]) => ({ kind, w })).sort((a, b) => b.w - a.w);
}

/** The odds multiplier the risk index puts on defects and hard landings (0.8 calm to 1.4). Pure. */
export const riskMult = (g: GameState): number => 0.8 + (riskIndex(g) / 100) * 0.6;

/** The daily risk index over the last 90 days, one point a week (the sparkline). Pure. */
export function riskTrend(g: GameState): number[] {
  const out: number[] = [];
  for (let k = 12; k >= 0; k--) out.push(riskIndex(g, g.now - k * 7 * DAY));
  return out;
}

export const drillCost = (g: GameState): number => SAFETY.drillBase + SAFETY.drillPerAircraft * Object.keys(g.fleet).length;
export const drillCurrent = (g: GameState): boolean => g.safety?.drillAt !== undefined && g.now - g.safety.drillAt < SAFETY.drillDays * DAY;
/** The damage factor on an incident's reputation and relation hits (0.5 with a current drill). Pure. */
export const incidentDamp = (g: GameState): number => (drillCurrent(g) ? SAFETY.drillDamp : 1);
export const peerFee = (g: GameState): number => SAFETY.peerBase + SAFETY.peerPerCrew * Object.keys(g.crew).length;

/** Holds the emergency response drill (a year of cover). */
export function runDrill(g: GameState): ActionResult {
  if (drillCurrent(g)) return { ok: false, error: 'A drill was held less than a year ago' };
  const cost = drillCost(g);
  if (g.company.cash < cost) return { ok: false, error: 'Not enough cash' };
  post(g, 'training', -cost);
  safetyOf(g).drillAt = g.now;
  return { ok: true, msg: 'Emergency response drill held. Covered for a year.' };
}

/** Runs a 90-day campaign on one kind (fatigue, defects, discretion, hard landings). */
export function runCampaign(g: GameState, kind: SafetyKind): ActionResult {
  if (!CAMPAIGN_KINDS.includes(kind)) return { ok: false, error: 'Not a campaign topic' };
  if (campaignOn(g, kind)) return { ok: false, error: 'That campaign is running' };
  if (g.company.cash < SAFETY.campaignCost) return { ok: false, error: 'Not enough cash' };
  post(g, 'training', -SAFETY.campaignCost);
  (safetyOf(g).campaigns ??= []).push({ t: g.now, kind });
  return { ok: true, msg: `${SAFETY_LABEL[kind]} campaign for 90 days` };
}

/** Peer support on or off (a monthly fee while on). */
export function setPeerSupport(g: GameState, on: boolean): ActionResult {
  safetyOf(g).peer = on;
  return { ok: true, msg: on ? 'Peer support on' : 'Peer support off' };
}

export const campaignActive = campaignOn;


/** Month end: the peer support fee; a high risk index is noticed by the big clients (relation −1 each). */
export function monthlySafety(g: GameState): void {
  const s = g.safety;
  if (!s) return;
  if (s.peer) post(g, 'salaries', -peerFee(g));
  const risk = riskIndex(g);
  if (risk < SAFETY.noticeAt) return;
  const big = Object.values(g.clients).filter((c) => (c.prestige ?? 0) >= 4 && (c.jobs ?? 0) > 0);
  for (const c of big) bumpClient(g, c.id, -1, 'Safety record');
  pushMessage(g, { tone: 'warn', cat: 'ops', title: `Safety risk ${risk}: clients notice`, body: `${big.length ? `${big.length} major clients took note. ` : ''}Run a campaign on Company › Safety.`, cue: null });
}

/** Recent reports of a kind (newest first). Pure. */
export const reportsOf = (g: GameState, kind?: SafetyKind, n = 20): SafetyReport[] => (g.safety?.reports ?? []).filter((r) => !kind || r.kind === kind).slice(0, n);
