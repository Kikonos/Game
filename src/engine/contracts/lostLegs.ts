// v0.27 a signed job's client legs are never silently gone (Chevron, v0.24.2: the alarm judge saw CVE871/874/879/896/899
// vanish while their contracts stayed signed). In play every leg flies, moves, is sub-chartered or is cancelled with
// the contract's penalty and an Inbox card (scripts/invariants.ts 'lost-leg' watches it). An older save that lost a
// future client leg anyway is repaired on load: the leg comes back on the job's aircraft when it is free for it,
// else it is flagged on the contract (k.lostLegs: a red mark on the job) and the Inbox says so once.

import { addFlight, flightsOf } from '../core/entities';
import { typeOf } from '../core/perf';
import { fmtDay, fmtTime } from '../core/time';
import { pushMessage } from '../core/messages';
import type { Contract, GameState, LegTemplate } from '../core/types';
import { planLegs } from './plan';
import { relinkPositioning } from './schedule';

/** Lead time a restored leg needs (crew, slots): closer legs are flagged, not put back. */
const RESTORE_LEAD = 12 * 60;

/** The contract's future client legs with no flight of the job (any status) under their flight number. Pure. */
export function lostLegsOf(g: GameState, k: Contract): LegTemplate[] {
  // A route contract's flights are the network's rotations (network/), not pattern legs.
  if ((k.status !== 'signed' && k.status !== 'active') || k.pattern.kind !== 'legs' || k.archetype === 'scheduled' || k.product?.kind === 'dry' || k.dry) return [];
  const nos = new Set<string>();
  for (const f of Object.values(g.flights)) if (f.contractId === k.id && f.kind !== 'positioning' && f.kind !== 'deadhead') nos.add(f.no);
  return k.pattern.legs.filter((t) => t.dep > g.now && !!t.flightNo && !nos.has(t.flightNo) && !(k.subLegs ?? []).includes(t.dep));
}

/** The flights restoring template t on aircraft acId, or null when the aircraft is not free for them. Pure. */
function restorePlan(g: GameState, k: Contract, acId: string, t: LegTemplate) {
  const ac = g.fleet[acId];
  if (!ac || ac.status === 'stored' || ac.status === 'leasedOut') return null;
  const prog = planLegs({ kind: 'legs', legs: [t] }, ac.typeId, !!k.requirements.noTechStops);
  if (!prog.ok || !prog.trips.length) return null;
  const legs = prog.trips.flatMap((x) => x.legs).filter((l) => l.kind !== 'positioning');
  if (!legs.length || legs[0].std < g.now + RESTORE_LEAD) return null;
  const turn = typeOf(ac.typeId).turnMin;
  const a = legs[0].std - turn;
  const b = legs[legs.length - 1].sta + turn;
  if (flightsOf(g, acId).some((f) => f.status !== 'cancelled' && f.status !== 'done' && f.kind !== 'positioning' && f.std < b && f.sta > a)) return null;
  if (Object.values(g.maintenance).some((m) => m.aircraftId === acId && (m.status === 'planned' || m.status === 'inWork') && m.start < b && m.end > a)) return null;
  return legs;
}

/**
 * On load (and daily for jobs already flagged): restores the client legs an older save lost, or flags them on the
 * contract (k.lostLegs). Idempotent; an Inbox card only when a leg comes back or is newly flagged.
 */
export function repairLostLegs(g: GameState, only?: Contract[]): void {
  for (const k of only ?? Object.values(g.contracts)) {
    const lost = lostLegsOf(g, k);
    const had = k.lostLegs ?? [];
    if (!lost.length) {
      if (k.lostLegs) delete k.lostLegs;
      continue;
    }
    const back: LegTemplate[] = [];
    const flagged: LegTemplate[] = [];
    for (const t of lost) {
      const acId = k.aircraftIds.find((id) => restorePlan(g, k, id, t));
      const legs = acId ? restorePlan(g, k, acId, t) : null;
      if (!acId || !legs) {
        flagged.push(t);
        continue;
      }
      for (const l of legs) addFlight(g, { no: t.flightNo, aircraftId: acId, contractId: k.id, kind: l.kind, from: l.from, to: l.to, std: l.std, sta: l.sta, pax: l.pax });
      relinkPositioning(g, acId);
      back.push(t);
    }
    if (flagged.length) k.lostLegs = flagged.map((t) => ({ ...t }));
    else delete k.lostLegs;
    const fresh = flagged.filter((t) => !had.some((y) => y.flightNo === t.flightNo));
    if (!back.length && !fresh.length) continue;
    const line = (ts: LegTemplate[]) => ts.map((t) => `${t.flightNo} ${t.from}–${t.to} ${fmtDay(t.dep)} ${fmtTime(t.dep)}`).join(', ');
    pushMessage(g, {
      tone: fresh.length ? 'bad' : 'info', cat: 'ops',
      title: fresh.length ? `${k.title}: ${fresh.length === 1 ? `${fresh[0].flightNo} has no aircraft` : `${fresh.length} legs have no aircraft`}` : `${k.title}: ${back.length === 1 ? `${back[0].flightNo} back on the plan` : `${back.length} legs back on the plan`}`,
      body: [back.length ? `Back on the plan: ${line(back)}.` : '', fresh.length ? `Missing from the plan and no aircraft free for ${line(fresh)}. Free the job's aircraft and it goes back on, or cancel the job in Contracts.` : ''].filter(Boolean).join(' '),
      ref: { kind: 'contract', id: k.id },
    });
  }
}
