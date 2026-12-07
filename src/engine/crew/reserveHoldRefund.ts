// v0.28.1 the player ("CS-TEC won't leave on its ferry flight to JNB, why?", save "Chevron", 17 Sep 2029): the gate's
// check that a duty's crew are at the departure airport (ops/flights.ts absentCrew) read every seat of the pairing,
// the far base's reserve purser too. She stands by at home in Lisbon until called, as she should, so CVE1396
// Douala–Johannesburg was held "Waiting for crew" from 14 Sep, 22 tries, and the base's first legs for South African
// Airways were sub-chartered ($76K). absentCrew now skips crew who stand by (standsBy, as the roster's check does).
//
// Once, on loading an older save, for each aircraft held like that: what the save ties to the hold is given back (the
// ledger's 'refund' line), the sub-charters and compensation of its jobs' flights since it reached the airport it was
// held at ("Waiting for crew: the aircraft can't make these on time"), with the reliability and the client's relation
// they cost. The leg itself leaves at the next departure check (the gate no longer holds it). The amounts are the
// messages' own (their exact figure when kept, else the rounded one in the text).

import { post } from '../core/ledger';
import { pushMessage } from '../core/messages';
import { fmtDay } from '../core/time';
import type { Aircraft, Flight, GameState, Message, Minute } from '../core/types';
import { bumpReliable } from '../ops/util';
import { bumpClient } from '../contracts/relations';
import { standsBy } from './timeline';

export interface ReserveHold {
  f: Flight;
  ac: Aircraft;
  /** Held since: the aircraft's arrival at the airport (an empty leg), or the first hold (a flight with passengers). */
  since: Minute;
  /** The crew standing by whom the old check read as absent. */
  reserves: string[];
}

export interface HoldLoss {
  msgId: string;
  t: Minute;
  kind: 'subcharter' | 'cancel';
  no: string;
  money: number;
  clientId: string;
}

/** Legs held for crew only because a standing-by crew member was not at the departure airport. Pure. */
export function reserveHolds(g: GameState): ReserveHold[] {
  const out: ReserveHold[] = [];
  for (const f of Object.values(g.flights)) {
    if (f.status !== 'scheduled' || !f.crewHeld || !f.aircraftId || !f.dutyId) continue;
    const d = g.duties[f.dutyId];
    const p = d && d.flightIds[0] === f.id ? g.pairings[d.pairingId] : undefined;
    const ac = g.fleet[f.aircraftId];
    if (!p || !ac || ac.at !== f.from) continue;
    const away = p.slots.filter((s) => s.crewId && g.crew[s.crewId] && g.crew[s.crewId].loc !== f.from).map((s) => s.crewId!);
    if (!away.length || !away.every((id) => standsBy(g, p, d, id))) continue;
    // An empty leg: since the aircraft reached the airport (a leg held over a day is planned again, a new leg with a new
    // hold). A flight with passengers: since its first hold.
    let since = f.heldAt ?? g.now;
    if (f.kind === 'positioning' || f.kind === 'ferry') {
      let last = -Infinity;
      for (const x of Object.values(g.flights)) if (x.aircraftId === ac.id && x.status === 'done' && x.to === f.from) last = Math.max(last, x.ata ?? x.sta);
      if (last > -Infinity && last < since) since = last;
    }
    out.push({ f, ac, since, reserves: away });
  }
  return out.sort((a, b) => a.since - b.since || (a.f.id < b.f.id ? -1 : 1));
}

/** '$27K' / '$1.2M' / '$895' → dollars. */
function usdOf(n: string, unit: string | undefined): number {
  const v = Number(n.replace(/,/g, ''));
  return Number.isFinite(v) ? Math.round(v * (unit === 'M' ? 1e6 : unit === 'K' ? 1e3 : 1)) : 0;
}

/** The jobs an aircraft serves (live or signed), by contract id. */
function jobsOf(g: GameState, ac: Aircraft): Set<string> {
  const out = new Set<string>();
  for (const k of Object.values(g.contracts)) if (k.aircraftIds.includes(ac.id) && (k.status === 'active' || k.status === 'signed')) out.add(k.id);
  return out;
}

/** The hand-overs and cancellations the save ties to the holds, less those already paid back. Pure. */
export function holdLosses(g: GameState, holds: ReserveHold[], paid: ReadonlySet<string> = new Set()): HoldLoss[] {
  const items: HoldLoss[] = [];
  for (const h of holds) {
    const jobs = jobsOf(g, h.ac);
    for (const m of g.messages as Message[]) {
      if (paid.has(m.id) || m.t < h.since || m.cat !== 'crew' || !/^Waiting for crew/.test(m.body)) continue;
      const kid = m.problem?.kind === 'penalty' && m.problem.ref.kind === 'contract' ? m.problem.ref.id : undefined;
      const k = kid && jobs.has(kid) ? g.contracts[kid] : undefined;
      if (!k || items.some((i) => i.msgId === m.id)) continue;
      const no = /^(\S+)/.exec(m.title)?.[1] ?? '';
      if (/sub-chartered/.test(m.title)) {
        const x = /\(\$([\d.,]+)([KM])?\)/.exec(m.body);
        const money = m.hurt?.money || (x ? usdOf(x[1], x[2]) : 0);
        if (money > 0) items.push({ msgId: m.id, t: m.t, kind: 'subcharter', no, money, clientId: k.clientId });
      } else if (/cancelled/.test(m.title)) {
        const x = /Compensation \$([\d.,]+)([KM])?/.exec(m.body);
        const money = m.hurt?.money || (x ? usdOf(x[1], x[2]) : 0);
        if (money > 0) items.push({ msgId: m.id, t: m.t, kind: 'cancel', no, money, clientId: k.clientId });
      }
    }
  }
  return items.sort((a, b) => a.t - b.t || (a.msgId < b.msgId ? -1 : 1));
}

const usd = (v: number): string => (v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${Math.round(v)}`);

/** Once on load: pays back what holdLosses finds, with one Inbox line per aircraft. Returns the money. */
export function refundReserveHolds(g: GameState): number {
  if (g.stats.reserveHold) return 0;
  const holds = reserveHolds(g);
  const st = (g.stats.reserveHold = { paid: [] as string[], money: 0 });
  if (!holds.length) return 0;
  let total = 0;
  for (const h of holds) {
    const items = holdLosses(g, [h], new Set(st.paid));
    const money = items.reduce((s, i) => s + i.money, 0);
    if (money > 0) post(g, 'refund', money);
    st.paid.push(...items.map((i) => i.msgId));
    st.money += money;
    total += money;
    // The hand-overs given back: reliability, the week's cap and the client's relation, as when they were taken.
    const times = new Set(items.map((i) => i.t));
    const clients = new Set(items.map((i) => i.clientId));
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
      if (d > 0) bumpClient(g, id, Math.round(d * 100) / 100, 'Refund: crew check error');
    }
    const name = (id: string) => g.crew[id] ? `${g.crew[id].first} ${g.crew[id].last}` : 'a reserve';
    const sum = (k: HoldLoss['kind']) => items.filter((i) => i.kind === k).reduce((s, i) => s + i.money, 0);
    const parts = [sum('subcharter') ? `sub-charters ${usd(sum('subcharter'))}` : '', sum('cancel') ? `compensation ${usd(sum('cancel'))}` : ''].filter(Boolean).join(', ');
    const client = items[0] ? g.clients[items[0].clientId]?.name : undefined;
    pushMessage(g, {
      tone: 'good', cat: 'finance', cue: null,
      title: `Fixed: ${h.ac.reg} ${h.f.no} ${h.f.from}–${h.f.to} leaves${money > 0 ? ` (${usd(money)} back)` : ''}`,
      body: `The game held ${h.f.no} at ${h.f.from} from ${fmtDay(h.since)}, waiting for ${h.reserves.map(name).join(' and ')} on standby, who ${h.reserves.length > 1 ? 'do' : 'does'} not fly it. ` +
        `It leaves now.${money > 0 ? ` Given back${client ? ` for ${client}` : ''}: ${parts}${reliability > 0 ? `, reliability +${reliability.toFixed(1)}` : ''}.` : ''}`,
      ref: { kind: 'aircraft', id: h.ac.id },
    });
  }
  return total;
}
