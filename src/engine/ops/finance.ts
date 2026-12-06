// Statements, receivables, fixed costs and solvency (B3). DESIGN.md §5.7.
// Money moves only through core/ledger.ts (post, accrue, cashOnly, invoice).

import { v09Stats } from '../crew/dayPlan';
import { BAL } from '../core/balance';
import { cashKindOf, cashOnly, COST_CATS, post, statementTotals } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { cardMeta, cashLowCard, cashNegativeCard, invoiceOverdueCard, postProblem } from '../problems';
import { requestPause } from '../core/pause';
import { typeOf } from '../core/perf';
import { DAY, daysInMonth, fmtDay, fmtMonth, monthKey, monthStart, nextMonthStart, yearOf } from '../core/time';
import { ageFactor } from '../../data/acmiTypes';
import type { Aircraft, CashKind, GameState, LedgerCat, Minute, MonthKey, MonthStatement, SimEvent } from '../core/types';
import { joinsAt, paidShare } from '../crew';
import { brokerCut } from '../contracts/accept';
import { mghFor, wetMonthLines } from '../contracts/billing';
import { warRiskCost } from '../contracts/missionChecks';
import { legCostEstimate } from './flights';
import { warRiskAt } from './world';
import { latePaymentDecision, rescueDecision } from './events';
import { salesBill } from '../commercial/sales';
import { complianceBill } from './compliance';
import { paidToUs, settleFactored, treasuryForecastItems } from '../finance';
import { leasingBill } from '../leasing/index';
import { leasingForecastItems } from '../leasing/deals';
import { furloughSaving, perActive } from '../finance/distress';
import { stats, usd } from './util';

export function newStatement(month: MonthKey, cash: number): MonthStatement {
  return { month, lines: {}, bh: 0, cashStart: cash, cashEnd: cash, closed: false, cash: {} };
}

export const monthProfit = (st: MonthStatement) => statementTotals(st.lines).profit;

/**
 * v0.27.5 load: this month and the last one, from before the cash was split by where it came from, get the split their
 * records still hold. Bills from the cost lines (every cost moved cash as it was booked), client payments from the
 * invoices paid in the month. What that cannot place (ticket sales, deposits, an investor) the cash chart shows as Other.
 */
export function seedCashSplit(g: GameState): void {
  const f = g.finance;
  const last = f.history.filter((m) => m.month < f.current.month).sort((a, b) => b.month - a.month)[0];
  for (const st of [f.current, last]) {
    if (!st || st.cash) continue;
    const a = monthStart(st.month);
    const b = monthStart(st.month + 1);
    const c: Partial<Record<CashKind, number>> = {};
    for (const [cat, v] of Object.entries(st.lines) as [LedgerCat, number][]) {
      if (!v || !(COST_CATS.includes(cat) || cat === 'interestIncome' || cat === 'refund')) continue;
      const k = cashKindOf(cat);
      c[k] = (c[k] ?? 0) + v;
    }
    const paid = f.receivables.filter((r) => r.paid !== null && r.paid >= a && r.paid < b).reduce((s, r) => s + paidToUs(r), 0);
    if (paid) c.clients = (c.clients ?? 0) + paid;
    st.cash = c;
  }
}

/**
 * Share of month k an aircraft is on the AOC (delivered and not yet returned). v0.12.1 `leaveAt`: it leaves the
 * fleet then (sold, returned), so the share stops there for every kind of ownership.
 */
function shareOfMonth(ac: GameState['fleet'][string], k: MonthKey, leaveAt?: Minute): number {
  const a = monthStart(k);
  const b = monthStart(k + 1);
  const from = Math.max(a, ac.deliveredAt);
  let to = Math.min(b, leaveAt ?? b);
  if (ac.ownership.kind === 'dryLeaseIn') to = Math.min(to, Math.max(ac.ownership.leaseEnd, from));
  return Math.max(0, Math.min(1, (to - from) / (b - a)));
}

/** v0.12.1 share of month k an aircraft was out on a dry lease (the lessee insures the airframe then). Pure. */
function leasedOutShare(g: GameState, ac: GameState['fleet'][string], k: MonthKey, upTo?: Minute): number {
  const a = monthStart(k);
  const b = Math.min(monthStart(k + 1), upTo ?? Infinity);
  let out = 0;
  for (const c of Object.values(g.contracts)) {
    const d = c.dry;
    if (!d || d.leasedAt === undefined || !c.aircraftIds.includes(ac.id)) continue;
    const back = d.returnedAt ?? Infinity;
    out += Math.max(0, Math.min(b, back) - Math.max(a, d.leasedAt));
  }
  return Math.min(1, out / (monthStart(k + 1) - a));
}

type Lease = Extract<Aircraft['ownership'], { kind: 'dryLeaseIn' }>;

/**
 * v0.14.1 (M3) a lease's rent over [x, y), as a share of a `len`-minute month: the rent before the last change until
 * it (prevRent), the current rent, an agreed extension's rent from its start (nextRent). Was the current rent over the
 * whole month, so an extension agreed 120 days ahead changed the rent at once. Pure.
 */
export function rentOver(own: Lease, x: Minute, y: Minute, len: number): number {
  let a = x;
  let sum = 0;
  const seg = (to: Minute, rate: number) => {
    const b = Math.min(y, to);
    if (b > a) {
      sum += rate * (b - a);
      a = b;
    }
  };
  if (own.prevRent) seg(own.prevRent.until, own.prevRent.rent);
  seg(own.nextRent ? own.nextRent.from : Infinity, own.rentPerMonth);
  if (own.nextRent) seg(Infinity, own.nextRent.rent);
  return sum / len;
}

/**
 * v0.12.1 rent of a leased-in aircraft for month k: its days on lease, and a holdover past the lease end while it
 * is still with us (the lessor's +10%), so an aircraft kept after its lease never flies rent-free.
 */
export function rentOf(g: GameState, ac: GameState['fleet'][string], k: MonthKey, leaveAt?: Minute): number {
  if (ac.ownership.kind !== 'dryLeaseIn') return 0;
  const own = ac.ownership;
  const a = monthStart(k), b = monthStart(k + 1);
  const from = Math.max(a, ac.deliveredAt);
  const to = Math.min(b, leaveAt ?? b, Math.max(own.leaseEnd, from));
  let rent = rentOver(own, from, to, b - a);
  const end = Math.min(b, leaveAt ?? b);
  const held = Math.max(a, own.leaseEnd, ac.deliveredAt);
  if (own.leaseEnd <= g.now && !ac.returning && end > held) rent += own.rentPerMonth * 1.1 * ((end - held) / (b - a));
  return rent;
}

/** v0.14 the hull part of a month's insurance on an agreed value (BAL.insurance: a lower rate on value above `tier`). Pure. */
export function hullMonth(value: number): number {
  const I = BAL.insurance;
  return (I.hull * Math.min(value, I.tier) + I.hullAbove * Math.max(0, value - I.tier)) / 12;
}

/**
 * v0.14 an aircraft's insurance for a whole month: its type's mid-life all-in figure (data/acmiTypes insuranceMonth) with
 * the hull part moved to the airframe's value at its age (the market's age factor), so an old jet costs a little less
 * to insure and a new one a little more; liability stays (it follows the seats). Pure.
 */
export function insuranceOf(g: GameState, ac: Pick<Aircraft, 'typeId' | 'builtYear'>): number {
  const t = typeOf(ac.typeId);
  const age = Math.max(0, yearOf(g.now) - ac.builtYear);
  return Math.round(t.insuranceMonth + hullMonth(t.valueUsed * ageFactor(age)) - hullMonth(t.valueUsed));
}

/** Fixed monthly costs of month k: rent, insurance, overhead (each fleet aircraft pro-rated to its days). */
export function fixedCosts(g: GameState, k: MonthKey): { rent: number; insurance: number; overhead: number } {
  let rent = 0;
  let insurance = 0;
  let n = 0;
  for (const ac of Object.values(g.fleet)) {
    const s = shareOfMonth(ac, k);
    rent += rentOf(g, ac, k);
    if (s <= 0) continue;
    n += s;
    // v0.8 a dry lease out: the lessee insures the airframe; our rent and overhead keep running (v0.12.1 by days).
    insurance += insuranceOf(g, ac) * Math.max(0, s - leasedOutShare(g, ac, k));
  }
  return { rent: Math.round(rent), insurance: Math.round(insurance), overhead: Math.round(BAL.overheadBase + BAL.overheadPerAircraft * n) };
}

/**
 * An aircraft leaving the fleet mid-month (sold, lease returned): posts its share of this month's rent, insurance and
 * per-aircraft overhead now, since month end only sees the fleet that is left. Call just before it is deleted.
 * v0.12.1 the share runs to `leaveAt` (now), not to the month end.
 */
export function settleDeparture(g: GameState, ac: GameState['fleet'][string], leaveAt: Minute = g.now): void {
  const k = g.finance.current.month;
  const s = shareOfMonth(ac, k, leaveAt);
  const rent = rentOf(g, ac, k, leaveAt);
  if (rent > 0) post(g, 'rent', -Math.round(rent));
  if (s <= 0) return;
  const ins = insuranceOf(g, ac) * Math.max(0, s - leasedOutShare(g, ac, k, leaveAt));
  if (ins > 0) post(g, 'insurance', -Math.round(ins));
  post(g, 'overhead', -Math.round(BAL.overheadPerAircraft * s));
}

/**
 * 'month' (runs last): rent, insurance, overhead into the closing month; close g.finance.current into history;
 * open the next; statement message (+ optional auto-pause 'monthEnd').
 */
export function onMonthEnd(g: GameState, ev: SimEvent): void {
  const cur = g.finance.current;
  const fc = fixedCosts(g, cur.month);
  post(g, 'rent', -fc.rent);
  post(g, 'insurance', -fc.insurance);
  post(g, 'overhead', -fc.overhead);
  cur.cashEnd = g.company.cash;
  cur.closed = true;
  g.finance.history.push(cur);
  if (g.finance.history.length > 60) g.finance.history.shift();
  g.finance.current = newStatement(monthKey(ev.t), g.company.cash);
  const { revenue, costs, profit } = statementTotals(cur.lines);
  const s = stats(g);
  s.bestMonthProfit = Math.max(s.bestMonthProfit, profit);
  pushMessage(g, {
    tone: profit >= 0 ? 'good' : 'warn', cat: 'finance', title: `${fmtMonth(cur.month)} statement`, cue: 'monthEnd',
    body: `Revenue ${usd(revenue)}, costs ${usd(-costs)}: ${profit >= 0 ? 'profit' : 'loss'} ${usd(Math.abs(profit))}. ${Math.round(cur.bh)} block hours. Cash ${usd(g.company.cash)}.`,
  });
  requestPause('monthEnd');
}

/** v0.14.1 (UI-9) whole days an invoice is past its due date (the card, the reminders and Finance count alike). Pure. */
export const daysOverdue = (g: Pick<GameState, 'now'>, r: { due: Minute }): number => Math.floor((g.now - r.due) / DAY);

/** 'payment': collect a receivable (cashOnly) and message when it was late. */
export function onPayment(g: GameState, ev: SimEvent): void {
  const r = g.finance.receivables.find((x) => x.id === ev.id);
  if (!r || r.paid !== null || g.now < r.payAt) return;
  // v0.16 a factored invoice: the bank advanced most of it at the sale; only the balance reaches us (engine/finance).
  cashOnly(g, paidToUs(r), 'clients');
  settleFactored(g, r);
  r.paid = g.now;
  const late = Math.floor((g.now - r.due) / DAY);
  if (late > BAL.graceDays) {
    const name = g.clients[r.clientId]?.name ?? 'A client';
    pushMessage(g, { tone: 'info', cat: 'finance', title: `${name} paid ${late} days late`, body: `${usd(r.amount)} for ${r.desc}.`, cue: 'paymentIn' });
    if (g.clients[r.clientId]?.kind === 'government') v09Stats(g).lateGovPaid++;
  }
}

export function gameOver(g: GameState, reason: string): void {
  if (g.gameOver) return;
  g.gameOver = { t: g.now, reason };
  pushMessage(g, { tone: 'bad', cat: 'finance', title: 'The company has failed', body: reason });
}

/** Daily: overdue reminders (+7, +30 → decision), receivables pruning, low-cash warning, rescue and bankruptcy. */
export function dailyFinance(g: GameState): void {
  const f = g.finance;
  const week = new Map<string, GameState['finance']['receivables']>();
  for (const r of f.receivables) {
    if (r.paid !== null) continue;
    const over = daysOverdue(g, r);
    if (over >= 30 && (r.nudged ?? 0) < 30) {
      r.nudged = 30;
      if (g.decisions.length < BAL.maxOpenDecisions) latePaymentDecision(g, r);
      else pushMessage(g, { tone: 'warn', cat: 'finance', title: `${g.clients[r.clientId]?.name ?? 'A client'} is 30 days late`, body: `${usd(r.amount)} for ${r.desc}.`, ref: r.contractId ? { kind: 'contract', id: r.contractId } : undefined, ...cardMeta(invoiceOverdueCard(g, r.id)) });
    } else if (over >= 7 && (r.nudged ?? 0) < 7) {
      r.nudged = 7;
      // v0.12.1 one reminder per client and day (grouped below).
      const x = week.get(r.clientId) ?? [];
      x.push(r);
      week.set(r.clientId, x);
    }
  }
  for (const [clientId, rs] of week) {
    // Late interest (BAL.lateInterest a year) is flavour in v0.5: shown, never collected.
    const amount = rs.reduce((s, r) => s + r.amount, 0);
    const interest = Math.round(rs.reduce((s, r) => s + (r.amount * BAL.lateInterest * Math.floor((g.now - r.due) / DAY)) / 365, 0));
    const tail = `Reminder sent${interest >= 100 ? ` (late interest so far ${usd(interest)}, which nobody in this business pays)` : ''}.`;
    const r0 = rs[0];
    pushMessage(g, {
      tone: 'info', cat: 'finance', title: `Invoice overdue: ${g.clients[clientId]?.name ?? 'client'}`,
      body: rs.length === 1 ? `${usd(r0.amount)} for ${r0.desc}, ${daysOverdue(g, r0)} days past due. ${tail}` : `${rs.length} invoices, ${usd(amount)}, a week or more past due. ${tail}`,
    });
  }
  if (f.receivables.length > 80) f.receivables = f.receivables.filter((r) => r.paid === null || r.paid > g.now - 120 * DAY);
  // Solvency (fail forward).
  const cash = g.company.cash;
  if (cash < 0) {
    if (f.negSince === null || f.negSince === undefined) {
      // v0.9 round 4 (§S): the day cash crosses zero: the triple and the four-line card (the rescue decision follows).
      f.negSince = g.now;
      const card = cashNegativeCard(g);
      if (card) postProblem(g, card, { cat: 'finance', tone: 'bad', cue: 'cashNegative', tail: 'Find work, chase receivables or cut costs.' });
    }
    // v0.16.3 a court-protected restructuring (finance/distress.ts): claims frozen, the clock stopped until the plan ends.
    if (perActive(g)) return;
    if (f.refusedRescue && cash < BAL.bankruptFloor) return gameOver(g, `Cash fell below ${usd(BAL.bankruptFloor)} after the rescue was refused.`);
    // v0.12 Scenarios (Cash Crunch): no investor comes; below the floor the creditors close the company.
    if (g.scen?.noRescue) {
      if (cash < BAL.bankruptFloor) return gameOver(g, `Cash fell below ${usd(BAL.bankruptFloor)}: the creditors closed the company.`);
    } else if (g.now - f.negSince >= BAL.rescueDays * DAY) {
      if ((f.rescues ?? 0) >= 1) return gameOver(g, `Insolvent again for ${BAL.rescueDays} days after the rescue.`);
      if (!f.refusedRescue && !g.decisions.some((d) => d.kind === 'rescue')) rescueDecision(g, monthEndBill(g, monthKey(g.now)).total);
    }
  } else {
    // Recovered on our own after refusing the investor: the offer may come round again next time.
    if (f.negSince !== null && f.refusedRescue) f.refusedRescue = false;
    f.negSince = null;
  }
  // Low-cash warning (every two weeks at most) when the 30-day forecast dips below zero. Round 4: never while cash is
  // already below zero (that is the red card above; the fortnight restarts from the day it went under).
  if (cash < 0) f.lowCashAt = g.now;
  else if (g.now - (f.lowCashAt ?? -Infinity) >= 14 * DAY) {
    const low = Math.min(...cashForecast(g, 30).map((p) => p.cash));
    if (low < 0) {
      f.lowCashAt = g.now;
      const card = cashLowCard(g);
      if (card) postProblem(g, card, { cat: 'finance', tone: 'bad', tail: 'Find work, chase receivables or cut costs.' });
      else pushMessage(g, { tone: 'bad', cat: 'finance', title: 'Cash is running out', body: `The 30-day forecast dips to ${usd(low)}. Find work, chase receivables or cut costs.` });
    }
  }
}

/**
 * v0.12.1 department heads' pay for month k: each hired head's salary, pro-rated from the day they joined when that
 * was inside the month (the month-end bill and the cash forecast read the same). Pure.
 */
export function headsBill(g: GameState, k: MonthKey = monthKey(g.now)): number {
  let pay = 0;
  const a = monthStart(k), b = monthStart(k + 1);
  for (const h of Object.values(g.heads ?? {})) {
    if (!h.hired) continue;
    const from = Math.max(a, h.hired.since ?? a);
    if (from < b) pay += h.hired.salary * ((b - from) / (b - a));
  }
  return Math.round(pay);
}

/** v0.12.1 what the month-end run of month k takes out: rent, insurance, overhead, crew and heads' pay. Pure. */
export interface MonthEndBill { rent: number; insurance: number; overhead: number; salaries: number; heads: number; /** v0.16 the sales managers and the compliance manager (paid under salaries). */ sales: number; compliance: number;
  /** v0.17 the aircraft market: minimum-hours reserves and letter-of-credit fees (engine/leasing leasingBill; step 0: 0). */ leasing: number; total: number }

/**
 * v0.12.1 the month-end bill of month k, the one figure the forecast, the cash card and the top bar read: fixed
 * costs, crew salaries with on-costs (crew joining before that month end included: they are on the payroll by then)
 * and the department heads. Pure.
 */
export function monthEndBill(g: GameState, k: MonthKey): MonthEndBill {
  const fc = fixedCosts(g, k);
  const end = monthStart(k + 1);
  // v0.12.1 (C12) pro rata as the month-end run pays: from the day each joined (payFrom), a joiner from the day they
  // join, so the forecast and the cash card show the bill that really comes.
  const a = monthStart(k);
  let pay = 0;
  for (const c of Object.values(g.crew)) {
    if (c.status !== 'joining') pay += c.salary * paidShare(c, a, end);
    else {
      const at = joinsAt(g, c);
      if (at !== null && at < end) pay += c.salary * paidShare({ ...c, payFrom: at }, a, end);
    }
  }
  // v0.16.3 crew on unpaid leave (furlough) are not paid for it (finance/distress.ts books the saving at the month end).
  const salaries = Math.max(0, Math.round(pay * (1 + BAL.onCosts)) - furloughSaving(g, k));
  const heads = headsBill(g, k);
  // v0.16 the sales managers (commercial/sales.ts) and the compliance manager (ops/compliance.ts).
  const sales = salesBill(g, k);
  const compliance = complianceBill(g, k);
  const leasing = leasingBill(g, k);
  return { ...fc, salaries, heads, sales, compliance, leasing, total: fc.rent + fc.insurance + fc.overhead + salaries + heads + sales + compliance + leasing };
}

/** v0.12.1 one cash movement of the forecast, kept with what it is (the cash card names the biggest). */
export interface ForecastItem { t: Minute; amount: number; what: string }

/**
 * Projected cash movements for the next `days` days from known commitments: receivables at their expected payment,
 * wet-lease invoices (v0.12.1 the open month's own lines, MGH for later months, Hajj phases and the broker),
 * charter instalments, the month-end bill, maintenance when it is paid (refits and returns at the start, the return
 * deposit back at the end, checks at the end) and every scheduled leg's flying costs (fuel, fees, maintenance and
 * reserves, war risk) with the crew's travel at this month's daily rate. Pure (no RNG).
 */
export function forecastItems(g: GameState, days: number): ForecastItem[] {
  const end = g.now + days * DAY;
  const out: ForecastItem[] = [];
  const add = (t: number, amount: number, what: string) => {
    if (t <= end && amount) out.push({ t: Math.max(g.now, t), amount, what });
  };
  // Overdue invoices are expected at the client's typical lateness (never today); slow payers' invoices not yet
  // due likewise.
  for (const r of g.finance.receivables) {
    if (r.paid !== null) continue;
    const cl = g.clients[r.clientId];
    const mid = cl ? ((cl.lateDays[0] + cl.lateDays[1]) / 2) * DAY : 15 * DAY;
    let t = r.due;
    if (r.due < g.now) t = Math.max(r.due + mid, g.now + 7 * DAY);
    else if (cl && cl.payReliability < 0.6) t = r.due + mid;
    // v0.16 a factored invoice: only the balance after the bank's advance and fee comes to us (engine/finance).
    add(t, paidToUs(r), 'invoices paid');
  }
  const k0 = monthKey(g.now);
  for (let k = k0; monthStart(k) <= end; k++) {
    const t = monthStart(k + 1);
    add(t, -monthEndBill(g, k).total, `month-end rent, insurance and salaries on ${fmtDay(t)}`);
    for (const c of Object.values(g.contracts)) {
      if ((c.status !== 'active' && c.status !== 'signed') || c.product.kind !== 'wet' || c.billedMonths.includes(k)) continue;
      // The open month: its own invoice lines so far (flown, lost hours, excess); later months: the guarantee.
      const v = k === k0 ? wetMonthLines(c, k).reduce((s, l) => s + l.amount, 0) : c.product.ratePerBH * mghFor(c, k) * (1 - brokerCut(c));
      // v0.14.1 (M2) a contract ending inside the month is billed when it completes, not at the month end.
      const billed = c.end < t ? Math.max(c.end, g.now) : t;
      add(billed + c.payment.dueDays * DAY, Math.round(v), 'wet-lease invoices');
    }
  }
  for (const c of Object.values(g.contracts)) {
    if (c.status !== 'active' && c.status !== 'signed') continue;
    // v0.14.1 (M7) as accept.ts bill() invoices them: due in 7 days, a government's on its own terms (arrears).
    const due = c.payment.basis === 'arrears' ? c.payment.dueDays : 7;
    for (const it of c.instalments ?? []) add(it.at + due * DAY, it.amount, 'charter balances');
    // v0.15.1 a charter paid in arrears (governments, the UN) is invoiced when the job completes, on the client's
    // terms: the price less any deposit already asked for. The forecast saw no money at all from government work.
    if (c.product.kind === 'charter' && c.payment.basis === 'arrears' && !c.dry) {
      const left = Math.round(c.product.price * (1 - brokerCut(c)) - (c.invoiced ?? 0));
      if (left > 0) add(Math.max(c.end, g.now) + due * DAY, left, 'charter balances');
    }
    if (c.dry && c.product.kind === 'dry') dryLeaseItems(g, c, add);
  }
  // v0.16 financing: loan instalments, credit repayments, factored balances (engine/finance).
  for (const x of treasuryForecastItems(g, days)) add(x.t, x.amount, x.what);
  // v0.17 holding deposits, deposits to sign, transition costs, first rents, short-term returns (engine/leasing; step 0: none).
  for (const x of leasingForecastItems(g, days)) add(x.t, x.amount, x.what);
  // v0.14.1 (M2) an administrator's payout on our claim (commercial/crises.ts), on its date.
  for (const x of g.com?.crises ?? []) if (x.claim && !x.claim.paid && x.claim.amount > 0) add(x.claim.payAt, x.claim.amount, "administrators' claims");
  for (const m of Object.values(g.maintenance)) {
    if (m.status !== 'planned' && m.status !== 'inWork') continue;
    const reg = g.fleet[m.aircraftId]?.reg ?? 'an aircraft';
    if (m.kind === 'refit') {
      // Paid when the work starts (maintenance.ts onMaintStart): in work = already paid.
      if (m.status === 'planned') add(m.start, -m.cost, `${reg}'s cabin refit on ${fmtDay(m.start)}`);
    } else if (m.kind === 'return') {
      const ac = g.fleet[m.aircraftId];
      if (m.status === 'planned') add(m.start, -((ac?.returning?.quote ?? m.cost) + (ac?.returning?.earlyFee ?? 0)), `${reg}'s lease return on ${fmtDay(m.start)}`);
      const dep = ac?.ownership.kind === 'dryLeaseIn' ? ac.ownership.deposit ?? 0 : 0;
      add(m.end, dep, 'lease deposit back');
    } else add(m.end, -m.cost, `${reg}'s ${m.kind === 'AOG' ? 'repair' : m.kind === 'paint' ? 'paint' : m.kind === 'line' ? 'inspection' : `${m.kind}-check`} on ${fmtDay(m.end)}`);
  }
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'scheduled' || !f.aircraftId || f.std > end) continue;
    const ac = g.fleet[f.aircraftId];
    if (!ac) continue;
    const x = legCostEstimate(g, f, ac);
    add(f.sta, -Math.round(x.maint + x.reserves + x.fuel + x.fees), 'flying costs (fuel, fees, maintenance)');
    const c = f.contractId ? g.contracts[f.contractId] : undefined;
    // Fuel at cost: the client pays the burn back (invoiced on arrival).
    if (x.fuel && c?.product.kind === 'charter' && c.product.fuelAtCost && (f.kind === 'revenue' || f.kind === 'techstop')) add(f.sta + (c.payment.basis === 'arrears' ? c.payment.dueDays : 7) * DAY, Math.round(x.fuel), 'fuel re-billed');
    if (f.kind !== 'deadhead') {
      const war = warRiskCost(warRiskAt(g, f.to), typeOf(ac.typeId).body === 'wide');
      add(f.sta, -war, 'war-risk cover');
      if (war && c?.product.kind === 'wet') add(f.sta + c.payment.dueDays * DAY, war, 'war-risk cover re-billed');
    }
  }
  // Crew away (per diems, hotels, tickets): this month's daily rate so far (last month's in its first days).
  const cur = g.finance.current;
  const elapsed = (g.now - monthStart(cur.month)) / DAY;
  const last = g.finance.history[g.finance.history.length - 1];
  const travel = (l: MonthStatement['lines']) => -((l.perDiem ?? 0) + (l.hotels ?? 0) + (l.deadhead ?? 0) + (l.crewJet ?? 0));
  const rate = elapsed >= 3 || !last ? travel(cur.lines) / Math.max(1, elapsed) : travel(last.lines) / daysInMonth(last.month);
  if (rate > 0) for (let d = 1; d <= days; d++) add(g.now + d * DAY, -Math.round(rate), 'crew travel (per diems, hotels, tickets)');
  return out;
}

/**
 * Projected cash for the next `days` days (forecastItems by day). Pure (no RNG). v0.14.1 (UI-3) by calendar day: point
 * d is the cash at the end of that day, stamped with the day itself (today: now), so a bill at 1 Mar 00:00 reads as
 * 1 Mar. Was by 24 h from now, stamped with the bucket's start: 'Cash runs out on 29 Feb' for the 1 Mar bill.
 */
export function cashForecast(g: GameState, days: number): { t: number; cash: number }[] {
  return cashSeries(g, forecastItems(g, days), days);
}

/** v0.15.1 (perf) the daily cash series of forecast items already computed (the cash card reads both). Pure. */
export function cashSeries(g: GameState, items: ForecastItem[], days: number): { t: number; cash: number }[] {
  const day0 = Math.floor(g.now / DAY);
  const delta = new Map<number, number>();
  for (const x of items) {
    const d = Math.max(0, Math.floor(x.t / DAY) - day0);
    delta.set(d, (delta.get(d) ?? 0) + x.amount);
  }
  const out: { t: number; cash: number }[] = [];
  let cash = g.company.cash;
  for (let d = 0; d <= days; d++) {
    cash += delta.get(d) ?? 0;
    out.push({ t: d === 0 ? g.now : (day0 + d) * DAY, cash: Math.round(cash) });
  }
  return out;
}

/**
 * v0.14.1 (M2) a dry lease out's money to come (ops/dryLease.ts): the rent invoiced a month ahead on the 1st (the first
 * part-month at the handover), the reserves on the lessee's hours in arrears (on the 1st and at the lease end), our
 * own reserves to our lessor on those hours (a leased-in airframe, daily), and the deposit back when she is home.
 * Each invoice at its due date. Pure.
 */
function dryLeaseItems(g: GameState, c: GameState['contracts'][string], add: (t: number, amount: number, what: string) => void): void {
  const d = c.dry;
  const p = c.product;
  if (!d || p.kind !== 'dry') return;
  const due = c.payment.dueDays * DAY;
  const ac = g.fleet[c.aircraftIds[0]];
  const leaseEnd = d.leaseEnd ?? c.end;
  const outEnd = Math.max(0, ...d.outIds.map((id) => g.flights[id]).filter((f) => f && f.status !== 'cancelled').map((f) => f!.sta));
  const start = d.leasedAt ?? Math.max(g.now, outEnd || c.start);
  const MONTH_MIN = 30.44 * DAY;
  const fhPerMin = d.fhPerMonth / MONTH_MIN;
  if (d.returnedAt === undefined) {
    // Rent: the first part-month at the handover (not yet delivered), then each month on its 1st.
    if (d.leasedAt === undefined) add(start + due, Math.round((p.rentPerMonth * (Math.min(leaseEnd, nextMonthStart(start)) - start)) / MONTH_MIN), 'dry-lease rent and reserves');
    for (let m = nextMonthStart(Math.max(g.now, start)); m < leaseEnd; m = nextMonthStart(m)) {
      add(m + due, Math.round((p.rentPerMonth * (Math.min(leaseEnd, nextMonthStart(m)) - m)) / MONTH_MIN), 'dry-lease rent and reserves');
    }
    // Reserves in arrears: the hours flown and still to fly up to each 1st, and the rest at the lease end.
    let fh = d.fh - (d.fhBilled ?? 0);
    let from = Math.max(g.now, start);
    for (let m = nextMonthStart(from); ; m = nextMonthStart(m)) {
      const to = Math.min(m, leaseEnd);
      fh += Math.max(0, to - from) * fhPerMin;
      if (fh >= 1) add(to + due, Math.round(fh * p.reservesPerFH), 'dry-lease rent and reserves');
      fh = 0;
      from = to;
      if (to >= leaseEnd) break;
    }
    // Our reserves to our own lessor on the lessee's hours (posted daily).
    if (ac?.ownership.kind === 'dryLeaseIn' && ac.ownership.reservesPerFH) {
      const perDay = fhPerMin * DAY * ac.ownership.reservesPerFH;
      for (let t = Math.max(g.now, start) + DAY; t <= leaseEnd; t += DAY) add(t, -Math.round(perDay), 'reserves on the dry lease');
    }
  }
  // The deposit goes back when she is home (the return ferry lands).
  const back = Math.max(0, ...d.backIds.map((id) => g.flights[id]).filter((f) => f && f.status !== 'cancelled').map((f) => f!.sta));
  if (d.deposit) add(back || leaseEnd + 2 * DAY, -d.deposit, 'dry-lease deposit back');
}
