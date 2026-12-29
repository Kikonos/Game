// Random operational events and the decision resolvers (B3). DESIGN.md §5.8.
// Every resolver is keyed by decision.kind; it applies its effects and the decision is removed.

import { leavesBy } from './leaving';
import { hash, hashUnit } from '../core/util';
import { RETIME_REASONS } from '../../data/flavor';
import { possessive } from '../contracts/flavor';
import { chooseLease, type LeaseChoice } from './leaseReturn';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { COUNTRIES } from '../../data/countries';
import type { RatingFamily } from '../../data/acmiTypes';
import { BAL } from '../core/balance';
import { addFlight, flightsOf, reassignFlights } from '../core/entities';
import { cashOnly, invoice, post } from '../core/ledger';
import { pushDecision, pushMessage, setPaceHook } from '../core/messages';
import { dropPause, isolatePauses } from '../core/pause';
import { blockMinutes, canFill, complement, reportMinutes, runwayFit, typeOf, usableRangeNm } from '../core/perf';
import { schedule } from '../core/queue';
import { chance, int, pick, range } from '../core/rng';
import { DAY, fmtDateTime, fmtDay, fmtDuration, fmtTime, localMinuteOfDay, monthKey, toDate } from '../core/time';
import { curfewOk } from '../core/curfew';
import type { ActionResult, Aircraft, Contract, CrewFix, CrewMember, CrewStatus, Decision, DecisionOption, Flight, GameState, MaintenanceEvent, MessageCat, Minute, Pairing, Receivable, Role, SimEvent } from '../core/types';
import { generateOffer, planPositioning } from '../contracts';
import { applyCrewFix, applyDiscretion, crewAlertKind, crewControl, discretionCheck, flightCrewStatus, minRest, moraleShock, replaceCrew, rerosterFrom, rosterOf } from '../crew';
import { hurtProse } from '../problems/types';
import { planCrew } from '../crew/check';
import { calledNow } from '../crew/standby';
import { type IssueCode } from '../crew/rules';
import { dhBlock, OUT_CONNECT, outTicket, segsOf } from '../crew/timeline';
import { distance, distanceNm } from '../core/geo';
import { applyHold, cancelCost, cancelLegs, clientMoved, crewBlocked, delayChain, delayOf, liveDay, liveOver, moveFlight, noticeText, pickRival, planHold, planHoldRest, planRecovery, rivalFactor, settleOverlaps, stationOf, subcharterCost, subcharterLateChip, subcharterLegs, subcharterTimes, subHit, underClosure, unitOf, windowLegs, type SubHit } from './flights';
import { excusedLate, latePenalty } from './latePolicy';
import { setAogEnd } from './maintenance';
import { ferryCost } from './delivery';
import { ticketBlock } from './commercial';
import { bumpReliable, contractOf, isRevenue, stats, turnOf, usd } from './util';
import { bumpClient, favourChip, levelOf, statsV08 } from '../contracts/relations';
import { factorInvoice, factorQuote } from '../finance';
import { mghFor } from '../contracts/billing';
import { cancelForceMajeure, closureCause, resolveAirspace, resolveFarStranded, resolveStranded, resolveUninsurable, setFindSwap } from './world';
import { optionalFactor } from './director';
import { resolveTourStop } from './tourStop';
import { rivalById } from './localCharter';

type Data = Record<string, string | number | boolean>;
const num = (d: Data | undefined, k: string) => Number(d?.[k] ?? 0);
const str = (d: Data | undefined, k: string) => String(d?.[k] ?? '');
const city = (code: string) => AIRPORT_BY_CODE[code]?.city ?? code;
const rivalName = (g: GameState, id: string) => rivalById(g, id)?.name ?? 'a rival operator';
const revCount = (legs: Flight[]) => legs.filter(isRevenue).length;
const legsChip = (legs: Flight[]) => `${revCount(legs)} leg${revCount(legs) === 1 ? '' : 's'}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** An open decision of this kind about an aircraft or flight. */
export function hasOpenDecision(g: GameState, kind: string, key: string): boolean {
  return g.decisions.some((d) => d.kind === kind && (d.data?.aircraftId === key || d.data?.flightId === key || d.ref?.id === key));
}

// ---------- pacing ----------

/** Decisions posted to the player in the last 7 days (pacing budget; pruned here). */
function recentAsks(g: GameState): number[] {
  const s = stats(g);
  s.askedAt = (s.askedAt ?? []).filter((t) => t > g.now - 7 * DAY);
  return s.askedAt;
}

/**
 * An optional question fits the pacing (DESIGN §5.8): fewer than 2 open, and fewer than 3 this week with one of
 * them kept for the questions that can't wait (AOG, rescue).
 */
export const canAsk = (g: GameState) => g.decisions.length < BAL.maxOpenDecisions && recentAsks(g).length < BAL.maxDecisionsWeek - 1;

const CAT: Record<string, MessageCat> = {
  aog: 'tech', crewShort: 'crew', sickCrew: 'crew', latePayment: 'finance', rescue: 'finance', changeRequest: 'commercial', leaseEnd: 'company',
  // v0.8
  clientFee: 'commercial', airspace: 'ops', uninsurable: 'ops',
  // v0.12.1
  stranded: 'ops',
  // v0.14
  farStranded: 'ops',
  // v0.11
  sickAway: 'crew', birdStrike: 'tech',
};

/** v0.11 other modules (ops/disrupt.ts, ops/audit.ts) add their decision kinds' resolvers and inbox categories. */
export function registerResolvers(map: Record<string, Resolver>, cat: MessageCat = 'ops'): void {
  for (const [k, fn] of Object.entries(map)) {
    RESOLVERS[k] = fn;
    CAT[k] ??= cat;
  }
}

/** v0.11 applies a decision's default without asking (a quiet spell, one card already open): one Inbox note. */
export const autoDecide = (g: GameState, d: Omit<Decision, 'id' | 't'>, lead?: string): void => autoApply(g, d, lead);

/** Applies the default (or the next workable option) and explains it in the inbox. `lead` opens the message body. */
function autoApply(g: GameState, d: Omit<Decision, 'id' | 't'>, lead = 'Operations chose'): void {
  const tmp: Decision = { ...d, id: '', t: g.now };
  const fn = RESOLVERS[d.kind];
  const order = [d.defaultOption, ...d.options.map((o) => o.id).filter((id) => id !== d.defaultOption)];
  for (const id of order) {
    const r: ActionResult = fn ? fn(g, tmp, id) : { ok: true };
    if (!r.ok) continue;
    const opt = d.options.find((o) => o.id === id);
    pushMessage(g, { tone: 'info', cat: CAT[d.kind] ?? 'ops', title: d.title, body: `${d.body} ${lead}: ${opt?.label ?? id}.${endMsg(r.msg)}`, ref: d.ref });
    return;
  }
}

/** Posts a decision; an optional one over the pacing budget is applied by operations instead (inbox message). */
export function ask(g: GameState, d: Omit<Decision, 'id' | 't'>, must = false): Decision | null {
  if (!must && !canAsk(g)) {
    autoApply(g, d);
    return null;
  }
  recentAsks(g).push(g.now);
  return pushDecision(g, { ...d, data: { ...d.data, paced: true } });
}

/**
 * settle: decisions other modules post directly (crew's 'sickCrew') join the same budget the moment they appear;
 * over it, operations apply the default and say so in the inbox. Cheap: only unseen decisions are looked at.
 */
export function paceDecisions(g: GameState): void {
  for (const d of g.decisions.filter((x) => !x.data?.paced)) {
    d.data = { ...d.data, paced: true };
    const others = g.decisions.length - 1;
    if (others < BAL.maxOpenDecisions && recentAsks(g).length < BAL.maxDecisionsWeek - 1) {
      recentAsks(g).push(d.t);
      continue;
    }
    g.decisions.splice(g.decisions.indexOf(d), 1);
    autoApply(g, d);
    // v0.12.1 its pause request goes with it, unless another card posted this minute still wants the clock stopped.
    if (!g.decisions.some((x) => x.t === g.now)) dropPause('decision');
  }
}

// v0.12.1 the same budget, applied the moment a decision is posted straight to the inbox (messages.ts pushDecision):
// over it, the default is applied before any chime, toast or pause.
setPaceHook((g, d) => {
  d.data = { ...d.data, paced: true };
  if (g.decisions.length < BAL.maxOpenDecisions && recentAsks(g).length < BAL.maxDecisionsWeek - 1) {
    recentAsks(g).push(d.t);
    return false;
  }
  autoApply(g, d);
  return true;
});

// ---------- AOG ----------

interface Swap {
  ac: Aircraft;
  from: string;
  arrive: Minute;
  moves: { f: Flight; std: Minute }[];
  /** v0.27.2 a part swap: the repaired aircraft ferries from the AOG station to `to` for the legs it keeps (from `by`). */
  back?: { to: string; by: Minute };
}

/**
 * v0.27.2 (the player: "CS-TSM is AOG and CS-TTB is available but not shown as an option to swap aircraft") another
 * type takes over when the work allows it: every leg's client takes it (seats, body, family, no special cabin,
 * approvals or ETOPS), it reaches every sector and lands on every runway, and we have pilots rated on it. A 757 for a
 * 737 on a Praia charter of 135 passengers, as airlines do. Same-family aircraft stay first. Pure.
 */
function otherTypeFits(g: GameState, b: Aircraft, legs: Flight[], at: string): boolean {
  const t = typeOf(b.typeId);
  if (!Object.values(g.crew).some((c) => c.role === 'CPT' && c.ratings.includes(t.family))) return false;
  for (const f of legs) {
    if (distanceNm(f.from, f.to) > usableRangeNm(b.typeId)) return false;
    if (runwayFit(b.typeId, f.from) === 'no' || runwayFit(b.typeId, f.to) === 'no') return false;
    const k = contractOf(g, f);
    if (!k) continue;
    const r = k.requirements;
    if (r.body && r.body !== t.body) return false;
    if (r.families?.length && !r.families.includes(t.family)) return false;
    if (b.cabin.total < Math.max(r.minSeats, f.pax ?? 0) || (r.maxSeats && b.cabin.total > r.maxSeats)) return false;
    if (r.etops || r.approvals.length || r.layout || r.layouts?.length || r.minPremium || r.clientCabin || k.cabin) return false;
  }
  return runwayFit(b.typeId, at) !== 'no';
}

/**
 * Another aircraft that can reach `at` and fly the window legs without touching its own work: the family first, then
 * another type the work allows (otherTypeFits). v0.27.2 with `readyAt` (the repaired aircraft's time back) it may fly
 * only the first legs, up to its own next job, when the repaired aircraft can still reach the rest on time (CS-TTB
 * flies the Praia rotation home to Lisbon before its Casablanca day; CS-TSM ferries to Lisbon after the part). Pure.
 */
function findSwap(g: GameState, ac: Aircraft, legs: Flight[], at: string, readyAt?: Minute): Swap | null {
  if (!revCount(legs)) return null;
  const fam = typeOf(ac.typeId).family;
  let best: Swap | null = null;
  let rank = Infinity;
  for (const b of Object.values(g.fleet)) {
    if (b.id === ac.id) continue;
    const other = typeOf(b.typeId).family !== fam;
    if (b.status !== 'available' && b.status !== 'flying') continue;
    // v0.7.2 a sold or returning aircraft takes no new work.
    if (b.sale) continue;
    const cur = b.flightId ? g.flights[b.flightId] : undefined;
    const from = cur ? cur.to : b.at;
    const ready = cur ? (cur.eta ?? cur.sta) + turnOf(b) : g.now;
    const arrive = from === at ? ready : Math.max(ready, g.now + 60) + blockMinutes(b.typeId, from, at);
    const turn = turnOf(b);
    // v0.27.2 a booked lease return only counts once it starts (leaving.ts).
    const busy = (to: Minute) =>
      leavesBy(g, b, to) ||
      flightsOf(g, b.id).some((f) => f.status === 'scheduled' && f.kind !== 'positioning' && f.std < to && f.sta > g.now) ||
      Object.values(g.maintenance).some((m) => m.aircraftId === b.id && (m.status === 'planned' || m.status === 'inWork') && m.start < to && m.end > g.now);
    let t = arrive + (from === at ? 30 : turn);
    const all = legs.map((f) => {
      const std = Math.max(f.std, t);
      t = std + f.block + turn;
      return { f, std };
    });
    // The most legs it can fly: all of them, or (a part swap) the first n, the rest left to the repaired aircraft.
    let n = all.length;
    let back: Swap['back'];
    while (n > 0) {
      const last = all[n - 1];
      const fits = !busy(last.std + last.f.block + turn + 3 * 60) && revCount(legs.slice(0, n)) > 0 && (other ? otherTypeFits(g, b, legs.slice(0, n), at) : b.cabin.total >= ac.cabin.total * 0.9);
      if (fits && n === all.length) break;
      if (fits && readyAt !== undefined) {
        const next = legs[n];
        const reach = next.from === at ? readyAt : readyAt + blockMinutes(ac.typeId, at, next.from) + turnOf(ac);
        if (reach <= next.std) {
          if (next.from !== at) back = { to: next.from, by: next.std };
          break;
        }
      }
      n--;
    }
    if (!n) continue;
    // Rank: more legs flown first, then the family, then the earliest there.
    const r = (legs.length - n) * 1e7 + (other ? 1e6 : 0) + (arrive - g.now);
    if (r < rank) {
      rank = r;
      best = { ac: b, from, arrive, moves: all.slice(0, n), ...(back ? { back } : {}) };
    }
  }
  return best;
}

setFindSwap(findSwap);

const holdChips = (g: GameState, h: ReturnType<typeof planHold>): string[] => {
  const n = revCount(h.cancels);
  return n ? [`${plural(n, 'leg')} cancelled`, usd(-cancelCost(g, h.cancels))] : h.moves.length ? [`${plural(h.moves.length, 'leg')} delayed`] : [];
};

/** The 5-option recovery menu (RESEARCH §5.7); always asked, the clock pauses on 'aog'. */
export function aogDecision(g: GameState, ac: Aircraft, f: Flight, m: MaintenanceEvent): void {
  const fixC = m.end + 30;
  const teamEnd = g.now + Math.round((m.end - g.now) * BAL.aogTeamFactor);
  const teamCost = Math.round(range(g, BAL.aogTeamCost[0], BAL.aogTeamCost[1]) / 100) * 100;
  const roll = range(g, BAL.subcharterFactor[0], BAL.subcharterFactor[1]);
  const rivalId = pickRival(g, ac.typeId, [f]);
  const factor = Math.round(roll * rivalFactor(g, rivalId) * 100) / 100;
  const holdC = planHold(g, ac, m.at, fixC);
  const holdT = planHold(g, ac, m.at, teamEnd + 30);
  const win = windowLegs(g, ac, m.at, fixC);
  const sub = subcharterCost(g, win, factor);
  const pen = cancelCost(g, win);
  const swap = findSwap(g, ac, win, m.at, fixC);
  const swapLegs = swap ? swap.moves.map((x) => x.f) : [];
  // v0.30 the legs past the window (16 at most) that still fall inside the repair stay with the aircraft and wait for
  // the part: the card counts what that costs. Left as they were, an empty move into them was planned to leave while
  // the aircraft was still on them (seed 2: CS-TWQ AOG six days at Catania, the rival flew 16 legs, CTA–MAD planned
  // before MAD–LGW landed).
  const restS = planHoldRest(g, ac, m.at, fixC, swapLegs);
  const restW = planHoldRest(g, ac, m.at, fixC, win);
  const restLoss = cancelCost(g, restW.cancels) + subcharterCost(g, restW.cancels, 1);
  const kept = swap?.back ? ` ${ac.reg} flies the rest after the part, from ${city(swap.back.to)}.` : swap && swapLegs.length < win.length ? ` ${ac.reg} flies the rest after the part.` : '';
  // v0.25.1 (ops-aog-rescue) the spare's ferry to the AOG station: fuel and fees at today's price.
  const swapBlock = swap && swap.from !== m.at ? blockMinutes(swap.ac.typeId, swap.from, m.at) : 0;
  const swapCost = swap && swapBlock ? Object.values(ferryCost(swap.ac.typeId, [{ block: swapBlock }], g.market.fuelPrice)).reduce((a, b) => a + b, 0) : 0;
  const hrs = (t: Minute) => `~${fmtDuration(t - g.now)}`;
  const options: DecisionOption[] = [
    // v0.12.1 the repair is paid whatever we choose (said once in the body): the chips show only what each option adds.
    { id: 'courier', label: 'Wait for the part', desc: `A spare comes by courier. Legs wait; base legs held over ${BAL.holdMax / 60} h are cancelled.`, tone: 'warn', chips: [hrs(m.end), ...holdChips(g, holdC), ...longWaitChip(holdC)] },
    { id: 'team', label: 'Fly in an AOG team', desc: 'Engineers and the part on the next flight: faster, dearer.', tone: 'warn', chips: [hrs(teamEnd), `Team ${usd(-teamCost)}`, ...holdChips(g, holdT), ...longWaitChip(holdT)] },
    swap
      ? { id: 'swap', label: `Swap in ${swap.ac.reg}`, desc: `${swap.from === m.at ? `${swap.ac.reg} is here and free: it takes over the legs.` : `${swap.ac.reg} ferries ${swap.from}–${m.at} and takes over the legs.`}${typeOf(swap.ac.typeId).family !== typeOf(ac.typeId).family ? ` A ${typeOf(swap.ac.typeId).short} with its own crew.` : ''}${kept}`, tone: 'good', chips: [swap.from === m.at ? 'No ferry' : `Ferry ${fmtDuration(swapBlock)}`, ...(swapCost ? [usd(-swapCost)] : []), `First leg ${fmtTime(swap.moves[0]?.std ?? swap.arrive)} UTC`, legsChip(swapLegs), ...holdChips(g, restS)] }
      : { id: 'swap', label: 'Swap aircraft', desc: 'No other aircraft that suits these legs is free to take over now.', tone: 'bad', chips: ['Unavailable'] },
    { id: 'subcharter', label: `Sub-charter to ${rivalName(g, rivalId)}`, desc: `A rival flies the legs; we still bill the client. Hurts: ${subHit(g, win.filter(isRevenue)).text || 'nothing'}.`, tone: 'warn', chips: [usd(-sub), ...subcharterLateChip(g, win, rivalId), `Hurts: ${subHit(g, win.filter(isRevenue)).text || 'nothing'}`, legsChip(win), ...holdChips(g, restW)] },
    { id: 'cancel', label: 'Cancel the legs', desc: 'Compensation to the client and a reliability hit.', tone: 'bad', chips: [usd(-pen), 'Reliability −3', legsChip(win), ...holdChips(g, restW)] },
  ];
  // The default is the cheapest way out. v0.15.1 the AOG team when what it saves in compensation and fares beats its
  // fee (S0228: CS-TRF at Frankfurt, 64 h by courier and 6 legs dropped for $90K, while the team's $12K kept two of
  // them); a free aircraft of the family swapped in when the better wait still drops legs (not when the team only
  // delays them: S0228 CS-TQM at Venice, the team $8.3K and 3 legs delayed, while the swap moved 10 legs of Condor's
  // Hamburg programme to CS-TQA, a 2 h 45 ferry, and its crews lost their rest: 2 legs cancelled); a rival only when
  // it costs less than the better wait's compensation and fares.
  const lossC = cancelCost(g, holdC.cancels) + subcharterCost(g, holdC.cancels, 1);
  const lossT = teamCost + cancelCost(g, holdT.cancels) + subcharterCost(g, holdT.cancels, 1);
  const wait = lossT < lossC ? 'team' : 'courier';
  const waitPen = Math.min(lossC, lossT);
  const waitDrops = revCount(wait === 'team' ? holdT.cancels : holdC.cancels) > 0;
  let def = waitDrops && swap ? 'swap' : waitDrops && sub + restLoss < waitPen ? 'subcharter' : wait;
  // v0.25.1 (ops-aog-rescue) the better wait leaves a revenue leg more than a day late (the leg that brings a
  // charter's passengers home is never dropped, so it waited 69–86 h behind a tug's damage): a rescue is the
  // default, the cheapest of our spare's ferry, the rival flying only the waiting legs (the rest wait for the part)
  // and the rival flying the whole window, among those that fly the waiting legs within the day.
  const long = longWaits(wait === 'team' ? holdT : holdC);
  const longLegs = long.map((x) => x.f);
  let rescue = '';
  let flyCost = 0;
  if (long.length) {
    const ids = new Set(longLegs.map((x) => x.id));
    const within = (late: number) => late <= BAL.aogRescueMin;
    const swapOk = !!swap && longLegs.every((x) => swapLegs.includes(x)) && swap.moves.every(({ f: x, std }) => !ids.has(x.id) || within(std - (x.schedStd ?? x.std)));
    const lateBy = (legs: Flight[]) => (rivalId ? subcharterTimes(g, legs, rivalId) : null);
    const winT = lateBy(win);
    const subOk = !!winT && longLegs.every((x) => win.includes(x) && within((winT.get(x.id) ?? x.std) - (x.schedStd ?? x.std)));
    const flyT = lateBy(longLegs);
    // Only when it is less than the whole window (else it is the sub-charter option itself).
    const flyOk = !!flyT && win.filter(isRevenue).some((x) => !ids.has(x.id)) && longLegs.every((x) => within((flyT.get(x.id) ?? x.std) - (x.schedStd ?? x.std)));
    flyCost = (wait === 'team' ? teamCost : 0) + subcharterCost(g, longLegs, factor);
    if (flyOk) {
      const name = rivalName(g, rivalId);
      options.splice(4, 0, {
        id: 'flyHome', label: `${name} flies ${longLegs.length === 1 ? longLegs[0].no : plural(longLegs.length, 'leg')}`,
        desc: `${name} flies the ${longLegs.length === 1 ? 'leg' : 'legs'} that would wait over ${BAL.aogRescueMin / 60} h; the rest wait for ${wait === 'team' ? 'the AOG team' : 'the part'}.`,
        tone: 'good', chips: [usd(-flyCost), ...subcharterLateChip(g, longLegs, rivalId), `Hurts: ${subHit(g, longLegs).text || 'nothing'}`, ...holdChips(g, wait === 'team' ? holdT : holdC).filter((c) => !/delayed$/.test(c)), legsChip(longLegs)],
      });
    }
    const pickR = [swapOk ? { id: 'swap', cost: swapCost } : null, flyOk ? { id: 'flyHome', cost: flyCost + waitPen - (wait === 'team' ? teamCost : 0) } : null, subOk ? { id: 'subcharter', cost: sub + restLoss } : null]
      .filter((x): x is { id: string; cost: number } => !!x)
      .sort((a, b) => a.cost - b.cost)[0];
    if (pickR) def = rescue = pickR.id;
  }
  const lead = long[0];
  const rescueText = lead && rescue ? ` Waiting, ${lead.f.no} leaves ${lateH(lead)} h late: ${rescue === 'swap' ? `${swap!.ac.reg} can fly it` : `${rivalName(g, rivalId)} can fly it`}.` : '';
  ask(g, {
    kind: 'aog', title: `AOG: ${ac.reg} at ${city(m.at)}`,
    body: `${m.cause}. ${f.no} ${f.from}–${f.to} can't leave. With a part by courier the aircraft is back in about ${Math.round((m.end - g.now) / 60)} h. The repair costs about ${usd(m.cost)} whichever you choose.${rescueText}`,
    options, defaultOption: def, expires: g.now + BAL.aogDecisionMin, ref: { kind: 'aircraft', id: ac.id },
    data: { aircraftId: ac.id, maintId: m.id, flightId: f.id, teamEnd, teamCost, factor, rivalId, cutC: revCount(holdC.cancels), cutT: revCount(holdT.cancels), ...(rescue ? { rescue } : {}), ...(long.length ? { wait, flyIds: longLegs.map((x) => x.id).join(','), flyCost } : {}) },
  }, true);
}

/** v0.25.1 (ops-aog-rescue) revenue legs a wait moves more than BAL.aogRescueMin past their schedule, latest first. Pure. */
function longWaits(h: ReturnType<typeof planHold>): { f: Flight; std: Minute }[] {
  return h.moves.filter(({ f, std }) => isRevenue(f) && std - (f.schedStd ?? f.std) > BAL.aogRescueMin).sort((a, b) => lateH(b) - lateH(a));
}
const lateH = ({ f, std }: { f: Flight; std: Minute }) => Math.round((std - (f.schedStd ?? f.std)) / 60);
/** v0.25.1 the wait's chip when a leg would leave over a day late: 'Up to 86 h late'. */
const longWaitChip = (h: ReturnType<typeof planHold>): string[] => {
  const w = longWaits(h);
  return w.length ? [`Up to ${lateH(w[0])} h late`] : [];
};

/** v0.12.1 the card's count of cancelled legs no longer holds (the schedule changed since): the result says what happened. */
function changedText(n: number, data: Data | undefined, key: string): string {
  if (data?.[key] === undefined || num(data, key) === n) return '';
  return n ? `. ${plural(n, 'leg')} cancelled after all (the card said ${num(data, key)})` : `. No leg had to be cancelled (the card said ${num(data, key)})`;
}

function resolveAog(g: GameState, d: Decision, opt: string): ActionResult {
  const ac = g.fleet[str(d.data, 'aircraftId')];
  const m = g.maintenance[str(d.data, 'maintId')];
  if (!ac || !m || m.status !== 'inWork') return { ok: true, msg: 'The aircraft is already fixed' };
  const fix = () => m.end + 30;
  switch (opt) {
    case 'courier': {
      m.fix = 'courier';
      const h = planHold(g, ac, m.at, fix());
      const said = changedText(revCount(h.cancels), d.data, 'cutC');
      applyHold(g, h, 'AOG: waiting for parts');
      return { ok: true, msg: `${ac.reg}: part on its way, back about ${fmtDateTime(m.end)}${said}` };
    }
    case 'team': {
      m.fix = 'team';
      setAogEnd(g, m, num(d.data, 'teamEnd'));
      m.cost += num(d.data, 'teamCost');
      const h = planHold(g, ac, m.at, fix());
      const said = changedText(revCount(h.cancels), d.data, 'cutT');
      applyHold(g, h, 'AOG: engineering team');
      return { ok: true, msg: `AOG team flying to ${city(m.at)}, ${ac.reg} back about ${fmtDateTime(m.end)}${said}` };
    }
    case 'swap': {
      const win = windowLegs(g, ac, m.at, fix());
      const sw = findSwap(g, ac, win, m.at, fix());
      if (!sw) return { ok: false, error: 'No aircraft can take over now' };
      if (sw.from !== m.at && !planPositioning(g, sw.ac.id, m.at, sw.moves[0].std, 'ferry', null)) return { ok: false, error: `${sw.ac.reg} can't reach ${m.at} in time` };
      m.fix = 'courier';
      for (const { f, std } of sw.moves) if (f.status === 'scheduled' && std !== f.std) moveFlight(g, f, std, 'AOG: aircraft swap');
      for (const { f } of sw.moves) f.delay = 0;
      const moved = sw.moves.map((x) => x.f);
      reassignFlights(g, moved.map((x) => x.id), sw.ac.id);
      // v0.30 what it keeps inside the repair waits for the part (planHoldRest).
      applyHold(g, planHold(g, ac, m.at, fix()), 'AOG: waiting for parts');
      // v0.27.2 a part swap: the repaired aircraft ferries to the legs it keeps.
      const back = sw.back && planPositioning(g, ac.id, sw.back.to, sw.back.by, 'ferry', null);
      const rest = moved.length < win.length ? `, ${ac.reg} flies the rest after the part${sw.back ? (back ? ` (ferry to ${city(sw.back.to)})` : `: plan its ferry to ${city(sw.back.to)}`) : ''}` : '';
      return { ok: true, msg: `${sw.ac.reg} takes over ${plural(revCount(moved), 'leg')} from ${ac.reg}${rest}` };
    }
    case 'subcharter': {
      const win = windowLegs(g, ac, m.at, fix());
      const rival = str(d.data, 'rivalId');
      const out: { hit?: SubHit } = {};
      const chip = subcharterLateChip(g, win, rival)[0];
      const n = subcharterLegs(g, win, rival, subcharterCost(g, win, num(d.data, 'factor') || 1.5), out);
      // v0.30 the legs past the window wait for the part (planHoldRest).
      applyHold(g, planHold(g, ac, m.at, fix()), 'AOG: waiting for parts');
      return { ok: true, msg: `${rivalName(g, rival)} flies ${plural(n, 'leg')} for us${chip ? ` (${chip.toLowerCase()})` : ''}.${noticeText(g, win.find(isRevenue), out.hit)}` };
    }
    case 'flyHome': {
      // v0.25.1 (ops-aog-rescue) the rival flies the legs that would wait over a day; the rest wait for the repair.
      const legs = str(d.data, 'flyIds').split(',').map((id) => g.flights[id]).filter((x): x is Flight => x?.status === 'scheduled' && x.aircraftId === ac.id);
      if (!legs.length) return { ok: false, error: 'Those legs have already changed' };
      const rival = str(d.data, 'rivalId');
      if (str(d.data, 'wait') === 'team') {
        m.fix = 'team';
        setAogEnd(g, m, num(d.data, 'teamEnd'));
        m.cost += num(d.data, 'teamCost');
      } else m.fix = 'courier';
      const out: { hit?: SubHit } = {};
      const n = subcharterLegs(g, legs, rival, subcharterCost(g, legs, num(d.data, 'factor') || 1.5), out);
      applyHold(g, planHold(g, ac, m.at, fix()), m.fix === 'team' ? 'AOG: engineering team' : 'AOG: waiting for parts');
      return { ok: true, msg: `${rivalName(g, rival)} flies ${plural(n, 'leg')} for us; ${ac.reg} back about ${fmtDateTime(m.end)}.${noticeText(g, legs[0], out.hit)}` };
    }
    case 'cancel': {
      const win = windowLegs(g, ac, m.at, fix());
      const pen = cancelLegs(g, win, 'AOG', 3);
      // v0.30 the legs past the window wait for the part (planHoldRest).
      applyHold(g, planHold(g, ac, m.at, fix()), 'AOG: waiting for parts');
      return { ok: true, msg: `${plural(revCount(win), 'leg')} cancelled, ${usd(pen)} compensation` };
    }
  }
  return { ok: false, error: 'Unknown option' };
}

// ---------- crew short ----------

const SLOT_ORDER: Role[] = ['CPT', 'FO', 'PUR', 'CC'];
const UNFIT: CrewStatus[] = ['sick', 'leave', 'training', 'joining'];
/** Legality issues a later departure can cure (the rest are the person's, not the hour's). */
const TIME_CURES: IssueCode[] = ['rest', 'location', 'fdp'];

/** The leg and those after it until the aircraft is back where it is, or at its station (the trip to cover). */
function tripLegs(g: GameState, ac: Aircraft, f: Flight): Flight[] {
  const station = stationOf(g, f);
  const out: Flight[] = [];
  let loc = f.from;
  let started = false;
  for (const x of flightsOf(g, ac.id)) {
    if (!started) {
      if (x !== f) continue;
      started = true;
    }
    if (x.status !== 'scheduled') continue;
    if (out.length && (loc === f.from || loc === station)) break;
    if (x.from !== loc || out.length >= 16) break;
    out.push(x);
    loc = x.to;
  }
  return out;
}

/** Seats still to crew: the empty ones, a whole fresh complement when the rostered crew is out of hours, none when covered. */
function rolesNeeded(g: GameState, f: Flight, ac: Aircraft): Role[] {
  const cs = flightCrewStatus(g, f.id);
  if (cs.level === 'ok' || cs.level === 'tight') return [];
  if (cs.missing.length) return [...cs.missing];
  return complement(ac.typeId, ac.cabin.total, { extraCabin: f.contractId ? g.contracts[f.contractId]?.requirements.extraCabin ?? 0 : 0 });
}

/**
 * When crew at `at` could report for these seats for a duty of `need` minutes: rested, not sick or on leave then,
 * and not rostered on other work in that window (crew on duty count from their release and rest). Null when the
 * seats can't all be filled from there. Pure.
 */
function readyAt(g: GameState, roles: Role[], at: string, family: RatingFamily, need: number, own: Set<string>, p?: Pairing): Minute | null {
  const cand: { c: CrewMember; t: Minute }[] = [];
  for (const c of Object.values(g.crew)) {
    if (c.loc !== at || !c.ratings.includes(family) || UNFIT.includes(c.status)) continue;
    // v0.7.1: the roster's own verdict. Someone it refuses for a reason no wait cures (another trip, a limit,
    // a block, the rating) is not a crew the flight could wait for; rest, place and the day's length are.
    if (p && !p.slots.some((s) => s.crewId === c.id)) {
      const plan = planCrew(g, c, p, segsOf(g, c, p.id), false);
      if (plan.issues.some((i) => i.level === 'illegal' && !TIME_CURES.includes(i.code))) continue;
    }
    let t = c.restUntil;
    if (c.status === 'onDuty') {
      const d = rosterOf(g, c.id, g.now, g.now + 1).find((x) => x.report <= g.now && !x.done);
      if (!d) continue;
      const f0 = g.flights[d.flightIds[0]];
      // Crew round (Nov 2026): a crew held at the gate before their first leg left (out of hours on the day's length)
      // are stood down and report afresh 6 h after their report (crew/duties.ts syncDuty's `held`: the same clock).
      // Left out, the wait for a leg whose only crew were its own ran to the next ticket from base: 24 h, and a world
      // tour's leg home was given up after three such waits.
      if (f0?.status === 'scheduled' && f0.from === at) t = d.report + 6 * 60;
      else if (d.restAt !== at) continue;
      else t = d.release + minRest({ dutyMin: d.release - d.report, atHome: at === c.base, augmented: d.augment > 0, tzShift: 0, extended: !!d.ext });
    }
    t = Math.max(g.now, t);
    const end = t + need;
    if (c.blocks?.some((b) => b.from < end && b.to > t)) continue;
    if (rosterOf(g, c.id, t, end).some((x) => !x.done && !own.has(x.id))) continue;
    cand.push({ c, t });
  }
  cand.sort((a, b) => a.t - b.t || (a.c.id < b.c.id ? -1 : 1));
  const taken = new Set<string>();
  let ready = g.now;
  for (const role of [...roles].sort((a, b) => SLOT_ORDER.indexOf(a) - SLOT_ORDER.indexOf(b))) {
    const x = cand.find((y) => !taken.has(y.c.id) && y.c.role === role) ?? cand.find((y) => !taken.has(y.c.id) && canFill(role, y.c.role));
    if (!x) return null;
    taken.add(x.c.id);
    ready = Math.max(ready, x.t);
  }
  return ready;
}

/** v0.7.1: airports of the nearest free rated crew who could fill one of the seats (besides `dep`), nearest first. */
function nearestFreeAt(g: GameState, roles: Role[], family: RatingFamily, dep: string, n: number): string[] {
  const km = new Map<string, number>();
  for (const c of Object.values(g.crew)) {
    if (c.loc === dep || km.has(c.loc) || !c.ratings.includes(family) || UNFIT.includes(c.status) || c.status === 'onDuty') continue;
    if (!roles.some((r) => canFill(r, c.role))) continue;
    km.set(c.loc, distance(c.loc, dep));
  }
  return [...km].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n).map((x) => x[0]);
}

const ceilHour = (t: Minute) => Math.ceil(t / 60) * 60;

/**
 * When a legal crew could take the leg: crew free at the airport once rested, else a free set from the leg's
 * station (a deployment's hotel), our home base or the two nearest airports with free crew, flown in on a ticket.
 * v0.7.1: with a duty, the real airline timetable (crew/timeline outTicket): a ticket that fits the current report
 * means no wait; otherwise the earliest arrival plus the connection, or a night's rest first when ticket and duty
 * would make one day too long. Without a duty the old estimate (check-in, the flight, 3 h before report). A day
 * out when nobody is free. Pure.
 */
export function crewReadyAt(g: GameState, f: Flight, ac: Aircraft): Minute {
  const roles = rolesNeeded(g, f, ac);
  const report = reportMinutes(ac.typeId).report;
  const fam = typeOf(ac.typeId).family;
  // The duty to cover: report, the trip's legs and turns, 30 min after the last one (capped at a long FDP).
  const legs = tripLegs(g, ac, f);
  const need = Math.min(14 * 60, report + legs.reduce((s, x) => s + x.block, 0) + Math.max(0, legs.length - 1) * turnOf(ac) + 30);
  const own = new Set(legs.map((x) => x.dutyId).filter((x): x is string => !!x));
  let t = Infinity;
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  const here = roles.length ? readyAt(g, roles, f.from, fam, need, own, p) : g.now;
  if (here !== null) t = here + report;
  const timetable = !!d && !!p && d.flightIds[0] === f.id && roles.length > 0;
  const origins = new Set([stationOf(g, f), g.company.homeBase, ...(timetable ? nearestFreeAt(g, roles, fam, f.from, 2) : [])]);
  for (const from of origins) {
    if (from === f.from) continue;
    const blk = ticketBlock(from, f.from);
    if (timetable) {
      const r = readyAt(g, roles, from, fam, need + blk + BAL.deadheadCheckIn, own, p);
      if (r === null) continue;
      const o = outTicket(g, p!, d!, from, r);
      if (!o.why) {
        t = Math.min(t, o.plan.sta + OUT_CONNECT + report);
        continue;
      }
      const first = ceilHour(Math.max(g.now, r) + BAL.deadheadCheckIn);
      const b = dhBlock(from, f.from);
      const fits = d!.fdp + b + OUT_CONNECT + BAL.deadheadCheckIn <= d!.maxFdp + (d!.discretion ?? 0) - 30;
      const rest = minRest({ dutyMin: b + BAL.deadheadCheckIn, atHome: false, augmented: false, tzShift: 0 });
      t = Math.min(t, first + b + (fits ? OUT_CONNECT : rest) + report);
      continue;
    }
    // v0.5.2: tickets take the airline itinerary's time (a connection included), as crew planning books them.
    let travel = BAL.deadheadCheckIn + blk + 180;
    // Too long for one duty with the ticket in it: the crew flies out the day before and rests first.
    if (travel + need > 13 * 60) travel += 10 * 60;
    const r = readyAt(g, roles, from, fam, need + travel, own);
    if (r !== null) t = Math.min(t, r + travel + report);
  }
  if (t === Infinity) t = g.now + DAY;
  return Math.max(g.now + 60, Math.ceil(t / 5) * 5);
}

/** Decision option ids at the gate: Crew Control fixes (v0.7.1); 'standby' in old saves maps to 'delay'. */
const GATE_FIXES: CrewFix[] = ['delay', 'jet', 'subcharter', 'cancel'];

export function crewShortDecision(g: GameState, f: Flight, ac: Aircraft): void {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const cs = flightCrewStatus(g, f.id);
  const legs = tripLegs(g, ac, f);
  // v0.9 round 4: the overrun as it stands at the gate now (the hold so far included), not the FDP written at the first attempt.
  const overRaw = d ? Math.max(d.fdp - d.maxFdp, liveOver(g, f) ?? -Infinity) : 0;
  const fdpNow = d ? d.maxFdp + overRaw : 0;
  const over = d ? overRaw - (d.discretion ?? 0) : 0;
  // v0.7.3 ORO.FTL.205(f): only once the crew have reported (unforeseen, at or after report).
  // v0.9 only for the unforeseen (UPDATE-0.9.md §U.3).
  const canDisc = !!d && !cs.missing.length && over > 0 && discretionCheck(g, d.id, fdpNow).ok;
  const roll = range(g, BAL.subcharterFactor[0], BAL.subcharterFactor[1]);
  const rivalId = pickRival(g, ac.typeId, legs);
  const factor = Math.round(roll * rivalFactor(g, rivalId) * 100) / 100;
  const ready = crewReadyAt(g, f, ac);
  const wait = ready - g.now;
  const station = stationOf(g, f);
  // Waiting: the leg leaves at `ready` (its own wave too is dropped past the lateness cap), the rest follow.
  const later = planRecovery(g, ac, f.from, ready, Math.min(f.std, g.now));
  const sub = subcharterCost(g, legs, factor);
  const pen = cancelCost(g, legs);
  const fm = closureCause(g, f);
  // v0.7.1: the options read as Crew Control's solutions (the engine's pick, delay, jet, sub-charter, cancel).
  const view = crewControl(g, f.id);
  const avail = view ? view.solutions.filter((s) => s.available) : [];
  const wanted: CrewFix[] = [];
  for (const id of [avail[0]?.id, ...GATE_FIXES]) if (id && !wanted.includes(id) && (avail.some((s) => s.id === id) || id === 'delay' || id === 'cancel')) wanted.push(id);
  const tone = (id: CrewFix): DecisionOption['tone'] => (id === 'cancel' ? 'bad' : id === 'autoFix' || id === 'deadhead' || id === 'callIn' ? 'good' : 'warn');
  const options: DecisionOption[] = wanted.slice(0, 5).map((id) => {
    const s = avail.find((y) => y.id === id);
    if (id === 'delay' && !s) {
      return {
        id, label: 'Wait for a legal crew',
        desc: f.from === station ? 'A rested crew from the station takes the leg. Passengers wait.' : 'The crew finishes its rest, or a standby crew flies in on a ticket. Passengers wait.',
        tone: 'warn', chips: [`Delay ~${fmtDuration(wait)}`, ...holdChips(g, later)],
      };
    }
    // v0.12.1 (Goma) a closure keeps crew out (or bars the leg): cancelling is force majeure.
    if (id === 'cancel' && !s) return fm
      ? { id, label: 'Cancel the trip', desc: `Force majeure (${fm.title}): no compensation and no reliability hit.`, tone: 'bad', chips: ['Force majeure', legsChip(legs)] }
      : { id, label: 'Cancel the trip', desc: 'Compensation and a reliability hit.', tone: 'bad', chips: [usd(-pen), 'Reliability −3', legsChip(legs)] };
    return { id, label: s!.label, desc: s!.desc, tone: tone(id), chips: s!.chips.length ? s!.chips : id === 'delay' ? [`Delay ~${fmtDuration(wait)}`, ...holdChips(g, later)] : [] };
  });
  if (canDisc && !options.some((o) => o.id === 'discretion')) options.splice(1, 0, { id: 'discretion', label: "Commander's discretion", desc: `The captain extends the duty by ${fmtDuration(over)} (up to 2 h, 3 h with an augmented crew).`, tone: 'warn', chips: ['Morale −3', `FDP +${fmtDuration(over)}`] });
  // Sub-charter when waiting would cancel revenue legs and the rival costs less than their compensation and fares.
  const lost = cancelCost(g, later.cancels) + subcharterCost(g, later.cancels, 1);
  const def = canDisc ? 'discretion' : revCount(legs) && revCount(later.cancels) && sub < lost && options.some((o) => o.id === 'subcharter') ? 'subcharter' : 'delay';
  const card = view?.card;
  const what = cs.missing.length
    ? `no legal ${[...new Set(cs.missing)].join('/')} can take it`
    : over > 0 ? `the crew would run ${fmtDuration(over)} over their duty limit` : 'the rostered crew is out of hours';
  // v0.9 round 4 (§T, §V): titled by the alert kind; the flight number once; the hurt as prose.
  const hours = crewAlertKind(g, f.id) === 'hours';
  ask(g, {
    kind: 'crewShort', title: `${hours ? 'Crew out of hours' : 'Crew short'}: ${f.no} ${f.from}–${f.to}`,
    // Raised before the flight has waited at all (the departure check): no 'waiting 0m'.
    body: card ? `${card.what.replace(` for ${f.no}`, '')}. ${card.why} ${hurtProse(card)}.${f.delay > 0 ? ` It has been waiting ${fmtDuration(f.delay)} at ${city(f.from)}.` : ''}` : f.delay > 0 ? `${f.no} has been waiting ${fmtDuration(f.delay)} at ${city(f.from)}: ${what}.` : `${f.no} is held at ${city(f.from)}: ${what}.`,
    options, defaultOption: def, expires: g.now + 60, ref: { kind: 'flight', id: f.id },
    data: { flightId: f.id, aircraftId: ac.id, dutyId: d?.id ?? '', factor, rivalId, subCost: Math.round(sub) },
  });
}

/** Fills empty slots of the flight's trip (crew off duty called in lose a day off: morale −4; home standby first, no hit). */
function fillSlots(g: GameState, f: Flight): number {
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  let n = 0;
  // (The seats as they were: a fill may split the trip and drop the empty leg's cabin seats from this part.)
  for (const s of [...(p?.slots ?? [])]) {
    const i = p!.slots.indexOf(s);
    if (i < 0 || s.crewId || s.above) continue;
    const r = replaceCrew(g, p!.id, i);
    const c = r.ok && r.data ? g.crew[r.data.crewId] : undefined;
    if (c) {
      n++;
      if (!calledNow(g, c.id)) moraleShock(g, c, 'pay', -4);
    }
  }
  return n;
}

/**
 * Holds the leg until a crew can take it and re-rosters against the new time; a second try goes to the next
 * estimate (at least 2 h on). Departure retries the rest (flights.crewProblem) before giving the rotation up.
 */
function waitForCrew(g: GameState, f: Flight, ac: Aircraft): boolean {
  f.crewDecided = true;
  let t = crewReadyAt(g, f, ac);
  for (let i = 0; i < 2; i++) {
    // The first wait is the player's (its chips showed what it drops); on a second, ops sub-charter dropped waves when cheaper.
    // v0.12.1 (Goma) at an airport a closure keeps crew out of, what the wait drops is force majeure.
    underClosure(g, f, () => delayChain(g, f, t, 'Waiting for a legal crew', true, i > 0));
    rerosterFrom(g, ac.id, g.now);
    if (f.status !== 'scheduled' || !crewBlocked(g, f)) return true;
    const next = crewReadyAt(g, f, ac);
    t = next > f.std ? next : f.std + 120;
  }
  return false;
}

function resolveCrewShort(g: GameState, d: Decision, opt: string): ActionResult {
  const f = g.flights[str(d.data, 'flightId')];
  const ac = f?.aircraftId ? g.fleet[f.aircraftId] : undefined;
  if (!f || !ac || f.status !== 'scheduled') return { ok: true, msg: 'The flight has already been handled' };
  const legs = tripLegs(g, ac, f);
  if (opt === 'standby') opt = 'delay';
  switch (opt) {
    case 'delay': {
      const ok = waitForCrew(g, f, ac);
      return { ok: true, msg: ok ? `${f.no} now off blocks ${fmtTime(f.std)} UTC` : `${f.no} waits: no legal crew yet, operations keep trying` };
    }
    case 'discretion': {
      const dd = g.duties[str(d.data, 'dutyId')];
      const r = applyDiscretion(g, str(d.data, 'dutyId'), dd ? dd.maxFdp + Math.max(dd.fdp - dd.maxFdp, liveOver(g, f) ?? -Infinity) : undefined);
      if (!r.ok) return r;
      f.crewDecided = true;
      schedule(g, g.now, 'flight.dep', f.id, f.ev);
      return r;
    }
    case 'subcharter': {
      // v0.7.1: Crew Control's quote (the rival and price the player saw); the rolled rival when it can't.
      const r = applyCrewFix(g, f.id, 'subcharter', { confirmed: true });
      if (r.ok) return { ok: true, msg: r.msg };
      const rival = str(d.data, 'rivalId');
      const out: { hit?: SubHit } = {};
      const n = subcharterLegs(g, legs, rival, subcharterCost(g, legs, num(d.data, 'factor') || 1.5), out);
      return { ok: true, msg: `${rivalName(g, rival)} flies ${plural(n, 'leg')} for us.${noticeText(g, legs.find(isRevenue), out.hit)}` };
    }
    case 'cancel': {
      const r = applyCrewFix(g, f.id, 'cancel', { confirmed: true });
      if (r.ok) return { ok: true, msg: r.msg };
      const pen = underClosure(g, f, () => cancelLegs(g, legs, 'Crew shortage', 3));
      return { ok: true, msg: `${plural(revCount(legs), 'leg')} cancelled, ${pen ? `${usd(pen)} compensation` : 'no compensation'}` };
    }
    case 'autoFix':
    case 'deadhead':
    case 'jet':
    case 'callIn':
    case 'swap': {
      const r = applyCrewFix(g, f.id, opt, { confirmed: true });
      if (!r.ok) return r;
      f.crewDecided = true;
      if (f.status === 'scheduled' && !crewBlocked(g, f)) schedule(g, g.now, 'flight.dep', f.id, f.ev);
      else if (f.status === 'scheduled') waitForCrew(g, f, ac);
      return { ok: true, msg: r.msg };
    }
  }
  return { ok: false, error: 'Unknown option' };
}

/**
 * B2 posts 'sickCrew' (data crewId, flightId) when nobody legal can refill a slot. Its options (call in a crew
 * member / sub-charter / cancel) replace DESIGN's deadhead / blocked-seat / delay trio: the call-in deadheads a
 * replacement through replaceCrew, and a delay is what happens anyway at departure (crew-short decision).
 */
function resolveSick(g: GameState, d: Decision, opt: string): ActionResult {
  const f = g.flights[str(d.data, 'flightId')];
  const ac = f?.aircraftId ? g.fleet[f.aircraftId] : undefined;
  if (!f || !ac || f.status !== 'scheduled') return { ok: true, msg: 'The flight has already been handled' };
  const legs = tripLegs(g, ac, f);
  switch (opt) {
    case 'callIn': {
      const n = fillSlots(g, f);
      if (!n) rerosterFrom(g, ac.id, g.now);
      const ok = flightCrewStatus(g, f.id).level;
      return { ok: true, msg: ok === 'ok' || ok === 'tight' ? `${f.no} is crewed again` : `Nobody could be called in yet: ops will try again before ${f.no}` };
    }
    case 'subcharter': {
      const rival = pickRival(g, ac.typeId, legs);
      const factor = range(g, BAL.subcharterFactor[0], BAL.subcharterFactor[1]) * rivalFactor(g, rival);
      const out: { hit?: SubHit } = {};
      const n = subcharterLegs(g, legs, rival, subcharterCost(g, legs, factor), out);
      return { ok: true, msg: `${rivalName(g, rival)} flies ${plural(n, 'leg')} for us.${noticeText(g, legs.find(isRevenue), out.hit)}` };
    }
    case 'cancel': {
      const pen = cancelLegs(g, legs, 'Crew sickness', 3);
      return { ok: true, msg: `${plural(revCount(legs), 'leg')} cancelled, ${usd(pen)} compensation` };
    }
  }
  return { ok: false, error: 'Unknown option' };
}

// ---------- payments and solvency ----------

/** `player`: re-opened from credit control's note (never taken by the head again; must be asked). */
export function latePaymentDecision(g: GameState, r: Receivable, player = false): void {
  const cl = g.clients[r.clientId];
  const name = cl?.name ?? 'A client';
  const days = Math.floor((g.now - r.due) / DAY);
  const ct = r.contractId ? g.contracts[r.contractId] : undefined;
  const live = !!ct && (ct.status === 'active' || ct.status === 'signed');
  // v0.16 the bank's factoring quote with recourse (engine/finance); the flat sale when the invoice is not eligible.
  const fq = factorQuote(g, r.id, true);
  ask(g, {
    kind: 'latePayment', title: `${name} is ${days} days late`, ref: { kind: 'receivable', id: r.id },
    body: `${usd(r.amount)} for ${r.desc} was due ${fmtDay(r.due)}.`,
    options: [
      { id: 'wait', label: 'Wait', desc: 'They usually pay in the end; until then the cash is not ours.', chips: [`${usd(r.amount)} outstanding`, 'No cost'] },
      // v0.8 a favour: waive the 3 % a year late-payment interest.
      { id: 'waive', label: 'Waive the interest', desc: 'Wait, and tell them we will not charge late-payment interest. A favour they remember.', tone: 'good', chips: [`Relation +${BAL.v08.rel.waiveInterest}`, `${usd(r.amount)} outstanding`] },
      // v0.16 review: an invoice the bank already holds (factored) is not for sale again.
      ...(r.factor ? [] : [fq && !fq.why
        ? { id: 'factor', label: 'Sell the invoice', desc: `The bank advances ${Math.round((fq.advance / r.amount) * 100)}% less a ${(fq.feePct * 100).toFixed(1)}% fee now, and the rest when ${name} pays. Unpaid ${BAL.v016.finance.factoring.buyBackDays} days past due, we buy it back.`, tone: 'warn' as const, chips: [`+${usd(fq.now)} now`, usd(-fq.fee), `${usd(fq.balance)} later`] }
        : { id: 'factor', label: 'Sell the invoice', desc: `A factor pays now, less ${Math.round(BAL.factorDiscount * 100)}%.`, tone: 'warn' as const, chips: [`+${usd(r.amount * (1 - BAL.factorDiscount))} now`, usd(-r.amount * BAL.factorDiscount)] }]),
      live
        ? { id: 'threaten', label: 'Threaten to suspend service', desc: 'A letter saying we stop flying for them unless paid; usually works within a week, but they will not forget it.', tone: 'bad', chips: ['Relation −20', '70%: paid within 7 days'] }
        : { id: 'threaten', label: 'Send a formal demand', desc: "A lawyer's letter; usually works within a week, but they will not forget it.", tone: 'bad', chips: ['Relation −20', '70%: paid within 7 days'] },
    ],
    defaultOption: 'wait', expires: g.now + 2 * DAY, data: { receivableId: r.id, clientId: r.clientId, ...(player ? { player: true } : {}) },
  }, player);
}

/** v0.9 round 4 (§5.3 override): "Change" on credit control's note asks the late-payment decision again. Action. */
export function reopenLatePayment(g: GameState, receivableId: string): ActionResult<{ decisionId: string }> {
  const r = g.finance.receivables.find((x) => x.id === receivableId);
  if (!r || r.paid !== null) return { ok: false, error: 'Already paid' };
  const open = g.decisions.find((d) => d.kind === 'latePayment' && d.data?.receivableId === r.id);
  if (open) return { ok: true, data: { decisionId: open.id } };
  latePaymentDecision(g, r, true);
  const d = g.decisions.find((x) => x.kind === 'latePayment' && x.data?.receivableId === r.id);
  return d ? { ok: true, data: { decisionId: d.id } } : { ok: false, error: 'Could not reopen the decision' };
}

/** v0.9 round 4 ops/heads.ts: a late-payment option the player applied (soon after the head's counts as an override). */
let receivableHook: ((g: GameState, receivableId: string) => void) | null = null;
export function setReceivableHook(f: typeof receivableHook): void {
  receivableHook = f;
}

function resolveLatePayment(g: GameState, d: Decision, opt: string): ActionResult {
  const r = g.finance.receivables.find((x) => x.id === str(d.data, 'receivableId'));
  if (!r || r.paid !== null) return { ok: true, msg: 'Already paid' };
  receivableHook?.(g, r.id);
  const name = g.clients[r.clientId]?.name ?? 'The client';
  if (opt === 'wait') return { ok: true, msg: `We keep waiting for ${name}` };
  if (opt === 'waive') {
    bumpClient(g, r.clientId, BAL.v08.rel.waiveInterest, 'Waived the late-payment interest');
    return { ok: true, msg: `Interest waived; we keep waiting for ${name}` };
  }
  if (opt === 'factor') {
    // v0.16 review: sold to the bank already: nothing to sell again (the flat sale below would pay the whole amount a second time).
    if (r.factor || r.factored) return { ok: false, error: `Already sold to the bank: they collect it from ${name}` };
    // v0.16 through the bank when the invoice is eligible (engine/finance); else the flat sale as before.
    const fq = factorQuote(g, r.id, true);
    if (fq && !fq.why) return factorInvoice(g, r.id, true);
    const fee = Math.round(r.amount * BAL.factorDiscount);
    cashOnly(g, r.amount, 'bank');
    // v0.22.1 a factoring fee is a bank fee (as the bank's own factoring books it), not interest.
    post(g, 'bankFees', -fee);
    r.paid = g.now;
    r.factored = true;
    return { ok: true, msg: `Invoice sold: ${usd(r.amount - fee)} in` };
  }
  if (opt === 'threaten') {
    bumpClient(g, r.clientId, -20, 'We threatened to stop flying over an invoice');
    if (chance(g, 0.7)) {
      r.payAt = Math.min(r.payAt, g.now + int(g, 1, 7) * DAY);
      schedule(g, r.payAt, 'payment', r.id);
      return { ok: true, msg: `${name} promises to pay by ${fmtDay(r.payAt)}` };
    }
    return { ok: true, msg: `${name} does not reply; the invoice stays open` };
  }
  return { ok: false, error: 'Unknown option' };
}

/**
 * The investor's rescue. v0.16.2: sized to the hole, not a flat sum: enough to clear the overdraft and pay the coming
 * month-end bill (`bill`, from finance), never less than the old $2–4M offer; a bigger cheque buys a bigger stake (25–49 %).
 * The player's save of 1 May 2028: $3.20M arrived the minute the $3.33M month-end bill went out, so cash read the same.
 */
export function rescueDecision(g: GameState, bill = 0): void {
  const base = Math.round(range(g, BAL.rescueCash[0], BAL.rescueCash[1]) / 100_000) * 100_000;
  const need = rescueNeed(g.company.cash, bill);
  const amount = Math.max(base, need);
  const stake = rescueStake(amount);
  ask(g, {
    kind: 'rescue', title: 'An investor offers a rescue',
    body: `Cash has been negative for ${BAL.rescueDays} days (now ${usd(g.company.cash)}). A private-equity fund offers ${usd(amount)} for ${stake}% of the company: enough to clear the overdraft and pay the next month-end bills (${usd(bill)}).`,
    options: [
      { id: 'accept', label: 'Take the money', desc: 'Cash now; the market notices.', tone: 'warn', chips: [`+${usd(amount)}`, `${stake}% of the company`, 'Reliability −5'] },
      { id: 'refuse', label: 'Refuse', desc: `Fight on alone: below ${usd(BAL.bankruptFloor)} the company is finished.`, tone: 'bad', chips: ['Risky'] },
    ],
    defaultOption: 'accept', expires: g.now + 3 * DAY, data: { amount, bill, stake },
  }, true);
}

/** v0.16.2 what a rescue must bring: the overdraft plus one month-end bill, rounded up to $100K. Pure. */
export const rescueNeed = (cash: number, bill: number): number => Math.ceil((Math.max(0, -cash) + Math.max(0, bill)) / 100_000) * 100_000;
/** v0.16.2 the fund's stake for a cheque: 25 % up to $3M, more for more, at most 49 % (in 5 % steps). Pure. */
export const rescueStake = (amount: number): number => Math.min(49, Math.max(25, Math.round((25 * amount) / 3_000_000 / 5) * 5));

function resolveRescue(g: GameState, d: Decision, opt: string): ActionResult {
  const f = g.finance;
  if (opt === 'accept') {
    // v0.16.2 re-measured at signing: if more went out since the offer (a month end), the fund covers it too.
    const offered = num(d.data, 'amount');
    const bill = num(d.data, 'bill') || 0;
    const amount = Math.max(offered, rescueNeed(g.company.cash, bill));
    const stake = num(d.data, 'stake') || rescueStake(amount);
    cashOnly(g, amount, 'investor');
    f.rescues = (f.rescues ?? 0) + 1;
    f.rescuedAt = g.now;
    f.negSince = null;
    bumpReliable(g, -5);
    g.company.reputation.clean = Math.max(0, g.company.reputation.clean - 3);
    pushMessage(g, { tone: 'warn', cat: 'finance', title: 'Rescue signed', body: `${usd(amount)} in for ${stake}% of the company${amount > offered ? ' (raised to cover what went out since the offer)' : ''}. Cash now ${usd(g.company.cash)}. A second insolvency will end the company.` });
    return { ok: true, msg: 'Rescue signed' };
  }
  if (opt === 'refuse') {
    f.refusedRescue = true;
    return { ok: true, msg: 'Investor refused' };
  }
  return { ok: false, error: 'Unknown option' };
}

/**
 * v0.16.2 load repair: a save rescued by the old flat sum that left cash below zero (the month-end bill went out the
 * same minute) gets the top-up the fund now pays, once, so the 30-day "insolvent again" clock does not end the game
 * for a rescue that never cleared the overdraft.
 */
export function repairRescue(g: GameState, bill: number): void {
  const f = g.finance;
  if (!f || !(f.rescues ?? 0) || f.rescuedAt !== undefined) return;
  const at = [...g.messages].reverse().find((m) => m.title === 'Rescue signed')?.t;
  f.rescuedAt = at ?? g.now;
  if (at === undefined || g.now - at > 40 * DAY || g.company.cash >= 0) return;
  const amount = rescueNeed(g.company.cash, bill);
  cashOnly(g, amount, 'investor');
  f.negSince = null;
  pushMessage(g, { tone: 'good', cat: 'finance', title: 'The fund tops up its rescue', body: `The first payment went straight into the month-end bills, so the fund adds ${usd(amount)}: the overdraft cleared and next month's bills (${usd(bill)}) covered. Cash now ${usd(g.company.cash)}.` });
}

// ---------- client change requests ----------

/** First number n in 700–989 with n and n+1 unused under this prefix (extra rotation pair). */
function freePair(g: GameState, prefix: string): number {
  const used = new Set<number>();
  for (const f of Object.values(g.flights)) if (f.no.startsWith(prefix)) used.add(Number(f.no.slice(prefix.length)));
  let n = int(g, 700, 988);
  for (let i = 0; i < 290; i++, n = n >= 988 ? 700 : n + 1) if (!used.has(n) && !used.has(n + 1)) break;
  return n;
}

/** v0.15.1 whether [from, to) overlaps a check, shop visit or return check booked (or under way) for the aircraft. Pure. */
function maintClashAt(g: GameState, aircraftId: string): (from: Minute, to: Minute) => boolean {
  const mx = Object.values(g.maintenance).filter((m) => m.aircraftId === aircraftId && (m.status === 'planned' || m.status === 'inWork'));
  return (from, to) => mx.some((m) => m.start < to && m.end > from);
}

/** v0.14.1 (OPS-2) an extra out-and-back leaving the base at `t` leaves and lands outside every strict curfew. Pure. */
function rotationClear(base: string, dest: string, t: Minute, out: number, turn: number, back: number): boolean {
  const home = t + out + turn + back;
  return curfewOk(base, t) && curfewOk(dest, t + out) && curfewOk(dest, t + out + turn) && curfewOk(base, home) && curfewOk(base, home + 30);
}

function extraRotation(g: GameState, c: Contract): boolean {
  if (c.pattern.kind !== 'base' || c.product.kind !== 'wet') return false;
  const p = c.pattern;
  const ac = g.fleet[c.aircraftIds[0]];
  if (!ac || !p.dests.length) return false;
  const dest = pick(g, p.dests);
  const turn = turnOf(ac);
  const out = blockMinutes(ac.typeId, p.base, dest);
  const back = blockMinutes(ac.typeId, dest, p.base);
  const need = out + turn + back;
  const from = g.now + 36 * 60;
  const to = Math.min(g.now + 8 * DAY, p.to);
  // First daytime gap between two legs at the base that fits an out-and-back. v0.14.1 (OPS-2) clear of the night
  // curfews as the waves are (computeWaves): out, the turn and back, with half an hour in hand on the landing home
  // (DE982 LGW–HAM was planned to land 23:15 local, inside Hamburg's 23:00 ban; EW793 LIS–DUS at 02:20).
  // v0.15.1 and never while the aircraft is booked into a check, the cabin shop or its return check (the gap the shop
  // leaves in the programme read as free: "Fly it" added a rotation on a day in the shop, which the gate then dropped
  // for a maintenance overrun, with compensation).
  let std = 0;
  const list = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled');
  const shop = maintClashAt(g, ac.id);
  for (let i = 0; i + 1 < list.length && !std; i++) {
    const a = list[i];
    const b = list[i + 1];
    if (a.to !== p.base || b.from !== p.base || a.sta + turn < from || b.std > to) continue;
    for (let t = Math.ceil((a.sta + turn) / 15) * 15; t + need + turn <= b.std; t += 30) {
      const lm = localMinuteOfDay(p.base, t);
      if (lm >= 6 * 60 && lm <= 21 * 60 && rotationClear(p.base, dest, t, out, turn, back) && !shop(t - turn, t + need + turn)) {
        std = t;
        break;
      }
    }
  }
  if (!std) return false;
  const bh = (out + back) / 60;
  const cl = g.clients[c.clientId];
  // The trade-off: the hours only pay once the month passes its guarantee; they always cost maintenance and
  // bring the next A-check closer.
  const k = monthKey(std);
  let monthMin = c.use[k]?.blockMin ?? 0;
  for (const f of flightsOf(g, ac.id)) if (f.contractId === c.id && f.status === 'scheduled' && isRevenue(f) && monthKey(f.std) === k) monthMin += f.block;
  const mgh = mghFor(c, k);
  const paid = Math.max(0, Math.min(bh, monthMin / 60 + bh - mgh));
  const earn = Math.round(paid * c.product.ratePerBH * c.product.excessRate);
  const maint = Math.round(typeOf(ac.typeId).maintBH * bh);
  const aLeft = Math.max(0, Math.round(typeOf(ac.typeId).aCheckFH - ac.maint.fhSinceA));
  ask(g, {
    kind: 'changeRequest', title: `${cl?.name ?? 'Client'} asks for an extra rotation`,
    // Round 4 (§V): the body carries the facts once (the card's WHY is this body); the option a one-line trade-off and the
    // chips the numbers; the maintenance cost sits on the card's hurt line (changeRequestCard), not on the option too.
    body: `${p.base}–${dest}–${p.base} on ${fmtDay(std)}, off blocks ${fmtTime(std, p.base)} local: ${bh.toFixed(1)} BH, paid only above the ${Math.round(mgh)} hours guaranteed ${mgh < c.product.mghPerMonth * c.aircraftIds.length - 1 ? 'for this job that month' : 'that month'} (${earn ? `about ${paid.toFixed(1)} BH of it would be` : 'this month is planned below it, so it earns nothing extra'}). The A-check (${aLeft} FH left) comes ${bh.toFixed(1)} FH sooner.`,
    options: [
      { id: 'accept', label: 'Fly it', desc: 'An extra crew duty; a favour they remember.', tone: earn > maint ? 'good' : 'warn', chips: [earn ? `+${usd(earn)}` : 'No extra revenue', `Relation +${BAL.v08.rel.extraLeg}`, favourChip(g, c.clientId, BAL.v08.rel.extraLeg)] },
      { id: 'decline', label: 'Decline', desc: 'The aircraft and crews keep their rest; the client notes it.', chips: [`Relation ${BAL.v08.rel.decline}`] },
    ],
    defaultOption: earn > maint ? 'accept' : 'decline', expires: g.now + DAY, ref: { kind: 'contract', id: c.id },
    data: { contractId: c.id, kind: 'extra', aircraftId: ac.id, dest, std, maint },
  });
  return true;
}

/** v0.25 a result line as a sentence: ' Done.' (never 'Done..' when it already ends with a stop). Pure. */
export const endMsg = (msg?: string): string => (msg ? ` ${msg.replace(/[.\s]+$/, '')}.` : '');

/** v0.25 why the client asks, by its kind (data/flavor.ts), on the request's own side key. Pure. */
function retimeWhy(g: GameState, c: Contract, kind: string | undefined): string {
  const xs = RETIME_REASONS[kind ?? ''] ?? RETIME_REASONS.other;
  return xs[Math.floor(hashUnit(`${g.seed}:retime:${c.id}:${Math.floor(g.now / DAY)}:why`) * xs.length) % xs.length];
}

function retimeRequest(g: GameState, c: Contract): boolean {
  // v0.12.1 a leg they have not already moved, nor one with a request open, 2–10 days out, picked on a side stream
  // (the same flight was asked again four days later and the retimes stacked).
  const asked = new Set(g.decisions.filter((d) => d.kind === 'changeRequest').map((d) => str(d.data, 'flightId')));
  const pool = Object.values(g.flights)
    .filter((x) => x.contractId === c.id && x.status === 'scheduled' && x.kind === 'revenue' && x.aircraftId && x.std >= g.now + 2 * DAY && x.std <= g.now + 10 * DAY)
    .filter((x) => !x.asked && !x.delayReason?.startsWith("Client's request") && !asked.has(x.id))
    .sort((a, b) => a.std - b.std || a.id.localeCompare(b.id));
  if (!pool.length) return false;
  const f = pick({ rng: hash(`${g.seed}:retime:${c.id}:${Math.floor(g.now / DAY)}`) | 0 }, pool);
  // v0.14.1 (OPS-2) never a later time that leaves or lands inside a night curfew (the same rule as the extra rotation).
  const mins = [60, 90, 120, 180].filter((m) => curfewOk(f.from, f.std + m) && curfewOk(f.to, f.sta + m));
  if (!mins.length) return false;
  const min = pick(g, mins);
  const fee = int(g, 15, 50) * 100;
  const cl = g.clients[c.clientId];
  // The trade-off: the crew's duty stretches by the same amount (beyond its limit a fresh crew is needed).
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const lim = d ? d.maxFdp + (d.discretion ?? 0) : 0;
  const over = !!d && d.fdp + min > lim;
  const tight = !!d && !over && d.fdp + min > lim - 30;
  const duty = d ? (over ? `Crew duty over its limit: a fresh crew` : `Crew duty ${fmtDuration(d.fdp + min)} of ${fmtDuration(lim)}`) : 'Crew re-rostered';
  // v0.12.1 the knock-on, said up front: their own later legs move at no cost to us, other clients' legs are our delay.
  const knock = retimeKnockOn(g, c, f, min);
  const pen = knock.reduce((n, k) => n + (k.own ? 0 : k.pen), 0);
  const knockText = knockLine(knock, cl?.name ?? 'the client');
  ask(g, {
    kind: 'changeRequest', title: `${cl?.name ?? 'Client'} wants to move ${f.no}`,
    body: `${f.from}–${f.to} on ${fmtDay(f.std)}: depart ${fmtDuration(min)} later (${fmtTime(f.std + min, f.from)} local): ${retimeWhy(g, c, cl?.kind)}. They pay a change fee; later legs move with it.`,
    options: [
      { id: 'accept', label: 'Agree', desc: `${knockText ? `${knockText} ` : ''}${over ? "The crew's duty would run past its limit: the roster swaps in a fresh crew, if one is free." : 'A favour they remember.'}`, tone: over || tight || pen ? 'warn' : 'good', chips: [`+${usd(fee)}`, `+${fmtDuration(min)}`, ...(pen ? [`${usd(-pen)} penalty on other clients' legs`] : []), duty, `Relation +${BAL.v08.rel.retime}`, favourChip(g, c.clientId, BAL.v08.rel.retime)] },
      { id: 'decline', label: 'Decline', desc: 'Keep the schedule; the client notes it.', chips: [`Relation ${BAL.v08.rel.decline}`] },
    ],
    defaultOption: over ? 'decline' : 'accept', expires: g.now + DAY, ref: { kind: 'flight', id: f.id },
    data: { contractId: c.id, kind: 'retime', flightId: f.id, minutes: min, fee },
  });
  return true;
}

/** v0.12.1 a leg a client's change request moves: theirs (`own`: no penalty, their request) or another client's (our delay). */
export interface KnockOn { id: string; no: string; client: string; own: boolean; late: number; pen: number; cancelled?: boolean }

/**
 * v0.12.1 Moves `f` `min` later at the client's request and ripples the aircraft's later legs as before. Every leg of the
 * same client it moves (this contract or another of theirs) is re-based: its schedule moves with the request, so the
 * lateness is theirs (no delay penalty or compensation, no on-time or reliability hit) and it reads "Client's request".
 * Other clients' legs it pushes keep their schedule and read 'Late inbound aircraft': those delays are ours, as before.
 * Returns the revenue legs it moved besides f.
 */
export function moveForClient(g: GameState, c: Contract, f: Flight, min: number): KnockOn[] {
  const name = g.clients[c.clientId]?.name ?? 'the client';
  const before = new Map<string, Minute>();
  for (const x of f.aircraftId ? flightsOf(g, f.aircraftId) : [f]) if (x.status === 'scheduled') before.set(x.id, x.std + x.delay);
  delayChain(g, f, f.std + f.delay + min, `Client's request (${name})`);
  const out: KnockOn[] = [];
  for (const [id, t0] of before) {
    const x = g.flights[id];
    if (!x) continue;
    const k = contractOf(g, x);
    const own = x === f || (!!k && k.clientId === c.clientId);
    const who = k ? g.clients[k.clientId]?.name ?? 'a client' : '';
    if (x.status === 'cancelled') {
      if (isRevenue(x)) out.push({ id, no: x.no, client: who, own, late: 0, pen: 0, cancelled: true });
      continue;
    }
    const shift = x.status === 'scheduled' ? x.std + x.delay - t0 : 0;
    if (shift <= 0) continue;
    if (own) clientMoved(x, shift, name);
    else if (x.delayReason?.startsWith("Client's request")) x.delayReason = 'Late inbound aircraft';
    if (x === f || !isRevenue(x)) continue;
    const late = delayOf(x);
    // v0.12.1 the late-leg rule in one place (latePolicy): not ours, or within the limit, costs nothing.
    const pen = own || !k ? 0 : latePenalty(k, x, excusedLate(x)).money;
    out.push({ id, no: x.no, client: who, own, late: own ? shift : late, pen });
  }
  return out;
}

/** v0.12.1 the knock-on of a change request, tried on a copy (no cue or pause reaches the game). Pure. */
export function retimeKnockOn(g: GameState, c: Contract, f: Flight, min: number): KnockOn[] {
  return isolatePauses(() => {
    const h = structuredClone(g);
    const hf = h.flights[f.id];
    const hc = h.contracts[c.id];
    return hf && hc ? moveForClient(h, hc, hf, min) : [];
  });
}

/** v0.12.1 'Moving it later also delays BLU1202 of Corendon (their request: no penalty) and BLU1310 of TUI (up to 3h 10m late: $6K penalty).' */
export function knockLine(ks: KnockOn[], client: string): string {
  const nos = (xs: KnockOn[]) => `${[...new Set(xs.map((k) => k.no))].slice(0, 3).join(', ')}${new Set(xs.map((k) => k.no)).size > 3 ? ' and more' : ''}`;
  const parts: string[] = [];
  const own = ks.filter((k) => k.own && !k.cancelled);
  if (own.length) parts.push(`${nos(own)} of ${client} (their request: no penalty)`);
  const byClient = new Map<string, KnockOn[]>();
  for (const k of ks) if (!k.own && !k.cancelled) byClient.set(k.client, [...(byClient.get(k.client) ?? []), k]);
  for (const [who, xs] of byClient) {
    const pen = xs.reduce((n, k) => n + k.pen, 0);
    parts.push(`${nos(xs)} of ${who} (up to ${fmtDuration(Math.max(...xs.map((k) => k.late)))} late: ${pen ? `${usd(pen)} penalty` : 'our delay, no penalty under 3 h'})`);
  }
  const lost = ks.filter((k) => k.cancelled);
  const out = parts.length ? `Moving it later also delays ${parts.slice(0, -1).join(', ')}${parts.length > 1 ? ' and ' : ''}${parts[parts.length - 1]}.` : '';
  return `${out}${lost.length ? `${out ? ' ' : ''}${nos(lost)} would be cancelled.` : ''}`;
}

/** A client change request for this contract: an extra rotation on a base programme, a later departure on a trip. */
export function changeRequestFor(g: GameState, c: Contract): boolean {
  // v0.12.1 never on a world tour: its hotels, guides and the guests' days ashore are booked months ahead.
  if (c.archetype === 'worldTour') return false;
  return c.pattern.kind === 'base' ? extraRotation(g, c) : retimeRequest(g, c);
}

function resolveChange(g: GameState, d: Decision, opt: string): ActionResult {
  const c = g.contracts[str(d.data, 'contractId')];
  if (!c) return { ok: true };
  if (opt === 'decline') {
    bumpClient(g, c.clientId, BAL.v08.rel.decline, 'Said no to their change request');
    return { ok: true, msg: 'Declined' };
  }
  if (opt !== 'accept') return { ok: false, error: 'Unknown option' };
  if (str(d.data, 'kind') === 'retime') {
    const f = g.flights[str(d.data, 'flightId')];
    if (!f || f.status !== 'scheduled') return { ok: true, msg: 'The flight has already left' };
    const knock = moveForClient(g, c, f, num(d.data, 'minutes'));
    post(g, 'otherRevenue', num(d.data, 'fee'));
    bumpClient(g, c.clientId, BAL.v08.rel.retime, `Moved ${f.no} as they asked`);
    const line = knockLine(knock, g.clients[c.clientId]?.name ?? 'the client');
    if (line) pushMessage(g, { tone: knock.some((k) => !k.own) ? 'warn' : 'info', cat: 'ops', title: `${f.no} moved at ${possessive(g.clients[c.clientId]?.name ?? 'the client')} request`, body: line, ref: { kind: 'flight', id: f.id } });
    return { ok: true, msg: `${f.no} moved to ${fmtTime(f.std)} UTC` };
  }
  const ac = g.fleet[str(d.data, 'aircraftId')];
  const p = c.pattern;
  if (!ac || p.kind !== 'base' || (c.status !== 'active' && c.status !== 'signed')) return { ok: true };
  const dest = str(d.data, 'dest');
  const std = num(d.data, 'std');
  const out = blockMinutes(ac.typeId, p.base, dest);
  const back = blockMinutes(ac.typeId, dest, p.base);
  const turn = turnOf(ac);
  const end = std + out + turn + back;
  if (std < g.now + 60 || flightsOf(g, ac.id).some((f) => f.status === 'scheduled' && f.std < end + turn && f.sta > std - turn)) return { ok: false, error: 'The slot is no longer free' };
  // v0.15.1 a check booked since the ask (or one the ask missed in an older save) takes the slot.
  if (maintClashAt(g, ac.id)(std - turn, end + turn)) return { ok: false, error: `${ac.reg} is booked for maintenance then` };
  // v0.14.1 (OPS-2) re-checked against the night curfews (a clock change since the ask).
  if (!rotationClear(p.base, dest, std, out, turn, back)) return { ok: false, error: `The night curfew at ${p.base} or ${dest} no longer allows that slot` };
  const no = freePair(g, p.prefix);
  addFlight(g, { no: `${p.prefix}${no}`, aircraftId: ac.id, contractId: c.id, kind: 'revenue', from: p.base, to: dest, std, sta: std + out });
  addFlight(g, { no: `${p.prefix}${no + 1}`, aircraftId: ac.id, contractId: c.id, kind: 'revenue', from: dest, to: p.base, std: std + out + turn, sta: end });
  bumpClient(g, c.clientId, BAL.v08.rel.extraLeg, `Flew the extra ${p.base}–${dest} rotation`);
  return { ok: true, msg: `Extra rotation to ${dest} on ${fmtDay(std)}` };
}

// ---------- daily ----------

function changeRequests(g: GameState): void {
  for (const c of Object.values(g.contracts)) {
    // v0.19 our own scheduled flights: no client asks to move them (and no roll is drawn for them).
    if (c.status !== 'active' || c.archetype === 'scheduled') continue;
    // v0.11 the director: client requests come in busy spells only (their yearly rate packed into those days).
    if (!chance(g, (BAL.changeRequestWeekly / 7) * optionalFactor(g)) || !canAsk(g)) continue;
    changeRequestFor(g, c);
  }
}

/** The landing permit for a trip's first leg is late: it moves 6–24 h (permits are auto-filed, RESEARCH §10.1). */
export function permitDelayFor(g: GameState, c: Contract): Flight | null {
  const first = Object.values(g.flights)
    .filter((f) => f.contractId === c.id && f.status === 'scheduled' && isRevenue(f) && f.aircraftId)
    .sort((a, b) => a.std - b.std)[0];
  if (!first) return null;
  const h = int(g, 6, 24);
  const cn = COUNTRIES[AIRPORT_BY_CODE[first.to]?.country ?? '']?.name;
  delayChain(g, first, first.std + h * 60, 'Landing permit pending');
  pushMessage(g, {
    tone: 'warn', cat: 'ops', title: `Permit delay: ${first.no}`,
    body: `The ${cn ? `${cn} ` : ''}landing permit for ${first.from}–${first.to} is not through yet. ${first.no} moved ${h} h to ${fmtDateTime(first.std)} UTC.`,
    ref: { kind: 'flight', id: first.id }, problem: { kind: 'penalty', ref: { kind: 'contract', id: c.id } }, hurt: { money: h > 3 ? c.penalties.perDelay : 0, pax: first.pax ?? 0, delayMin: h * 60, level: 'low' },
  });
  return first;
}

/** 48 h before a trip with permit risk: p = risk × 0.3. The risk is noted while the signed offer still exists. */
function permitDelays(g: GameState): void {
  const s = stats(g);
  const risks = (s.permits ??= {});
  for (const id of Object.keys(risks)) if (!g.contracts[id]) delete risks[id];
  for (const c of Object.values(g.contracts)) {
    // v0.14 never on a world tour: the tour operator files the whole itinerary's permits months ahead (a first leg
    // moved half a day turned its first stop's rest disruptive, and the one crew lost its weekly rest mid-tour).
    if ((c.status !== 'signed' && c.status !== 'active') || c.pattern.kind !== 'legs' || c.archetype === 'worldTour') {
      delete risks[c.id];
      continue;
    }
    if (!(c.id in risks)) {
      if (c.start < g.now + DAY) continue;
      risks[c.id] = g.offers[c.offerId]?.risk.permit ?? 0;
    }
    if (c.start >= g.now + 2 * DAY) continue;
    const risk = risks[c.id];
    delete risks[c.id];
    if (c.start >= g.now + DAY && risk && chance(g, risk * 0.3)) permitDelayFor(g, c);
  }
}

/** 1 Feb, 1 Mar, 1 Sep: tender season reminder when an aircraft has nothing for two weeks. */
export function seasonNudge(g: GameState): boolean {
  const d = toDate(g.now);
  if (d.getUTCDate() !== 1 || ![1, 2, 8].includes(d.getUTCMonth())) return false;
  const idle = Object.values(g.fleet).filter((ac) => {
    if (ac.status === 'delivering' || ac.status === 'stored' || ac.status === 'leasedOut') return false;
    if (flightsOf(g, ac.id).some((f) => f.status === 'scheduled' && f.std < g.now + 14 * DAY)) return false;
    return !Object.values(g.contracts).some((c) => (c.status === 'signed' || c.status === 'active') && c.aircraftIds.includes(ac.id) && c.start < g.now + 14 * DAY);
  });
  if (!idle.length) return false;
  const season = d.getUTCMonth() === 8 ? 'Winter' : 'Summer';
  pushMessage(g, {
    tone: 'info', cat: 'commercial', title: `${season} tenders are out`,
    body: `Airlines are buying ${season.toLowerCase()} capacity now. ${idle.map((a) => a.reg).join(', ')} ${idle.length > 1 ? 'have' : 'has'} nothing in the next two weeks: check the market.`,
  });
  return true;
}

// ---------- v0.8 client late changes: bill or waive the fee (§1.5) ----------

/**
 * A Known+ client cancels a rotation within 12 h (its slot, crew or passenger problem) or moves a charter a day;
 * the contract allows a late-change fee: bill it (relation −1) or waive it (+4, default for Trusted and Partner).
 * v0.12.1 their cancellation is theirs: no compensation and no reliability effect, and the hours they guaranteed stay
 * on the month's MGH (they still pay them; the invoice never says "we cancelled"). A moved charter moves alone:
 * that trip, not the rest of the series.
 */
export function clientFeeFor(g: GameState, c: Contract): boolean {
  const cl = g.clients[c.clientId];
  const lv = levelOf(g, cl);
  if (!cl || (lv !== 'known' && lv !== 'trusted' && lv !== 'partner') || !canAsk(g)) return false;
  const ac = g.fleet[c.aircraftIds[0]];
  if (!ac) return false;
  const wide = typeOf(ac.typeId).body === 'wide';
  const F = BAL.v08.rel.fee[wide ? 'wide' : 'narrow'];
  // Rolled on a side stream (seed, contract, day): the main sequence is unchanged by v0.8.
  const r = { rng: hash(`${g.seed}:fee:${c.id}:${Math.floor(g.now / DAY)}`) | 0 };
  const fee = int(r, F[0] / 1000, F[1] / 1000) * 1000;
  const mine = Object.values(g.flights).filter((f) => f.contractId === c.id && f.status === 'scheduled' && f.aircraftId && isRevenue(f)).sort((a, b) => a.std - b.std);
  let legs: Flight[] = [];
  let what = '';
  if (c.pattern.kind === 'base') {
    const f = mine.find((x) => x.std > g.now + 2 * 60 && x.std <= g.now + 12 * 60 && x.from === (c.pattern as { base: string }).base);
    const back = f && mine.find((x) => x.std >= f.sta && x.from === f.to);
    if (!f || !back) return false;
    legs = [f, back];
    what = `cancels ${f.no}/${back.no.slice(-2)} ${f.from}–${f.to}–${back.to}`;
    cancelForceMajeure(g, legs, `${cl.name} cancelled`, { client: true });
  } else {
    const f = mine.find((x) => x.std > g.now + 2 * DAY && x.std <= g.now + 10 * DAY);
    const fac = f?.aircraftId ? g.fleet[f.aircraftId] : undefined;
    if (!f || !fac) return false;
    // v0.12.1 the trip f starts (its legs of this job until the aircraft is back), not every later leg of the series.
    legs = unitOf(g, fac, f).filter((x) => x.contractId === c.id && isRevenue(x));
    if (!legs.includes(f)) legs = [f];
    const nos = legs.length > 1 ? `${f.no}–${legs[legs.length - 1].no.slice(-2)} ${[f.from, ...legs.map((x) => x.to)].join('–')}` : `${f.no} ${f.from}–${f.to}`;
    what = `moves ${nos} by a day`;
    const before = new Map(flightsOf(g, fac.id).filter((x) => x.status === 'scheduled').map((x) => [x, x.std] as const));
    for (const x of [...legs].reverse()) {
      // v0.9 round 3: the day the client moved it is not lateness of ours (recovery's cap counts on top of it).
      // v0.12.1 nor a delay we pay for: the schedule moves with it (it paid the delay penalty at departure).
      moveFlight(g, x, x.std + DAY, 'Client request');
      clientMoved(x, DAY, cl.name);
    }
    // v0.12.1 a leg the moved trip now runs into follows it; theirs re-based like the trip, another client's is our delay.
    settleOverlaps(g, fac);
    for (const [x, std] of before) {
      if (legs.includes(x) || x.std <= std) continue;
      const k = contractOf(g, x);
      if (k?.clientId === c.clientId) clientMoved(x, x.std - std, cl.name);
    }
  }
  const why = pick(r, ['their crew shortage', 'a slot problem at their end', 'their passengers were rebooked', 'a change in their programme']);
  const trusted = lv === 'trusted' || lv === 'partner';
  ask(g, {
    kind: 'clientFee', title: `${cl.name} ${what}`,
    body: `${why[0].toUpperCase()}${why.slice(1)}, not ours. The contract allows a ${usd(fee)} late-change fee.`,
    options: [
      { id: 'bill', label: 'Bill the fee', desc: 'The contract says so; they pay, and they notice.', chips: [`+${usd(fee)}`, `Relation ${BAL.v08.rel.billFee}`] },
      { id: 'waive', label: 'Waive it', desc: 'A favour they remember.', tone: 'good', chips: [`Relation +${BAL.v08.rel.waiveFee}`, favourChip(g, cl.id, BAL.v08.rel.waiveFee)] },
    ],
    defaultOption: trusted ? 'waive' : 'bill', expires: g.now + DAY, ref: { kind: 'contract', id: c.id }, data: { contractId: c.id, fee },
  });
  return true;
}

function resolveClientFee(g: GameState, d: Decision, opt: string): ActionResult {
  const c = g.contracts[str(d.data, 'contractId')];
  if (!c) return { ok: true };
  const fee = num(d.data, 'fee');
  if (opt === 'bill') {
    invoice(g, { clientId: c.clientId, contractId: c.id, desc: `Late-change fee: ${c.title}`, amount: fee, cat: 'otherRevenue', dueDays: c.payment.dueDays });
    bumpClient(g, c.clientId, BAL.v08.rel.billFee, 'Billed a late-change fee');
    return { ok: true, msg: `${usd(fee)} billed` };
  }
  if (opt === 'waive') {
    bumpClient(g, c.clientId, BAL.v08.rel.waiveFee, 'Waived a late-change fee');
    statsV08(g).feesWaived++;
    return { ok: true, msg: 'Fee waived' };
  }
  return { ok: false, error: 'Unknown option' };
}

function clientFees(g: GameState): void {
  for (const c of Object.values(g.contracts)) {
    // v0.12.1 nor a day's move of a world tour (changeRequestFor).
    if (c.status !== 'active' || c.dry || c.archetype === 'worldTour' || c.archetype === 'scheduled' || !chance({ rng: hash(`${g.seed}:feeday:${c.id}:${Math.floor(g.now / DAY)}`) | 0 }, (BAL.v08.rel.clientFeeWeekly / 7) * optionalFactor(g))) continue;
    clientFeeFor(g, c);
  }
}

/** Daily rolls: client change requests, permit delays, season nudges, urgent evacuation offers (via contracts). */
export function dailyEvents(g: GameState): void {
  changeRequests(g);
  clientFees(g);
  permitDelays(g);
  seasonNudge(g);
  if (chance(g, BAL.evacuationPerDay)) generateOffer(g, 'repatriation', { start: g.now + int(g, 20, 60) * 60, paced: true }); // v0.14 paced: none at short notice in a quiet spell
}

// ---------- resolution ----------

type Resolver = (g: GameState, d: Decision, opt: string) => ActionResult;
const RESOLVERS: Record<string, Resolver> = {
  aog: resolveAog,
  crewShort: resolveCrewShort,
  sickCrew: resolveSick,
  latePayment: resolveLatePayment,
  rescue: resolveRescue,
  changeRequest: resolveChange,
  // v0.7: the 120-day lease notice (extend 12 / 36 months or return).
  leaseEnd: (g, d, opt) => chooseLease(g, String(d.data?.aircraftId ?? ''), opt as LeaseChoice),
  // v0.8: closed airspace (wait / cancel), war-risk cover withdrawn, a client's late change (bill / waive the fee).
  airspace: (g, d, opt) => resolveAirspace(g, d, opt),
  uninsurable: (g, d, opt) => resolveUninsurable(g, d, opt),
  // v0.12.1 an aircraft held by a closure that a later job needs (sub-charter, swap or cancel those legs).
  stranded: (g, d, opt) => resolveStranded(g, d, opt),
  // v0.14 an aircraft at a far outstation that no crew can reach before its next job (sub-charter, swap or cancel).
  farStranded: (g, d, opt) => resolveFarStranded(g, d, opt),
  // v0.12.1 a world tour's stop closed: another stop, or skip it (ops/tourStop.ts).
  tourStop: (g, d, opt) => resolveTourStop(g, d, opt),
  clientFee: (g, d, opt) => resolveClientFee(g, d, opt),
};

/** v0.9 department heads: applies an option of a decision that was never queued (heads.ts took it). */
export function applyDecisionOption(g: GameState, d: Decision, optionId: string): ActionResult {
  const fn = RESOLVERS[d.kind];
  return fn ? fn(g, d, optionId) : { ok: true };
}

/** The inbox category of a decision kind. */
export const decisionCat = (kind: string): MessageCat => CAT[kind] ?? 'ops';

/** Applies a decision option (dispatch on decision.kind) and removes the decision. Failed options keep it open. */
export function resolveDecision(g: GameState, decisionId: string, optionId: string): ActionResult {
  const i = g.decisions.findIndex((d) => d.id === decisionId);
  if (i < 0) return { ok: false, error: 'Decision not found' };
  const d = g.decisions[i];
  if (!d.options.some((o) => o.id === optionId)) return { ok: false, error: 'Unknown option' };
  const fn = RESOLVERS[d.kind];
  const r: ActionResult = fn ? fn(g, d, optionId) : { ok: true };
  if (!r.ok) return r;
  const j = g.decisions.indexOf(d);
  if (j >= 0) g.decisions.splice(j, 1);
  stats(g).decisions++;
  return r;
}

/**
 * v0.15 a crew card the player has already dealt with another way (Crew Control, the roster board, the problem card's
 * fix): the gate's crew-short card once the leg can leave (crewBlocked, the departure's own check) or has gone, a sick
 * call's once its flight is crewed or gone. Withdrawn, so it no longer holds the clock as 'Decision waiting'. Run after
 * the player's actions only (store.act): the clock never runs while a card is open. Returns the ids withdrawn.
 */
export function withdrawHandled(g: GameState): string[] {
  const out: string[] = [];
  for (const d of [...g.decisions]) {
    if (d.kind !== 'crewShort' && d.kind !== 'sickCrew') continue;
    const f = g.flights[str(d.data, 'flightId')];
    if (f && f.status === 'scheduled' && (d.kind === 'crewShort' ? !gateClear(g, f) : ['missing', 'illegal'].includes(flightCrewStatus(g, f.id).level))) continue;
    g.decisions.splice(g.decisions.indexOf(d), 1);
    out.push(d.id);
  }
  return out;
}

/** The gate would let the leg go on crew grounds: crewed and legal, and the live day inside its limit (fdpOver's test, pure). */
function gateClear(g: GameState, f: Flight): boolean {
  if (crewBlocked(g, f)) return false;
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const x = liveDay(g, f);
  return !d || !x || x.fdp <= x.max + (d.discretion ?? 0);
}

/** 'decision.expire': the default option applies; if it can't, the next workable option. The inbox says which. */
export function onDecisionExpire(g: GameState, ev: SimEvent): void {
  const d = g.decisions.find((x) => x.id === ev.id);
  if (!d) return;
  const order = [d.defaultOption, ...d.options.map((o) => o.id).filter((id) => id !== d.defaultOption)];
  for (const id of order) {
    const r = resolveDecision(g, d.id, id);
    if (!r.ok) continue;
    const opt = d.options.find((o) => o.id === id);
    pushMessage(g, { tone: 'info', cat: CAT[d.kind] ?? 'ops', title: `No answer: ${d.title}`, body: `Time ran out, so operations chose: ${opt?.label ?? id}.${endMsg(r.msg)}`, ref: d.ref });
    return;
  }
  const j = g.decisions.indexOf(d);
  if (j >= 0) g.decisions.splice(j, 1);
}
