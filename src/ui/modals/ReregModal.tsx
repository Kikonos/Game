// v0.26 re-register an aircraft (player: "re-register an aircraft at a realistic price"): a new mark on the company's
// own register (prefix fixed, the registry's format), what it costs line by line, and the night in the hangar it
// takes. A booked one: its date, and call it off while it is still planned.

import { ArrowRight, FileBadge, Plane, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { COUNTRIES } from '../../data/countries';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { DAY, fmtDateTime, fmtDay, fmtTime } from '../../engine/core/time';
import type { Minute } from '../../engine/core/types';
import { bookRereg, cancelRereg, cleanRegInput, exRegLine, regCountry, reregBlocked, reregHint, reregOf, reregQuote } from '../../engine/ops';
import { Help } from '../components/Help';
import { Modal } from '../components/ui';
import { money } from '../format';
import { store, useGame } from '../store';

const city = (c: string) => AIRPORT_BY_CODE[c]?.city ?? c;
/** '4 Aug 2028 00:45–10:45' (the end's date only when it is another day). */
const span = (a: Minute, b: Minute) => `${fmtDateTime(a)}–${Math.floor(a / DAY) === Math.floor(b / DAY) ? fmtTime(b) : fmtDateTime(b)}`;

export function ReregModal({ aircraftId }: { aircraftId: string }) {
  const g = useGame();
  const ac = g.fleet[aircraftId];
  const close = () => store.closeModal();
  const prefix = g.company.regPrefix;
  const first = useMemo(() => (ac ? reregQuote(g, aircraftId, '').sequence.slice(prefix.length) : ''), [aircraftId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [regIn, setRegIn] = useState(first);
  const [after, setAfter] = useState<Minute | undefined>(undefined);
  if (!ac) return <Modal title="Re-register" onClose={close}><p className="muted">This aircraft has left the fleet.</p></Modal>;
  const booked = reregOf(g, aircraftId);
  if (booked?.rereg) {
    const j = booked.rereg;
    const total = j.lines.reduce((t, l) => t + l.amount, 0);
    const inCheck = booked.kind === 'A' || booked.kind === 'C';
    const callOff = () => store.openModal({
      kind: 'confirm', title: `Keep ${j.from}?`, confirm: 'Call off the new marks', danger: true, keep: 'Keep the booking',
      body: inCheck ? `The ${booked.kind}-check stays booked; ${j.to} is released. Nothing is charged.` : `The night in the hangar is released and ${j.to} goes back to the registry. Nothing is charged.`,
      onConfirm: () => store.act((gg) => cancelRereg(gg, aircraftId)),
    });
    return (
      <Modal title={`${j.from} → ${j.to}`} icon={<FileBadge className="accent" />} onClose={close} footer={
        <>
          <button className="btn" onClick={close}>Close</button>
          {booked.status === 'planned' && <button className="btn btn-danger" onClick={callOff}><Undo2 /> Call off</button>}
        </>
      }>
        <div className="col gap-12">
          <div className="rr-when small">{inCheck ? `During the ${booked.kind}-check at ${city(booked.at)}, done ${fmtDateTime(booked.end)} UTC` : `In the hangar at ${city(booked.at)}, ${span(booked.start, booked.end)} UTC`}{booked.status === 'inWork' ? ' · in work' : ''}</div>
          <Lines lines={j.lines} total={total} />
          <div className="small dim">Paid when the new marks go on.</div>
        </div>
      </Modal>
    );
  }
  const blocked = reregBlocked(g, aircraftId);
  const q = reregQuote(g, aircraftId, regIn, after);
  const book = () => {
    if (store.act((gg) => bookRereg(gg, aircraftId, regIn, after)).ok) close();
  };
  const regName = COUNTRIES[regCountry(g)]?.name ?? 'national';
  const formatBad = !!q.why && !q.reg && !blocked;
  const ex = exRegLine(ac);
  const when = q.check
    ? `During the ${q.check.kind}-check at ${city(q.check.at)}, ${fmtDay(q.check.start)}: no extra time out of service`
    : q.slot ? `${city(q.slot.shop)}, ${span(q.slot.start, q.slot.end)} UTC · out of service ${q.hours} h` : '';
  const next = q.check ? q.check.end : q.slot?.end;
  return (
    <Modal title={`Re-register ${ac.reg}`} icon={<FileBadge className="accent" />} onClose={close} footer={
      <>
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn btn-primary" onClick={book} disabled={!q.ok}><FileBadge /> Book for {money(q.total)}</button>
      </>
    }>
      <div className="col gap-12">
        {ex && <div className="small muted">{ac.reg} · {ex}</div>}
        {blocked ? <div className="small warn">{blocked}</div> : (
          <>
            <div className="field">
              <label htmlFor="rr-reg-in" className="row gap-4">New registration
                <Help title="Re-registering">
                  <p>The new mark stays on the {regName} register: same prefix, the registry’s format. Marks our aircraft wore before are not given out again.</p>
                  <p>{q.allowsPersonal ? `The next mark in sequence costs no extra; a mark of your choice adds the registry’s personalised-mark fee.` : `${q.registry} gives marks in sequence only.`}</p>
                  <p>The registry issues the new certificate first ({q.leadDays} days{ac.ownership.kind === 'dryLeaseIn' ? ', with the lessor’s consent' : ''}). Then the marks go on in one night in a hangar where the aircraft already is, or during a check booked by then. Everything that shows the aircraft follows the new mark; its history keeps the old one.</p>
                  <p className="dim">{q.src}. Other figures are estimates.</p>
                </Help>
              </label>
              <div className={`aq-reg-box ${formatBad ? 'bad' : ''}`}>
                <span className="aq-reg-prefix mono" aria-hidden>{prefix}</span>
                <input
                  id="rr-reg-in" className="input mono" value={regIn} inputMode="text" autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false}
                  disabled={!q.allowsPersonal} aria-label={`New registration after ${prefix}`} aria-invalid={formatBad}
                  onChange={(e) => { setRegIn(cleanRegInput(prefix, e.target.value, regCountry(g))); setAfter(undefined); }}
                />
              </div>
              <span className={`tiny ${formatBad ? 'bad' : 'dim'}`}>{formatBad ? q.why : q.personal ? `Personalised · ${reregHint(g)}` : 'Next in sequence'}</span>
            </div>
            {/* v0.26 review (REVIEW-ui 9): the change and the night in the hangar first, as pictures; the lines below. */}
            <Marks from={ac.reg} to={q.reg ?? `${prefix}${regIn}`} bad={formatBad} />
            {q.reg && (q.slot || q.check) ? (
              <div className="rr-when col gap-6 small">
                <DayStrip now={g.now} lead={g.now + q.leadDays * DAY} start={q.check ? q.check.start : q.slot!.start} end={q.check ? q.check.end : q.slot!.end} check={!!q.check} />
                <div className="row gap-8">
                  <span className="grow">{when}</span>
                  {after !== undefined && <button className="btn btn-ghost btn-sm" onClick={() => setAfter(undefined)}>First date</button>}
                  {next !== undefined && <button className="btn btn-sm" onClick={() => setAfter(next)}>Later</button>}
                </div>
              </div>
            ) : q.reg && q.why ? <div className="small warn">{q.why}</div> : null}
            <Lines lines={q.lines} total={q.total} />
            <div className="small dim">Paid when the new marks go on{after !== undefined ? '' : `; not before ${fmtDay(g.now + q.leadDays * DAY)}`}.</div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** The old mark struck through, an arrow, the new one: what changes on the aircraft. */
function Marks({ from, to, bad }: { from: string; to: string; bad: boolean }) {
  return (
    <div className="rr-marks row gap-8" aria-label={`${from} becomes ${to}`}>
      <Plane className="rr-plane" aria-hidden />
      <span className="rr-mark old mono">{from}</span>
      <ArrowRight className="rr-arrow" aria-hidden />
      <span className={`rr-mark new mono ${bad ? 'bad' : ''}`}>{to}</span>
    </div>
  );
}

const WD = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
/**
 * The days from today to the hangar night: the registry's wait hatched, the hangar block filled (a check in its own
 * colour), so when and how long it is out of service reads at a glance.
 */
function DayStrip({ now, lead, start, end, check }: { now: Minute; lead: Minute; start: Minute; end: Minute; check: boolean }) {
  const d0 = Math.floor(now / DAY) * DAY;
  const n = Math.min(21, Math.max(5, Math.ceil((end - d0) / DAY) + 1));
  const span = n * DAY;
  const pct = (t: Minute) => `${Math.max(0, Math.min(100, ((t - d0) / span) * 100))}%`;
  const w = (a: Minute, b: Minute) => `${Math.max(0.8, ((Math.min(b, d0 + span) - Math.max(a, d0)) / span) * 100)}%`;
  const step = n > 10 ? 2 : 1;
  return (
    <div className="rr-strip" role="img" aria-label={`Out of service ${fmtDateTime(start)} to ${fmtDateTime(end)}`}>
      <div className="rr-strip-bar">
        {lead > now && <span className="rr-wait" style={{ left: pct(now), width: w(now, lead) }} />}
        <span className={`rr-block ${check ? 'check' : ''}`} style={{ left: pct(start), width: w(start, end) }} />
        <span className="rr-now" style={{ left: pct(now) }} />
      </div>
      <div className="rr-strip-days tiny dim">
        {Array.from({ length: n }, (_, i) => <span key={i} style={{ width: `${100 / n}%` }}>{i % step ? '' : i === 0 ? 'Today' : `${WD[new Date(Date.UTC(2000, 0, 1) + (d0 + i * DAY) * 60_000).getUTCDay()]} ${fmtDay(d0 + i * DAY).split(' ')[0]}`}</span>)}
      </div>
    </div>
  );
}

function Lines({ lines, total }: { lines: { id: string; label: string; amount: number }[]; total: number }) {
  return (
    <div className="ls-lines">
      {lines.map((l) => <div key={l.id} className="row between small"><span className="muted">{l.label}</span><span className="num">{money(l.amount)}</span></div>)}
      <div className="row between small"><b>Total</b><b className="num">{money(total)}</b></div>
    </div>
  );
}
