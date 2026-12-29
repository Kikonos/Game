// B1 — Contracts & commercial. Public API for the UI and other modules.

import { repairPlayerSaves } from '../ops/saveRepairs';
import { flightsRev, takeRelink } from '../core/entities';
import { typeOf } from '../core/perf';
import type { SimModule } from '../core/module';
import type { Archetype, GameState, SimEvent } from '../core/types';
import { dailyContracts, onContractEnd, onContractStart } from './accept';
import { onFlightArrivedContracts, onMonthContracts } from './billing';
import { loadClients, seedClients, seedRivals } from './clients';
import { loadNegotiation } from './negotiation';
import { dailyOffers, lapseCues, loadCounters, loadStuckOffers, onOfferExpire, onOfferReply, onOfferSpawn, openingOffers, scheduleNextOffer } from './offers';
import { extendBaseSchedules, relinkPositioning } from './schedule';
import { dailyRelations, loadRelations, monthlyRelationDrift } from './relations';
import { dailyPrestige, loadPrestige } from './prestige';
import { loadFilter } from './filter';
import { repairLostLegs } from './lostLegs';
import { dailySummerLift } from './summerLift';
import { loadRivals, onRivalBid, refreshRivals } from './rivals';
import { dailyDryLease, dailyFarRoute, dailyRepeats, dailySubIn, dailyWorldTour } from './missions';
import { dailyRenewals } from './renewal';

export { acceptOffer, askingPrice, cancelByClient, cancelContract, cancelCost, cancelPenalty, contractProgress, counterOffer, declineOffer, isTenderOffer, jobDayRange, leadDays, setPrice, type ContractProgress, type SignOpts } from './accept';
export { fitShift, origStart, SHIFT_MAX, shiftCost, shiftNow, shiftRange, withShift } from './dateShift';
export { paintQuote, paintTermsText, paintWindow, type PaintSlot } from './paintTerms';
export { cabinQuote, cabinTarget, cabinTermsText, rollCabin, termsProduct } from './cabinTerms';
export { billContractMonth, brokerCut, type BillingLine } from './billing';
export { feasibility, feasibilityAll, typeMisfit, marketFit, offerRestLine, type MarketFit, type CheckId, type CheckLevel, type FeasibilityCheck, type FeasibilityReport, type PositioningLeg } from './feasibility';
export { fmtPrice, generateOffer, idleWindows, type IdleWindow, type OfferOpts } from './offers';
export { maxPax, seatNeedText } from './plan';
export { counterLift, counterOdds, counterView, type CounterOdds, type CounterView } from './counter';
export { canCounterAgain, lossRisk, MAX_ROUNDS, moodLabel, moodOf, negBasis, negOdds, negProfile, proposalRatio, relBand, relQ, riskBand, riskLabel, NEG_STYLE_NAME, offerTermOptions, stubbornOf, termMoney, termOptions, termsShare, termsText, type NegBasis, type NegLogEntry, type NegProfile, type NegTerms, type Tell, type TellIcon } from './negotiation';
export { mghLabel, priceProduct, productValue, rateMultiplier } from './pricing';
export { generateFlights, planPositioning, relinkPositioning } from './schedule';
// v0.8 (UPDATE-0.8.md §12).
export {
  bumpClient, clientList, clientView, LEVEL_NAME, LEVEL_ORDER, LEVEL_PERKS, levelChip, levelFor, levelOf, metClientIds, offerClientLine, perkLines, standing, standingFor, STANDING_NAME,
  type ClientLevel, type ClientView, type LevelPerks, type Standing,
} from './relations';
export { markOfferSeen, offerCompetition, rivalList, rivalSummary, rivalView, STYLE_NAME, type RivalStyle, type RivalView } from './rivals';
export { deportationCleanHit, hajjTender, tourAlternates, tourCrew, tourReady, tourSight, tourStops, WORLD_TOURS } from './missions';
export { tourBizPct } from './pricing';
export { warRiskCost } from './missionChecks';
export { answerCall, CALL_MARGIN_X, CALL_MISSED_REL, CALL_REPLY, callFit, callPlan, callReplyMin, callReports, callScore, callScript, declineCall, isCallOffer, REPLY_MIN, whenSaid, type CallPlan, type CallScript } from './call';

function daily(g: GameState) {
  dailyOffers(g);
  dailyContracts(g);
  extendBaseSchedules(g);
  // v0.27 jobs flagged with lost legs (an older save): back on the plan once an aircraft is free.
  const flagged = Object.values(g.contracts).filter((k) => k.lostLegs?.length);
  if (flagged.length) repairLostLegs(g, flagged);
  // v0.8 client levels (hysteresis) and company standing; rivals asking us, dry-lease requests, repeat business.
  dailyRelations(g);
  // v0.16 the prestige ladder: our level-ups (contracts/prestige.ts).
  dailyPrestige(g);
  if (!g.gameOver) {
    dailySubIn(g);
    dailyDryLease(g);
    // v0.30.9 the 60-day renewal reminder (takes the repeat roll for base programmes).
    dailyRenewals(g);
    dailyRepeats(g);
    // v0.27 a short-notice 'rest of summer' wet lease now and then, late June to July.
    dailySummerLift(g);
    // v0.12.1 a round-the-world tour now and then, once we fly a widebody with ETOPS 180.
    dailyWorldTour(g);
    // v0.16 a far route (an overseas rotation with a crew change on the way) now and then, once Established.
    dailyFarRoute(g);
  }
}

function monthly(g: GameState, ev: SimEvent) {
  onMonthContracts(g, ev);
  // v0.8 rivals' fleets and load; idle clients drift toward 0.
  refreshRivals(g);
  monthlyRelationDrift(g);
}

/** flightsRev at the last positioning relink (runtime only). */
const relinked = new WeakMap<GameState, number>();

/** v0.8 fix pack: the body jobs ask for (a widebody base or AOG cover, capacity lease, sub-charter in, Hajj, Antarctica). */
const ASKS_BODY = new Set<Archetype>(['seasonBase', 'aogCover', 'capacityLease', 'subcharterIn', 'hajj', 'antarctic']);

/**
 * v0.8 fix pack, older saves (once): `requirements.body` used to describe the reference type of every job; it now means
 * the client asks for one (feasibility checks it). Offers and contracts that never asked lose it (seats decide).
 */
function loadBodies(g: GameState): void {
  if (g.stats.bodyAsked) return;
  g.stats.bodyAsked = true;
  for (const x of [...Object.values(g.offers), ...Object.values(g.contracts)]) {
    const r = x.requirements;
    if (!r?.body || x.product?.kind === 'dry') continue;
    if (x.archetype === 'hajj' || (r.body === 'wide' && ASKS_BODY.has(x.archetype))) continue;
    delete r.body;
  }
}

/** v0.16.4 the narrowbody wet asks (an A320-size base, AOG cover, a capacity lease, a sub-charter): body 'narrow'. */
const ASKS_NARROW = new Set<Archetype>(['seasonBase', 'aogCover', 'capacityLease', 'subcharterIn']);

/**
 * v0.16.4 older saves (once): an open offer of a narrowbody wet ask carries no body, so a widebody passed its checks
 * (Luxair's A320-size base offered CS-TTL, an A330). It asks for a narrowbody now, as new ones do; an offer already
 * countered with a widebody keeps its answer. Signed contracts keep what was signed.
 */
function loadNarrowAsks(g: GameState): void {
  if (g.stats.narrowAsked) return;
  g.stats.narrowAsked = true;
  for (const o of Object.values(g.offers)) {
    const r = o.requirements;
    if (!r || r.body || o.product?.kind === 'dry' || !ASKS_NARROW.has(o.archetype) || (o.status !== 'open' && o.status !== 'countered')) continue;
    if (o.counter?.aircraftIds?.some((id) => g.fleet[id] && typeOf(g.fleet[id].typeId).body === 'wide')) continue;
    r.body = 'narrow';
  }
}

export const contractsModule: SimModule = {
  name: 'contracts',
  init(g) {
    seedClients(g);
    seedRivals(g);
    // v0.8 rival styles and client records, levels and standing exactly as load sets them.
    loadRivals(g);
    loadRelations(g);
    // v0.16 every client at a prestige level, ours at level 1 (exactly as load sets them); no filter.
    loadPrestige(g);
    loadFilter(g);
    g.stats.bodyAsked = true;
    g.stats.narrowAsked = true;
    openingOffers(g);
    scheduleNextOffer(g);
  },
  load(g) {
    g.rivals ??= [];
    if (!g.rivals.length) seedRivals(g);
    loadClients(g);
    loadRivals(g);
    loadRelations(g);
    // v0.16 client levels by seed; our level derived once from the save's history (never lowered).
    loadPrestige(g);
    loadFilter(g);
    loadCounters(g);
    loadNegotiation(g);
    loadBodies(g);
    loadNarrowAsks(g);
    loadStuckOffers(g);
  },
  // v0.27 client legs an older save lost come back on the plan, or are flagged on the job (after every module loaded).
  loaded(g) {
    repairLostLegs(g);
    // v0.30.4 one-off repairs of a player's save.
    repairPlayerSaves(g);
  },
  /** Keeps empty legs linking commitments after any flight change (delays, swaps, cancellations by other modules). */
  settle(g, full) {
    lapseCues(g);
    const marks = takeRelink(g);
    if (relinked.get(g) === flightsRev(g)) return;
    // Relinked to a fixed point (a pass that changes nothing), so the first settle after a load finds nothing to
    // redo and a reloaded game plays on identically. v0.7: between two events, legs only going off or on blocks
    // relink just their aircraft; a full settle (the end of advanceTo, every player action) relinks the fleet.
    const all = full || marks.all || !relinked.has(g);
    for (const id of Object.keys(g.fleet)) {
      if (!all && !marks.ids.has(id)) continue;
      for (let i = 0; i < 3; i++) {
        const rev = flightsRev(g);
        relinkPositioning(g, id);
        if (flightsRev(g) === rev) break;
      }
    }
    if (all) relinked.set(g, flightsRev(g));
  },
  handlers: {
    day: daily,
    month: monthly,
    'rival.bid': onRivalBid,
    'offer.spawn': onOfferSpawn,
    'offer.expire': onOfferExpire,
    'offer.reply': onOfferReply,
    'contract.start': onContractStart,
    'contract.end': onContractEnd,
    'flight.arr': onFlightArrivedContracts,
  },
};
