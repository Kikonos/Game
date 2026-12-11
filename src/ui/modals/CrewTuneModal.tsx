// Crew tuning panel: the main crew policies on one sheet (per diems, hotels, rotation, extra cabin crew, leave, tight
// duties, buying back days off), with live meters from the engine's own functions (modals/crewTuneLogic.ts). Nothing
// changes until Apply, which goes through the policy setters.

import { Gauge, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { HOUR } from '../../engine/core/time';
import type { BuyBackMode, Policies } from '../../engine/core/types';
import { Modal, Seg, Toggle } from '../components/ui';
import { Help } from '../components/Help';
import { money } from '../format';
import { store, useGame } from '../store';
import { applyTune, draftOf, ftlUse, TUNE, tunePatch, tuneView, type Pair, type TuneDraft } from './crewTuneLogic';

const sign = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(d)}`;

/** A tile: label, the value with the draft (the game's value small when it differs), a meter of the draft's value. */
function Tile({ label, help, pair, max, fmt, good, tick, children }: {
  label: string; help: string; pair: Pair; max: number; fmt: (v: number) => string; good: 'up' | 'down'; tick?: number; children?: ReactNode;
}) {
  const d = pair.next - pair.now;
  const tone = Math.abs(d) < 1e-9 ? '' : (d > 0) === (good === 'up') ? 'good' : 'bad';
  const w = (v: number) => `${Math.max(0, Math.min(100, (v / Math.max(1e-9, max)) * 100))}%`;
  return (
    <div className={`ct-tile ${tone}`}>
      <div className="row between gap-4"><span className="small ct-lbl ellipsis">{label} <Help title={label}>{help}</Help></span></div>
      <div className="ct-val"><b className="num">{fmt(pair.next)}</b>{tone && <span className={`tiny num ${tone}`}> {d > 0 ? '▲' : '▼'} from {fmt(pair.now)}</span>}</div>
      <div className="ct-meter" aria-hidden>
        <span className="ct-m-now" style={{ width: w(pair.now) }} />
        <span className={`ct-m-next ${tone}`} style={{ width: w(pair.next) }} />
        {tick !== undefined && <i style={{ left: w(tick) }} />}
      </div>
      {children}
    </div>
  );
}

function Row({ label, help, children, fx }: { label: string; help: string; children: ReactNode; fx?: ReactNode }) {
  return (
    <div className="ct-row">
      <div className="ct-row-l"><b>{label}</b> <Help title={label}>{help}</Help>{fx && <div className="tiny ct-fx">{fx}</div>}</div>
      <div className="ct-row-c">{children}</div>
    </div>
  );
}

function Slider({ value, min, max, step, onChange, label, fmt }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; label: string; fmt: (v: number) => string }) {
  return (
    <div className="ct-slider">
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} style={{ ['--fill' as string]: `${((value - min) / (max - min)) * 100}%` }} />
      <b className="num ct-slider-v">{fmt(value)}</b>
    </div>
  );
}

export function CrewTuneModal() {
  const g = useGame();
  const [d, setD] = useState<TuneDraft>(() => draftOf(g));
  const set = (p: Partial<TuneDraft>) => setD({ ...d, ...p });
  const hour = Math.floor(g.now / HOUR);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const v = useMemo(() => tuneView(g, d), [g, d, hour]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ftl = useMemo(() => ftlUse(g), [g, hour]);
  const patch = tunePatch(g, d);
  const apply = () => {
    const r = store.act((gg) => applyTune(gg, d));
    if (r.ok) store.closeModal();
  };
  const crewN = Object.keys(g.crew).length;
  const dT = v.target.next - v.target.now;
  return (
    <Modal title="Crew tuning" icon={<SlidersHorizontal className="accent" />} size="wide" className="ct-modal" onClose={() => store.closeModal()} footer={
      <>
        <button className="btn" onClick={() => setD(draftOf(g))} disabled={!patch.n}><RotateCcw /> Reset</button>
        <span className="grow" />
        <button className="btn" onClick={() => store.closeModal()}>Cancel</button>
        <button className="btn btn-primary" data-enter onClick={apply} disabled={!patch.n}>Apply{patch.n ? ` ${patch.n}` : ''}</button>
      </>
    }>
      <div className="ct-tiles">
        <Tile label="Morale target" help="Crew drift toward this target. Per diems and tour length set it. Hotels and life on the roster move crew around it." pair={v.target} max={100} fmt={(x) => x.toFixed(0)} good="up" tick={v.morale ?? undefined}>
          <span className="tiny muted">{v.morale !== null ? `now ${v.morale}` : 'no crew yet'}</span>
        </Tile>
        <Tile label="Crew costs" help="Per diems, hotels and tickets a month: the last month scaled to these settings, or an estimate before the first month closes." pair={v.cost} max={Math.max(v.cost.now, v.cost.next) * 1.15 || 1} fmt={(x) => money(x)} good="down">
          <span className="tiny muted">a month</span>
        </Tile>
        <Tile label="Cabin crew needed" help="Cabin crew the fleet's crew sets need, with the extra cabin crew. The tick is how many we have." pair={v.cabin.need} max={Math.max(v.cabin.need.next, v.cabin.need.now, v.cabin.have) * 1.1 || 1} fmt={(x) => x.toFixed(0)} good="down" tick={v.cabin.have}>
          <span className="tiny muted">have {v.cabin.have} · pilots {v.pilots.have} of {v.pilots.need.next}</span>
        </Tile>
        <Tile label="Sick calls" help="Expected sick calls a month with everyone at the target. Low morale brings more." pair={v.sick} max={Math.max(v.sick.now, v.sick.next) * 1.4 || 1} fmt={(x) => x.toFixed(1)} good="down">
          <span className="tiny muted">a month</span>
        </Tile>
        <Tile label="Resignations" help="Expected resignations a year with everyone at the target. Bonded pilots resign less." pair={v.resign} max={Math.max(v.resign.now, v.resign.next) * 1.4 || 1} fmt={(x) => x.toFixed(1)} good="down">
          <span className="tiny muted">a year</span>
        </Tile>
        <div className="ct-tile">
          <span className="small ct-lbl">FTL use <Help title="FTL use">Block hours flown in the last 28 days against the 100 h limit: the crew's average, and the busiest one (the tick).</Help></span>
          <div className="ct-val"><Gauge className="sc-ico-s dim" /> <b className="num">{Math.round(ftl.blockAvg * 100)}%</b> <span className="tiny muted num">busiest {Math.round(ftl.blockMax * 100)}%</span></div>
          <div className="ct-meter" aria-hidden>
            <span className={`ct-m-next ${ftl.blockAvg > 0.8 ? 'bad' : ''}`} style={{ width: `${Math.min(100, ftl.blockAvg * 100)}%` }} />
            <i style={{ left: `${Math.min(100, ftl.blockMax * 100)}%` }} />
          </div>
          <span className="tiny muted">{crewN} crew · 28 days</span>
        </div>
      </div>
      <div className="ct-rows">
        <Row label="Per diems" help="Paid for every day away from base. 100% is the market rate. More lifts the morale target." fx={d.perDiemPct !== g.company.policies.perDiemPct ? <span className={dT >= 0 ? 'good' : 'bad'}>target {sign(dT)}</span> : null}>
          <Slider value={d.perDiemPct} min={TUNE.perDiem.min} max={TUNE.perDiem.max} step={TUNE.perDiem.step} onChange={(x) => set({ perDiemPct: x })} label="Per diems" fmt={(x) => `${x}%`} />
        </Row>
        <Row label="Crew hotels" help="Hotel standard on trips. Better hotels cost more and lift morale a little each night away. On wet leases the client pays the hotel.">
          <Seg<number> value={d.hotelTier} onChange={(x) => set({ hotelTier: x as Policies['hotelTier'] })} options={TUNE.hotel.map((x) => ({ value: x, label: `${x}★` }))} />
        </Row>
        <Row label="Rotation" help="Weeks away on a detachment before crews rotate home. Shorter tours lift morale and buy more tickets.">
          <Seg<number> value={d.rotationWeeks} onChange={(x) => set({ rotationWeeks: x as Policies['rotationWeeks'] })} options={TUNE.rotation.map((x) => ({ value: x, label: `${x} wk` }))} />
        </Row>
        <Row label="Extra cabin crew" help="Cabin crew above the legal minimum on every flight. Better service, and more crew to hire." fx={v.cabin.need.next !== v.cabin.need.now ? <span className="bad">need {sign(v.cabin.need.next - v.cabin.need.now)}</span> : null}>
          <Slider value={d.extraCabin} min={TUNE.extraCabin.min} max={TUNE.extraCabin.max} step={1} onChange={(x) => set({ extraCabin: x })} label="Extra cabin crew" fmt={(x) => `+${x}`} />
        </Row>
        <Row label="Leave at once" help="The most of one rank on annual leave on any day. More lets more requests through, with fewer crew at work." fx={<span className="muted">up to <b className="num">{v.leave.next}</b> crew a day</span>}>
          <Slider value={Math.round(d.leaveMax * 100)} min={TUNE.leave.min * 100} max={TUNE.leave.max * 100} step={1} onChange={(x) => set({ leaveMax: x / 100 })} label="Leave at once" fmt={(x) => `${x}%`} />
        </Row>
        <Row label="Leave by rules" help="On: requests are decided by the rules. Off: you decide, and the rules decide what is still open when the roster is published.">
          <Toggle on={d.leaveAuto} onChange={(x) => set({ leaveAuto: x })} label="Leave by rules" />
        </Row>
        <Row label="Tight duties" help="Let the roster plan duties within 30 minutes of a limit. More flying from the same crew, less room for delays.">
          <Toggle on={d.allowTight} onChange={(x) => set({ allowTight: x })} label="Tight duties" />
        </Row>
        <Row label="Buy back days off" help="Crew held back only by a day off are asked to work it, at twice a day's pay, and the day is given back later.">
          <Seg<BuyBackMode> value={d.buyBack} onChange={(x) => set({ buyBack: x })} options={[{ value: 'auto', label: 'Auto' }, { value: 'ask', label: 'Ask' }, { value: 'never', label: 'Never' }]} />
        </Row>
      </div>
    </Modal>
  );
}

