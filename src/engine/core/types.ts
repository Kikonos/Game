// Game state for BLOCK HOURS. Everything here is plain JSON (saved with lz-string).
// Shared contract between the engine modules and the UI: see docs/acmi/DESIGN.md §2.
// Builders may ADD optional fields in their own domain section; renames/removals go through the architect.

import type { CabinCrc, CabinLayout, RatingFamily } from '../../data/acmiTypes';
import type { FlightSched, NetworkState } from '../network/types';
// v0.19 scheduled routes (engine/network, docs/UPDATE-0.19.md §R).
export type * from '../network/types';
import type { ClientMarkId, LogoId } from '../../data/livery';
import type { CommercialState } from '../commercial/types';
import type { NegLogEntry, NegTerms } from '../contracts/negotiation';

export type { ClientMarkId, LogoId };

// ======================================================================
// Time
// ======================================================================

/** Integer game minutes since EPOCH (1 Jan 2000 00:00 UTC). The UI may hold fractional minutes. */
export type Minute = number;
/** year * 12 + month0 (UTC). */
export type MonthKey = number;

// ======================================================================
// Brand (kept from the airline game: AircraftArt, TailBadge and the livery picker use these)
// ======================================================================

export type TailStyle = 'solid' | 'split' | 'stripe' | 'sweep';

export type StickerKind = 'code' | 'titles' | 'logo';
export type StickerSide = 'fuselage' | 'fin';

/** v0.5.1: one sticker on the airframe. Position is a centre point in the frame of its side, so one livery fits every type. */
export interface StickerPlacement {
  /** Unique within the livery: 'code', 'titles', 'logo', 'logo2'. UI-made, not an engine id. */
  id: string;
  kind: StickerKind;
  side: StickerSide;
  /** fin: x = chord fraction LE (0) → TE (1), y = root (0) → tip (1), bilinear on the fin quad.
   *  fuselage: x = fraction of L from the nose tip (0) to the tail-cone end (1), y = fraction of H from the crown (0) to the belly (1).
   *  Omitted = auto (today's anchor for the scheme / the type's title band). */
  x?: number;
  y?: number;
  /** × the auto-fit size (1 = fits its zone). Clamped 0.3–3; beyond the airframe it is clipped like a sticker. */
  scale: number;
  /** Degrees clockwise on screen, −45…45. Default 0. */
  rotation?: number;
}

export interface LiveryText {
  /** Omitted = the default text: company code / name (client livery: client designator / name). */
  text?: string;
  /** Omitted = auto contrast. */
  color?: string;
  weight?: 500 | 700;
}

export interface LiveryLogo {
  /** 'mono' = monogram of `text` (1–3 letters) in a roundel; 'cm-' marks only in client liveries. */
  id: LogoId | ClientMarkId | 'mono';
  color: string;
  /** Second tone for two-tone logos; default = color. */
  color2?: string;
  text?: string;
}

/** v0.10 a fuselage stripe (cheatline): multiplied over the white art like every livery colour. */
export interface LiveryStripe {
  color: string;
  /** Centre height: share of the fuselage from the crown (0) to the belly (1). Ignored with `windows`. */
  y: number;
  /** Thickness: share of the fuselage height (0.02–0.3). */
  h: number;
  /** Follows the type's window line (centred on the windows) instead of `y`. */
  windows?: boolean;
  /** Sweeps up the tail cone into the fin. */
  sweep?: boolean;
}

/**
 * v0.10 body paint: every field optional, absent = the white fuselage and today's tail-coloured engines. The fin keeps
 * `primary` / `secondary`; the fuselage colours are independent of them.
 */
export interface LiveryBody {
  /** Whole fuselage. */
  color?: string;
  /** Belly below a split line: height as a share of the fuselage (crown 0 → belly 1), tilt −1…1 (+ = higher at the nose).
   *  v0.11 `windows`: the split sits just below the type's window line instead of `split` (every type its own);
   *  `line`: a thin accent line along the split (thickness as a share of the fuselage height, 0.005–0.06). */
  belly?: { color: string; split: number; tilt: number; windows?: boolean; line?: { color: string; h: number } };
  /** 0–3 stripes, drawn over the body and belly colours. */
  stripes?: LiveryStripe[];
  /** Nose and cockpit area. */
  nose?: string;
  /** Engines' own colour (absent: the tail colour, as before v0.10). */
  engines?: string;
  /** Ring on the engine intake lips (absent: the bare metal lip as drawn). */
  lip?: string;
  /** v0.11 a band under the cockpit from the nose tip aft to about the first door, below the belly split line, with an
   *  optional thin accent line under it. */
  noseBand?: { color: string; accent?: string };
  /** v0.11 a thin stripe across the fin a little above its root. */
  finRoot?: string;
  /** v0.11 bands across the fin (t root 0 → tip 1), over the tail scheme: national colours, a mid-fin band. */
  finBands?: { color: string; t0: number; t1: number }[];
  /** v0.11 the tail colour wrapped onto the rear fuselage under the fin, its front edge sweeping down and aft. */
  tailWrap?: string;
  /** v0.11 vertical stripes over the fuselage and the fin, alternating with the paint under them (w: share of the
   *  length). */
  vstripes?: { color: string; w: number };
  /** v0.11 the livery's logo, small, on each engine cowl. */
  engineLogo?: boolean;
  /** v0.11 the livery's logo, small, on the forward fuselage under the cockpit (ahead of door 1). */
  noseLogo?: boolean;
}

/** v0.11 the registration painted small on the rear fuselage (on by default, with the registry state's flag). */
export interface LiveryReg {
  hide?: boolean;
  noFlag?: boolean;
  /** On the lower fin instead of the rear fuselage. */
  at?: 'fin';
  /** The fleet number (the registration's last letters or digits) at the top of the fin. */
  fleet?: boolean;
  /** v0.10.2 the aircraft's name (when it has one) not painted under the cockpit windows. */
  noName?: boolean;
  /** Omitted = auto ink. */
  color?: string;
}

export interface Livery {
  primary: string;
  secondary: string;
  tail: TailStyle;
  /** v0.10 fuselage, nose and engine colours (absent = white fuselage as drawn). */
  body?: LiveryBody;
  /** v0.5.1. Plain airframe: no scheme colour areas, grey engine accents. Stickers still draw. */
  plain?: boolean;
  code?: LiveryText;
  titles?: LiveryText;
  logo?: LiveryLogo;
  /** v0.11 the registration on the rear fuselage. */
  reg?: LiveryReg;
  /** v0.11 the aircraft model ("BOEING 777-300ER") painted small: by the registration (default; 'rear' the same), under
   *  the forward windows, or not at all. */
  model?: 'rear' | 'forward' | 'off';
  /** Absent = legacy: [code auto on the fin, titles auto on the fuselage]. Present = exactly these draw (≤ 6). */
  stickers?: StickerPlacement[];
}

/** v0.5.1: the player's livery choice for one aircraft (undefined = 'company'). */
export type LiveryRef = 'company' | 'white' | { custom: Livery };

// ======================================================================
// Company
// ======================================================================

export type ApprovalId =
  | 'etops120' | 'etops180' | 'etops240' | 'augmented' | 'ulr' | 'iosa' | 'dg'
  | 'areaAfrica' | 'areaAsia' | 'areaAmericas' | 'un' | 'defence' | 'vip' | 'hajj' | 'polar' | 'cabinCargo'
  /** v0.7 the Ladder: widebody operations (one approval covers every widebody family). */
  | 'widebody';

export interface PendingApproval {
  id: ApprovalId;
  started: Minute;
  done: Minute;
  cost: number;
  /** v0.7: authority findings (+30 d each, max 2). */
  findings?: number;
  /** v0.7: due but waiting for this requirement (re-checked daily). */
  waiting?: string;
}

export interface Reputation {
  /** Dispatch reliability, on-time, crew quality (0–100). */
  reliable: number;
  /** Public/moral standing; deportation and grey work lower it (0–100). */
  clean: number;
}

export type HotelTier = 3 | 4 | 5;

export interface Policies {
  /** Extra cabin crew above the legal minimum on every flight (0–2). */
  extraCabin: number;
  hotelTier: HotelTier;
  /** Per diem level in % of the BAL per-role rates (80–150; 100 = market). */
  perDiemPct: number;
  /** Target deployment length before rotating crew home (weeks). */
  rotationWeeks: 4 | 5 | 6;
  /** Auto-roster new and changed flights. */
  autoRoster: boolean;
  /** Auto-plan A-checks (C-checks always need the player). */
  autoMaintenance: boolean;
  /** Let the auto-roster use "tight" duties (within 30 min of a limit). */
  allowTight: boolean;
  /** Buy short-notice positioning tickets automatically. */
  autoDeadhead: boolean;
  /**
   * v0.12.1 buy back a day off (crew/buyBack.ts): 'auto' the roster asks crew whose only blocker is a day off to work it
   * (paid, the day repaid later); 'ask' only from Crew Control; 'never'. load: ??= 'auto'.
   */
  buyBack?: BuyBackMode;
  /** v0.18.1 annual leave requests (crew/leave.ts). load: ??= defaults. */
  leave?: LeavePolicy;
}

/** v0.12.1 Settings › Buy back days off. */
export type BuyBackMode = 'auto' | 'ask' | 'never';

/** Department heads arrive in v0.6; the shape is reserved so saves stay compatible. */
export interface Department {
  id: 'commercial' | 'crewPlanning' | 'chiefPilot' | 'cabin' | 'technical';
  headName: string | null;
  skill: number;
  salary: number;
}

export interface Company {
  name: string;
  /** Two-character code painted on the tail. */
  code: string;
  /** Three-letter ICAO designator used in flight numbers. */
  icao: string;
  callsign: string;
  ceo: string;
  livery: Livery;
  homeBase: string;
  /** Registration prefix of the AOC state, e.g. 'CS-'. */
  regPrefix: string;
  cash: number;
  reputation: Reputation;
  approvals: ApprovalId[];
  pendingApprovals: PendingApproval[];
  /** v0.10.2 the ETOPS maintenance programme (a one-off CAMO set-up the ETOPS approvals need): started, ready, paid; `held` once done. Older saves: not set up. */
  etopsMx?: { started: Minute; done: Minute; cost: number; held?: true };
  /** v0.19.4 the ETOPS reliability programme (ops/etopsRel.ts): joined, in place from `ready`, the last month billed, left. Older saves: none. */
  relProg?: { started: Minute; ready: Minute; billed?: number; ended?: Minute };
  policies: Policies;
  departments: Department[];
  /** Next numeric flight number for own-designator flights. */
  nextFlightNo: number;
  /** v0.7: when each approval was granted. load: ??= {}, held ones ← g.started. */
  approvalsAt?: Partial<Record<ApprovalId, Minute>>;
  /** v0.8 company standing: 0 Newcomer · 1 Established · 2 Respected. load: ??= standingFor(g). */
  standing?: 0 | 1 | 2;
  /** v0.15 when the AOC was issued (a scenario steps into an established airline); absent = the game's start. */
  aocAt?: Minute;
  /** v0.16 the prestige ladder (contracts/prestige.ts): our level 1–4 and the visibility earned. load: ??= derived from history, never lowered. */
  prestige?: PlayerPrestige;
  /** v0.17 (UPDATE-0.17.md §H) the type families on our AOC (a new family needs a variation). load: ??= the fleet's families. */
  aocFamilies?: RatingFamily[];
  /** v0.17 AOC variations filed (granted or waiting). load: ??= [] */
  aocVariations?: AocVariation[];
  /**
   * v0.24 families whose crew, hired before the AOC gate (leasing/aoc.ts crewTypeBlock), were put to the player once
   * (keep them or let them go at no cost). Absent: none asked.
   */
  typeCrewAsked?: RatingFamily[];
  /**
   * v0.24 the fleet's preventive maintenance programme (ops/pm.ts): its level, the level before and when it changed
   * (the effects move over BAL.pm.rampDays). Absent: 'low', the approved programme's minimum (the behaviour before).
   * `at`: the factors in force when it changed (the ramp starts there; a record without it starts at `from`'s).
   */
  pm?: { level: PmLevel; from: PmLevel; since: Minute; billed?: number; at?: { delay: number; aog: number; deferred: number } };
  /** Crew bases besides the home base (crew/crewBase.ts): crew live there and go home there. Absent: home base only. */
  crewBases?: CrewBase[];
}

/** A permanent crew base away from home (crew/crewBase.ts). */
export interface CrewBase {
  code: string;
  opened: Minute;
}

/** v0.24 preventive maintenance: the approved minimum, an enhanced programme, an intensive reliability programme. */
export type PmLevel = 'low' | 'medium' | 'high';

// ======================================================================
// v0.16 client prestige ladder (UPDATE-0.16.md §B; contracts/prestige.ts)
// ======================================================================

/** 1 brochure work · 2 charter market · 3 national carriers and agencies · 4 majors and governments. */
export type Prestige = 1 | 2 | 3 | 4;
/** v0.16.1 a client's star rating 0–5 (the finer display of its prestige level; contracts/prestige.ts clientStars). */
export type Stars = 0 | 1 | 2 | 3 | 4 | 5;

export interface PlayerPrestige {
  level: Prestige;
  /** Visibility earned (block hours weighted by whom we flew for, contracts, fairs, tenders); never decays. */
  visibility: number;
  /** When each level was reached. */
  levelAt: Partial<Record<Prestige, Minute>>;
  /** The last stretch offer (one level up) made. */
  stretchAt?: Minute;
  /** v0.19.4 the last out-of-reach job (a taste of progression: a double-decker load) made (contracts/fleetFit.ts). */
  reachAt?: Minute;
  /** Set once when derived from an older save's history on load. */
  derived?: true;
}

// ======================================================================
// Fleet
// ======================================================================

export type Ownership =
  | { kind: 'owned'; bookValue: number; /** v0.7 */ newBuild?: boolean; /** v0.7.2 bought on the market: when, price and index (the sale cap in the first year). */ boughtAt?: Minute; boughtPrice?: number; boughtIndex?: number }
  | {
      kind: 'dryLeaseIn'; lessor: string; rentPerMonth: number; reservesPerFH: number; leaseStart: Minute; leaseEnd: Minute; /** B3: refundable deposit paid at signing. */ deposit?: number;
      /** v0.7: redelivery airport (load ??= homeBase); cabin at delivery (load ??= current); new-build; 120-day notice given. */
      returnSite?: string; deliveredLayout?: CabinLayout; newBuild?: boolean; noticeGiven?: boolean;
      /** v0.7: the market index the rent was set at (absent = 1); extensions move rent by the index since. */ index?: number;
      /** v0.14.1 an extension's rent, from the old lease end (`from`); applied then (rentPerMonth, index). */ nextRent?: { from: Minute; rent: number; index: number };
      /** v0.14.1 the rent before the last change, until `until` (the month of a change is billed at both). */ prevRent?: { until: Minute; rent: number };
      /** v0.16 finance: sold to the lessor and leased back (engine/finance leaseback): it was ours. */ leaseback?: true;
      /**
       * v0.17 (§E, §I, §K; leases signed in v0.17 only; older leases have none of these): the lessor's id; minimum hours
       * a month billed as reserves; the next reserves escalation; the half-life share at return (absent = 0.5); a letter of
       * credit in place of the cash deposit; the grade-D up-front reserves deposit; a short-term sublease from an airline;
       * our lessor rating at signing.
       */
      lessorId?: LessorId; minFH?: number; reservesEscAt?: Minute; halfLifeShare?: number; lc?: number; reservesDeposit?: number;
      spot?: { airline: string; base: string; /** v0.17 supply: the rent before a late return doubled it. */ rent?: number }; grade?: CreditGrade;
    };

/** v0.7: handover abroad and the delivery ferry home. */
export interface DeliveryInfo {
  site: string;
  /** 'ex-LATAM, Santiago (SCL)' / 'Tarmac Aerosave, Tarbes (LDE)'. */
  where: string;
  handover: Minute;
  ferryIds: string[];
  /** Ferry held for crew since (parking charged daily). */
  waitingSince?: Minute;
  arrived?: Minute;
  /** 48 h no-pilots warning given. */
  warned?: boolean;
}

export interface Cabin {
  /** Seats per class. */
  j: number;
  w: number;
  y: number;
  total: number;
  /** '180Y', '16J/251Y'… */
  label: string;
  layout: CabinLayout;
  /** v0.27.6 First class suites, inside `j` (CabinPreset.f). */
  f?: number;
  /** v0.27.6 the layout's cabin crew rest where it differs by cabin (CabinPreset.crc). */
  crc?: CabinCrc;
}

export interface MaintCounters {
  /** Flight hours since the last A-check. */
  fhSinceA: number;
  lastA: Minute;
  fhSinceC: number;
  lastC: Minute;
  /** 0–1 deferred defects backlog; raises AOG risk, cleared by checks. */
  deferred: number;
  /** B3: smallest C-check warning threshold already sent (days), and the last A-check no-slot warning. */
  cWarned?: number;
  aWarned?: Minute;
}

export type AircraftStatus = 'available' | 'flying' | 'maintenance' | 'aog' | 'delivering' | 'stored' | 'leasedOut';

export interface Aircraft {
  id: string;
  /** Registration, e.g. 'CS-TQA'. */
  reg: string;
  typeId: string;
  /** Optional nickname. */
  name?: string;
  /** v0.26 earlier registrations on our fleet, oldest first (`until`: when the new marks went on). Absent: never re-registered. */
  exRegs?: { reg: string; until: Minute }[];
  ownership: Ownership;
  builtYear: number;
  /** Total airframe flight hours and cycles. */
  hours: number;
  cycles: number;
  maint: MaintCounters;
  cabin: Cabin;
  /** Highest ETOPS this airframe is configured for (approval is company-wide). */
  etops: number;
  /** Airport where it is parked, or where the current flight departed from. */
  at: string;
  /** Flight currently being operated (off-blocks to on-blocks). */
  flightId: string | null;
  status: AircraftStatus;
  /** Active maintenance event while status is maintenance/aog. */
  maintId: string | null;
  /** Arrival on the AOC (status 'delivering' until then). */
  deliveredAt: Minute;
  /** v0.5.1: player's livery choice (undefined = 'company'). */
  livery?: LiveryRef;
  /** v0.10 airframe variant where the art shows one (engines, door layout; src/data/variants.ts); unset for other types. */
  variant?: string;
  /** v0.5.1: contract whose client livery is on the aircraft (set when the paint-in ends, cleared when the strip ends). Overrides `livery`. */
  paintedFor?: string;
  /** v0.6: extra crew above the legal minimum (unset = company default). */
  crewExtra?: CrewExtra;
  /** v0.30.8 deferred defects flying under the MEL (ops/defects.ts). */
  defects?: Defect[];
  /** v0.23.3 the airport the player positioned the aircraft to and where it still stands (cleared when it next leaves): it waits there, no ferry home. */
  parked?: string;
  /** v0.7: handover abroad and the delivery ferry (unset on v0.6 deliveries: handover at base, no ferry). */
  delivery?: DeliveryInfo;
  /** v0.17 (§G) the transition plan of a leased aircraft (records, check, registration, paint, acceptance). Absent on older deliveries. */
  induction?: Induction;
  /** v0.7: lease return booked (ferry + return check). */
  returning?: { site: string; maintId: string; ferryIds: string[]; quote: number; /** v0.7.2 early-return fee (posted when the return check starts). */ earlyFee?: number;
    /** v0.12.1 the lease end before an early return moved it (a slipped return check falls back to it). */ wasEnd?: Minute };
  /** @deprecated v0.7.3: read `rest` (kept for the migration). v0.7.2 bunks and crew rest seats. */
  crewRest?: { bunks: boolean; seats: number };
  /**
   * v0.7.3 pilots' and cabin crew's in-flight rest facilities. load: ??= migrateRest(ac). v0.7.4: only what is FITTED
   * (bunks, crew rest recliners); the curtained business / economy seats of the current cabin are always there on top
   * (restPlan.restOf / effectiveRest).
   */
  rest?: AcRest;
  /** v0.7.4 the rest model the facilities are stored in (2 = fitted only, bunks paired; set by the load migration). */
  restV?: 2;
  /** v0.7.2 daily block minutes [dayIndex, min], last 90 days. */
  bhDays?: [number, number][];
  /** v0.7.2 day index bhDays tracking began (game start or the first load of an older save). load: ??= today */
  bhSince?: number;
  /** v0.24 sold block minutes (revenue legs and their fuel stops) per UTC day [dayIndex, min], the last 400 days (ops/booked.ts). load: from the flights in the save */
  bookDays?: [number, number][];
  /** v0.24 day index the sold-flying record begins (game start, or the oldest leg an older save still holds). */
  bookSince?: number;
  /** v0.7.2 an agreed sale (closes with 'aircraft.sale'). */
  sale?: { buyer: string; price: number; agreed: Minute; closes: Minute; ferryIds?: string[] };
}

/** v0.7.3 kind of in-flight rest facility (UPDATE-0.7.3.md §2.1). v0.7.4 'ySeats': curtained economy seats (every aircraft). */
export type RestKind = 'fcrc' | 'ccrc' | 'ldmcr' | 'jSeats' | 'recliners' | 'ySeats';
/** v0.7.3 one in-flight rest facility (CS FTL.1.205(c)): class, kind and how many crew can rest in it at once. */
export interface RestFacility { cls: 1 | 2 | 3; kind: RestKind; places: number }
/** v0.7.3 pilots' (fc) and cabin crew's (cc) facilities; null = none. Both may be the same seats (jSeats / recliners). */
export interface AcRest { fc: RestFacility | null; cc: RestFacility | null }
/** v0.7.3 crew rest refits (ops/cabin.ts). */
export type RestRefitId = 'curtainJ' | 'recliners' | 'removeRecliners' | 'ldmcr' | 'fcrc' | 'overhead';

/** v0.6: crew above the legal minimum (per aircraft or contract): cabin 0–4, one spare pilot. */
export interface CrewExtra {
  cabin: number;
  pilot: 0 | 1;
}

// ======================================================================
// Clients, offers and contracts (B1)
// ======================================================================

export type ClientKind = 'airline' | 'tourOperator' | 'government' | 'agency' | 'sports' | 'music' | 'corporate' | 'broker' | 'operator';

export interface Client {
  id: string;
  name: string;
  kind: ClientKind;
  country: string;
  base: string;
  /** 0–1 chance of paying on the due date; the rest pay late (governments). */
  payReliability: number;
  /** Extra days late when they do pay late: [min, max]. */
  lateDays: [number, number];
  /** How much a low "clean" reputation puts them off (0–1). */
  cleanSensitivity: number;
  /** Relationship −100…100; grows with good work, drops with failures. */
  relation: number;
  /** v0.7.2 last offer title (no repeats). */
  lastTitle?: string;
  /** v0.8 relationship level (stored with hysteresis). load: ??= levelFor(g, c) */
  level?: ClientLevel;
  /** v0.8 contracts completed for them; first and last job (completion). load: from contracts */
  jobs?: number;
  firstJob?: Minute | null;
  lastJob?: Minute | null;
  /** v0.8 last 8 relation changes: [time, delta, plain reason]. load: ??= [] */
  log?: [Minute, number, string][];
  /** v0.8 small delays forgiven this month: [month, count]. */
  forgiven?: [MonthKey, number];
  /** v0.8 this client is a rival operator (sub-charter in). */
  rivalId?: string;
  /** v0.14 went into administration (commercial/crises.ts): no more work from it. */
  ceased?: Minute;
  /** v0.16 prestige level 1–4 (UPDATE-0.16.md §B.2). load: ??= from its seed, else by kind. */
  prestige?: Prestige;
  /** v0.16.1 star rating 0–5 shown for the level (contracts/prestige.ts). load: ??= from its seed, else derived. */
  stars?: Stars;
  /** v0.19 our own sales record (scheduled routes, own brand and tour operator): never in client lists or offers. */
  own?: true;
  /**
   * v0.24 when we first dealt with them in this save (an offer, a contract, a visit or a fair, any relation change):
   * the clients a sales trip can visit. load: ??= from the offers, contracts, leads, tenders and relation log in the save.
   */
  met?: Minute;
  /** v0.25 when our last visit to them took place (commercial/trips.ts): a visit soon after adds little. Absent in old saves. */
  lastVisit?: Minute;
  /** v0.25 the country's payment risk (contracts/clients.ts riskTier). load: ??= from the country, with its payment behaviour. */
  risk?: 'low' | 'high';
}

/** v0.8 client relationship level (contracts/relations.ts). */
export type ClientLevel = 'unhappy' | 'new' | 'known' | 'trusted' | 'partner';

export type Archetype =
  | 'seasonBase' | 'aogCover' | 'adhoc' | 'sports' | 'repatriation' | 'tourSeries' | 'troopRotation'
  // v0.7+
  | 'capacityLease' | 'hajj' | 'unRotation' | 'vip' | 'deportation' | 'evacuation' | 'humanitarian' | 'subcharterIn' | 'dryLeaseOut'
  // v0.8
  | 'medical' | 'musicTour' | 'antarctic'
  /** v0.19 a route contract of our own scheduled flying (engine/network): one per route and IATA season. */
  | 'scheduled'
  // v0.12.1 a round-the-world private-jet tour (Les Voyages de TMR's 'Tour du monde en avion privé'): one widebody,
  // one crew, three weeks.
  | 'worldTour';

export type Product =
  /** ACMI / wet lease: rate per block hour against a monthly minimum. Client pays fuel, fees, hotels. */
  | { kind: 'wet'; ratePerBH: number; mghPerMonth: number; excessRate: number; cycleFee: number; positioningBillable: boolean }
  /** Full charter: one price for the whole programme; we pay fuel, fees, hotels. */
  | { kind: 'charter'; price: number; depositPct: number; balanceDaysBefore: number; fuelEscalation: boolean; /** v0.9 jumbo loads: fuel billed after flying at the actual burn (not in `price`). */ fuelAtCost?: true }
  /** Dry lease out: monthly rent plus reserves; the lessee flies it. */
  | { kind: 'dry'; rentPerMonth: number; reservesPerFH: number };

export interface Requirements {
  minSeats: number;
  maxSeats?: number;
  layout?: CabinLayout;
  body?: 'narrow' | 'wide';
  /** Acceptable rating families (empty/undefined = any). */
  families?: RatingFamily[];
  /** Longest revenue sector (nm) and shortest runway (m) on the programme — precomputed for fit checks. */
  longestSectorNm: number;
  minRunwayM: number;
  /** ETOPS minutes needed on the planned routing (0 = none). */
  etops: number;
  approvals: ApprovalId[];
  /** Extra cabin crew above the legal minimum the client asks for. */
  extraCabin: number;
  /** No fuel stops allowed (VIP optics). */
  noTechStops?: boolean;
  /** v0.7: accepted cabin layouts (supersedes `layout` when set); premium seats J + W. */
  layouts?: CabinLayout[];
  minPremium?: number;
  /** v0.6: client pays pct of price/rate when we fly ≥ n extra cabin crew. */
  extraCabinPaid?: { n: number; pct: number; /** v0.6: USD per extra cabin crew member per block hour behind pct. */ perBH?: number };
  /** v0.8 mixed crew: the client provides n of `of` cabin crew; leads = its SCCM is the senior (our purser stays home). */
  clientCabin?: { n: number; of: number; leads: boolean };
  /** v0.8 no fuel at the far end: the range check uses 2 × the sector (Antarctica). */
  roundTrip?: boolean;
  /** v0.8 medical: stretchers on board (6 seats each). */
  stretchers?: number;
  /** v0.8 presidential: a spare pilot on every duty. */
  extraPilot?: 1;
  /** v0.8 presidential standards: delays over 30 min cost perDelay × 3 and relation. */
  standards?: 'vip';
}

/** A revenue leg the client wants flown (times are the client's scheduled departures). */
export interface LegTemplate {
  from: string;
  to: string;
  /** Scheduled departure (UTC minute). */
  dep: Minute;
  flightNo: string;
  pax?: number;
}

/** v0.27 a 'rest of summer' wet lease: 4–8 weeks of peak-season lift for an airline short of aircraft. */
export interface SummerLift {
  weeks: number;
  /** Why the client is short ('their A321neo deliveries are late'). */
  cause: string;
}

export type SchedulePattern =
  /** Explicit legs: ad hoc, sports, repatriation, tour series, troop rotation. */
  | {
      kind: 'legs';
      legs: LegTemplate[];
      /**
       * v0.12.1 the aircraft and its crew stay with the job from its first leg to its last (a world tour): one trip,
       * no hop home between legs, no other work in its gaps, the same crew all the way (crew/duties.ts buildTrips).
       */
      hold?: true;
    }
  /** Based at the client's station flying its rotations (season base, AOG cover). Flights roll out daily. */
  | {
      kind: 'base';
      base: string;
      /** Destinations rotated through (out-and-back from base). */
      dests: string[];
      /** First departure and last arrival window (UTC minutes). */
      from: Minute;
      to: Minute;
      /** Block hours per month the client plans (≈ MGH × 1.1). */
      targetBH: number;
      /** Local departure times (minutes after local midnight) of the daily waves. */
      waves: number[];
      /** Client flight-number prefix, e.g. 'NB'. */
      prefix: string;
      /** Contractual maintenance night every N days: the last wave is not flown (A-check window, DESIGN §5.1.6). */
      maintEvery: number;
    };

export interface Penalties {
  /** Cancel by us: [daysBeforeStart, fraction of contract value][], sorted by days descending. */
  cancelScale: [number, number][];
  /** Per departure delayed over 3 h, and per cancelled leg. */
  perDelay: number;
  perCancelledLeg: number;
}

export interface PaymentTerms {
  /** 'advance' = weekly in advance (commercial), 'arrears' = after the month, 'onCompletion' = charter balance. */
  basis: 'advance' | 'arrears' | 'onCompletion';
  /** Days after invoice when payment is due. */
  dueDays: number;
  depositPct: number;
}

export interface OfferEffects {
  reliable?: number;
  clean?: number;
  /** Crew morale delta for crews who fly it. */
  morale?: number;
}

export type OfferStatus = 'open' | 'countered' | 'accepted' | 'lost' | 'expired' | 'declined';

export interface ContractOffer {
  id: string;
  archetype: Archetype;
  clientId: string;
  /** Broker name when it came through a broker (commission applies). */
  broker?: string;
  title: string;
  blurb: string;
  product: Product;
  requirements: Requirements;
  pattern: SchedulePattern;
  start: Minute;
  end: Minute;
  created: Minute;
  expires: Minute;
  /** 'urgent' < 72 h lead, 'short' < 7 days. */
  urgency: 'normal' | 'short' | 'urgent';
  penalties: Penalties;
  payment: PaymentTerms;
  effects: OfferEffects;
  /** 0–1 risks shown as chips: late payment, disruption, politics, overflight/landing permit delay. */
  risk: { payment: number; disruption: number; politics: number; permit: number };
  /** Estimated revenue block hours and value at the asking price. */
  estBH: number;
  estValue: number;
  /** Hidden walk-away multiplier on the asking price (counters above it are refused). */
  floor: number;
  /** Player counter awaiting the client's reply. B1: aircraft chosen for it, and the client's answer once given. */
  counter?: {
    price: number; at: Minute; replyAt: Minute; aircraftIds?: string[];
    /** v0.5.2: 'halfway' = the client met us halfway (`offer`, now the price on the table). */
    result?: 'accepted' | 'refused' | 'halfway' | 'condition' | 'threat' | 'walked';
    /** v0.5.1: paint on (default) or off. */ paint?: boolean;
    /** v0.5.2: expiry minutes left when sent (the clock is paused while the counter is pending), and the client's halfway price. */
    left?: number; offer?: number;
    /** v0.12.1 the cabin choice and the client-paid extra crew sent with the counter. */
    cabin?: boolean; crewExtra?: CrewExtra;
    // ---------- v0.26 negotiation (contracts/negotiation.ts). load: round ??= 1, base ??= the asking price, table ??= halfway ----------
    /** Our proposal's round (1–3), the round-one asking price every round compares against, and the terms we traded. */
    round?: number; base?: number; terms?: NegTerms;
    /** The offer's own terms before any round (applyTerms starts from them). */
    orig?: { mgh?: number; pos?: boolean; cancel: [number, number][]; /** v0.28.2 the original start (a proposal may move the dates). */ at?: Minute };
    /** The client's proposal on the table (their price and terms are then on the offer: a signing takes them as final). */
    theirs?: { price: number; terms?: NegTerms }; table?: boolean;
    /** The client's mood 0–1, the rounds so far, a rival's name that signs at the deadline, and a bold ask taken. */
    mood?: number; log?: NegLogEntry[]; threat?: string; bold?: boolean;
    /** v0.26 round 2 the proposal they last answered (its proposalRatio) and how: asking as much again after a no is stubborn. */
    last?: { ratio: number; kind: 'accepted' | 'refused' | 'halfway' | 'condition' | 'threat' | 'walked' };
  };
  status: OfferStatus;
  /** Map pin airport. */
  pin: string;
  /** B1: rival that won it (lost offers), and when the offer left the market (missed-list retention). */
  lostTo?: string;
  closedAt?: Minute;
  /** B1: one-line reason it fits the calendar ("fits CS-TQA's free week"), for the offer card. */
  hook?: string;
  /** v0.5.1: the client wants the aircraft in its livery for the contract. */
  paint?: PaintTerms;
  /** v0.8 a rival's hidden timed bid (offers.ts finalize; 'rival.bid'): who, when, its price factor and why it wins. */
  rivalBid?: { rivalId: string; at: Minute; factor: number; why: string };
  /** v0.8 a Trusted/Partner client asked us first (+48 h, no rival bid). */
  firstRefusal?: boolean;
  /** v0.10.2 urgent and high-paying: it came as a phone call (contracts/call.ts). */
  call?: true;
  /** v0.8 repeat business: the contract it repeats. */
  repeatOf?: string;
  /** v0.14 an ordinary market offer (the paced draw or the quiet-week floor), not a tender, call-out, lead or repeat. */
  ordinary?: true;
  /** v0.8 the player opened or countered it (markOfferSeen): a rival win is announced. */
  seen?: boolean;
  /** v0.8 relationship-level and company-standing rate parts in the price (0.08 = +8 %). */
  levelPct?: number;
  standingPct?: number;
  /** v0.8 why a rival took it (plain text). */
  lostWhy?: string;
  /** v0.8 the world event that created it. */
  eventId?: string;
  /** v0.8 dry lease out: the aircraft it was offered for (gap-fit). */
  dryFor?: string;
  /** v0.8 billing terms inside [start, end) (Hajj phases): MGH only over these. */
  terms?: [Minute, Minute][];
  /** v0.8 dry lease out terms: the lessee's base, expected FH a month, deposit, lessor consent fee (leased-in), their paint, months. */
  dry?: { site: string; fhPerMonth: number; deposit: number; consent: number; paint?: 'full' | 'decals'; months: number };
  /** v0.7.4: the client wants a cabin layout for the contract (a quick reconfiguration at their expense). */
  cabin?: CabinTerms;
  /** v0.9 crew change at a fuel stop (UPDATE-0.9.md §W): the stops (one per slipping sector, airport codes) and the priced-in cost. */
  slip?: { at: string[]; cost: number };
  /** v0.9 jumbo load (§Y.2): 420+ passengers, all economy. */
  jumbo?: boolean;
  // ---------- v0.16 (UPDATE-0.16.md) ----------
  /** v0.16 clients: a stretch offer from a client one level above ours ("a taste of what's to come"). */
  stretch?: true;
  /** v0.19.4 out of reach for our fleet today (a double-decker load): a taste of progression (contracts/fleetFit.ts). */
  reach?: true;
  /** v0.27 a short-notice 'rest of summer' wet lease (contracts/summerLift.ts): its weeks and why the client is short of lift. */
  summer?: SummerLift;
  /** v0.16 clients: the rate part of the client's prestige level (−4 % brochure work … +8 % majors), priced in. */
  prestigePct?: number;
  /** v0.16.3 the 'Restructuring' label's rate part (−5 %) while the company carries it, priced in. */
  distressPct?: number;
  /** v0.16 clients: a far-flung multi-stop route with a crew change on the way (missions.ts farRoute). */
  exotic?: true;
  /** v0.16 sales: the pipeline lead it answers, and the broker that brought it (its commission; `broker` keeps the name). */
  leadId?: string;
  brokerId?: BrokerId;
  /** v0.16 ops: hidden by the player's offer filter (no cue, no message); shown under "N offers hidden". */
  hidden?: true;
  /** v0.16 finance: the deposit we asked with a counter (share of the price) and what it did to the client's answer (engine/finance depositEffect). */
  depositAsk?: { pct: number; acceptDelta: number; floorDelta: number };
}

/**
 * v0.7.4 a client cabin request ('client wants a two-class cabin for this contract'): a quick reconfiguration (about
 * 48 h at our hangar) before the first departure, paid by the client in full or half, optionally put back after.
 */
export interface CabinTerms {
  layout: CabinLayout;
  /** true: a condition of the deal; false: optional, `declinePct` off the rate/price without it. */
  required: boolean;
  declinePct: number;
  /** Share of the reconfiguration (and the change back) the client pays: 1 or 0.5. */
  clientShare: number;
  /** Quoted per aircraft on the offer's reference type (the real cost follows the aircraft's type). */
  cost: number;
  days: number;
  /** Put back to the aircraft's own cabin after the contract (at the same share). */
  revert: boolean;
}

/** v0.5.1 client paint. decals = plain white body + client titles + fin logo. */
export type PaintKind = 'full' | 'decals';

export interface PaintTerms {
  kind: PaintKind;
  /** true: a condition of the deal. false: optional; turning it off costs `declinePct` of the rate/price. */
  required: boolean;
  /** Optional: 0.02–0.05 off when declined. Required: the cut the client asks on a counter without paint (0.05–0.08). */
  declinePct: number;
  /** Share of paint-in + strip the client reimburses (1, 0.5 or 0). */
  clientShare: number;
  /** Rate/price bonus already in the asking price when the client pays nothing (0 or 0.04). */
  bonusPct?: number;
  /** Per aircraft, USD, quoted at generation (stored, never re-rolled). */
  cost: number;
  stripCost: number;
  days: number;
  stripDays: number;
  livery: Livery;
}

export type ContractStatus = 'signed' | 'active' | 'completed' | 'cancelled';

export interface MonthUse {
  /** Billable block minutes flown (revenue, tech-stop and billable positioning) and cycles. */
  blockMin: number;
  cycles: number;
  /** Cycles on sectors under 90 block minutes (short-cycle fee). */
  shortCycles: number;
  /** Block minutes of revenue legs we cancelled ourselves (non-performance: off the month's MGH). */
  lostMin?: number;
  /** v0.12.1 block minutes lost to force majeure (a world event): off the MGH like lostMin, but not our fault. */
  lostFmMin?: number;
  /** v0.8 revenue legs flown this month and those on time (≤ 15 min): the month's relation move. */
  legs?: number;
  onTime?: number;
}

export interface Contract {
  id: string;
  offerId: string;
  archetype: Archetype;
  clientId: string;
  broker?: string;
  title: string;
  product: Product;
  pattern: SchedulePattern;
  requirements: Requirements;
  penalties: Penalties;
  payment: PaymentTerms;
  effects: OfferEffects;
  aircraftIds: string[];
  start: Minute;
  end: Minute;
  signed: Minute;
  status: ContractStatus;
  /** Rolling schedule generation horizon for 'base' patterns. */
  generatedUntil: Minute;
  /** Usage per month for MGH billing. */
  use: Record<MonthKey, MonthUse>;
  billedMonths: MonthKey[];
  /** Colour index for the Gantt (0–7). */
  color: number;
  /** Charter balance invoice date (start − balanceDaysBefore); null once invoiced or for wet/dry. */
  balanceAt: Minute | null;
  /** B1: remaining charter instalments (balance per trip); the next one is due at balanceAt. */
  instalments?: { at: Minute; amount: number }[];
  /** B1: money invoiced so far, charter revenue recognised so far, planned revenue block minutes it accrues over. */
  invoiced?: number;
  accrued?: number;
  planRevMin?: number;
  /** Charter revenue block minutes flown or sub-chartered (earned share; absent in old saves). */
  revMinDone?: number;
  /** B1: revenue legs flown and those on time (≤ 15 min late). */
  legsFlown?: number;
  legsOnTime?: number;
  /** B1: when we cancelled it. */
  cancelledAt?: Minute;
  /** v0.5.1: client paint agreed (accepted) or declined; paint-in / strip maintenance ids per aircraft. */
  paint?: PaintTerms & { accepted: boolean; inMx?: Record<string, string>; outMx?: Record<string, string>; warned?: boolean };
  /** v0.7.4: the client's cabin request; per aircraft the cabin it had (`from`, for the change back) and the bookings. */
  cabin?: CabinTerms & { accepted: boolean; from?: Record<string, string>; inMx?: Record<string, string>; outMx?: Record<string, string>; warned?: boolean };
  /** v0.6: extra crew for this contract (overrides the aircraft's); locked ≥ requirements.extraCabinPaid.n when paid. */
  crewExtra?: CrewExtra;
  /** v0.6: service score accumulator over revenue legs (morale + extra crew). */
  service?: { sum: number; n: number };
  /** v0.30.8 the catering we load on a charter (ops/service.ts; unset = basic). */
  catering?: CateringTier;
  /** v0.30.8 the last 20 leg scores (the service sparkline). */
  serviceLog?: number[];
  /** v0.6: the client pays for extra cabin crew (accepted at signing). */
  extraPaid?: boolean;
  /** v0.7.2 std of legs handed to rivals (90-day reliability cost). */
  subLegs?: Minute[];
  /** v0.27 a 'rest of summer' wet lease (contracts/summerLift.ts). */
  summer?: SummerLift;
  /** v0.27 client legs an older save lost and no aircraft is free to fly (contracts/lostLegs.ts): a red mark on the job. */
  lostLegs?: LegTemplate[];
  /** v0.8 dry lease out (ops/dryLease.ts). */
  dry?: DryLeaseState;
  /** v0.8 billing terms inside [start, end) (Hajj phases): MGH only over these. */
  terms?: [Minute, Minute][];
  /** v0.8 the world event that created it; repeat-offer chance rolled. */
  eventId?: string;
  repeatRolled?: boolean;
  /** v0.30.9 the renewal offer at the same terms (contracts/renewal.ts), once the 60-day reminder ran. */
  renewalOffer?: string;
  /** v0.8 late legs that cost relation this month [month, n] (cap), and the deportation clean hit so far. */
  lateHits?: [MonthKey, number];
  cleanHit?: number;
  /** v0.9 round 4: the analyst's margin estimate at signing (shown %, the planner's own %); judged when the contract ends. */
  analyst?: { name: string; pct: number; est: number };
  /** v0.16 sales: the broker that brought the job (its commission rate) and the lead it closed; the broker's relation credited (once, when it closed). */
  brokerId?: BrokerId;
  leadId?: string;
  brokerDone?: true;
  /** v0.16 clients: visibility already credited for this contract (completeContract credits once); signed off a stretch offer. */
  visibilityDone?: true;
  stretch?: true;
  /** v0.19 a route contract (archetype 'scheduled'): its route and IATA season ('S27', 'W27'). */
  sched?: { routeId: string; season: string };
}

/** v0.8 a dry lease out: delivery ferry, the lease at the lessee's base, the return ferry. */
export interface DryLeaseState {
  site: string;
  fhPerMonth: number;
  deposit: number;
  outIds: string[];
  backIds: string[];
  leasedAt?: Minute;
  returnedAt?: Minute;
  /** Flight hours the lessee flew on our airframe. */
  fh: number;
  /** Days late (holdover). */
  late?: number;
  damage?: { cost: number; days: number; maintId?: string; what?: string };
  /** Reserves FH invoiced so far; the month rent last invoiced. */
  fhBilled?: number;
  rentMonth?: MonthKey;
  /** The scheduled end of the lease (before any late return). */
  leaseEnd?: Minute;
  /** Lessor consent fee paid (leased-in airframe). */
  consent?: number;
  /** The lessee flies it in its colours. */
  paint?: 'full' | 'decals';
  /** v0.8 we recalled it early (cancel after delivery): when. */
  recalled?: Minute;
}

// ======================================================================
// Flights (B1 generates, B3 executes)
// ======================================================================

/**
 * revenue: client leg · positioning: empty leg to/from a contract (billable on wet leases) ·
 * ferry: non-revenue move (maintenance, delivery) · techstop: a revenue sector split by a fuel stop (billed as revenue) ·
 * deadhead: crew travelling as passengers on a commercial airline (aircraftId null).
 */
export type FlightKind = 'revenue' | 'positioning' | 'ferry' | 'techstop' | 'deadhead';
export type FlightStatus = 'scheduled' | 'enroute' | 'done' | 'cancelled';

/** v0.19.4 one technical dispatch failure (core/techLog.ts). */
export type TechCause = 'aog' | 'defect' | 'overrun' | 'grounded' | 'diversion' | 'etops';
export interface TechFail {
  t: Minute;
  ac: string;
  no: string;
  cause: TechCause;
  /** Minutes late at departure (absent: cancelled). */
  late?: number;
}

export interface Flight {
  id: string;
  /** Flight number shown on the board: client number on wet leases, ours on charters. */
  no: string;
  aircraftId: string | null;
  contractId: string | null;
  kind: FlightKind;
  from: string;
  to: string;
  /** Scheduled off-blocks / on-blocks (UTC minutes). */
  std: Minute;
  sta: Minute;
  /** Scheduled block minutes (sta − std). */
  block: number;
  pax?: number;
  /** Crew on board (operating + augmenting); deadheading crew ride on 'deadhead' flights. */
  crewIds: string[];
  /** Crew riding our own positioning or ferry leg as passengers (positioning to their next duty). */
  riders?: string[];
  dutyId: string | null;
  status: FlightStatus;
  /** Actual off/on blocks once known. */
  atd?: Minute;
  ata?: Minute;
  /** Current departure delay estimate (minutes). */
  delay: number;
  delayReason?: string;
  /** Event version: bumped whenever times change so stale queue entries are ignored. */
  ev: number;
  /** Ticket cost for deadheads. */
  cost?: number;
  /** Actual on-blocks queued at departure (map interpolation target). */
  eta?: Minute;
  /** Rival id when the leg was sub-chartered (aircraftId null, still billed to our client). */
  operatedBy?: string;
  /** B3: original STD before ops delays (std/sta move with retimes); a crew-short decision was taken for it. */
  schedStd?: Minute;
  crewDecided?: boolean;
  /** B3: held at departure for crew (counted once in stats.uncovered); crew waits so far; when ops first held it. */
  crewHeld?: boolean;
  crewTries?: number;
  /** v0.14 the first leg of a move home from a far outstation whose stranded card was asked (ops/world farStrandedAsk). */
  strandAsked?: true;
  heldAt?: Minute;
  /** B3: lateness the player accepted with delayFlight (minutes); recovery's lateness cap counts on top of it. */
  lateOk?: number;
  /** v0.12.1 minutes of lateness that are not ours (world waits, a client CTOT): no penalty, cumulative. lateOk also holds our own waits. */
  excused?: number;
  /** v0.12.1 (review) a Trusted / Partner client forgave this leg's delay (15 min to 3 h): it counts as on time for them. */
  forgiven?: true;
  /** B2: the crew-shortage warning was given for this flight (once; saved so a reload does not repeat it). */
  crewWarned?: boolean;
  /**
   * v0.23.3 a leg of a move the player ordered from the Schedule's idle line (ops/position.ts): the move's id and where it
   * ends. A ferry of no job: the schedule plans from where it lands and never sends the aircraft home from there.
   */
  pos?: { id: string; to: string };
  /** v0.7: why an empty ferry flies (labels, map, ticket purpose). */
  purpose?: 'delivery' | 'return' | 'refit' | /** v0.7.2 */ 'check' | 'sale' | /** v0.8 dry lease ferries */ 'lease';
  /** v0.7.1 crew-shortage ladder stage reached (amber ≤ 48 h, red ≤ 12 h); load: crewWarned → 'amber'. */
  crewAlert?: 'amber' | 'red';
  /** Alarm self-check: the evidence the last confirmed crew alarm on this flight was checked with ("Checked ✓"). */
  crewChecked?: string[];
  /** v0.22.1 an empty leg short of crew: when the wait for its crew was last looked for (crew/control.ts waitForCrew; again every 6 h). */
  waitTried?: Minute;
  /** v0.22.1 an empty leg re-timed to wait for its crew: its departure before the first wait (it never waits more than a day and a half past it). */
  waitFrom?: Minute;
  /** Crew-planning round: the early heads-up (beyond the 48 h amber stage) was given for this leg's trip; once. */
  crewEarly?: true;
  /**
   * Crew-planning round: a late change emptied a seat on this leg (the crew member fell sick, or a delay or change left
   * them unable to fly it): the shortage notices say so, so a late change reads apart from a planning failure.
   * v0.29.1 'course': the player sent them on a course (the command course, the purser course) from now.
   */
  crewLost?: { crewId: string; why: 'sick' | 'change' | 'check' | 'course'; t: Minute };
  /** Crew-planning round: when a leg was added less than 2 days before it leaves (a recovery leg, a diversion's onward leg). */
  born?: Minute;
  /** v0.7.1 a chartered business jet carrying our crew (kind 'deadhead'). */
  charter?: { cls: JetClass; model: string; operator: string; reg: string };
  /** Rotations round (v0.16.4): why this crew ticket was bought: a tour change, an early trip home and its reason, a replacement. */
  why?: string;
  /**
   * v0.19.3 a crew ticket inside annual leave that began away from base: home on its first day ('home'), back out to the
   * station of the next duty on its last ('back'). Travel on a leave day: not duty, no rest after it, the leave keeps its days.
   */
  leaveTrip?: 'home' | 'back';
  /** v0.8 held by a closed airport (world event id). */
  closedBy?: string;
  /** v0.8 rerouted around a closed zone: extra minutes (set once). */
  detour?: number;
  /** v0.8 war-risk cover paid for this landing ($). */
  warRisk?: number;
  /** v0.8 insurers withdrew war-risk cover: asked (the decision is open), or 'wait' (asked again in a day). */
  uninsured?: 'asked' | 'wait' | 'ok';
  /** v0.10.2 a technical cause hit this leg (a technical delay, the aircraft AOG or in an overrunning check, grounded): technical dispatch reliability. */
  tech?: true;
  /** v0.19.4 the aircraft and the reason when a technical cause first hit the leg (the ETOPS fleet record and its breakdown). */
  techAc?: string;
  techWhy?: string;
  /** v0.11 Operations: diverted en route (ops/disrupt.ts): the planned destination, when and why it turned, the eta it had. */
  div?: {
    to0: string; at: Minute; eta0: Minute; cause: DisruptCause;
    /** v0.12.1 the technical cause text; true once nothing onward is pending. */
    what?: string; settled?: boolean;
  };
  /** v0.11 the leg that carries on to the planned destination after a diversion (its id on the diverted leg, and back). */
  contOf?: string;
  /** v0.11 a disruption already rolled or decided for this leg (one card per leg at most). */
  ops?: DisruptKind;
  /** v0.11 one cabin crew short under ORO.CC.100 (unforeseen: fewer passengers, a report to the authority). */
  reducedCabin?: number;
  /** v0.12.1 moved later at its client's own request (minutes, by whom): the schedule moved with it (no penalty, not late). */
  asked?: { min: number; by: string };
  /** v0.19 a scheduled-route flight: its route, rotation and sector (engine/network; loads in the rotation). */
  sched?: FlightSched;
}

/** v0.11 the live disruption cards (ops/disrupt.ts). */
export type DisruptKind = 'ctot' | 'diversion' | 'medical' | 'birdStrike' | 'sickAway' | 'curfew' | 'turnaround' | /** v0.25 */ 'unruly';
export type DisruptCause = 'weather' | 'medical' | 'technical' | /** v0.25 a disruptive passenger */ 'unruly';

/** v0.7.1 private-jet charter classes (data/jets.ts). */
/** v0.7.1 private-jet classes; 'long' (crew-planning round): Global 6000 / G650 / Falcon 8X, nonstop across an ocean. */
export type JetClass = 'light' | 'midsize' | 'heavy' | 'long';

/** v0.7.1 Crew Control fixes (crew/control.ts). */
export type CrewFix = 'autoFix' | 'deadhead' | 'delay' | 'jet' | 'callIn' | 'discretion' | 'swap' | 'subcharter' | 'cancel'
  /** v0.12.1 ask a crew member to work a day off (crew/buyBack.ts). */
  | 'buyBack'
  /** v0.23.1 log a later report time on the roster (crew/logLater.ts). */
  | 'logLater';

/** v0.7.1 every kind of problem a ProblemCard can be about (engine/problems). */
export type ProblemKind =
  | 'crewShort' | 'crewIllegal' | 'crewTight' | 'crewReach' | 'crewRest' | 'crewFdp' | 'crewSick' | 'crewResigned'
  | 'aog' | 'checkDue' | 'checkOverdue' | 'checkClash' | 'checkNoSlot' | 'grounded'
  | 'offerFit' | 'counterExpiry' | 'changeRequest' | 'penalty' | 'contractCancelled'
  | 'cashLow' | 'invoiceOverdue' | 'lossMonth' | 'leaseDue'
  /** v0.9 round 4 (§S): cash below zero, the day it happens. */
  | 'cashNegative'
  | 'deliveryWait' | 'ferryUncrewed' | 'refit' | 'leaseReturn'
  /** v0.16.4 an aircraft parked away from base with nothing planned and no way home found. */
  | 'awayIdle'
  /** v0.11 a market offer we may not ferry home (ETOPS): told before signing, never posted. */
  | 'noFerry'
  /** v0.7.2 */
  | 'restSeats' | 'captainAsFo' | 'sale'
  /** v0.7.3 */
  | 'restFacility' | 'restTooShort' | 'cabinRest'
  /** v0.8 */
  | 'clientUnhappy' | 'lostToRival' | 'airspaceClosed' | 'uninsurable' | 'leaseLate' | 'leaseDamage' | 'dryLeaseInfo'
  /** v0.9 crew out of hours (a named crew member at a legal limit). */
  | 'crewHours'
  /** v0.11 Operations: a live disruption (its decision), a ramp inspection finding, an authority audit finding. */
  | 'disruption' | 'rampFinding' | 'auditFinding'
  /** v0.16.3 the investor's board targets; the restructuring plan. */
  | 'boardTarget' | 'restructuring'
  /** Peak-staffing round: a busy month ahead short of crew (crew/forecast.ts). */
  | 'crewPeak'
  /** v0.18.2 the crew desk holds hiring while crew sit idle (crew/utilisation.ts). */
  | 'crewHold'
  /** v0.12.1 a leg that needs an approval we won't hold by its departure (ops/approvalGate.ts). */
  | 'approvalLate'
  /** v0.14 a client crisis: a strike, an administration, an engine grounding (commercial/crises.ts). */
  | 'clientCrisis'
  /** v0.16 finance: a bank covenant broken; a loan instalment the forecast cannot pay; little credit headroom left; a factored invoice we may have to buy back. */
  | 'covenantBreach' | 'loanDue' | 'creditHeadroom' | 'factorRecourse'
  /** v0.16 sales: a lead about to go cold. */
  | 'leadCold'
  /** v0.17 the aircraft market (problems/leasing.ts): more security asked, a lease to sign, a transition running late, a type needing an AOC variation, a short-term aircraft due back. */
  | 'leaseConditions' | 'leaseSign' | 'inductionDelay' | 'variationNeeded' | 'spotReturn';

/** v0.7.1 what a card is about: the entity (as a message Ref) plus the kind. */
export interface ProblemRef { kind: ProblemKind; ref: Ref }

// ======================================================================
// Crew (B2)
// ======================================================================

/** CPT captain · FO first officer · PUR purser (the senior cabin crew member, SCCM) · CC cabin crew.
 *  v0.7.2: CSD and SCC merged into PUR (migrated in the crew module's load). */
export type Role = 'CPT' | 'FO' | 'PUR' | 'CC';

export type CrewStatus = 'available' | 'onDuty' | 'resting' | 'off' | 'leave' | 'sick' | 'training' | 'joining';

/** One completed (or running) duty in the rolling log. */
export interface DutyLogEntry {
  start: Minute;
  end: Minute;
  /** Flight duty period minutes (positioning before operating counts, after does not). */
  fdp: number;
  /** Block minutes operated. */
  block: number;
  sectors: number;
  augmented: boolean;
  /** Early, late or night duty (counts towards the 4-disruptive ERRP extension). */
  disruptive: boolean;
  /** v0.7.3 planned extension (CS FTL.1.205(b)); early start / late finish / night duty (CS FTL.1.235(a)). */
  ext?: true;
  /**
   * BLU1396 round: the ORO.FTL.205(d) rest option this crew member took for the extension: 'split' = +2 h before and
   * +2 h after, 'after' = +4 h after (absent on older entries: +4 h after, as they were rested).
   */
  extRest?: 'split' | 'after';
  /** v0.23.1 the start is a report logged this many minutes later than the crew reported (crew/logLater.ts). */
  logged?: number;
  early?: boolean;
  late?: boolean;
  night?: boolean;
}

/** v0.6: morale drivers (crew card "why"). */
export type MoraleDriver = 'policy' | 'hotel' | 'tour' | 'offAway' | 'workload' | 'lateChange' | 'discretion' | 'mission' | 'extraCrew' | 'career' | 'pay' | 'recognition'
  /** v0.9 long standby runs; days off in the month (and a published day off taken). */
  | 'standby' | 'daysOff'
  /** v0.18.1 a leave request declined; bug 1108b also the lift after annual leave. */
  | 'leave'
  /** Bug 1108b a published day off moved or taken (was counted under 'daysOff'). */
  | 'offMoved'
  /** v0.23.1 a report time logged later than the crew reported (crew/logLater.ts). */
  | 'logLater'
  /** Records round: a warning given (crew/record.ts giveWarning). */
  | 'warning'
  /** A move to another crew base (crew/crewBase.ts). */
  | 'base'
  /** Exits round: union talks (crew/union.ts) and a colleague let go (crew/exits.ts). */
  | 'union' | 'exit';

/** v0.9 standby kinds (UPDATE-0.9.md §R.3): home (SBY), hotel at a station away from base, airport (ASBY), reserve (RES). */
export type StandbyKind = 'home' | 'hotel' | 'airport' | 'reserve';

export interface CrewMember {
  id: string;
  first: string;
  last: string;
  nationality: string;
  role: Role;
  /** Type-rating families held (cabin crew: at most 3). */
  ratings: RatingFamily[];
  /** v0.26 Category C aerodromes qualified for (pilots; data/catC.ts, crew/airportQual.ts). */
  airports?: string[];
  languages: string[];
  base: string;
  /** Where they are now (or will be when the current travel ends). */
  loc: string;
  status: CrewStatus;
  /** Earliest next report (end of minimum rest). */
  restUntil: Minute;
  /** Rolling log, pruned to the last 28 days. */
  log: DutyLogEntry[];
  /** Calendar-year block minutes (reset 1 Jan). */
  blockYear: number;
  /** End of the last extended recovery rest (36 h incl. 2 local nights). */
  lastRecovery: Minute;
  /** Start of the current trip away from base (per diem, morale), null at base. */
  awaySince: Minute | null;
  morale: number;
  fatigue: number;
  /** v0.23.1 when this crew member's report time was logged later than they reported (crew/logLater.ts), the last 28 days. */
  adjusted?: Minute[];
  /** Gross monthly salary (USD). */
  salary: number;
  hired: Minute;
  /** v0.29.1 staff number, in order of joining (crew/staffNo.ts); absent on an older save until it loads. */
  staffNo?: number;
  /** Commander's discretion uses this month. */
  discretion: number;
  /** Total flying hours (seniority; command upgrades). */
  totalHours: number;
  /** Rotations round: why this crew member leaves a trip or tour early (sendHome writes it on the ticket home, then clears it). */
  homeWhy?: { why: string; at: Minute };
  /** B2: unavailable windows (sick, leave, training, joining); pruned once past. */
  blocks?: { from: Minute; to: Minute; why: 'sick' | 'leave' | 'training' | 'joining'; /** v0.9 planned annual leave. */ annual?: true; /** v0.16.3 unpaid leave (furlough): no salary over the block. */ furlough?: true; /** A recurrent check day or a grounding until one (crew/recurrent.ts). */ rc?: true; /** Exits round: on strike (crew/union.ts). */ strike?: true; /** v0.30.8 a fatigue call (off as a sick call, not on their sick record). */ fatigue?: true }[];
  /** B2: calendar year that blockYear counts. */
  blockYearOf?: number;
  /** v0.6: resigned; keeps flying until `leaves` (then removed from g.crew). */
  notice?: {
    given: Minute; leaves: Minute; /** v0.18.2 let go (redundancy), not resigned. */ redundant?: true;
    /** Exits round (crew/exits.ts): how they leave when not a resignation; absent = resigned (or redundant, older saves). */
    kind?: ExitKind;
    /** Exits round: what was paid when notice was given (a settlement or a package), USD. */
    paid?: number;
  };
  /**
   * Exits round (crew/payScale.ts): pay kept above the scale. An older save's salary over its step stays (nobody's pay
   * is cut) while the rank and the type's scale are the same (`role`, `base` the scale's step-2 pay); dropped once the
   * step reaches it.
   */
  payKeep?: { pay: number; role: Role; base: number };
  /** v0.6: decayed 30-day morale contributions by driver (UI "why"). */
  moraleWhy?: Partial<Record<MoraleDriver, number>>;
  /** v0.6: company-paid pilot conversion bond (resignation × bondFactor until then). */
  bondUntil?: Minute;
  /** v0.6: daily morale samples (newest last, max 15) for the 14-day trend arrow. */
  moraleHist?: number[];
  /** v0.6: last late-notice roster change hit (at most one a day). */
  lateAt?: Minute;
  /** v0.7.2 reports flown in an FO seat as a captain (30 days). */
  asFoAt?: Minute[];
  /** v0.7.2 block minutes per month, last 12 (1,000 h / 12 months). */
  blockMonths?: Record<MonthKey, number>;
  /** v0.7.3 recovery rests holding 2 whole local days, per month (ORO.FTL.235(d)). */
  twoDays?: Record<MonthKey, number>;
  /** v0.7.3 current rotation away (time zones, CS FTL.1.235(b)): first report, max zone difference, direction. */
  rot?: { start: Minute; maxTz: number; dir: -1 | 0 | 1 };
  /** v0.7.3 last return from a rotation ≥ 4 h away: local nights needed at base. */
  tzBack?: { back: Minute; nights: number; dir: -1 | 1 };
  /** v0.7.3 home standby windows (next days; CS FTL.1.225(b)). */
  standby?: {
    from: Minute; to: Minute; calledAt?: Minute;
    /** v0.9 kind (absent = home), station (absent = base), early/late shift of a home window. */
    kind?: StandbyKind; at?: string; shift?: 'E' | 'L';
  }[];
  /** v0.9 base-local day indices rostered OFF (crew/dayPlan.ts), ascending; pruned 40 days back. */
  off?: number[];
  /** v0.9 days off counted at each month end (the last 13: the 96-a-year check). */
  offMonths?: Record<MonthKey, number>;
  /** v0.9 round 4: leave and sick days of each closed month (days free of duty too: the 96 a year), the last 13 kept. */
  freeMonths?: Record<MonthKey, number>;
  /** v0.9 last calendar year whose annual leave is planned. */
  leaveYear?: number;
  /** v0.9 round 3: when crew control last asked them to swap a published day off (one ask in 14 days). */
  offSwapAt?: Minute;
  /** v0.12.1 months (base-local MonthKey) in which a day off was bought back (crew/buyBack.ts: at most one a month); the last 13 kept. */
  boughtOff?: MonthKey[];
  /** v0.12.1 salary starts on this minute (a joiner's first day); absent = paid the whole month. */
  payFrom?: Minute;
  /** v0.18.1 duties and journeys flown, with their legs, kept 70 days for the calendar (flights and duties go after a week). */
  flown?: FlownDuty[];
  /** v0.18.1 annual leave per calendar year: days entitled (pro rata, carried over included) and days booked (approved). */
  leaveYears?: Record<number, LeaveYear>;
  /** v0.18.1 a declined leave request: no new request before this minute. */
  leaveAskAt?: Minute;
  /** Bug 1108b the end of the last annual leave whose morale lift was given (crew/morale.ts: rested for a few months). */
  leaveBack?: Minute;
  /**
   * Records round (crew/record.ts): the record's counts per calendar month (MonthKey), only what the game keeps nowhere
   * else for a year. Pruned to the last 13 months at each month close. Absent on older saves (an empty record).
   */
  rec?: Record<MonthKey, CrewRecMonth>;
  /** Records round: a warning on file (1 a talk, 2 written, 3 final), with when and why. Removed after a clean 12 months. */
  warn?: { level: 1 | 2 | 3; at: Minute; why: string };
  /** Records round: when they were last picked as crew of the month (crew/crewMonth.ts). */
  cotm?: Minute;
  /** Careers round (crew/career.ts): a failed command check; no new upgrade before this minute. */
  upgradeRetry?: Minute;
  /** Recurrent checks (crew/recurrent.ts): absent on older saves until the load gives them staggered dates. */
  chk?: CrewChecks;
  /**
   * Cadet academy (crew/cadets.ts): a sponsored cadet who joined as a first officer. `cost` the training we paid (the
   * bond repays its unexpired share on a resignation), `joined`, and the end of the junior first officer pay step.
   * Absent: hired rated or a starting crew member.
   */
  cadet?: { cost: number; joined: Minute; stepUntil: Minute };
  /**
   * Crew planning round: a move to another crew base not yet travelled (crew/crewBase.ts moveToBase): the base they
   * left, when, the relocation paid and the morale it moved. Cleared daily once they are there; absent on
   * older saves (nothing to call off).
   */
  baseMove?: { from: string; at: Minute; cost: number; morale: number };
}

/** Cadet academy (crew/cadets.ts) stages: selection, ATPL theory, flight school (CPL, IR, multi-engine, MCC), type rating. */
export type CadetStage = 'selection' | 'theory' | 'flying' | 'type';

/** A sponsored pilot cadet in training (not crew until they join: never in g.crew before that). */
export interface Cadet {
  /** The crew id they will join under (reserved at enrolment). */
  id: string;
  first: string;
  last: string;
  nationality: string;
  languages: string[];
  morale: number;
  family: RatingFamily;
  base: string;
  /** Enrolled (the intake), and the end of each stage (the last one is the day they join). */
  intake: Minute;
  ends: Minute[];
  /** Index of the stage under way (4: joined). */
  stage: number;
  /** Charged so far through the ledger ('training'). */
  paid: number;
  /** Left the course at the end of this stage. */
  dropped?: { at: Minute; stage: number; /** Crew planning round: the airline stopped the sponsorship (Crew › Plans). */ byUs?: true };
  /** Joined as a first officer. */
  joined?: Minute;
}

/** A recurrent check: pilots 'opc' (simulator, 6 months) and 'line' (12 months); cabin crew 'cc' (safety training, 12 months). */
export type CheckKind = 'opc' | 'line' | 'cc';

/** Recurrent checks of one crew member (crew/recurrent.ts). Dates are the first minute no longer valid. */
export interface CrewChecks {
  opc?: Minute;
  line?: Minute;
  cc?: Minute;
  /** Checks taken, last 13 months: kind, when, passed (1) or failed (0). */
  hist?: [CheckKind, Minute, 0 | 1][];
  /** The booked simulator or ground day (base-local day) and whether it is a retake after a fail or a lapse. */
  bk?: { k: 'opc' | 'cc'; from: Minute; to: Minute; retake?: true };
  /** Checks lapsed and not yet done: grounded until then (a line check: flown with a check captain on the next duty). */
  lapsed?: CheckKind[];
}

/** Exits round: the four ways out the company can choose (crew/exits.ts). */
export type ExitKind = 'probation' | 'dismissal' | 'redundancy' | 'package';

/**
 * Exits round: union talks and strikes (crew/union.ts). Absent on older saves (made on the first day it is read).
 * `rise` is the factor the agreements put on every scale (1 = none); `paid` the factor salaries were last set at.
 */
export interface UnionState {
  /** When the next talks open. */
  next: Minute;
  /** Agreements signed so far (the round number of the next talks is this + 1). */
  round: number;
  rise: number;
  paid: number;
  /** Extra days of annual leave a year the agreements gave. */
  leaveDays: number;
  /** Strike risk 0–100. */
  risk: number;
  /** Talks open: the decision's id and when it closes. */
  open?: { at: Minute; decisionId: string };
  /** A refusal: the ballot's date. */
  ballot?: Minute;
  /** A strike called: notice given, its start and end, crew who walk out. */
  strike?: { called: Minute; from: Minute; to: Minute; crewIds: string[] };
  /** Past rounds, newest last (kept 6). */
  log?: { at: Minute; what: 'rise' | 'trade' | 'refuse' | 'strike' | 'settle' | 'ballotFail'; pct?: number }[];
}

/** Records round: one month of a crew member's record (crew/record.ts). Every count is optional (absent = 0). */
export interface CrewRecMonth {
  /** Legs operated (not as a passenger), and of them those that left on time (our own lateness 15 min or less). */
  l?: number;
  ot?: number;
  /** Sick calls (spells) and sick days, by the month the call came in. */
  ss?: number;
  sd?: number;
  /** Commander's discretion uses: the month's CrewMember.discretion, written at the month close. */
  ds?: number;
  /** Late roster changes taken (crew/morale.ts lateChange). */
  lc?: number;
  /** Service on revenue legs: the sum of the leg scores ×100 (an integer) and the legs scored. */
  sv?: number;
  sn?: number;
  /** Checks failed: fed by the recurrent-checks feature through crew/record.ts noteCheckFail. */
  cf?: number;
}

/** v0.18.1 one flown leg: flight number (an airline's 'TP 1342' for a ticket), ends, off and on blocks, type. */
export type FlownLeg = [no: string, from: string, to: string, dep: Minute, arr: Minute, type: 'operating' | 'positioning' | 'ferry' | 'deadhead'];

/** v0.18.1 a duty (or a journey as a passenger) flown: start and end as logged, and its legs. */
export interface FlownDuty {
  s: Minute;
  e: Minute;
  legs: FlownLeg[];
  /** A journey as a passenger (airline ticket or a seat on our own leg), not a duty. */
  pax?: true;
  /** v0.19.3 a trip home or back inside annual leave (Flight.leaveTrip): drawn on the leave, not as a trip. */
  lv?: true;
}

/** v0.18.1 a calendar year's annual leave. */
export interface LeaveYear {
  ent: number;
  booked: number;
}

/** v0.18.1 a crew member's leave request (crew/leave.ts). */
export interface LeaveRequest {
  id: string;
  crewId: string;
  /** Base-local midnight of the first day, and the number of days. */
  from: Minute;
  days: number;
  made: Minute;
  status: 'pending' | 'approved' | 'declined' | 'withdrawn';
  decided?: Minute;
  /** Who decided: the rules (auto) or the player. */
  by?: 'rules' | 'you';
  /** Why the rules declined it (or would). */
  why?: string;
  /** Dates the crew member wanted whatever the leave calendar showed (a wedding, school holidays). */
  wish?: true;
}

/** v0.18.1 Company › leave policy. */
export interface LeavePolicy {
  /** Requests decided by the rules (true), or by the player with the rules deciding what is still open when the roster is published. */
  auto: boolean;
  /** Most of a rank (family and role) on leave on any day, as a share. */
  maxShare: number;
  /** Months (0–11) with no leave: the peak. */
  blackout: number[];
}

export interface CrewSlot {
  role: Role;
  crewId: string | null;
  /** Manual assignment (roster view): the rolling re-plan keeps this crew member even when flagged illegal. */
  locked?: boolean;
  /** Extra crew member above the legal complement (manual; dropped when unassigned). */
  extra?: boolean;
  /** v0.6: seat above the legal minimum (crew-extra settings): optional, never blocks departure. */
  above?: boolean;
  /** v0.12.1 a far base's reserve seat (crew/farBase.ts; with `above`): the set's spare on station. */
  reserve?: true;
  /** v0.9 crew out of hours: who was taken off this seat for a legal limit, which, by how much (min) and when; cleared on a legal refill. */
  ooh?: { crewId: string; limit: OohLimit; over: number; at: Minute; /** Bug 1108b: an in-flight rest mark ('inflightRest') names the duty whose plan failed (crew/restMarks.ts). */ dutyId?: string };
  /** v0.9 round 4 (§Y.1): a replacement who joined after the duty reported: their own report (a fresh day). Cleared with the seat. */
  from?: Minute;
  /** Rotations round: who left this seat and why (the replacement's ticket says whom they replace). Cleared on refill. */
  left?: { crewId: string; why: string; at: Minute };
  /** v0.12.1 a day-off buy-back planned for this seat, not yet paid: the pay, the base-local month, the days bought and the days given back. */
  buyBack?: {
    cost: number; month: string; days: number[]; repay: number[];
    /** v0.14.1 (merge) when it was bought and its notice (taken back with it when given back the same minute); absent on older saves. */
    at?: Minute; msgId?: string;
  };
  /** v0.22.1 a side trip flown from a tour station between the set's own duties: the station they go back to after it (crew/tours.ts homeOf). Cleared with the seat. */
  backTo?: string;
  /**
   * v0.23 crew planned person by person: this seat on a tour part is held by a guest, who flies this part's duties only
   * and then goes back to where they need to be (their own station `backTo`, else home). Not a member of the set: no
   * tour hold, no ticket home at the rotation's end (crew/tours.ts guestOn). Cleared with the seat.
   */
  guest?: true;
}

/** v0.9 the legal limit a crew member reached (UPDATE-0.9.md §T.1). */
export type OohLimit = 'fdp' | 'duty7d' | 'duty14d' | 'duty28d' | 'block28d' | 'blockYear' | 'block12m' | 'rest' | 'recovery' | 'inflightRest'
  /** v0.9 §R: the month's days off would fall below 7. */
  | 'daysOff';

export type Legality = 'legal' | 'tight' | 'illegal';

/** One flight duty period: report → sectors → release. */
export interface Duty {
  id: string;
  pairingId: string;
  report: Minute;
  release: Minute;
  /** Operated flights in order (Flight ids). */
  flightIds: string[];
  /** Flights the crew rides as passengers: commercial 'deadhead' flights, or our own positioning legs. */
  deadheadIds: string[];
  sectors: number;
  fdp: number;
  maxFdp: number;
  /** Pilots above the minimum (0, 1 or 2). */
  augment: 0 | 1 | 2;
  /** Where the crew rests afterwards. */
  restAt: string;
  legality: Legality;
  ev: number;
  /** Sum of the operated flights' ev when the duty was last synced (cheap change detection). */
  flightsEv: number;
  /** B2: released and written to the crew logs. */
  done?: boolean;
  /** B2: commander's discretion granted on top of maxFdp (minutes). */
  discretion?: number;
  /** v0.7.3 planned extension (CS FTL.1.205(b)); set only by the planner. */
  ext?: true;
  /** v0.7.3 split duty (CS FTL.1.220): where, net break, crew room or hotel, the flight after the break. */
  split?: { at: string; net: number; room: 'lounge' | 'hotel'; flightId: string };
  /** v0.7.3 Table 2/3 max FDP (discretion base after an extension). */
  basicFdp?: number;
  /** v0.7.3 cabin crew report this much before the pilots (absent = type default; 0 when their table would bind). */
  cabinEarly?: number;
  /** v0.7.3 extra cabin crew the rest plan needs. */
  restExtra?: number;
  /** v0.7.3 report time the crew were told (delayed reporting, CS FTL.1.205(d)). */
  notified?: Minute;
  /** v0.7.3 the player chose 4 pilots. */
  forceAug?: 2;
  /** v0.7.3 crewed at load from an older save within 72 h: augmentation kept without a rest-plan check. */
  legacyRest?: true;
  /** v0.9 FDP planned at report (report → last scheduled arrival then): discretion only when this was legal (§U.3). Old saves: computed lazily. */
  plannedFdp?: number;
  /** v0.9 crew slip: this duty takes over (or hands over) at this tech stop (§W). */
  slipAt?: string;
  /**
   * Crew-planning round: when the early heads-up last read this duty (crew/control.ts earlyShort: every 6 h at most).
   * Saved, so a reloaded game reads it when the original would (absent: read now).
   */
  earlyRead?: Minute;
  /**
   * v0.12.1 (review, CREW-8) the crew stayed on duty at the gate until this time (a duty split after its next leg was
   * held): the duty releases then, never back at the last landing, so the rest after it starts when it really does.
   */
  heldTo?: Minute;
  /**
   * v0.23.1 a later report time logged on the roster than the crew really reported (crew/logLater.ts): the roster and the
   * crew logs read the report `min` minutes later, which hides a rest or day-length limit by that much. `real` is the
   * report the crew kept; `crewIds` the crew whose limit it hides. At most one per duty, at most BAL.logLater.capMin.
   */
  logged?: LoggedReport;
}

/** v0.23.1 the logged (falsified) report of a duty: see Duty.logged. */
export interface LoggedReport {
  min: number;
  at: Minute;
  limit: 'fdp' | 'rest';
  crewIds: string[];
  real: Minute;
}

/** v0.23.1 one roster change on record (OpsState.adjusted): found later by a crew report or the authority's audit, or never. */
export interface AdjustRecord {
  t: Minute;
  dutyId: string;
  no: string;
  min: number;
  limit: 'fdp' | 'rest';
  crewIds: string[];
  /** When it comes to light (decided on the day, a side-stream roll) and how; absent: never. */
  foundAt?: Minute;
  how?: 'report' | 'audit';
  /** It came to light (the fine and the finding are on record). */
  found?: true;
}

/** A crew complement's trip: duties from base back to base (or a deployment at a client base). */
export interface Pairing {
  id: string;
  aircraftId: string | null;
  contractId: string | null;
  /** Set for one crew set's tour at a deployment (arrive → leave); null for base → base trips. */
  deploymentId: string | null;
  base: string;
  start: Minute;
  end: Minute;
  dutyIds: string[];
  slots: CrewSlot[];
  status: 'planned' | 'active' | 'done' | 'broken';
  legality: Legality;
  /** B2: deployment tour of crew set `set`, on station for duties reporting in [from, to). */
  tour?: { set: number; from: Minute; to: Minute };
  /** B2: with legality 'illegal' from a crew member's limits, the report of the first duty they can't fly. */
  illegalFrom?: Minute;
}

/**
 * A crew station at a client base (wet season base, AOG cover). Crew sets are positioned in and out every
 * policies.rotationWeeks; each set's tour is a Pairing; days off inside the tour are spent at the hotel.
 */
export interface Deployment {
  id: string;
  contractId: string;
  aircraftId: string;
  base: string;
  start: Minute;
  end: Minute;
  /** Sets on station needed for the duty pattern (DESIGN §5.3). */
  setsOnStation: number;
  /** Tours (Pairing ids), in arrival order. */
  pairingIds: string[];
  /** B2: first tour change per set (staggered); later changes every rotationWeeks. */
  anchors?: Minute[];
  /** B2: sets from the initial sizing (later growth is capped at one more). */
  sized?: number;
  /** v0.12.1 sized on the programme's own duties (absent: on its positioning alone, or an older save: sized again when they come). */
  work?: true;
  /** v0.18.2 a set stood down (fewer needed): no tour of set s from this minute (its last tour's end). */
  setEnd?: Record<number, Minute>;
  /** v0.27.4 a base started late by the v0.27.3 bug: the end of its ramp-up (its first crew change), kept once found (crew/depRefund.ts). */
  rampEnd?: Minute;
  /** v0.27.4 the job's flight numbers in that ramp-up, kept with rampEnd (old flights are pruned before it ends). */
  rampNos?: string[];
  /** v0.27.4 the first period's start of a set added later to a base whose crews change together (duties.ts joinGrid). */
  setFrom?: Record<number, Minute>;
  /** v0.27.4 per set of an older base (changes a few days apart): the common change it joins (duties.ts alignDeployments). */
  join?: Record<number, Minute>;
}

export interface HireOrder {
  id: string;
  role: Role;
  family: RatingFamily;
  base: string;
  /** Crew member created at order time with status 'joining'. */
  crewId: string;
  ordered: Minute;
  ready: Minute;
  cost: number;
  /** v0.7.2 cabin crew hired for several types (family first). */
  families?: RatingFamily[];
}

/** v0.26 'airport': a Category C aerodrome qualification (TrainingItem.airport). */
export type TrainingKind = 'typeRating' | 'command' | 'sccm' | 'conversion' | 'airport';

export interface TrainingItem {
  id: string;
  crewId: string;
  kind: TrainingKind;
  family: RatingFamily;
  start: Minute;
  end: Minute;
  cost: number;
  /** v0.6: conversion class this course belongs to. */
  classId?: string;
  /** v0.26 the Category C aerodrome of an 'airport' qualification. */
  airport?: string;
  /** Careers round: a command course with phases and a final check that can be failed (absent on older items: they pass). */
  check?: true;
  /** Courses round: booked to start after the person's current trip, tour or kept leave (crew/courseStart.ts). */
  after?: 'trip' | 'tour' | 'leave';
}

/** v0.6: a conversion class (bulk type rating): up to BAL.conv.classMax crew of one group and course. */
export interface TrainingClass {
  id: string;
  /** 'A330-P1' / 'A330-C2'. */
  no: string;
  family: RatingFamily;
  group: 'pilot' | 'cabin';
  course: 'full' | 'ccq';
  start: Minute;
  end: Minute;
  crewIds: string[];
  costPerHead: number;
  status: 'planned' | 'running' | 'done' | 'cancelled';
  /** Cabin crew at 3 types: the rating each gives up at completion. */
  drop?: Record<string, RatingFamily>;
}

// ======================================================================
// Maintenance (B3)
// ======================================================================

export type MaintKind = 'A' | 'C' | 'AOG' | 'line' | 'paint' | 'refit' | 'return';

export interface MaintenanceEvent {
  id: string;
  aircraftId: string;
  kind: MaintKind;
  at: string;
  start: Minute;
  end: Minute;
  cost: number;
  status: 'planned' | 'inWork' | 'done' | 'cancelled';
  /** Planned by the player/auto-planner, or forced (AOG, overdue). */
  planned: boolean;
  cause?: string;
  ev: number;
  /** B3: ferry legs booked to reach the check; when it was booked; the start it was booked for (later shifts move start). */
  ferryIds?: string[];
  booked?: Minute;
  bookedStart?: Minute;
  /** v0.5.1: client paint-in or strip at a paint shop. */
  paint?: { phase: 'in' | 'out'; contractId: string };
  /** v0.7 cabin refit: the cabin fitted at the end. */
  refit?: { cabin: Cabin; /** v0.7.2 crew rest seats at the end */ restSeats?: number };
  /** v0.7.3 crew rest refit fitted at the end (home refit or C-check add-on). */
  restFit?: RestRefitId;
  /** v0.7.4 a client cabin reconfiguration ('in' before the contract, 'out' the change back): the client's share is invoiced at the end. */
  clientCabin?: { contractId: string; phase: 'in' | 'out' };
  /** v0.7 lease return check: the aircraft leaves the fleet at the end. */
  leaseReturn?: boolean;
  /** v0.7.1 AOG: how it is being fixed once decided (the card's WHY); undefined while the decision is open or in old saves. */
  fix?: 'local' | 'courier' | 'team';
  /** v0.7.2 C-check at an MRO hub; ferry home legs. */
  hub?: { code: string; name: string; price: number };
  homeIds?: string[];
  /** v0.9 round 4: a C-check inducted inside its interval (judged at induction, not at release). */
  onTime?: boolean;
  /** v0.26 a 'paint' visit that puts new registration marks on (ops/rereg.ts): the marks, and the costs posted when it ends. */
  rereg?: ReregJob;
}

/** v0.26 a re-registration: old and new marks, a personalised (out-of-sequence) mark, and the cost lines posted at the end. */
export interface ReregJob {
  from: string;
  to: string;
  personal: boolean;
  lines: ReregLine[];
}
export interface ReregLine { id: string; label: string; amount: number; cat: LedgerCat }

// ======================================================================
// Inbox (B3 owns events/decisions; any module may post messages via engine/messages.ts)
// ======================================================================

export type MessageCat = 'ops' | 'crew' | 'commercial' | 'tech' | 'finance' | 'company' | 'goal';

export interface Ref {
  /** v0.7 'market': an aircraft market offer. v0.7.1 'cash' | 'statement' (Finance), 'decision' (the decision modal). */
  kind: 'flight' | 'aircraft' | 'contract' | 'offer' | 'crew' | 'maint' | 'airport' | 'market' | 'cash' | 'statement' | 'decision'
    /** v0.8 */
    | 'client' | 'rival' | 'event'
    /** v0.9 a department head (Company › Team); v0.9 round 4 a receivable (Finance) for credit control's notes. */
    | 'head' | 'receivable'
    /** v0.11 a ramp inspection, an audit finding (Company › Safety). */
    | 'ramp' | 'audit'
    /** v0.14 a tender (Contracts › Tenders), a sales trip (Company › Team › Sales trips). */
    | 'tender' | 'trip'
    /** v0.16 a loan (Finance › Financing), a pipeline lead or a broker (Contracts › Sales), a sales manager or the compliance manager (Team). */
    | 'loan' | 'lead' | 'broker' | 'rep' | 'compliance'
    /** v0.16.3 the debt plan on Finance (deferrals, the investor's board, the restructuring). */
    | 'debt'
    /** v0.17 a request to lessors or airlines; a lease deal in progress (Fleet › Market). */
    | 'rfp' | 'deal'
    /** v0.19 a scheduled route (Contracts › Network: its page). */
    | 'route';
  id: string;
}

export interface Message {
  id: string;
  t: Minute;
  tone: 'info' | 'good' | 'warn' | 'bad';
  cat: MessageCat;
  title: string;
  body: string;
  read: boolean;
  ref?: Ref;
  /** v0.7: market alerts (UI may hide them) and ladder steps (celebration). v0.7.1 'crewRed': the red crew-shortage stage (sound hook). */
  topic?: 'market' | 'ladder' | 'crewRed' | /** v0.8 world events (never toast) */ 'world'
    /** v0.9 the red crew-out-of-hours stage; an achievement; a department head's note. */
    | 'crewHours' | 'achievement' | 'head'
    /** v0.12 a scenario's own note (goals, script). */
    | 'scenario'
    /** v0.19 a scheduled route's note (launch stages, sales, passengers). */
    | 'network'
    /** v0.30.9 a contract renewal reminder. */
    | 'renewal';
  /** v0.7.1 the problem this message is about, and its severity when posted (a snapshot for the badge once the problem is gone). */
  problem?: ProblemRef;
  hurt?: { money: number; pax: number; delayMin: number; level: 'none' | 'low' | 'high' };
  /** Alarm self-check: the alarm was re-checked on its own before it chimed; the evidence (who, which limit, value vs limit, when). */
  checked?: string[];
  /** v0.30.9 snoozed in the Inbox until this time (it comes back unread). */
  snooze?: Minute;
}

/** Alarm self-check: one alarm the check withheld (it disagreed): kept for the dev panel and filed into Bug reports. */
export interface SelfCheckRecord {
  t: Minute;
  kind: 'short' | 'hours' | 'early' | 'takenOff' | 'rest';
  flightId: string;
  no: string;
  /** The alarm's title as it would have read. */
  title: string;
  /** Why it was withheld. */
  why: string;
  evidence: string[];
}

/**
 * v0.22.1 one crew alarm that reached the player (confirmed by the self-check): kept until the UI files it, quietly, into
 * Bug reports with a snapshot, so every alarm can be cross-checked later (scripts/crewcheck.ts).
 */
export interface CrewAlarmRecord {
  t: Minute;
  kind: 'short' | 'hours' | 'early' | 'takenOff' | 'rest';
  flightId: string;
  no: string;
  /** 'JED–LGW 4 May 10:15'. */
  leg: string;
  /** The alarm's title as the Inbox shows it. */
  title: string;
  /** The planner's evidence (the self-check's "Checked ✓" lines). */
  evidence: string[];
}

export interface SelfCheckState {
  confirmed: number;
  withheld: number;
  /** The last 20 withheld, newest first. */
  log: SelfCheckRecord[];
  /** Withheld ones still to be filed into Bug reports by the UI (takeSelfCheckRecords). */
  pending: SelfCheckRecord[];
  /** v0.22.1 confirmed alarms still to be filed into Bug reports by the UI (takeCrewAlarmRecords); at most 40 wait. */
  alarms?: CrewAlarmRecord[];
}

export interface DecisionOption {
  id: string;
  label: string;
  desc: string;
  tone?: 'good' | 'warn' | 'bad';
  /** Cost/benefit chips, e.g. '−$12K', 'Morale −3'. */
  chips?: string[];
}

export interface Decision {
  id: string;
  t: Minute;
  /** Resolver key (see ops/events.ts). */
  kind: string;
  title: string;
  body: string;
  options: DecisionOption[];
  /** Applied automatically at expiry. */
  defaultOption: string;
  expires: Minute;
  ref?: Ref;
  data?: Record<string, string | number | boolean>;
}

// ======================================================================
// Finance (ledger primitive in engine/ledger.ts; statements/receivables B3)
// ======================================================================

export type LedgerCat =
  | 'acmiRevenue' | 'charterRevenue' | 'otherRevenue'
  | 'fuel' | 'airportFees' | 'rent' | 'reserves' | 'salaries' | 'perDiem' | 'hotels' | 'deadhead' | 'maintenance' | 'checks'
  | 'insurance' | 'overhead' | 'training' | 'hiring' | 'penalties' | 'subcharter' | 'approvals' | 'interest' | 'capex' | 'assetSale'
  /** v0.5.1: client paint-in and strip. */
  | 'paint'
  /** v0.7: cabin refits; lease return costs. */
  | 'refit' | 'leaseReturn'
  /** v0.7.1: private jets chartered to position crew. */
  | 'crewJet'
  /** v0.8: dry lease out rent and reserves; war-risk insurance per landing. */
  | 'leaseIncome' | 'warRisk'
  /** v0.11 Operations: diversions (handling, passenger care, hotels), extra handling, ramp fixes, audit corrective actions. */
  | 'disruption' | 'compliance'
  /** v0.11 a ferry company (or the seller) delivering an aircraft we may not ferry ourselves (ETOPS). */
  | 'delivery'
  /** v0.14 sales trips and trade fairs (tickets, passes, hotels); receivables written off when a client fails. */
  | 'sales' | 'badDebt'
  /** v0.14.1 a lessor's consent to sub-lease (a dry lease out of a leased-in airframe); was booked as rent. */
  | 'consent'
  /** v0.16 finance: interest earned on spare cash (revenue); bank fees (arrangement, commitment, waiver, early repayment, factoring); brokers' commission shown apart. */
  | 'interestIncome' | 'bankFees' | 'commission'
  /** v0.16.3 distress finance (engine/finance/distress.ts): deferral premiums, payment-plan fees, early-payment discounts, restructuring costs and write-offs (a gain). */
  | 'distress'
  /** v0.17 a lease transition (tech reps, fleet-standard mods, registration, the CAMO's work); a cost (engine/leasing). */
  | 'transition'
  /** v0.19 scheduled routes (engine/network, UPDATE-0.19.md §N.1): revenue lines. */
  | 'ticketRevenue' | 'cargoRevenue' | 'ancillaryRevenue'
  /** v0.19 scheduled routes: cost lines. */
  | 'handling' | 'catering' | 'paxServices' | 'navCharges' | 'distribution' | 'marketing' | 'paxComp' | 'routeSetup'
  /** v0.22.1 money given back for a game error (crew/planRefund.ts: the crew-planning error behind CVE166); revenue, a one-off. */
  | 'refund';

export interface MonthStatement {
  month: MonthKey;
  /** Revenue positive, costs negative (accrual: revenue when invoiced). */
  lines: Partial<Record<LedgerCat, number>>;
  /** Block hours flown (revenue + positioning) in the month. */
  bh: number;
  cashStart: number;
  cashEnd: number;
  closed: boolean;
  /**
   * v0.27.5 (28 Feb 2029 Chevron: "where did the money come from?") the cash that moved this month by where it came
   * from or went (core/ledger: every post and cashOnly). Absent in months before v0.27.5: the Finance cash chart
   * shows what it cannot split as "Other".
   */
  cash?: Partial<Record<CashKind, number>>;
}

/** v0.27.5 where a cash movement came from or went (the Finance cash chart's bars). */
export type CashKind = 'clients' | 'bills' | 'investor' | 'bank' | 'aircraft' | 'other';

export interface Receivable {
  id: string;
  clientId: string;
  contractId: string | null;
  desc: string;
  amount: number;
  issued: Minute;
  due: Minute;
  /** When the client will actually pay (rolled at issue from its reliability; hidden from the UI). */
  payAt: Minute;
  paid: Minute | null;
  /** Revenue category it is booked under. */
  cat: LedgerCat;
  /** B3: overdue reminders sent (days overdue: 7, 30); sold to a factor. */
  nudged?: number;
  factored?: boolean;
  /** v0.9 credit controller: reminders sent (days overdue: 3, 10). */
  chased?: number;
  /** v0.14 written off: the client went into administration (commercial/crises.ts); never paid, never chased. */
  written?: true;
  /** v0.16 finance: sold to the bank (engine/finance factoring): the advance paid, the fee, with or without recourse; settled when the client paid; bought back when it never did (recourse). */
  factor?: { advance: number; fee: number; recourse: boolean; at: Minute; settled?: Minute; boughtBack?: Minute };
  /** v0.16.3 we asked the client to pay early (once per invoice): the discount given, or refused. */
  prepay?: { at: Minute; discount: number; refused?: true };
}

export interface Finance {
  /** Accruing statement for the current month. */
  current: MonthStatement;
  history: MonthStatement[];
  receivables: Receivable[];
  /** B3 solvency: cash negative since; rescues taken; rescue refused; last low-cash warning. */
  negSince?: Minute | null;
  rescues?: number;
  /** v0.16.2 when the rescue was signed (load repair runs once). */
  rescuedAt?: Minute;
  refusedRescue?: boolean;
  lowCashAt?: Minute;
}

// ======================================================================
// Market, rivals, goals (B3)
// ======================================================================

export interface AircraftOffer {
  id: string;
  typeId: string;
  kind: 'dryLeaseIn' | 'buy';
  lessor: string;
  builtYear: number;
  /** v0.10 airframe variant (engines, door layout) where the type has them. */
  variant?: string;
  cabin: Cabin;
  rentPerMonth: number;
  reservesPerFH: number;
  leaseMonths: number;
  price: number;
  deposit: number;
  /** Delivery lead time once signed (days). */
  leadDays: number;
  expires: Minute;
  /** v0.7: handover airport (load ??= homeBase), its text, ex-operator, new-build slot, when posted. */
  site?: string;
  where?: string;
  exOperator?: string;
  newBuild?: boolean;
  created?: Minute;
  /** v0.7: the market index the rent was priced at (absent = 1). */
  index?: number;
  /** @deprecated v0.7.3: read `rest`. v0.7.2 crew rest fitted (rolled at creation, copied on acquisition). */
  crewRest?: { bunks: boolean; seats: number };
  /** v0.7.3 in-flight rest facilities (rolled at creation, copied on acquisition; old open offers: ??= migrateRest). */
  rest?: AcRest;
  // v0.17 (UPDATE-0.17.md §D–§J; all optional: an offer without `source` is a legacy offer and signs as before).
  /** Where it came from: a lessor call, a proposal to our request, a failure batch, a short-term sublease, a new-build slot. */
  source?: OfferSource;
  lessorId?: LessorId;
  rfpId?: string;
  batchId?: string;
  band?: AgeBand;
  /** Our lessor rating it was quoted at, the deposit in months, the holding deposit paid at the letter of intent. */
  grade?: CreditGrade;
  depositMonths?: number;
  holding?: number;
  /** Minimum flight hours a month billed as reserves; the half-life share at return. */
  minFH?: number;
  halfLifeShare?: number;
  /** The day the aircraft is free (still with its airline until then). */
  freeAt?: Minute;
  /** Why this rent: one line per factor ('36 months', +0.04). */
  why?: { label: string; pct: number }[];
  /** Transition cost due at signing. */
  transition?: number;
  /** Proposal validity (else `expires`). */
  validUntil?: Minute;
  /** A short-term sublease: the airline, its base and the fixed return date. */
  spot?: { airline: string; base: string; returnAt: Minute };
  /** v0.17 (player addition, §T) an exotic type (A380, 747, A340-500/600…): the extra security asked to deal below the lessor's grade. */
  exoticSecurity?: number;
  // v0.17 supply
  /** Up-front reserves deposit (grade D, an exotic at C): months of minimum-hours reserves, paid at signing, refunded at return. */
  reservesDeposit?: number;
  /** The airline or administrator behind a failure batch ('TAROM'). */
  batchOf?: string;
}

export interface Market {
  aircraft: AircraftOffer[];
  /** Fuel price USD per tonne. */
  fuelPrice: number;
  /** Demand index per segment (1 = normal). */
  narrowIndex: number;
  wideIndex: number;
  /** B3: guaranteed offers already made (narrowbody lease in month 1–2, old widebody by month 4–6). */
  gotNarrow?: boolean;
  gotWide?: boolean;
  /** v0.7: the post-filing widebody offer was made. */
  gotWideFiled?: boolean;
  /** v0.8 market cycle (ops/market.ts). load: ??= steady until now + 9 months */
  cycle?: { phase: MarketPhase; since: Minute; until: Minute; narrowOff: number; wideOff: number };
  /** v0.8 demand shocks added by segIndex. load: ??= [] */
  shocks?: MarketShock[];
  /** v0.8 last month's indices and fuel (outlook trend arrows). */
  prev?: { narrow: number; wide: number; fuel: number };
}

/** v0.8 ACMI market phase. */
export type MarketPhase = 'boom' | 'steady' | 'soft' | 'slump';
/** v0.8 a demand shock on a segment until a time. */
export interface MarketShock { id: string; seg: 'narrow' | 'wide' | 'all'; delta: number; until: Minute; text: string; eventId?: string }

export interface Rival {
  id: string;
  name: string;
  country: string;
  base: string;
  fleet: { typeId: string; count: number }[];
  /** Price multiplier vs list (0.85–1.2) and service quality 0–1. */
  priceFactor: number;
  quality: number;
  personality: 'cheap' | 'premium' | 'rescue' | 'military' | 'steady' | /** v0.8 */ 'big';
  /** v0.8 (contracts/rivals.ts load). */
  status?: 'active' | 'ceased';
  ceasedAt?: Minute;
  /** v0.8 its Client record (kind 'operator') for sub-charter in. */
  clientId?: string;
  /** v0.8 0–1 how booked this month. */
  load?: number;
  /** v0.8 last 10: fleet changes, jobs it took, hires both ways. */
  log?: [Minute, string][];
  won?: number;
  hiredThem?: number;
  hiredUs?: number;
  /** v0.8 aircraft count 12 months ago (rolling monthly history, newest last, max 13). */
  fleetYearAgo?: number;
  fleetHist?: number[];
}

export interface GoalState {
  id: string;
  done: Minute | null;
}

// ======================================================================
// Simulation queue (engine core)
// ======================================================================

export type SimEventType =
  | 'day' | 'month'
  | 'flight.dep' | 'flight.arr'
  | 'duty.report' | 'duty.release'
  | 'maint.start' | 'maint.end'
  | 'offer.spawn' | 'offer.expire' | 'offer.reply'
  | 'contract.start' | 'contract.end'
  | 'crew.join' | 'training.done'
  | 'payment'
  | 'aircraft.delivery' | 'lease.end'
  | 'approval.done'
  | 'decision.expire'
  /** v0.7.1: the hourly crew-shortage ladder tick (crew/control.ts escalateShortages). */
  | 'crew.alert'
  /** v0.7.2: an agreed aircraft sale closes (ops/sale.ts). */
  | 'aircraft.sale'
  /** v0.8: a rival's bid lands; a world event starts / ends; a dry lease starts / is collected. */
  | 'rival.bid' | 'world.start' | 'world.end' | 'lease.out' | 'lease.back'
  /** v0.11 Operations: a timed disruption (mid-flight diversion, a sick call at the hotel). */
  | 'ops.event';

export interface SimEvent {
  t: Minute;
  /** Tie-breaker: insertion order (deterministic). */
  seq: number;
  type: SimEventType;
  /** Entity id the event is about ('' for day/month). */
  id: string;
  /** Entity version at scheduling time; handlers ignore the event if the entity's ev changed. */
  v: number;
}

// ======================================================================
// Root
// ======================================================================

export interface Stats {
  /** v0.24 clients met (Client.met) and sold flying (Aircraft.bookDays) are recorded as they happen: an older save is
   *  backfilled once on load, then never again (a reload must play on exactly as the game would have). */
  v024?: { met?: true; booked?: true };
  /** v0.26 Category C airport qualifications given to the pilots who already flew there (crew/airportQual.ts), once. */
  v026?: { catC?: true };
  /** v0.18.1 annual leave requests: made, approved, declined (by the peak-month rule, by the share away, by the player), withdrawn. */
  leave?: { asked: number; approved: number; declined: number; peak: number; share: number; byYou: number; withdrawn: number; /** v0.19.3 tickets home / back booked inside annual leave begun away. */ tripsHome?: number; tripsBack?: number };
  /** v0.12.1 approvals at departure: when each job ('<contract>|<aircraft>') last got the 'approvalLate' decision; revenue legs stopped at the gate. */
  gateAsked?: Record<string, Minute>;
  gateStopped?: number;
  /** v0.8 fix pack: offers' and contracts' `requirements.body` means the client asks for one (older saves: stripped once on load). */
  bodyAsked?: boolean;
  /** v0.16.4 open narrowbody wet asks (an A320-size base, cover, capacity lease, sub-charter) given body 'narrow' once on load. */
  narrowAsked?: boolean;
  /** v0.22.1 empty legs re-timed to wait for their crew (crew/control.ts waitForCrew). */
  emptyWaits?: number;
  /** v0.22.1 flights marked short of crew by an older build were rostered again once on load (crew/control.ts redoShortOnLoad). */
  sideTripRedo?: boolean;
  /** v0.23 the same once more for crew planned person by person: flights an older build left short are rostered again once on load. */
  perCrewRedo?: boolean;
  /** v0.25 r2 detachments sized again once on load (crew/duties.ts resizeDeployments): an older save's grown sets stood down before the first midnight. */
  resizeOnLoad?: boolean;
  /** v0.25 r2 tours an older build planned past the rotation were crewed again from home once on load (crew/roster.ts repairAwayOnLoad). */
  awayOnLoad?: boolean;
  /** v0.27.4 the v0.10.1 missed-ticket repair (crew/index.ts repairMissedTickets) has run on this save: it reads crew
   *  away from a ride's station with no flight out on record as never boarded, wrong once that flight is pruned. */
  missedOnLoad?: boolean;
  /** Records round: the sick calls still on file (40 days) were copied into the crew records once on load (crew/record.ts). */
  recOnLoad?: boolean;
  /** Exits round: crew moved onto the pay scale's steps once on load (crew/payScale.ts), nobody's pay cut. */
  payScaleOnLoad?: boolean;
  /** Courses round: cabin crew and pursers moved onto one flat rate each once on load (crew/union.ts), nobody's pay cut. */
  cabinFlatOnLoad?: boolean;
  /** v0.29.1 the last staff number issued (crew/staffNo.ts): numbers are never reused. */
  staffNo?: number;
  /** Exits round: crew let go by each way out (crew/exits.ts). */
  exits?: Partial<Record<'probation' | 'dismissal' | 'redundancy' | 'package', number>>;
  /** v0.22.1 the one-off refund for the crew-planning error (crew/planRefund.ts): the amount given back (0: nothing to refund); absent on an older save until it loads. */
  planRefund?: number;
  /** v0.23.2 the one-off repair and refund for ferries stuck away while their job's flights were cancelled (ops/ferryRepair.ts): the amount given back (0: nothing); absent on an older save until it loads. */
  ferryRefund?: number;
  /** v0.27.3 money given back for a deployment that started at its contract's end (crew/depRefund.ts): the messages paid back and the total; absent on an older save until it loads. */
  depRefund?: { paid: string[]; money: number };
  /** v0.28.1 the one-off refund for legs held waiting for a reserve who stands by (crew/reserveHoldRefund.ts): the messages paid back and the total; absent on an older save until it loads. */
  reserveHold?: { paid: string[]; money: number };
  /** v0.16.4 aircraft told stuck away from base (awayIdle card), with when that stay began (told once a stay). */
  awayTold?: Record<string, Minute>;
  /** Peak-staffing round: busy-month gaps already told in the Inbox ('<month key>|<family>|<role>'; past months pruned). */
  peakWarned?: string[];
  /** v0.30.4 crew gaps in the next weeks already told ('family|role|first day'). */
  gapWarned?: string[];
  /** v0.18.2 hiring holds told (`month|family`). */
  holdWarned?: string[];
  /** v0.25 r2 passengers on our revenue legs (estimated 85 % full where a leg has no count); absent on a save from
   *  before v0.25 r2 (never counted), which then has no passenger milestones. */
  paxFlown?: number;
  /** v0.25 r2 milestones already told ('legs:1000', 'bh:5000', 'pax:100000', 'year:2'); an older save marks what it had passed on load. */
  milestones?: string[];
  /** v0.25 r2 when the last passenger letter came in (ops/letters.ts); absent: none yet. */
  letterAt?: Minute;
  /** Lifetime billable block minutes and revenue legs. */
  blockMin: number;
  legs: number;
  onTime: number;
  delayed: number;
  cancelled: number;
  contractsDone: number;
  bestMonthProfit: number;
  /** B3: departures, AOGs, legs whose crew was missing/illegal at departure, legs flown with an illegal duty,
   *  decisions taken, augmented long-haul duties and ULR sectors flown, legs sub-chartered. */
  departures?: number;
  aogs?: number;
  uncovered?: number;
  illegalFlown?: number;
  /** Duties that left with a crew member over a limit (rest, recovery, location, status…; counted at the first leg). */
  illegalCrewFlown?: number;
  decisions?: number;
  augmentedDuties?: number;
  ulrSectors?: number;
  subchartered?: number;
  /** B3: when recent player decisions were posted (last 7 days; pacing budget). */
  askedAt?: number[];
  /** B3: landing-permit risk of signed trips by contract id (offers are pruned after signing); dropped once rolled. */
  permits?: Record<string, number>;
  /** v0.6: crew who left after resigning; conversion classes completed. */
  resigned?: number;
  conversions?: number;
  /** v0.6: weekly company morale averages, newest last, max 12. */
  moraleWeeks?: number[];
  /** v0.6: last quiet-week gap-fit offer. */
  lastGapOfferAt?: Minute;
  /** v0.14 the last ordinary market offer (the quiet-week floor waits this long). */
  lastMarketOfferAt?: Minute;
  /** v0.6: low-morale message given (rearmed above 55). */
  moraleLowWarned?: boolean;
  /** v0.6: rated pilot hires of the last 30 days [ordered, 'family:role', count] (the rated market's pool). */
  ratedHires?: [Minute, string, number][];
  /** Careers round (crew/career.ts): per family, the last internal upgrade booked and the last captain hired from outside. */
  upgradedAt?: Record<string, Minute>;
  cptOutsideAt?: Record<string, Minute>;
  /** v0.6: required seats an on-board spare took over this month (reset by the monthly morale line). */
  sparesCovered?: number;
  /** v0.10.2 technical dispatch reliability by day (day number → [revenue departures, technical failures: off > 15 min
   *  late or cancelled for a technical reason]); 366 days kept. Older saves: seeded at load from onTimeM and the AOGs. */
  techDisp?: Record<number, [number, number]>;
  /** v0.19.4 the same record by aircraft (aircraft id → day → [revenue departures, technical failures]) since
   *  `techAcSince` (older saves: from the load), and the technical failures themselves (366 days): the ETOPS fleet's
   *  record and the approval card's breakdown. */
  techAc?: Record<string, Record<number, [number, number]>>;
  techAcSince?: Minute;
  techFails?: TechFail[];
  /** v0.19.4 counters: out-of-reach jobs offered, widebody tenders issued, leads whose offer kept the lead's body. */
  v0194?: { reach?: number; wideTenders?: number; leadKept?: number; leadChanged?: number };
  /** v0.27 'rest of summer' leases offered this summer (contracts/summerLift.ts), and in all. */
  summerLift?: { year: number; n: number; total: number };
  /** v0.7: illegal-crew and AOG incidents (pruned after 365 days; the Ladder's illegal-duty check). */
  incidents?: [Minute, 'illegalCrew' | 'aog'][];
  /** v0.7: deliveries, days delivery ferries waited for pilots, refits, lease returns and extensions, authority findings. */
  deliveries?: number;
  deliveryWaitDays?: number;
  refits?: number;
  leaseReturns?: number;
  leaseExtensions?: number;
  findings?: number;
  /** v0.7.1 Crew Control: jets chartered and spend, fixes applied by kind, ladder stages reached. load: crewFixes ??= {} */
  jets?: number;
  jetSpend?: number;
  crewFixes?: Partial<Record<CrewFix, number>>;
  crewAmber?: number;
  /** Crew-planning round: early heads-ups (trips the roster cannot crew, announced beyond the amber stage). */
  crewEarly?: number;
  crewRed?: number;
  /** v0.7.2: std of company legs sub-chartered (90 days); aircraft sold; leases returned early; captain-as-FO duties. */
  subLog?: Minute[];
  /** v0.7.2: reliability lost to sub-charters, all time (≤ 0). */
  subHit?: number;
  /** v0.7.2: [time, clientId, reliability ≤ 0] of recent hand-overs (the 7-day cap per client). */
  subCap?: [Minute, string, number][];
  sales?: number;
  earlyReturns?: number;
  asFo?: number;
  /** v0.7.3 planned extensions, split duties, standby call-ins, crew rest refits, delayed reports, discretion reports, rest plans not possible. */
  extensions?: number;
  splits?: number;
  standbyCalls?: number;
  restRefits?: number;
  delayedReports?: number;
  discretionReports?: number;
  restTooShort?: number;
  /** v0.8 counters (bot print, Company). load: ??= zeros */
  v08?: StatsV08;
  /** v0.9 counters (heads, achievements, slips, out of hours, discretion). load: ??= zeros */
  v09?: StatsV09;
  /** v0.16 counters (finance, prestige, sales, filter, compliance). load: ??= zeros */
  v016?: StatsV016;
}

/** v0.16 counters (UPDATE-0.16.md; the bot prints them). */
export interface StatsV016 {
  /** Visibility earned by the level of the client it came from; stretch offers made and signed. */
  visibilityFrom: Record<Prestige, number>; stretchOffers: number; stretchSigned: number;
  /** Offers hidden by the filter. */
  hidden: number;
  /** Leads opened, gone cold, lost, signed; pitches made; broker deals. */
  leads: number; leadsCold: number; leadsLost: number; leadsSigned: number; pitches: number; brokerDeals: number;
  /** v0.16 balance: leads opened by source (the bot's read-out). */
  leadsBy?: Partial<Record<LeadSource, number>>;
  /** Credit draws, covenant breaches, loans taken, leasebacks, invoices factored. */
  draws: number; breaches: number; loans: number; leasebacks: number; factored: number;
  /** Ramp findings the compliance manager's work avoided (rounded). */
  rampSaved: number;
}

export interface StatsV09 {
  /** Revenue sectors in a row flown with a legal crew (counted from the first contract). */
  legalStreak: number;
  /** MonthKey → [departures, held for crew] (crew coverage per month; last 14 kept). */
  cover: Record<number, [number, number]>;
  slips: number; oohRed: number; oohAmber: number; discretionUsed: number; discretionRefused: number;
  headHandled: number; headMistakes: number; jumboLoads: number; lateGovPaid: number; cOnTime: number;
  /** Discretion applied with plannedFdp > maxFdp or before report (bot target 0). */
  discretionPlanned?: number;
  /** First AOG away from base fixed without a sub-charter; standby call-ins; augmented duties flown with a legal rest plan; 747 revenue sectors. */
  outstationFix?: number; restPlans?: number; queenSectors?: number; antarctic?: number;
  /** Days since the last leg cancelled by us / last overdue check began (for the streak achievements). */
  lastCancel?: Minute; lastOverdue?: Minute;
  /** Signed offers a rival was bidding on; evacuation/repatriation and Hajj contracts completed. */
  firstCall?: number; homeSafe?: number; hajjDone?: number;
  /** v0.12.1 world tours completed (the 'Around the world' achievement). */
  tourDone?: number;
  /** Month results by year (calendar-year net). */
  yearNet?: Record<number, number>;
  /** MonthKey → [revenue departures, on time (≤ 15 min)] (the clockwork achievement; last 14 kept). */
  onTimeM?: Record<number, [number, number]>;
  /** Widebody offers made and those that were jumbo loads (§Y.2: the share is capped). */
  offersWide?: number; offersJumbo?: number;
  /** §R roster planning counters (crew/dayPlan.ts rosterStats). */
  roster?: StatsRoster09;
  /** v0.9 fix: since when Reliable is at the bar (the watch desk). `bigDone` is no longer counted (round 4: every contract counts). */
  bigDone?: number; reliableSince?: Minute;
}

/** v0.9 §R: crew-days by kind (counted as each day closes), call-outs, broken days off, the longest recovery gap seen. */
export interface StatsRoster09 {
  offDays: number; sbyHome: number; sbyHotel: number; asby: number; res: number; leaveDays: number; flying: number; otherDays: number;
  callOuts: number; offBroken: number; offBreaches: number; maxRecGapH: number;
  /** Days off the planner moved for a tour crewed over them (no morale). */
  offMoved?: number;
  /** v0.9 round 3: published days off swapped by agreement for short-notice work (crew control's ask, morale −3). */
  offSwaps?: number;
  /** v0.12.1 days off bought back (worked for pay, the day repaid later) and what they cost. */
  offBought?: number; offBoughtPaid?: number;
  /** Crew-months closed and those below 7 days off. */
  months: number; monthsLow: number;
  /** v0.9 round 4: crew-years closed (at the December close) and those below 96 free days pro rata. */
  years?: number; yearsLow?: number;
}

// ======================================================================
// v0.9 Department heads (ops/heads.ts) and achievements (ops/achievements.ts)
// ======================================================================

export type HeadId = 'opsControl' | 'maintPlanner' | 'crewDesk' | 'analyst' | 'credit' | 'fleetPlanner' | 'watch' | /** v0.21 */ 'netPlanner';
export interface HeadCandidate { name: string; years: number; skill: number; salary: number; blurb: string }
export interface HeadLogLine { t: Minute; kind: 'done' | 'mistake' | 'proposal' | 'overridden'; text: string; ref?: Ref }
export interface HeadProposal { id: string; t: Minute; kind: 'ferryHome' | 'position' | 'cSlot' | 'hire' | 'trim'; text: string; cost: number; expires: Minute; ref?: Ref; data: Record<string, string | number> }
export type AlertRuleKind = 'cashBelow' | 'delayOver' | 'offerOver' | 'idleOver' | 'clientDown' | 'checkDue';
export interface AlertRule { id: string; kind: AlertRuleKind; value: number; action: 'pause' | 'alert'; on: boolean }
export interface HeadRules {
  /** opsControl (defaults 120, true). */
  maxDelayMin?: 60 | 120 | 180; standbyFirst?: boolean;
  /** v0.30.7 opsControl: a sub-charter the game itself would pick, up to this cost (0 = never, the default). */
  subMax?: number;
  /** crewDesk (8_000, 0, false). */
  fixMax?: number; jetMax?: number; autoHire?: boolean;
  /** v0.30.7 crewDesk: the most crew it hires by itself in a month (default 4), and whether it asks to trim a surplus. */
  hireMax?: number; trimAsk?: boolean;
  /** credit (true, true). */
  waiveTrusted?: boolean; depositSlow?: boolean;
  /** fleetPlanner (0 = proposals only). */
  autoFerryMax?: number;
  /** watch (max 8). */
  alerts?: AlertRule[];
}
export interface Head {
  id: HeadId;
  unlockedAt: Minute | null;
  /** Rolled at unlock (3), kept until one is hired. */
  candidates?: HeadCandidate[];
  hired: { name: string; skill: number; salary: number; since: Minute } | null;
  on: boolean;
  rules: HeadRules;
  proposals: HeadProposal[];
  /** Last 12, newest first. */
  log: HeadLogLine[];
  handled: number; mistakes: number; overridden: number;
  /** Fired: candidates come back after this time. */
  firedAt?: Minute;
  /** Watch desk: subjects whose rule already fired (cleared when the condition clears). */
  fired?: string[];
  /** Override watch: [ref id, until] of the items handled in the last 2 h; watch desk: [rule:subject, fire at] held back. */
  recent?: [string, Minute][];
  /** Watch desk: client levels last seen (the "drops a level" rule). */
  seen?: Record<string, number>;
  /** v0.9 round 4: proposals the player dismissed, subject → not again before (14 days, or until the situation changes). */
  dismissed?: Record<string, Minute>;
}

export interface StatsV08 {
  lostToRival: number; subIn: number; dryLeases: number; dryMonths: number; worldEvents: number; closuresHit: number; legsRerouted: number;
  legsFm: number; warRiskPaid: number; injunctions: number; whiteouts: number; levelUps: number; feesWaived: number;
  /** v0.8 our legs delayed by a strike event (ATC, handling). */
  strikeDelays?: number;
  /** Lost-to-rival reasons. */
  lostWhy?: { cheaper: number; closer: number; sooner: number };
  /** Hand-overs by rival id. */
  subByRival?: Record<string, number>;
  /** Day the company became Established / Respected. */
  establishedAt?: Minute; respectedAt?: Minute;
}

/** v0.8 world events (ops/world.ts). */
export type WorldEventKind = 'coup' | 'strike' | 'ash' | 'disaster' | 'airlineFailure' | 'war' | 'airspace' | 'unrest' | 'engineCrisis' | 'recession';
export interface WorldEvent {
  id: string; kind: WorldEventKind;
  /** Template id (data/worldEvents.ts). */
  tpl: string;
  title: string; body: string;
  /** ISO-2 country and the focus airport (map pin). */
  country: string; at: string;
  start: Minute; end: Minute; extended?: boolean;
  /** Zone (data/worldZones.ts); airspace closed while active. */
  zoneId?: string; closed?: boolean;
  /** Airport closed (disasters) until this time. */
  airportClosedUntil?: Minute;
  /** War-risk level for the zone's airports. */
  warRisk?: 1 | 2 | 3;
  /** The airline / rival / ministry involved (text); a rival that ceased. */
  entity?: string; rivalId?: string;
  offerIds: string[]; flightsHit: number; done?: boolean;
  /** Version for the queued start/end. */
  ev?: number;
  /** Offers still to come from it (within 48 h of the start); work kinds left. */
  workLeft?: string[];
  /** Flights rerouted around it so far. */
  rerouted?: number;
}

export interface GameState {
  version: number;
  seed: number;
  /** v0.30.4 one-off repairs already applied to this save (ops/saveRepairs.ts). */
  repairs?: string[];
  /** v0.30.5 which midnight phase list a half-run midnight in the queue counts in (sim.ts DAY_PHASE_SET); absent = 1. */
  dayPhaseSet?: number;
  rng: number;
  /** Id counter (see engine/entities.ts nextId). */
  seq: number;
  /** Current game time (integer minutes). */
  now: Minute;
  started: Minute;
  scenario: string;
  /** v0.12 the New Game start setup (data/setups.ts); absent = the classic two-A320 start. */
  setup?: string;
  /** v0.12 Scenarios mode (engine/scenario): goals, tallies and the result. Absent in a normal game (`scenario` stays 'startup'). */
  scen?: ScenarioState;
  company: Company;
  fleet: Record<string, Aircraft>;
  crew: Record<string, CrewMember>;
  flights: Record<string, Flight>;
  duties: Record<string, Duty>;
  pairings: Record<string, Pairing>;
  deployments: Record<string, Deployment>;
  clients: Record<string, Client>;
  offers: Record<string, ContractOffer>;
  contracts: Record<string, Contract>;
  maintenance: Record<string, MaintenanceEvent>;
  hires: HireOrder[];
  training: TrainingItem[];
  /** Cadet academy (crew/cadets.ts): sponsored cadets in training, and those who joined or left in the last 60 days. Absent: none. */
  cadets?: Cadet[];
  /** v0.6: conversion classes. load: ??= {} */
  classes?: Record<string, TrainingClass>;
  /**
   * v0.23.1 the class planner's next instalments (classes more than the booking window ahead, in a plan that was booked):
   * on `at` the Inbox says they can be booked. One per type and group.
   */
  classNext?: { family: RatingFamily; group: 'pilot' | 'cabin'; at: Minute; crewIds: string[] }[];
  /** Newest first. */
  messages: Message[];
  decisions: Decision[];
  finance: Finance;
  market: Market;
  rivals: Rival[];
  /** v0.8 invented world events. load: ??= { events: [] } */
  world?: {
    events: WorldEvent[]; lastKind?: Partial<Record<WorldEventKind, Minute>>;
    /** v0.25 when each template last started (a cooldown per template; 'again' texts). load: ??= from events (none in a fresh game) */
    lastTpl?: Record<string, Minute>;
  };
  /** v0.9 department heads (ops/heads.ts). load: ??= all locked */
  heads?: Record<HeadId, Head>;
  /** v0.30.8 the safety office: reports filed, the emergency response drill, campaigns (ops/safety.ts). */
  safety?: SafetyState;
  /** v0.11 the event director (ops/director.ts): busy and quiet spells. load: ??= a fresh director (Normal pace). */
  director?: DirectorState;
  /** v0.11 Operations: disruptions, ramp inspections and the yearly audit (ops/ramp.ts, ops/audit.ts). load: ??= opsDefaults */
  opsx?: OpsState;
  /** v0.14 Commercial: tenders, sales trips, client crises (engine/commercial). load: ??= empty */
  com?: CommercialState;
  /** v0.16 finance (engine/finance): the credit line, aircraft loans, factoring, the money market. load: ??= empty */
  treasury?: Treasury;
  /** v0.17 the aircraft market (engine/leasing): tightness, requests, deals, letters of credit. load/init: loadLeasing */
  leasing?: Leasing;
  /** v0.19 scheduled routes (engine/network). load/init: loadNetwork */
  network?: NetworkState;
  /** v0.16 ops: the offer filter (contracts/filter.ts). Absent = no filter. */
  filter?: OfferFilter;
  /** v0.16 ops: the Compliance Monitoring Manager (ops/compliance.ts). load: ??= nobody hired */
  compliance?: ComplianceState;
  /** Exits round: union talks and strikes (crew/union.ts); absent on older saves until the first day reads it. */
  union?: UnionState;
  /** v0.9 achievements earned: id → when. load: ??= {} then a silent backfill */
  achievements?: Record<string, Minute>;
  /**
   * v0.9 roster planning (crew/dayPlan.ts): `from` the first base-local midnight the v0.9 rules plan, `publishedTo` the
   * end of the last published day, `planned` the end of the last day whose days off are planned. load: old saves plan
   * from the first midnight 14 days ahead.
   */
  dayPlan?: { from: Minute; publishedTo: Minute; planned?: Minute };
  /** v0.18.1 annual leave requests, pending and decided (decided ones kept 60 days). load: ??= []. */
  leaveRequests?: LeaveRequest[];
  goals: GoalState[];
  stats: Stats;
  /** Binary min-heap ordered by (t, seq). */
  queue: SimEvent[];
  /** Bankruptcy (fail-forward later) or retirement. */
  gameOver: { t: Minute; reason: string } | null;
  /**
   * v0.15 the clock held by the game itself when saved (ui/autoResume.ts, the store writes it): the speed it goes back to
   * once every reason's subjects are resolved (`manual`: the player's pause, it stays). null = nothing held; absent = an
   * older save (one waiting on a decision resumes at 1× once it is answered).
   */
  autoHold?: { speed?: number; manual?: boolean; items: { reason: string; keys: string[] }[] } | null;
  /** Alarm self-check (crew/selfCheck.ts): crew alarms confirmed and withheld, the withheld ones' records. */
  selfCheck?: SelfCheckState;
  /**
   * Records round: the latest crew of the month choice (crew/crewMonth.ts): the month it is for, the nominees (best
   * first), when the choice closes and who was picked. Absent until the first month close with nominees.
   */
  crewAward?: { mk: MonthKey; ids: string[]; until: Minute; picked?: string };
}

/** v0.12 Scenarios mode: what the daily scan counts from the scenario's start (engine/scenario/index.ts). */
export interface ScenarioTally {
  /** Our revenue legs flown, of them on time (≤ 15 min), cancelled, handed to rivals; passengers; block hours. */
  legs: number; onTime: number; cxl: number; sub: number; pax: number; bh: number;
  /** Block hours flown by widebodies, and with an end in the scenario's region (Southern Winter). */
  wideBh: number; regionBh: number;
  /** Legs of the scenario's focus contracts (Hajj, sports, missions): flown, on time, cancelled; focus contracts completed. */
  fLegs: number; fOn: number; fCxl: number; fDone: number;
  /** Focus legs handed to rivals (sub-chartered). */
  fSub?: number;
  /** Days in a row the day ended with cash ≥ 0 (now), and the most days below zero in a row. */
  posRun: number; negRun: number;
}

export interface ScenarioResult {
  stars: 0 | 1 | 2 | 3;
  t: Minute;
  /** Why it ended early (bankrupt, reliability floor), or the condition missed at the end. */
  failed?: string;
  /** The goal's value at the end. */
  value: number;
}

/** v0.12 Scenarios mode: one scenario run (data/scenarios.ts the definitions). */
export interface ScenarioState {
  id: string;
  /** The scenario ends at this minute (00:00 UTC the day after its last day). */
  end: Minute;
  tally: ScenarioTally;
  /** Flights done or cancelled after this time are counted at the next daily scan. */
  scan: Minute;
  /** Script steps run (indexes). */
  fired: number[];
  /** Offer stream: archetype weight multipliers and the rate multiplier (contracts/offers.ts). */
  bias?: Partial<Record<Archetype, number>>;
  rate?: number;
  /** Focus contract archetypes (their legs count apart), and the region's countries (ISO-2). */
  focus?: Archetype[];
  region?: string[];
  /** No investor rescue: cash below the bankruptcy floor ends it (Cash Crunch). */
  noRescue?: boolean;
  /** The owned aircraft are the bank's security: no sale (Cash Crunch). */
  noSale?: boolean;
  /** Contracts counted complete already (fDone). */
  doneIds?: string[];
  /** A script's own small memory (Ash Cloud: when the airspace reopened). */
  mem?: Record<string, number>;
  result?: ScenarioResult;
  /**
   * v0.15 the scenario's core contracts (signed by its setup); set once the setup is done, which turns its rules on
   * (scenario/rules.ts). load: an older scenario save ??= the contracts signed by its start.
   */
  core?: string[];
  /** v0.15 crew hired so far (a 'limited' hiring allowance). */
  hired?: number;
}

/** Result of a player action (store.act toasts the error or message). */
export type ActionResult<T = undefined> = { ok: true; msg?: string; data?: T } | { ok: false; error: string };

// ======================================================================
// v0.16 Finance (UPDATE-0.16.md §A; engine/finance)
// ======================================================================

export interface CreditLine {
  limit: number;
  drawn: number;
  /** Margin over the benchmark (a year), set at opening / renewal; stepped up after a second breach. */
  margin: number;
  openedAt: Minute;
  renewsAt: Minute;
  /** Interest and the commitment fee accrued this month (posted at month end). */
  accrued: number;
  accruedFee: number;
  /** Consecutive month ends in breach; margin step-up on; frozen since (no draws, repaid in thirds). */
  breaches: number;
  stepUp?: boolean;
  frozen?: Minute | null;
  repay?: { at: Minute; amount: number }[];
  /** The last covenant check. */
  last?: { t: Minute; liquidity: boolean; leverage: boolean; netDebt: number; ebitda12: number };
  /** Clean month ends in a row since the last breach (the margin step-up falls away after `cleanMonths`). */
  clean?: number;
  /** Not renewed (frozen at the anniversary): nothing more to draw, the balance repaid on the schedule, closed when it is 0. */
  notRenewed?: true;
  /** v0.16.3 a secured (distressed) facility: opened while cash was below zero, sized on a borrowing base (receivables and unpledged owned aircraft), a higher margin, the bank's security over `pledged` aircraft (no sale, loan or leaseback without repaying first). Re-priced to a normal line at a renewal once healthy. */
  secured?: boolean;
  pledged?: string[];
  /** The borrowing base at the last measure (month end). */
  base?: number;
}

export interface AircraftLoan {
  id: string;
  aircraftId: string;
  bank: string;
  principal: number;
  balance: number;
  /** Fixed rate a year. */
  rate: number;
  months: number;
  /** The monthly annuity. */
  instalment: number;
  start: Minute;
  nextDue: Minute;
  /** Instalments paid; the ones missed (cash short on the day); the bank called the loan (balance due in 60 days). */
  paid: number;
  missed: Minute[];
  calledAt?: Minute;
  /** The loanDue card was posted for this due date. */
  warnedAt?: Minute;
  /** The bank called the loan: the whole balance is due then (60 days after the call). */
  calledDue?: Minute;
}

export interface Treasury {
  /** The revolving credit line (null = closed / never opened). */
  credit?: CreditLine | null;
  loans: AircraftLoan[];
  /** Money-market interest accrued this month (posted at month end). */
  mmAccrued: number;
  /** Receivables sold to the bank and still open (ids). */
  factored: string[];
  stats: { interest: number; fees: number; factored: number; leasebacks: number; loans: number; drawnMax: number };
  /** The creditHeadroom card last posted (once a fortnight at most). */
  headroomAt?: Minute;
  /** Loans repaid in full (ids), kept for the Finance screen's history line. */
  repaid?: number;
  /** v0.16.3 the ways out of debt taken (engine/finance/distress.ts). */
  distress?: Distress;
}

// ======================================================================
// v0.16.3 Distress finance (engine/finance/distress.ts)
// ======================================================================

/** Instalments the engine sweeps at month ends (cash goes out even below zero). */
export interface Instalment { at: Minute; amount: number; /** The premium or fee part of it, posted under 'distress'. */ fee: number }

export interface RentDeferral {
  id: string;
  aircraftId: string;
  lessor: string;
  /** Month ends whose rent is deferred (first, count), the rent so far deferred, the premium share. */
  from: Minute;
  months: number;
  deferred: number;
  premium: number;
  /** Repayments after the deferred months (built as each month's rent is deferred). */
  repay: Instalment[];
  /** The lease extension the lessor asked for (months), applied at signing. */
  extendMonths: number;
  at: Minute;
  /** A repayment swept while cash was below zero. */
  defaulted?: Minute;
  done?: Minute;
}

export type CreditorGroup = 'mro' | 'handling' | 'fuel';

export interface PaymentPlan {
  id: string;
  group: CreditorGroup;
  creditor: string;
  amount: number;
  fee: number;
  months: number;
  repay: Instalment[];
  at: Minute;
  missed: number;
  done?: Minute;
}

export interface Investor {
  name: string;
  at: Minute;
  amount: number;
  stake: number;
  /** Quarterly board reviews: the next one, misses in a row, met in a row, aircraft the board had sold. */
  reviewAt: Minute;
  misses: number;
  met: number;
  forcedSales: number;
  /** The board stood down (four quarters met). */
  released?: Minute;
}

export interface Furlough {
  crewIds: string[];
  from: Minute;
  until: Minute;
  /** Salary saved a month (with on-costs) at signing. */
  saved: number;
  at: Minute;
}

export interface SalaryDeferral {
  /** Month ends still to defer; the share of crew pay deferred; the heads' pay deferred in full. */
  monthsLeft: number;
  share: number;
  /** Pay deferred so far and its repayments. */
  deferred: number;
  repay: Instalment[];
  at: Minute;
  done?: Minute;
}

export interface Restructuring {
  at: Minute;
  /** The plan period: claims frozen, the insolvency clock paused; targets checked at `until`. */
  until: Minute;
  /** The 'Restructuring' label (rate −5 %, deposits demanded) stays until this date; no new credit until `noCreditUntil`. */
  labelUntil: Minute;
  noCreditUntil: Minute;
  writtenOff: number;
  fees: number;
  /** The aircraft a lessor repossessed, if any. */
  repossessed?: string;
  /** Contracts cancelled by clients at the filing. */
  cancelled: number;
  exited?: Minute;
  failed?: Minute;
}

export interface Distress {
  rentDeferrals: RentDeferral[];
  plans: PaymentPlan[];
  investor?: Investor | null;
  furlough?: Furlough | null;
  salaryDeferral?: SalaryDeferral | null;
  /** Checks stretched towards the tolerance until this date. */
  checksUntil?: Minute | null;
  per?: Restructuring | null;
  /** A lessor refusing another deferral until this date (after a default). */
  lessorBlock: Record<string, Minute>;
  /** We sought an investor and were refused (once); the day. */
  investorRefusedAt?: Minute;
  stats: { deferred: number; premiums: number; discounts: number; furloughSaved: number; writtenOff: number };
}

// ======================================================================
// v0.16 Sales (UPDATE-0.16.md §C; engine/commercial/sales.ts)
// ======================================================================

export type BrokerId = 'acs' | 'chapman' | 'acc' | 'airPartner' | 'huntPalmer';

export interface BrokerRel {
  /** 0–100. */
  relation: number;
  since: Minute;
  deals: number;
  lastLead?: Minute;
  lastDeal?: Minute;
  /** The last day at their office (a visit: +5 relation, once a month). */
  lastVisit?: Minute;
}

export type LeadStage = 'lead' | 'proposal' | 'negotiation' | 'signed' | 'cold' | 'lost';
export type LeadSource = 'broker' | 'pitch' | 'fair' | 'staff' | 'visit' | 'tender';

export interface Lead {
  id: string;
  clientId: string;
  source: LeadSource;
  brokerId?: BrokerId;
  /** The sales manager who found it. */
  repId?: string;
  archetype: Archetype;
  market: string;
  stage: LeadStage;
  created: Minute;
  /** Last stage change; when the current stage lapses (cold / the client's answer). */
  moved: Minute;
  expires: Minute;
  /** Estimated value ($). */
  value: number;
  offerId?: string;
  contractId?: string;
  /** Plain line: 'From Air Charter Service: a summer base for Condor'. */
  why?: string;
  /** The 'going cold' card was posted (once). */
  warned?: true;
  /** What the lead is about, in words ('Summer base at Frankfurt'). */
  title?: string;
  /** v0.19.4 the body the client asked for, the seats and the type of ours it fits: the offer keeps them (older leads: none). */
  body?: 'narrow' | 'wide';
  seats?: number;
  typeId?: string;
}

export interface Pitch {
  id: string;
  clientId: string;
  /** 'S2028' / 'W2027'. */
  season: string;
  at: Minute;
  replyAt: Minute;
  result?: 'maybe' | 'offer' | 'no';
  leadId?: string;
  /** 'offer': when the direct season-base offer comes (60–120 days before the season). */
  offerAt?: Minute;
  /** Free: met at a fair this season. */
  free?: true;
  /** v0.19.4 what we pitched: a narrowbody or a widebody (older pitches: what the lead says). */
  body?: 'narrow' | 'wide';
}

export interface SalesRep {
  id: string;
  name: string;
  market: string;
  skill: number;
  salary: number;
  hired: Minute;
  joins: Minute;
  /** Leads found so far. */
  leads: number;
}

// ======================================================================
// v0.16 Offer filter (UPDATE-0.16.md §D; contracts/filter.ts)
// ======================================================================

export interface OfferFilter {
  on: boolean;
  /** Client kinds we do not want to hear about. */
  kindsOff: ClientKind[];
  /** Only clients at this level or above (v0.16; load: converted to minStars). */
  minPrestige?: Prestige;
  /** v0.16.1 only clients with this many stars or more. */
  minStars?: Stars;
  /** ACMI: a rate per block hour below this is hidden; charters: an estimated profit below this. */
  minRatePerBH?: number;
  minProfit?: number;
  /** Only jobs for these rating families / in these markets (data/markets.ts ids). */
  families?: RatingFamily[];
  markets?: string[];
  /** v0.18 only jobs needing these bodies / of these haul bands (contracts/shape.ts; none = any). */
  bodies?: ('narrow' | 'wide')[];
  hauls?: ('short' | 'medium' | 'long' | 'ultra')[];
}

// ======================================================================
// v0.16 Compliance Monitoring Manager (UPDATE-0.16.md §F; ops/compliance.ts)
// ======================================================================

export interface ComplianceState {
  hired: { name: string; skill: number; salary: number; since: Minute; joins: Minute } | null;
  /** Rolled when first looked at; kept until one is hired. */
  candidates?: HeadCandidate[];
  firedAt?: Minute;
  stats: { rampSaved: number };
}

// ======================================================================
// v0.11 Operations (UPDATE 1): the event director, disruptions, ramp inspections, the yearly audit
// ======================================================================

/** Settings → Gameplay → Pace (the UI's setting is pushed into the game: the engine reads it here). */
export type Pace = 'calm' | 'normal' | 'busy';

/** One spell of the director: [start, end, busy 1 / quiet 0]. */
export type Spell = [Minute, Minute, 0 | 1];

export interface DirectorState {
  pace: Pace;
  /** Spells from the current one on (past ones pruned after 60 days), contiguous. */
  spells: Spell[];
  /** Spells drawn so far (side-stream index, deterministic). */
  n: number;
  /** Closed days by kind (whole UTC days): quiet, busy. */
  days?: { quiet: number; busy: number };
}

/** EASA ramp inspection programme: SAFA (third-country operators), SACA (EU operators), or the local authority abroad. */
export type RampProgramme = 'SAFA' | 'SACA' | 'local';

export interface RampCheck {
  id: string;
  t: Minute;
  at: string;
  aircraftId: string;
  reg: string;
  prog: RampProgramme;
  /** Findings by category (Cat 1 minor, Cat 2 significant, Cat 3 major). */
  cats: [number, number, number];
  /** One plain line per finding: [category, text]. */
  items: [1 | 2 | 3, string][];
  /** Class of action: 1 information, 2 information to the operator/authority, 3a restriction, 3b fix before flight, 3c detained. */
  action: '1' | '2' | '3a' | '3b' | '3c' | null;
  /** Time to rectify (min) and its cost. */
  fixMin: number;
  cost: number;
}

export type AuditLevel = 1 | 2;

export interface AuditFinding {
  id: string;
  level: AuditLevel;
  /** Area code (ops manual, FTL, maintenance, training, ramp, quality). */
  area: 'ftl' | 'ramp' | 'tech' | 'checks' | 'training' | 'quality' | 'roster';
  /** 'Crew flew over their FTL limits'. */
  text: string;
  /** The record behind it. */
  why: string;
  raised: Minute;
  due: Minute;
  /** The corrective action that closes it. */
  task: { label: string; cost: number; days: number };
  started?: Minute;
  /** When the started action completes (the finding closes). */
  ready?: Minute;
  closed?: Minute;
  /** The deadline passed with the finding open. */
  overdue?: boolean;
}

export interface AuditState {
  /** Next audit date, and whether its 4-week notice was given. */
  next: Minute;
  announced?: boolean;
  last?: Minute;
  findings: AuditFinding[];
  /** Approvals suspended since (an overdue finding); null when none. */
  suspended?: Minute | null;
  /** Past audits: [time, level 1, level 2]. */
  history: [Minute, number, number][];
}

export interface OpsState {
  /** Disruptions (and ramp checks, findings) by kind and year: year → kind → count. */
  counts: Record<number, Record<string, number>>;
  /** Ramp inspections of the last 400 days, newest last. */
  ramp: RampCheck[];
  audit: AuditState;
  /** Timed disruption events by id (queued as 'ops.event'). */
  pending: Record<string, { kind: DisruptKind | 'sickCall'; flightId?: string; dutyId?: string; t: Minute; cause?: DisruptCause }>;
  /** ORO.CC.100 reduced cabin crew reports filed (the audit reads them). */
  reducedReports?: Minute[];
  /** Aircraft-days spent grounded with a check overdue (day starts; the audit reads the last year). */
  grounded?: Minute[];
  /** v0.23.1 report times logged later than the crew reported (crew/logLater.ts), the last 400 days. */
  adjusted?: AdjustRecord[];
}

// ======================================================================
// v0.17 "Aircraft market" (UPDATE-0.17.md §L; engine/leasing). Step 0 adds the types; lane `deals` owns them.
// A lane may add optional fields inside its own `// v0.17 <lane>` block below.
// ======================================================================

export type AgeBand = 'new' | 'young' | 'mid' | 'old';
export type CreditGrade = 'A' | 'B' | 'C' | 'D';
export type LessorId = 'aercap' | 'smbc' | 'avolon' | 'alc' | 'boc' | 'cdb' | 'acg' | 'aircastle' | 'carlyle' | 'vallair' | 'doric' | 'amedeo' | 'exop';
export type OfferSource = 'call' | 'proposal' | 'batch' | 'spot' | 'newBuild';

/**
 * Our lessor rating (§C): the score 0–100, its grade and the parts that made it (the UI's "Why?"). Named `LessorRating`
 * (not the design's `CreditView`): engine/finance already exports a `CreditView` (the bank's credit line).
 */
export interface LessorRating { score: number; grade: CreditGrade; parts: { label: string; pts: number }[]; at: Minute }
export interface RfpAnswer {
  /** A lessor id, or an airline name for a short-term request. */
  lessorId: LessorId | string;
  due: Minute;
  at?: Minute;
  kind?: 'proposal' | 'later' | 'none' | 'credit' | 'exposure' | 'placed' | 'blocked';
  offerIds?: string[];
  text?: string;
}
export interface Rfp {
  id: string; typeId: string; band: AgeBand; months: number; count: 1 | 2 | 3;
  /** Wanted handover; asap: as soon as possible; flex: ± a month. */
  from: Minute; asap: boolean; flex: boolean;
  sent: Minute; replyBy: Minute; answers: RfpAnswer[];
  status: 'open' | 'done' | 'withdrawn';
  /** A short-term request to airlines. */
  spot?: true;
}
export type DealStage = 'committee' | 'conditions' | 'approved' | 'declined' | 'signed' | 'walked';
export interface LeaseDeal {
  id: string;
  /** The offer as it was at the letter of intent (it leaves g.market.aircraft). */
  offer: AircraftOffer;
  stage: DealStage; loiAt: Minute; holding: number;
  autoSign: boolean; lc: boolean; paint: boolean; techReps: boolean;
  gradeAtOffer: CreditGrade; committeeAt: Minute; gradeAtCommittee?: CreditGrade;
  conditions?: { extraDeposit: number; until: Minute };
  signBy?: Minute; signedAt?: Minute; aircraftId?: string; endedAt?: Minute; why?: string;
  // v0.17 deals
  /** The registration, name and ETOPS delivery way chosen at the letter of intent (used at the lease signing). */
  opts?: { reg?: string; name?: string; delivery?: 'thisSide' | 'ferryCo' };
  /** More security met (§F 3b): paid in cash at signing, or by a letter of credit. */
  conditionsMet?: 'cash' | 'lc';
  /** §T an exotic signed below the lessor's grade: the extra deposit and the up-front reserves deposit. */
  exoticSecurity?: number; reservesDeposit?: number;
}
export interface Induction {
  slot: Minute; records: [Minute, Minute]; check: [Minute, Minute]; reg: [Minute, Minute];
  paint?: [Minute, Minute]; ready: Minute;
  findings?: { days: number; text: string }; techReps?: boolean;
  /** Days waited for a CAMO slot / for the aircraft to come free. */
  waitedCamo: number; waitedFree: number;
  // v0.17 deals
  /** Our CAMO's capacity when the slot was booked and the slots this transition takes (the camo-capacity invariant). */
  cap?: number; need?: number;
  /** Steps already told in the Inbox ('records', 'check', 'findings'). */
  told?: string[];
  /** The expected ready day before any findings (what the letter-of-intent dialog showed). */
  expected?: Minute;
}
export interface SupplyShock { id: string; families?: RatingFamily[]; typeIds?: string[]; delta: number; until: Minute; text: string; eventId?: string }
export interface AocVariation { family: RatingFamily; filed: Minute; done: Minute; cost: number; granted?: Minute }
export interface LeasingStats {
  rfps: number; answers: Record<string, number>; lois: number; signed: number; walked: number; declined: number; conditions: number;
  inductions: number; inductionDays: number; camoWaitDays: number; spot: number; batches: number;
  calls: { narrow: number; wide: number }; minHoursBilled: number; forfeited: number;
}
export interface Leasing {
  tight: Record<string, number>; prevTight?: Record<string, number>; shocks: SupplyShock[];
  rfps: Rfp[]; deals: LeaseDeal[];
  /** `${lessorId}:${typeId}` → no new look before this day (after a "no aircraft"). */
  quiet: Record<string, Minute>;
  lastBatch?: Minute;
  /** The lessor rating, cached daily (§C.1). */
  credit?: LessorRating;
  /** Letters of credit out: by aircraft id (or deal id before signing). */
  lc: Record<string, number>; lcAccrued: number;
  /** Bumped on every change the problem cards and the UI read (deals, requests): their cache key (problems/index.ts). */
  rev?: number;
  stats: LeasingStats;
  // v0.17 supply
  /** Lane supply's own state: the once-only 777-9 delay (when it came). load: optional. */
  supply?: { delay777x?: Minute };
  // v0.17 deals
  /** Letters of credit the lessor wants in cash after the credit line froze or was not renewed (§K.1): aircraft id → the day. */
  lcCashDue?: Record<string, Minute>;
  /** The grade last told in the Inbox, and since when today's grade holds (a change is told after it holds 7 days). */
  gradeTold?: CreditGrade; gradeSince?: Minute;
  /** Exotic requests (§T) and their proposals, for the bot's report. */
  exotic?: { rfps: number; proposals: number };
  // v0.17 market-ui
}

// v0.17 deals: fields merged into AircraftOffer (declaration merging keeps them in this block).
export interface AircraftOffer {
  /** A proposal for later than asked (the lessor's "Later" answer, §D.3). */
  later?: true;
}

/**
 * v0.17 player addition (§T): what it takes to lease or buy an exotic type (A380, 747-400/-8, A340-500/-600, 747
 * classics). One line per requirement, met or not, for the request and letter-of-intent dialogs ("What it takes").
 */
export interface ExoticPath {
  typeId: string;
  exotic: boolean;
  steps: { key: 'grade' | 'security' | 'approvals' | 'aoc' | 'crew' | 'camo' | 'cash' | 'source'; ok: boolean; text: string }[];
  /** Who can supply one now: lessor ids / an airline retiring them / a sale. */
  sources: string[];
}

/** v0.30.8 a safety report filed by crew or engineering (ops/safety.ts). */
export type SafetyKind = 'fatigue' | 'defect' | 'discretion' | 'hardLanding' | 'unruly' | 'medical' | 'incident';
export interface SafetyReport { t: Minute; kind: SafetyKind; text: string; ref?: Ref }
export interface SafetyState {
  /** Newest first, the last 400. */
  reports: SafetyReport[];
  /** When the last emergency response drill was held. */
  drillAt?: Minute;
  /** Peer support programme on (a monthly fee). */
  peer?: boolean;
  /** Safety campaigns run (each lowers the risk for 90 days). */
  campaigns?: { t: Minute; kind: SafetyKind }[];
}

/** v0.30.8 a defect deferred under the MEL: it flies with a limit until fixed or due (ops/defects.ts). */
export type DefectItem = 'apu' | 'pack' | 'ife' | 'lav' | 'oven' | 'reverser';
export interface Defect { id: string; item: DefectItem; cat: 'B' | 'C' | 'D'; found: Minute; due: Minute; at: string; fixNext?: true }
/** v0.30.8 charter catering: basic (what the price covers), standard, premium. */
export type CateringTier = 'basic' | 'standard' | 'premium';
