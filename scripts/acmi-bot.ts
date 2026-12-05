// BLOCK HOURS headless year (DESIGN.md §7.3): a new Startup game (Lisbon, 2× A320ceo) played by a simple,
// sensible policy, with a monthly table and the balance targets.
//   npx tsx scripts/acmi-bot.ts [seed] [days]        one game (default seed 1, 365 days)
//   npx tsx scripts/acmi-bot.ts [seed] --det         determinism: same seed twice to day 180, and save/load at day 90
//   npx tsx scripts/acmi-bot.ts [seed] [days] --wide  v0.6: lease the first affordable widebody (conversion classes)
//   … --wide --aug  v0.7.3: with Widebody operations and augmented crews granted at the start (in-flight rest in play)
//   … --b744  v0.8 fix pack: the widebody is a Boeing 747-400 (e.g. `1 --wide --aug --b744`)
//   … --msgs (inbox lines to stderr) · --why (v0.7.3: why each new offer found no aircraft, to stderr) · --dump=day,file
//   … --whyheld (v0.9 round 3: the census behind each held leg) · --seatlog (round 5: seats emptied, trips born empty, crew found illegal, contracts signed)
//   … --forecast-hire (peak-staffing round: hires on the Crew screen's busy-month heads-up, as an attentive player; off by
//   default) · --fclog (the forecast's utilisation per month and day against the red alarms; PEAK_PACKING=x to vary it)
//   … --nosign (no new contracts, aircraft or leases: with --from, A/B of the crew planner on one book of work)
//
// Policy (a pure function of the game state, so a loaded save plays on identically):
// - offers: base deployments first, then ad hoc fill-ins; accept the best ok/warn feasibility with a positive
//   margin (crew shortfalls only when hires join in time); counter long-lead base deals at +5% once;
// - crew: fill staffing (widebodies: two more crew sets each, dual-type cabin crew count half; pilots past the rated pool
//   in a second batch), hire one more set when the family's pilots fly > 80% of productive hours;
// - maintenance: C-checks booked when warned, in the first free window (winter first); A-checks auto;
// - decisions: swap aircraft on AOG when one is free, else the cheapest option by its chips (v0.7.3), factor a late
//   invoice when cash is short, else the default;
// - fleet: lease a widebody once the cash covers its deposit, three months of its fixed costs and a cushion, the last
//   quarter was profitable and a big widebody job starts after delivery; its crew hired to join a week before it can fly;
// - client paint (v0.5.1): required paint is accepted with the job; optional paint is taken when the client pays at
//   least half or adds a rate bonus; never countered away;
// - v0.6 crew: per diem 110% when company morale sits below 55 for two weeks, 5★ hotels if still below 52 four weeks
//   later, defaults again above 66; one replacement hired per resignation; a conversion booked from surplus crew
//   when a new type arrives (or a family is 2+ sets short far enough ahead); one extra cabin crew on widebodies;
//   the client's paid extra cabin crew taken when staffing allows.
// - v0.7 the Ladder: ETOPS 120 from month 4 when affordable and two over-water jobs are on the board; Widebody operations from day 120 off a $1.2M+ quarter, 4 + 4
//   pilots rated on (or converting to) a widebody family first (hired when the narrowbody surplus is short); augmented
//   crews once a widebody is held and a 13 h+ widebody job was seen; ETOPS 180 / 240 when ready with $2M spare; never ULR.
// - v0.7 market: the widebody rule above, only for types the Ladder lets us sign; a second narrowbody lease when the
//   fleet is ≥ 75% committed over the next 60 days and cash covers the deposit + $1M; never new-build. A delivery
//   waiting for rated pilots: two rated pilots hired (once). Lease notices: extend 12 months when the aircraft is
//   ≥ 50% used over 90 days or a contract runs past the lease end − 30 days, else return.
// - v0.7 refits (at most one per 180 days): an open premium sports or VIP job worth $1.2M+ whose only failing check is
//   the cabin, when the cheapest refit ends before it and costs < 40% of it: booked, then the job taken.
// - v0.7.1 Crew Control (UPDATE-0.7.1.md §16): for each crew-short flight inside 36 h, the first available fix in the
//   order auto-fix → fly someone in → call in → swap (when the other flight stays crewed) → private jet (≤ 18 h out, ≥ 100
//   passengers, leaving 3 h+ sooner than waiting for a ticket, at most 8 a year) → discretion → delay (≤ 6 h) → sub-charter (cheaper than cancelling);
//   else the gate decision keeps today's defaults.
// - v0.7.2 (UPDATE-0.7.2.md §13): C-checks at MRO hubs (cCheckOptions → the cheapest hub whose slot ends before the due
//   date, winter first; bookCCheck books the ferries and the pilots' tickets); cabin crew short on two fleet families at
//   once are hired as one multi-type order; a widebody without bunks gets crew rest seats once augmented crews are held;
//   a lease is returned early only when it is the least used, under 1 BH a day for 90 days, with no work for 60 days,
//   6+ months left and a positive net (once a year); never sells. Captains fly as FO through the auto-roster only.
// - v0.7.3 (UPDATE-0.7.3.md §8): the feasibility rest line counts like any check, an aircraft whose rest line is ok
//   preferred over warn; crew rest refits once per aircraft while holding augmented crews, for a signed duty that
//   needs better rest (restFacility card) or an open job that fails only on rest: recliners on an economy-seat cabin
//   (v0.7.4; business seats and economy seats need no refit); crew bunks (pilots and cabin crew together) added to a
//   C-check for an A330/A340 with ≥ 8 augmented duties on class 2 rest; never overhead compartments. restTooShort →
//   fly it with 4 pilots. Crew Control's call-in takes standby crew first (engine).
// - v0.7.4: client cabin requests are taken as offered (the bot signs with them on); refits are quick and cheap now.

import { readFileSync, writeFileSync } from 'node:fs';
import LZString from 'lz-string';
import { BAL } from '../src/engine/core/balance';
import { techReliability } from '../src/engine/core/techLog';
import { pmLevel, setPmLevel } from '../src/engine/ops/pm';
import type { PmLevel } from '../src/engine/core/types';
import { statementTotals } from '../src/engine/core/ledger';
import { complement, typeOf } from '../src/engine/core/perf';
import { DAY, dayIndex, fmtDateTime, fmtDay, fmtMonth, fromUTC, monthKey, toDate, yearOf } from '../src/engine/core/time';
import type { RatingFamily } from '../src/data/acmiTypes';
import type { Archetype, ContractOffer, CrewFix, Flight, GameState, LedgerCat, MonthKey, Role } from '../src/engine/core/types';
import { acceptOffer, askingPrice, counterOffer, feasibility, negProfile, offerCompetition, type FeasibilityReport } from '../src/engine/contracts';
import { aboveMinimum, applyCrewFix, crewMonth, crewRev, hireQuote, previewCopy, restOf, restPlan, setDutyAugment, classOf, conversionClasses, conversionEarliest, conversionPlan, crewControl, hireCrew, ratedMarket, setCrewExtra, shortFlights, staffing, startConversion, type CrewSolution, type StaffingLine } from '../src/engine/crew';
import { devAddType, devFleet, devGrantApproval } from '../src/engine/dev';
import { salaryFor } from '../src/engine/crew/generate';
import { createGame } from '../src/engine/newGame';
import {
  acquireAircraft, addRestToCCheck, aircraftGate, applyApproval, approvalBlocker, approvalReqs, APPROVALS, etopsMxState, setUpEtopsMx, bookCCheck, bookRefit, bookRestRefit, cabinOptions, cancelCheck, cCheckOptions, cCheckSlots, checkStatus, deliveryStatus,
  earlyReturnQuote, fixedCosts, groundGaps, leastUsed, ratedPilots, refitQuote, refitSlots, refitStations, resolveDecision, restRefitOptions, returnEarly, saleQuote, sellAircraft, ticketPurpose,
} from '../src/engine/ops';
import { cabinAt, cabinFits, refitTip } from '../src/engine/ops/cabin';
import { crewIx, requiredEmpty } from '../src/engine/crew/timeline';
import { deadheadFlights } from '../src/engine/core/entities';
import { dhBlock } from '../src/engine/crew/timeline';
import { deliveryQuote } from '../src/engine/ops/delivery';
import { devMarketOffer } from '../src/engine/ops/market';
import { restCards } from '../src/engine/problems/crew';
import { openFindings, startAuditTask } from '../src/engine/ops/audit';
import { dayLoad, monthPlan, PEAK, peakForecast } from '../src/engine/crew/forecast';
if (process.env.PEAK_PACKING) PEAK.packing = Number(process.env.PEAK_PACKING);
import { OPS_LIVE, quietShare } from '../src/engine/ops/director';
// v0.11 OPS_OFF=1: the Operations update off (the pre-update game, for before/after comparisons).
if (process.env.OPS_OFF) OPS_LIVE.on = false;
if (process.env.OPS_NODISRUPT) OPS_LIVE.disrupt = false;
if (process.env.OPS_NOWAVES) OPS_LIVE.waves = false;
import type { ProblemCard } from '../src/engine/problems/types';
import type { ApprovalId } from '../src/engine/core/types';
import { chainAugment } from '../src/engine/contracts/offers';
import { marketOfCountry } from '../src/data/markets';
import { programmeOf } from '../src/engine/contracts/plan';
import { isWideJob } from '../src/engine/contracts/pricing';
import { safetyTrips } from '../src/engine/core/safety';
import { deserialize, serialize } from '../src/engine/save';
import { advanceTo, settle } from '../src/engine/sim';
import { LEVEL_ORDER, levelOf } from '../src/engine/contracts/relations';
import { warRiskAt } from '../src/engine/ops/world';
import { acceptProposal, hireHead } from '../src/engine/ops/heads';
import { HEAD_IDS } from '../src/data/heads';
import { setHeldHook } from '../src/engine/ops/flights';
import { crewIssuesFor, crewShortCard, dutyCandidates, flightCrewStatus } from '../src/engine/crew';
import { dayIndex as dayIndexAt, isOff } from '../src/engine/crew/dayPlan';
import { offsetAt } from '../src/engine/crew/rules';
import { createTicketLog } from './ticketlog';
import { createChecker } from './invariants';
import { watchAlarms } from './bot/alarms';
import { crossCheck, crossPlanLines } from '../src/engine/crew/crossCheck';
import { heldDuties } from '../src/engine/crew/avail';
import type { AlarmKind } from '../src/engine/crew/selfCheck';
import { SETUP_BY_ID, type SetupId } from '../src/data/setups';
import { createScenario, METRICS, SCENARIO_BY_ID, fmtValue, reliability, scenarioOutcome, scenarioView } from '../src/engine/scenario';
import { fleetWords } from '../src/engine/newGame';
import { bidQuote, bookTrip, com, fairsAhead, homeMarket, placeBid, travellers } from '../src/engine/commercial';
import { botFinance } from './bot/finance';
import { botNetwork, botNetworkReport } from './bot/network';
import { botSales } from './bot/sales';
import { botLadder, botLadderReport } from './bot/ladder';
import { botFarRouteReport, botFarRouteTally, farRouteOk } from './bot/clients';
import { botSalesFinanceReport } from './bot/report016';
// v0.17 the aircraft market (scripts/bot/market.ts, report017.ts; UPDATE-0.17.md §O).
import { botMarket, MARKET_TALLY } from './bot/market';
import { loiQuote, signLoi, usesLoi } from '../src/engine/leasing';
import { botMarketReport } from './bot/report017';
import { measure } from './playstyle';
import { adviceReport, noteAlarm, noteSigned } from './bot/advice';
// Player bot round (--player): the offer dialog's hand-over and the class planner.
import { subleaseTrip } from '../src/engine/ops/sublease';
import { subcharter, subcharterHit } from '../src/engine/ops/subcharter';
import { feasibilityWithout } from '../src/engine/contracts/freeUp';
import { crewPlan, roundTargets, roundUpQuote } from '../src/engine/crew/sets';
import { crewUtilisation, heldHires, planHoldLine } from '../src/engine/crew/utilisation';
import { bookClassPlan, classCandidates, classPlanNeed, classProposals } from '../src/engine/crew/classPlan';


const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const seed = Number(args[0] ?? 1);
/** v0.12 --scenario=<id>: plays a scenario (data in src/engine/scenario/defs.ts) to its end with the same policy; its own seed. */
const SCEN = process.argv.find((a) => a.startsWith('--scenario='))?.slice(11);
const days = SCEN ? (SCENARIO_BY_ID[SCEN]?.days ?? 0) + 1 : Number(args[1] ?? 365);
const DET = process.argv.includes('--det');
// v0.17 --market=v16: the v0.16 market exactly (BAL.v017.on false), the base for comparisons; --greedy probes the caps;
// --newfam adds a 737-800 variation in month 8 (§O.5–6).
const MARKET16 = process.argv.includes('--market=v16');
if (MARKET16) (BAL.v017 as { on: boolean }).on = false;
const GREEDY = process.argv.includes('--greedy');
const NEWFAM = process.argv.includes('--newfam');
const BIG = process.argv.includes('--big');
const MSGS = process.argv.includes('--msgs');
/** v0.9 round 3: why each revenue leg held for crew at departure was short (the card), and whether the re-roster fixed it (stderr). */
const WHYHELD = process.argv.includes('--whyheld');
/** v0.6: take the first widebody lease the cash allows (exercises conversions and widebody extra crew). */
const WIDE = process.argv.includes('--wide');
/** v0.7.3 long-haul test mode: Widebody operations and augmented crews granted at the start (exercises in-flight rest). */
const AUG = process.argv.includes('--aug');
/** v0.9 fix: JUMBO=1 starts with a 747-400 (its full-year contribution and slips are then targets). */
const JUMBO = !!process.env.JUMBO;
/** v0.8 fix pack: the widebody rule takes a Boeing 747-400 (one is posted on the market while none is on offer), its pilots rated B747. */
const B744 = process.argv.includes('--b744');
/** Fixed crew policies for the whole run (hotel★,perDiem%,tourWeeks), e.g. --policy=3,80,6 for stingy play. */
const POLICY = process.argv.find((a) => a.startsWith('--policy='))?.slice(9).split(',').map(Number);
/** Extra cabin crew on every aircraft (--extra=2). */
const EXTRA = Number(process.argv.find((a) => a.startsWith('--extra='))?.slice(8) ?? 0);
const BIG_DAYS = Number(process.env.BIG_DAYS ?? 120);
/** --dump=<day>,<file>: the save at the first step past that game day (debugging a run). */
const DUMP = process.argv.find((a) => a.startsWith('--dump='))?.slice(7).split(',');
const STEP = 6 * 60;
/** Debug round (26 Oct 2026): --base=XXX starts at another home base; --inv runs scripts/invariants.ts every step (slower). */
const BASE = process.argv.find((a) => a.startsWith('--base='))?.slice(7) ?? 'LIS';
const INV = process.argv.includes('--inv') ? createChecker() : null;
/** Rotations round: --ticketlog=<file>: every crew ticket bought, classified against the tours (scripts/ticketlog.ts). */
const TLOG_FILE = process.argv.find((a) => a.startsWith('--ticketlog='))?.slice(12);
const TLOG = TLOG_FILE ? createTicketLog() : null;
/** v0.22.1 --alarms[=file]: every crew alarm that reaches the player, with its leg, its card's hurt and (--crewcheck) the cross-check's verdict. */
const ALARMS_ARG = process.argv.find((a) => a === '--alarms' || a.startsWith('--alarms='));
/** v0.22.1 --crewcheck: each alarm is cross-checked as it fires (src/engine/crew/crossCheck.ts: RIGHT / WRONG / UNSURE). */
const CREWCHECK = process.argv.includes('--crewcheck');
const ALARMS = ALARMS_ARG || CREWCHECK
  ? watchAlarms(CREWCHECK ? { also: noteAlarm, judge: (g, rec) => { const r = crossCheck(g, rec.flightId, rec.kind as AlarmKind); return { verdict: r.verdict, plan: `${r.why}${reserveNote(g, r)}${r.plan.length ? ` :: ${crossPlanLines(r).join(' || ')}` : ''}` }; } } : { also: noteAlarm })
  : null;
/** Player bot round: a cross-check plan that takes someone standing by for their own set (a far base's reserve, a relief pilot). */
function reserveNote(g: GameState, r: ReturnType<typeof crossCheck>): string {
  const f = g.flights[r.flightId];
  if (!f || r.verdict === 'RIGHT') return '';
  const d = f.dutyId ? g.duties[f.dutyId] : undefined;
  const from = d?.report ?? f.std;
  const to = d?.release ?? f.sta;
  const held = r.plan.filter((x) => { const c = g.crew[x.crewId]; return !!c && heldDuties(g, c, Object.values(g.pairings)).some((h) => h.standsBy && h.start < to && h.end > from); });
  return held.length ? ` [standing by for their own set: ${held.map((x) => x.name).join(', ')}]` : '';
}
/** v0.12 --setup=<id>: another New Game start setup (data/setups.ts: boeing, leisure, newtech, mixed, veterans, shoestring). */
const SETUP = process.argv.find((a) => a.startsWith('--setup='))?.slice(8) as SetupId | undefined;
const PM = process.argv.find((a) => a.startsWith('--pm='))?.slice(5) as PmLevel | undefined;

const newGame = () => {
  if (SCEN) return createScenario(SCEN);
  const g = createGame({ name: 'Atlântica Wings', code: 'AW', livery: { primary: '#0b1f4d', secondary: '#f5c451', tail: 'sweep' }, base: BASE, seed, ...(SETUP ? { setup: SETUP } : {}) });
  if (AUG || JUMBO) for (const id of ['widebody', 'augmented'] as const) devGrantApproval(g, id);
  // v0.24 --pm=medium|high: the fleet's preventive maintenance programme from day one (ops/pm.ts; default low).
  if (PM) setPmLevel(g, PM);
  // v0.9 fix (JUMBO=1): an old 747-400 from day one, to test its economics and the crew changes at fuel stops.
  if (JUMBO) {
    for (const id of ['etops120', 'etops180'] as const) devGrantApproval(g, id);
    devAddType(g, 'b744');
  }
  return g;
};

// ---------- policy (pure in g) ----------

/** Per-run tallies the policy reports into (never read by the policy). */
interface Tally {
  actions: Map<number, number>;
  decisions: Map<number, number>;
  /** Decisions answered per month, and by kind. */
  decMonth: Map<number, number>;
  decKinds: Map<string, number>;
  accepted: number;
  countered: number;
  firstAccept: number | null;
  wideAffordableAt: number | null;
  /** When the bot's own (stricter) signing test on cash first passed. */
  wideReadyAt: number | null;
  wideSigned: number | null;
  /** Tour series and troop rotations signed. */
  longLead: number;
  /** v0.5.1: offers with client paint signed ('full/req/50%'). */
  paintOffers: string[];
  /** v0.6: replacements hired for resignations, policy changes, conversions booked, paid extra crew taken. */
  rehired: number;
  policyChanges: string[];
  classesBooked: number;
  paidExtra: number;
  /** v0.7: approvals filed / granted (day), market offers seen per month and teasers, signings, refits, lease choices, delivery waits handled. */
  filed: string[];
  signed: string[];
  narrowSigned: number;
  refits: string[];
  leaseChoices: string[];
  waitHires: number;
  /** v0.7.1: Crew Control fixes applied by kind. */
  crewFixes: Map<string, number>;
  /** v0.7.2: hub C-checks booked (hub codes), their ferry + ticket cost, rest seats booked, multi-type cabin hires, early return day. */
  cHubs: string[];
  hubTravel: number;
  restSeats: number;
  multiHires: number;
  /** v0.7.3: crew rest refits booked ('reg option'), duties moved to 4 pilots. */
  restRefits: string[];
  aug4: number;
  earlyReturnDay: number | null;
  /** v0.8: signings by archetype code, the last deportation, flights asked about war-risk cover once, dry leases (months, income). */
  types: Map<string, number>;
  dryLeases: number;
  /** v0.9 round 5: short-notice offers passed over because the roster could not crew their first two days (preview), widebody general work capped, leases not signed for want of a job in hand. */
  shortSkipped: number;
  wideCapped: number;
  leaseNoJob: number;
  ownRides: number;
  ownRideLegs: number;
  emptyRides: number;
}
const newTally = (): Tally => ({
  actions: new Map(), decisions: new Map(), decMonth: new Map(), decKinds: new Map(), accepted: 0, countered: 0, firstAccept: null, wideAffordableAt: null, wideReadyAt: null, wideSigned: null, longLead: 0, paintOffers: [],
  rehired: 0, policyChanges: [], classesBooked: 0, paidExtra: 0, filed: [], signed: [], narrowSigned: 0, refits: [], leaseChoices: [], waitHires: 0, crewFixes: new Map(),
  cHubs: [], hubTravel: 0, restSeats: 0, multiHires: 0, earlyReturnDay: null, restRefits: [], aug4: 0,
  types: new Map(), dryLeases: 0, shortSkipped: 0, wideCapped: 0, leaseNoJob: 0,
  /** v0.12.1 crew rides on our own flights as passengers: on passenger flights (and their legs), on empty legs. */
  ownRides: 0, ownRideLegs: 0, emptyRides: 0,
});

const weekOf = (g: GameState) => Math.floor((g.now - g.started) / (7 * DAY));
const act = (g: GameState, t: Tally, n = 1) => t.actions.set(weekOf(g), (t.actions.get(weekOf(g)) ?? 0) + n);

const isBase = (o: ContractOffer) => o.pattern.kind === 'base' || o.archetype === 'seasonBase' || o.archetype === 'aogCover';

/** v0.26 the bot's counter policy: how far to push (0 = accept), from the hints the player sees; deterministic per offer. */
const negBase = new Map<string, number>();
function botPush(g: GameState, o: ContractOffer): number {
  const p = negProfile(g, o);
  const score = p.tells.filter((x) => x.tone === 'good').length - p.tells.filter((x) => x.tone === 'bad').length;
  const coin = [...o.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1000, 7) % 2 === 0;
  if (p.style === 'rush') return coin ? 0.25 : 0;
  if (score >= 2) return coin ? 0.15 : 0.075;
  if (score >= 1) return coin ? 0.1 : 0;
  if (isBase(o) && o.product.kind === 'wet' && o.start > g.now + 14 * DAY) return 0.05;
  return 0;
}
/** v0.9 round 5: work that wants a widebody (the body asked for, 220+ seats, or the fleet's reading of the job). */
const wideWork = (o: { requirements: ContractOffer['requirements'] }) => o.requirements.body === 'wide' || o.requirements.minSeats > 220 || isWideJob(o.requirements);

/**
 * v0.9 round 5: would the roster crew the offer's first two days? Signed on a copy of the game (the engine rosters at
 * signing); true when no required seat of its trips reporting within two days of the start is left empty.
 */
function crewableSoon(g: GameState, o: ContractOffer, aircraftId: string): boolean {
  const h = previewCopy(g);
  const r = acceptOffer(h, o.id, [aircraftId], { paint: paintOn(o) });
  if (!r.ok) return true;
  const cid = r.data!.contractId;
  for (const p of Object.values(h.pairings)) {
    if (p.contractId !== cid || p.start > o.start + 2 * DAY || !requiredEmpty(p)) continue;
    return false;
  }
  return true;
}

const CODE: Partial<Record<Archetype, string>> = {
  seasonBase: 'SB', aogCover: 'AC', adhoc: 'AH', sports: 'SP', repatriation: 'RP', tourSeries: 'TS', troopRotation: 'TR', evacuation: 'EV', vip: 'VI',
  // v0.8
  hajj: 'HJ', unRotation: 'UN', deportation: 'DP', medical: 'MD', musicTour: 'MT', antarctic: 'AN', capacityLease: 'CL', subcharterIn: 'SI', dryLeaseOut: 'DL', humanitarian: 'HU',
  // v0.12.1
  worldTour: 'WT',
};
/** v0.8 the client's level rank (Partner first at equal value). */
const levelRank = (g: GameState, o: ContractOffer) => LEVEL_ORDER.indexOf(levelOf(g, g.clients[o.clientId]));
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7) >>> 0;

/** Pilot block hours over productive capacity, last 28 days (crew logs), for a rating family. */
function pilotUtil(g: GameState, family: RatingFamily): number {
  let block = 0;
  let n = 0;
  for (const c of Object.values(g.crew)) {
    if ((c.role !== 'CPT' && c.role !== 'FO') || !c.ratings.includes(family) || c.status === 'joining' || c.hired > g.now - 28 * DAY) continue;
    n++;
    for (const e of c.log) if (e.end > g.now - 28 * DAY) block += e.block;
  }
  return n ? block / 60 / (n * BAL.pilotBHMonth * (28 / 30.4)) : 0;
}

/**
 * v0.7.3 what an AOG option costs, read off its chips: the money (repair, team, sub-charter, compensation for legs
 * cancelled) plus $10K per reliability point (a hold that cancels legs costs 3, like cancelling).
 */
function aogCost(chips: string[]): number {
  let cost = 0;
  let rel = 0;
  for (const c of chips) {
    const m = /^[−-]\$([\d.]+)([KM]?)$/.exec(c);
    if (m) cost += Number(m[1]) * (m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1);
    const r = /reliability −([\d.]+)/i.exec(c);
    if (r) rel += Number(r[1]);
    else if (/legs? cancelled$/.test(c)) rel += 3;
  }
  return cost + 10_000 * rel;
}

function decide(g: GameState, t: Tally): void {
  // Crew-planning round: a sick-crew decision names the uncovered leg: the player is told then.
  for (const d of g.decisions) if (d.kind === 'sickCrew' && d.ref?.kind === 'flight') told(g, d.ref.id);
  for (const d of [...g.decisions]) {
    const usable = (id: string) => d.options.some((o) => o.id === id && !o.chips?.includes('Unavailable'));
    let opt = d.defaultOption;
    // v0.25.1 (ops-aog-rescue) a leg the wait would leave over a day late: the rescue the card suggests.
    if (d.kind === 'aog' && d.data?.rescue && usable(d.defaultOption)) opt = d.defaultOption;
    else if (d.kind === 'aog' && usable('swap')) opt = 'swap';
    // v0.7.3 otherwise the cheapest way through (an AOG team or a short wait before sub-chartering a long series).
    else if (d.kind === 'aog') opt = [...d.options].filter((o) => usable(o.id)).sort((a, b) => aogCost(a.chips ?? []) - aogCost(b.chips ?? []) || Number(b.id === d.defaultOption) - Number(a.id === d.defaultOption))[0]?.id ?? opt;
    else if (d.kind === 'latePayment' && g.company.cash < 600_000 && usable('factor')) opt = 'factor';
    // v0.8 favours: Trusted+ clients get the late-payment interest waived; a client below Trusted gets its extra
    // rotation or later departure while the A-check has 30 FH of room; small late-change fees are waived (Known+).
    else if (d.kind === 'latePayment' && usable('waive') && ['trusted', 'partner'].includes(levelOf(g, g.clients[String(d.data?.clientId ?? '')]))) opt = 'waive';
    else if (d.kind === 'changeRequest' && opt !== 'accept' && usable('accept')) {
      const c = g.contracts[String(d.data?.contractId ?? '')];
      const ac = c ? g.fleet[String(d.data?.aircraftId ?? '')] ?? g.fleet[g.flights[String(d.data?.flightId ?? '')]?.aircraftId ?? ''] : undefined;
      const below = c && !['trusted', 'partner'].includes(levelOf(g, g.clients[c.clientId]));
      if (below && ac && typeOf(ac.typeId).aCheckFH - ac.maint.fhSinceA >= 30 && !/fresh crew/.test(d.options.find((o) => o.id === 'accept')?.chips?.join(' ') ?? '')) opt = 'accept';
    } else if (d.kind === 'clientFee') opt = Number(d.data?.fee ?? 0) < 10_000 ? 'waive' : 'bill';
    else if (d.kind === 'airspace') opt = 'wait';
    else if (d.kind === 'uninsurable') {
      // Wait once (the leg then carries uninsured 'wait'), then cancel: read from the game, so a reload decides alike.
      opt = g.flights[String(d.data?.flightId ?? '')]?.uninsured === 'wait' ? 'cancel' : 'wait';
    }
    else if (d.kind === 'rescue') opt = 'accept';
    else if (d.kind === 'leaseEnd') opt = keepLease(g, String(d.data?.aircraftId ?? '')) ? 'extend12' : 'return';
    if (resolveDecision(g, d.id, opt).ok || resolveDecision(g, d.id, d.defaultOption).ok) {
      if (MSGS) console.error(`${fmtDateTime(g.now)} DECISION ${d.kind}:${opt} ${d.title} — ${d.options.map((o) => `${o.id}[${(o.chips ?? []).join('; ')}]`).join(' ')}`);
      act(g, t);
      t.decisions.set(weekOf(g), (t.decisions.get(weekOf(g)) ?? 0) + 1);
      t.decMonth.set(monthKey(g.now), (t.decMonth.get(monthKey(g.now)) ?? 0) + 1);
      t.decKinds.set(`${d.kind}:${opt}`, (t.decKinds.get(`${d.kind}:${opt}`) ?? 0) + 1);
    }
  }
}

/** Block hours flown over the last 90 days as a share of 8 BH a day. */
function util90(g: GameState, acId: string): number {
  let bh = 0;
  for (const f of Object.values(g.flights)) if (f.aircraftId === acId && f.status === 'done' && (f.ata ?? f.sta) > g.now - 90 * DAY) bh += ((f.ata ?? f.sta) - (f.atd ?? f.std)) / 60;
  return bh / (90 * 8);
}

/** v0.7 lease notice: keep an aircraft that works (≥ 50% over 90 days) or has a contract running past the lease end − 30 days. */
function keepLease(g: GameState, acId: string): boolean {
  const ac = g.fleet[acId];
  if (!ac || ac.ownership.kind !== 'dryLeaseIn') return true;
  const end = ac.ownership.leaseEnd;
  const busy = Object.values(g.contracts).some((c) => (c.status === 'signed' || c.status === 'active') && c.aircraftIds.includes(acId) && c.end > end - 30 * DAY);
  return busy || util90(g, acId) >= 0.5;
}

function hireFor(g: GameState, t: Tally, r: FeasibilityReport): void {
  const family = typeOf(g.fleet[r.aircraftId].typeId).family;
  for (const [role, cap] of Object.entries(r.crew.byRole)) {
    if (cap && cap.short > 0 && hireSplit(g, { role: role as Role, family, base: g.company.homeBase, count: Math.min(30, cap.short) }).ok) act(g, t);
  }
}

/**
 * Pilots past the month's rated pool take 1.5× as long to join (all of the batch): the pool's share is hired at
 * the normal lead, the rest in a second batch. Cabin crew in one go.
 */
function hireSplit(g: GameState, r: Parameters<typeof hireCrew>[1]): { ok: boolean } {
  const left = ratedMarket(g, r.family, r.role)?.left;
  if (left === undefined || left === 0 || r.count <= left) return hireCrew(g, r);
  const a = hireCrew(g, { ...r, count: left });
  const b = hireCrew(g, { ...r, count: r.count - left });
  return { ok: a.ok || b.ok };
}

/** Client paint on or off for an offer (required: on; optional: when they pay half or more, or add a bonus). */
const paintOn = (o: ContractOffer) => !!o.paint && (o.paint.required || o.paint.clientShare >= 0.5 || (o.paint.bonusPct ?? 0) > 0);

/** The best workable report for an offer, or null. */
/** Aircraft passing an offer's seats and family checks (the others' feasibility is 'no' anyway). */
function seatsFit(g: GameState, o: ContractOffer): string[] {
  const req = o.requirements;
  return Object.values(g.fleet)
    .filter((ac) => {
      const n = cabinAt(g, ac, o.start).cabin.total;
      return n >= req.minSeats && (!req.maxSeats || n <= req.maxSeats) && (!req.families?.length || req.families.includes(typeOf(ac.typeId).family));
    })
    .map((ac) => ac.id);
}

const WHY_CREW = process.argv.includes('--why');
const crewSkip = new Set<string>();
/** v0.16 balance: what became of each offer that came through the leads pipeline (the last reason it was passed over, or signed). */
const pipeOutcome = new Map<string, string>();
const pipeNote = (o: ContractOffer, why: string): void => {
  if (o.leadId && pipeOutcome.get(o.id) !== 'accepted' && pipeOutcome.get(o.id) !== 'countered') pipeOutcome.set(o.id, why);
};
/** Why no aircraft fits an offer (the first failing check of the best aircraft), for the pipeline tally. */
function noFitWhy(g: GameState, o: ContractOffer): string {
  const ids = seatsFit(g, o);
  if (!ids.length) return 'no-fit:seats';
  const all = ids.map((id) => feasibility(g, o.id, id, { paint: paintOn(o), quick: true }));
  const ok = all.filter((r) => r.level === 'ok' || r.level === 'warn');
  if (!ok.length) {
    const bad = all[0].checks.filter((c) => c.level === 'no').map((c) => c.id);
    return `no-fit:${bad.slice(0, 2).join('+') || 'no'}`;
  }
  if (!ok.some((r) => r.estMargin > 0)) return 'no-fit:margin';
  return 'no-fit:crew';
}
function bestFit(g: GameState, o: ContractOffer): FeasibilityReport | null {
  // Only aircraft that could pass (same pick as over the whole fleet, less work).
  const ids = seatsFit(g, o);
  if (!ids.length) return null;
  const all = ids.map((id) => feasibility(g, o.id, id, { paint: paintOn(o), quick: true }));
  const rank = { ok: 0, warn: 1, no: 2 } as const;
  // v0.7.3 an aircraft whose rest line is ok before one where it warns (a 4th pilot, a tight plan).
  const restRank = (r: FeasibilityReport) => rank[r.checks.find((c) => c.id === 'rest')?.level ?? 'ok'];
  const pick =
    all.sort((a, b) => rank[a.level] - rank[b.level] || restRank(a) - restRank(b) || b.estMargin - a.estMargin).find((r) => {
      if ((r.level !== 'ok' && r.level !== 'warn') || r.estMargin <= 0) return false;
      const crew = r.checks.find((c) => c.id === 'crew');
      return !crew || crew.level === 'ok' || (r.crew.firstShort !== null && r.crew.firstShort > g.now + 70 * DAY);
    }) ?? null;
  // --why: offers passed over for crew alone (every other check fine), tallied for the balance read-out.
  if (!pick && WHY_CREW) {
    const crewOnly = all.find((r) => (r.level === 'ok' || r.level === 'warn') && r.estMargin > 0);
    if (crewOnly && !crewSkip.has(o.id)) {
      crewSkip.add(o.id);
      console.error(`${fmtDateTime(g.now)} CREWSKIP ${o.archetype} ${o.id} ${fmtDateTime(o.start)} BH ${Math.round(o.estBH)} ${crewOnly.checks.find((c) => c.id === 'crew')?.label}`);
    }
  }
  return pick;
}

/**
 * Base deployments first (biggest first), then ad hoc fill-ins inside the next 21 days. Thin multi-week series
 * (under 3 BH a day of span) are passed over so the calendar stays open for base work. New offers are looked at
 * on arrival, older ones every third day (a player skims the board a few times a week).
 */
function offers(g: GameState, t: Tally): void {
  const open = Object.values(g.offers)
    .filter((o) => o.status === 'open' && o.start >= g.now && g.now < o.expires)
    .filter((o) => o.created > g.now - DAY || (dayIndex(g.now) + hash(o.id)) % 3 === 0)
    // v0.8 Partner / Trusted clients first at equal value (their rate perk counts).
    .sort((a, b) => Number(isBase(b)) - Number(isBase(a)) || levelRank(g, b) - levelRank(g, a) || b.estValue - a.estValue);
  // v0.7: a calendar under half full over the next month takes ad hoc work up to 45 days out.
  const hungry = open.length > 0 && committed(g, 30) < 0.5;
  const won = wonTenderOffers(g);
  for (const o of open) {
    // v0.14 a won tender's offer is tenderBids' (its terms are the bid's: never countered).
    if (won.has(o.id)) continue;
    const span = Math.max(1, (o.end - o.start) / DAY);
    // v0.8 dry leases have their own policy; deportation at most once a year and only with a clean record (70+);
    // no evacuation into level-3 war risk.
    if (o.archetype === 'dryLeaseOut') continue;
    if (o.archetype === 'deportation' && (g.company.reputation.clean < 70 || Object.values(g.contracts).some((c) => c.archetype === 'deportation' && g.now - c.signed < 365 * DAY))) continue;
    if (o.archetype === 'evacuation' && warRiskAt(g, o.pin) > 2) continue;
    // Hajj only with a widebody of 300+ seats free for both phases (§13; a narrowbody airlift from Islamabad, crewed
    // from Lisbon, lost seed 2 every other rotation).
    if (o.archetype === 'hajj' && (o.requirements.body !== 'wide' || !Object.values(g.fleet).some((a) => typeOf(a.typeId).body === 'wide' && a.cabin.total >= 300))) continue;
    // v0.12.1 a world tour holds its aircraft for three weeks by design (priced for the days held).
    // v0.16 a far route is a few overseas rotations weeks apart, paid × 1.25 (scripts/bot/clients.ts): looked at like any long-lead job.
    // v0.16 balance: tried taking thin series while the calendar was half empty: signings rose, revenue fell and the
    // fleet never grew (the series held the aircraft that a base deal would have wanted). The rule stays.
    if (span > 10 && o.estBH / span < 3 && o.archetype !== 'unRotation' && o.archetype !== 'worldTour' && !farRouteOk(o)) {
      pipeNote(o, 'thin-series');
      continue;
    }
    // Ad hoc work inside 30 days (v0.6: was three weeks); tour series and troop rotations up to 90 days out (v0.8:
    // and the long-lead new work: Hajj, UN rotations, tours, Antarctica, deportation frameworks).
    // v0.9 fix: a job with a crew change at a fuel stop is taken up to 90 days out too (the bot never flew one: the
    // §W path was not exercised).
    // v0.12.1 and a world tour (offered 3–6 months ahead).
    // v0.16 balance: an offer that came through our own pipeline (a proposal answered yes) is looked at whenever it
    // starts: we asked for it.
    const longLead = o.archetype === 'tourSeries' || o.archetype === 'troopRotation' || o.archetype === 'unRotation' || o.archetype === 'hajj' || o.archetype === 'musicTour' || o.archetype === 'antarctic' || o.archetype === 'deportation' || o.archetype === 'worldTour' || !!o.slip || !!o.leadId;
    // v0.8 (§13) an offer rivals are keen on is decided now: up to 90 days out instead of waiting for it to come closer.
    const keen = offerCompetition(g, o.id).level === 'strong';
    if (!isBase(o) && o.start > g.now + (longLead ? (o.archetype === 'hajj' || o.archetype === 'antarctic' || o.archetype === 'worldTour' ? 200 : 90) : keen ? 90 : hungry ? 45 : 30) * DAY) {
      pipeNote(o, 'too-far-out');
      continue;
    }
    const best = bestFit(g, o);
    if (!best && o.leadId) {
      pipeNote(o, noFitWhy(g, o));
      // --why: the checks behind a pipeline offer nobody can fly (v0.16 balance).
      if (WHY_CREW && !crewSkip.has(`p:${o.id}`)) {
        crewSkip.add(`p:${o.id}`);
        for (const id of Object.keys(g.fleet)) {
          const r = feasibility(g, o.id, id, { paint: paintOn(o), quick: true });
          console.error(`${fmtDateTime(g.now)} PIPE ${o.archetype} ${o.id} start ${fmtDateTime(o.start)} end ${fmtDateTime(o.end)} ${g.fleet[id].reg} ${r.level} ${r.checks.filter((c) => c.level !== 'ok').map((c) => `${c.id}:${c.level}:${c.label}`).join(' | ')}`);
        }
      }
    }
    if (!best && process.argv.includes('--why') && o.created > g.now - DAY) {
      if (o.slip) console.error(`${fmtDateTime(g.now)} WHY slip offer ${o.id} ${o.archetype} seats-fit ${seatsFit(g, o).length} start ${fmtDateTime(o.start)}`);
      for (const id of seatsFit(g, o)) {
        const r = feasibility(g, o.id, id, { paint: paintOn(o), quick: true });
        console.error(`${fmtDateTime(g.now)} WHY ${o.archetype}${o.summer ? ' (rest of summer)' : ''} ${o.id} ${g.fleet[id].reg} ${r.level} m${Math.round(r.estMargin / 1000)}k ${r.checks.filter((c) => c.level !== 'ok').map((c) => `${c.id}:${c.level}:${c.label}`).join(' | ')}`);
      }
    }
    if (!best) continue;
    // v0.9 round 5: a widebody flies widebody work. General (narrowbody-sized) work goes to it only with a week's notice
    // and one such job at a time: a 747 on AOG covers, sub-charters and ad hoc legs at a day's notice lost the year.
    if (typeOf(g.fleet[best.aircraftId].typeId).body === 'wide' && !wideWork(o)) {
      const held = Object.values(g.contracts).filter((k) => (k.status === 'signed' || k.status === 'active') && k.aircraftIds.includes(best.aircraftId) && k.end > g.now && !wideWork(k) && k.pattern.kind !== 'base').length;
      // v0.12.1 never at narrowbody prices while widebody work for those weeks is on offer.
      const wideOpen = Object.values(g.offers).some((x) => x.id !== o.id && x.status === 'open' && x.expires > g.now && wideWork(x) && x.start < o.end + 7 * DAY && x.end > o.start - 7 * DAY);
      if (o.start < g.now + 7 * DAY || held >= 1 || wideOpen) {
        t.wideCapped++;
        pipeNote(o, 'wide-capped');
        continue;
      }
    }
    // v0.9 round 5: short notice (inside two days) only when the roster can crew the first two days: signed on a copy
    // first, as a crew desk checks the crewing before the sales desk says yes (an AOG cover at a station a day away
    // from every free crew member went red at once on seeds 1 and 4).
    if (o.start < g.now + 2 * DAY && !crewableSoon(g, o, best.aircraftId)) {
      t.shortSkipped++;
      pipeNote(o, 'short-notice');
      continue;
    }
    // v0.26 counter policy: read the client's tells and sometimes push (a rush client hard, a keen one moderately, a
    // long-lead base deal by 5 %), sometimes just accept; any answer on the table is then accepted on the next pass.
    const push = !o.counter && !o.call && o.product.kind !== 'dry' ? botPush(g, o) : 0;
    if (push > 0 && o.expires > g.now + (o.urgency === 'urgent' ? 90 : 36 * 60)) {
      const base = askingPrice(o);
      if (counterOffer(g, o.id, base * (1 + push), [best.aircraftId], { paint: paintOn(o) }).ok) {
        t.countered++;
        negBase.set(o.id, o.counter?.base ?? base);
        pipeNote(o, 'countered');
        act(g, t);
        continue;
      }
    }
    hireFor(g, t, best);
    const xc = paidExtra(g, o, best.aircraftId);
    const res = acceptOffer(g, o.id, [best.aircraftId], { paint: paintOn(o), crewExtra: xc ?? undefined });
    if (res.ok) {
      if (res.data?.contractId) noteSigned(g, res.data.contractId, best, o.archetype);
      t.accepted++;
      pipeNote(o, 'accepted');
      const code = CODE[o.archetype] ?? o.archetype;
      t.types.set(code, (t.types.get(code) ?? 0) + 1);
      if (xc) t.paidExtra++;
      if (o.paint) t.paintOffers.push(`${o.paint.kind}${o.paint.required ? '/req' : ''}/${Math.round(o.paint.clientShare * 100)}%${paintOn(o) ? '' : ' declined'}`);
      if (longLead) t.longLead++;
      t.firstAccept ??= g.now;
      act(g, t);
    }
  }
}

// ---------- --player (player bot round, Nov 2026) ----------
//
// A policy measured on the player's own saves (scripts/playstyle.ts; /home/user/work/playerbot/compare.md), not on what
// a careful dispatcher would do. Their first year (Blue Airlines, 6–7 aircraft) signed about 2.2 jobs per aircraft a
// month, a quarter of them inside a week of the first leg and one in six inside 72 h, at any lead time (half were
// 30+ days out); 115 of 143 non-base jobs ran while a base deployment was flying; they handed about one trip a week to
// another operator, mostly their own hand-overs to make room for a better job ("I subleased some trips and took this
// trip for the extra money"); 9 in 10 hires came within a week of a signing (the offer's crew line, the Planning card),
// not ahead of it. So, against the standard policy:
// - offers: every job the offer dialog lets through on an aircraft (ok or warn, a positive margin) is signed, crew
//   short or not (the dialog's "Short of crew" is a warning, not a stop), at any lead time, short notice and calls
//   included, thin series too; looked at every day; never countered;
// - no aircraft free: the trips in the way are sub-leased (the dialog's own hand-over, ops/sublease.ts) when the job
//   then fits and pays more than the hand-overs cost;
// - hires: only what the game says: the offer's crew line at signing, the Planning card's round-up (as the crew desk
//   proposes it, held ranks left out) and the busy-month heads-up; no extra sets for hot pilots or widebodies, no extra
//   cabin crew of our own;
// - a new type: its classes booked with the class planner (crew/classPlan.ts, the dialog's middle stop), finishing by
//   the arrival.
// Everything else (decisions, Crew Control, checks, fleet, leases, the Ladder) is the standard policy. A pure function
// of the game, like the rest.
const PLAYER = process.argv.includes('--player');
/** v0.23.1 --adjust: the bot logs a later report time when Crew Control offers it (never without the flag). */
const ADJUST = process.argv.includes('--adjust');
const adjustStats = { offered: 0, applied: 0, why: new Map<string, number>() };
const PDBG = !!process.env.PDBG;
/** Hand-overs made to take a better job, and what they cost (tally only). */
const playerTally = { subleases: 0, subLegs: 0, subCost: 0, subBill: 0, shortSigned: 0, callsSigned: 0, crewShortSigned: 0, roundUps: 0, peakHires: 0, signHires: 0, classPlans: 0, classPeople: 0 };

/** The aircraft the offer dialog would put first: passing (ok before warn), then the best margin; crew short allowed. */
function playerFit(g: GameState, o: ContractOffer): FeasibilityReport | null {
  const rank = { ok: 0, warn: 1, no: 2 } as const;
  const all = seatsFit(g, o).map((id) => feasibility(g, o.id, id, { paint: paintOn(o), quick: true }));
  return all.filter((r) => (r.level === 'ok' || r.level === 'warn') && r.estMargin > 0).sort((a, b) => rank[a.level] - rank[b.level] || b.estMargin - a.estMargin)[0] ?? null;
}

interface SubleasePick { aircraftId: string; trips: { ids: string[]; cost: number; bill: number; rivalId: string }[]; gain: number; report: FeasibilityReport }

/**
 * No aircraft free: per aircraft busy only with trips (no programme days, no check in the way), the trips in the way as
 * the offer dialog lists them (subleaseTrip), each one an operator can take; the job's check again without them
 * (feasibilityWithout, the dialog's freeUpVerdict). Worth it when the job's margin beats what the hand-overs cost us
 * (the rival's price less what we still bill, plus $10K per reliability point) by $20K. The best gain wins.
 */
function playerSublease(g: GameState, o: ContractOffer): SubleasePick | null {
  let best: SubleasePick | null = null;
  for (const id of seatsFit(g, o)) {
    const r = feasibility(g, o.id, id, { paint: paintOn(o), quick: true });
    const why = (x: string) => PDBG && console.error(`${fmtDateTime(g.now)} PSUB ${o.archetype} ${o.id} ${g.fleet[id].reg} ${x}`);
    if (r.level !== 'no' || !r.conflicts.flights.length || r.conflicts.programmes.length || r.conflicts.maintenance.length) {
      why(`level ${r.level} flights ${r.conflicts.flights.length} progs ${r.conflicts.programmes.length} mx ${r.conflicts.maintenance.length} ${r.checks.filter((c) => c.level === 'no').map((c) => c.id + ':' + c.label).join(' | ')}`);
      continue;
    }
    // Only the aircraft being busy stands in the way (and the positioning it leaves no room for).
    if (r.checks.some((c) => c.level === 'no' && c.id !== 'availability' && c.id !== 'positioning')) {
      why(`other no: ${r.checks.filter((c) => c.level === 'no').map((c) => c.id + ':' + c.label).join(' | ')}`);
      continue;
    }
    const trips: SubleasePick['trips'] = [];
    const seen = new Set<string>();
    let ok = true;
    for (const fid of r.conflicts.flights) {
      if (seen.has(fid)) continue;
      const v = subleaseTrip(g, fid);
      if (!v.ok || !v.best) {
        why(`trip ${v.label}: ${v.reason}`);
        ok = false;
        break;
      }
      for (const x of v.flightIds) seen.add(x);
      seen.add(fid);
      trips.push({ ids: v.flightIds, cost: v.best.cost, bill: v.best.revenue, rivalId: v.best.rivalId });
    }
    if (!ok || !trips.length || trips.length > 3) continue;
    const w = feasibilityWithout(g, o.id, id, trips.flatMap((x) => x.ids), { paint: paintOn(o), quick: true });
    if ((w.level !== 'ok' && w.level !== 'warn') || w.estMargin <= 0) {
      why(`without ${trips.length} trips: ${w.level} m${Math.round(w.estMargin / 1000)}k ${w.checks.filter((c) => c.level === 'no').map((c) => c.id + ':' + c.label).join(' | ')}`);
      continue;
    }
    const hit = subcharterHit(g, trips.flatMap((x) => x.ids)).reliability;
    const cost = trips.reduce((s, x) => s + Math.max(0, x.cost - x.bill), 0) + 10_000 * Math.abs(hit);
    const gain = w.estMargin - cost;
    why(`gain ${Math.round(gain / 1000)}k (margin ${Math.round(w.estMargin / 1000)}k, cost ${Math.round(cost / 1000)}k)`);
    if (gain < 20_000 || (best && best.gain >= gain)) continue;
    best = { aircraftId: id, trips, gain, report: w };
  }
  return best;
}

function playerOffers(g: GameState, t: Tally): void {
  const open = Object.values(g.offers)
    .filter((o) => o.status === 'open' && o.start >= g.now && g.now < o.expires)
    .sort((a, b) => Number(isBase(b)) - Number(isBase(a)) || b.estValue - a.estValue || (a.id < b.id ? -1 : 1));
  const won = wonTenderOffers(g);
  for (const o of open) {
    if (won.has(o.id) || o.archetype === 'dryLeaseOut') continue;
    if (o.archetype === 'deportation' && g.company.reputation.clean < 70) continue;
    if (o.archetype === 'evacuation' && warRiskAt(g, o.pin) > 2) continue;
    if (o.archetype === 'hajj' && (o.requirements.body !== 'wide' || !Object.values(g.fleet).some((a) => typeOf(a.typeId).body === 'wide' && a.cabin.total >= 300))) continue;
    let best = playerFit(g, o);
    let pick: SubleasePick | null = null;
    if (!best) {
      pick = playerSublease(g, o);
      if (!pick) continue;
      best = pick.report;
    }
    // A widebody flies narrowbody-sized work only a week out and one job at a time (the standard rule: day-ahead
    // narrowbody work on a 747 lost the year).
    if (typeOf(g.fleet[best.aircraftId].typeId).body === 'wide' && !wideWork(o)) {
      const held = Object.values(g.contracts).filter((k) => (k.status === 'signed' || k.status === 'active') && k.aircraftIds.includes(best!.aircraftId) && k.end > g.now && !wideWork(k) && k.pattern.kind !== 'base').length;
      if (o.start < g.now + 7 * DAY || held >= 1) continue;
    }
    if (pick) {
      let n = 0;
      for (const x of pick.trips) {
        const r = subcharter(g, x.ids, x.cost, x.rivalId);
        if (!r.ok) break;
        n++;
        playerTally.subLegs += r.data!.legs;
        playerTally.subCost += r.data!.cost;
        playerTally.subBill += x.bill;
      }
      if (n !== pick.trips.length) continue;
      playerTally.subleases += n;
      if (MSGS) console.error(`${fmtDateTime(g.now)} PLAYER sub-leased ${n} trip(s) on ${g.fleet[pick.aircraftId].reg} to take ${o.title} (gain ${Math.round(pick.gain / 1000)}k)`);
      const again = feasibility(g, o.id, pick.aircraftId, { paint: paintOn(o), quick: true });
      if (again.level === 'no') continue;
      best = again;
    }
    const crewShort = best.checks.some((c) => c.id === 'crew' && c.level !== 'ok');
    // The offer's crew line says who to hire ("Short of crew: 2 captains from 12 May"): hired as it says.
    for (const [role, cap] of Object.entries(best.crew.byRole)) {
      if (cap && cap.short > 0 && hireSplit(g, { role: role as Role, family: typeOf(g.fleet[best.aircraftId].typeId).family, base: g.company.homeBase, count: Math.min(30, cap.short) }).ok) {
        playerTally.signHires += Math.min(30, cap.short);
        act(g, t);
      }
    }
    const xc = paidExtra(g, o, best.aircraftId);
    const res = acceptOffer(g, o.id, [best.aircraftId], { paint: paintOn(o), crewExtra: xc ?? undefined });
    if (res.ok) {
      if (res.data?.contractId) noteSigned(g, res.data.contractId, best, o.archetype);
      t.accepted++;
      pipeNote(o, 'accepted');
      const code = CODE[o.archetype] ?? o.archetype;
      t.types.set(code, (t.types.get(code) ?? 0) + 1);
      if (o.start < g.now + 7 * DAY) playerTally.shortSigned++;
      if (o.call) playerTally.callsSigned++;
      if (crewShort) playerTally.crewShortSigned++;
      t.firstAccept ??= g.now;
      act(g, t);
    }
  }
}

/**
 * Hires as the game advises: the Planning card's round-up to complete sets (the crew desk's proposal: ranks the hiring
 * hold names left out, at most what it shows) and the busy-month heads-up (the forecast's gaps). Never with less than
 * $300K of cash.
 */
function playerHire(g: GameState, t: Tally): void {
  if (g.company.cash < 300_000) return;
  const u = crewUtilisation(g);
  for (const p of crewPlan(g)) {
    if (p.setsComplete >= p.setsNeeded) continue;
    const target = roundTargets(p).complete ?? p.setsNeeded;
    const held = new Set(heldHires(g, p.family, u).map((x) => x.role));
    for (const l of roundUpQuote(g, p, target).lines) {
      if (held.has(l.req.role)) continue;
      if (hireCrew(g, l.req).ok) {
        playerTally.roundUps += l.req.count;
        act(g, t);
      }
    }
  }
  for (const x of peakForecast(g).gaps) {
    if (x.late) continue;
    if (hireCrew(g, { role: x.role, family: x.family, base: g.company.homeBase, count: Math.min(30, x.short), ...(isPilotRole(x.role) ? {} : { families: [x.family] }) }).ok) {
      playerTally.peakHires += x.short;
      act(g, t);
    }
  }
}

/**
 * A new type on its way (or a family short of rated crew): its classes booked with the class planner, as the player
 * would in the Class plan dialog: the people other types can spare (the standard policy's donors), the dialog's
 * default stop (2), finishing by the arrival. Once per family and group while a plan is booked.
 */
function playerClasses(g: GameState, t: Tally): void {
  const lines = staffing(g);
  for (const fam of [...new Set(lines.map((l) => l.family))]) {
    for (const group of ['pilot', 'cabin'] as const) {
      const need = classPlanNeed(g, fam, group);
      if (!need.roles.some((r) => r.short > 0)) continue;
      const rated = Object.values(g.crew).some((c) => c.ratings.includes(fam) && !c.notice && (group === 'pilot') === isPilotRole(c.role));
      // A type the crew already fly is hired for (the round-up); a new one is trained for.
      if (rated && !need.arrival) continue;
      if (conversionClasses(g).some((k) => k.family === fam && k.status === 'planned' && k.crewIds.some((id) => (group === 'pilot') === isPilotRole(g.crew[id]?.role ?? 'CC')))) continue;
      const take: string[] = [];
      for (const r of need.roles) {
        let short = r.short;
        if (short <= 0) continue;
        const pilot = isPilotRole(r.role);
        const spare = (x: StaffingLine) => (pilot ? x.have - x.need : Math.floor(x.have - 0.85 * x.need));
        const donors = lines.filter((x) => x.role === r.role && x.family !== fam && spare(x) > 0).sort((a, b) => spare(b) - spare(a) || (a.family < b.family ? -1 : 1));
        const cands = new Set(classCandidates(g, fam, group));
        for (const d of donors) {
          const pool = Object.values(g.crew).filter((c) => cands.has(c.id) && c.role === r.role && c.ratings.includes(d.family) && !take.includes(c.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
          const n = Math.min(short, spare(d), pool.length);
          take.push(...pool.slice(0, n).map((c) => c.id));
          short -= n;
          if (short <= 0) break;
        }
      }
      if (!take.length) continue;
      const p = classProposals(g, { family: fam, group, crewIds: take, by: need.arrival?.at ?? null })[2];
      if (!p || !p.ok || !p.classes.length) continue;
      if (bookClassPlan(g, p).ok) {
        playerTally.classPlans++;
        playerTally.classPeople += p.trained;
        t.classesBooked += p.classes.length;
        act(g, t);
      }
    }
  }
}

/**
 * v0.8 dry lease out (§13): an aircraft free over the whole lease takes a fitting dry-lease request: a narrowbody
 * going out October–February and back before the summer peak (never the last of a family with base work running);
 * a widebody any time it has no job in the window; a leased-in airframe when the lessor's consent fee is under 15 %
 * of the rent it brings.
 */
function dryLeases(g: GameState, t: Tally): void {
  for (const o of Object.values(g.offers)) {
    if (o.archetype !== 'dryLeaseOut' || o.status !== 'open' || !o.dryFor || o.expires <= g.now) continue;
    const ac = g.fleet[o.dryFor];
    if (!ac || ac.status === 'leasedOut' || o.product.kind !== 'dry') continue;
    const wide = typeOf(ac.typeId).body === 'wide';
    if (ac.ownership.kind !== 'owned') {
      const consent = wide ? BAL.v08.dry.consent.wide : BAL.v08.dry.consent.narrow;
      if (ac.ownership.kind !== 'dryLeaseIn' || consent >= 0.15 * o.product.rentPerMonth * ((o.end - o.start) / (30.44 * DAY))) continue;
    }
    // Back before the summer peak (seed 4 leased one of its two A320s out from March to July and lost the summer).
    const back = toDate(o.end).getUTCMonth();
    // A narrowbody goes out in winter (October–February), never misses the summer peak (June–August) and is back
    // within 8 months.
    const peak = (y: number) => fromUTC(y, 6, 1);
    const y0 = toDate(o.start).getUTCFullYear();
    const overlapsSummer = [y0, y0 + 1].some((y) => o.start < peak(y) + 92 * DAY && o.end > peak(y));
    const startMo = toDate(o.start).getUTCMonth();
    if (!wide && (overlapsSummer || o.end - g.now > 240 * DAY || !(startMo >= 9 || startMo <= 1))) continue;
    const fam = typeOf(ac.typeId).family;
    const others = Object.values(g.fleet).filter((a) => a.id !== ac.id && typeOf(a.typeId).family === fam && a.status !== 'leasedOut' && a.status !== 'delivering');
    const baseLive = Object.values(g.contracts).some((c) => (c.status === 'active' || c.status === 'signed') && c.pattern.kind === 'base' && c.aircraftIds.some((id) => g.fleet[id] && typeOf(g.fleet[id].typeId).family === fam));
    if (!wide && !others.length && baseLive) continue;
    // v0.9.1: never from a narrowbody fleet of two or fewer: two keep flying (round 5: seeds 3 and 6 leased one of
    // their two A320s out for the winter, then both on seed 3, with the crew of two aircraft on the payroll; the
    // lease income never covered the flying and the crew it left idle).
    if (!wide && others.length < 2) continue;
    // ... and two more of the family keep flying when it is back only in June.
    if (!wide && back === 5 && others.length < 2) continue;
    // Free over the whole lease (feasibility: from the ferry out to two days after the return).
    if (feasibility(g, o.id, ac.id).level === 'no') continue;
    if (acceptOffer(g, o.id, [ac.id]).ok) {
      t.dryLeases++;
      t.types.set('DL', (t.types.get('DL') ?? 0) + 1);
      act(g, t);
    }
  }
}

/** v0.6: the client's paid extra cabin crew, when this aircraft's family has the cabin crew to spare (2 per extra seat per set). */
function paidExtra(g: GameState, o: ContractOffer, aircraftId: string): { cabin: number; pilot: 0 } | null {
  const paid = o.requirements.extraCabinPaid;
  if (!paid) return null;
  const family = typeOf(g.fleet[aircraftId].typeId).family;
  const cc = staffing(g).find((l) => l.family === family && l.role === 'CC');
  const cur = g.fleet[aircraftId].crewExtra?.cabin ?? g.company.policies.extraCabin;
  const want = o.requirements.extraCabin + paid.n;
  if (cur >= want) return { cabin: cur, pilot: 0 };
  return cc && cc.have - cc.need >= paid.n * 2 ? { cabin: want, pilot: 0 } : null;
}

/** Crew trouble in the inbox over the last two weeks (legs sub-chartered or cancelled for want of a legal crew). */
const crewTrouble = (g: GameState) => g.messages.filter((m) => m.cat === 'crew' && m.tone !== 'info' && m.t > g.now - 14 * DAY && /sub-chartered|cancelled/.test(m.title)).length;

/** Fill staffing; one more set per family when its pilots run hot or crew trouble keeps costing legs, and nobody is joining. */
function hire(g: GameState, t: Tally): void {
  // v0.7: widebody work (slip crews at each outstation of a long-haul base, no augmented crews early on, short-notice
  // AOG covers with sets on station) wants two more crew sets per widebody than the plain complement; hired at
  // signing so they join before the first job.
  const wideN = new Map<RatingFamily, number>();
  for (const ac of Object.values(g.fleet)) if (typeOf(ac.typeId).body === 'wide' && ac.status !== 'leasedOut') wideN.set(typeOf(ac.typeId).family, (wideN.get(typeOf(ac.typeId).family) ?? 0) + 1);
  // v0.7.2 cabin crew short on two fleet families at once: one multi-type order covers both (they count in each).
  const short = new Map<Role, { family: RatingFamily; n: number }[]>();
  for (const l of staffing(g)) {
    if (l.role !== 'PUR' && l.role !== 'CC') continue;
    const n = l.need - l.have - inClass(g, l);
    if (n > 0) short.set(l.role, [...(short.get(l.role) ?? []), { family: l.family, n }]);
  }
  for (const [role, xs] of short) {
    if (xs.length < 2) continue;
    const [a, b] = [...xs].sort((x, y) => y.n - x.n || (x.family < y.family ? -1 : 1));
    if (hireCrew(g, { role, family: a.family, families: [a.family, b.family], base: g.company.homeBase, count: Math.min(30, b.n) }).ok) {
      t.multiHires++;
      act(g, t);
    }
  }
  for (const l of staffing(g)) {
    // v0.12.1 staffing() already counts each dual-type crew member once, in one family: no second subtraction here
    // (seed 6 carried about $450K a month of surplus widebody cabin crew).
    const have = l.have + inClass(g, l);
    // Two more sets of every role per widebody (one set's worth of each role per extra set).
    const need = l.need + (wideN.has(l.family) ? Math.round((2 * l.need) / Math.max(1, BAL.crewSetsPerAircraft * (wideN.get(l.family) ?? 1))) * (wideN.get(l.family) ?? 0) : 0);
    // v0.7.3 a widebody's crew join about a week before it can fly revenue (home and Widebody operations granted),
    // not at the signing: their salaries ran for months with the aircraft still parked or on its way.
    if (wideN.has(l.family) && hireQuote(g, { role: l.role, family: l.family, base: g.company.homeBase, count: 1 }).readyAt < wideFrom(g, l.family) - 7 * DAY) continue;
    if (have < need && hireSplit(g, { role: l.role, family: l.family, base: g.company.homeBase, count: Math.min(30, need - have) }).ok) act(g, t);
  }
  const fams = new Map<RatingFamily, { typeId: string; seats: number }>();
  for (const ac of Object.values(g.fleet)) if (ac.status !== 'delivering') fams.set(typeOf(ac.typeId).family, { typeId: ac.typeId, seats: ac.cabin.total });
  const trouble = crewTrouble(g) >= 4;
  for (const [family, x] of fams) {
    // v0.7: widebody work (long rotations, away bases, augmented duties) keeps a deeper bench.
    const wide = typeOf(x.typeId).body === 'wide';
    if ((!trouble && pilotUtil(g, family) < (wide ? 0.65 : 0.8)) || g.company.cash < 1_500_000) continue;
    if (Object.values(g.crew).some((c) => c.status === 'joining' && c.ratings.includes(family))) continue;
    // v0.9 a short spell of sub-charters is not a staffing gap: at most 20 % above the sets the fleet needs (seed 5
    // hired 104 crew for two A320s).
    const needF = staffing(g).filter((l) => l.family === family).reduce((n, l) => n + l.need, 0);
    const haveF = Object.values(g.crew).filter((c) => c.ratings.includes(family) && !c.notice).length;
    if (needF > 0 && haveF >= 1.2 * needF) continue;
    const per = new Map<Role, number>();
    for (const r of complement(x.typeId, x.seats, { extraCabin: g.company.policies.extraCabin })) per.set(r, (per.get(r) ?? 0) + 1);
    for (const [role, n] of per) if (hireSplit(g, { role, family, base: g.company.homeBase, count: n }).ok) act(g, t);
  }
}

/**
 * Peak-staffing round (--forecast-hire): an attentive player acting on the Crew screen's heads-up. Each gap it shows
 * (a busy month inside its warning window) is hired at home base as shown; a gap whose hires can no longer join before
 * the month starts is hired once (they still help its later weeks). Never with less than $500K of cash.
 */
const FORECAST_HIRE = process.argv.includes('--forecast-hire');
/** v0.19 --routes: scheduled routes on idle widebodies (--routes=dil adds Dili). */
const ROUTES = process.argv.some((a) => a === '--routes' || a.startsWith('--routes='));
const fcActed = new Set<string>();
let fcHired = 0;
const fcHiredBy = new Map<string, number>();
function forecastHire(g: GameState, t: Tally): void {
  for (const x of peakForecast(g).gaps) {
    const key = `${x.month}|${x.family}|${x.role}`;
    if (x.late && fcActed.has(key)) continue;
    if (g.company.cash < 500_000) return;
    const r = hireCrew(g, { role: x.role, family: x.family, base: g.company.homeBase, count: Math.min(30, x.short), ...(isPilotRole(x.role) ? {} : { families: [x.family] }) });
    if (!r.ok) continue;
    fcActed.add(key);
    fcHired += x.short;
    fcHiredBy.set(x.role, (fcHiredBy.get(x.role) ?? 0) + x.short);
    if (MSGS) console.error(`${fmtDateTime(g.now)} FORECAST HIRE ${x.short} ${x.role} ${x.family} for ${x.monthName}${x.late ? ' (late)' : ''}`);
    act(g, t);
  }
}
const isPilotRole = (r: Role) => r === 'CPT' || r === 'FO';

/** v0.7.3 when a widebody family first flies revenue: its first aircraft home and Widebody operations granted. */
function wideFrom(g: GameState, family: RatingFamily): number {
  const acs = Object.values(g.fleet).filter((a) => typeOf(a.typeId).body === 'wide' && typeOf(a.typeId).family === family);
  const home = Math.min(...acs.map((a) => (a.status === 'delivering' ? a.deliveredAt : g.now)));
  // v0.12.1 an application stuck on something hiring won't fix (technical reliability, the record): not yet.
  const grant = grantAt(g, family) ?? g.now + 60 * DAY;
  return Math.max(home, grant);
}

/**
 * v0.12.1 when Widebody operations should be ours (approvals are checked at departure now): now when held; its due date
 * while on time; while it waits for rated pilots, when the family's last rated hire or class joins; null when it waits
 * for anything else (technical reliability, a clean record) or nothing is filed.
 */
function grantAt(g: GameState, family: RatingFamily): number | null {
  if (g.company.approvals.includes('widebody')) return g.now;
  const p = g.company.pendingApprovals.find((x) => x.id === 'widebody');
  if (!p) return null;
  if (!p.waiting) return p.done;
  if (!/rated/.test(p.waiting)) return null;
  let joins = Math.max(g.now, p.done);
  for (const c of Object.values(g.crew)) if ((c.role === 'CPT' || c.role === 'FO') && c.status === 'joining' && c.ratings.includes(family)) joins = Math.max(joins, c.hired);
  for (const k of conversionClasses(g)) if (k.family === family && k.group === 'pilot') joins = Math.max(joins, k.end);
  return joins + DAY;
}

/** v0.6: crew of a staffing line's role booked on a class onto its family (they count once the course ends). */
const inClass = (g: GameState, l: StaffingLine) => conversionClasses(g).filter((k) => k.family === l.family).reduce((n, k) => n + k.crewIds.filter((id) => g.crew[id]?.role === l.role).length, 0);

/**
 * v0.6 resignations: one replacement of the same role, family and base per resignation. A resignation is matched by
 * a crew member hired after it was given (pure in g: a reload plays on identically).
 */
function rehire(g: GameState, t: Tally): void {
  const leaving = Object.values(g.crew).filter((c) => c.notice).sort((a, b) => a.notice!.given - b.notice!.given || (a.id < b.id ? -1 : 1));
  const used = new Set<string>();
  for (const c of leaving) {
    const fam = c.ratings[0];
    const match = Object.values(g.crew).filter((x) => !used.has(x.id) && !x.notice && x.role === c.role && x.ratings.includes(fam) && x.hired > c.notice!.given).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    if (match) {
      used.add(match.id);
      continue;
    }
    const r = hireCrew(g, { role: c.role, family: fam, base: c.base, count: 1 });
    if (r.ok) {
      used.add(r.data!.crewIds[0]);
      t.rehired++;
      act(g, t);
    }
  }
}

/**
 * v0.6 company policies: per diem 110% after two weeks below 55, 5★ hotels if still below 52 four weeks later,
 * the defaults again above 66 (weekly averages in g.stats.moraleWeeks).
 */
function policies(g: GameState, t: Tally): void {
  if (POLICY) {
    const [hotelTier, perDiemPct, rotationWeeks] = POLICY;
    Object.assign(g.company.policies, { hotelTier: hotelTier as 3 | 4 | 5, perDiemPct, rotationWeeks });
    return;
  }
  const w = g.stats.moraleWeeks ?? [];
  if (!w.length || Math.floor((g.now - g.started) / DAY) % 7 !== 1) return;
  const p = g.company.policies;
  const last = w[w.length - 1];
  const set = (patch: Partial<typeof p>, what: string) => {
    Object.assign(p, patch);
    t.policyChanges.push(`${what} day ${Math.floor((g.now - g.started) / DAY)}`);
    act(g, t);
  };
  if (last > 66 && (p.perDiemPct !== 100 || p.hotelTier !== 4)) set({ perDiemPct: 100, hotelTier: 4 }, 'defaults');
  else if (p.perDiemPct === 100 && w.length >= 2 && w.slice(-2).every((x) => x < 55)) set({ perDiemPct: 110 }, 'per diem 110%');
  else if (p.perDiemPct === 110 && p.hotelTier !== 5 && w.length >= 4 && w.slice(-4).every((x) => x < 52)) set({ hotelTier: 5 }, 'hotels 5★');
}

/** v0.6: one extra cabin crew on widebodies (set once per aircraft). */
function extraCrew(g: GameState, t: Tally): void {
  if (EXTRA) {
    for (const ac of Object.values(g.fleet)) if (!ac.crewExtra) setCrewExtra(g, { aircraftId: ac.id }, { cabin: EXTRA, pilot: 0 });
    return;
  }
  for (const ac of Object.values(g.fleet)) {
    if (typeOf(ac.typeId).body !== 'wide' || ac.crewExtra) continue;
    if (setCrewExtra(g, { aircraftId: ac.id }, { cabin: 1, pilot: 0 }).ok) act(g, t);
  }
}

/**
 * v0.6 conversions: a family with no rated crew (a new type) or short by 2+ sets with its aircraft or work 45+ days
 * out gets crew converted from the family with the most surplus (cabin crew keep their old type; pilots only when
 * the donor stays fully staffed), starting as early as possible; hire() hires the rest.
 */
function conversions(g: GameState, t: Tally): void {
  const lines = staffing(g);
  const fams = [...new Set(lines.map((l) => l.family))];
  for (const fam of fams) {
    const mine = lines.filter((l) => l.family === fam);
    const rated = Object.values(g.crew).some((c) => c.ratings.includes(fam) && !c.notice);
    const shortSets = Math.max(0, ...mine.map((l) => (l.need - l.have - inClass(g, l)) / Math.max(1, l.need / BAL.crewSetsPerAircraft)));
    const due = Math.min(...Object.values(g.fleet).filter((a) => typeOf(a.typeId).family === fam).map((a) => (a.status === 'delivering' ? a.deliveredAt : g.now)));
    if (rated && !(shortSets >= 2 && due > g.now + 45 * DAY)) continue;
    if (conversionClasses(g).some((k) => k.family === fam && k.status === 'planned')) continue;
    const take: string[] = [];
    for (const l of mine) {
      let short = l.need - l.have - inClass(g, l);
      if (short <= 0) continue;
      // Donors: same role, other families, most spare first. Pilots only from a family that stays fully staffed
      // (they give up the old type); cabin crew keep their old type, so a family lends up to 15% of its need for
      // the 8-day course.
      const pilot = l.role === 'CPT' || l.role === 'FO';
      const spare = (x: StaffingLine) => (pilot ? x.have - x.need : Math.floor(x.have - 0.85 * x.need));
      const donors = lines.filter((x) => x.role === l.role && x.family !== fam && spare(x) > 0).sort((a, b) => spare(b) - spare(a) || (a.family < b.family ? -1 : 1));
      for (const d of donors) {
        const pool = Object.values(g.crew)
          .filter((c) => c.role === l.role && c.ratings.includes(d.family) && !c.ratings.includes(fam) && !c.notice && c.status !== 'joining' && !classOf(g, c.id) && c.ratings.length < 3)
          .sort((a, b) => (a.id < b.id ? -1 : 1));
        const n = Math.min(short, spare(d), pool.length);
        take.push(...pool.slice(0, n).map((c) => c.id));
        short -= n;
        if (short <= 0) break;
      }
    }
    if (!take.length) continue;
    const plan = conversionPlan(g, { crewIds: take, family: fam, start: conversionEarliest(g) });
    if (!plan.ok || plan.warnings.some((w) => w.level === 'bad')) continue;
    if (startConversion(g, { crewIds: take, family: fam, start: conversionEarliest(g) }).ok) {
      t.classesBooked += plan.classes.length;
      act(g, t);
    }
  }
}

/**
 * v0.7.2 C-checks at MRO hubs: once warned (≤ 90 days), the cheapest hub whose slot ends before the due date (+20 days
 * of tolerance), a winter slot first; bookCCheck books the ferries out and home (the roster tickets the pilots).
 */
function checks(g: GameState, t: Tally): void {
  for (const ac of Object.values(g.fleet)) {
    if (ac.status === 'delivering' || ac.sale || ac.returning) continue;
    const st = checkStatus(g, ac);
    if (st.nextC || st.cDue - g.now > 90 * DAY) continue;
    const dur = typeOf(ac.typeId).cCheckDays * DAY;
    const cands: { hub: string; start: number; total: number; winter: boolean }[] = [];
    for (const o of cCheckOptions(g, ac.id)) {
      if (!o.ok) continue;
      for (const s0 of cCheckSlots(g, ac.id, o.hub.code, 8)) {
        if (s0 + dur > st.cDue + 20 * DAY) break;
        cands.push({ hub: o.hub.code, start: s0, total: o.total, winter: [10, 11, 0, 1, 2].includes(toDate(s0).getUTCMonth()) });
      }
    }
    // v0.9 round 4: a check already due (its slot missed after an AOG away from the hub) is booked at the earliest
    // slot anywhere rather than left until the aircraft is grounded (seed 5: 70 legs lost to a grounding).
    const late = st.cDue - g.now <= 20 * DAY;
    if (!cands.length && late) for (const o of cCheckOptions(g, ac.id)) {
      if (!o.ok) continue;
      const s0 = cCheckSlots(g, ac.id, o.hub.code, 8)[0];
      if (s0 !== undefined) cands.push({ hub: o.hub.code, start: s0, total: o.total, winter: false });
    }
    cands.sort(late ? (a, b) => a.start - b.start || a.total - b.total : (a, b) => Number(b.winter) - Number(a.winter) || a.total - b.total || a.start - b.start);
    // v0.7.3 pilots' bunks with the check for an aircraft flying ≥ 8 augmented duties on class 2 pilot rest.
    const fcrc = g.company.approvals.includes('augmented') && restOf(g, ac.id).fc?.cls === 2 && !hadRestFit(g, ac.id) && augDuties(g, ac.id) >= 8
      && restRefitOptions(g, ac.id).some((o) => o.id === 'fcrc' && o.ok);
    for (const c of cands) {
      const opt = cCheckOptions(g, ac.id, c.start, fcrc ? 'fcrc' : undefined).find((o) => o.hub.code === c.hub);
      if (fcrc && bookCCheck(g, ac.id, c.hub, c.start, { restFit: 'fcrc' }).ok) {
        t.restRefits.push(`${ac.reg} fcrc (C-check)`);
        t.cHubs.push(c.hub);
        t.hubTravel += opt ? opt.ferryCost + opt.crewCost : 0;
        act(g, t);
        break;
      }
      if (bookCCheck(g, ac.id, c.hub, c.start).ok) {
        t.cHubs.push(c.hub);
        t.hubTravel += opt ? opt.ferryCost + opt.crewCost : 0;
        act(g, t);
        break;
      }
    }
  }
}

/** v0.7.3 augmented duties on this aircraft reporting within 30 days either side of now (the state holds no older ones). */
function augDuties(g: GameState, acId: string): number {
  let n = 0;
  for (const d of Object.values(g.duties)) {
    if (d.augment > 0 && Math.abs(d.report - g.now) <= 30 * DAY && g.pairings[d.pairingId]?.aircraftId === acId) n++;
  }
  return n;
}

/** v0.7.3 a crew rest refit already booked or done on this aircraft (once per aircraft). */
const hadRestFit = (g: GameState, acId: string) => Object.values(g.maintenance).some((m) => m.aircraftId === acId && m.restFit && m.status !== 'cancelled');

/**
 * v0.7.3 crew rest refits (UPDATE-0.7.3.md §8), once per aircraft while holding augmented crews: a signed duty with no
 * rest (restFacility card) or an open job failing only on rest → curtained J seats (J ≥ 4) else recliners, first slot;
 * an A330/A340 flying ≥ 8 augmented duties on business-seat cabin rest → a lower-deck module when $3M stay after it.
 */
function restRefits(g: GameState, t: Tally, cards: ProblemCard[]): void {
  if (!g.company.approvals.includes('augmented')) return;
  const signed = new Set<string>();
  for (const c of cards) {
    if (c.subject.kind !== 'restFacility') continue;
    const ac = g.flights[c.subject.ref.id]?.aircraftId;
    if (ac) signed.add(ac);
  }
  for (const ac of Object.values(g.fleet)) {
    if (ac.status === 'delivering' || ac.sale || ac.returning || hadRestFit(g, ac.id)) continue;
    if (Object.values(g.maintenance).some((m) => m.aircraftId === ac.id && m.kind === 'refit' && (m.status === 'planned' || m.status === 'inWork'))) continue;
    const opts = restRefitOptions(g, ac.id).filter((o) => o.ok && o.where === 'home');
    const rest = restOf(g, ac.id);
    let pick: (typeof opts)[number] | undefined;
    // v0.7.4 every aircraft rests its crew in curtained seats; recliners (class 2) lift an all-economy cabin's class 3.
    if ((rest.cc?.cls ?? 3) >= 3 || (rest.fc?.cls ?? 3) >= 3) {
      const wanted = signed.has(ac.id) || openRestJob(g, ac.id);
      if (wanted) pick = opts.find((o) => o.id === 'recliners');
    }
    // v0.7.3 pilots' bunks added to a C-check already booked, for an aircraft flying ≥ 8 augmented duties on class 2.
    if (!pick && rest.fc?.cls === 2 && augDuties(g, ac.id) >= 8 && restRefitOptions(g, ac.id).some((o) => o.id === 'fcrc' && o.ok)) {
      const m = Object.values(g.maintenance).find((x) => x.aircraftId === ac.id && x.kind === 'C' && x.status === 'planned' && !x.restFit);
      if (m && addRestToCCheck(g, m.id, 'fcrc').ok) {
        t.restRefits.push(`${ac.reg} fcrc (added to C-check)`);
        act(g, t);
        continue;
      }
    }
    if (!pick) continue;
    const slot = refitSlots(g, ac.id, `rest:${pick.id}`, 1).slots[0];
    if (slot && bookRestRefit(g, ac.id, pick.id, slot.start).ok) {
      t.restRefits.push(`${ac.reg} ${pick.id}`);
      act(g, t);
    }
  }
}

/** v0.7.3 an open job (seen this week, $500k+) that this aircraft fails only on its in-flight rest, a refit fixing it. */
function openRestJob(g: GameState, acId: string): boolean {
  for (const o of Object.values(g.offers)) {
    if (o.status !== 'open' || o.estValue < 500_000 || o.start < g.now + 21 * DAY || !seatsFit(g, o).includes(acId)) continue;
    // Like the board: new offers on arrival, older ones every third day.
    if (o.created < g.now - DAY && (dayIndex(g.now) + hash(o.id)) % 3 !== 0) continue;
    const rep = feasibility(g, o.id, acId, { quick: true });
    const no = rep.checks.filter((c) => c.level === 'no');
    if (no.length === 1 && no[0].id === 'rest' && no[0].action?.kind === 'restRefit') return true;
  }
  return false;
}

/** v0.7.3 a duty whose cruise is too short for 3 pilots' rest: fly it with 4 pilots when the plan allows (once per duty). */
function restTooShort(g: GameState, t: Tally, cards: ProblemCard[]): void {
  for (const c of cards) {
    if (c.subject.kind !== 'restTooShort') continue;
    const d = g.duties[g.flights[c.subject.ref.id]?.dutyId ?? ''];
    if (!d || d.forceAug || d.report <= g.now) continue;
    if (setDutyAugment(g, d.id, 2).ok) {
      t.aug4++;
      act(g, t);
    }
  }
}

/**
 * v0.7.2 an early lease return (at most one a year): the least-used leased aircraft, under 1 BH a day over 90 tracked
 * days, no work in the next 60 days, 6+ months left and a positive net (rent saved + deposit − fee − return costs).
 */
function earlyReturns(g: GameState, t: Tally): void {
  if ((g.stats.earlyReturns ?? 0) > Math.floor(dayN(g) / 365)) return;
  const row = leastUsed(g, 'leased')[0];
  const ac = row ? g.fleet[row.aircraftId] : undefined;
  if (!row || !ac || ac.ownership.kind !== 'dryLeaseIn' || row.days < 90 || row.perDay >= 1) return;
  if (ac.ownership.leaseEnd - g.now < 182 * DAY) return;
  const busy = Object.values(g.flights).some((f) => f.aircraftId === ac.id && f.status === 'scheduled' && f.kind !== 'positioning' && f.std < g.now + 60 * DAY)
    || Object.values(g.contracts).some((c) => (c.status === 'signed' || c.status === 'active') && c.aircraftIds.includes(ac.id));
  if (busy) return;
  const q = earlyReturnQuote(g, ac.id);
  if (q.ok && q.net > 0 && returnEarly(g, ac.id, q.end).ok) {
    t.earlyReturnDay = dayN(g);
    t.leaseChoices.push(`${ac.reg} early ${fmtDateTime(q.end).slice(0, 6)}`);
    act(g, t);
  }
}

/**
 * v0.7.2 cash below zero for a week: sell the least-used owned aircraft (under 2 BH a day over a tracked week or more,
 * no signed work in the way), at most one a year.
 */
function sales(g: GameState, t: Tally): void {
  const neg = g.finance.negSince;
  if (neg === null || neg === undefined || g.now - neg < 7 * DAY) return;
  if ((g.stats.sales ?? 0) + Object.values(g.fleet).filter((a) => a.sale).length > Math.floor(dayN(g) / 365)) return;
  for (const row of leastUsed(g, 'owned')) {
    if (!row.enough || row.perDay >= 2) continue;
    const q = saleQuote(g, row.aircraftId);
    if (q.ok && sellAircraft(g, row.aircraftId, q.price).ok) {
      t.leaseChoices.push(`${g.fleet[row.aircraftId].reg} sold ${fmtDateTime(q.closes).slice(0, 6)}`);
      act(g, t);
      return;
    }
  }
}

/** A widebody's own monthly fixed costs: rent, insurance, overhead share, the crew sets hire() keeps (5 + 2) with on-costs. */
function wideMonth(rent: number, typeId: string, seats: number): number {
  const sets = complement(typeId, seats).reduce((s, r) => s + (BAL.salary[r]?.[1] ?? 3_000), 0) * (BAL.crewSetsPerAircraft + 2) * (1 + BAL.onCosts);
  return rent + typeOf(typeId).insuranceMonth + BAL.overheadPerAircraft + sets;
}

/**
 * Signed when the deposit, three months of the widebody's fixed costs (its 7 crew sets included) and $500K are in the bank, only
 * while the last three months were profitable and a widebody base of 75+ days worth $2.5M+ starts far enough out for delivery
 * and crew hiring (but within 75 days of delivery, so the new aircraft isn't parked for months); that job is then taken as
 * soon as the aircraft can fly it.
 */
function fleet(g: GameState, t: Tally): void {
  // v0.17 balance step: a widebody leased through a letter of intent takes its job once the lease is signed.
  wideJobAfterLoi(g, t);
  if (Object.values(g.fleet).some((a) => typeOf(a.typeId).body === 'wide')) return;
  if ((g.leasing?.deals ?? []).some((d) => (d.stage === 'committee' || d.stage === 'conditions' || d.stage === 'approved') && typeOf(d.offer.typeId).body === 'wide')) return;
  // v0.8 fix pack (--b744): a 747-400 on the market once Widebody operations is held or filed.
  if (B744 && held(g, 'widebody') && !g.market.aircraft.some((o) => o.typeId === 'b744' && o.kind === 'dryLeaseIn' && o.expires > g.now)) devMarketOffer(g, 'b744', { kind: 'dryLeaseIn' });
  const recent = g.finance.history.slice(-3);
  // v0.7: the Ladder's approval fees are an investment, not a sign of a losing quarter.
  const qProfit = recent.reduce((s, st) => s + statementTotals(st.lines).profit - (st.lines.approvals ?? 0), 0);
  const earning = recent.length === 3 && qProfit > 0;
  // v0.7: the cheapest lease first (an A330-300 at $420K/month parked for months sinks the year).
  for (const o of [...g.market.aircraft].sort((a, b) => a.rentPerMonth - b.rentPerMonth || (a.id < b.id ? -1 : 1))) {
    // v0.7: only what the Ladder lets us sign (pending counts), never a new-build slot.
    if (typeOf(o.typeId).body !== 'wide' || o.kind !== 'dryLeaseIn' || o.newBuild || o.expires <= g.now || !aircraftGate(g, o.typeId).ok) continue;
    if (B744 && o.typeId !== 'b744') continue;
    // The family our widebody pilots fly (another only 60 days after filing with nothing of ours on offer).
    const filed = g.company.pendingApprovals.find((p) => p.id === 'widebody')?.started ?? g.company.approvalsAt?.widebody ?? g.now;
    // v0.8 as the comment says: only while one of our family is on offer (the post-filing A330 lapsed unseen).
    const ours = g.market.aircraft.some((x) => x.kind === 'dryLeaseIn' && x.expires > g.now && typeOf(x.typeId).family === wideFamily(g));
    // v0.12.1 with widebody pilots on the books (rated, joining or converting) only their family: seed 6 hired 767
    // pilots and signed an A330-200, seed 1 A330 pilots and a 747-400 (the market's post-filing lessor now offers ours).
    const crewed = ratedPilots(g, [wideFamily(g)], { booked: true });
    if (typeOf(o.typeId).family !== wideFamily(g) && (crewed.CPT + crewed.FO > 0 || (g.now - filed < 60 * DAY && ours))) continue;
    // Acquirable (the target): deposit plus three months of rent and insurance, with $1M left to run the airline.
    if (g.company.cash >= o.deposit + 3 * (o.rentPerMonth + typeOf(o.typeId).insuranceMonth) + 1_000_000) t.wideAffordableAt ??= g.now;
    // v0.8 two months of its fixed costs after the deposit (v0.7.3: three) and $300K (was $500K) to run the airline.
    // v0.8 pre-release: --wide too (its $1M left after the deposit signed a 747 on day 13 of a Startup: insolvent).
    // v0.14 far fewer offers (work for a new widebody comes slower): $1M to run the airline (seed 6 signed an A330-300
    // for a lead's Jakarta base with $300K over and spent December $2.1M under water).
    if (g.company.cash < o.deposit + 2 * wideMonth(o.rentPerMonth, o.typeId, o.cabin.total) + 1_000_000) continue;
    t.wideReadyAt ??= g.now;
    // v0.7: home after the delivery ferry; a widebody job worth $1M+ starting 1–4 months after that (or, from day 150
    // on the ladder, the widebody itself: wide work follows a widebody fleet).
    // v0.8 pre-release: with no pilots rated on the family yet, a 6-week conversion (or a 45-day rated hire) comes first,
    // so the job it is signed for starts after that (a 747's delivery ferry waited at Amsterdam for converting pilots).
    const rated = ratedPilots(g, [typeOf(o.typeId).family]);
    // v0.17 balance step: a lessor's lease goes through the letter of intent: in service after the lessor's committee and
    // the transition (loiQuote's ready), not the offer's lead.
    const loi = usesLoi(g, o);
    const leadDays = loi ? Math.ceil(((loiQuote(g, o.id)?.ready ?? g.now + o.leadDays * DAY) - g.now) / DAY) : o.leadDays;
    const crewLead = Math.max(leadDays + 7, rated.CPT >= 2 && rated.FO >= 2 ? 0 : 50);
    const lead = leadDays + 7;
    // On the ladder: signed so it is home about when Widebody operations is granted (it flies revenue only then).
    // v0.12.1 the grant as it stands: an application stuck on anything but pilots signs nothing (approvals are checked
    // at departure: seed 7's 767 flew with it stuck); the first job within 60 days of the handover (was 120).
    const due = grantAt(g, typeOf(o.typeId).family) ?? undefined;
    if (due === undefined && !g.company.approvals.includes('widebody')) continue;
    const job = Object.values(g.offers).find(
      (x) => x.status === 'open' && x.estValue >= 1_000_000 && x.start > g.now + (crewLead + 14) * DAY && x.start < g.now + (lead + 60) * DAY && (x.requirements.body === 'wide' || x.requirements.minSeats > 220) &&
        o.cabin.total >= x.requirements.minSeats && (!x.requirements.families?.length || x.requirements.families.includes(typeOf(o.typeId).family)) &&
        // v0.7: work the widebody can fly (after the grant).
        (due === undefined || x.start >= due + 7 * DAY),
    );
    // v0.7.2 not before the grant is near: home at most about two weeks before it (rent and crew run from the handover).
    // v0.12.1 --wide too (its leases were handed over months before the grant).
    if (due !== undefined && due - g.now > (lead + 14) * DAY) continue;
    const timed = due !== undefined;
    // Without a job to fly, only a lease the airline can carry while it waits for work ($300K/month at most; v0.7.3 the
    // last quarter earned three months of its fixed costs: seed 6 signed an A340 off a thin autumn and lost $1.2M).
    // v0.8 1.75× (2× signed none of seeds 1–6: a $110K A330-200 against an $868K quarter; 1.5× five of six).
    const carry = timed && o.rentPerMonth <= 300_000 && qProfit >= 1.75 * wideMonth(o.rentPerMonth, o.typeId, o.cabin.total);
    // v0.8 pre-release: --wide no longer signs with nothing to fly (seed 1 --wide --aug leased an A330-300 at Madrid on
    // day 76 with no work): a widebody job in hand, or a last quarter that carries the lease while it waits; and not
    // before a first quarter is in (the Startup's cash: --b744 signed a 747 on day 13 for a June job, went insolvent).
    if (WIDE ? recent.length < 3 || !(job || carry) : !earning || !(job || carry)) continue;
    // v0.9 round 5: the job in hand. The lease is signed only for a job the airline signs in the same breath: tried on a
    // copy first (the lease and the contract back to back), then for real. A lease signed on an open offer that lapsed
    // or went to a rival before delivery parked a 747 at $400K a month (the B744 run went insolvent).
    if (!job) {
      t.leaseNoJob++;
      continue;
    }
    const h = previewCopy(g);
    const rh = acquireAircraft(h, o.id, { direct: true });
    if (!rh.ok || !acceptOffer(h, job.id, [rh.data!.aircraftId], { paint: paintOn(job) }).ok) {
      t.leaseNoJob++;
      continue;
    }
    if (loi) {
      // The letter of intent (signed automatically on approval); the job is taken once the aircraft exists (wideJobAfterLoi).
      if (!signLoi(g, o.id, { autoSign: true }).ok) continue;
      t.wideSigned = g.now;
      t.signed.push(`${typeOf(o.typeId).short} LOI day ${dayN(g)} at ${o.site} (job ${CODE[job.archetype] ?? job.archetype} taken at the lease)`);
      act(g, t);
      conversions(g, t);
      hire(g, t);
      return;
    }
    const r = acquireAircraft(g, o.id, { direct: true });
    if (r.ok) {
      t.wideSigned = g.now;
      const signedJob = acceptOffer(g, job.id, [r.data!.aircraftId], { paint: paintOn(job) }).ok;
      if (signedJob) {
        t.accepted++;
        const code = CODE[job.archetype] ?? job.archetype;
        t.types.set(code, (t.types.get(code) ?? 0) + 1);
        t.firstAccept ??= g.now;
      }
      t.signed.push(`${typeOf(o.typeId).short} day ${Math.floor((g.now - g.started) / DAY)} at ${o.site}${signedJob ? ` for ${CODE[job.archetype] ?? job.archetype}` : ' (job not signed)'}`);
      act(g, t);
      conversions(g, t);
      hire(g, t);
    }
    return;
  }
}

/**
 * v0.17 balance step: a widebody whose lease came through a letter of intent (delivering, nothing booked on it) takes
 * the best widebody job ($1M+) it can fly from a week after it is ready, tried on a copy first. Reads only the state.
 */
function wideJobAfterLoi(g: GameState, t: Tally): void {
  for (const ac of Object.values(g.fleet)) {
    if (typeOf(ac.typeId).body !== 'wide' || ac.status !== 'delivering' || !ac.induction) continue;
    if (Object.values(g.contracts).some((c) => c.aircraftIds.includes(ac.id))) continue;
    const ready = ac.delivery?.handover ?? ac.induction.ready;
    const jobs = Object.values(g.offers)
      .filter((x) => x.status === 'open' && x.estValue >= 1_000_000 && x.start > ready + 7 * DAY && x.start < ready + 90 * DAY && (x.requirements.body === 'wide' || x.requirements.minSeats > 220) &&
        ac.cabin.total >= x.requirements.minSeats && (!x.requirements.families?.length || x.requirements.families.includes(typeOf(ac.typeId).family)))
      .sort((a, b) => b.estValue - a.estValue || (a.id < b.id ? -1 : 1));
    for (const job of jobs) {
      const h = previewCopy(g);
      if (!acceptOffer(h, job.id, [ac.id], { paint: paintOn(job) }).ok) continue;
      if (!acceptOffer(g, job.id, [ac.id], { paint: paintOn(job) }).ok) continue;
      t.accepted++;
      const code = CODE[job.archetype] ?? job.archetype;
      t.types.set(code, (t.types.get(code) ?? 0) + 1);
      t.signed.push(`${typeOf(ac.typeId).short} lease signed, job ${code} day ${dayN(g)}`);
      act(g, t);
      break;
    }
  }
}

// ---------- v0.7 ----------

/** Ladder record diagnostic: per approval, the first day its record rows (clean record / technical reliability / no illegal duties) were all met, and days met. */
const REC = new Map<string, { first: number | null; ok: number; n: number }>();
const TDR: number[] = [];
function recDiag(g: GameState): void {
  const tr = techReliability(g, 90);
  if (tr.pct !== null && dayN(g) % 7 === 0) TDR.push(tr.pct);
  for (const id of ['etops120', 'widebody', 'etops180'] as ApprovalId[]) {
    const rows = approvalReqs(g, id).filter((r) => /Clean record|[Tt]echnical reliability|illegal/.test(r.label));
    if (!rows.length) continue;
    const r = REC.get(id) ?? { first: null, ok: 0, n: 0 };
    r.n++;
    if (rows.every((x) => x.ok)) { r.ok++; r.first ??= dayN(g); }
    REC.set(id, r);
  }
}

const dayN = (g: GameState) => Math.floor((g.now - g.started) / DAY);
const held = (g: GameState, id: ApprovalId) => g.company.approvals.includes(id) || g.company.pendingApprovals.some((p) => p.id === id);
const monthFixed = (g: GameState) => {
  const f = fixedCosts(g, monthKey(g.now));
  return f.rent + f.insurance + f.overhead;
};

function file(g: GameState, t: Tally, id: ApprovalId): void {
  if (applyApproval(g, id).ok) {
    t.filed.push(`${id} day ${dayN(g)}`);
    act(g, t);
  }
}

/**
 * The Ladder: ETOPS 120 from month 4 once over-water work is on offer; Widebody operations from day 120 off a $1.2M+ quarter (4 + 4 widebody pilots hired first when the
 * narrowbody fleet has none to spare); augmented crews once a widebody flies and a 13 h+ widebody job was seen;
 * ETOPS 180 / 240 when ready with $2M spare. Never ULR in a year.
 */
function ladderSteps(g: GameState, t: Tally): void {
  const cash = g.company.cash;
  const cost = (id: ApprovalId) => APPROVALS.find((a) => a.id === id)!.cost;
  // ETOPS 120 once the work asks for it: two open over-water jobs worth $300K+ on the board at once.
  const overWater = Object.values(g.offers).filter((o) => o.status === 'open' && o.estValue >= 300_000 && (o.requirements.etops > 0 || o.requirements.approvals.includes('etops120'))).length;
  // v0.10.2 the ETOPS maintenance programme first when it is all that stands in the way (filing may go on while it is set up).
  const mxOnly = (id: ApprovalId) => approvalReqs(g, id).filter((r) => !r.ok && !/^Cash /.test(r.label)).every((r) => r.label === 'ETOPS maintenance programme');
  const wantEtops = (id: ApprovalId, extra: number) => !held(g, id) && cash >= cost(id) + BAL.ladder.etopsMx.cost + extra && etopsMxState(g) === 'none' && mxOnly(id);
  if ((dayN(g) >= 90 && overWater >= 2 && wantEtops('etops120', 2_500_000)) || wantEtops('etops180', 2_000_000) || wantEtops('etops240', 2_000_000)) {
    if (setUpEtopsMx(g).ok) {
      t.filed.push(`etopsMx day ${dayN(g)}`);
      act(g, t);
    }
  }
  if (dayN(g) >= 90 && overWater >= 2 && !held(g, 'etops120') && !approvalBlocker(g, 'etops120') && cash >= cost('etops120') + 2_500_000) file(g, t, 'etops120');
  // Widebody operations once an old 767 / A330 lease is on the market (the family to crew for is known then).
  const wideLease = g.market.aircraft.some((o) => o.kind === 'dryLeaseIn' && o.expires > g.now + 3 * DAY && (o.typeId === 'a332' || o.typeId === 'b763'));
  // Off a good half-year (approval fees aside): the filing half of the fee ($300K; the rest at the grant) plus $1M and a
  // month of fixed costs in hand (the lessor's post-filing widebody wants one month's deposit, handed over near the grant).
  const q = g.finance.history.slice(-6).reduce((s, st) => s + statementTotals(st.lines).profit - (st.lines.approvals ?? 0), 0);
  // v0.8 (§8 widebody on 2–4 seeds): from day 150 without a lease on show (the market posts one after filing), off $450K.
  if (dayN(g) >= 120 && (wideLease || dayN(g) >= 150) && q >= 450_000 && !held(g, 'widebody') && cash >= cost('widebody') + 1_000_000 + monthFixed(g)) {
    // Pilots are hired only when they are all that's missing (never for an application the record still blocks).
    const otherwise = approvalReqs(g, 'widebody').every((r) => r.ok || / CPT \+ /.test(r.label));
    const fam = wideFamily(g);
    const r = ratedPilots(g, [fam], { booked: true });
    for (const role of ['CPT', 'FO'] as const) {
      const short = 4 - r[role];
      if (otherwise && short > 0 && hireSplit(g, { role, family: fam, base: g.company.homeBase, count: short }).ok) act(g, t);
    }
    if (!approvalBlocker(g, 'widebody')) file(g, t, 'widebody');
  }
  const wideTypes = [...new Set(Object.values(g.fleet).filter((a) => typeOf(a.typeId).body === 'wide' && a.status !== 'delivering').map((a) => a.typeId))];
  const wideHeld = wideTypes.length > 0;
  // v0.7.3 an open job a held widebody type would fly with 3 or 4 pilots (the roster's own reading of each chain, C7).
  const longJob = wideHeld && !held(g, 'augmented') && Object.values(g.offers).some((o) => o.status === 'open' && o.expires > g.now && o.estValue >= 300_000
    && wideTypes.some((tid) => {
      const prog = programmeOf(o, tid);
      return prog.ok && chainAugment(g, tid, prog.chains).aug > 0;
    }));
  if (wideHeld && longJob && !held(g, 'augmented') && !approvalBlocker(g, 'augmented') && cash >= cost('augmented') + 2_000_000) file(g, t, 'augmented');
  for (const id of ['etops180', 'etops240'] as ApprovalId[]) if (!held(g, id) && !approvalBlocker(g, id) && cash >= cost(id) + 2_000_000) file(g, t, id);
  // v0.8 Antarctica: blue-ice runway operations once a widebody and ETOPS 180 are held and an Antarctic job is on offer.
  const ice = Object.values(g.offers).some((o) => o.archetype === 'antarctic' && o.status === 'open');
  if (ice && wideHeld && g.company.approvals.includes('etops180') && !held(g, 'polar') && !approvalBlocker(g, 'polar') && cash >= cost('polar') + 2_000_000) file(g, t, 'polar');
}

/**
 * The widebody family we build crew for: the one with the most widebody pilots (rated or converting), else the
 * family of the cheaper open A330 / 767 lease (teasers included), else the 767.
 */
function wideFamily(g: GameState): RatingFamily {
  if (B744) return 'B747';
  const fams: RatingFamily[] = ['A330/340', 'B757/767'];
  const have = fams.map((f) => ({ f, n: ratedPilots(g, [f], { booked: true }) })).filter((x) => x.n.CPT + x.n.FO > 0).sort((a, b) => b.n.CPT + b.n.FO - (a.n.CPT + a.n.FO));
  if (have.length) return have[0].f;
  const wide = g.market.aircraft.filter((o) => o.kind === 'dryLeaseIn' && (o.typeId === 'a332' || o.typeId === 'b763')).sort((a, b) => a.rentPerMonth - b.rentPerMonth)[0];
  return wide ? typeOf(wide.typeId).family : 'B757/767';
}

/** Past 60 days: block hours per narrowbody against 10 BH a day. */
export function narrowUse60(g: GameState): number {
  const nb = Object.values(g.fleet).filter((a) => typeOf(a.typeId).body === 'narrow' && a.status !== 'delivering' && a.deliveredAt < g.now - 60 * DAY);
  if (!nb.length) return 0;
  const ids = new Set(nb.map((a) => a.id));
  let bh = 0;
  for (const f of Object.values(g.flights)) if (f.aircraftId && ids.has(f.aircraftId) && f.status === 'done' && (f.ata ?? f.sta) > g.now - 60 * DAY) bh += ((f.ata ?? f.sta) - (f.atd ?? f.std)) / 60;
  return bh / (nb.length * 60 * 10);
}

/** Next `days`: the share of narrowbody aircraft-time already committed (flights, checks, signed base work). */
function committed(g: GameState, days: number): number {
  const nb = Object.values(g.fleet).filter((a) => typeOf(a.typeId).body === 'narrow' && a.status !== 'delivering' && !a.returning);
  if (!nb.length) return 0;
  let idle = 0;
  for (const ac of nb) for (const gp of groundGaps(g, ac, g.now, g.now + days * DAY)) if (gp.to - gp.from >= DAY) idle += gp.to - gp.from;
  return 1 - idle / (nb.length * days * DAY);
}

/**
 * A third A320-family aircraft when the narrowbodies are well committed over the next 60 days; never new-build; one
 * at a time. Like a real ACMI operator it is timed for a season: never handed over in the summer (June–September) with
 * nothing booked, unless a 60-day+ base or tour series on offer starts within 21 days of its arrival; signed by day
 * 200 for the autumn, or in the winter for next summer (home between 1 February and 1 June).
 */
function narrowGrowth(g: GameState, t: Tally): void {
  // v0.17 the v0.17 market plans growth by request and letter of intent (scripts/bot/market.ts).
  if (BAL.v017.on) return;
  // From day 75 (the first two prove the business).
  if (dayN(g) < 75 || Object.values(g.fleet).some((a) => a.status === 'delivering')) return;
  if (Object.values(g.fleet).filter((a) => typeOf(a.typeId).body === 'narrow').length >= 3) return;
  // v0.17 balance step: the same growth need as the v0.17 planner (report only: narrowNeedToService on --market=v16).
  if (committed(g, 60) >= (dayN(g) >= 150 ? 0.6 : 0.75)) MARKET_TALLY.needAt ??= dayN(g);
  const o = g.market.aircraft.find((x) => x.kind === 'dryLeaseIn' && !x.newBuild && x.expires > g.now && typeOf(x.typeId).family === 'A320' && aircraftGate(g, x.typeId).ok);
  // 75% committed over the next 60 days; from day 150, 60% (the winter programme is being sold by then).
  if (!o || g.company.cash < o.deposit + 1_000_000 || committed(g, 60) < (dayN(g) >= 150 ? 0.6 : 0.75)) return;
  const homeBy = deliveryQuote(g, o.typeId, o.site ?? g.company.homeBase, g.now + o.leadDays * DAY).homeBy;
  const y = toDate(g.now).getUTCFullYear();
  const june = (yr: number) => fromUTC(yr, 6, 1);
  const nextSummer = homeBy >= fromUTC(y + 1, 2, 1) && homeBy <= june(y + 1);
  if (dayN(g) > 200 && !nextSummer) return;
  // The summer season is June–September (handed over in September it already counts as a summer aircraft).
  const summer = homeBy <= june(y) || g.now + o.leadDays * DAY >= fromUTC(y, 10, 1);
  const series = Object.values(g.offers).some((x) => x.status === 'open' && x.end - x.start >= 60 * DAY && x.start >= homeBy && x.start <= homeBy + 21 * DAY && (x.pattern.kind === 'base' || x.archetype === 'tourSeries') && !isWideJob(x.requirements));
  if (!summer && !series) return;
  const got = acquireAircraft(g, o.id);
  if (got.ok) {
    if (MARKET_TALLY.needAt !== null) MARKET_TALLY.growth.push({ needAt: MARKET_TALLY.needAt, offerId: o.id, signedAt: dayN(g), aircraftId: got.data!.aircraftId });
    MARKET_TALLY.needAt = null;
    t.narrowSigned++;
    t.signed.push(`${typeOf(o.typeId).short} day ${dayN(g)} at ${o.site}`);
    act(g, t);
  }
}

/** A delivery waiting at its site for rated pilots: two rated pilots hired (once: not while some are joining). */
function deliveryWaits(g: GameState, t: Tally): void {
  for (const ac of Object.values(g.fleet)) {
    if (deliveryStatus(g, ac.id)?.phase !== 'waiting') continue;
    const fam = typeOf(ac.typeId).family;
    if (Object.values(g.crew).some((c) => c.status === 'joining' && c.ratings.includes(fam) && (c.role === 'CPT' || c.role === 'FO'))) continue;
    for (const role of ['CPT', 'FO'] as const) if (hireCrew(g, { role, family: fam, base: g.company.homeBase, count: 1 }).ok) act(g, t);
    t.waitHires++;
  }
}

/** At most one refit per 180 days: a premium job worth $1.2M+ failing only on the cabin, the refit ending in time at < 40% of it. */
function refits(g: GameState, t: Tally): void {
  if (Object.values(g.maintenance).some((m) => m.kind === 'refit' && m.booked !== undefined && m.booked > g.now - 180 * DAY && m.status !== 'cancelled')) return;
  if ((g.stats.refits ?? 0) > 0 && Object.values(g.maintenance).every((m) => m.kind !== 'refit')) return;
  for (const o of Object.values(g.offers)) {
    if (o.status !== 'open' || o.estValue < 1_200_000 || o.start < g.now + 14 * DAY || (!o.requirements.layouts && !o.requirements.minPremium)) continue;
    if (o.created < g.now - DAY && (dayIndex(g.now) + hash(o.id)) % 3 !== 0) continue;
    for (const id of seatsFit(g, o)) {
      const ac = g.fleet[id];
      // Only a cabin that fails the job is worth a refit (else the layout check passes).
      if (cabinFits(cabinAt(g, ac, o.start).cabin, o.requirements)) continue;
      const rep = feasibility(g, o.id, ac.id, { quick: true });
      const no = rep.checks.filter((c) => c.level === 'no');
      if (no.length !== 1 || no[0].id !== 'layout') continue;
      const tip = refitTip(g, ac, o.requirements);
      const st = refitStations(g, ac.id)[0];
      if (!tip || !st) continue;
      // v0.7.3 with augmented crews held, a widebody keeps 4+ business seats (its crew rest) unless it has bunks.
      if (g.company.approvals.includes('augmented') && typeOf(ac.typeId).body === 'wide' && restOf(g, ac.id).fc?.cls !== 1 && (cabinOptions(ac.typeId).find((c) => c.label === tip.label)?.j ?? 0) < 4) continue;
      for (let d = 7; d < 60; d++) {
        const start = Math.ceil((g.now + d * DAY) / DAY) * DAY + 8 * 60;
        const q = refitQuote(g, ac.id, tip.label, st.code, start);
        if (!q.ok) continue;
        if (q.end + 2 * DAY > o.start || q.cost >= 0.4 * o.estValue) break;
        const booked = bookRefit(g, ac.id, tip.label, st.code, start);
        if (booked.ok) {
          // The job on the refitted aircraft itself (bestFit could pick another one, leaving the refit for nothing).
          const mine = feasibility(g, o.id, ac.id, { paint: paintOn(o) });
          // No job after all (another check fails with the new cabin): the refit is called off.
          if ((mine.level !== 'ok' && mine.level !== 'warn') || mine.estMargin <= 0 || !acceptOffer(g, o.id, [ac.id], { paint: paintOn(o) }).ok) {
            cancelCheck(g, booked.data!.maintId);
            return;
          }
          t.refits.push(`${ac.reg} → ${tip.label} day ${dayN(g)}`);
          act(g, t);
          {
            t.accepted++;
            act(g, t);
            // Back to the everyday cabin right after the job (the narrowbody work wants its seats).
            const was = typeOf(ac.typeId).cabins[0];
            const lastArr = Math.max(...Object.values(g.flights).filter((f) => f.contractId && g.contracts[f.contractId]?.offerId === o.id).map((f) => f.sta));
            if (was.label !== tip.label && Number.isFinite(lastArr)) {
              for (let k = 1; k < 20; k++) {
                const back = Math.ceil((lastArr + k * DAY) / DAY) * DAY + 8 * 60;
                if (bookRefit(g, ac.id, was.label, refitStations(g, ac.id)[0]?.code ?? st.code, back).ok) {
                  t.refits.push(`${ac.reg} → ${was.label} day ${dayN(g)}`);
                  break;
                }
              }
            }
          }
          return;
        }
      }
    }
  }
}

/** One policy pass after each clock step; the daily jobs run once per game day. */
/**
 * v0.7.1 Crew Control: for each short flight inside 36 h, the fixes in the §16 order until the flight is crewed
 * (availability read without previews; only the swap guard needs one). A pure function of the state.
 */
/** When crewControlPolicy last weighed the expensive fixes per flight (game time). */


/**
 * v0.9 speed: per game and flight, the fixes that found nothing at a crew revision. v0.9 round 3: only within the same
 * step (the same revision and minute): carried over to a later step it made the policy depend on its own history, and
 * a reloaded save (an empty memo) played on differently.
 */
const ccTried = new WeakMap<GameState, Map<string, { rev: number; at: number; failed: Set<CrewFix> }>>();

function crewControlPolicy(g: GameState, t: Tally): void {
  for (const x of shortFlights(g)) {
    if (x.hoursLeft > 36) continue;
    const f = g.flights[x.flightId];
    if (!f || f.status !== 'scheduled') continue;
    const rev = crewRev(g);
    const tried = ccTried.get(g) ?? ccTried.set(g, new Map()).get(g)!;
    let memo = tried.get(x.flightId);
    if (!memo || memo.rev !== rev || memo.at !== g.now) tried.set(x.flightId, (memo = { rev, at: g.now, failed: new Set() }));
    const failed = memo.failed;
    // v0.7.3 each stage reads only the fixes it weighs (the delay and jet searches try copies of the state).
    // v0.9 round 5 (speed): the delay search stops at the cap below when the jet is not weighed against the wait (the
    // engine tried, on copies, delays the policy then refused: 45 of 49 copies on seed 1).
    const view = (only: CrewFix[], previews = false, cap?: number) => crewControl(g, x.flightId, { previews, only, noCard: true, ...(cap !== undefined ? { maxDelayMin: cap } : {}) });
    const v = view(['autoFix', 'deadhead', 'callIn']);
    if (!v || v.stage === 'ok') continue;
    const sol = (w: NonNullable<typeof v>, id: CrewFix) => w.solutions.find((s) => s.id === id && s.available);
    const unit = v.unit.flightIds.map((id) => g.flights[id]).filter((y) => y && y.status === 'scheduled');
    const lateCapMin = unit.some((y) => y.contractId && g.contracts[y.contractId]?.pattern.kind === 'base') ? BAL.holdMax : 6 * 60;
    const apply = (s: CrewSolution | undefined): boolean => {
      if (!s || failed.has(s.id)) return false;
      const r = applyCrewFix(g, x.flightId, s.id, { confirmed: true });
      if (!r.ok) {
        failed.add(s.id);
        return false;
      }
      if (MSGS || process.env.PROBE) console.error(`${fmtDateTime(g.now)} CREW CONTROL ${f.no} ${s.id}: ${r.data!.changes.join(' / ')}`);
      act(g, t);
      t.crewFixes.set(s.id, (t.crewFixes.get(s.id) ?? 0) + 1);
      return r.data!.after === null;
    };
    // v0.8 speed: the roster's own re-run (a full re-roster on the live game, usually finding nobody: seed 3 tried
    // 140 times) on the first look and in the last 12 h only; the policy stays a pure function of the game. (v0.9
    // round 3 tried it at every look: seeds 2 and 5 had fewer red alarms, 1, 3 and 6 more, and runs took up to 2× as long.)
    const autoOk = x.hoursLeft > 30 || x.hoursLeft <= 12;
    if ((autoOk && apply(sol(v, 'autoFix'))) || apply(sol(v, 'deadhead')) || apply(sol(v, 'callIn'))) continue;
    if (g.flights[x.flightId]?.status !== 'scheduled') continue;
    const sw = view(['swap'], true);
    const full = sw && sol(sw, 'swap');
    if (full && (full.preview.after.level === 'ok' || full.preview.after.level === 'tight') && !full.preview.ripple.some((r) => r.tone === 'bad') && apply(full)) continue;
    // v0.8 speed: the delay and jet searches (copies of the state) only in the last 14 h (the roster's own fixes
    // often land before; 73 searches a year cost seed 5 five seconds).
    if (x.hoursLeft > 14) continue;
    // ... and never for an empty ferry: the schedule retimes it itself (seed 5 searched one MAD–LIS ferry 28 times).
    if (f.kind === 'ferry') continue;
    // v0.9 speed: a delay search that found nothing usable is not repeated for 12 h (the last 4 h always look).
    // v0.9 speed: the delay search every other step (12 h) until the last 4 h; v0.9 round 3: by the clock, not by when
    // it last found nothing (a pure function of the game: a reloaded save decides alike).
    const skipDelay = x.hoursLeft > 4 && Math.floor(g.now / STEP) % 2 === 1;
    // v0.9 fix (speed): the jet search (and the delay it is weighed against) only when a jet could be taken; else
    // discretion, then the delay, then a sub-charter, each read only when the one before it is not taken.
    const jetOk = x.hoursLeft <= 18 && v.unit.pax >= 100 && (g.stats.jets ?? 0) < 8;
    const only: CrewFix[] = jetOk ? (skipDelay ? ['jet', 'discretion'] : ['jet', 'delay', 'discretion']) : ['discretion'];
    // v0.9.1 speed: capped with the jet weighed too (a wait past the cap is refused below either way, and a jet that saves
    // 3 h on it is the same pick as on no wait at all).
    const first = view(only, false, lateCapMin);
    if (!first || first.stage === 'ok') continue;
    // A jet when it gets a crew there at least 3 h sooner than waiting for a ticket, with passengers at stake.
    const jet = sol(first, 'jet');
    let delay = sol(first, 'delay');
    const jetDep = jet ? (jet.newDeparture ?? f.std) : Infinity;
    const waitDep = delay ? (delay.newDeparture ?? f.std) : Infinity;
    // v0.8 at most $60K a jet (a widebody crew flown to Asia cost seed 3 $100K a time).
    if (jet && jet.cost <= 60_000 && jetDep + 180 <= waitDep && apply(jet)) continue;
    if (apply(sol(first, 'discretion'))) continue;
    // v0.23.1 --adjust: a later report time on the roster (crew/logLater.ts) when Crew Control offers it; never without the flag.
    if (ADJUST) {
      const lv = view(['logLater'], true);
      const ll = lv?.solutions.find((s) => s.id === 'logLater');
      if (ll?.available) adjustStats.offered++;
      else if (ll?.why) adjustStats.why.set(ll.why.replace(/\d+/g, 'N'), (adjustStats.why.get(ll.why.replace(/\d+/g, 'N')) ?? 0) + 1);
      if (ll?.available && apply(ll)) {
        adjustStats.applied++;
        continue;
      }
    }
    if (!jetOk && !skipDelay) {
      const dv = view(['delay'], false, lateCapMin);
      if (!dv || dv.stage === 'ok') continue;
      delay = sol(dv, 'delay');
    }
    // v0.8 the cap counts from the original time (seed 5 delayed one leg 11 times, half a day each).
    if (delay && (delay.newDeparture ?? f.std) - (f.schedStd ?? f.std) <= lateCapMin && apply(delay)) continue;
    if (g.flights[x.flightId]?.status !== 'scheduled') continue;
    const rest = view(['subcharter', 'cancel']);
    if (!rest || rest.stage === 'ok') continue;
    const sub = sol(rest, 'subcharter');
    if (sub && sub.cost < (sol(rest, 'cancel')?.cost ?? Infinity)) apply(sub);
  }
}

/**
 * v0.9 (§13) department heads: the mid candidate once unlocked when cash is at least $1M (else the junior); rules at
 * their defaults; ferry-home and positioning proposals under $60K accepted (a C-check slot proposal only opens the
 * check planner: checks() books the bot's own); nobody is ever fired.
 */
const headUnlocked = new Map<string, number>();
function heads(g: GameState, t: Tally): void {
  if (process.env.NOHEADS) return;
  for (const id of HEAD_IDS) {
    const h = g.heads?.[id];
    if (!h || h.unlockedAt === null) continue;
    if (!headUnlocked.has(id)) headUnlocked.set(id, Math.floor((h.unlockedAt - g.started) / DAY));
    if (process.env.SKIPHEAD?.split(',').includes(id)) continue;
    if (!h.hired && h.candidates?.length && hireHead(g, id, g.company.cash >= 1_000_000 ? 1 : 0).ok) act(g, t);
    for (const p of [...h.proposals]) {
      if ((p.kind === 'ferryHome' || p.kind === 'position') && p.cost < 60_000) {
        if (acceptProposal(g, id, p.id).ok) act(g, t);
      }
    }
  }
}

/** v0.11 audit findings: start each corrective action at once (Level 1 or overdue whatever the cash; the rest above $300K). */
function auditTasks(g: GameState): void {
  for (const f of openFindings(g)) {
    if (f.started) continue;
    if (f.level === 1 || f.overdue || g.now > f.due - 14 * 1440 || g.company.cash > f.task.cost + 300_000) startAuditTask(g, f.id);
  }
}

/**
 * v0.27 idle crew by week (F1): the share of crew at work (on the books 28 days or more) who flew under 15 h in 28 days,
 * and the weeks Planning advised a hire (a card short, the round-up primary) while a quarter or more of that family's crew
 * at work sat idle. Read only.
 */
const idleWeeks: { day: number; share: number; hireIdle: boolean }[] = [];
function sampleIdle(g: GameState): void {
  const d = dayIndex(g.now);
  if (d % 7 !== 0 || idleWeeks.some((x) => x.day === d)) return;
  const u = crewUtilisation(g);
  const at = u.people.filter((p) => !p.away && g.now - (g.crew[p.id]?.hired ?? g.now) >= 28 * DAY);
  const share = at.length ? at.filter((p) => p.idle).length / at.length : 0;
  let hireIdle = false;
  for (const p of crewPlan(g)) {
    if (roundTargets(p).complete === null || planHoldLine(g, p, u)) continue;
    const xs = at.filter((x) => x.family === p.family);
    if (xs.length && xs.filter((x) => x.idle).length / xs.length >= 0.25) hireIdle = true;
  }
  idleWeeks.push({ day: d, share, hireIdle });
}
function idleLine(): string {
  if (!idleWeeks.length) return 'idle crew: no samples';
  const xs = idleWeeks.slice(4);
  const avg = xs.reduce((s, x) => s + x.share, 0) / Math.max(1, xs.length);
  let run = 0;
  let longest = 0;
  for (const x of xs) longest = Math.max(longest, (run = x.share > 0.25 ? run + 1 : 0));
  return `idle crew (weekly, after week 4): avg ${(100 * avg).toFixed(0)}%, max ${(100 * Math.max(0, ...xs.map((x) => x.share))).toFixed(0)}%, weeks >25% ${xs.filter((x) => x.share > 0.25).length}/${xs.length} (longest ${longest}); hire advised with ≥25% of the family idle: ${xs.filter((x) => x.hireIdle).length} weeks`;
}

function policy(g: GameState, t: Tally, urgent: boolean, newDay: boolean): void {
  if (newDay) sampleIdle(g);
  decide(g, t);
  if (!process.env.NOCC) crewControlPolicy(g, t);
  if (newDay) {
    auditTasks(g);
    heads(g, t);
    // v0.16 the bank and the sales desk (scripts/bot/finance.ts, scripts/bot/sales.ts).
    if (botFinance(g)) act(g, t);
    if (botSales(g)) act(g, t);
    // v0.17 fleet planning on the aircraft market (step 0: never acts).
    if (botMarket(g, { greedy: GREEDY, newfam: NEWFAM, ...(PLAYER ? { maxNarrow: 6, growAt: 0.35 } : {}) })) act(g, t);
    // v0.16 the prestige ladder (scripts/bot/ladder.ts): IOSA filed when allowed.
    if (botLadder(g)) act(g, t);
    // v0.16 the far routes offered and signed (scripts/bot/clients.ts; a tally only, no action).
    botFarRouteTally(g);
    // v0.19 --routes: scheduled routes on idle widebodies (scripts/bot/network.ts).
    if (ROUTES && botNetwork(g)) act(g, t);
    policies(g, t);
    if (PLAYER) {
      playerClasses(g, t);
      playerHire(g, t);
    } else {
      rehire(g, t);
      extraCrew(g, t);
      conversions(g, t);
      hire(g, t);
    }
    if (FORECAST_HIRE) forecastHire(g, t);
    checks(g, t);
    // v0.7.3 the rest cards (widebodies held with augmented crews only: the cards read every duty's rest plan).
    const cards = g.company.approvals.includes('augmented') && Object.values(g.fleet).some((a) => typeOf(a.typeId).body === 'wide') ? restCards(g) : [];
    restRefits(g, t, cards);
    restTooShort(g, t, cards);
    earlyReturns(g, t);
    if (!NOSIGN) sales(g, t);
    ladderSteps(g, t);
    recDiag(g);
    if (!NOSIGN) {
      fleet(g, t);
      narrowGrowth(g, t);
    }
    deliveryWaits(g, t);
    if (!NOSIGN) {
      refits(g, t);
      dryLeases(g, t);
      // v0.14 Commercial: bid on the season's tenders, a fair now and then.
      tenderBids(g, t);
      salesTrips(g, t);
    }
  }
  if ((newDay || urgent) && !NOSIGN) (PLAYER ? playerOffers : offers)(g, t);
}

/**
 * v0.14 tenders: a bid on each open RFP the bot can fly: a tail that fits and is in no other bid over the window
 * (younger first, the client's family first), the client's MGH, 1–6 % under the market rate (more under as a
 * Newcomer), their cabin crew when they like it.
 */
function tenderBids(g: GameState, t: Tally): void {
  // v0.14 a won tender the bid tail can no longer take (busy since, or gone): signed on another aircraft within the
  // week, as a player would (the same pick as any offer; the winning terms kept).
  for (const tn of com(g).tenders) {
    if (tn.status !== 'won' || !tn.result?.offerId || tn.result.contractId) continue;
    const o = g.offers[tn.result.offerId];
    if (!o || o.status !== 'open' || o.expires <= g.now) continue;
    const best = bestFit(g, o);
    if (!best) continue;
    hireFor(g, t, best);
    if (acceptOffer(g, o.id, [best.aircraftId], { priced: true }).ok) {
      tenderResigned++;
      t.accepted++;
      act(g, t);
    }
  }
  for (const tn of com(g).tenders) {
    if (tn.status !== 'open' || tn.bid || g.now > tn.deadline - DAY) continue;
    const q = bidQuote(g, tn.id);
    if (!q) continue;
    const ac = q.aircraft.filter((a) => a.level !== 'no' && a.otherBids === 0).sort((a, b) => Number(b.family === tn.family) - Number(a.family === tn.family) || a.age - b.age)[0];
    if (!ac) continue;
    const cut = (g.company.standing ?? 0) === 0 ? 0.06 : 0.01 + (hash(tn.id) % 5) / 100;
    const res = placeBid(g, tn.id, { rate: Math.round((q.budget * (1 - cut)) / 10) * 10, mgh: q.mgh, aircraftId: ac.id, crew: tn.mixedPref ? 'mixed' : 'ours', start: q.start, end: q.end });
    if (res.ok) act(g, t);
  }
}

/** v0.14 won tenders signed on another aircraft than the one bid (tenderBids). */
let tenderResigned = 0;
/** v0.14 the open offers of won tenders (signed by tenderBids, never countered by offers()). */
const wonTenderOffers = (g: GameState) => new Set(com(g).tenders.map((x) => x.result?.offerId).filter((x): x is string => !!x));

/**
 * v0.14 sales trips: you to a fair about every 80 days when cash allows (the next one reachable within 45 days), in
 * the home region or the one other region the bot breaks into (by seed: the Middle East, North Africa, West Africa,
 * Latin America or North America; Routes World counts for both).
 */
const OTHER_REGION = (['me', 'naf', 'waf', 'lat', 'nam'] as const)[(seed - 1) % 5];
function salesTrips(g: GameState, t: Tally): void {
  // v0.14 the last booking read from the game (was a module variable: --det's second run and a loaded save played on
  // differently, the policy no longer a function of the state).
  const lastTrip = Math.max(-Infinity, ...com(g).trips.map((x) => x.booked));
  if (g.now - lastTrip < 80 * DAY || g.company.cash < 1_500_000 || travellers(g)[0].tripId) return;
  const home = homeMarket(g);
  for (const f of fairsAhead(g)) {
    if (f.tripId || f.start - g.now > 45 * DAY || f.start - g.now < 4 * DAY) continue;
    if (f.market !== 'world' && f.market !== home && f.market !== OTHER_REGION) continue;
    if (bookTrip(g, 'ceo', { fairId: f.id }).ok) {
      act(g, t);
      return;
    }
  }
}

/** Crew-planning round: when the player was first told a leg was short of crew (any notice on it or its trip). */
const firstTold = new Map<string, number>();
const toldLeads: number[] = [];
/** ... the reds whose notice does not open with a late change (a sickness, a short-notice leg, a delay). */
const toldPlan: number[] = [];
let headsUps = 0;
function told(g: GameState, flightId: string, t = g.now): void {
  const f = g.flights[flightId];
  const d = f?.dutyId ? g.duties[f.dutyId] : undefined;
  const p = d ? g.pairings[d.pairingId] : undefined;
  const ids = p ? p.dutyIds.flatMap((id) => g.duties[id]?.flightIds ?? []) : [flightId];
  for (const id of [flightId, ...ids]) if (!firstTold.has(id)) firstTold.set(id, t);
}

/**
 * Crew-planning round (--nosign): no new contracts, aircraft or leases: with --from=<save>, an A/B of the crew planner
 * on one book of work (the bot otherwise signs different work as soon as two runs differ by a dollar).
 */
const NOSIGN = process.argv.includes('--nosign');

/** Advances to `end` on a fixed 6-hour grid from the start (a save at a grid point plays on identically). */
function play(g: GameState, t: Tally, end: number, onStep?: () => void): void {
  // v0.25 r3 balance: a new company's first policy round runs at the start (a player reads the opening offers on day 0;
  // the bot used to wait for the first midnight, and the AOG cover opener of the day was gone by then).
  let day = g.now === g.started ? -1 : dayIndex(g.now);
  while (g.now < end && !g.gameOver) {
    const grid = g.started + (Math.floor((g.now - g.started) / STEP) + 1) * STEP;
    // Debugging (STOPAT=<minute>,<file>): the save one minute before that instant, then exit.
    // (Player bot round: through the pauses as the run takes them, each with its policy step, so the save is the run's.)
    const stopAt = process.env.STOPAT?.split(',');
    const trips0 = safetyTrips.length;
    const r = advanceTo(g, Math.min(end, grid, stopAt && g.now < +stopAt[0] - 1 ? +stopAt[0] - 1 : Infinity));
    if (stopAt && g.now >= +stopAt[0] - 1) {
      writeFileSync(stopAt[1], serialize(g));
      process.exit(0);
    }
    // Debugging (TRIPINFO=1): the legs of the aircraft a safety-net trip names, when it trips.
    if (process.env.TRIPINFO && safetyTrips.length > trips0) {
      for (const x of safetyTrips.slice(trips0)) {
        const id = /\(\S+ (\S+)\)/.exec(x)?.[1] ?? '';
        const f0 = g.flights[id];
        const ac = f0?.aircraftId ? g.fleet[f0.aircraftId] : undefined;
        console.error(`TRIP ${x} → ${f0 ? `${f0.no} ${f0.kind} ${f0.from}-${f0.to} std ${fmtDateTime(f0.std)}+${f0.delay} ${f0.status} ${f0.delayReason ?? ''} crewHeld ${f0.crewHeld ?? ''} tries ${f0.crewTries ?? ''}` : 'gone'} ac ${ac?.reg} ${ac?.status} at ${ac?.at} flight ${ac?.flightId} maint ${ac?.maintId ? JSON.stringify(g.maintenance[ac.maintId]) : '-'}`);
        if (ac) for (const f of Object.values(g.flights).filter((y) => y.aircraftId === ac.id && (y.status === 'scheduled' || y.status === 'enroute')).sort((a, b) => a.std - b.std).slice(0, 8)) console.error(`   ${f.id} ${f.no} ${f.kind} ${f.from}-${f.to} ${fmtDateTime(f.std)}+${f.delay} ${f.status} ${f.delayReason ?? ''} duty ${f.dutyId ?? '-'} purpose ${f.purpose ?? ''}`);
      }
    }
    const newDay = dayIndex(g.now) !== day;
    day = dayIndex(g.now);
    policy(g, t, r.pause === 'urgentOffer', newDay);
    // Like the UI's store.act: runtime-only change marks are applied now, so a save here plays on identically.
    settle(g);
    watchTours(g);
    watchSplitTickets(g);
    watchFarTravel(g);
    onStep?.();
  }
}

/**
 * v0.27 crew of one trip or tour set flying home on the same departure on separate bookings (a set member added later
 * bought their own ticket): each departure counted once. Read only.
 */
const splitTickets = new Map<string, string>();
function watchSplitTickets(g: GameState): void {
  const by = new Map<string, Flight[]>();
  for (const f of deadheadFlights(g)) {
    if (f.status !== 'scheduled' || f.charter || !f.crewIds.length) continue;
    const k = `${f.from}|${f.to}|${f.std}`;
    by.set(k, [...(by.get(k) ?? []), f]);
  }
  const ix = crewIx(g);
  for (const [k, fs] of by) {
    if (fs.length < 2 || splitTickets.has(k)) continue;
    const owner = (f: Flight) => { const d = g.duties[ix.ticketDuty.get(f.id) ?? '']; const p = d ? g.pairings[d.pairingId] : undefined; return p ? (p.tour && p.deploymentId ? `${p.deploymentId}:${p.tour.set}` : p.id) : '?'; };
    const os = fs.map(owner);
    const dup = os.find((o, i) => o !== '?' && os.indexOf(o) !== i);
    if (dup && process.env.DBG_SPLIT && !splitTickets.has(k)) {
      console.error(`SPLIT at ${fmtDateTime(g.now)} ${k}`);
      for (const f of fs) {
        const d = g.duties[ix.ticketDuty.get(f.id) ?? ''];
        const p = d ? g.pairings[d.pairingId] : undefined;
        console.error(`  ${f.id} crew ${f.crewIds.join(',')} duty ${d?.id} pairing ${p?.id} ${p?.status} tour ${JSON.stringify(p?.tour)} dep ${p?.deploymentId} lastDuty ${p ? p.dutyIds[p.dutyIds.length - 1] : ''} slots ${p?.slots.map((x) => `${x.role}:${x.crewId}${x.guest ? 'G' : ''}`).join(' ')} why ${f.why}`);
      }
    }
    if (dup) splitTickets.set(k, `${fmtDateTime(fs[0].std)} ${k.split('|').slice(0, 2).join('-')} ${fs.map((f) => `${f.id}(${f.crewIds.length}${f.why ? ` ${f.why}` : ''})`).join(' + ')} [${dup}]`);
  }
}

/**
 * v0.27.4 crew travel to and from far bases (deployments 4+ time zones or 6 h+ from home): each airline departure once,
 * as it leaves, with the crew on it (every booking on it). The player: "in real ACMI everyone goes in bulk". Read only.
 */
const farTravel = new Map<string, number>();
function watchFarTravel(g: GameState): void {
  const bases = new Set(Object.values(g.deployments).filter((d) => d.end > g.now - DAY && dhBlock(g.company.homeBase, d.base) >= 6 * 60).map((d) => d.base));
  for (const f of deadheadFlights(g)) {
    if (f.charter || f.std > g.now || f.std < g.now - 3 * 60 || !f.crewIds.length || (!bases.has(f.from) && !bases.has(f.to))) continue;
    const k = `${f.from}|${f.to}|${f.std}`;
    if (!farTravel.has(`${k}|${f.id}`)) {
      farWhy.set(`${k}|${f.id}`, farReason(g, f));
      if (process.env.FAR_DETAIL) {
        const near = deadheadFlights(g).filter((o) => o.id !== f.id && o.crewIds.length && Math.abs(o.std - f.std) < 2 * DAY && ((o.from === f.from && o.to === f.to) || (o.to === f.to && o.from !== f.from) || (o.from === f.from && o.to !== f.to)));
        farDetail.set(`${k}|${f.id}`, `${fmtDateTime(f.std)} ${f.from}-${f.to} ${f.no} [${f.crewIds.map((c) => g.crew[c]?.role ?? '?').join(',')}] ${f.why ?? '-'} | near: ${near.map((o) => `${fmtDateTime(o.std)} ${o.from}-${o.to} x${o.crewIds.length}`).join('; ') || 'none'}`);
      }
    }
    farTravel.set(`${k}|${f.id}`, f.crewIds.length);
  }
}
/** Why a far-base ticket was bought: the ticket's own reason, else where its duty sits in the pairing (tour change out or home, mid-tour, a trip). */
const farWhy = new Map<string, string>();
const farDetail = new Map<string, string>();
function farReason(g: GameState, f: Flight): string {
  if (f.why) return f.why.split(/[ :]/)[0];
  const d = g.duties[crewIx(g).ticketDuty.get(f.id) ?? ''];
  const p = d ? g.pairings[d.pairingId] : undefined;
  if (!p) return 'noDuty';
  if (!p.tour) return 'trip';
  const first = p.dutyIds[0] === d!.id;
  const last = p.dutyIds[p.dutyIds.length - 1] === d!.id;
  return first && last ? 'tour1' : first ? 'tourOut' : last ? 'tourHome' : 'tourMid';
}
function farTravelLine(): string {
  const dep = new Map<string, number>();
  for (const [k, n] of farTravel) {
    const d = k.split('|').slice(0, 3).join('|');
    dep.set(d, (dep.get(d) ?? 0) + n);
  }
  const ns = [...dep.values()];
  const seats = ns.reduce((a, b) => a + b, 0);
  const lone = new Map<string, number>();
  for (const [k, n] of farTravel) { const d = k.split('|').slice(0, 3).join('|'); if (dep.get(d) === 1 && n === 1) { const w = farWhy.get(k) ?? '?'; lone.set(w, (lone.get(w) ?? 0) + 1); } }
  if (process.env.FAR_DETAIL) for (const [k, n] of farTravel) { const d = k.split('|').slice(0, 3).join('|'); if (dep.get(d) === 1 && n === 1) console.log('LONE ' + (farDetail.get(k) ?? k)); }
  const loneTxt = [...lone].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w} ${n}`).join(', ');
  return `far-base crew travel: ${dep.size} departures, ${farTravel.size} bookings, ${seats} crew; alone ${ns.filter((n) => n === 1).length}, 2-4 ${ns.filter((n) => n >= 2 && n <= 4).length}, 5+ ${ns.filter((n) => n >= 5).length} (crew in groups of 5+: ${Math.round((100 * ns.filter((n) => n >= 5).reduce((a, b) => a + b, 0)) / Math.max(1, seats))}%) · alone by reason: ${loneTxt || 'none'}`;
}

/** v0.12.1 world tours seen: offered, signed, and the crew on each of their legs as flown (flights are pruned after a week). */
const tours = { offered: new Map<string, string>(), legs: new Map<string, { no: string; crew: string[]; late: number }>() };
/** $K (k$ is declared further down: a top-level const not yet initialised while the game plays). */
const kUsd = (v: number) => `${(v / 1000).toFixed(0)}k`;
function watchTours(g: GameState): void {
  for (const o of Object.values(g.offers)) if (o.archetype === 'worldTour' && !tours.offered.has(o.id)) tours.offered.set(o.id, `${fmtDateTime(o.created)} ${o.title} (${g.clients[o.clientId]?.name}) ${kUsd(o.estValue)}`);
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'done' || f.kind !== 'revenue' || tours.legs.has(f.id) || !f.contractId || g.contracts[f.contractId]?.archetype !== 'worldTour') continue;
    tours.legs.set(f.id, { no: `${f.contractId} ${f.no} ${f.from}-${f.to}`, crew: [...f.crewIds].sort(), late: Math.max(0, (f.atd ?? f.std) - (f.schedStd ?? f.std)) });
  }
}

/** The tours' read-out: each offer, each signed tour's legs flown, its crew (distinct people over the legs) and status. */
function tourReport(g: GameState): void {
  if (!tours.offered.size) return console.log('  world tours: none offered');
  console.log(`  world tours: ${tours.offered.size} offered`);
  for (const [id, line] of tours.offered) {
    const k = Object.values(g.contracts).find((c) => c.offerId === id);
    const legs = [...tours.legs.values()].filter((l) => k && l.no.startsWith(`${k.id} `));
    const crew = new Set(legs.flatMap((l) => l.crew));
    const first = legs[0]?.crew.length ?? 0;
    console.log(`    ${line}: ${k ? `signed, ${k.status}, ${legs.length} legs flown (${k.legsOnTime ?? 0} on time), ${first} crew on the first leg, ${crew.size} people over the tour, earned ${kUsd(k.accrued ?? 0)} of ${kUsd(k.product.kind === 'charter' ? k.product.price : 0)}` : `not signed (${g.offers[id]?.status ?? 'gone'})`}`);
  }
}

// ---------- checks ----------

/** Paths of non-finite numbers anywhere in the state (NaN, ±Infinity). */
function badNumbers(o: unknown, path = 'g', out: string[] = []): string[] {
  if (out.length > 5) return out;
  if (typeof o === 'number') {
    if (!Number.isFinite(o)) out.push(`${path}=${o}`);
  } else if (Array.isArray(o)) o.forEach((v, i) => badNumbers(v, `${path}[${i}]`, out));
  else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) badNumbers(v, `${path}.${k}`, out);
  return out;
}

const stateJson = (g: GameState) => JSON.stringify((JSON.parse(serialize(g)) as { state: unknown }).state);

if (DET) {
  const wall = performance.now();
  const runTo = (d: number) => {
    const g = newGame();
    play(g, newTally(), g.started + d * DAY);
    return g;
  };
  const END = 365;
  const a = stateJson(runTo(END));
  const b = stateJson(runTo(END));
  const h = runTo(90);
  const g2 = deserialize(serialize(h));
  play(g2, newTally(), g2.started + END * DAY);
  const c = stateJson(g2);
  // Off the 6-hour grid, between policy steps (a player saving at any minute). Round 4: through play(), so an
  // auto-pause inside those 137 min (an AOG) gets its policy step as in the main run (advanceTo returns early on it).
  const h2 = runTo(200);
  play(h2, newTally(), h2.started + 200 * DAY + 137);
  const g3 = deserialize(serialize(h2));
  play(g3, newTally(), g3.started + END * DAY);
  const d3 = stateJson(g3);
  const diff = (x: string, y: string) => {
    let i = 0;
    while (i < x.length && x[i] === y[i]) i++;
    return x === y ? 'identical' : `differ at char ${i}: …${x.slice(Math.max(0, i - 120), i + 60)}… vs …${y.slice(Math.max(0, i - 120), i + 60)}…`;
  };
  console.log(`BLOCK HOURS determinism, seed ${seed} (${((performance.now() - wall) / 1000).toFixed(1)} s)`);
  console.log(`  two runs to day ${END}:            ${diff(a, b)} (${(a.length / 1024).toFixed(0)} KB JSON)`);
  console.log(`  save/load at day 90 → day ${END}:   ${diff(a, c)}`);
  console.log(`  save/load at day 200 + 2h17 → ${END}: ${diff(a, d3)}`);
  process.exit(a === b && a === c && a === d3 ? 0 : 1);
}

// ---------- the year ----------

interface Month {
  legs: number;
  cancelled: number;
  sub: number;
  crewBH: number;
  msgs: number;
  aogs: number;
  illegal: number;
}
const months = new Map<MonthKey, Month>();
const mon = (k: MonthKey): Month => {
  let m = months.get(k);
  if (!m) months.set(k, (m = { legs: 0, cancelled: 0, sub: 0, crewBH: 0, msgs: 0, aogs: 0, illegal: 0 }));
  return m;
};

const wall = performance.now();
/** --from=<save.json>: play on from a saved game (debugging a run from its --dump; the targets cover the rest only). */
const FROM = process.argv.find((a) => a.startsWith('--from='))?.slice(7);
const g = FROM ? deserialize(readFileSync(FROM, 'utf8')) : newGame();
/** v0.9 round 3 (--whyheld): every rated crew member for a missing seat, by root cause. */
function census(g: GameState, flightId: string): string {
  const f = g.flights[flightId];
  const d = f?.dutyId ? g.duties[f.dutyId] : undefined;
  if (!f || !d) return '   census: no duty';
  const cs = flightCrewStatus(g, f.id, { live: false });
  const roles = [...new Set(cs.missing)];
  if (!roles.length) return `   census: ${cs.level} (no seat missing)`;
  const out: string[] = [];
  for (const role of roles) {
    const by = new Map<string, string[]>();
    for (const c of dutyCandidates(g, d.id, role)) {
      if (c.onPairing) continue;
      const cm = g.crew[c.crewId];
      const off = isOff(g, c.crewId, d.report) ? 'OFF' : '';
      const k = c.level === 'illegal' ? `${c.reason?.code ?? c.codes.join('+')}${c.codes.includes('daysOff') ? '/daysOff' : ''}` : c.standby ? `SBY-${c.standby.kind}` : c.dayOff ? 'legal-dayOff' : `legal`;
      by.set(k, [...(by.get(k) ?? []), `${cm.last}@${c.loc}${off}${c.role !== role ? '(' + c.role + ')' : ''}`]);
    }
    out.push(`   census ${role} @${f.from}: ${[...by].map(([k, v]) => `${k} ${v.length} [${v.slice(0, 5).join(' ')}]`).join(' | ')}`);
  }
  return out.join('\n');
}
const alertSeen = new Map<string, string>();
/** --whyheld: per family|role|base, the share of the group off each day (histogram of the worst days). */
const offShare = new Map<string, number[]>();
let offDay = -1;
function noteOffShare(g: GameState): void {
  const k = Math.floor(g.now / DAY);
  if (k === offDay) return;
  offDay = k;
  const n = new Map<string, [number, number]>();
  for (const c of Object.values(g.crew)) {
    if (c.status === 'joining' || c.notice) continue;
    for (const f of c.ratings) {
      const key = `${f}|${c.role}`;
      const x = n.get(key) ?? [0, 0];
      x[1]++;
      if (isOff(g, c.id, g.now + 12 * 60)) x[0]++;
      n.set(key, x);
    }
  }
  for (const [key, [off, all]] of n) offShare.set(key, [...(offShare.get(key) ?? []), all ? off / all : 0]);
  // Morning bank at home base (05:00–10:00 local, our duties' first departures) per family: how often airport standby could apply.
  const home = g.company.homeBase;
  const k0 = dayIndexAt(home, g.now);
  const bank = new Map<string, number>();
  for (const d of Object.values(g.duties)) {
    const f = g.flights[d.flightIds[0]];
    if (!f || f.from !== home || !f.aircraftId || dayIndexAt(home, f.std) !== k0) continue;
    const loc = (f.std + offsetAt(home, f.std)) % DAY;
    if (loc < 5 * 60 || loc >= 10 * 60) continue;
    const fam = typeOf(g.fleet[f.aircraftId]?.typeId ?? 'a320ceo').family;
    bank.set(fam, (bank.get(fam) ?? 0) + 1);
  }
  for (const n of bank.values()) bankHist.set(n, (bankHist.get(n) ?? 0) + 1);
  // Round 4: the station-wide wave (every family, 05:00–12:00) at base today from the flights, and the same wave as the
  // planner sees it 13 days ahead from the duties then built (airport standby is placed when the day enters the roster).
  let today = 0;
  let ahead = 0;
  const k13 = k0 + 13;
  for (const f of Object.values(g.flights)) {
    if (f.from !== home || !f.aircraftId || f.kind === 'deadhead' || f.status === 'cancelled') continue;
    const loc = (f.std + offsetAt(home, f.std)) % DAY;
    if (loc < 5 * 60 || loc >= 12 * 60) continue;
    const kd = dayIndexAt(home, f.std);
    if (kd === k0) today++;
    else if (kd === k13 && f.dutyId && g.duties[f.dutyId]?.flightIds[0] === f.id) ahead++;
  }
  waveHist.set(today, (waveHist.get(today) ?? 0) + 1);
  waveAhead.set(ahead, (waveAhead.get(ahead) ?? 0) + 1);
}
const bankHist = new Map<number, number>();
const waveHist = new Map<number, number>();
const waveAhead = new Map<number, number>();
if (WHYHELD) {
  setHeldHook((g, f, phase) => {
    const card = crewShortCard(g, f.id);
    const d = f.dutyId ? g.duties[f.dutyId] : undefined;
    const ac = f.aircraftId ? g.fleet[f.aircraftId] : undefined;
    console.error(`${fmtDateTime(g.now)} WHYHELD ${phase} ${f.no} ${f.from}–${f.to} std ${fmtDateTime(f.std)} delay ${f.delay} ${ac?.reg ?? '-'} alert ${f.crewAlert ?? '-'} duty ${d?.id ?? '-'} report ${d ? fmtDateTime(d.report) : '-'} day ${Math.floor((g.now - g.started) / DAY)}`);
    if (card && phase !== 'fixed') {
      console.error(`   why: ${card.why}`);
      for (const x of card.details.slice(0, 10)) console.error(`   · ${x}`);
      console.error(census(g, f.id));
    }
  });
}
/**
 * v0.9 round 5 (--seatlog): the history behind a red shortage: every required seat that goes from crewed to empty (a
 * release: who, which duty, how far ahead, the seat's mark) and every new trip or tour born with an empty required
 * seat, to stderr; a histogram at the end of how far ahead seats emptied.
 */
const SEATLOG = process.argv.includes('--seatlog');
const seatWas = new Map<string, (string | null)[]>();
const seatHist = new Map<string, number>();
function seatLog(g: GameState): void {
  const open = new Set<string>();
  for (const p of Object.values(g.pairings)) {
    if (p.status === 'done' || p.status === 'broken' || p.end < g.now) continue;
    open.add(p.id);
    const now = p.slots.map((s) => (s.above ? 'x' : s.crewId));
    const was = seatWas.get(p.id);
    const first = p.dutyIds.map((id) => g.duties[id]).filter((d) => d && !d.done).sort((a, b) => a.report - b.report)[0];
    const ahead = first ? ((first.report - g.now) / DAY).toFixed(1) : '-';
    const st = first ? g.flights[first.flightIds[0]]?.from ?? first.restAt : '-';
    const loc = first ? fmtDateTime(first.report) : '-';
    if (!was) {
      const empty = p.slots.filter((s) => !s.above && !s.crewId).map((s) => s.role);
      if (empty.length && first) {
        console.error(`${fmtDateTime(g.now)} SEAT new-empty ${p.id}${p.tour ? ` tour set ${p.tour.set}` : ''} at ${st} report ${loc} (${ahead} d) duties ${p.dutyIds.length} empty ${empty.join('+')} legality ${p.legality}`);
        seatHist.set(`new ${Math.min(14, Math.floor(+ahead))}d`, (seatHist.get(`new ${Math.min(14, Math.floor(+ahead))}d`) ?? 0) + 1);
      }
    } else {
      for (let i = 0; i < now.length; i++) {
        if (now[i] === 'x' || now[i] || !was[i] || was[i] === 'x') continue;
        const s = p.slots[i];
        const c = g.crew[was[i]!];
        console.error(`${fmtDateTime(g.now)} SEAT released ${p.id}${p.tour ? ` tour set ${p.tour.set}` : ''} at ${st} report ${loc} (${ahead} d) ${s.role} ${c ? `${c.last} ${c.status}${c.blocks?.some((b) => b.from <= g.now && b.to > g.now) ? ' blocked' : ''}` : was[i]} ooh ${s.ooh ? `${s.ooh.limit} ${s.ooh.over}` : '-'} legality ${p.legality} duties ${p.dutyIds.length}`);
        seatHist.set(`rel ${Math.min(14, Math.floor(+ahead))}d${s.ooh ? ' ' + s.ooh.limit : ''}`, (seatHist.get(`rel ${Math.min(14, Math.floor(+ahead))}d${s.ooh ? ' ' + s.ooh.limit : ''}`) ?? 0) + 1);
      }
    }
    seatWas.set(p.id, now);
  }
  for (const id of [...seatWas.keys()]) if (!open.has(id)) seatWas.delete(id);
  // Contracts signed since the last step: archetype, pattern, lead to the first leg (a short-lead job is crewed from nothing).
  for (const k of Object.values(g.contracts)) {
    if (seatContracts.has(k.id)) continue;
    seatContracts.add(k.id);
    if (k.signed < g.now - STEP) continue;
    console.error(`${fmtDateTime(g.now)} SEAT contract ${k.id} ${k.archetype} ${k.pattern.kind}${k.pattern.kind === 'base' ? ' ' + k.pattern.base : ''} start ${fmtDateTime(k.start)} (${((k.start - g.now) / DAY).toFixed(1)} d) end ${fmtDay(k.end)} aircraft ${k.aircraftIds.map((id) => g.fleet[id]?.reg ?? id).join('+')}`);
  }
  // Crew found illegal on a duty within 3 days (the guard takes them off 2 h before report): the issue, once.
  for (const d of Object.values(g.duties)) {
    if (d.done || d.report < g.now || d.report > g.now + 3 * DAY) continue;
    for (const x of crewIssuesFor(g, d)) {
      const key = `${x.crewId}:${d.id}:${x.issue.code}`;
      if (seatIssues.has(key)) continue;
      seatIssues.add(key);
      const c = g.crew[x.crewId];
      console.error(`${fmtDateTime(g.now)} SEAT illegal ${d.pairingId} duty ${d.id} at ${g.flights[d.flightIds[0]]?.from ?? d.restAt} report ${fmtDateTime(d.report)} (${((d.report - g.now) / DAY).toFixed(1)} d) ${c?.role} ${c?.last}: ${x.issue.code} ${x.issue.text}`);
    }
  }
}
/**
 * Crew-planning round (--redwhy): each red crew alarm by cause, read from its message (out of hours; no rested crew at
 * the station, the free ones too far; the nearest crew still resting; nobody rated free at all; free crew the roster
 * had not placed) and from its trip's seat history (born empty, or emptied how long before report and by whom).
 * Histogram at the end; one line per red to stderr.
 */
const REDWHY = process.argv.includes('--redwhy') || process.argv.includes('--fclog');
/**
 * Peak-staffing round (--fclog): on the 1st of each month the forecast's raw utilisation (crew-days the work needs
 * without the packing factor, over the crew-days the crew can give) for this month and the next two, per family and
 * role; at the end, joined with the red alarms of each month (calibrates PEAK.packing). Implies --redwhy.
 */
const FCLOG = process.argv.includes('--fclog');
const redByMonth = new Map<string, number>();
const redByDay = new Map<string, number>();
const fcSeen = new Map<string, number[]>();
function fcLog(g: GameState): void {
  const k0 = monthKey(g.now);
  const save = PEAK.packing;
  PEAK.packing = 1;
  try {
    for (let k = k0; k <= k0 + 2; k++) {
      for (const m of monthPlan(g, k)) {
        for (const r of m.roles) {
          const key = `${k}|${m.family}|${r.role}`;
          const u = r.haveDays > 0 ? r.needDays / r.haveDays : 9;
          const list = fcSeen.get(key) ?? [];
          list[k - k0] = Math.round(u * 100) / 100;
          fcSeen.set(key, list);
        }
      }
    }
  } finally {
    PEAK.packing = save;
  }
}
const dayU = new Map<string, number>();
/** Daily (--fclog): the load of today and of the day 21 days ahead, per family and role (no packing). */
function fcDay(g: GameState): void {
  const save = PEAK.packing;
  PEAK.packing = 1;
  try {
    for (const ahead of [0, 21]) {
      const day = Math.floor(g.now / DAY) * DAY + ahead * DAY;
      for (const [fam, rows] of dayLoad(g, day)) for (const r of rows) dayU.set(`${ahead}|${Math.floor(day / DAY)}|${fam}|${r.role}`, r.have > 0 ? r.need / r.have : 9);
    }
  } finally {
    PEAK.packing = save;
  }
}
function fcPrint(): void {
  // Daily: load buckets vs reds that day (reds by the std day of the red leg).
  for (const ahead of [0, 21]) {
    const n = new Map<string, number>();
    const r = new Map<string, number>();
    for (const [k, u] of dayU) {
      const [a, d, fam, role] = k.split('|');
      if (Number(a) !== ahead || (role !== 'CPT' && role !== 'FO')) continue;
      const b = (Math.min(20, Math.floor(u * 10)) / 10).toFixed(1);
      n.set(b, (n.get(b) ?? 0) + 1);
      r.set(b, (r.get(b) ?? 0) + (redByDay.get(`${d}|${fam}|${role}`) ?? 0));
    }
    console.log(`daily pilot load (${ahead} d ahead) → reds: ${[...n.keys()].sort().map((b) => `${b}:${n.get(b)}d/${r.get(b) ?? 0}r`).join(' ')}`);
  }
  console.log('\nforecast log (utilisation = need without packing / have; at the month start, 1 and 2 months ahead) and reds');
  const keys = [...new Set([...fcSeen.keys(), ...redByMonth.keys()])].sort();
  for (const key of keys) {
    const [k, fam, role] = key.split('|');
    const u = fcSeen.get(key) ?? [];
    console.log(`FC ${fmtMonth(Number(k))} ${fam} ${role} u0 ${u[0] ?? '-'} u1 ${u[1] ?? '-'} u2 ${u[2] ?? '-'} reds ${redByMonth.get(key) ?? 0}`);
  }
}
const redSeats = new Map<string, (string | null)[]>();
const redEmptied = new Map<string, { t: number; ahead: number; status: string }[]>();
const redCauses = new Map<string, number>();
function redTrack(g: GameState): void {
  for (const p of Object.values(g.pairings)) {
    if (p.status === 'done' || p.status === 'broken' || p.end < g.now) continue;
    const now = p.slots.map((s) => (s.above ? 'x' : s.crewId));
    const was = redSeats.get(p.id);
    if (was) {
      const first = p.dutyIds.map((id) => g.duties[id]).filter((d) => d && !d.done).sort((a, b) => a.report - b.report)[0];
      for (let i = 0; i < now.length; i++) {
        if (now[i] || !was[i] || was[i] === 'x') continue;
        const c = g.crew[was[i]!];
        const list = redEmptied.get(p.id) ?? [];
        list.push({ t: g.now, ahead: first ? (first.report - g.now) / 60 : -1, status: c ? `${c.status}${c.blocks?.some((b) => b.from <= g.now && b.to > g.now) ? '/blocked' : ''}${p.slots[i].ooh ? `/ooh ${p.slots[i].ooh!.limit}` : ''}` : 'left' });
        redEmptied.set(p.id, list);
      }
    }
    redSeats.set(p.id, now);
  }
}
function redNote(g: GameState, m: GameState['messages'][number]): void {
  const f = m.ref?.kind === 'flight' ? g.flights[m.ref.id] : undefined;
  const d = f?.dutyId ? g.duties[f.dutyId] : undefined;
  const body = m.body;
  const cause = m.topic === 'crewHours' ? 'out of hours' : /are in .* earliest they can land|are in .*: flown in the same day/.test(body) ? 'no rested crew at the station (free crew too far)'
    : /but their rest at .* ends|nearest free .* but they/.test(body) ? 'nearest crew still resting' : /No .* are free at all|Nobody free holds|Every rated .* is busy|nobody else rated/.test(body) ? 'nobody rated free (headcount)'
    : /roster has not placed|can take the .* seat|is on a day off/.test(body) ? 'free crew not placed' : /day would run/.test(body) ? 'day too long' : 'other';
  // Who could have flown it, per missing seat: free crew of the role at hand (legal, standby), free but too far, free
  // but resting (rest, recovery, day length, hours), or none at all (busy, off, on leave, sick, joining: headcount).
  let pool = 'n/a';
  if (f && d) {
    const roles = [...new Set(flightCrewStatus(g, f.id, { live: false }).missing)];
    const rank = ['free at hand', 'free but too far', 'free but resting', 'headcount (all busy, off, on leave or joining)'];
    let w = roles.length ? 0 : -1;
    for (const role of roles) {
      let local = 0, far = 0, tired = 0;
      for (const c of dutyCandidates(g, d.id, role)) {
        if (c.onPairing) continue;
        const off = c.dayOff || c.codes.includes('daysOff');
        if (c.level !== 'illegal' && !off) local++;
        else if (c.level === 'illegal' && !off && c.reason?.code === 'place') far++;
        else if (c.level === 'illegal' && !off && ['rest', 'recovery', 'fdp', 'hours'].includes(c.reason?.code ?? '')) tired++;
      }
      w = Math.max(w, local ? 0 : tired ? 2 : far ? 1 : 3);
    }
    pool = w < 0 ? 'crew on it out of hours' : rank[w];
  }
  const ev = d ? redEmptied.get(d.pairingId) ?? [] : [];
  const last = ev[ev.length - 1];
  const hist = !last ? 'seat never crewed (born empty / split)' : last.ahead <= 24 ? `emptied ≤ 24 h before report (${last.status})` : `emptied ${Math.round(last.ahead / 24)} d before report (${last.status})`;
  const k = `${pool} | ${hist.replace(/ \(.*\)/, '')}`;
  redCauses.set(k, (redCauses.get(k) ?? 0) + 1);
  if (f?.aircraftId && g.fleet[f.aircraftId]) {
    const fam = typeOf(g.fleet[f.aircraftId].typeId).family;
    for (const role of new Set(flightCrewStatus(g, f.id, { live: false }).missing)) {
      const key = `${monthKey(f.std)}|${fam}|${role}`;
      redByMonth.set(key, (redByMonth.get(key) ?? 0) + 1);
      const dk = `${Math.floor(f.std / DAY)}|${fam}|${role}`;
      redByDay.set(dk, (redByDay.get(dk) ?? 0) + 1);
    }
  }
  console.error(`${fmtDateTime(g.now)} RED ${f?.no ?? '?'} ${f ? `${f.from}–${f.to} std ${fmtDateTime(f.std)}` : ''} pool: ${pool}; cause: ${cause}; ${hist} — ${body.slice(0, 160)}`);
}
let probeLast = '';
function crewProbe(g: GameState, name: string): void {
  const c = Object.values(g.crew).find((x) => `${x.first} ${x.last}` === name);
  if (!c) return;
  const tix = Object.values(g.flights).filter((f) => f.kind === 'deadhead' && f.crewIds.includes(c.id) && f.sta > g.now - DAY);
  const duties = Object.values(g.duties).filter((d) => d.release > g.now - DAY && g.pairings[d.pairingId]?.slots.some((s) => s.crewId === c.id));
  const line = `${c.status} ${c.loc} rest ${fmtDateTime(c.restUntil)} lastRec ${fmtDateTime(c.lastRecovery)} | sby ${(c.standby ?? []).filter((w) => w.to > g.now - DAY).map((w) => `${w.kind ?? 'home'}@${w.at ?? c.base} ${fmtDateTime(w.from)}-${fmtDateTime(w.to)}${w.calledAt !== undefined ? ' called' : ''}`).join(', ')} | blocks ${(c.blocks ?? []).filter((b) => b.to > g.now).map((b) => `${b.why} ${fmtDateTime(b.from)}-${fmtDateTime(b.to)}`).join(',')} | tix ${tix.map((f) => `${f.from}-${f.to} ${fmtDateTime(f.std)} ${f.status}`).join('; ')} | duties ${duties.map((d) => `${d.id} ${fmtDateTime(d.report)}-${fmtDateTime(d.release)}${d.done ? ' done' : ''} ${d.flightIds.map((i) => g.flights[i]?.no).join(',')}`).join('; ')}`;
  if (line !== probeLast) console.error(`${fmtDateTime(g.now)} CREW ${name}: ${line}`);
  probeLast = line;
}
const seatContracts = new Set<string>();
const seatIssues = new Set<string>();
const tally = newTally();
/** Player bot round: --from=<save> --on=<days> plays that many days on from the save (else to `days` from the game's start). */
const ON = process.argv.find((a) => a.startsWith('--on='))?.slice(5);
const end = FROM && ON ? g.now + Number(ON) * DAY : g.started + days * DAY;
const seenFlight = new Set<string>();
const seenOffer = new Set<string>();
/**
 * v0.14 offers counted by source and company standing (Newcomer / Established / Respected): ordinary market offers
 * (the paced draw and the quiet-week floor), tender awards, trip leads, repeat business, world-event and crisis jobs,
 * sub-charters, the rest; phone calls; the ordinary ones' client market and whether the fleet could fly them.
 */
const offerTally = {
  lastDay: -1,
  days: [0, 0, 0] as number[],
  by: [{}, {}, {}] as Record<string, number>[],
  calls: 0,
  markets: {} as Record<string, number>,
  fit: 0,
  presence: [] as [string, Record<string, number>][],
  /** v0.16 balance: offers through the leads pipeline, by archetype. */
  pipeline: 0,
  pipeArch: {} as Record<string, number>,
};
function offerSource(g: GameState, o: ContractOffer): string {
  if (o.ordinary) return 'market';
  if (com(g).tenders.some((x) => x.result?.offerId === o.id)) return 'tender';
  if (o.repeatOf) return 'repeat';
  // v0.16 balance: an offer that came through the leads pipeline (a broker, a pitch, a fair, a sales manager).
  if (o.leadId) return 'pipeline';
  if (/they asked us first/.test(o.blurb)) return 'lead';
  if (o.archetype === 'subcharterIn') return 'subcharter';
  if (o.eventId) return 'event';
  return 'other';
}
/** OFFERLOG=<file>: one JSON line per offer and tender ask first seen (requirements against our approvals then). */
const OFFERLOG = process.env.OFFERLOG;
const offerLog: string[] = [];
const seenAsk = new Set<string>();
function logOffer(g: GameState, o: ContractOffer, src: string): void {
  if (!OFFERLOG) return;
  const c = g.clients[o.clientId];
  offerLog.push(JSON.stringify({
    day: Math.floor((g.now - g.started) / DAY), src, arch: o.archetype, client: c?.name, kind: c?.kind, country: c?.country, prestige: c?.prestige,
    req: o.requirements.approvals, body: o.requirements.body, wideJob: isWideJob(o.requirements), etops: o.requirements.etops, wideFleet: Object.values(g.fleet).some((a) => typeOf(a.typeId).body === 'wide'), seats: o.requirements.minSeats, stretch: !!o.stretch,
    have: g.company.approvals, pending: g.company.pendingApprovals.map((p) => p.id), fit: src === 'tender' ? undefined : Object.keys(g.fleet).some((id) => feasibility(g, o.id, id, { quick: true }).level !== 'no'),
  }));
}
function logAsks(g: GameState): void {
  if (!OFFERLOG) return;
  for (const t of com(g).tenders) {
    if (seenAsk.has(t.id)) continue;
    seenAsk.add(t.id);
    if (t.ask) logOffer(g, t.ask, 'tender');
  }
  for (const l of com(g).leads ?? []) {
    if (seenAsk.has(l.id)) continue;
    seenAsk.add(l.id);
    const c = g.clients[l.clientId];
    offerLog.push(JSON.stringify({ day: Math.floor((g.now - g.started) / DAY), src: 'lead', arch: l.archetype, client: c?.name, kind: c?.kind, country: c?.country, body: l.body, seats: l.seats, typeId: l.typeId }));
  }
}
function countOffer(g: GameState, o: ContractOffer): void {
  // Tender asks never reach the market (removed when built); the opening offers are 'other'.
  const src = offerSource(g, o);
  logOffer(g, o, src);
  const by = offerTally.by[g.company.standing ?? 0];
  by[src] = (by[src] ?? 0) + 1;
  if (o.call) offerTally.calls++;
  if (src === 'pipeline') {
    offerTally.pipeline++;
    offerTally.pipeArch[o.archetype] = (offerTally.pipeArch[o.archetype] ?? 0) + 1;
  }
  if (src !== 'market') return;
  const m = marketOfCountry(g.clients[o.clientId]?.country ?? '');
  offerTally.markets[m] = (offerTally.markets[m] ?? 0) + 1;
  if (Object.keys(g.fleet).some((id) => feasibility(g, o.id, id, { quick: true }).level !== 'no')) offerTally.fit++;
}
const slipSeen = new Set<string>();
/** v0.9 fix (JUMBO): contract legs flown by us (contract, aircraft, block hours), first seen done. */
const legsFlown = new Map<string, { contractId: string; aircraftId: string; bh: number }>();
const cancels = new Map<string, number>();
const errors: string[] = [];
let msgCount = 0;
let lastMsgId = g.messages[0]?.id;
let prev = { aogs: 0, illegal: 0 };
/**
 * Duties flown illegally: over their FDP limit, or (checked at each duty's first off-blocks, per crew member with
 * the roster's planCrew) with anyone over a crew limit: rest, recovery, cumulative hours, location, status.
 */
const illegalOf = (s: GameState['stats']) => (s.illegalFlown ?? 0) + (s.illegalCrewFlown ?? 0);
let acYears = 0;
let peakSave = '';
let lastDay = dayIndex(g.now);

/** v0.6: duties flown, those with crew above the legal minimum; daily headcount (resignation rate). */
const seenDuty = new Set<string>();
let dutiesFlown = 0;
let dutiesExtra = 0;
let negFrom: number | null = null;
let negMaxDays = 0;
let headDays = 0;
let headN = 0;
let moraleMin = 100;

/** Client paint reimbursements invoiced (receivables are pruned after a while, so counted as they appear). */
const seenRecv = new Set<string>();
let paintBack = 0;

/** v0.7: market offers seen (month, teaser), delivery legs and their crew tickets, abroad deliveries, longest wait. */
const seenMarket = new Map<string, { month: number; teaser: boolean; newBuild: boolean }>();
const dhDelivery = new Set<string>();
/** Tickets looked at once (a ticket's purpose is set when it is bought). */
const dhSeen = new Set<string>();
const ferryLegs = new Set<string>();
let ferryBH = 0;
const checkLegs = new Set<string>();
let illegalAtCheck = 0;
const reliable0 = g.company.reputation.reliable;
const abroad = new Set<string>();
let maxWait = 0;
let illegalAtFerry = 0;

/** Revenue legs held for crew at departure (the 'uncovered' stat), by body and contract archetype. */
const heldSeen = new Set<string>();
const heldBy = new Map<string, number>();
/** v0.7.3 augmented duties seen airborne, and those flown with a rest plan that is not possible (hard target 0). */
const augSeen = new Set<string>();
let restBad = 0;
/** v0.7.3 home standby crew-days held (windows seen). */
const sbySeen = new Set<string>();
/** v0.8 market phase by quarter, fuel range, first Trusted client day, mixed-crew contracts seen. */
const phases: string[] = [];
let fuelMin = Infinity;
let fuelMax = 0;
let trustedAt: number | null = null;
const mixedSeen = new Set<string>();

/** v0.12.1 widebody timing: first widebody handed over and first widebody revenue leg flown (game days). */
let wideHome: number | null = null;
let wideFirstRev: number | null = null;
function wideTiming(): void {
  if (wideHome === null && Object.values(g.fleet).some((a) => typeOf(a.typeId).body === 'wide' && a.status !== 'delivering')) wideHome = dayN(g);
  if (wideHome !== null && wideFirstRev === null) {
    for (const f of Object.values(g.flights)) {
      if (f.kind === 'revenue' && f.atd !== undefined && f.aircraftId && g.fleet[f.aircraftId] && typeOf(g.fleet[f.aircraftId].typeId).body === 'wide') {
        wideFirstRev = Math.floor((f.atd - g.started) / DAY);
        break;
      }
    }
  }
}

let idProbeSig = '';
function idProbe(g: GameState, id: string): void {
  const ps = Object.values(g.pairings).filter((p) => p.slots.some((s) => s.crewId === id))
    .map((p) => `${p.id}:${p.status}:${p.dutyIds.map((d) => (g.duties[d] ? `${fmtDateTime(g.duties[d].report)}/${g.duties[d].flightIds.map((f) => g.flights[f]?.no).join('+')}` : d)).join(',')}`).join(' ; ');
  const fl = Object.values(g.flights).filter((f) => f.status !== 'done' && (f.crewIds.includes(id) || f.riders?.includes(id))).map((f) => `${f.no}${f.kind === 'deadhead' ? '(DH)' : ''}@${fmtDateTime(f.std)}`).join(' ');
  const sig = `${!!g.crew[id]} ${ps} || ${fl}`;
  if (sig === idProbeSig) return;
  idProbeSig = sig;
  console.error(`${fmtDateTime(g.now)} IDPROBE ${g.crew[id] ? `at ${g.crew[id].loc}` : 'gone'} ${ps} || ${fl}`);
}

function onStep(): void {
  if (process.env.PROG) console.error(`step ${fmtDateTime(g.now)}`);
  wideTiming();
  // Debugging: PROBE=<flight no>: its duty's seats at every step (stderr).
  if (process.env.PROBE) for (const f of Object.values(g.flights)) {
    if (f.no !== process.env.PROBE || f.status === 'done' || f.status === 'cancelled') continue;
    const d = f.dutyId ? g.duties[f.dutyId] : undefined;
    const p = d ? g.pairings[d.pairingId] : undefined;
    console.error(`${fmtDateTime(g.now)} PROBE ${f.no} ${f.from}-${f.to} ${f.status} crew ${f.crewIds.map((x) => g.crew[x]?.last).join(',')} slots ${p?.slots.map((s) => `${s.role}:${s.crewId ? g.crew[s.crewId]?.last : '-'}`).join(' ')}`);
  }
  // Debugging: CREWPROBE=First_Last: that crew member's state, duties, tickets and standby whenever they change (stderr).
  if (process.env.CREWPROBE) crewProbe(g, process.env.CREWPROBE.replace(/_/g, ' '));
  // Debugging (v0.14): IDPROBE=<crew id>: the pairings holding that id and the flights still to fly carrying it, whenever
  // they change (stderr; also once the record is gone: crew who have left).
  if (process.env.IDPROBE) idProbe(g, process.env.IDPROBE);
  INV?.observe(g);
  TLOG?.observe(g);
  const m = mon(monthKey(g.now));
  if (WHYHELD) noteOffShare(g);
  if (SEATLOG) seatLog(g);
  if (REDWHY) redTrack(g);
  if (WHYHELD) for (const x of shortFlights(g)) {
    const f = g.flights[x.flightId];
    if (!f.crewAlert || alertSeen.get(f.id) === f.crewAlert) continue;
    alertSeen.set(f.id, f.crewAlert);
    const d = f.dutyId ? g.duties[f.dutyId] : undefined;
    console.error(`${fmtDateTime(g.now)} ALERT ${f.crewAlert} ${f.no} ${f.from}–${f.to} std ${fmtDateTime(f.std)} report ${d ? fmtDateTime(d.report) : '-'} in ${x.hoursLeft} h kind ${x.kind} day ${dayN(g)}`);
    console.error(census(g, f.id));
  }
  // v0.9 round 3 speed: only windows started since the last steps (each is seen in the step it starts).
  for (const c of Object.values(g.crew)) for (const w of c.standby ?? []) if (w.from <= g.now && w.from > g.now - 2 * STEP) sbySeen.add(`${c.id}:${w.from}`);
  // v0.9 round 5 (speed): one pass over the flights (held legs, augmented duties under way).
  for (const id in g.flights) {
    const f = g.flights[id];
    if (f.crewHeld && !heldSeen.has(f.id) && (f.kind === 'revenue' || f.kind === 'techstop') && f.aircraftId && g.fleet[f.aircraftId]) {
      heldSeen.add(f.id);
      const k = `${typeOf(g.fleet[f.aircraftId].typeId).body === 'wide' ? 'WB' : 'NB'} ${(f.contractId && CODE[g.contracts[f.contractId]?.archetype]) || '?'} ${fmtMonth(monthKey(f.std))}`;
      heldBy.set(k, (heldBy.get(k) ?? 0) + 1);
      if (MSGS) console.error(`${fmtDateTime(g.now)} HELD ${f.no} ${f.from}–${f.to} std ${fmtDateTime(f.std)} ${g.fleet[f.aircraftId].reg} duty ${f.dutyId ?? '-'} day ${dayN(g)}`);
    }
    if (f.status !== 'enroute' || !f.dutyId || augSeen.has(f.dutyId)) continue;
    const d = g.duties[f.dutyId];
    if (!d || d.augment === 0) continue;
    augSeen.add(d.id);
    if (!d.legacyRest && restPlan(g, d.id)?.ok === false) {
      restBad++;
      if (MSGS) console.error(`${fmtDateTime(g.now)} REST PLAN NOT POSSIBLE ${f.no} duty ${d.id}: ${restPlan(g, d.id)?.why}`);
    }
  }
  for (const r of g.finance.receivables) {
    if (seenRecv.has(r.id) || !/^(Paint|Repaint)/.test(r.desc)) continue;
    seenRecv.add(r.id);
    paintBack += r.amount;
  }
  logAsks(g);
  for (const o of Object.values(g.offers)) {
    if (!seenOffer.has(o.id)) countOffer(g, o);
    seenOffer.add(o.id);
    if (o.slip) slipSeen.add(o.id);
  }
  if (dayIndex(g.now) !== offerTally.lastDay) {
    offerTally.lastDay = dayIndex(g.now);
    offerTally.days[g.company.standing ?? 0]++;
    // v0.14 presence by market on the 1st of each month.
    if (toDate(g.now).getUTCDate() === 1) offerTally.presence.push([fmtDay(g.now), { ...(g.com?.presence?.m ?? {}) }]);
  }
  for (const o of g.market.aircraft) if (!seenMarket.has(o.id)) seenMarket.set(o.id, { month: monthKey(g.now), teaser: !aircraftGate(g, o.typeId).ok, newBuild: !!o.newBuild });
  // Inbox is newest first: count down to the last message seen.
  let n = 0;
  const batch: GameState['messages'] = [];
  for (const x of g.messages) {
    if (x.id === lastMsgId) break;
    batch.push(x);
  }
  // Crew-planning round: when the player was first told about each crew-short leg (oldest first), read at each red.
  for (const x of batch.reverse()) {
    if (x.cat !== 'crew' || x.ref?.kind !== 'flight') continue;
    const crewNote = x.problem?.kind === 'crewShort' || x.topic === 'crewRed' || x.topic === 'crewHours' || /^Heads-up|has no crew|is missing|crew out of hours|CREW SHORTAGE|CREW OUT OF HOURS/.test(x.title);
    if (!crewNote) continue;
    if (x.topic === 'crewRed' || x.topic === 'crewHours') {
      const f = g.flights[x.ref.id];
      const first = firstTold.get(x.ref.id) ?? x.t;
      if (f) toldLeads.push((f.std - Math.min(first, x.t)) / 60);
      if (f && !/(^|\. )Late change: /.test(x.body)) toldPlan.push((f.std - Math.min(first, x.t)) / 60);
      if (f && REDWHY) console.error(`${fmtDateTime(x.t)} TOLD ${((f.std - Math.min(first, x.t)) / 60).toFixed(1)} h ${f.no} early ${f.crewEarly ? 'y' : 'n'} lost ${f.crewLost ? f.crewLost.why : '-'} late ${/(^|\. )Late change: /.test(x.body) ? 'y' : 'n'} first ${fmtDateTime(Math.min(first, x.t))}`);
    }
    told(g, x.ref.id, x.t);
    if (x.title.startsWith('Heads-up')) headsUps++;
  }
  for (const x of g.messages) {
    if (x.id === lastMsgId) break;
    n++;
    // --msgs: inbox lines to stderr (debugging a run).
    if (MSGS) console.error(`${fmtDateTime(x.t)} [${x.cat}/${x.tone}] ${x.title} — ${x.body}`);
    if (REDWHY && (x.topic === 'crewRed' || x.topic === 'crewHours')) redNote(g, x);
  }
  lastMsgId = g.messages[0]?.id;
  m.msgs += n;
  msgCount += n;
  const s = g.stats;
  m.aogs += (s.aogs ?? 0) - prev.aogs;
  const ill = illegalOf(s);
  m.illegal += ill - prev.illegal;
  prev = { aogs: s.aogs ?? 0, illegal: ill };
  if (dayIndex(g.now) === lastDay && g.now < end) return;
  lastDay = dayIndex(g.now);
  if (FCLOG && toDate(g.now).getUTCDate() === 1) fcLog(g);
  if (FCLOG) fcDay(g);
  if (DUMP && dayN(g) === Number(DUMP[0])) writeFileSync(DUMP[1], serialize(g));
  // v0.7 deliveries: airline tickets of delivery crews, ferry legs flown, waits.
  for (const f of Object.values(g.flights)) {
    if (f.kind === 'deadhead' && f.status !== 'cancelled' && !dhSeen.has(f.id)) {
      dhSeen.add(f.id);
      if (ticketPurpose(g, f.id).kind === 'delivery') dhDelivery.add(f.id);
    }
    // v0.7.2 hub C-check ferries flown, and any illegal duty on them.
    if (f.purpose === 'check' && f.status === 'done' && !checkLegs.has(f.id)) {
      checkLegs.add(f.id);
      const d = f.dutyId ? g.duties[f.dutyId] : undefined;
      if (d?.legality === 'illegal') illegalAtCheck++;
    }
    // v0.9 fix (JUMBO): every contract leg flown, by aircraft (old flights are pruned: the 747's year counts what it flew).
    if (f.contractId && f.kind !== 'deadhead' && f.status === 'done' && !f.operatedBy && f.aircraftId && !legsFlown.has(f.id)) {
      legsFlown.set(f.id, { contractId: f.contractId, aircraftId: f.aircraftId, bh: ((f.ata ?? f.sta) - (f.atd ?? f.std)) / 60 });
    }
    if (f.purpose === 'delivery' && f.status === 'done' && !ferryLegs.has(f.id)) {
      ferryLegs.add(f.id);
      ferryBH += ((f.ata ?? f.sta) - (f.atd ?? f.std)) / 60;
      const d = f.dutyId ? g.duties[f.dutyId] : undefined;
      if (d?.legality === 'illegal') illegalAtFerry++;
    }
  }
  for (const ac of Object.values(g.fleet)) {
    const dl = ac.delivery;
    if (!dl) continue;
    if (dl.site !== g.company.homeBase) abroad.add(ac.id);
    if (dl.waitingSince !== undefined) maxWait = Math.max(maxWait, (g.now - dl.waitingSince) / DAY);
  }
  // Once a day: flights flown or cancelled (pruned only a week after their month is billed).
  for (const f of Object.values(g.flights)) {
    if (f.kind === 'deadhead' || seenFlight.has(f.id)) continue;
    if (f.status === 'done') {
      seenFlight.add(f.id);
      const fm = mon(monthKey(f.ata ?? f.sta));
      if (f.operatedBy) fm.sub++;
      else if (f.kind === 'revenue') fm.legs++;
      if (f.riders?.length) {
        if (f.kind === 'revenue' || f.kind === 'techstop') {
          tally.ownRides += f.riders.length;
          tally.ownRideLegs++;
        } else tally.emptyRides += f.riders.length;
      }
      fm.crewBH += (f.crewIds.length * ((f.ata ?? f.sta) - (f.atd ?? f.std))) / 60;
    } else if (f.status === 'cancelled') {
      seenFlight.add(f.id);
      if (f.kind === 'revenue' || f.kind === 'techstop') mon(monthKey(f.std)).cancelled++;
      const key = `${f.delayReason ?? '?'} (${f.kind})`;
      cancels.set(key, (cancels.get(key) ?? 0) + 1);
    }
  }
  acYears += Object.values(g.fleet).filter((a) => a.status !== 'delivering').length / 365;
  // v0.8 market and relationships.
  fuelMin = Math.min(fuelMin, g.market.fuelPrice);
  fuelMax = Math.max(fuelMax, g.market.fuelPrice);
  const q = Math.floor(dayN(g) / 91.3);
  if (phases.length <= q) phases.push(g.market.cycle?.phase ?? 'steady');
  if (trustedAt === null && Object.values(g.clients).some((c) => c.level === 'trusted' || c.level === 'partner')) trustedAt = g.now;
  for (const c of Object.values(g.contracts)) if (c.requirements.clientCabin?.n) mixedSeen.add(c.id);
  for (const d of Object.values(g.duties)) {
    if (!d.done || seenDuty.has(d.id)) continue;
    seenDuty.add(d.id);
    dutiesFlown++;
    const dp = g.pairings[d.pairingId];
    if (dp && aboveMinimum(g, dp).cabin + aboveMinimum(g, dp).pilots > 0) dutiesExtra++;
  }
  // v0.7.2 the longest run of negative cash (the solvency target fails past the rescue window).
  if (g.company.cash < 0) {
    negFrom ??= g.now;
    negMaxDays = Math.max(negMaxDays, (g.now - negFrom) / DAY);
  } else negFrom = null;
  const staff = Object.values(g.crew).filter((c) => c.status !== 'joining');
  headDays += staff.length;
  headN++;
  if (staff.length) moraleMin = Math.min(moraleMin, staff.reduce((a, c) => a + c.morale, 0) / staff.length);
  if (toDate(g.now).getUTCDate() !== 1) return;
  // Save size: the biggest month-start save is kept and compressed after the run (outside the timing).
  const raw = serialize(g);
  if (raw.length > peakSave.length) peakSave = raw;
  const bad = badNumbers(g);
  if (bad.length) errors.push(`${fmtMonth(monthKey(g.now))}: non-finite ${bad.join(', ')}`);
}

try {
  play(g, tally, end, onStep);
} catch (e) {
  errors.push(`exception at ${new Date(g.now * 60_000).toISOString()}: ${(e as Error).stack ?? String(e)}`);
}
const runSecs = (performance.now() - wall) / 1000;

// ---------- report ----------

const monthStart = (k: MonthKey) => fromUTC(Math.floor(k / 12), (k % 12) + 1, 1);
const contractsIn = (k: MonthKey) => {
  const n = new Map<string, number>();
  for (const c of Object.values(g.contracts)) {
    if (c.status === 'cancelled' || c.start >= monthStart(k + 1) || c.end <= monthStart(k)) continue;
    const code = CODE[c.archetype] ?? c.archetype.slice(0, 2).toUpperCase();
    n.set(code, (n.get(code) ?? 0) + 1);
  }
  return [...n].sort().map(([c, v]) => `${c}${v}`).join(' ') || '-';
};
/** Wet-lease billable BH vs the month's guarantee (MGH × aircraft, pro-rated to the days on contract). */
const mghOf = (k: MonthKey) => {
  let flown = 0;
  let mgh = 0;
  const a = monthStart(k);
  const b = monthStart(k + 1);
  for (const c of Object.values(g.contracts)) {
    if (c.product.kind !== 'wet') continue;
    flown += (c.use[k]?.blockMin ?? 0) / 60;
    if (c.status !== 'cancelled') mgh += (c.product.mghPerMonth * c.aircraftIds.length * Math.max(0, Math.min(b, c.end) - Math.max(a, c.start))) / (b - a);
  }
  return `${flown.toFixed(0)}/${mgh.toFixed(0)}`;
};
const maintDays = (k: MonthKey) => {
  const a = monthStart(k);
  const b = Math.min(g.now, monthStart(k + 1));
  let d = 0;
  for (const m of Object.values(g.maintenance)) if (m.status === 'done' || m.status === 'inWork') d += Math.max(0, Math.min(b, m.end) - Math.max(a, m.start)) / DAY;
  return d;
};
const crewCap = (k: MonthKey) =>
  Object.values(g.crew)
    .filter((c) => c.hired < monthStart(k + 1))
    .reduce((s, c) => s + (c.role === 'CPT' || c.role === 'FO' ? BAL.pilotBHMonth : BAL.cabinBHMonth), 0);
const goalsBy = (t: number) => g.goals.filter((x) => x.done !== null && x.done < t).length;

const pad = (s: string | number, n: number) => String(s).padStart(n);
const k$ = (v: number) => `${(v / 1000).toFixed(0)}k`;
console.log(`BLOCK HOURS bot — seed ${seed}, ${days} days, Startup at ${BASE} (${SETUP && SETUP !== 'classic' ? `${SETUP}: ${fleetWords(SETUP_BY_ID[SETUP].fleet)}` : '2× A320ceo'})\n`);
// v0.12 the scenario's result first (stars, the measure, the conditions and the tally).
if (SCEN && g.scen) {
  const d = SCENARIO_BY_ID[SCEN];
  const v = scenarioView(g)!;
  const r = scenarioOutcome(g);
  const t = g.scen.tally;
  console.log(`SCENARIO ${d.name} (${SCEN}, seed ${d.seed}, ${d.days} days)`);
  console.log(`  result: ${r ? `${'★'.repeat(r.stars)}${'☆'.repeat(3 - r.stars)} ${r.stars} star${r.stars === 1 ? '' : 's'}` : 'still running'} · ${METRICS[d.metric].label} ${fmtValue(METRICS[d.metric].unit, v.value)} (thresholds ${d.stars.map((x) => fmtValue(METRICS[d.metric].unit, x)).join(' / ')})${r?.failed ? ` · ${r.failed}` : ''}`);
  for (const m of v.musts) console.log(`  must: ${m.text}: ${m.now} ${m.ok ? 'ok' : 'MISSED'}`);
  console.log(`  tally: legs ${t.legs} (on time ${t.onTime}, cancelled ${t.cxl}, handed over ${t.sub}, as planned ${reliability(g)} %), pax ${t.pax}, BH ${Math.round(t.bh)} (wide ${Math.round(t.wideBh)}, region ${Math.round(t.regionBh)}), focus legs ${t.fLegs} (on time ${t.fOn}, cancelled ${t.fCxl}, done ${t.fDone}), cash run ${t.posRun} / below zero ${t.negRun}, cash ${k$(g.company.cash)}`);
  console.log(`  contracts: ${Object.values(g.contracts).map((c) => `${c.archetype}:${c.status}`).join(' ')}\n`);
}
console.log('month       cash  revenue   profit  BH/ac  wet BH/MGH  contracts        legs cx/sub ill util  AOG mxd  dec/msg goals');
let revenueY = 0;
let profitY = 0;
let bhSummer = 0;
let nSummer = 0;
const lines = new Map<LedgerCat, number>();
// Closed statements, then the month still open at the end (marked *, fixed costs not yet posted).
for (const st of [...g.finance.history, g.finance.current]) {
  const open = st === g.finance.current;
  if (open && !st.bh && !Object.keys(st.lines).length) continue;
  const { revenue, profit } = statementTotals(st.lines);
  if (!open) {
    revenueY += revenue;
    profitY += profit;
    for (const [c, v] of Object.entries(st.lines)) lines.set(c as LedgerCat, (lines.get(c as LedgerCat) ?? 0) + (v ?? 0));
  }
  const m = mon(st.month);
  const fleetN = Object.values(g.fleet).filter((a) => a.deliveredAt < monthStart(st.month + 1)).length || 2;
  const bhAc = st.bh / fleetN;
  if (!open && [5, 6, 7, 8].includes(st.month % 12)) {
    bhSummer += bhAc;
    nSummer++;
  }
  console.log(
    `${(fmtMonth(st.month) + (open ? '*' : '')).padEnd(8)}${pad(k$(open ? g.company.cash : st.cashEnd), 8)}${pad(k$(revenue), 9)}${pad(k$(profit), 9)}${pad(bhAc.toFixed(0), 7)}${pad(mghOf(st.month), 12)}  ${contractsIn(st.month).padEnd(15)}` +
      `${pad(m.legs, 6)}${pad(`${m.cancelled}/${m.sub}`, 7)}${pad(m.illegal, 4)}${pad(`${Math.round((100 * m.crewBH) / Math.max(1, crewCap(st.month)))}%`, 5)}${pad(m.aogs, 5)}${pad(maintDays(st.month).toFixed(0), 4)}${pad(`${tally.decMonth.get(st.month) ?? 0}/${m.msgs}`, 9)}${pad(goalsBy(monthStart(st.month + 1)), 6)}`,
  );
}

/** v0.14.1 a save's stored size budget (KB, compressed as the game stores it). */
const SAVE_KB_MAX = 600;
const finalRaw = serialize(g);
if (finalRaw.length > peakSave.length) peakSave = finalRaw;
const t0 = performance.now();
const saveKB = (LZString.compressToUTF16(peakSave).length * 2) / 1024;
const saveMs = performance.now() - t0;
// 10 aircraft: --big plays a real 10-aircraft game (BIG_DAYS, default 120) for the peak save; otherwise idle clones.
let bigKB = 0;
let bigMs = 0;
let bigNote = 'idle clones';
if (BIG) {
  const b = newGame();
  devFleet(b, 10);
  b.company.cash += 20_000_000;
  let peak = '';
  play(b, newTally(), b.started + BIG_DAYS * DAY, () => {
    if (toDate(b.now).getUTCDate() === 1 && b.now % DAY < STEP) {
      const raw = serialize(b);
      if (raw.length > peak.length) peak = raw;
    }
  });
  const t1 = performance.now();
  bigKB = (LZString.compressToUTF16(peak).length * 2) / 1024;
  bigMs = performance.now() - t1;
  bigNote = `real game, ${Object.keys(b.fleet).length} aircraft, ${Object.keys(b.crew).length} crew, ${BIG_DAYS} days, compress ${bigMs.toFixed(0)} ms`;
} else {
  const big = deserialize(finalRaw);
  devFleet(big, 10);
  bigKB = (LZString.compressToUTF16(serialize(big)).length * 2) / 1024;
}
errors.push(...badNumbers(g).map((p) => `final: non-finite ${p}`));
// v0.8 pre-release: an engine safety net that tripped (a re-planning loop broken) is a bug like an exception.
errors.push(...safetyTrips.map((x) => `safety net tripped: ${x}`));
if (FCLOG) fcPrint();
if (FORECAST_HIRE) console.log(`forecast hires: ${fcHired} (${[...fcHiredBy].map(([r, n]) => `${r} ${n}`).join(', ') || 'none'}) on ${fcActed.size} heads-ups (packing ${PEAK.packing})`);
if (TLOG && TLOG_FILE) {
  writeFileSync(TLOG_FILE, `${TLOG.report(g, `seed ${seed} ${days} days ${process.argv.slice(3).filter((a) => a.startsWith('--') && !a.startsWith('--ticketlog')).join(' ')}`)}\n`);
  console.log(`ticket log written to ${TLOG_FILE}`);
}
if (ALARMS) {
  for (const l of ALARMS.report()) console.log(l);
  for (const l of adviceReport()) console.log(l);
  const file = ALARMS_ARG?.includes('=') ? ALARMS_ARG.slice(9) : '';
  if (file) {
    ALARMS.save(file);
    console.log(`crew alarms written to ${file}`);
  }
}
if (OFFERLOG) writeFileSync(OFFERLOG, offerLog.join('\n') + '\n');
if (INV) {
  INV.finish(g);
  INV.print(`invariants seed ${seed}${process.argv.slice(3).filter((a) => a.startsWith('--')).join(' ')}`);
  // --invdump=First_Last,…: those crew members' records as the checker saw them (reading an issue).
  for (const n of (process.argv.find((a) => a.startsWith('--invdump='))?.slice(10) ?? '').split(',').filter(Boolean)) INV.dump(n.replace(/_/g, ' '));
  for (const n of (process.env.INVDUMP ?? '').split(',').filter(Boolean)) INV.dump(n);
}

const s = g.stats;
const weeks = Math.max(1, Math.floor(days / 7));
let activeWeeks = 0;
let maxDec = 0;
const idle: number[] = [];
for (let w = 0; w < weeks; w++) {
  if ((tally.actions.get(w) ?? 0) > 0) activeWeeks++;
  else idle.push(w + 1);
  maxDec = Math.max(maxDec, tally.decisions.get(w) ?? 0);
}
const totalActions = [...tally.actions.values()].reduce((a, b) => a + b, 0);
const summerBH = nSummer ? bhSummer / nSummer : 0;
// v0.27 'rest of summer' leases offered and signed (contracts/summerLift.ts).
console.log(`v0.27 rest of summer: offered ${g.stats.summerLift?.total ?? 0}, signed ${Object.values(g.contracts).filter((k) => k.summer).length}${Object.values(g.contracts).filter((k) => k.summer).map((k) => ` · ${k.title} ${k.summer!.weeks} wk ${k.status}`).join('')}`);
const margin = revenueY ? profitY / revenueY : -1;
/** v0.7: the Ladder's approval fees are an investment (like the bot's own fleet rule): the margin gate leaves them out. */
const ladderFees = -[...lines].filter(([c]) => c === 'approvals').reduce((a, [, v]) => a + v, 0);
const marginEx = revenueY ? (profitY + ladderFees) / revenueY : -1;
const aogRate = (s.aogs ?? 0) / Math.max(0.1, acYears);
const uncShare = (s.uncovered ?? 0) / Math.max(1, s.departures ?? 0);
const gov = g.finance.receivables.filter((r) => g.clients[r.clientId]?.kind === 'government' && (r.paid !== null || r.due < g.now));
const govLate = gov.filter((r) => (r.paid ?? g.now) > r.due + BAL.graceDays * DAY).length;
const minCash = Math.min(g.company.cash, ...g.finance.history.map((h) => h.cashEnd));
const dayOf = (t: number | null) => (t === null ? 'never' : `day ${Math.floor((t - g.started) / DAY)}`);

const staffNow = Object.values(g.crew).filter((c) => c.status !== 'joining');
const moraleEnd = staffNow.length ? staffNow.reduce((a, c) => a + c.morale, 0) / staffNow.length : 0;
const weeksM = g.stats.moraleWeeks ?? [];
const moraleTrend = weeksM.length >= 5 ? moraleEnd - weeksM[weeksM.length - 5] : 0;
const avgHead = headN ? headDays / headN : 1;
const resignRate = ((g.stats.resigned ?? 0) + staffNow.filter((c) => c.notice).length) / Math.max(1, avgHead) * (365 / days);
/** v0.7 targets pooled over seeds (printed per seed, not failing the run). */
const softTargets: [string, boolean, string][] = [];
const targets: [string, boolean, string][] = [
  ['no exceptions, no NaN/Infinity', errors.length === 0, errors.length ? errors[0].split('\n')[0] : 'clean'],
  // v0.7.2 below zero past the rescue window fails (the rescue offer would come); a month-end below 0 warns (soft).
  ['solvent all year (no game over, cash < 0 ≤ rescue days)', !g.gameOver && negMaxDays <= BAL.rescueDays, g.gameOver ? g.gameOver.reason : `month-end low ${k$(minCash)}, end ${k$(g.company.cash)}, longest below 0 ${Math.round(negMaxDays)} days`],
  ['summer BH per aircraft 180–320', summerBH >= 180 && summerBH <= 320, summerBH.toFixed(0)],
  ['year net margin −5%…+12% (ex Ladder fees)', marginEx >= -0.05 && marginEx <= 0.12, `${(marginEx * 100).toFixed(1)}% ex ${k$(ladderFees)} approvals; ${(margin * 100).toFixed(1)}% all in (${k$(profitY)} on ${k$(revenueY)})`],
  ['no illegal duties flown (FDP + crew)', illegalOf(s) === 0, `${illegalOf(s)} (FDP ${s.illegalFlown ?? 0}, crew ${s.illegalCrewFlown ?? 0})`],
  ['0 duties flown with an impossible rest plan (v0.7.3)', restBad === 0, `${restBad} of ${augSeen.size} augmented duties`],
  // v0.5.2 gate: was < 2%; the roster now covers tour gaps, rest slips and stretched duties.
  ['≤ 0.3% flights uncovered at departure', uncShare <= 0.003, `${(uncShare * 100).toFixed(2)}% of ${s.departures ?? 0}`],
  ['≥ 1 meaningful action per week', totalActions / weeks >= 1 && activeWeeks / weeks >= 0.8, `${(totalActions / weeks).toFixed(1)}/wk, ${activeWeeks}/${weeks} weeks${idle.length ? ` (idle: ${idle.join(' ')})` : ''}`],
  ['≤ 3 decisions per week', maxDec <= 3, `max ${maxDec}, ${[...tally.decisions.values()].reduce((a, b) => a + b, 0)} answered`],
  ['≥ 30 offers per year', seenOffer.size * (365 / days) >= 30, String(seenOffer.size)],
  ['first contract within 7 days', tally.firstAccept !== null && tally.firstAccept - g.started <= 7 * DAY, dayOf(tally.firstAccept)],
  // v0.7: replaced by the ladder target (widebody ops filed by day 200, a widebody signed in the year; soft, below).
  // v0.25.1 a realistic rate (balance.ts aogBase): well under one a year; a seed of 2.5 aircraft-years draws 0–4.
  ['0–1.6 AOGs per aircraft-year', aogRate <= 1.605, `${aogRate.toFixed(2)} (${s.aogs ?? 0} in ${acYears.toFixed(1)} ac-yr)`],
  // v0.6: pooled over seeds 1–6 (≥ 60% late); per seed it is printed (a seed sees only a handful of invoices).
  ['governments pay late (info; pool seeds 1–6)', true, `${govLate}/${gov.length} invoices late`],
  // v0.14.1 the budget is the browser's: 7 slots (autosave, scenario, 1–5) of SAVE_KB_MAX fit Safari's 5 MB local
  // storage with room to spare. Was 300 KB, which the players' own saves pass at 8–12 months (340–400 KB, mostly crew
  // records, which are pruned to 28 days, and closed contracts, about +55 KB a year).
  [`save < ${SAVE_KB_MAX} KB (and with 10 aircraft)`, saveKB < SAVE_KB_MAX && bigKB < SAVE_KB_MAX, `peak ${saveKB.toFixed(0)} KB (compress ${saveMs.toFixed(0)} ms), with 10 aircraft ${bigKB.toFixed(0)} KB (${bigNote})`],
  // v0.7: 12 s (the v0.7 market, deliveries and ladder add work; machines under load vary).
  ['runs in < 12 s', runSecs < 12, `${runSecs.toFixed(1)} s`],
  // v0.6
  ['company morale 55–75 at the end', moraleEnd >= 55 && moraleEnd <= 75, `${moraleEnd.toFixed(1)} (lowest ${moraleMin.toFixed(1)}, last month ${moraleTrend >= 0 ? '+' : ''}${moraleTrend.toFixed(1)})`],
  ['resignations 4–20% of headcount a year', resignRate >= 0.04 && resignRate <= 0.2, `${(resignRate * 100).toFixed(1)}% (${g.stats.resigned ?? 0} left, ${staffNow.filter((c) => c.notice).length} on notice, avg headcount ${avgHead.toFixed(0)})`],
];
console.log(`\nP&L of the closed months: ${[...lines].sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${k$(v)}`).join(', ')}`);
console.log(
  `legs ${s.legs}, on time ${((100 * s.onTime) / Math.max(1, s.legs)).toFixed(1)}%, cancelled ${s.cancelled}, contracts ${tally.accepted} signed (${tally.countered} countered), ` +
    `done ${s.contractsDone}, decisions ${s.decisions ?? 0}, sub-chartered ${s.subchartered ?? 0}, reliable ${g.company.reputation.reliable.toFixed(1)}, ` +
    `fleet ${Object.values(g.fleet).map((a) => typeOf(a.typeId).short).join('+')}, crew ${Object.keys(g.crew).length}, messages ${msgCount}`,
);
{
  // v0.26 the counters' outcomes: signed price over the round-one asking price, and the deals lost while haggling.
  const won: number[] = [];
  let lost = 0;
  for (const [id, base] of negBase) {
    const k = Object.values(g.contracts).find((c) => c.offerId === id);
    if (k) won.push((k.product.kind === 'wet' ? k.product.ratePerBH : k.product.kind === 'charter' ? k.product.price : k.product.rentPerMonth) / base);
    else if (g.offers[id]?.status !== 'open' && g.offers[id]?.status !== 'countered') lost++;
  }
  won.sort((a, b) => a - b);
  const avg = won.reduce((a, b) => a + b, 0) / Math.max(1, won.length);
  const q = (x: number) => ((won[Math.min(won.length - 1, Math.floor(x * won.length))] ?? 1) - 1) * 100;
  console.log(`counters: ${negBase.size} sent, ${won.length} signed at avg ${((avg - 1) * 100).toFixed(1)}% (p10 ${q(0.1).toFixed(1)}%, p90 ${q(0.9).toFixed(1)}%), ${lost} lost`);
}
console.log(`decisions answered: ${[...tally.decKinds].sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${v}`).join(', ') || 'none'}`);
console.log(`uncovered at departure (held for crew): ${[...heldBy].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
console.log(`cancelled legs by reason: ${[...cancels].sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${v}`).join(', ') || 'none'}`);
for (const e of errors.slice(0, 3)) console.log(e);
// Soft target (information): the ladder in practice, a widebody signed with a job inside the year.
console.log(`ladder: widebody signed ${dayOf(tally.wideSigned)}; tour series / troop rotations signed ${tally.longLead}`);
console.log(botLadderReport(g));
// v0.16 balance: the sales desk and the bank in numbers (scripts/bot/report016.ts).
console.log(botSalesFinanceReport(g));
console.log(botMarketReport(g));
{
  const by: Record<string, number> = {};
  for (const w of pipeOutcome.values()) by[w] = (by[w] ?? 0) + 1;
  const seen = offerTally.pipeline;
  const looked = pipeOutcome.size;
  console.log(`v0.16 pipeline offers: ${seen} {${Object.entries(offerTally.pipeArch).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}} · outcomes {${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || '-'}} · never looked at ${Math.max(0, seen - looked)}`);
}
// v0.12.1 world tours offered, signed and flown (the same crew all the way round?).
tourReport(g);
// v0.16 far routes offered and signed (scripts/bot/clients.ts).
console.log(botFarRouteReport());
if (ROUTES || Object.keys(g.network?.routes ?? {}).length) console.log(botNetworkReport(g));
{
  // v0.7.1 Crew Control: ladder stages, fixes by kind, jets and their share of revenue (soft targets, §16).
  const fixes = [...tally.crewFixes].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  const jetShare = revenueY ? (s.jetSpend ?? 0) / revenueY : 0;
  console.log(`crew control: amber ${s.crewAmber ?? 0}, red ${s.crewRed ?? 0} (out of hours ${g.stats.v09?.oohRed ?? 0}), fixes {${fixes}}, jets ${s.jets ?? 0} ${k$(s.jetSpend ?? 0)} (${(jetShare * 100).toFixed(2)}% of revenue) · short-notice offers passed over ${tally.shortSkipped}, widebody general work capped ${tally.wideCapped}, leases without a job ${tally.leaseNoJob}`);
  // v0.23.1 --adjust: how often a later report time was offered and taken, why not, and what came to light.
  if (ADJUST) {
    const adj = g.opsx?.adjusted ?? [];
    console.log(`log a later report: offered ${adjustStats.offered}, applied ${adjustStats.applied}, on record ${adj.length} (found ${adj.filter((a) => a.found).length}, to be found ${adj.filter((a) => !a.found && a.foundAt !== undefined).length}) · not offered: ${[...adjustStats.why].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${n}× ${k}`).join('; ') || 'none'}`);
  }
  // v0.12.1 crew riding our own flights instead of airline tickets.
  console.log(`own-flight rides: ${tally.ownRides} crew on ${tally.ownRideLegs} passenger flights, ${tally.emptyRides} on empty legs · airline tickets ${k$(-[...g.finance.history.map((h) => h.lines), g.finance.current.lines].reduce((n, l) => n + (l.deadhead ?? 0), 0))} (all months)`);
  softTargets.push(['jets ≤ 8 a year and ≤ 1% of revenue', (s.jets ?? 0) * (365 / days) <= 8 && jetShare <= 0.01, `${s.jets ?? 0} jets, ${k$(s.jetSpend ?? 0)}`]);
  {
    const l = [...toldLeads].sort((a, b) => a - b);
    const med = l.length ? l[Math.floor((l.length - 1) / 2)] : 0;
    const q = [...toldPlan].sort((a, b) => a - b);
    console.log(`red alarms first told (h before departure): n ${l.length}, median ${med.toFixed(1)}, worst ${(l[0] ?? 0).toFixed(1)}, ≥ 24 h ${l.filter((x) => x >= 24).length} · not a late change: n ${q.length}, median ${(q[Math.floor((q.length - 1) / 2)] ?? 0).toFixed(1)}, worst ${(q[0] ?? 0).toFixed(1)} · early heads-ups ${headsUps}`);
  }
  if (REDWHY) console.log(`red alarms by cause: ${[...redCauses].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}`);
  softTargets.push(['red crew shortages ≤ 12 a year', (s.crewRed ?? 0) * (365 / days) <= 12, `${s.crewRed ?? 0} red (${g.stats.v09?.oohRed ?? 0} out of hours), ${s.crewAmber ?? 0} amber`]);
}
// v0.5.1 client paint: jobs in the paint shop, and what paint cost net of the clients' share (all months incl. the open one).
{
  const jobs = Object.values(g.maintenance).filter((m) => m.kind === 'paint' && m.status !== 'cancelled');
  const paid = [...g.finance.history, g.finance.current].reduce((s, st) => s + (st.lines.paint ?? 0), 0);
  const back = paintBack;
  const rev = revenueY || 1;
  console.log(`paint: ${tally.paintOffers.length} deals with client paint (${tally.paintOffers.join(', ') || '-'}); paint-shop visits ${jobs.filter((m) => m.paint?.phase === 'in').length} in / ${jobs.filter((m) => m.paint?.phase === 'out').length} out; paint ${k$(paid)}, reimbursed ${k$(back)}, net ${k$(paid + back)} (${(((paid + back) / rev) * 100).toFixed(1)}% of revenue)`);
}
console.log(
  `crew v0.6: morale ${moraleEnd.toFixed(1)} (min ${moraleMin.toFixed(1)}, month trend ${moraleTrend >= 0 ? '+' : ''}${moraleTrend.toFixed(1)}), resigned ${g.stats.resigned ?? 0}, hired back ${tally.rehired}, ` +
    `classes booked ${tally.classesBooked} done ${g.stats.conversions ?? 0}, extra-crew duties ${dutiesFlown ? ((100 * dutiesExtra) / dutiesFlown).toFixed(1) : '0'}% of ${dutiesFlown}, paid extras ${tally.paidExtra}, ` +
    `policies [${tally.policyChanges.join(', ') || '-'}], government invoices late ${govLate}/${gov.length}`,
);
{
  // v0.7 lines: the ladder, the market, deliveries, refits and leases.
  const granted = Object.entries(g.company.approvalsAt ?? {}).filter(([, t]) => (t ?? 0) > g.started).map(([id, t]) => `${id} day ${Math.floor(((t ?? 0) - g.started) / DAY)}`);
  const tl = Object.values(g.stats.techDisp ?? {}).reduce((a, [d, f]) => [a[0] + d, a[1] + f], [0, 0]);
  const td = [...TDR].sort((a, b) => a - b);
  console.log(`technical reliability (90 days, weekly): min ${td[0] ?? '-'}% median ${td[Math.floor(td.length / 2)] ?? '-'}% max ${td.at(-1) ?? '-'}% · year ${tl[0] ? (100 * (1 - tl[1] / tl[0])).toFixed(1) : '-'}% (${Math.round(tl[1])} technical failures in ${Math.round(tl[0])} departures)`);
  {
    const sum = (k: 'maintenance' | 'checks') => [...g.finance.history, g.finance.current].reduce((x, st) => x + (st.lines[k] ?? 0), 0);
    const aogs = Object.values(g.maintenance).filter((m) => m.kind === 'AOG').length;
    console.log(`maintenance programme ${pmLevel(g)}: maintenance ${k$(sum('maintenance'))}, checks ${k$(sum('checks'))}, AOGs ${aogs}`);
  }
  console.log(`ladder record: ${[...REC].map(([id, r]) => `${id} first met day ${r.first ?? 'never'} (met on ${r.ok} of ${r.n} days)`).join(' · ')}`);
  console.log(`ladder v0.7: filed [${tally.filed.join(', ') || '-'}], granted [${granted.join(', ') || '-'}], pending [${g.company.pendingApprovals.map((p) => `${p.id}${p.waiting ? ' (waiting)' : ''}`).join(', ') || '-'}], findings ${s.findings ?? 0}`);
  const byMonth = new Map<number, number>();
  for (const x of seenMarket.values()) byMonth.set(x.month, (byMonth.get(x.month) ?? 0) + 1);
  const mk = [...seenMarket.values()];
  console.log(`market: ${mk.length} offers (${[...byMonth.values()].join('/')} per month), ${mk.filter((x) => x.teaser).length} teasers, ${mk.filter((x) => x.newBuild).length} new-build; signed [${tally.signed.join(', ') || '-'}]`);
  console.log(`deliveries: ${s.deliveries ?? 0} handed over (${abroad.size} abroad), ferry legs ${ferryLegs.size} (${ferryBH.toFixed(1)} BH), delivery-crew airline tickets ${dhDelivery.size}, waits ${s.deliveryWaitDays ?? 0} days (longest ${maxWait.toFixed(0)}), wait hires ${tally.waitHires}`);
  const refitCost = [...g.finance.history, g.finance.current].reduce((x, st) => x + (st.lines.refit ?? 0), 0);
  const retCost = [...g.finance.history, g.finance.current].reduce((x, st) => x + (st.lines.leaseReturn ?? 0), 0);
  console.log(`refits: ${s.refits ?? 0} done [${tally.refits.join(', ') || '-'}] ${k$(refitCost)}; leases: ${s.leaseExtensions ?? 0} extended, ${s.leaseReturns ?? 0} returned ${k$(retCost)}`);
  {
    // v0.7.4 client cabin requests: offered, signed with the cabin on, reconfigurations done (client-paid).
    const offered = Object.values(g.offers).filter((o) => o.cabin).length + Object.values(g.contracts).filter((c) => c.cabin).length;
    const signed = Object.values(g.contracts).filter((c) => c.cabin?.accepted);
    const mx = Object.values(g.maintenance).filter((m) => m.clientCabin && m.status === 'done');
    console.log(`v0.7.4: client cabin requests seen ${offered}, signed with the cabin ${signed.length}, reconfigurations done ${mx.length} (${k$(mx.reduce((a, m) => a + m.cost, 0))}, client share invoiced on completion)`);
  }
  softTargets.push(['ladder: widebody ops filed by day 200, a widebody signed by day 365 (≥ 4 of seeds 1–6)', tally.filed.some((f) => f.startsWith('widebody ') && Number(f.split(' day ')[1]) <= 200) && tally.wideSigned !== null, `filed ${tally.filed.find((f) => f.startsWith('widebody ')) ?? 'never'}; signed ${dayOf(tally.wideSigned)}`]);
  softTargets.push(['delivery pilots on airline deadheads (when handed over abroad)', abroad.size === 0 || dhDelivery.size > 0, `${dhDelivery.size} tickets for ${abroad.size} abroad`]);
  // v0.7.2 crew rules & fleet.
  // v0.12.1 approvals at departure and widebody timing.
  const grantDay = g.company.approvalsAt?.widebody !== undefined && g.company.approvals.includes('widebody') ? Math.floor((g.company.approvalsAt.widebody - g.started) / DAY) : null;
  const ccqClasses = Object.values(g.classes ?? {}).filter((k) => k.course === 'ccq' && k.status !== 'cancelled').length;
  console.log(`v0.12.1: legs stopped at the gate for an approval ${s.gateStopped ?? 0}, approval decisions ${[...tally.decKinds].filter(([k]) => k.startsWith('approvalLate')).reduce((n, [, v]) => n + v, 0)} · widebody signed ${tally.wideSigned === null ? 'never' : `day ${Math.floor((tally.wideSigned - g.started) / DAY)}`}, home ${wideHome === null ? 'never' : `day ${wideHome}`}, Widebody operations ${grantDay === null ? 'not held' : `day ${grantDay}`}, first widebody revenue leg ${wideFirstRev === null ? 'never' : `day ${wideFirstRev}`} · CCQ classes ${ccqClasses}`);
  // Player bot round: how the game was played (scripts/playstyle.ts, the same measures as on a player's save).
  {
    const ps = measure(g, `bot ${seed}`);
    const pc = (x: number) => `${Math.round(x * 100)}%`;
    console.log(`play style: signed ${ps.signed} (${ps.perMonth.toFixed(1)}/month; ${Object.entries(ps.byKind).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ')}), lead ${Object.entries(ps.byLead).map(([k, n]) => `${k} ${n}`).join(', ')}, short ${pc(ps.shortShare)}, urgent ${pc(ps.urgentShare)}; sub-out ${ps.subOut} legs; crew/ac ${ps.crewPerAc.toFixed(1)}, sets/ac ${ps.setsPerAc.toFixed(1)} of ${ps.setsNeededPerAc.toFixed(1)}; hires ${ps.hires} (${ps.hiresAfterSign} ≤7 d after a signing); stacked on base ${ps.stacked}, running/ac ${ps.concurrentPerAc.toFixed(2)}`);
    console.log(idleLine());
    console.log(farTravelLine());
    console.log(`split tickets (one trip or set, one departure, two bookings): ${splitTickets.size}${[...splitTickets.values()].slice(0, 6).map((x) => `\n    ${x}`).join('')}`);
    if (PLAYER) console.log(`player: hand-overs ${playerTally.subleases} trips (${playerTally.subLegs} legs, cost ${Math.round(playerTally.subCost / 1000)}k, still billed ${Math.round(playerTally.subBill / 1000)}k), signed short-notice ${playerTally.shortSigned}, calls ${playerTally.callsSigned}, crew-short ${playerTally.crewShortSigned}; hires: at signing ${playerTally.signHires}, round-up ${playerTally.roundUps}, busy-month ${playerTally.peakHires}; class plans ${playerTally.classPlans} (${playerTally.classPeople} people)`);
  }
  console.log(`v0.7.2: sub-chartered legs ${s.subchartered ?? 0} (reliability ${s.subHit ?? 0}), C-checks at hubs [${tally.cHubs.join(', ') || '-'}], ferry+ticket cost ${Math.round(tally.hubTravel / 1000)}k, ferry legs ${checkLegs.size}, captains as FO ${s.asFo ?? 0}, multi-type cabin hires ${tally.multiHires}, early returns ${s.earlyReturns ?? 0}, sales ${s.sales ?? 0}`);
  // v0.7.3 in-flight rest & EASA.
  {
    const aug = Object.values(g.duties).filter((d) => d.augment > 0);
    const cls = [1, 2, 3].map((k) => aug.filter((d) => restOf(g, g.pairings[d.pairingId]?.aircraftId ?? null).fc?.cls === k).length);
    const notPossible = aug.filter((d) => !d.legacyRest && restPlan(g, d.id)?.ok === false).length;
    const extraCc = aug.filter((d) => (d.restExtra ?? 0) > 0).length;
    console.log(`v0.7.3: augmented duties flown ${augSeen.size}, standby crew-days held ${sbySeen.size}, in the state ${aug.length} (3P ${aug.filter((d) => d.augment === 1).length} / 4P ${aug.filter((d) => d.augment === 2).length}; class 1 ${cls[0]} / 2 ${cls[1]} / 3 ${cls[2]}), rest plans not possible ${notPossible}, extra cabin crew for rest ${extraCc}, extensions ${s.extensions ?? 0}, splits ${s.splits ?? 0}, standby call-ins ${s.standbyCalls ?? 0}, delayed reports ${s.delayedReports ?? 0}, rest refits [${tally.restRefits.join(', ') || '-'}], 4 pilots for a short cruise ${tally.aug4}, discretion reports ${s.discretionReports ?? 0}`);
  }
  if (WIDE && AUG) {
    softTargets.push(['augmented duties ≥ 20 on --wide --aug seeds 1–3 (v0.7.3)', augSeen.size >= 20 * (days / 365), `${augSeen.size} flown`]);
    softTargets.push(['the rest-plan check covers ≥ 1 duty (v0.7.3)', augSeen.size >= 1, `${augSeen.size} augmented duties checked`]);
  }
  softTargets.push(['standby call-ins ≥ 3 a year (v0.7.3)', (s.standbyCalls ?? 0) >= 3 * (days / 365), `${s.standbyCalls ?? 0} call-ins, ${sbySeen.size} standby crew-days`]);
  targets.push(['C-check ferries: 0 illegal duties', illegalAtCheck === 0, `${checkLegs.size} legs, ${illegalAtCheck} illegal`]);
  // v0.7.1 runs end at 90–97 from a 60 start; sub-chartering (F3) may take a few points of it.
  softTargets.push(['reliability ends ≥ 85 (v0.7.1: 90–97)', g.company.reputation.reliable >= 85, `${reliable0.toFixed(1)} → ${g.company.reputation.reliable.toFixed(1)} (sub-charters ${s.subHit ?? 0})`]);
  softTargets.push(['month-end cash ≥ 0 and the year ends ≥ 0 (v0.7.1 seed 6: −2657k low)', minCash >= 0 && g.company.cash >= 0, `month-end low ${k$(minCash)}, end ${k$(g.company.cash)}`]);
  softTargets.push(['captains as FO ≤ 24 duties a year', (s.asFo ?? 0) <= 24 * (days / 365), `${s.asFo ?? 0}`]);
  targets.push(['delivery ferries: 0 illegal duties, no wait > 30 days', illegalAtFerry === 0 && maxWait <= 30, `${ferryLegs.size} legs, ${illegalAtFerry} illegal, longest wait ${maxWait.toFixed(0)} days`]);
}
{
  // v0.8 (UPDATE-0.8.md §13).
  const v8 = g.stats.v08 ?? { lostToRival: 0, subIn: 0, dryLeases: 0, dryMonths: 0, worldEvents: 0, closuresHit: 0, legsRerouted: 0, legsFm: 0, warRiskPaid: 0, injunctions: 0, whiteouts: 0, levelUps: 0, feesWaived: 0 };
  const lv = { unhappy: 0, new: 0, known: 0, trusted: 0, partner: 0 } as Record<string, number>;
  for (const c of Object.values(g.clients)) lv[c.level ?? 'new']++;
  const lw = v8.lostWhy ?? { cheaper: 0, closer: 0, sooner: 0 };
  const byRival = Object.entries(v8.subByRival ?? {}).map(([id, n]) => `${g.rivals.find((r) => r.id === id)?.name ?? id} ${n}`).join(', ');
  const types = [...tally.types.entries()].sort().map(([k, n]) => `${k} ${n}`).join(' ');
  let dryIncome = 0;
  for (const st of [...g.finance.history, g.finance.current]) dryIncome += st.lines.leaseIncome ?? 0;
  console.log(
    `v0.8: levels U/N/K/T/P ${lv.unhappy}/${lv.new}/${lv.known}/${lv.trusted}/${lv.partner} · standing Est. ${dayOf(v8.establishedAt ?? null)}, Resp. ${dayOf(v8.respectedAt ?? null)} · types ${types || '-'} · ` +
      `lost to rivals ${v8.lostToRival} (cheaper ${lw.cheaper}/closer ${lw.closer}/sooner ${lw.sooner}) · sub-charter out ${s.subchartered ?? 0} (${byRival || '-'}) in ${v8.subIn} · ` +
      `events ${v8.worldEvents} (closures hit ${v8.closuresHit}, legs rerouted ${v8.legsRerouted}, strike delays ${v8.strikeDelays ?? 0}, FM cancels ${v8.legsFm}, war-risk ${k$(v8.warRiskPaid)}, injunctions ${v8.injunctions}, whiteouts ${v8.whiteouts}) · ` +
      `phases by quarter ${phases.join('/')} · fuel ${fuelMin}–${fuelMax} · dry leases ${v8.dryLeases} (${v8.dryMonths} months, ${k$(dryIncome)}) · mixed-crew contracts ${mixedSeen.size} · fees waived ${v8.feesWaived} · runtime ${runSecs.toFixed(1)} s`,
  );
  softTargets.push(['Established by day 240 (≥ 5 of seeds 1–6, v0.8)', v8.establishedAt !== undefined && v8.establishedAt - g.started <= 240 * DAY, dayOf(v8.establishedAt ?? null)]);
  softTargets.push(['a Trusted client by day 365 (≥ 4 of seeds 1–6, v0.8)', trustedAt !== null, dayOf(trustedAt)]);
  softTargets.push(['a widebody signed (2–4 of seeds 1–6, v0.8)', tally.wideSigned !== null, dayOf(tally.wideSigned)]);
  softTargets.push(['≥ 1 offer lost to a rival with a reason (v0.8)', v8.lostToRival >= 1, `${v8.lostToRival}`]);
  softTargets.push(['a world event touching our flights (≥ 3 of seeds 1–6, v0.8)', v8.closuresHit + v8.legsRerouted + (v8.strikeDelays ?? 0) + (v8.warRiskPaid > 0 ? 1 : 0) > 0, `closures ${v8.closuresHit}, rerouted ${v8.legsRerouted}, strike delays ${v8.strikeDelays ?? 0}, war-risk ${k$(v8.warRiskPaid)}`]);
  softTargets.push(['a dry lease (≥ 2 of seeds 1–6, v0.8)', v8.dryLeases >= 1, `${v8.dryLeases}`]);
}
{
  // v0.9 (UPDATE-0.9.md §13): heads, achievements, slips, out of hours, discretion, jumbo loads.
  const v9 = g.stats.v09;
  const hs = g.heads ? Object.values(g.heads) : [];
  const unl = HEAD_IDS.map((id) => `${id} ${headUnlocked.has(id) ? `d${headUnlocked.get(id)}` : '–'}`).join(' ');
  const handled = hs.reduce((n, h) => n + h.handled, 0);
  const ach = Object.keys(g.achievements ?? {}).length;
  const slipOffers = slipSeen.size;
  const b744 = Object.values(g.fleet).filter((a) => a.typeId === 'b744').map((a) => a.id);
  let rev744 = 0;
  for (const c of Object.values(g.contracts)) if (c.aircraftIds.some((id) => b744.includes(id))) rev744 += c.invoiced ?? 0;
  const decided = [...tally.decisions.values()].reduce((a, b) => a + b, 0);
  // v0.9 fix (JUMBO=1): the 747's own year: what its contracts invoiced (fuel re-bills included) less its fuel where we
  // pay it, maintenance at $3K a block hour, $90K a month insurance and five crew sets on full salary.
  if (JUMBO && b744.length) {
    const t744 = typeOf('b744');
    // v0.9 fix: only the legs the 747 flew. Each contract's invoices (fuel re-bills included) are shared out over its
    // flown legs by block hours; the 747 keeps its legs' share, less its fuel where we pay it, maintenance at $3K a
    // block hour, $90K a month insurance and five crew sets on full salary.
    let bh = 0;
    let fuel = 0;
    const kBH = new Map<string, { all: number; ours: number }>();
    for (const l of legsFlown.values()) {
      const e = kBH.get(l.contractId) ?? { all: 0, ours: 0 };
      e.all += l.bh;
      if (b744.includes(l.aircraftId)) {
        e.ours += l.bh;
        bh += l.bh;
        const k = g.contracts[l.contractId];
        if (!k || k.product.kind !== 'wet') fuel += l.bh * t744.fuelTBH * g.market.fuelPrice;
      }
      kBH.set(l.contractId, e);
    }
    let inv = 0;
    let rebill = 0;
    const k744 = new Set<string>();
    for (const [id, e] of kBH) {
      if (!e.ours) continue;
      k744.add(id);
      const share = e.ours / Math.max(1e-9, e.all);
      inv += (g.contracts[id]?.invoiced ?? 0) * share;
      rebill += g.finance.receivables.filter((r) => r.contractId === id && /^Fuel re-billed/.test(r.desc)).reduce((n, r) => n + r.amount, 0) * share;
    }
    const ac = g.fleet[b744[0]];
    const sets = BAL.crewSetsPerAircraft * complement('b744', ac.cabin.total).reduce((n, r) => n + salaryFor(r, 'B747'), 0);
    const months = days / 30;
    const contrib = inv + rebill - fuel - bh * 3_000 - months * (90_000 + sets);
    console.log(`747 (JUMBO): ${bh.toFixed(0)} BH flown, contracts ${k744.size}, its legs invoiced ${k$(inv + rebill)}, fuel ${k$(fuel)}, maintenance ${k$(bh * 3_000)}, insurance ${k$(months * 90_000)}, crew sets ${k$(months * sets)} → contribution ${k$(contrib)}`);
    targets.push(['747 full-year contribution ≥ 0 (JUMBO, v0.9 fix)', contrib >= 0, k$(contrib)]);
    softTargets.push(['a crew change at a fuel stop flown (JUMBO; ≥ 2 of seeds 1–6)', (g.stats.v09?.slips ?? 0) >= 1, `${g.stats.v09?.slips ?? 0} (offers ${slipSeen.size})`]);
  }
  if (b744.length) {
    // v0.14 (--b744 or JUMBO=1) each 747's own margin since it joined, on the v0.14 type costs: its legs' share of their
    // contracts' invoices (fuel re-bills included) less its fuel where we pay it, maintenance (maintBH), C-check
    // reserves, insurance, rent and five crew sets. Target 10–20 % when busy.
    const t = typeOf('b744');
    for (const id of b744) {
      const ac = g.fleet[id];
      let bh = 0;
      let fuel = 0;
      const all = new Map<string, number>();
      const ours = new Map<string, number>();
      for (const l of legsFlown.values()) {
        all.set(l.contractId, (all.get(l.contractId) ?? 0) + l.bh);
        if (l.aircraftId !== id) continue;
        ours.set(l.contractId, (ours.get(l.contractId) ?? 0) + l.bh);
        bh += l.bh;
        const k = g.contracts[l.contractId];
        if (!k || k.product.kind !== 'wet') fuel += l.bh * t.fuelTBH * g.market.fuelPrice;
      }
      let rev = 0;
      const jobs: string[] = [];
      for (const [cid, b] of ours) {
        const share = b / Math.max(1e-9, all.get(cid) ?? 0);
        const r = ((g.contracts[cid]?.invoiced ?? 0) + g.finance.receivables.filter((x) => x.contractId === cid && /^Fuel re-billed/.test(x.desc)).reduce((n, x) => n + x.amount, 0)) * share;
        rev += r;
        const k = g.contracts[cid];
        jobs.push(`${k?.archetype ?? '?'} ${k?.requirements.minSeats ?? ''}s ${k?.product.kind ?? ''} ${b.toFixed(0)} BH ${k$(r)}`);
      }
      const months = Math.max(0, g.now - Math.max(ac.deliveredAt ?? 0, g.started)) / (30.44 * DAY);
      const rent = ac.ownership.kind === 'dryLeaseIn' ? ac.ownership.rentPerMonth * months : 0;
      const crewSets = BAL.crewSetsPerAircraft * complement('b744', ac.cabin.total).reduce((n, r) => n + salaryFor(r, 'B747'), 0) * months;
      const cRes = ((t.cCheck ?? 0) / Math.max(1, t.cCheckMonths)) * months;
      const cost = fuel + bh * t.maintBH + (t.insuranceMonth ?? 0) * months + rent + crewSets + cRes;
      const net = rev - cost;
      console.log(`747 ${ac.reg}: ${months.toFixed(1)} months, ${bh.toFixed(0)} BH (${(bh / Math.max(1e-9, months)).toFixed(0)}/month), revenue ${k$(rev)}, fuel ${k$(fuel)}, maintenance ${k$(bh * t.maintBH)}, C-check reserve ${k$(cRes)}, insurance ${k$((t.insuranceMonth ?? 0) * months)}, rent ${k$(rent)}, crew sets ${k$(crewSets)} → net ${k$(net)} (${rev > 0 ? ((net / rev) * 100).toFixed(1) : '–'} %)`);
      console.log(`  747 ${ac.reg} jobs: ${jobs.join(' · ')}`);
  }
  }
  console.log(
    `v0.9: heads unlocked ${unl} · hired ${hs.filter((h) => h.hired).length} · handled ${handled} (mistakes ${hs.reduce((n, h) => n + h.mistakes, 0)}, overridden ${hs.reduce((n, h) => n + h.overridden, 0)}) · ` +
      `achievements ${ach}/24 · slips ${v9?.slips ?? 0} (offers ${slipOffers}) · out of hours red ${v9?.oohRed ?? 0} amber ${v9?.oohAmber ?? 0} · ` +
      `discretion used ${v9?.discretionUsed ?? 0} (planned ${v9?.discretionPlanned ?? 0}) refused ${v9?.discretionRefused ?? 0} · jumbo loads ${v9?.jumboLoads ?? 0} (747 invoiced ${k$(rev744)}) · runtime ${runSecs.toFixed(1)} s`,
  );
  {
    // Alarm self-check: crew alarms confirmed vs withheld (the check disagreed), with the reasons of the withheld ones.
    const sc = g.selfCheck;
    const why = new Map<string, number>();
    for (const r of sc?.log ?? []) why.set(`${r.kind}: ${r.why}`, (why.get(`${r.kind}: ${r.why}`) ?? 0) + 1);
    console.log(`self-check: crew alarms confirmed ${sc?.confirmed ?? 0}, withheld ${sc?.withheld ?? 0}${why.size ? ` (last ${sc!.log.length}: ${[...why].map(([k, n]) => `${n}× ${k}`).join('; ')})` : ''}`);
    for (const r of (sc?.log ?? []).slice(0, 5)) console.log(`  withheld ${fmtDateTime(r.t)} ${r.title} — ${r.why}${r.evidence.length ? ` · ${r.evidence.slice(0, 3).join(' · ')}` : ''}`);
  }
  {
    // v0.11 Operations: the director's quiet share, disruptions, ramp inspections and audit findings by kind (whole run).
    const all: Record<string, number> = {};
    for (const y of Object.values(g.opsx?.counts ?? {})) for (const [k, v] of Object.entries(y)) all[k] = (all[k] ?? 0) + v;
    const keys = Object.keys(all).sort();
    const au = g.opsx?.audit;
    console.log(
      `v0.11 ops: pace ${g.director?.pace ?? '-'} · quiet days ${(quietShare(g) * 100).toFixed(0)} % (${g.director?.days?.quiet ?? 0} quiet / ${g.director?.days?.busy ?? 0} busy) · ` +
        `${keys.map((k) => `${k} ${all[k]}`).join(', ') || 'no events'} · audits ${au?.history.map(([t, a, b]) => `${fmtDateTime(t).slice(0, 6)} L1 ${a} L2 ${b}`).join('; ') || 'none'} · ` +
        `findings open ${(au?.findings ?? []).filter((f) => !f.closed).length} (started ${(au?.findings ?? []).filter((f) => !f.closed && f.started).length}, overdue ${(au?.findings ?? []).filter((f) => f.overdue && !f.closed).length}) · suspended ${au?.suspended ? 'yes' : 'no'}`,
    );
    softTargets.push(['quiet days 45–75 % (v0.11 director, Normal pace)', quietShare(g) >= 0.45 && quietShare(g) <= 0.75, `${(quietShare(g) * 100).toFixed(0)} %`]);
  }
  {
    // v0.14 Commercial: tenders by status, bids, wins (signed), trips and leads, crises by kind, money written off and back.
    const c = com(g);
    const st = c.stats ?? { bids: 0, won: 0, lost: 0, trips: 0, leads: 0, crises: 0, written: 0 };
    const by = (s: string) => c.tenders.filter((x) => x.status === s).length;
    const signed = c.tenders.filter((x) => x.result?.contractId).length;
    const kinds = ['strike', 'grounding', 'bankruptcy'].map((k) => `${k} ${c.crises.filter((x) => x.kind === k).length}`).join('/');
    const claims = c.crises.reduce((s2, x) => s2 + (x.claim?.paid ? x.claim.amount : 0), 0);
    const salesCost = [...g.finance.history, g.finance.current].reduce((s2, m) => s2 - (m.lines.sales ?? 0), 0);
    const crisisOffers = c.crises.reduce((s2, x) => s2 + ((g.world?.events ?? []).find((e) => e.id === x.eventId)?.offerIds.length ?? 0), 0);
    console.log(
      `v0.14 commercial: tenders ${c.tenders.length} (rounds ${Object.entries(c.rounds ?? {}).map(([k, v]) => `${k} ${v}`).join(', ') || '-'}; open ${by('open')}, closed ${by('closed')}, won ${by('won')}, lost ${by('lost')}, no bid ${by('noBid')}) · ` +
        `bids ${st.bids}, won ${st.won} (signed ${signed}; on another aircraft ${tenderResigned}), lost ${st.lost} · trips ${st.trips} (leads ${st.leads}) · crises ${st.crises} (${kinds}; ${crisisOffers} requests) · ` +
        `written off ${k$(st.written)}, claims paid ${k$(claims)} · sales and travel ${k$(salesCost)}`,
    );
  }
  {
    // v0.14 offers per week by standing and source, the ordinary offers' markets and fleet fit, presence by month.
    const names = ['Newcomer', 'Established', 'Respected'];
    const lines = names.map((n, i) => {
      const d = offerTally.days[i];
      if (!d) return null;
      const by = offerTally.by[i];
      const tot = Object.values(by).reduce((a, b) => a + b, 0);
      return `${n} ${d} d: market ${(((by.market ?? 0) * 7) / d).toFixed(1)}/wk, all ${((tot * 7) / d).toFixed(1)}/wk {${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ')}}`;
    }).filter(Boolean);
    const nMarket = offerTally.by.reduce((a, b) => a + (b.market ?? 0), 0);
    console.log(`v0.14 offers: ${lines.join(' · ')} · calls ${offerTally.calls} · ordinary fleet-fit ${nMarket ? Math.round((offerTally.fit / nMarket) * 100) : 0} % · markets ${Object.entries(offerTally.markets).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    if (offerTally.presence.length && Object.keys(offerTally.presence[0][1]).length) {
      const ids = Object.keys(offerTally.presence[offerTally.presence.length - 1][1]);
      console.log(`v0.14 presence by month: ${['month', ...ids].join(' ')}`);
      for (const [mk, p] of offerTally.presence) console.log(`  ${mk} ${ids.map((k) => String(Math.round(p[k] ?? 0)).padStart(3)).join(' ')}`);
    }
  }
  targets.push(['discretion never planned (v0.9)', (v9?.discretionPlanned ?? 0) === 0, `${v9?.discretionPlanned ?? 0}`]);
  targets.push(['runs in ≤ 20 s (v0.9 hard limit)', runSecs <= 20, `${runSecs.toFixed(1)} s`]);
  softTargets.push(['≥ 3 heads unlocked (v0.9; ≥ 5 on 3 seeds)', headUnlocked.size >= 3 * Math.min(1, days / 365), `${headUnlocked.size}`]);
  softTargets.push(['heads take ≥ 40 % of the routine decisions (v0.9)', handled + decided === 0 || handled / (handled + decided) >= 0.4, `${handled} of ${handled + decided}`]);
  softTargets.push(['achievements 6–14 (v0.9)', ach >= 6 && ach <= 14, `${ach}`]);
}
{
  // v0.9 §R roster planning (UPDATE-0.9.md §R.12).
  const r = g.stats.v09?.roster;
  if (r) {
    const months: number[] = [];
    for (const c of Object.values(g.crew)) for (const n of Object.values(c.offMonths ?? {})) months.push(n);
    const avg = months.length ? months.reduce((a, b) => a + b, 0) / months.length : 0;
    const sby = r.sbyHome + r.sbyHotel + r.asby + r.res;
    const free = sby + r.otherDays;
    const all = r.offDays + r.leaveDays + r.flying + free;
    const fixes = [...tally.crewFixes.values()].reduce((a, b) => a + b, 0);
    const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
    console.log(
      `roster: days off/crew-month ${avg.toFixed(1)} (min 7, <7: ${r.monthsLow} of ${r.months}) · leave ${(r.leaveDays / Math.max(1, months.length)).toFixed(1)} · standby ${pct(sby, all)}% of days (home ${pct(r.sbyHome, all)} · hotel ${pct(r.sbyHotel, all)} · airport ${pct(r.asby, all)} · reserve ${pct(r.res, all)}) · ` +
        `standby share of free days ${pct(sby, free)}% · call-outs ${r.callOuts} (crew fixes ${fixes}) · max recovery gap ${r.maxRecGapH} h · offBroken ${r.offBroken} · moved ${r.offMoved ?? 0} · swapped ${r.offSwaps ?? 0} · bought back ${r.offBought ?? 0} (${Math.round((r.offBoughtPaid ?? 0) / 1000)}k) · crew-days home/hotel/airport/reserve ${r.sbyHome}/${r.sbyHotel}/${r.asby}/${r.res} · years <96: ${r.yearsLow ?? 0} of ${r.years ?? 0}`,
    );
    // v0.18.1 annual leave by request.
    const lv = g.stats.leave;
    if (lv) console.log(`leave requests: asked ${lv.asked} · approved ${lv.approved} · declined ${lv.declined} (peak ${lv.peak}, share ${lv.share}, by you ${lv.byYou}) · withdrawn ${lv.withdrawn} · trips home/back inside leave ${lv.tripsHome ?? 0}/${lv.tripsBack ?? 0} · leave days a crew-year ${((12 * r.leaveDays) / Math.max(1, months.length)).toFixed(1)}`);
    // v0.9 fix: how evenly flying is shared (last closed month, per family and role, crew on the books all month).
    const lastMk = monthKey(g.now) - 1;
    const mid = fromUTC(Math.floor(lastMk / 12), (lastMk % 12) + 1, 15);
    const groups = new Map<string, number[]>();
    for (const c of Object.values(g.crew)) {
      if (c.hired > mid - 15 * DAY || c.notice || c.blocks?.some((b) => b.to > mid - 15 * DAY && b.from < mid + 15 * DAY)) continue;
      const k = `${c.ratings[0]} ${c.role}`;
      groups.set(k, [...(groups.get(k) ?? []), crewMonth(g, c.id, mid).flying]);
    }
    let worst = 0;
    let worstK = '-';
    const spreadTxt: string[] = [];
    for (const [k, xs] of groups) {
      if (xs.length < 3 || Math.max(...xs) === 0) continue;
      const sp = Math.max(...xs) - Math.min(...xs);
      spreadTxt.push(`${k} ${Math.min(...xs)}–${Math.max(...xs)}`);
      if (sp > worst) [worst, worstK] = [sp, k];
    }
    console.log(`roster spread (flying days, ${fmtMonth(lastMk)}): ${spreadTxt.join(' · ') || '-'}`);
    if (WHYHELD) console.log(`morning bank at base (days by departures 05–10 local, per family): ${[...bankHist].sort((a, b) => a[0] - b[0]).map(([n, d]) => `${n}:${d}`).join(' ')}`);
    if (WHYHELD) console.log(`station wave at base 05–12 (days by departures, every family): today ${[...waveHist].sort((a, b) => a[0] - b[0]).map(([n, d]) => `${n}:${d}`).join(' ')} · as planned 13 days ahead (duties built) ${[...waveAhead].sort((a, b) => a[0] - b[0]).map(([n, d]) => `${n}:${d}`).join(' ')}`);
    // v0.9 round 4 (--whyheld): crew whose last closed year fell short of the 96 pro rata, with the count's parts.
    if (WHYHELD && r.years) {
      const y = yearOf(g.now) - 1; // the last December close (its early months may be pruned by now: offMonths keeps 13)
      const lows: string[] = [];
      for (const c of Object.values(g.crew)) {
        const v = crewMonth(g, c.id, fromUTC(y, 12, 15));
        if (v.year >= v.yearMin) continue;
        const off = Object.entries(c.offMonths ?? {}).filter(([k]) => Math.floor(+k / 12) === y).reduce((n, [, x]) => n + x, 0);
        const free = Object.entries(c.freeMonths ?? {}).filter(([k]) => Math.floor(+k / 12) === y).reduce((n, [, x]) => n + x, 0);
        lows.push(`${c.last} ${c.role} hired ${fmtDay(c.hired)} ${v.year}/${v.yearMin} (off ${off} leave+sick ${free} months ${Object.keys(c.offMonths ?? {}).filter((k) => Math.floor(+k / 12) === y).length})`);
      }
      console.log(`crew-years below 96 pro rata (${y}): ${lows.join(' · ') || 'none'}`);
      const lowM: string[] = [];
      for (const c of Object.values(g.crew)) for (const [k, n] of Object.entries(c.offMonths ?? {})) if (n < 7) lowM.push(`${c.last} ${c.role} ${fmtMonth(+k)} ${n} (hired ${fmtDay(c.hired)}, leave+sick ${c.freeMonths?.[+k] ?? 0})`);
      console.log(`crew-months below 7: ${lowM.join(' · ') || 'none'}`);
    }
    if (WHYHELD) for (const [k, xs] of offShare) {
      const q = (p: number) => [...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))];
      console.log(`off share ${k}: mean ${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)} p90 ${q(0.9).toFixed(2)} max ${Math.max(...xs).toFixed(2)} days>40% ${xs.filter((x) => x > 0.4).length}`);
    }
    softTargets.push(['roster: flying days spread ≤ 10 within a family and role (v0.9 fix)', worst <= 10, `${worst} (${worstK})`]);
    targets.push(['roster: no crew-month below 7 days off (v0.9)', r.monthsLow === 0, `${r.monthsLow} of ${r.months}`]);
    if (r.years) targets.push(['roster: no crew-year below 96 free days pro rata (v0.9 round 4)', !r.yearsLow, `${r.yearsLow ?? 0} of ${r.years}`]);
    targets.push(['roster: recovery gap ≤ 168 h (v0.9)', r.maxRecGapH <= 168, `${r.maxRecGapH} h`]);
    softTargets.push(['roster: average days off 8.5–10 (v0.9)', avg >= 8.5 && avg <= 10, avg.toFixed(1)]);
    softTargets.push(['roster: standby + reserve ≥ 85% of the free days (v0.9)', pct(sby, free) >= 85, `${pct(sby, free)}%`]);
  }
}
if (SEATLOG) console.log(`seats emptied (how far ahead): ${[...seatHist].sort().map(([k, n]) => `${k} ${n}`).join(' · ')}`);
console.log('\ntargets');
for (const [name, ok, val] of targets) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(38)} ${val}`);
for (const [name, ok, val] of softTargets) console.log(`  ${ok ? 'ok  ' : 'no  '}  ${name} — ${val}`);
process.exitCode = errors.length ? 2 : targets.every((c) => c[1]) ? 0 : 1;
