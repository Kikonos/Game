// B3 — Operations, maintenance, finance, events, goals, market. Public API.

import { loadBooked } from './booked';
import { airframeVariant, variantsOf } from '../../data/variants';
import type { SimModule } from '../core/module';
import type { GameState } from '../core/types';
import { loadMergedCabins, loadRefits, onRefitEnd, onRestFitEnd } from './cabin';
setRestFitHook(onRestFitEnd);
import { dailyApprovals, loadApprovals, onApprovalDone, setGrantHook } from './company';
import { dailyEvents, onDecisionExpire, paceDecisions } from './events';
import { dailyFinance, onMonthEnd, onPayment, settleDeparture } from './finance';
import { checkAchievements, loadAchievements, ON_ARRIVAL, ON_DEPARTURE } from './achievements';
import { announceBackfill, dailyHeads, dropMootFerries, loadHeads, monthlyHeads, setDefectDelay } from './heads';
import { delayChain, onFlightArr, onFlightDep, pruneFlights } from './flights';
import { checkGoals, ladderGrant, syncGoals } from './goals';
import { onMaintEnd, onMaintStart, planChecks, setMaintHooks, setRestFitHook } from './maintenance';
import { dailyDelivery, loadEtopsFerries, onDeliveryArr, onDeliveryDep } from './delivery';
import { dailyParking } from './parking';
import { dailyLeases, onReturnEnd, onReturnStart, repairExitPaint } from './leaseReturn';
import { dailyMarket, loadMarket, onDelivery, onLeaseEnd, refreshMarket } from './market';
import { dailyPaint, loadLiveryLogos, normaliseLivery } from './paint';
import { loadRest, loadRest074, rollRestFor } from '../crew/restPlan';
import { dailyClientCabin } from './clientCabin';
import { DAY, monthKey } from '../core/time';
import { dailyDryLeases, onLeaseBack, onLeaseFerryHome, onLeaseOut } from './dryLease';
import { dailyWorld, farStrandedAsk, healStranded, loadWorld, onWorldEnd } from './world';
import { setFarLateHook } from '../contracts/schedule';
import { relinkPositioning } from '../contracts/schedule';
import { retireTypes } from './retired';
import { registerResolvers, repairRescue } from './events';
import { monthEndBill, seedCashSplit } from './finance';
import { dailyApprovalGate, resolveApprovalLate } from './approvalGate';

// v0.30.8 a rushed MEL repair holds the next leg (heads.ts runs the hourly defects check).
setDefectDelay((g, f, std, why) => void delayChain(g, f, std, why));
export { atRiskLine, gateMisses, jobsAtRisk, legApprovals, legsAtRisk } from './approvalGate';
import { DISRUPT_RESOLVERS, holdingForDecision, onDivertedArrival, onOpsEvent, opsState, rollBirdStrike, rollSickAway } from './disrupt';
import { dailyDirector, newDirector } from './director';
import { rollRamp } from './ramp';
import { dailyAudit } from './audit';
import { loadCompliance, monthlyCompliance } from './compliance';
import { dailyTreasury, loadTreasury, monthlyTreasury } from '../finance';
import { DAY as DAY_MIN } from '../core/time';
// v0.17 the aircraft market (engine/leasing; UPDATE-0.17.md §Q.1).
import { dailyLeasing, loadLeasing } from '../leasing';
import { resolveTypeCrew } from '../leasing/aoc';
import { resolveUnion } from '../crew/union';
import { dailyPm } from './pm';
export { PM_LABEL, PM_LEVELS, pmFactors, pmLevel, pmProgress, pmQuote, setPmLevel, type PmQuote } from './pm';

// v0.11 Operations: the disruption cards' resolvers join the decision table (wired here, after every module loaded).
registerResolvers(DISRUPT_RESOLVERS);
// v0.12.1 a leg that needs an approval we won't hold by its departure.
registerResolvers({ approvalLate: resolveApprovalLate }, 'company');
// v0.24 crew hired on a type not on our AOC (an older save): keep them or let them go.
registerResolvers({ typeCrew: resolveTypeCrew }, 'crew');
// Exits round: union talks and a strike called (crew/union.ts).
registerResolvers({ unionTalks: resolveUnion, unionStrike: resolveUnion }, 'crew');
// v0.14 a move home from a far outstation that lands after the work it was planned for: one card (ops/world.ts).
setFarLateHook(farStrandedAsk);

/** v0.11 load / init: the director and the operations record (older saves: a first audit at least 60 days off). */
function loadOps(g: GameState): void {
  g.director ??= newDirector(g);
  if (!g.opsx) {
    const st = opsState(g);
    st.audit.next = Math.max(g.started + 330 * DAY_MIN, Math.floor(g.now / DAY_MIN) * DAY_MIN + 60 * DAY_MIN);
  }
}


/** v0.10 every airframe of a type with variants carries one (stable: hashed from the seed and the aircraft id). */
function loadVariants(g: GameState): void {
  for (const ac of Object.values(g.fleet)) {
    if (ac.variant || !variantsOf(ac.typeId).length) continue;
    const v = airframeVariant(g.seed, ac.id, ac.typeId, ac.builtYear);
    if (v) ac.variant = v;
  }
}

export {
  APPROVALS, aircraftGate, applyApproval, approvalBlocker, approvalReqs, cleanRecord, etopsMxBlocker, etopsMxState, gateApprovals, ladder, ratedPilots, RUNG0_TYPES, setPolicies,
  setUpEtopsMx, waitingFor, type EtopsMxState,
  type AircraftGate, type ApprovalDef, type ApprovalReq, type LadderNode, type LadderRung, type NodeState,
} from './company';
export { addRestToCCheck, bookRefit, bookRestRefit, bookRestSeats, cabinOptions, refitKindText, refitQuote, refitSlots, refitParts, refitStations, refitTerms, restAfterRefit, restRefitLabel, restRefitOptions, restRefitQuote, restSeatsQuote, type RefitKind, type RefitQuote, type RefitSlot, type RefitTerms, type RestRefitOption } from './cabin';
export { clientCabinSlot, dailyClientCabin } from './clientCabin';
// v0.7.2 (UPDATE-0.7.2.md §12).
export { opsStripFacts, type OpsStripFacts } from './strip';
export { BOOK_KEEP_DAYS, bookedPct, bookedPeriods, isSoldLeg, type BookedPeriod, type BookedPeriodId } from './booked';
export { cancelSale, leastUsed, saleQuote, sellAircraft, type LeastUsedRow, type SaleQuote } from './sale';
import { onSaleClose } from './sale';
import { defectDepCost, rollDefect } from './defects';
import { serviceArr, serviceDep } from './service';
import { monthlySafety } from './safety';
export { bookCCheck, cCheckOptions, cCheckSlots, checkLogistics, type CCheckOption, type CheckTicket } from './cHub';
export { C_HUBS, type CHub } from '../../data/mro';
export { deliveryQuote, deliveryStatus, ferryRoute, ticketPurpose, type DeliveryLeg, type DeliveryQuote, type DeliveryStatus, type FerryBlock } from './delivery';
// v0.11 ETOPS on ferries and positioning.
export { approvalName, capText, etopsFixText, etopsLine } from './etops';
export { checkBeforeReturn, chooseLease, earlyReturnQuote, leaseView, returnEarly, returnQuote, type CheckBeforeReturn, type EarlyReturnQuote, type LeaseChoice, type LeaseView, type ReturnCheckWay, type ReturnQuote } from './leaseReturn';
export { reopenLatePayment, resolveDecision, withdrawHandled } from './events';
export { cashForecast, daysOverdue, fixedCosts, forecastItems, monthEndBill, monthProfit, newStatement, type ForecastItem, type MonthEndBill } from './finance';
export { delayFlight, delayOf, schedSta } from './flights';
export { excusedLate, isOurDelay, latePenalty, NOT_OURS, onTimeLeg } from './latePolicy';
export { GOALS, type GoalDef } from './goals';
export { CAUSE_TEXT, etopsRecord, etopsTwin, etopsTwins, joinRelProgramme, leaveRelProgramme, relFactors, relProgBlocker, relProgState, type EtopsRecord, type RelProgState } from './etopsRel';
export { aogChance, cancelCheck, checkAirportOk, checkCostOf, checkStatus, checkUsedAt, groundGaps, scheduleCheck, type CheckStatus } from './maintenance';
export { acquireAircraft, eligibleTypes, marketView, renameAircraft, returnSiteOf, type MarketOfferView } from './market';
export { checkRegistration, cleanAircraftName, cleanRegInput, NAME_MAX, regCountry, regFormat, suggestRegistration } from './registration';
export { aircraftByReg, bookRereg, cancelRereg, exRegLine, reregBlocked, reregHint, reregOf, reregQuote, sequenceMark, type ReregQuote } from './rereg';
export {
  clientCode, clientLivery, clientTitles, liveryOf, normaliseLivery, paintStatus, setAircraftLivery, setCompanyLivery, setFleetLivery, type PaintStatus, type ResolvedLivery,
} from './paint';
export { rotationOf, SUB_LEAD, subcharter, subcharterable, subcharterHit, subcharterQuote, subcharterQuotes, type SubcharterHit, type SubcharterQuote } from './subcharter';
// v0.8 (UPDATE-0.8.md §12).
export { demandFactor, marketOutlook, segIndex, type MarketOutlook } from './market';
export { flightZone, warRiskAt, worldEvent, worldEventPins, worldEvents, worldZones, EVENT_ICON, type WorldEventView, type ZoneView } from './world';
export { dryLeaseOf, dryLeaseView, leasedText, type DryLeaseView } from './dryLease';
export { usd } from './util';
// v0.9 (UPDATE-0.9.md §12).
export {
  acceptProposal, analystView, dismissProposal, ferryAircraft, fireHead, headsView, headView, hireHead, setHeadOn, setHeadRules,
  type AnalystView, type HeadView,
} from './heads';
export { achievementProgress, achievementsView, checkAchievements, grantAchievement, type AchievementView } from './achievements';
// v0.7.1 every problem as one card (engine/problems).
export { hurtBadges, messageBadges, postProblem, problemAt, problemFor, problems, type GaugeSpec, type Hurt, type MiniMapSpec, type ProblemAction, type ProblemCard, type ReachSpec, type TimelineSpec } from '../problems';
import { postAwayIdle, postRestProblems } from '../problems';
import { dailyMilestones, loadMilestones } from './milestones';
export { FLIGHT_TYPE_HINT, FLIGHT_TYPE_LABEL, FLIGHT_TYPES, flightCrewAboard, flightType, type FlightType } from './flightType';
export {
  commercialFlightsAirborne, commercialFlightsBetween, commercialItinerary, commercialProgress, CONNECT_MIN, itinerary, itineraryText, ticketBlock,
  type CommercialFlight, type CommercialLeg,
} from './commercial';

// v0.7 hooks, wired once every module has loaded (the ops modules import each other).
setMaintHooks((g, m) => onReturnStart(g, m), (g, m) => {
  onRefitEnd(g, m);
  onReturnEnd(g, m);
});
setGrantHook(ladderGrant);

function daily(g: GameState) {
  // v0.11 the director's day (quiet or busy), sick calls away from base, the yearly audit.
  dailyDirector(g);
  rollSickAway(g);
  dailyAudit(g);
  // v0.16 finance cards (a loan due, little headroom, a factored invoice to buy back).
  dailyTreasury(g);
  pruneFlights(g);
  planChecks(g);
  dailyPaint(g);
  dailyClientCabin(g);
  // v0.8 world events: new ones, closures catching new legs, war-risk cover withdrawn, court injunctions.
  dailyWorld(g);
  dailyEvents(g);
  dailyFinance(g);
  // v0.24 the preventive maintenance programme's fees (ops/pm.ts).
  dailyPm(g);
  dailyApprovals(g);
  // v0.12.1 legs that need an approval we won't hold by their departure: the card and the decision ahead of time.
  dailyApprovalGate(g);
  dailyMarket(g);
  // v0.17 requests to lessors, deals, transitions, AOC variations, short-term aircraft (step 0: neutral).
  dailyLeasing(g);
  dailyDelivery(g);
  // v0.25 parking for an aircraft left away from base a day or more.
  dailyParking(g);
  dailyLeases(g);
  // v0.8 the lessee's hours and the monthly rent and reserves of dry leases out.
  dailyDryLeases(g);
  checkGoals(g);
  // v0.9 achievements (and the heads they earn), then the heads' daily work.
  checkAchievements(g);
  dailyHeads(g);
  // v0.7.3 in-flight rest cards (rest too short, a 4th pilot for seats, extra cabin crew) inside the roster horizon.
  postRestProblems(g);
  // v0.16.4 an aircraft stuck away from base with nothing planned (no way home found): told once a stay.
  postAwayIdle(g);
  // v0.25 r2 round numbers and anniversaries (one Inbox note each).
  dailyMilestones(g);
}

export const opsModule: SimModule = {
  name: 'ops',
  init(g) {
    g.world ??= { events: [] };
    // v0.7 defaults exactly as load sets them (a fresh game and a reloaded one serialise alike).
    loadApprovals(g);
    loadMarket(g);
    // v0.17 the aircraft market's state (before refreshMarket, which moves it monthly).
    loadLeasing(g);
    refreshMarket(g);
    // v0.7.3 the start fleet's rest facilities: the market roll, deterministic per aircraft (widebodies only).
    // v0.7.4 fitted facilities only (bunks always as a pair; the 767 never); the cabin's curtained seats are always there.
    for (const ac of Object.values(g.fleet)) {
      ac.rest ??= rollRestFor(ac.id, ac.typeId, ac.cabin.j);
      ac.restV ??= 2;
    }
    for (const ac of Object.values(g.fleet)) ac.bhSince ??= Math.floor(g.now / DAY);
    // v0.24 the sold-flying record behind the 'booked' figure (from the legs an older save still holds).
    loadBooked(g);
    loadVariants(g);
    // v0.9 heads locked, nothing earned yet.
    loadHeads(g);
    g.achievements ??= {};
    // v0.25 r2 milestones: a new game counts its passengers from the start.
    loadMilestones(g, true);
    loadOps(g);
    // v0.16 the finance record and the compliance post, empty (exactly as load sets them).
    loadTreasury(g);
    loadCompliance(g);
  },
  // Decisions other modules post (crew's sickCrew) join the pacing budget as they appear.
  settle: paceDecisions,
  load(g) {
    // v0.10 retired types (the 777-200LR → 777-200ER) before anything reads a type.
    retireTypes(g);
    // v0.8 world events (none in older saves).
    loadWorld(g);
    loadApprovals(g);
    loadMarket(g);
    // v0.17 the aircraft market's state (tightness, requests, deals; the AOC's families from the fleet).
    loadLeasing(g);
    // v0.11 delivery ferries planned straight across an ocean before the ETOPS rule: the legal way from the next leg.
    loadEtopsFerries(g);
    // v0.27.6 the VIP layout is gone: VIP cabins, refits and the work asking for them move to two-class.
    loadRefits(g);
    // v0.29 the A380's three-class near copies merged into one; every A380 cabin with both crew rests (bmxiyxh94fe6d, bmxiyuo6848r6).
    loadMergedCabins(g);
    // v0.12.1 legs a closure no longer holds are released, orphan out-and-backs dropped; one way out planned from now.
    for (const id of healStranded(g)) relinkPositioning(g, id);
    dropMootFerries(g);
    syncGoals(g);
    g.finance.negSince ??= null;
    // v0.27.5 the Finance cash chart: this month and the last, from before the cash was split, split from their records.
    seedCashSplit(g);
    // v0.5.1 liveries: client paint of a contract no longer in the save is gone; the company livery normalised (idempotent).
    for (const ac of Object.values(g.fleet)) if (ac.paintedFor && !g.contracts[ac.paintedFor]) delete ac.paintedFor;
    // v0.7.3 pilots' and cabin crew's rest facilities from the v0.7.2 {bunks, seats} (old widebodies keep bunks).
    loadRest(g);
    // v0.7.4 fitted facilities only, bunks paired, no bunks on the 767 (a message and a re-roster where that bites).
    loadRest074(g);
    // v0.7.2 utilisation counts from the first load that tracks it (older saves have no bhDays).
    for (const ac of Object.values(g.fleet)) ac.bhSince ??= Math.floor(g.now / DAY);
    // v0.24 the sold-flying record behind the 'booked' figure (from the legs an older save still holds).
    loadBooked(g);
    g.company.livery = normaliseLivery(g.company.livery);
    // v0.26 the new aviation logos: every aircraft's own livery too (an old mark becomes its counterpart; idempotent).
    loadLiveryLogos(g);
    // v0.10 airframe variants (engines, door layout): a stable one for aircraft from before v0.10.
    loadVariants(g);
    // v0.9 heads (locked by default), then achievements: an older save earns what it has silently (one message each).
    loadHeads(g);
    loadAchievements(g);
    announceBackfill(g);
    // v0.22 a save from before v0.21 with a market study already done: the network planner is earned on load, not at
    // the next daily check (until then the business case offered to hire a head still shown as locked).
    checkAchievements(g, { ids: ['firstStudy'] });
    // v0.25 r2 milestones: what an older save has passed is marked silently.
    loadMilestones(g, false);
    loadOps(g);
    // v0.16 finance (credit line, loans, factoring) and the compliance post: defaults for an older save.
    loadTreasury(g);
    loadCompliance(g);
    // v0.16.2 a rescue that never cleared the overdraft gets its top-up once.
    repairRescue(g, monthEndBill(g, monthKey(g.now)).total);
    // v0.19.2 (player's CS-TCS) no paint shop after a lease return or a sale (a client strip booked past the handover).
    repairExitPaint(g);
  },
  handlers: {
    day: daily,
    month: (g, ev) => {
      refreshMarket(g);
      monthlyHeads(g);
      monthlySafety(g);
      // v0.16 the compliance manager's pay; interest, fees, covenants, loan instalments and the money market, into the
      // closing month (engine/finance).
      monthlyCompliance(g);
      monthlyTreasury(g, g.finance.current.month);
      onMonthEnd(g, ev);
      checkAchievements(g, { monthEnd: true });
    },
    'flight.dep': (g, ev) => {
      onFlightDep(g, ev);
      const f = g.flights[ev.id];
      // v0.30.8 open defects (ground power, fuel, brakes) and the catering bill, once per departure.
      if (f?.status === 'enroute' && f.ev === ev.v && f.aircraftId && g.fleet[f.aircraftId]) {
        defectDepCost(g, f, g.fleet[f.aircraftId]);
        serviceDep(g, f);
      }
      if (f?.purpose) onDeliveryDep(g, f);
      if (f?.status === 'enroute') checkAchievements(g, { ids: ON_DEPARTURE });
    },
    'flight.arr': (g, ev) => {
      // v0.11 a diversion or medical card still open: the aircraft holds (circles) until it is answered.
      const f0 = g.flights[ev.id];
      if (f0 && f0.ev === ev.v && f0.status === 'enroute' && holdingForDecision(g, f0)) return;
      onFlightArr(g, ev);
      const f = g.flights[ev.id];
      // v0.11 on blocks: the onward card after a diversion, else a bird strike may be written up; a ramp inspector.
      if (f && f.status === 'done' && f.ev === ev.v && f.aircraftId && g.fleet[f.aircraftId]) {
        const ac = g.fleet[f.aircraftId];
        if (f.div && f.to !== f.div.to0 && !f.contOf) onDivertedArrival(g, f);
        else rollBirdStrike(g, f, ac);
        rollRamp(g, f, ac);
        // v0.30.8 a defect written up, onboard sales, a hard landing.
        rollDefect(g, f, ac);
        serviceArr(g, f, ac);
      }
      if (f?.status === 'done') checkAchievements(g, { ids: ON_ARRIVAL });
      if (f?.purpose && f.status === 'done') onDeliveryArr(g, f);
      if (f?.purpose === 'lease' && f.status === 'done') onLeaseFerryHome(g, f);
    },
    'maint.start': onMaintStart,
    'maint.end': onMaintEnd,
    payment: onPayment,
    'aircraft.delivery': onDelivery,
    'lease.end': (g, ev) => {
      // A returned aircraft leaves g.fleet: settle its part-month fixed costs first (finance).
      const ac = g.fleet[ev.id];
      onLeaseEnd(g, ev);
      if (ac && !g.fleet[ev.id]) settleDeparture(g, ac);
    },
    'approval.done': onApprovalDone,
    'decision.expire': onDecisionExpire,
    // v0.7.2 an agreed aircraft sale closes.
    'aircraft.sale': onSaleClose,
    // v0.8 a dry lease out starts at the lessee's base / ends.
    'lease.out': onLeaseOut,
    'lease.back': onLeaseBack,
    'world.end': onWorldEnd,
    // v0.11 a timed disruption (a mid-flight card, a sick call at the hotel).
    'ops.event': onOpsEvent,
  },
};
