// v0.27.3 the player ("I keep getting crew alarms for this Jetstar contract", save "Chevron", Dec 2028): a base signed
// long ahead made its deployment start at the aircraft's leg home at the end of the lease (crew/duties.ts
// chainDeployment), 3 Jul 2029 for a lease from 30 Nov 2028. None of the programme's duties could join a tour: each flew
// as a trip from Lisbon, so crews ran short of rest at Melbourne, flights were sub-chartered and crew worked days off.
// What the save ties to that error is given back (the ledger's 'refund' line, with the reliability and the client's
// relation the hand-overs cost), for every loss from the contract's start until its deployment starts (now its first
// duty with work). It runs on load and each midnight, so losses still to come before the tours begin are covered too.
// The amounts are the messages' own (the rounded figure in the text, as in crew/planRefund.ts).
// v0.27.4 the player ("Yes refund"): also the ramp-up after the repair. The first crews were rushed out to a base set up
// late, and worked days off (or the flights were sub-chartered or cancelled) until the first crew change. Those come
// back too, for flights of the job until that change (rampEnd).

import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { DAY, fmtDay } from '../core/time';
import type { Contract, Deployment, GameState, Message, Minute } from '../core/types';
import { bumpReliable } from '../ops/util';
import { bumpClient } from '../contracts/relations';

export interface DepLoss {
  msgId: string;
  t: Minute;
  kind: 'subcharter' | 'dayOff' | 'cancel';
  no: string;
  money: number;
  contractId: string;
}

/** '$68K' / '$1.2M' / '$895' → dollars. */
function usdOf(n: string, unit: string | undefined): number {
  const v = Number(n.replace(/,/g, ''));
  return Number.isFinite(v) ? Math.round(v * (unit === 'M' ? 1e6 : unit === 'K' ? 1e3 : 1)) : 0;
}

/**
 * Deployments that start after their contract's programme began: a base contract whose own flights with passengers
 * flew (or fly) between its start and the deployment's start. Pure.
 */
export function lateDeployments(g: GameState): { dep: Deployment; c: Contract; nos: Set<string> }[] {
  const out: { dep: Deployment; c: Contract; nos: Set<string> }[] = [];
  for (const dep of Object.values(g.deployments)) {
    const c = g.contracts[dep.contractId];
    if (!c || c.pattern.kind !== 'base' || dep.start <= c.start + DAY) continue;
    // (Another deployment of the job covering the flight, e.g. its aircraft before a swap, is not this error.)
    const nos = flightNos(g, dep, c, dep.start);
    if (nos.size) out.push({ dep, c, nos });
  }
  return out;
}

/**
 * v0.27.4 the end of a late base's ramp-up: its first crew change (the earliest end of a tour that began within two days
 * of the base's start), at most six weeks on. Without such a tour, the base's start. Pure.
 */
export function rampEnd(g: GameState, dep: Deployment): Minute {
  if (rampKept(dep)) return dep.rampEnd!;
  let end: Minute | null = null;
  for (const id of dep.pairingIds) {
    const p = g.pairings[id];
    if (!p?.tour || p.status === 'broken' || p.tour.from > dep.start + 2 * DAY || p.tour.to <= dep.start) continue;
    if (end === null || p.tour.to < end) end = p.tour.to;
  }
  return end === null ? dep.start : Math.min(end, dep.start + 42 * DAY);
}

/** The kept ramp-up end still belongs to the base's start (a roster run that moves the start makes it stale). Pure. */
const rampKept = (dep: Deployment): boolean => dep.rampEnd !== undefined && dep.rampEnd > dep.start && dep.rampEnd <= dep.start + 42 * DAY;

/** The job's flight numbers flown from its start until `until` on this base's aircraft (or sub-chartered). Pure. */
function flightNos(g: GameState, dep: Deployment, c: Contract, until: Minute): Set<string> {
  const others = Object.values(g.deployments).filter((x) => x.id !== dep.id && x.contractId === c.id);
  const nos = new Set<string>();
  for (const f of Object.values(g.flights)) {
    if (f.contractId !== c.id || f.std < c.start || f.std >= until || f.kind === 'positioning' || f.kind === 'ferry') continue;
    if (f.aircraftId !== dep.aircraftId && !f.operatedBy) continue;
    if (others.some((x) => x.start <= f.std && x.end > f.std)) continue;
    nos.add(f.no);
  }
  return nos;
}

/** The late bases and those once found late (kept by rampEnd: their early flights may be pruned since). Pure. */
function rampBases(g: GameState): { dep: Deployment; c: Contract; nos: Set<string> }[] {
  const out = lateDeployments(g);
  for (const dep of Object.values(g.deployments)) {
    const c = g.contracts[dep.contractId];
    if (dep.rampEnd !== undefined && c && !out.some((x) => x.dep.id === dep.id)) out.push({ dep, c, nos: new Set() });
  }
  return out;
}

const SUB = /^(\S+) sub-chartered$/;
const DAY_OFF = /works the day off on .* for (\S+) \(\+\$([\d.,]+)([KM])?\)$/;

/** The losses the save ties to late deployments, less those already paid back. Pure. */
export function depLosses(g: GameState, paid: ReadonlySet<string> = new Set()): DepLoss[] {
  const items: DepLoss[] = [];
  const late = rampBases(g).map((x) => {
    const until = Math.max(x.dep.start, rampEnd(g, x.dep));
    const nos = new Set([...x.nos, ...(until > x.dep.start ? flightNos(g, x.dep, x.c, until) : []), ...(x.dep.rampNos ?? [])]);
    return { ...x, until, nos };
  });
  if (!late.length) return items;
  for (const m of g.messages as Message[]) {
    if (paid.has(m.id)) continue;
    for (const { dep, c, nos, until } of late) {
      if (m.t < c.start - 3 * DAY || m.t >= until) continue;
      // v0.27.4 the ramp-up's losses in one payment at its end, not a refund line every few days.
      if (m.t >= dep.start && g.now < until) continue;
      const sub = SUB.exec(m.title);
      if (sub && m.cat === 'crew' && nos.has(sub[1]) && m.body.startsWith(`${c.title}:`)) {
        const x = / for \$([\d.,]+)([KM])?;/.exec(m.body);
        const money = x ? usdOf(x[1], x[2]) : 0;
        if (money > 0) items.push({ msgId: m.id, t: m.t, kind: 'subcharter', no: sub[1], money, contractId: c.id });
        break;
      }
      const off = DAY_OFF.exec(m.title);
      if (off && nos.has(off[1])) {
        const money = usdOf(off[2], off[3]);
        if (money > 0) items.push({ msgId: m.id, t: m.t, kind: 'dayOff', no: off[1], money, contractId: c.id });
        break;
      }
      if (/cancelled/.test(m.title) && /^Waiting for crew:/.test(m.body) && m.problem?.kind === 'penalty' && m.problem.ref.kind === 'contract' && m.problem.ref.id === c.id) {
        const x = /Compensation \$([\d.,]+)([KM])?/.exec(m.body);
        const money = m.hurt?.money || (x ? usdOf(x[1], x[2]) : 0);
        if (money > 0) items.push({ msgId: m.id, t: m.t, kind: 'cancel', no: /^(\S+)/.exec(m.title)?.[1] ?? '', money, contractId: c.id });
        break;
      }
    }
  }
  return items.sort((a, b) => a.t - b.t || (a.msgId < b.msgId ? -1 : 1));
}

const usd = (v: number): string => (v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`);

/** Pays back what depLosses finds (once per message), with one Inbox line per payment. */
export function refundLateDeployments(g: GameState): number {
  // (The record only once something is paid: made on every load or midnight, a game saved and loaded wrote its stats
  // in another order than one played on, and the two no longer read the same.)
  // v0.27.4 the ramp-up's end is kept on the base once its first tours are known (finished tours are pruned later).
  for (const { dep, c } of rampBases(g)) {
    if (dep.rampEnd !== undefined && !rampKept(dep)) {
      delete dep.rampEnd;
      delete dep.rampNos;
    }
    if (dep.rampEnd === undefined && rampEnd(g, dep) > dep.start) dep.rampEnd = rampEnd(g, dep);
    if (dep.rampEnd === undefined || g.now > dep.rampEnd + DAY) continue;
    const nos = new Set([...(dep.rampNos ?? []), ...flightNos(g, dep, c, dep.rampEnd)]);
    if (nos.size !== (dep.rampNos?.length ?? 0)) dep.rampNos = [...nos].sort();
  }
  const items = depLosses(g, new Set(g.stats.depRefund?.paid ?? []));
  if (!items.length) return 0;
  const st = (g.stats.depRefund ??= { paid: [], money: 0 });
  const money = items.reduce((s, i) => s + i.money, 0);
  post(g, 'refund', money);
  st.paid.push(...items.map((i) => i.msgId));
  st.money += money;
  // The hand-overs given back: reliability, the week's cap and the client's relation, as when they were taken.
  const times = new Set(items.filter((i) => i.kind !== 'dayOff').map((i) => i.t));
  const clients = new Set(items.map((i) => g.contracts[i.contractId]?.clientId).filter((x): x is string => !!x));
  let reliability = 0;
  for (const [t, id, v] of g.stats.subCap ?? []) if (times.has(t) && clients.has(id)) reliability -= v;
  reliability = Math.round(reliability * 10) / 10;
  if (reliability > 0) {
    bumpReliable(g, reliability);
    g.stats.subCap = (g.stats.subCap ?? []).filter(([t, id]) => !(times.has(t) && clients.has(id)));
    if (g.stats.subHit !== undefined) g.stats.subHit = Math.round((g.stats.subHit + reliability) * 10) / 10;
  }
  for (const id of clients) {
    let d = 0;
    for (const [t, v, why] of g.clients[id]?.log ?? []) if (times.has(t) && v < 0 && /^(Handed flights to |Cancelled )/.test(why)) d -= v;
    if (d > 0) bumpClient(g, id, Math.round(d * 100) / 100, 'Refund: crew planning error');
  }
  const sum = (k: DepLoss['kind']) => items.filter((i) => i.kind === k).reduce((s, i) => s + i.money, 0);
  const parts = [sum('subcharter') ? `sub-charters ${usd(sum('subcharter'))}` : '', sum('dayOff') ? `days off worked ${usd(sum('dayOff'))}` : '', sum('cancel') ? `compensation ${usd(sum('cancel'))}` : ''].filter(Boolean).join(', ');
  const k = g.contracts[items[0].contractId];
  const client = k ? g.clients[k.clientId]?.name : undefined;
  const dep = Object.values(g.deployments).find((d) => d.contractId === items[0].contractId);
  // v0.27.4 losses only from the ramp-up (after the base's repaired start): said as such.
  const ramp = !!dep && items.every((i) => i.t >= dep.start - DAY);
  pushMessage(g, {
    tone: 'good', cat: 'finance', cue: null,
    title: `Refund: crew planning error, ${client ?? 'base contract'} (${usd(money)})`,
    body: ramp
      ? `The game set up the crew base for ${k?.title ?? 'this contract'} late, so its first crews were rushed out and worked extra until their first crew change on ${fmtDay(rampEnd(g, dep!))}. Given back: ${parts}${reliability > 0 ? `, reliability +${reliability.toFixed(1)}` : ''}.`
      : `The game was wrong: the crew base for ${k?.title ?? 'this contract'} was set to start at the end of the contract, so its flights were crewed from home from ${fmtDay(items[0].t)}. Given back: ${parts}${reliability > 0 ? `, reliability +${reliability.toFixed(1)}` : ''}. Fixed in this version.`,
  });
  return money;
}
