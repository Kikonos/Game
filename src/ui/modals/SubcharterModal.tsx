// Sub-charter (B5 + integration): hand a rotation, some days of a base programme or the rest of a charter to a
// rival operator at their price. The client is still billed. v0.7.2 F3: the client notices: each leg handed over
// costs reliability, more when it becomes a habit (subcharterHit, shown as a 'Hurts' chip). Compared with cancelling.
// v0.12 the player calls it a sub-lease: the dialog is titled so and opens on given trips (the offer dialog's clashing
// trips, a trip move, the flight sheet), coming back to the offer afterwards with its feasibility worked out again.

import { Handshake } from 'lucide-react';
import { useMemo, useState } from 'react';
import { flightsRev } from '../../engine/core/entities';
import { DAY, fmtDateTime, fmtDay, fmtTime } from '../../engine/core/time';
import { Modal, Toggle } from '../components/ui';
import { Term } from '../components/Term';
import { money } from '../format';
import { KV } from '../screens/common';
import { STYLE_NAME } from '../../engine/contracts';
import { hurtTone } from './crewControlLogic';
import { type ModalSpec, store, useGame } from '../store';
import type { Flight } from '../../engine/core/types';
import { rotationOf, SUB_LEAD, subcharter, subcharterable, subcharterQuotes, type SubcharterQuote } from '../../engine/ops';
import { lockOf } from '../../engine/scenario';
import { LockNote } from '../components/Locked';
import { freeUpVerdict } from '../../engine/contracts/freeUp';

/** Legs grouped by UTC day of departure. */
function legsByDay(legs: Flight[]): { day: number; legs: Flight[] }[] {
  const m = new Map<number, Flight[]>();
  for (const f of legs) {
    const d = Math.floor((f.std + f.delay) / DAY);
    m.set(d, [...(m.get(d) ?? []), f]);
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([day, l]) => ({ day, legs: l }));
}

/**
 * v0.27.2 the player (bmx87mbgslacs): "The pick days option to sublease is not showing the later days which
 * coincidently is the ones I want to sublease" (the list stopped at 14 days; Jeddah had 28 left). Every day, by week
 * (Monday first), so a whole week is one switch. Pure.
 */
export function daysByWeek<T extends { day: number }>(days: T[]): { week: number; days: T[] }[] {
  const out: { week: number; days: T[] }[] = [];
  for (const d of days) {
    // Day 0 (the game's EPOCH, 1 Jan 2000) was a Saturday: Monday is 2 days on.
    const week = d.day - ((d.day + 5) % 7);
    const last = out[out.length - 1];
    if (last && last.week === week) last.days.push(d);
    else out.push({ week, days: [d] });
  }
  return out;
}

/** v0.8 quality 0–1 as three dots (a Prestige operator embarrasses us least with the client). */
export function Quality({ q }: { q: number }) {
  const n = q >= 0.8 ? 3 : q >= 0.55 ? 2 : 1;
  return <span className="v8-dots" aria-label={`Quality ${n} of 3`}>{[1, 2, 3].map((i) => <span key={i} className={i <= n ? 'on' : ''} />)}</span>;
}

/** v0.8 up to three rivals' quotes (cheapest available first); a busy rival shows when it is free. */
function Quotes({ quotes, pick, onPick }: { quotes: SubcharterQuote[]; pick: string | null; onPick: (id: string) => void }) {
  return (
    <div className="col gap-8 v8-quotes">
      {quotes.map((q) => (
        <button key={q.rivalId} className={`v8-quote ${pick === q.rivalId ? 'on' : ''}`} disabled={!q.available} onClick={() => onPick(q.rivalId)} aria-pressed={pick === q.rivalId}>
          <span className="col grow" style={{ minWidth: 0 }}>
            <span className="row gap-8"><b className="ellipsis">{q.rivalName}</b><Quality q={q.quality} /></span>
            <span className="small muted ellipsis">{q.available ? (q.hit.text ? `${STYLE_NAME[q.style]} · ${q.hit.text}` : STYLE_NAME[q.style]) : q.why ?? 'No aircraft free'}</span>
          </span>
          <b className="num nowrap">{q.available ? money(q.cost) : '—'}</b>
        </button>
      ))}
    </div>
  );
}

/** The one line the sub-lease buttons and this dialog lead with (the player's word, the trade's in brackets). */
export const SUBLEASE_LINE = 'Another operator flies it for us; the client still pays us.';

export function SubcharterModal({ contractId, flightId, rivalId, flightIds, back }: { contractId: string; flightId?: string; rivalId?: string; flightIds?: string[]; back?: ModalSpec }) {
  const g = useGame();
  const c = g.contracts[contractId];
  const rev = flightsRev(g);
  const all = useMemo(() => subcharterable(g, contractId), [g, contractId, rev, g.now]); // eslint-disable-line react-hooks/exhaustive-deps
  const base = c?.pattern.kind === 'base';
  const days = useMemo(() => legsByDay(all).filter((d) => d.legs.some((x) => x.kind === 'revenue' || x.kind === 'techstop')), [all]);
  const f = flightId ? g.flights[flightId] : undefined;
  const rot = useMemo(() => (f && f.status === 'scheduled' ? rotationOf(g, f.id) : []), [g, f, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  // v0.12 the given trips' legs that can still be handed over (6 h or more before departure).
  const trips = useMemo(() => (flightIds ? all.filter((x) => flightIds.includes(x.id)) : []), [all, flightIds]);
  const [picked, setPicked] = useState<Set<number>>(() => new Set(flightIds || rot.length || !base ? [] : days.slice(0, 1).map((d) => d.day)));
  const [mode, setMode] = useState<'trip' | 'rotation' | 'days' | 'rest'>(flightIds ? 'trip' : rot.length ? 'rotation' : base ? 'days' : 'rest');
  const [pickRival, setPickRival] = useState<string | null>(rivalId ?? null);
  const close = () => (back ? store.openModal(back) : store.closeModal());
  if (!c) return null;
  const legs = mode === 'trip' ? trips : mode === 'rotation' ? rot : mode === 'rest' ? all : days.filter((d) => picked.has(d.day)).flatMap((d) => d.legs);
  const nTrips = flightIds ? new Set(trips.map((x) => Math.floor(x.std / DAY))).size : 0;
  const quotes = legs.length ? subcharterQuotes(g, legs.map((x) => x.id)) : [];
  // The chosen rival while it can fly them, else the cheapest available.
  const q = quotes.find((x) => x.rivalId === pickRival && x.available) ?? quotes.find((x) => x.available) ?? null;
  // v0.20.1 (bmwbb036sdk6l) opened from an offer to make room for it: say before paying when this alone won't.
  const offerId = back?.kind === 'offer' ? back.offerId : null;
  const acId = legs[0]?.aircraftId ?? null;
  const legKey = legs.map((x) => x.id).join(',');
  const fit = useMemo(() => (offerId && acId && g.offers[offerId] && legs.length ? freeUpVerdict(g, offerId, acId, legs.map((x) => x.id)) : null), [g, offerId, acId, legKey, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = () => {
    if (!q) return;
    const r = store.act((gg) => subcharter(gg, q.flightIds, q.cost, q.rivalId));
    if (r.ok) close();
  };
  const toggle = (ds: number[], on: boolean) => {
    const s = new Set(picked);
    for (const d of ds) {
      if (on) s.add(d);
      else s.delete(d);
    }
    setPicked(s);
  };
  return (
    <Modal className="sl-modal" title={`Sub-lease: ${c.title}`} icon={<Handshake className="accent" />} onClose={close} footer={
      <>
        <button className="btn" onClick={close}>Keep flying it</button>
        <button className="btn btn-primary" onClick={go} disabled={!q || !q.revenueLegs || !!lockOf(g, 'subcharter')}><Handshake /> Sub-lease for {q ? money(q.cost) : '—'}</button>
      </>
    }>
      <div className="col gap-12">
        <LockNote why={lockOf(g, 'subcharter')} />
        {/* v0.22 how a sub-charter works: the glossary word, with this job's note (no paragraph under it). */}
        <p className="sl-line"><b>{SUBLEASE_LINE}</b> <span className="muted">(a <Term id="subcharter" extra={`The rival flies with its own aircraft and crew. ${g.clients[c.clientId]?.name ?? 'The client'} is billed by us as usual; we pay the rival. Empty positioning legs in the selection are dropped.`}>sub-charter</Term>)</span></p>
        <div className="row gap-8 wrap">
          {flightIds && <button className={`chip ${mode === 'trip' ? 'active' : ''}`} onClick={() => setMode('trip')}>{nTrips > 1 ? `These trips (${trips.length} legs)` : `This trip (${trips.length} leg${trips.length === 1 ? '' : 's'})`}</button>}
          {rot.length > 0 && !flightIds && <button className={`chip ${mode === 'rotation' ? 'active' : ''}`} onClick={() => setMode('rotation')}>This rotation ({rot.length} leg{rot.length > 1 ? 's' : ''})</button>}
          {base && <button className={`chip ${mode === 'days' ? 'active' : ''}`} onClick={() => setMode('days')}>Pick days</button>}
          <button className={`chip ${mode === 'rest' ? 'active' : ''}`} onClick={() => setMode('rest')}>Everything still to fly ({all.length})</button>
        </div>
        {mode === 'trip' && (trips.length ? (
          <div className="col gap-4 sl-legs">
            {legsByDay(trips).map((d) => (
              <div key={d.day} className="small">
                <b>{fmtDay(d.day * DAY)}</b> <span className="mono">{[d.legs[0].from, ...d.legs.map((x) => x.to)].join('–')}</span>{' '}
                <span className="muted">{fmtTime(d.legs[0].std)} UTC · {d.legs.map((x) => x.no).filter((n, i, a) => a.indexOf(n) === i).join(' · ')}{d.legs.some((x) => x.kind === 'positioning') ? ' · empty legs dropped' : ''}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="small warn">These legs can no longer be handed over: another operator needs at least {SUB_LEAD / 60} h before departure.</div>
        ))}
        {mode === 'rotation' && f && (
          <div className="small muted">{rot.map((x) => `${x.no} ${x.from}–${x.to}`).join(' · ')} · from {fmtDateTime(rot[0]?.std ?? f.std)} UTC</div>
        )}
        {mode === 'days' && (
          <div className="col sc-subdays">
            {!days.length && <div className="small muted">No legs left that can still be handed over (at least 6 h before departure).</div>}
            {daysByWeek(days).map((w) => {
              const ids = w.days.map((d) => d.day);
              const on = ids.filter((d) => picked.has(d)).length;
              return (
                <div key={w.week} className="col sc-subweek">
                  <div className="set-row sc-policy sc-weekhead">
                    <div><b>Week of {fmtDay(w.week * DAY)}</b><div className="small muted">{on ? `${on} of ${ids.length} days` : `${ids.length} day${ids.length > 1 ? 's' : ''}`}</div></div>
                    <Toggle on={on === ids.length} onChange={(v) => toggle(ids, v)} label={`Week of ${fmtDay(w.week * DAY)}`} />
                  </div>
                  {w.days.map((d) => (
                    <div key={d.day} className="set-row sc-policy">
                      <div><b>{fmtDay(d.day * DAY)}</b><div className="small muted">{d.legs.length} leg{d.legs.length > 1 ? 's' : ''} · {d.legs.map((x) => x.to).filter((x, i, a) => a.indexOf(x) === i).slice(0, 4).join(', ')}</div></div>
                      <Toggle on={picked.has(d.day)} onChange={(v) => toggle([d.day], v)} label={fmtDay(d.day * DAY)} />
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
        {fit && !fit.fits && <div className="small warn sl-nofit">This alone won't make room for {g.offers[offerId!]?.title ?? 'the new job'}: {fit.still}.</div>}
        {fit?.fits && <div className="small good sl-fit">This makes room for {g.offers[offerId!]?.title ?? 'the new job'} on {g.fleet[acId!]?.reg ?? 'the aircraft'}.</div>}
        {quotes.length > 0 && q && q.revenueLegs > 0 && <Quotes quotes={quotes} pick={q.rivalId} onPick={setPickRival} />}
        {legs.length > 0 && quotes.length > 0 && !q && <div className="small warn">No rival has an aircraft free for these legs.</div>}
        {q && q.revenueLegs > 0 ? (
          <KV rows={[
            ['Legs', `${q.revenueLegs} revenue leg${q.revenueLegs > 1 ? 's' : ''} · ${q.bh.toFixed(1)} BH`],
            ['Still billed to the client', money(q.revenue)],
            ['Their price', money(q.cost)],
            // v0.27.2 our own scheduled flights carry no hit (subHit): say so instead of an empty 'Hurts:'.
            ['The client notices', q.hit.text ? <span className={`chip sc-chip ${hurtTone(`Hurts: ${q.hit.text}`) ?? 'warn'}`}>Hurts: {q.hit.text}</span> : <span className="chip sc-chip good">No hit: our own flights</span>],
            ['Cancelling instead', q.cancel ? `${money(q.cancel)} compensation, reliability falls` : 'no compensation, reliability falls'],
          ]} />
        ) : (
          <div className="small muted">Choose legs to hand over.</div>
        )}
      </div>
    </Modal>
  );
}
