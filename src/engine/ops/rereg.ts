// v0.26 re-registering an aircraft (player: "re-register an aircraft at a realistic price"). The new mark stays in the
// company's own state register (the AOC is held in one state: the home base's country, ops/registration.ts): same
// prefix, the registry's format, free in the game. The registry issues the new certificate first (a few days; longer
// on a leased aircraft, whose lessor must consent), then the new marks go on in one night in a hangar where the
// aircraft already stands (the paint-slot machinery: a 'paint' maintenance event with `rereg`, no ferry). The mark
// changes and every cost is posted when that night ends; the history keeps the old mark ("ex CS-TDB").
//
// Costs ([E] = estimate; the rest cited):
// - Registry: a new certificate of registration (de-registering the old mark) and, for a mark of the player's choice
//   rather than the next in sequence, the personalised-mark fee where the state allows one: UK CAA £428 for an
//   out-of-sequence mark (CAA registration forms and fees page); Transport Malta CAD €250 for a customised mark
//   (schedule of fees); FAA $5 registration and $10 for a special N-number (14 CFR 47.17, 47.15). Certificates
//   elsewhere and ANAC Portugal's fees [E].
// - Radio station licence re-issued for the new call sign [E].
// - Mode S: the 24-bit address goes with the registration; both transponders, the 406 MHz ELT, ADS-B and the
//   ACARS/FMS tail are re-coded [E].
// - The marks: fuselage marks, fin/nose-door fleet number, fireproof identification plate and placards; one night
//   in the hangar (10 h narrowbody, 14 h widebody) [E].
// - Insurance: the broker's endorsement putting the new mark on the hull and liability schedule (premium unchanged) [E].
// - A leased aircraft: the lessor's consent (legal review, lease amendment, a new IDERA / de-registration power of
//   attorney) [E]; refused for a short-term aircraft or one going back within 180 days.

import { AIRPORT_BY_CODE } from '../../data/airports';
import { paintWindow, type PaintSlot } from '../contracts/paintTerms';
import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { typeOf } from '../core/perf';
import { DAY, fmtDateTime, fmtDay } from '../core/time';
import type { ActionResult, Aircraft, GameState, MaintenanceEvent, Minute, ReregJob, ReregLine } from '../core/types';
import { lockOf } from '../scenario/rules';
import { cancelCheck, checkAirportOk, scheduleCheck } from './maintenance';
import { returnStart } from './leaving';
import { checkRegistration, cleanRegInput, regCountry, regFormat, suggestRegistration } from './registration';
import { usd } from './util';

/** A state register's fees in USD: the certificate, a personalised mark (null: the state gives marks in sequence only)
 *  and the radio licence; where the figures come from. */
interface Registry { name: string; cert: number; personal: number | null; radio: number; src: string }
const REGISTRIES: Record<string, Registry> = {
  PT: { name: 'ANAC', cert: 350, personal: 300, radio: 150, src: 'ANAC and ANACOM fees [E]' },
  MT: { name: 'Transport Malta (CAD)', cert: 600, personal: 270, radio: 150, src: 'CAD schedule of fees: €250 customised mark; certificate [E]' },
  GB: { name: 'UK CAA', cert: 420, personal: 540, radio: 120, src: 'CAA fees: £428 out-of-sequence mark; certificate and Ofcom licence [E]' },
  IE: { name: 'IAA', cert: 400, personal: 350, radio: 150, src: 'IAA fees [E]' },
  US: { name: 'FAA', cert: 5, personal: 10, radio: 220, src: 'FAA: $5 registration, $10 special N-number; FCC licence [E]' },
  // in sequence only [E]
  CN: { name: 'CAAC', cert: 400, personal: null, radio: 150, src: '[E]' },
  TW: { name: 'CAA Taiwan', cert: 400, personal: null, radio: 150, src: '[E]' },
  KR: { name: 'MOLIT', cert: 400, personal: null, radio: 150, src: '[E]' },
  VN: { name: 'CAAV', cert: 400, personal: null, radio: 150, src: '[E]' },
};
const DEFAULT_REGISTRY: Registry = { name: 'the civil aviation authority', cert: 400, personal: 400, radio: 150, src: '[E]' };

/** [E] the rest, by body: avionics re-coding (Mode S), the marks, the hours in the hangar. */
const WORK = { narrow: { modeS: 1800, marks: 3500, hours: 10 }, wide: { modeS: 2600, marks: 6500, hours: 14 } } as const;
/** [E] insurance endorsement; lessor consent; days before the new certificate (owned / leased); how far ahead a night is looked for. */
const INSURANCE = 250;
const CONSENT = 4500;
const LEAD_DAYS = { owned: 5, leased: 12 };
const SEARCH_DAYS = 30;
/** The lessor says no when the aircraft goes back within this many days. */
const CONSENT_MIN_DAYS = 180;

export function registryOf(g: GameState): Registry {
  return REGISTRIES[regCountry(g)] ?? DEFAULT_REGISTRY;
}

/** The planned or running re-registration of an aircraft. Pure. */
export function reregOf(g: GameState, aircraftId: string): MaintenanceEvent | undefined {
  return Object.values(g.maintenance).find((m) => m.aircraftId === aircraftId && !!m.rereg && (m.status === 'planned' || m.status === 'inWork'));
}

/** "ex CS-TDB" (the marks before, newest first), or ''. Pure. */
export function exRegLine(ac: Aircraft): string {
  const xs = (ac.exRegs ?? []).map((x) => x.reg).reverse();
  return xs.length ? `ex ${xs.join(', ')}` : '';
}

/** The aircraft that wears or wore `reg` (offer texts and history name a mark from when they were written). Pure. */
export function aircraftByReg(g: GameState, reg: string): Aircraft | undefined {
  const r = reg.toUpperCase();
  return Object.values(g.fleet).find((a) => a.reg.toUpperCase() === r) ?? Object.values(g.fleet).find((a) => a.exRegs?.some((x) => x.reg.toUpperCase() === r));
}

/** Why the aircraft can't be re-registered now, or null. Pure. */
export function reregBlocked(g: GameState, aircraftId: string): string | null {
  const ac = g.fleet[aircraftId];
  if (!ac) return 'Aircraft not found';
  const lock = lockOf(g, 'fleet');
  if (lock) return lock;
  const cur = reregOf(g, aircraftId);
  if (cur) return `New marks ${cur.rereg!.to} already booked for ${fmtDay(cur.start)}`;
  if (ac.status === 'delivering') return 'Its registration is set in the delivery';
  if (ac.status === 'leasedOut') return 'Leased out: it flies on the lessee’s operations';
  if (ac.status === 'stored') return 'Stored: bring it back into service first';
  if (ac.sale) return `Sold to ${ac.sale.buyer}: hands over ${fmtDay(ac.sale.closes)}`;
  // v0.27.3 the player (bmx9j4h1thma6, CS-TSM): "It says I can't re-register because it's going back to the lessor ...
  // in two years." A booked return blocks new marks only when it starts within the lessor's consent window.
  if (ac.returning) {
    const back = returnStart(g, ac);
    if (back !== null && back < g.now + CONSENT_MIN_DAYS * DAY) return `Going back to the lessor ${fmtDay(back)}`;
  }
  if (!ac.reg.startsWith(g.company.regPrefix)) return `On another state’s register: only ${g.company.regPrefix} marks can be changed here`;
  const o = ac.ownership;
  if (o.kind === 'dryLeaseIn') {
    if (o.spot) return `${o.lessor} says no: a short-term aircraft keeps its marks`;
    const left = Math.floor((o.leaseEnd - g.now) / DAY);
    if (left < CONSENT_MIN_DAYS) return `${o.lessor} says no: it goes back in ${left} days`;
  }
  return null;
}

export interface ReregQuote {
  /** The mark is valid and free, the lessor agrees and a night fits. */
  ok: boolean;
  /** Why not (format, taken, lessor, no night). */
  why?: string;
  reg?: string;
  /** The next mark in the registry's sequence (no personalised-mark fee). */
  sequence: string;
  personal: boolean;
  allowsPersonal: boolean;
  registry: string;
  src: string;
  lines: ReregLine[];
  total: number;
  hours: number;
  leadDays: number;
  slot: PaintSlot | null;
  /** A planned A- or C-check that puts the marks on (no extra time in the hangar), when it comes first. */
  check?: MaintenanceEvent;
}

/**
 * The next mark the registry issues. v0.26 review (REVIEW-ui 8): one for the whole fleet at a time (it read a different
 * 'Next in sequence' mark for each aircraft at the same moment); once one is booked, the next. Pure.
 */
export function sequenceMark(g: GameState, _ac?: Aircraft): string {
  const n = Object.values(g.fleet).reduce((s, a) => s + (a.exRegs?.length ?? 0), 0);
  return suggestRegistration(g, `rereg:seq:${n}`);
}

/**
 * What a new mark costs and when it can go on: the lines (registry, radio, Mode S, marks, insurance, lessor), and the
 * first night from the end of the registry's lead time (from `after` when later) in the next 30 days at an airport
 * with a hangar where the aircraft already stands. Pure.
 */
export function reregQuote(g: GameState, aircraftId: string, suffix: string, after?: Minute): ReregQuote {
  const ac = g.fleet[aircraftId];
  const R = registryOf(g);
  const prefix = g.company.regPrefix;
  const body = ac ? typeOf(ac.typeId).body : 'narrow';
  const W = WORK[body === 'wide' ? 'wide' : 'narrow'];
  const leased = ac?.ownership.kind === 'dryLeaseIn';
  const sequence = ac ? sequenceMark(g, ac) : prefix;
  const q: ReregQuote = {
    ok: false, sequence, personal: false, allowsPersonal: R.personal !== null, registry: R.name, src: R.src, lines: [], total: 0, hours: W.hours,
    leadDays: leased ? LEAD_DAYS.leased : LEAD_DAYS.owned, slot: null,
  };
  if (!ac) return { ...q, why: 'Aircraft not found' };
  const s = cleanRegInput(prefix, suffix, regCountry(g));
  const reg = prefix + s;
  q.personal = !!s && reg !== sequence;
  const lessor = ac.ownership.kind === 'dryLeaseIn' ? ac.ownership.lessor : '';
  const lines: ReregLine[] = [
    { id: 'cert', label: `New certificate of registration (${R.name})`, amount: R.cert, cat: 'approvals' },
    ...(q.personal && R.personal ? [{ id: 'personal', label: 'Personalised mark', amount: R.personal, cat: 'approvals' as const }] : []),
    { id: 'radio', label: 'Radio station licence', amount: R.radio, cat: 'approvals' },
    { id: 'modeS', label: 'New Mode S code: transponders, ELT, ADS-B', amount: W.modeS, cat: 'maintenance' },
    { id: 'marks', label: `New marks painted (${W.hours} h in the hangar)`, amount: W.marks, cat: 'paint' },
    { id: 'insurance', label: 'Insurance endorsement', amount: INSURANCE, cat: 'insurance' },
    ...(leased ? [{ id: 'consent', label: `${lessor}’s consent`, amount: CONSENT, cat: 'consent' as const }] : []),
  ];
  q.lines = lines;
  q.total = lines.reduce((t, l) => t + l.amount, 0);
  const blocked = reregBlocked(g, aircraftId);
  if (blocked) return { ...q, why: blocked };
  if (reg === ac.reg) return { ...q, why: `${reg} is its registration now` };
  if (q.personal && R.personal === null) return { ...q, why: `${R.name} gives marks in sequence only: ${sequence}` };
  const chk = checkRegistration(g, s);
  if (!chk.ok) return { ...q, reg, why: chk.reason };
  q.reg = chk.reg;
  const from = Math.max(g.now + q.leadDays * DAY, after ?? 0);
  // The home base's hangar when a night there fits in the window; else the first night at another airport with a hangar.
  const win = (inPlace: (at: string) => boolean) => paintWindow(g, ac.id, { days: W.hours / 24 }, from + SEARCH_DAYS * DAY, from, { inPlace });
  q.slot = win((at) => at === g.company.homeBase) ?? win((at) => checkAirportOk(g, 'A', at, ac.id));
  // A check already booked in the window does it on the side, when it starts before the free night.
  const check = Object.values(g.maintenance)
    .filter((m) => m.aircraftId === ac.id && (m.kind === 'A' || m.kind === 'C') && m.status === 'planned' && !m.rereg && m.start >= from && m.start <= from + SEARCH_DAYS * DAY)
    .sort((a, b) => a.start - b.start)[0];
  if (check && (!q.slot || check.start <= q.slot.start)) {
    q.check = check;
    q.slot = null;
    const marks = q.lines.find((l) => l.id === 'marks');
    if (marks) marks.label = `New marks painted (during the ${check.kind}-check)`;
  }
  if (!q.slot && !q.check) return { ...q, why: `No ${W.hours} h on the ground at a hangar in the ${SEARCH_DAYS} days from ${fmtDay(from)}: plan an A-check then and the marks go on during it` };
  return { ...q, ok: true };
}

/** Books the new marks: a night in the hangar at the quote's slot (the next one when that one is taken meanwhile). */
export function bookRereg(g: GameState, aircraftId: string, suffix: string, after?: Minute): ActionResult<{ maintId: string }> {
  const ac = g.fleet[aircraftId];
  if (!ac) return { ok: false, error: 'Aircraft not found' };
  let from = after;
  let err = '';
  for (let k = 0; k < 6; k++) {
    const q = reregQuote(g, aircraftId, suffix, from);
    if (!q.ok || !q.reg || (!q.slot && !q.check)) return { ok: false, error: q.why ?? 'Not possible' };
    const job: ReregJob = { from: ac.reg, to: q.reg, personal: q.personal, lines: q.lines };
    if (q.check) {
      const m = g.maintenance[q.check.id];
      m.rereg = job;
      pushMessage(g, {
        tone: 'info', cat: 'tech', title: `New marks booked: ${ac.reg} → ${q.reg}`,
        body: `${q.registry} issues the certificate; the marks go on during the ${m.kind}-check at ${AIRPORT_BY_CODE[m.at]?.city ?? m.at}, done ${fmtDateTime(m.end)} UTC. ${usd(q.total)}, paid when the new marks go on.`,
        ref: { kind: 'maint', id: m.id },
      });
      return { ok: true, msg: `${q.reg} from ${fmtDay(m.end)}`, data: { maintId: m.id } };
    }
    if (!q.slot) return { ok: false, error: 'No ground time fits' };
    const r = scheduleCheck(g, aircraftId, 'paint', q.slot.start, q.slot.shop, { rereg: { days: q.hours / 24, cost: q.total, job } });
    if (r.ok && r.data) {
      const m = g.maintenance[r.data.maintId];
      const where = AIRPORT_BY_CODE[m.at]?.city ?? m.at;
      pushMessage(g, {
        tone: 'info', cat: 'tech', title: `New marks booked: ${ac.reg} → ${q.reg}`,
        body: `${q.registry} issues the certificate; the marks go on at ${where}, ${fmtDateTime(m.start)}–${fmtDateTime(m.end)} UTC. ${usd(q.total)}, paid when the new marks go on.`,
        ref: { kind: 'maint', id: m.id },
      });
      return { ok: true, msg: `${q.reg} from ${fmtDay(m.end)}`, data: { maintId: m.id } };
    }
    err = r.ok ? '' : r.error;
    from = q.slot.end;
  }
  return { ok: false, error: err || 'No ground time fits' };
}

/** Calls off a booked re-registration while it is planned: its own night in the hangar is released; a check it rides
 *  on stays booked. Nothing is charged. */
export function cancelRereg(g: GameState, aircraftId: string): ActionResult {
  const m = reregOf(g, aircraftId);
  if (!m?.rereg) return { ok: false, error: 'No new marks booked' };
  if (m.status !== 'planned') return { ok: false, error: 'The marks are going on now' };
  const from = m.rereg.from;
  if (m.kind === 'paint') return cancelCheck(g, m.id);
  delete m.rereg;
  return { ok: true, msg: `It stays ${from}` };
}

/** The end of the night in the hangar: the costs posted, the new mark on, the old one kept in the history. */
export function endRereg(g: GameState, m: MaintenanceEvent): void {
  const ac = g.fleet[m.aircraftId];
  const job = m.rereg;
  if (!ac || !job) return;
  for (const l of job.lines) post(g, l.cat, -l.amount);
  const old = ac.reg;
  (ac.exRegs ??= []).push({ reg: old, until: g.now });
  ac.reg = job.to;
  pushMessage(g, {
    tone: 'good', cat: 'tech', title: `${old} is now ${job.to}`,
    body: `New certificate of registration, radio licence and Mode S code; marks painted at ${AIRPORT_BY_CODE[m.at]?.city ?? m.at}. ${usd(job.lines.reduce((t, l) => t + l.amount, 0))}.`,
    ref: { kind: 'aircraft', id: ac.id },
  });
}

/** The registry's format hint after the prefix ('T + 2 letters'). Pure. */
export function reregHint(g: GameState): string {
  return regFormat(g.company.regPrefix, regCountry(g)).hint;
}
