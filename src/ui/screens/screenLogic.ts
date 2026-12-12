// Pure helpers for the B5 screens (labels, sorting, filtering, deep links). No React, no writes.

import { sourceBadge } from './market/marketLogic';
import type { RatingFamily } from '../../data/acmiTypes';
import { COST_CATS, REVENUE_CATS, statementTotals } from '../../engine/core/ledger';
import { problemFor } from '../../engine/problems';
import { aircraftByReg } from '../../engine/ops/rereg';
import { DAY, HOUR, fmtDay, joinDays, monthKey, toLocal } from '../../engine/core/time';
import { mghLabel } from '../../engine/contracts/pricing';
import { jobDays } from '../../engine/contracts/accept';
import { wetMonthLines } from '../../engine/contracts/billing';
import { maxPax, seatNeedText } from '../../engine/contracts/plan';
import type { IdleWindow } from '../../engine/contracts/offers';
import type { FeasibilityReport } from '../../engine/contracts/feasibility';
import type {
  Aircraft, AircraftOffer, Archetype, Client, Contract, Minute, ContractOffer, CrewMember, CrewStatus, GameState, LedgerCat, Message, MessageCat, MonthStatement, Product, Ref, Requirements, Role, SchedulePattern,
} from '../../engine/core/types';
import { money } from '../format';
import { BAL } from '../../engine/core/balance';
import { CAT_C_QUAL } from '../../data/catC';
import { catCCity, catCOfPattern, catCWhy, qualifiedCaptains } from '../../engine/crew/airportQual';
import { matchStaffNo } from '../../engine/crew/staffNo';
import type { ModalSpec, Tab } from '../store';

export const ARCH_LABEL: Record<Archetype, string> = {
  seasonBase: 'Season ACMI base', aogCover: 'AOG cover', adhoc: 'Ad hoc charter', sports: 'Sports charter', repatriation: 'Repatriation',
  tourSeries: 'Tour series', troopRotation: 'Troop rotation', capacityLease: 'Capacity lease', hajj: 'Hajj', unRotation: 'UN rotation', vip: 'VIP charter',
  deportation: 'Deportation', evacuation: 'Evacuation', humanitarian: 'Humanitarian', subcharterIn: 'Sub-charter', dryLeaseOut: 'Dry lease out',
  medical: 'Medical airbridge', musicTour: 'Music tour', antarctic: 'Antarctica',
  // v0.12.1
  worldTour: 'World tour',
  // v0.19
  scheduled: 'Scheduled route',
};

/** Category label; a season base of 120 days or more is long-term, as its title says. */
export function archLabel(o: Pick<ContractOffer, 'archetype' | 'start' | 'end'>): string {
  return o.archetype === 'seasonBase' && Math.round((o.end - o.start) / DAY) >= 120 ? 'Long-term ACMI base' : ARCH_LABEL[o.archetype];
}

/** First and last day of an offer as its blurb reads them: a base in its local days, else UTC. Format with fmtDay / fmtDate. */
export function offerDays(o: Pick<ContractOffer, 'pattern' | 'start' | 'end'>): [number, number] {
  return o.pattern.kind === 'base' ? [toLocal(o.pattern.base, o.start), toLocal(o.pattern.base, o.end - 1)] : [o.start, o.end];
}

/** v0.24.1 a job's days as one span, the year once when both share it: '20 Jul – 23 Aug 2027'. */
export const offerSpan = (o: Pick<ContractOffer, 'pattern' | 'start' | 'end'>): string => {
  const [a, b] = offerDays(o);
  return joinDays(fmtDay(a), fmtDay(b));
};

/**
 * v0.14.1 (merge) a contract's days as the client says them (contracts/accept jobDays): a base programme on the base's
 * local calendar ('1 Jun – 31 Aug', never the UTC '31 May' of its local-midnight start), other work by its UTC days. Pure.
 */
export const workDays = (c: Pick<Contract, 'pattern' | 'start' | 'end'>): string => {
  const [a, b] = jobDays(c);
  return joinDays(a, b);
};

export const ROLES: Role[] = ['CPT', 'FO', 'PUR', 'CC'];
export const ROLE_LABEL: Record<Role, string> = { CPT: 'Captain', FO: 'First officer', PUR: 'Purser', CC: 'Cabin crew' };
export const isPilotRole = (r: Role) => r === 'CPT' || r === 'FO';

export const CREW_STATUS_LABEL: Record<CrewStatus, string> = {
  available: 'Available', onDuty: 'On duty', resting: 'Resting', off: 'Day off', leave: 'Leave', sick: 'Sick', training: 'Training', joining: 'Joining',
};

export const MSG_CATS: { id: MessageCat | 'all'; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'ops', label: 'Ops' }, { id: 'crew', label: 'Crew' }, { id: 'commercial', label: 'Commercial' },
  { id: 'tech', label: 'Tech' }, { id: 'finance', label: 'Finance' }, { id: 'company', label: 'Company' }, { id: 'goal', label: 'Goals' },
];

const URGENCY_RANK: Record<ContractOffer['urgency'], number> = { urgent: 0, short: 1, normal: 2 };

/** Open (and countered) offers: urgent first, then by value. */
export function marketOffers(g: GameState): ContractOffer[] {
  return Object.values(g.offers)
    // v0.14.1 an open offer past its time is not on the market (it lapses at its 'offer.expire'; never shown as live).
    // v0.16 one hidden by the player's filter sits under "N offers hidden" (contracts/filter.ts hiddenOffers).
    .filter((o) => ((o.status === 'open' && o.expires > g.now) || o.status === 'countered') && !o.hidden)
    .sort((a, b) => URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] || b.estValue - a.estValue || a.expires - b.expires);
}

/** Offers that left the market without us (lost, expired, declined), newest first. */
export function missedOffers(g: GameState): ContractOffer[] {
  // v0.16 an offer the player's filter hid and never opened was not missed (contracts/filter.ts).
  return Object.values(g.offers)
    .filter((o) => (o.status === 'lost' || o.status === 'expired' || o.status === 'declined') && !(o.hidden && !o.seen))
    .sort((a, b) => (b.closedAt ?? b.expires) - (a.closedAt ?? a.expires));
}

/** Compact duration in whole hours / days: '45 min', '31 h', '3 d 4 h'. */
export function spanLabel(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < HOUR) return `${m} min`;
  if (m < 2 * DAY) return `${Math.floor(m / HOUR)} h`;
  const d = Math.floor(m / DAY);
  const h = Math.floor((m % DAY) / HOUR);
  return h ? `${d} d ${h} h` : `${d} d`;
}

/** v0.14 under this much left the countdown shows minutes ('2 h 40 min left') and ticks with the clock. */
export const COUNTDOWN_MIN = 6 * HOUR;

/** Expiry countdown in game hours (changes at most hourly); v0.14 hours and minutes in the last 6 h. */
export function expiryLabel(now: number, expires: number): string {
  const left = Math.floor(expires - now);
  if (left <= 0) return 'Expired';
  if (left < HOUR) return `${left} min left`;
  if (left < COUNTDOWN_MIN) return `${Math.floor(left / HOUR)} h ${String(left % HOUR).padStart(2, '0')} min left`;
  return `${spanLabel(Math.floor(left / HOUR) * HOUR || left)} left`;
}

/** 'LIS ⇄ HAM', 'KBL → LIS', 'HAM base · PMI, AGP +2'. */
export function routeSummary(p: SchedulePattern): string {
  if (p.kind === 'base') {
    const d = p.dests.slice(0, 3).join(', ');
    return `${p.base} base · ${d}${p.dests.length > 3 ? ` +${p.dests.length - 3}` : ''}`;
  }
  const legs = [...p.legs].sort((a, b) => a.dep - b.dep);
  if (!legs.length) return '';
  const stops: string[] = [legs[0].from];
  for (const l of legs) {
    if (stops[stops.length - 1] !== l.from) stops.push(l.from);
    stops.push(l.to);
  }
  if (stops.length === 3 && stops[0] === stops[2]) return `${stops[0]} ⇄ ${stops[1]}`;
  const uniq = new Set(stops);
  if (legs.length > 4 && uniq.size <= 3) {
    const [a, b] = [stops[0], stops.find((s) => s !== stops[0]) ?? stops[0]];
    return `${a} ⇄ ${b} · ${legs.length} legs`;
  }
  return stops.length > 5 ? `${stops.slice(0, 4).join(' → ')} … ${stops[stops.length - 1]}` : stops.join(' → ');
}

const k = (v: number) => money(v);

/** '$3,950/BH · MGH 200', '$412K charter', '$228K/month dry'; with the dates a short job reads 'MGH ≈24 BH for the job'. */
export function productLine(p: Product, span?: { start: Minute; end: Minute; terms?: [Minute, Minute][] }): string {
  if (p.kind === 'wet') return `$${p.ratePerBH.toLocaleString('en-US')}/BH · ${span ? mghLabel(p, span.start, span.end, span.terms) : `MGH ${p.mghPerMonth}`}`;
  if (p.kind === 'charter') return `${k(p.price)} charter`;
  return `${k(p.rentPerMonth)}/month dry`;
}

export interface Chip {
  label: string;
  tone?: 'good' | 'warn' | 'bad';
  tip?: string;
}

/** v0.9 the crew change at a fuel stop (§W.3) and a jumbo load (§Y.2) as offer chips; `analyst`: the hired analyst's score. */
export function v09Chips(o: Pick<ContractOffer, 'slip' | 'jumbo' | 'requirements'> & { product?: ContractOffer['product'] }, analyst?: { score: number; verdict: 'take' | 'counter' | 'pass' | 'busy' } | null): Chip[] {
  const out: Chip[] = [];
  // Round 4: on a wet lease the client pays the slip crew's travel (§W.1), so the chip says so instead of 'priced in'.
  if (o.slip?.at.length) out.push({ label: `Crew change at ${o.slip.at.join(', ')}`, tone: 'warn', tip: `Too long for one crew: a fresh crew flies in to the fuel stop and takes over. ${o.product?.kind === 'wet' ? 'The client pays the tickets and hotel.' : 'Tickets and hotel are priced in.'}` });
  if (o.jumbo) out.push({ label: 'Jumbo load', tip: '420 seats or more in any cabin: a 777-300ER, 747-400 or A380 job' });
  // v0.9 fix: 'busy' (no aircraft free on the dates) has no score: a grey '—'.
  if (analyst) out.push({ label: `Analyst ${analyst.verdict === 'busy' ? '—' : analyst.score}`, tone: analyst.verdict === 'pass' ? 'bad' : analyst.verdict === 'take' ? 'good' : undefined, tip: 'Your commercial analyst’s score for this offer against the fleet' });
  return out;
}

/**
 * Requirement chips: seats, body/families, ETOPS, runway, approvals. v0.8 fix pack: with the pattern, a passenger job
 * reads '166 seats (166 passengers)' (seats = passengers; stretchers the only extra).
 */
/** `shape`: the body and haul tags are shown beside (ui/components/ShapeTags.tsx), so no body or distance chip. */
/** `g` (v0.26 review): a Category C airport the captains already hold reads green ('Funchal: 24 captains qualified'). */
export function reqChips(r: Requirements, pattern?: SchedulePattern, opts: { shape?: boolean; g?: GameState } = {}): Chip[] {
  // v0.8: a dry lease needs no seats (aircraft only).
  const layouts = r.layouts ?? (r.layout ? [r.layout] : null);
  const pax = pattern ? maxPax(pattern) : 0;
  const allY = layouts?.length === 1 && layouts[0] === 'all-economy';
  const maxSeats = !pax && allY && r.minSeats >= 174;
  // '180+ seats, all economy' already says the seats; no plain chip beside it.
  const out: Chip[] = r.minSeats > 0 && !maxSeats
    ? [pax && pattern ? { label: seatNeedText({ pattern, requirements: r }), tip: 'Seats the client needs: one for each passenger' } : { label: r.maxSeats ? `${r.minSeats}–${r.maxSeats} seats` : `${r.minSeats}+ seats`, tip: 'Seats the client needs' }]
    : [];
  if (r.body && !opts.shape) out.push({ label: r.body === 'wide' ? 'Widebody' : 'Narrowbody', tip: `The client wants a ${r.body === 'wide' ? 'widebody' : 'narrowbody'}` });
  if (r.families?.length && r.families.length <= 2) out.push({ label: r.families.join(' / ') });
  // v0.7: accepted layouts (supersede `layout`) and premium seats.
  if (maxSeats) out.push({ label: `${r.minSeats}+ seats, all economy`, tone: 'warn', tip: 'High-density cabin: every seat in economy' });
  else if (pax && allY) out.push({ label: 'All economy', tone: 'warn', tip: 'Every seat in economy (high density)' });
  else if (layouts && !layouts.includes('all-economy')) out.push({ label: layouts.length === 1 ? layouts[0].replace('-', ' ') : 'Premium cabin', tip: `Cabins: ${layouts.join(', ')}` });
  if (r.minPremium) out.push({ label: `Premium ${r.minPremium}+`, tip: 'Business and premium-economy seats' });
  if (r.etops) out.push({ label: `ETOPS ${r.etops}`, tone: 'warn', tip: 'Needs ETOPS approval and a capable twin' });
  if (r.minRunwayM && r.minRunwayM < 2400) out.push({ label: `Runway ${r.minRunwayM.toLocaleString('en-US')} m`, tone: 'warn', tip: 'Short runway on the programme' });
  if (r.longestSectorNm >= 3000 && !opts.shape) out.push({ label: `${r.longestSectorNm.toLocaleString('en-US')} nm`, tip: 'Longest sector' });
  for (const a of r.approvals) out.push({ label: a.toUpperCase(), tone: 'warn', tip: 'Approval needed' });
  if (r.extraCabin) out.push({ label: `+${r.extraCabin} cabin crew` });
  // v0.6: the client pays for extra cabin crew above the minimum when we fly at least n.
  if (r.extraCabinPaid) out.push({ label: `Client pays +${pctLabel(r.extraCabinPaid.pct / r.extraCabinPaid.n)} per extra cabin crew`, tone: 'good', tip: `Fly ${r.extraCabinPaid.n} or more extra cabin crew and the client pays ${pctLabel(r.extraCabinPaid.pct)} more` });
  if (r.noTechStops) out.push({ label: 'No fuel stops' });
  // v0.26 a Category C airport (EASA ORO.FC.105): captains need its qualification first.
  for (const code of pattern ? catCOfPattern(pattern) : []) {
    // (REVIEW-ui 4: the chip stayed amber with every captain qualified; two cover a set and its spare.)
    const have = opts.g ? qualifiedCaptains(opts.g, code, r.families?.length === 1 ? r.families[0] : undefined).length : 0;
    if (have >= 2) out.push({ label: `${catCCity(code)}: ${have} captains qualified`, tone: 'good', tip: `Category C airport (${catCWhy(code)}): only qualified captains fly it` });
    else out.push({ label: `Training required: ${catCCity(code)}`, tone: 'warn', tip: `Category C airport (${catCWhy(code)}): captains need a briefing and a simulator day first (${money(CAT_C_QUAL.cost)} each)` });
  }
  return out;
}

/** v0.6: a day at the home base ('3 Jun'): conversion classes run on base-local days. */
export const baseDay = (g: Pick<GameState, 'company'>, t: number) => fmtDay(toLocal(g.company.homeBase, t));

/** '0.75%' / '1.5%': a price share as a short percentage. */
export const pctLabel = (x: number) => `${Math.round(x * 10_000) / 100}%`;

/**
 * v0.26 the client's pay record, from how it pays now (its level's boost included): nothing for a good payer (9 in 10
 * on time or better), 'Pays late sometimes' for a minority late, 'Late payer' when a third or more are late.
 */
export function payChip(c: Pick<Client, 'payReliability' | 'lateDays' | 'level'> | undefined): Chip | null {
  if (!c) return null;
  const boost = c.level ? BAL.v08.perks[c.level].payBoost : 0;
  const onTime = boost ? Math.min(0.98, c.payReliability + boost) : c.payReliability;
  if (onTime >= 0.9) return null;
  const late = Math.max(1, Math.round((1 - onTime) * 10));
  const tip = `About ${late} in 10 invoices are paid late, ${c.lateDays[0]}–${c.lateDays[1]} days after the due date`;
  return onTime > 0.65 ? { label: 'Pays late sometimes', tone: 'warn', tip } : { label: 'Late payer', tone: 'bad', tip };
}

/** Risk chips for risks of 0.35 or more; v0.26 with the client, its pay record instead of the payment risk. */
export function riskChips(risk: ContractOffer['risk'], client?: Pick<Client, 'payReliability' | 'lateDays' | 'level'>): Chip[] {
  const out: Chip[] = [];
  const add = (v: number, label: string, tip: string) => {
    if (v >= 0.35) out.push({ label, tone: v >= 0.65 ? 'bad' : 'warn', tip });
  };
  const pc = client ? payChip(client) : null;
  if (pc) out.push(pc);
  else if (!client) add(risk.payment, 'Late payer', 'The client often pays after the due date');
  add(risk.disruption, 'Disruption', 'Delays, diversions and schedule changes likely');
  add(risk.politics, 'Politics', 'Sensitive work: reputation and morale at stake');
  add(risk.permit, 'Permits', 'Overflight and landing permits may come late');
  return out;
}

export type Tone = 'good' | 'warn' | 'bad';

/** Limit bars: green under 75%, amber under 95%, red above. */
export const limitTone = (ratio: number): Tone => (ratio < 0.75 ? 'good' : ratio < 0.95 ? 'warn' : 'bad');

export interface CrewFilter {
  group: 'all' | 'pilots' | 'cabin';
  role: Role | 'all';
  status: CrewStatus | 'all' | 'away';
  rating: RatingFamily | 'all';
  q: string;
}

export const NO_FILTER: CrewFilter = { group: 'all', role: 'all', status: 'all', rating: 'all', q: '' };

const ROLE_RANK: Record<Role, number> = { CPT: 0, FO: 1, PUR: 3, CC: 4 };

/** Filters and sorts crew: role, then surname. The search reads names, places, nationality and the staff number. */
export function filterCrew(list: CrewMember[], f: CrewFilter): CrewMember[] {
  const q = f.q.trim().toLowerCase();
  return list
    .filter((c) => {
      if (f.group === 'pilots' && !isPilotRole(c.role)) return false;
      if (f.group === 'cabin' && isPilotRole(c.role)) return false;
      if (f.role !== 'all' && c.role !== f.role) return false;
      if (f.status === 'away' ? c.loc === c.base : f.status !== 'all' && c.status !== f.status) return false;
      if (f.rating !== 'all' && !c.ratings.includes(f.rating)) return false;
      // v0.29.1 a staff number finds its person ('42' or '00042').
      if (q && !matchStaffNo(c, q) && !`${c.first} ${c.last} ${c.loc} ${c.nationality}`.toLowerCase().includes(q)) return false;
      return true;
    })
    .sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.last.localeCompare(b.last) || a.first.localeCompare(b.first));
}

export const LEDGER_LABEL: Record<LedgerCat, string> = {
  acmiRevenue: 'ACMI (block hours)', charterRevenue: 'Charter', otherRevenue: 'Other revenue',
  fuel: 'Fuel', airportFees: 'Airport & handling', rent: 'Aircraft rent', reserves: 'Maintenance reserves', salaries: 'Salaries',
  perDiem: 'Per diems', hotels: 'Crew hotels', deadhead: 'Crew deadheads', crewJet: 'Crew jet charters', maintenance: 'Line maintenance', checks: 'Checks',
  insurance: 'Insurance', overhead: 'Overhead', training: 'Training', hiring: 'Hiring', penalties: 'Penalties', subcharter: 'Sub-charter',
  approvals: 'Approvals', interest: 'Interest', capex: 'Aircraft purchases', assetSale: 'Asset sales', paint: 'Paint & livery',
  refit: 'Cabin refits', leaseReturn: 'Lease returns', leaseIncome: 'Lease income', warRisk: 'War-risk cover',
  disruption: 'Disruptions', compliance: 'Safety & compliance', delivery: 'Ferry companies',
  // v0.14
  sales: 'Sales and travel', badDebt: 'Bad debts',
  // v0.14.1
  consent: 'Lessor consent fees',
  // v0.16
  interestIncome: 'Interest on cash', bankFees: 'Bank fees', commission: 'Brokers\' commission',
  // v0.16.3
  distress: 'Deferrals & restructuring',
  // v0.17
  transition: 'Lease transitions',
  // v0.19 scheduled routes (UPDATE-0.19.md §N.1)
  ticketRevenue: 'Passenger tickets', cargoRevenue: 'Cargo and mail', ancillaryRevenue: 'Bags, seats and onboard',
  handling: 'Ground handling', catering: 'Catering', paxServices: 'Passenger services', navCharges: 'Navigation charges',
  distribution: 'Distribution (GDS, BSP, cards)', marketing: 'Marketing and research', paxComp: 'Passenger compensation', routeSetup: 'Route set-up and stations',
  // v0.22.1
  refund: 'Refund: crew planning error',
};

/**
 * v0.16 (G) who pays the fuel, on every offer card and in the dialog: ACMI 'Client pays fuel'; a full charter 'Fuel ours,
 * in the price · fuel clause' (with an escalation clause) or 'Fuel ours, in the price'; a jumbo load 'Fuel at cost: the
 * client pays the burn'; a dry lease 'Lessee pays fuel'. The rule itself is ops/flights.ts paysFuel. Pure.
 */
export function fuelLine(p: Product): string {
  if (p.kind === 'wet') return 'Client pays fuel';
  if (p.kind === 'dry') return 'Lessee pays fuel';
  if (p.fuelAtCost) return 'Fuel at cost: the client pays the burn';
  return p.fuelEscalation ? 'Fuel ours, in the price · fuel clause' : 'Fuel ours, in the price';
}

// v0.12.1 the engine's lists (statementTotals splits the same way).
const REVENUE: readonly LedgerCat[] = REVENUE_CATS;
const COSTS: readonly LedgerCat[] = COST_CATS;

export interface StatementRow {
  cat: LedgerCat;
  label: string;
  revenue: boolean;
  values: number[];
}

/** Statement columns (current month first, then up to `n` closed months newest first) and the lines used in any of them. */
export function statementView(current: MonthStatement, history: MonthStatement[], n = 5): { months: MonthStatement[]; rows: StatementRow[] } {
  const closed = history.filter((h) => h.month !== current.month).sort((a, b) => b.month - a.month).slice(0, n);
  const months = [current, ...closed];
  const rows: StatementRow[] = [];
  for (const cat of [...REVENUE, ...COSTS]) {
    const values = months.map((m) => m.lines[cat] ?? 0);
    if (values.some((v) => Math.abs(v) >= 0.5)) rows.push({ cat, label: LEDGER_LABEL[cat], revenue: REVENUE.includes(cat), values });
  }
  return { months, rows };
}

/** v0.7: 'market' filters by topic (aircraft market alerts). v0.7.1: 'problems' = messages about a problem still open, and bad news of the last week. */
export type MsgFilter = MessageCat | 'all' | 'market' | 'problems' | /** v0.8 world events */ 'world' | /** v0.12.1 the toast log (UI only) */ 'popups' | /** v0.19 scheduled routes */ 'network';

/** Bad news stays under 'Problems only' this long. */
export const PROBLEM_RECENT = 7 * DAY;

/** A message belongs under 'Problems only' while its problem is still live (the WHY? dots agree), or as bad news of the last week. */
export function isProblemMessage(m: Message, g: GameState): boolean {
  if (m.problem) return problemFor(g, m.problem) !== null;
  return m.tone === 'bad' && g.now - m.t <= PROBLEM_RECENT;
}

/** An offer is an opportunity, not a penalty: its money badge reads '$199K of work' in blue. */
export const isOpportunity = (m: Message): boolean => m.ref?.kind === 'offer' && m.tone !== 'bad';

export function filterMessages(list: Message[], cat: MsgFilter, g?: GameState): Message[] {
  if (cat === 'all') return list;
  if (cat === 'market') return list.filter((m) => m.topic === 'market');
  if (cat === 'world') return list.filter((m) => m.topic === 'world');
  if (cat === 'network') return list.filter((m) => m.topic === 'network');
  // v0.12.1 the pop-up log is not messages (InboxScreen lists store.toastLog).
  if (cat === 'popups') return [];
  if (cat === 'problems') return g ? list.filter((m) => isProblemMessage(m, g)) : list.filter((m) => !!m.problem || m.tone === 'bad');
  return list.filter((m) => m.cat === cat);
}

/** The loss-month line on Finance only while this month is losing too, or after two losing months in a row (else it is last month's news). */
export function showLossMonth(g: GameState): boolean {
  if (statementTotals(g.finance.current.lines).profit < 0) return true;
  const closed = g.finance.history.filter((h) => h.closed && h.month !== g.finance.current.month).sort((a, b) => b.month - a.month);
  return closed.length >= 2 && statementTotals(closed[0].lines).profit < 0 && statementTotals(closed[1].lines).profit < 0;
}

/**
 * v0.14 the dialog an offer opens from a list (Contracts › Market, the map, a card, the Inbox): the call card while
 * it is a live phone call (open, not yet lapsed), else the offer dialog. The call card's own 'details' still opens
 * the offer dialog. Pure.
 */
export function offerModal(g: GameState, offerId: string): ModalSpec {
  const o = g.offers[offerId];
  return o?.call && o.status === 'open' && o.expires > g.now ? { kind: 'offerCall', offerId } : { kind: 'offer', offerId };
}

export interface DeepLink {
  tab: Tab;
  sel?: Ref;
  view?: string;
  /** Open the offer dialog instead of navigating. */
  offerId?: string;
}

/** Where a message's ref leads. */
export function refTarget(g: GameState, ref: Ref): DeepLink | null {
  switch (ref.kind) {
    case 'flight': {
      const f = g.flights[ref.id];
      const acId = f?.aircraftId ?? (f?.contractId ? g.contracts[f.contractId]?.aircraftIds[0] : undefined);
      return acId ? { tab: 'schedule', sel: { kind: 'aircraft', id: acId }, view: String(f!.std) } : { tab: 'schedule' };
    }
    case 'aircraft':
      return g.fleet[ref.id] ? { tab: 'fleet', sel: ref } : { tab: 'fleet' };
    case 'contract':
      return { tab: 'contracts', view: 'active', sel: ref };
    case 'offer': {
      const o = g.offers[ref.id];
      if (o && (o.status === 'open' || o.status === 'countered')) return { tab: 'contracts', view: 'market', offerId: o.id };
      if (o?.status === 'accepted') {
        const c = Object.values(g.contracts).find((x) => x.offerId === o.id);
        if (c) return { tab: 'contracts', view: 'active', sel: { kind: 'contract', id: c.id } };
      }
      return { tab: 'contracts', view: 'missed' };
    }
    case 'crew':
      // Peak-staffing round: a busy-month heads-up opens Crew › Planning.
      // v0.23.1 the next instalment of classes can be booked: Crew › Planning (the type's card has Plan classes).
      if (ref.id.startsWith('peak:') || ref.id.startsWith('classes:')) return { tab: 'crew', view: 'plan' };
      return g.crew[ref.id] ? { tab: 'crew', sel: ref } : { tab: 'crew' };
    case 'maint': {
      const m = g.maintenance[ref.id];
      return m ? { tab: 'schedule', sel: { kind: 'aircraft', id: m.aircraftId }, view: String(m.start) } : { tab: 'fleet' };
    }
    case 'airport':
      return { tab: 'map', sel: ref };
    case 'market':
      return { tab: 'fleet', view: 'market', sel: ref };
    // v0.17 a request to lessors or airlines, a lease deal: Fleet › Market › Requests / In progress.
    case 'rfp':
    case 'deal':
      return { tab: 'fleet', view: 'market', sel: ref };
    // v0.8: a client / rival opens its pane on Company; a world event its pin on the map.
    case 'client':
      return { tab: 'contracts', view: 'clients', sel: ref };
    // v0.19 a scheduled route: v0.23.1 the Network screen.
    case 'route':
      return { tab: 'network', sel: ref };
    case 'rival':
      return { tab: 'company', view: 'rivals', sel: ref };
    case 'event':
      return { tab: 'map', sel: ref };
    // v0.9 a department head: Company › Team with that head selected.
    case 'head':
      return { tab: 'company', view: 'team', sel: ref };
    // v0.9 round 4 credit control's note: the receivable on Finance.
    case 'receivable':
      return { tab: 'finance', sel: ref };
    // v0.16.3 the debt plan (deferrals, the investor's board, the restructuring): Finance › Get out of debt.
    case 'debt':
      return { tab: 'finance', view: 'debt' };
    // v0.14 a tender: Contracts › Tenders; a sales trip: Contracts › Markets (was Company › Team).
    case 'tender':
      return { tab: 'contracts', view: 'tenders', sel: ref };
    case 'trip':
      return { tab: 'contracts', view: 'markets' };
    // v0.14.1 (CODE-04) a ramp inspection or an audit: the Safety card on Company › Overview (was: nowhere).
    case 'ramp':
    case 'audit':
      return { tab: 'company', view: 'overview' };
    // v0.16 a pipeline lead or a broker: Contracts › Market › Leads (v0.16.3: was the Sales tab); a sales manager or the compliance manager: Company › Team.
    case 'lead':
    case 'broker':
      return { tab: 'contracts', view: 'leads', sel: ref };
    case 'rep':
    case 'compliance':
      return { tab: 'company', view: 'team', sel: ref };
  }
  return null;
}

/** Counter price steps: +2.5% … +20% over the asking price (rounded to $5/BH or $1K). */
export function counterSteps(asking: number, wet: boolean): number[] {
  const out: number[] = [];
  for (let i = 1; i <= 8; i++) {
    const v = asking * (1 + 0.025 * i);
    out.push(wet ? Math.round(v / 5) * 5 : Math.round(v / 1000) * 1000);
  }
  return out;
}

/**
 * Wet-lease money earned this month but invoiced only at month end: per contract, the month's invoice lines with
 * the MGH pro rata to today (billing.ts wetMonthLines). Display-only (pure).
 */
export function earnedUnbilled(g: GameState): number {
  const k = monthKey(g.now);
  let sum = 0;
  for (const c of Object.values(g.contracts)) {
    if (c.product.kind !== 'wet' || (c.status !== 'signed' && c.status !== 'active') || c.billedMonths.includes(k)) continue;
    // v0.12.1 the invoice's own lines up to now (cancelled hours, excess rate, Hajj phases, broker), not a copy.
    sum += wetMonthLines(c, k, g.now).reduce((s, l) => s + l.amount, 0);
  }
  return Math.round(sum);
}

/**
 * An offer's 'Follow-on' / 'Fits' hint as of now: the stored text names an aircraft (and station) from when the
 * offer was made; it is rebuilt from that aircraft's current idle window, or dropped when the window is gone.
 */
export function liveHook(g: GameState, o: ContractOffer, windows: IdleWindow[]): string | undefined {
  if (!o.hook) return undefined;
  const m = /^(?:Follow-on: |Fits )(\S+?):? /.exec(o.hook);
  if (!m) return o.hook;
  // v0.26 the text names the mark of then: an aircraft re-registered since is found by its old mark.
  const ac = aircraftByReg(g, m[1]);
  const at = /free at ([A-Z]{3})/.exec(o.hook)?.[1];
  const w = ac && windows.find((x) => x.aircraftId === ac.id && x.from <= o.start + 2 * DAY && x.to > o.start && (!at || x.at === at));
  if (!ac || !w) return undefined;
  if (at) return `Follow-on: ${ac.reg} is free at ${w.at} from ${fmtDay(Math.max(w.from, g.now))}`;
  return `Fits ${ac.reg}: free ${fmtDay(Math.max(w.from, g.now))}${w.to - w.from < 120 * DAY ? `–${fmtDay(w.to)}` : ' onwards'}`;
}

/** v0.7 C1: a conversion plan with a red warning (fleet short of legal crew, cost above cash) books only after a confirm. */
export const needsConfirm = (plan: { warnings: { level: 'warn' | 'bad' }[] }): boolean => plan.warnings.some((w) => w.level === 'bad');

// ---------- v0.7 aircraft market ----------

/** Kind chip of a market offer. */
export function offerKind(o: Pick<AircraftOffer, 'kind' | 'newBuild' | 'source' | 'later'>): { label: string; tone: string } {
  // v0.17 where it came from (lessor call, proposal, batch, short-term, new build); legacy offers keep the v0.7 words.
  if (o.source) return sourceBadge(o);
  if (o.newBuild) return { label: 'New-build lease', tone: 'accent' };
  return o.kind === 'dryLeaseIn' ? { label: 'Lease used', tone: 'info' } : { label: 'Buy used', tone: 'gold' };
}

/** 'AerCap · ex-LATAM' style seller (the lessor without the engine's '(used sale)' tag). */
export const sellerOf = (o: Pick<AircraftOffer, 'lessor'>) => o.lessor.replace(/ \(used sale\)$/, '');

const SEEN_KEY = 'bh.marketSeen';

function seenIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Open market offers not seen on the Market view yet (the switch's dot). */
export function unseenOffers(ids: string[]): number {
  const seen = new Set(seenIds());
  return ids.filter((id) => !seen.has(id)).length;
}

/** Remembers offers shown on the Market view (last 60, per browser). */
export function markMarketSeen(ids: string[]): void {
  const prev = seenIds();
  if (ids.every((id) => prev.includes(id))) return;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...prev, ...ids])].slice(-60)));
  } catch {
    // storage unavailable
  }
}

/** 'all-economy' / 'two-class' / 'three-class' (cabin layout names as the Fleet card and refit dialog say them). */
export const layoutLabel = (l: string) => l;

/**
 * v0.8 fix pack: what an aircraft in the hangar is in, as the status rows say it: 'in refit' for a cabin refit (not
 * 'in check'), 'in the paint shop', 'lease return', 'in repair' (AOG), else 'in check'. Pure.
 */
export function hangarWord(g: Pick<GameState, 'maintenance'>, ac: Pick<Aircraft, 'maintId' | 'id'>): string {
  const m = ac.maintId ? g.maintenance[ac.maintId] : undefined;
  return m?.kind === 'refit' ? 'in refit' : m?.kind === 'paint' ? (m.rereg ? 'in the hangar' : 'in the paint shop') : m?.kind === 'return' ? 'lease return' : m?.kind === 'AOG' ? 'in repair' : 'in check';
}

/** 'In refit' from 'in refit'. */
export const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Checks that say the aircraft itself can't fly the job (seats, body, cabin, type, range, runways, ETOPS). */
const UNFIT = new Set(['seats', 'body', 'layout', 'family', 'range', 'runway', 'etops']);

/**
 * The crew line on an offer's aircraft row: 'Crew OK (5/2 sets)', 'Short 2 CC from 3 Jun'. v0.8 fix pack: an aircraft
 * that can't fly the job (wrong body, too few seats, out of range…) gets no crew count ('Crew OK (0/0 sets)' read like
 * a pass): 'Crew not checked'. Pure.
 */
export function offerCrewLine(r: Pick<FeasibilityReport, 'crew' | 'checks'>, dry: boolean): { text: string; tone: 'good' | 'warn' | 'bad' } {
  if (dry) return { text: 'No crew from us: aircraft only', tone: 'good' };
  const cant = r.checks.some((c) => c.level === 'no' && UNFIT.has(c.id));
  if (cant || (!r.crew.setsNeeded && !Object.keys(r.crew.byRole).length)) return { text: 'Crew not checked', tone: 'warn' };
  const short = Object.entries(r.crew.byRole).filter(([, v]) => v && v.short > 0);
  // Sets needed round up a part-time need: fewer whole sets free with no role short is still enough crew.
  if (!short.length) return { text: r.crew.setsAvailable >= r.crew.setsNeeded ? `Crew OK (${r.crew.setsAvailable}/${r.crew.setsNeeded} sets)` : 'Crew OK (enough in each role)', tone: 'good' };
  const list = short.map(([role, v]) => `${v!.short} ${role}`).join(', ');
  return { text: `Short ${list}${r.crew.firstShort ? ` from ${fmtDay(r.crew.firstShort)}` : ''}`, tone: 'warn' };
}

/** v0.24 the button under an unfolded Inbox message: where it leads ('Open offer', 'Decide'); null when nowhere. Pure. */
export function messageGoLabel(g: GameState, ref: Ref | undefined): string | null {
  if (!ref) return null;
  // Nowhere to go: a decision already taken, a ref with no page (what openMessage would do nothing with).
  if (ref.kind === 'decision' ? !g.decisions.some((d) => d.id === ref.id) : ref.kind !== 'cash' && ref.kind !== 'statement' && !refTarget(g, ref)) return null;
  const L: Partial<Record<Ref['kind'], string>> = {
    flight: 'Open flight', aircraft: 'Open aircraft', contract: 'Open contract', offer: 'Open offer', crew: 'Open', maint: 'Open check',
    airport: 'Show on map', market: 'Open listing', cash: 'Open Finance', statement: 'Open Finance', decision: 'Decide', client: 'Open client',
    rival: 'Open rival', event: 'Show on map', head: 'Open Team', receivable: 'Open Finance', tender: 'Open tender', trip: 'Open trips', loan: 'Open Finance',
    lead: 'Open lead', rfp: 'Open request', deal: 'Open deal', route: 'Open route', debt: 'Open Finance',
  };
  return L[ref.kind] ?? 'Open';
}
