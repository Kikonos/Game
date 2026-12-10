// v0.26 the route edit sheet (player: "an edit screen with all the possible changes I could make consolidated ...
// a compact forecast with visuals about profits, loss, and how I can optimize it. And then a confirm changes
// button"). Left: every change a live route allows, grouped. Right: the next 12 months now and after the draft (paired
// bars, a load gauge, fare, block hours, aircraft time), the one-off cost of the change and a few one-tap hints. Nothing
// changes until Confirm (engine/network/edit.ts: the draft, the dry-run quote, the forecast and the confirm).

import '../../../styles/acmi/v026edit.css';
import {
  AlertTriangle, ArrowDown, ArrowRight, ArrowUp, CalendarDays, Check, CircleSlash, Clock, Fuel, Gauge, Lightbulb, Megaphone, Moon, Pencil, Plane,
  Plus, RotateCcw, Ticket, Timer, Trash2, Users, X,
} from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CabinLayout } from '../../../data/acmiTypes';
import { typeOf } from '../../../engine/core/perf';
import { DAY, fmtDay, fmtMonth } from '../../../engine/core/time';
import type { GameState } from '../../../engine/core/types';
import type { EditForecast, EditHint, EditQuote, RouteEdit as Draft } from '../../../engine/network';
import { monthsWords, seasonMonths } from '../../../engine/network/model';
import type { FareLevel, MarketingLevel, Route, RouteSeries } from '../../../engine/network/types';
import { Help } from '../../components/Help';
import { Modal, Seg, Stepper, Toggle } from '../../components/ui';
import { int, money, moneyDelta, pct } from '../../format';
import { store, useGame, type ModalSpec } from '../../store';
import { StatusChip } from './bits';
import { CabinCompare } from './CabinChange';
import { net } from './netApi';
import { TailFit } from './TailFit';
import { DAY_SHORT, daysOf, hhmm, marketOf, routeCode, routeName } from './networkLogic';

const dateInput = (t: number) => new Date(Date.UTC(2000, 0, 1) + t * 60_000).toISOString().slice(0, 10);
function fromInput(v: string): number | null {
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round((ms - Date.UTC(2000, 0, 1)) / 60_000) : null;
}
const typeName = (id: string) => { try { return typeOf(id)?.short ?? id; } catch { return id; } };
const tone = (v: number, eps = 0.5) => (v > eps ? 'good' : v < -eps ? 'bad' : 'muted');
const lfTone = (lf: number) => (lf >= 0.75 ? 'good' : lf >= 0.55 ? 'warn' : 'bad');

/** A signed change with its arrow: green up, red down (or neutral for a quantity that is neither good nor bad). */
function Delta({ v, fmt, neutral, eps = 0.5 }: { v: number; fmt: (x: number) => string; neutral?: boolean; eps?: number }) {
  if (Math.abs(v) <= eps) return <span className="re-delta muted">no change</span>;
  const up = v > 0;
  return (
    <span className={`re-delta ${neutral ? 'muted' : up ? 'good' : 'bad'}`}>
      {up ? <ArrowUp /> : <ArrowDown />}{fmt(v)}
    </span>
  );
}

/** One group of controls with its icon. */
function Group({ icon, title, help, children }: { icon: ReactNode; title: string; help?: ReactNode; children: ReactNode }) {
  return (
    <section className="re-group">
      <header className="re-group-head">{icon}<b className="small">{title}</b>{help}</header>
      <div className="re-group-body">{children}</div>
    </section>
  );
}

function Row({ label, icon, changed, children }: { label: string; icon?: ReactNode; changed?: boolean; children: ReactNode }) {
  return (
    <div className={`re-row ${changed ? 'changed' : ''}`}>
      <span className="re-row-label small">{icon}{label}</span>
      <span className="re-row-ctl">{children}</span>
    </div>
  );
}

/** The 12 months, now (grey) and after (green above zero, red below), paired; a tap or hover reads one month out. */
function MonthPairs({ keys, now, after }: { keys: number[]; now: number[]; after: number[] }) {
  const [sel, setSel] = useState<number | null>(null);
  const max = Math.max(1, ...now.map(Math.abs), ...after.map(Math.abs));
  const pos = Math.max(0, ...now, ...after);
  const neg = Math.max(0, ...now.map((v) => -v), ...after.map((v) => -v));
  const H = 100;
  const span = Math.max(1, pos + neg);
  const zero = (pos / span) * H;
  const y = (v: number) => zero - (v / span) * H;
  const W = keys.length * 10;
  const cols = { gridTemplateColumns: `repeat(${keys.length}, minmax(0, 1fr))` };
  void max;
  return (
    <div className="re-months">
      <div className="re-months-read small">
        {sel === null
          ? <><span className="re-key now" /> now <span className="re-key after" /> after your changes</>
          : <><b>{fmtMonth(keys[sel], true)}</b> <span className="muted">now</span> <span className={`num ${tone(now[sel])}`}>{moneyDelta(now[sel])}</span> <ArrowRight className="re-ico-xs" /> <span className={`num ${tone(after[sel])}`}>{moneyDelta(after[sel])}</span></>}
      </div>
      <div className="re-months-plot">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          <line x1={0} x2={W} y1={zero} y2={zero} className="re-zero" vectorEffect="non-scaling-stroke" />
          {keys.map((_, i) => {
            const x = i * 10;
            const a = now[i] ?? 0;
            const b = after[i] ?? 0;
            return (
              <g key={i} opacity={sel === null || sel === i ? 1 : 0.45}>
                <rect x={x + 1.5} width={3.2} y={Math.min(y(a), zero)} height={Math.max(0.6, Math.abs(y(a) - zero))} className="re-bar-now" />
                <rect x={x + 5.2} width={3.2} y={Math.min(y(b), zero)} height={Math.max(0.6, Math.abs(y(b) - zero))} className={b >= 0 ? 're-bar-up' : 're-bar-down'} />
              </g>
            );
          })}
        </svg>
        <div className="re-months-hit" style={cols} onPointerLeave={() => setSel(null)}>
          {keys.map((k, i) => (
            <button key={k} aria-label={`${fmtMonth(k, true)}: now ${moneyDelta(now[i])}, after ${moneyDelta(after[i])}`}
              onPointerEnter={() => setSel(i)} onClick={() => setSel(sel === i ? null : i)} className={sel === i ? 'on' : ''} />
          ))}
        </div>
      </div>
      <div className="re-months-x tiny dim" style={cols}>{keys.map((k) => <span key={k}>{fmtMonth(k, true).slice(0, 1)}</span>)}</div>
    </div>
  );
}

/** Seats filled: a half-circle gauge, the draft as the arc and today's plan as a tick. */
function LoadGauge({ now, after }: { now: number; after: number }) {
  const R = 40;
  const arc = (v: number) => {
    const a = Math.PI * (1 - Math.max(0, Math.min(1, v)));
    return `M ${50 - R} 50 A ${R} ${R} 0 0 1 ${50 + R * Math.cos(a)} ${50 - R * Math.sin(a)}`;
  };
  const tick = Math.PI * (1 - Math.max(0, Math.min(1, now)));
  return (
    <div className="re-gauge" role="img" aria-label={`Load ${pct(after)} after, ${pct(now)} now`}>
      <svg viewBox="0 0 100 56">
        <path d={arc(1)} className="re-gauge-track" />
        {after > 0.005 && <path d={arc(after)} className={`re-gauge-fill ${lfTone(after)}`} />}
        <line x1={50 + (R - 9) * Math.cos(tick)} y1={50 - (R - 9) * Math.sin(tick)} x2={50 + (R + 7) * Math.cos(tick)} y2={50 - (R + 7) * Math.sin(tick)} className="re-gauge-tick" />
      </svg>
      <div className="re-gauge-val"><b className="num">{pct(after)}</b><span className="tiny muted">now {pct(now)}</span></div>
    </div>
  );
}

function Stat({ icon, label, value, delta, children }: { icon: ReactNode; label: string; value: ReactNode; delta?: ReactNode; children?: ReactNode }) {
  return (
    <div className="re-stat">
      <span className="re-stat-label tiny dim upper">{icon}{label}</span>
      <b className="num re-stat-val">{value}</b>
      {delta}
      {children}
    </div>
  );
}

const hintIcon = (k: EditHint['kind']) => {
  switch (k) {
    case 'days': return <CalendarDays />;
    case 'fares': return <Ticket />;
    case 'marketing': return <Megaphone />;
    case 'aircraft': return <Plane />;
    case 'cabin': return <Users />;
    case 'season': return <Moon />;
    default: return <Fuel />;
  }
};

function Forecast({ f, q, quoting, hints, onHint, changes }: {
  f: EditForecast; q: EditQuote | null; quoting: boolean; hints: EditHint[]; onHint: (h: EditHint) => void; changes: number;
}) {
  const d = f.after.result - f.now.result;
  const c = f.cal;
  const oneOff = q?.ok ? q.cost : 0;
  const payback = oneOff > 0 && d > 0 ? Math.ceil((oneOff / d) * 12) : null;
  return (
    <div className="re-fc">
      <div className="re-fc-head">
        <span className="upper dim">Next 12 months</span>
        <Help title="The forecast">
          <p>The business case's own model, for a year from today: today's plan against your changes.</p>
          {c.months > 0
            ? <p>Set to match the {c.months} month{c.months === 1 ? '' : 's'} flown: load {pct(c.lfActual ?? 0)} (model {pct(c.lfModel ?? 0)}), tickets {money(c.yieldActual ?? 0)} a passenger (model {money(c.yieldModel ?? 0)}).</p>
            : <p>No month flown yet: it uses the study's demand.</p>}
          <p>Results count aircraft and crew time. The one-off is what Confirm would cost today: passengers moved or refunded, a sale's advertising.</p>
        </Help>
      </div>
      <div className="re-year">
        <div className="re-year-side"><span className="tiny dim upper">Now</span><b className={`num ${tone(f.now.result)}`}>{moneyDelta(f.now.result)}</b></div>
        <ArrowRight className="re-year-arrow" />
        <div className="re-year-side"><span className="tiny dim upper">After</span><b className={`num ${tone(f.after.result)}`}>{moneyDelta(f.after.result)}</b></div>
        <div className={`re-year-delta ${changes ? tone(d, 500) : 'muted'}`}>
          {changes ? <>{d > 500 ? <ArrowUp /> : d < -500 ? <ArrowDown /> : null}<b className="num">{Math.abs(d) <= 500 ? '±$0' : moneyDelta(d)}</b><span className="tiny">a year</span></> : <span className="small">no changes yet</span>}
        </div>
      </div>
      <MonthPairs keys={f.keys} now={f.now.months} after={f.after.months} />
      <div className="re-stats">
        <div className="re-stat re-stat-gauge">
          <span className="re-stat-label tiny dim upper"><Gauge />Load</span>
          <LoadGauge now={f.now.lf} after={f.after.lf} />
        </div>
        <Stat icon={<Ticket />} label="Fare a pax" value={money(f.after.farePax)} delta={<Delta v={f.after.farePax - f.now.farePax} fmt={(x) => money(Math.abs(x))} />}>
          <span className="tiny muted">{money(f.after.revSeat)} a seat</span>
        </Stat>
        <Stat icon={<Timer />} label="Hours" value={int(f.after.bh)} delta={<Delta v={f.after.bh - f.now.bh} fmt={(x) => `${int(Math.abs(x))} h`} neutral />}>
          <span className="tiny muted">{int(f.after.rotations)} rotations</span>
        </Stat>
        <Stat icon={<Plane />} label="Aircraft" value={f.after.acShare > 1.02 ? `${f.after.acShare.toFixed(1)} jets` : pct(f.after.acShare)} delta={<Delta v={f.after.acShare - f.now.acShare} fmt={(x) => pct(Math.abs(x))} neutral eps={0.004} />}>
          <span className="re-share" aria-hidden><i style={{ width: `${Math.min(100, f.after.acShare * 100)}%` }} /><b style={{ left: `${Math.min(100, f.now.acShare * 100)}%` }} /></span>
        </Stat>
      </div>
      <div className={`re-oneoff ${quoting ? 'busy' : ''}`}>
        <span className="tiny dim upper">One-off</span>
        {!q || !changes ? <span className="small muted">—</span> : !q.ok ? <span className="small bad">{q.why}</span> : (
          <div className="re-oneoff-grid">
            <span title="Passenger costs and the sale's advertising" className={`num ${q.cost > 0 ? 'bad' : 'muted'}`}><b>{q.cost > 0 ? `−${money(q.cost)}` : '$0'}</b><i className="tiny muted">cost</i></span>
            {q.refunds > 0 && <span title="Ticket money paid back" className="num warn"><b>{money(q.refunds)}</b><i className="tiny muted">refunded</i></span>}
            {q.moved > 0 && <span className="num"><b><Clock className="re-ico-xs" />{int(q.moved)}</b><i className="tiny muted">moved</i></span>}
            {q.cancelled + q.dropped > 0 && <span className="num bad"><b><CircleSlash className="re-ico-xs" />{int(q.cancelled + q.dropped)}</b><i className="tiny muted">cancelled</i></span>}
            {q.pax > 0 && <span className="num"><b><Users className="re-ico-xs" />{int(q.pax)}</b><i className="tiny muted">pax told</i></span>}
            {q.rep < -0.05 && <span className="num bad"><b>{q.rep.toFixed(1)}</b><i className="tiny muted">reputation</i></span>}
            {q.newSlots > 0 && <span className="num warn"><b>{int(q.newSlots)}</b><i className="tiny muted">new slots</i></span>}
            {payback !== null && <span className="num good"><b>{payback} mo</b><i className="tiny muted">to pay back</i></span>}
          </div>
        )}
      </div>
      {hints.length > 0 && (
        <div className="re-hints">
          <span className="tiny dim upper row gap-4"><Lightbulb className="re-ico-xs" />Try</span>
          {hints.map((h) => (
            <button key={h.id} className="re-hint" onClick={() => onHint(h)}>
              <span className="re-hint-ico">{hintIcon(h.kind)}</span>
              <span className="re-hint-label small">{h.label}</span>
              <b className="num good small">{moneyDelta(h.gain)}<span className="tiny"> /yr</span></b>
              <span className={`tiny num ${lfTone(h.lf)}`}>{pct(h.lf)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const FARE_WORD: Record<FareLevel, string> = { low: 'Low −12 %', market: 'Market', high: 'High +12 %' };
const MKT: MarketingLevel[] = ['low', 'normal', 'high'];
const MKT_COST: Record<MarketingLevel, number> = { low: 3_000, normal: 8_000, high: 15_000 };

const NTH: { value: number; label: string }[] = [{ value: 1, label: '1st' }, { value: 2, label: '2nd' }, { value: 3, label: '3rd' }, { value: 4, label: '4th' }, { value: -1, label: 'Last' }];

function SeriesControls({ g, r, s, o, set, isNew }: { g: GameState; r: Route; s: RouteSeries; o: RouteSeries; set: (x: Partial<RouteSeries>) => void; isNew?: boolean }) {
  const m = marketOf(r);
  const monthly = !!s.monthly;
  const season = m ? seasonMonths(m) : null;
  const fleetTypes = [...new Set([s.typeId, ...Object.values(g.fleet).filter((a) => a.status !== 'leasedOut').map((a) => a.typeId)])];
  const tails = Object.values(g.fleet).filter((a) => a.typeId === s.typeId && a.status !== 'leasedOut').sort((a, b) => (a.reg < b.reg ? -1 : 1));
  const busy = s.tail ? net.tailBusy(g, s.tail, r.id) : 0;
  const layouts: CabinLayout[] = s.layout === 'three-class' || s.layout === 'four-class' ? ['two-class', 'all-economy', s.layout] : ['two-class', 'all-economy'];
  const toggle = (i: number) => { const days = s.days ^ (1 << i); if (days & 127) set({ days }); };
  return (
    <>
      <Group icon={<CalendarDays />} title="Timetable">
        <Row label="How often" changed={s.every !== o.every || !!s.monthly !== !!o.monthly}>
          <Seg<string> value={monthly ? 'm' : String(s.every)} onChange={(v) => set(v === 'm' ? { monthly: { nth: 1, weekday: daysOf(s.days)[0] ?? 4 } } : { monthly: undefined, every: Number(v) })}
            options={[{ value: '1', label: 'Weekly' }, { value: '2', label: '2 wk' }, { value: '4', label: '4 wk' }, { value: 'm', label: 'Monthly' }]} />
        </Row>
        {monthly && (
          <Row label="Week" changed={s.monthly!.nth !== o.monthly?.nth}>
            <Seg<number> value={s.monthly!.nth} onChange={(v) => set({ monthly: { ...s.monthly!, nth: v } })} options={NTH} />
          </Row>
        )}
        <Row label={monthly ? 'Day' : 'Days'} changed={s.days !== o.days || s.monthly?.weekday !== o.monthly?.weekday}>
          <div className="nw-days re-days" role="group" aria-label="Days of the week">
            {DAY_SHORT.map((n, i) => {
              const on = monthly ? s.monthly!.weekday === i : !!(s.days & (1 << i));
              const was = o.monthly ? o.monthly.weekday === i : !!(o.days & (1 << i));
              return <button key={n} className={`nw-day ${on ? 'on' : ''} ${on !== was ? (on ? 'add' : 'drop') : ''}`} aria-pressed={on} onClick={() => (monthly ? set({ monthly: { ...s.monthly!, weekday: i }, days: 1 << i }) : toggle(i))}>{n.slice(0, 2)}</button>;
            })}
          </div>
        </Row>
        <Row label={`Leaves ${m?.from ?? ''}`} icon={<Clock />} changed={s.out !== o.out}>
          <Stepper value={s.out} min={0} max={DAY - 15} step={15} onChange={(v) => set({ out: v })} format={(v) => hhmm(v)} />
        </Row>
        <Row label={`Nights at ${m?.to ?? 'the far end'}`} icon={<Moon />} changed={s.nights !== o.nights}>
          <Stepper value={s.nights} min={0} max={6} onChange={(v) => set({ nights: v })} format={(v) => (v ? String(v) : 'Same day')} />
        </Row>
        <Row label={`Back from ${m?.to ?? 'there'}`} icon={<Clock />} changed={s.back !== o.back}>
          <Stepper value={s.back} min={0} max={DAY - 15} step={15} onChange={(v) => set({ back: v })} format={(v) => hhmm(v)} />
        </Row>
      </Group>
      <Group icon={<Plane />} title="Aircraft">
        <Row label="Type" changed={s.typeId !== o.typeId}>
          <select className="nw-select" value={s.typeId} onChange={(e) => set({ typeId: e.target.value, tail: undefined })} aria-label="Aircraft type">
            {fleetTypes.map((id) => <option key={id} value={id}>{typeName(id)}</option>)}
          </select>
        </Row>
        <Row label="Cabin" changed={s.layout !== o.layout}>
          <Seg<CabinLayout> value={s.layout} onChange={(v) => set({ layout: v })} options={layouts.map((l) => ({ value: l, label: l === 'two-class' ? 'J + Y' : l === 'all-economy' ? 'Y only' : l === 'four-class' ? 'F + J + W + Y' : 'Three classes' }))} />
        </Row>
        {/* v0.27.1 the cabin comparison the Sales tab had (now and after, a flight / week / month, business passengers moved). */}
        {!isNew && (s.layout === 'all-economy') !== (o.layout === 'all-economy') && <CabinCompare g={g} r={r} to={s.layout === 'all-economy' ? 'all-economy' : 'two-class'} />}
        <Row label="Tail" changed={s.tail !== o.tail}>
          <span className="row gap-6 wrap re-tail">
            <select className="nw-select" value={s.tail ?? ''} onChange={(e) => set({ tail: e.target.value || undefined })} aria-label="Aircraft">
              <option value="">Any free one</option>
              {tails.map((a) => <option key={a.id} value={a.id}>{a.reg} · {a.cabin.label}</option>)}
            </select>
            {s.tail && busy > 0.05 && <span className={`re-chip ${busy > 0.6 ? 'warn' : ''}`}>{pct(busy)} busy</span>}
          </span>
        </Row>
        {s.tail && <TailFit g={g} r={r} s={s} onPick={(x) => set(x)} />}
      </Group>
      <Group icon={<CalendarDays />} title="Dates">
        <Row label="Starts" changed={s.from !== o.from}>
          <input className="nw-date" type="date" value={dateInput(s.from)} onChange={(e) => { const t = fromInput(e.target.value); if (t !== null) set({ from: t }); }} aria-label="First day" />
        </Row>
        <Row label="Runs" changed={!!s.roll !== !!o.roll || s.to !== o.to}>
          <span className="row gap-6 wrap">
            <Seg<string> value={s.roll ? 'on' : 'end'} onChange={(v) => set(v === 'on' ? { roll: true } : { roll: false })} options={[{ value: 'on', label: 'No end' }, { value: 'end', label: 'Ends' }]} />
            {!s.roll && <input className="nw-date" type="date" value={dateInput(s.to)} onChange={(e) => { const t = fromInput(e.target.value); if (t !== null) set({ to: t + DAY - 1, roll: false }); }} aria-label="Last day" />}
          </span>
        </Row>
        {season && (
          <Row label="Months" changed={(s.months !== undefined) !== (o.months !== undefined)}>
            <Seg<string> value={s.months !== undefined ? 's' : 'y'} onChange={(v) => set({ months: v === 's' ? season : undefined })} options={[{ value: 's', label: monthsWords(season) }, { value: 'y', label: 'All year' }]} />
          </Row>
        )}
      </Group>
    </>
  );
}

export function RouteEdit({ routeId, back }: { routeId: string; back?: ModalSpec }) {
  const g = useGame();
  const r = g.network?.routes[routeId];
  const [draft, setDraft] = useState<Draft | null>(() => net.editDraft(g, routeId));
  const [si, setSi] = useState(0);
  const close = () => (back ? store.openModal(back) : store.closeModal());
  const rev = g.network?.rev;
  const cal = useMemo(() => net.editCalibration(g, routeId), [rev, routeId]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = useMemo(() => (draft ? net.editForecast(g, routeId, draft, cal) : null), [draft, cal]); // eslint-disable-line react-hooks/exhaustive-deps
  const later = useDeferredValue(draft);
  const hints = useMemo(() => (later ? net.editHints(g, routeId, later, cal) : []), [later, cal]); // eslint-disable-line react-hooks/exhaustive-deps
  const changes = useMemo(() => (draft ? net.editChanges(g, routeId, draft) : []), [draft, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const block = useMemo(() => (draft ? net.editBlock(g, routeId, draft) : null), [draft, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  // The one-off is a dry run of the confirm on a copy: worked out once the draft rests a moment.
  const [quote, setQuote] = useState<{ d: Draft; q: EditQuote } | null>(null);
  useEffect(() => {
    if (!draft || !changes.length) return;
    const t = setTimeout(() => setQuote({ d: draft, q: net.editQuote(g, routeId, draft) }), 350);
    return () => clearTimeout(t);
  }, [draft, changes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!r || !draft || !net.editOpen(r)) {
    return <Modal title="Edit route" onClose={close}><p className="muted">{r ? 'Only a route on sale or flying can be changed here.' : 'This route no longer exists.'}</p></Modal>;
  }
  const m = marketOf(r);
  const own = r.model !== 'partner';
  const salesOnly = net.editSalesOnly(r);
  const at = Math.min(si, draft.series.length - 1);
  const s = draft.series[at];
  const isNew = !s.id;
  const o = r.series.find((x) => x.id === s.id) ?? s;
  // v0.27.1 by place in the draft (a new series has no id yet).
  const setSeries = (x: Partial<RouteSeries>) => setDraft({ ...draft, series: draft.series.map((y, i) => (i === at ? { ...y, ...x } : y)) });
  const hasNew = draft.series.some((x) => !x.id);
  const addSeries = () => {
    const n = net.newSeries(g, routeId);
    if (!n) return;
    setDraft({ ...draft, series: [...draft.series, n] });
    setSi(draft.series.length);
  };
  const dropNew = () => {
    setDraft({ ...draft, series: draft.series.filter((_, i) => i !== at) });
    setSi(0);
  };
  const set = (x: Partial<Draft>) => setDraft({ ...draft, ...x });
  const q = quote && quote.d === draft ? quote.q : null;
  const quoting = changes.length > 0 && !q;
  const saleBlock = net.saleBlock(g, r.id);
  const saleOn = !!r.fares.saleUntil && r.fares.saleUntil > g.now;
  const confirm = () => {
    const res = store.act((gg) => { const w = net.applyEdit(gg, routeId, draft); return w ? { ok: false, error: w } : { ok: true, msg: `${routeCode(m)}: route changed` }; });
    if (res.ok) close();
  };
  const footer = (
    <div className="re-foot">
      <div className="re-foot-sum small">
        {block ? <span className="bad row gap-4"><AlertTriangle className="re-ico-xs" />{block}</span>
          : changes.length ? <><b>{changes.length} change{changes.length === 1 ? '' : 's'}</b>{q?.ok && q.cost > 0 ? <span className="muted"> · one-off −{money(q.cost)}</span> : null}</>
          : <span className="muted">{salesOnly ? 'Change anything, then confirm.' : 'Change anything: the forecast follows.'}</span>}
      </div>
      <div className="row gap-8">
        {changes.length > 0 && <button className="btn btn-sm btn-ghost" onClick={() => setDraft(net.editDraft(g, routeId))} aria-label="Undo all changes" title="Undo all changes"><RotateCcw /></button>}
        <button className="btn btn-sm" onClick={close}><X /> Cancel</button>
        <button className="btn btn-sm btn-primary" data-enter disabled={!changes.length || !!block} onClick={confirm}><Check /> Confirm changes</button>
      </div>
    </div>
  );
  return (
    <Modal title={<span className="row gap-8 nw-title"><span className="ellipsis">Edit {routeName(r)}</span><StatusChip r={r} now={g.now} /></span>} icon={<Pencil className="accent" />} onClose={close} size="xwide" className="nw-modal re-modal" footer={footer}>
      <div className="re-grid">
        <div className="re-controls">
          {salesOnly ? (
            <div className="note small muted row gap-6"><CalendarDays className="re-ico-xs" />{r.closing ? 'Winding down: the timetable stays as it is.' : 'Suspended: resume the route to change its timetable.'}</div>
          ) : (
            <>
              {/* v0.27.1 the series, and a new one (the Timetable tab's "Add a series" lives here now). */}
              <div className="row gap-6 wrap re-series-bar">
                {draft.series.length > 1 && (
                  <Seg<number> value={at} onChange={setSi} options={draft.series.map((x, i) => ({ value: i, label: x.id ? `${hhmm(x.out)} ${daysOf(x.days).map((d) => DAY_SHORT[d].slice(0, 2)).join('')}` : <><Plus className="re-ico-xs" /> New</> }))} />
                )}
                {!hasNew && <button className="btn btn-sm" onClick={addSeries}><Plus /> Add a series</button>}
                {isNew && <button className="btn btn-sm btn-ghost" onClick={dropNew} aria-label="Remove the new series" title="Remove the new series"><Trash2 /></button>}
              </div>
              <SeriesControls key={at} g={g} r={r} s={s} o={o} set={setSeries} isNew={isNew} />
            </>
          )}
          {own && (
            <Group icon={<Ticket />} title="Sales">
              <Row label="Fares" changed={draft.fares !== r.fares.level}>
                <Seg<FareLevel> value={draft.fares} onChange={(v) => set({ fares: v })} options={(['low', 'market', 'high'] as FareLevel[]).map((v) => ({ value: v, label: FARE_WORD[v] }))} />
              </Row>
              <Row label="Marketing" icon={<Megaphone />} changed={draft.marketing !== r.marketing}>
                <Seg<MarketingLevel> value={draft.marketing} onChange={(v) => set({ marketing: v })} options={MKT.map((v) => ({ value: v, label: <>{v[0].toUpperCase() + v.slice(1)} <span className="tiny muted">{money(MKT_COST[v])}</span></> }))} />
              </Row>
              <Row label="Overbook 3 %" changed={draft.overbook !== !!r.fares.overbook}>
                <Toggle on={draft.overbook} onChange={(v) => set({ overbook: v })} label="Overbook 3 %" />
              </Row>
              <Row label={saleOn ? 'Sale on now' : 'Run a sale'} changed={draft.sale}>
                <span className="row gap-6">
                  {(saleOn || saleBlock) && <span className="tiny muted re-why">{saleOn ? 'until it ends' : saleBlock}</span>}
                  <Help title="A sale">Saver fares 25 % off for 10 days, with $5K of advertising. At most once a month.</Help>
                  <Toggle on={draft.sale} onChange={(v) => !saleOn && !saleBlock && set({ sale: v })} label="Run a sale" />
                </span>
              </Row>
            </Group>
          )}
          <Group icon={<Fuel />} title="Costs">
            <Row label={`Tanker fuel from ${m?.from ?? 'base'}`} changed={draft.tanker !== !!r.tanker}>
              <span className="row gap-6"><Help title="Tankering">Carry fuel for the way back from the base, where it is cheaper: less to buy at the far end, a little more burnt carrying it.</Help><Toggle on={draft.tanker} onChange={(v) => set({ tanker: v })} label="Tanker fuel" /></span>
            </Row>
          </Group>
        </div>
        <div className="re-side">
          {/* v0.27.1 a route winding down or suspended has no year ahead to forecast (and no timetable hints). */}
          {salesOnly ? (
            <div className="note small muted">{r.closing ? `Closing: last flight ${fmtDay(r.closing.last)}. Changes apply to the departures left.` : 'Suspended: changes apply once the route flies again.'}</div>
          ) : f ? <Forecast f={f} q={q} quoting={quoting} hints={hints} onHint={(h) => setDraft(h.edit)} changes={changes.length} /> : <span className="small muted">No forecast for this route.</span>}
          {changes.length > 0 && (
            <div className="re-changes">
              <span className="tiny dim upper">Your changes</span>
              {changes.map((c) => (
                <div key={c.key} className="re-change small"><span className="muted">{c.label}</span><span className="num re-change-ft"><s className="dim">{c.from}</s><ArrowRight className="re-ico-xs" /><b>{c.to}</b></span></div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
