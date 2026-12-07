// v0.28 one aircraft, several routes: under the route's chosen aircraft, that aircraft's day (its other routes and
// jobs) with this route's round trip on it, a dot for each of the next departures (fits or clashes), and departure
// times that fit, one tap to use.

import { Check, Sparkles, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DAY, fmtDay } from '../../../engine/core/time';
import type { GameState, Minute } from '../../../engine/core/types';
import type { FitDay, FitReport, TailWork } from '../../../engine/network';
import { localToUtc } from '../../../engine/network/model';
import type { Route, RouteSeries } from '../../../engine/network/types';
import { Help } from '../../components/Help';
import { net } from './netApi';
import { hhmm, marketOf } from './networkLogic';

const W = 288;
const X = (t: number) => (t / DAY) * W;

function DayBar({ day, mid, work, code, mine }: { day: FitDay; mid: Minute; work: TailWork[]; code: string; mine: string }) {
  const clip = (a: Minute, b: Minute) => {
    const x0 = Math.max(0, Math.min(DAY, a - mid));
    const x1 = Math.max(0, Math.min(DAY, b - mid));
    return x1 > x0 ? { x: X(x0), w: Math.max(1.5, X(x1) - X(x0)) } : null;
  };
  const clash = new Set(day.clash);
  const bad = day.clash.length > 0;
  const hold = clip(day.a, day.b);
  return (
    <svg className="tf-svg" viewBox={`0 -2 ${W} 46`} role="img" aria-label={`${mine} on ${fmtDay(day.dep)}: ${bad ? 'clashes' : 'fits'}`}>
      {[0, 6, 12, 18, 24].map((h) => (
        <g key={h}>
          <line x1={X(h * 60)} x2={X(h * 60)} y1={0} y2={32} className="tf-tick" />
          <text x={Math.min(W - 6, Math.max(6, X(h * 60)))} y={42} className="tf-hour">{String(h).padStart(2, '0')}</text>
        </g>
      ))}
      {/* Other work, top lane. */}
      {work.map((w, i) => {
        const c = clip(w.std, w.sta);
        if (!c) return null;
        return (
          <g key={i} className={`tf-work k-${w.kind} ${clash.has(w) ? 'clash' : ''}`}>
            <rect x={c.x} y={2} width={c.w} height={13} rx={3} />
            {c.w > 22 && <text x={c.x + c.w / 2} y={11.5}>{w.label}</text>}
          </g>
        );
      })}
      {/* This route, bottom lane: the time it holds the aircraft, and its legs. */}
      {hold && <rect className={`tf-hold ${bad ? 'bad' : ''}`} x={hold.x} y={18} width={hold.w} height={13} rx={3} />}
      {day.legs.map((l, i) => {
        const c = clip(l.std, l.sta);
        return c ? <rect key={i} className={`tf-leg ${bad ? 'bad' : ''}`} x={c.x} y={18} width={c.w} height={13} rx={3} /> : null;
      })}
      {(() => {
        const c = clip(day.legs[0].std, day.legs[day.legs.length - 1].sta);
        return c && c.w > 22 ? <text className="tf-mine" x={c.x + c.w / 2} y={27.5}>{code}</text> : null;
      })()}
    </svg>
  );
}

export function TailFit({ g, r, s, onPick }: { g: GameState; r: Route; s: RouteSeries; onPick: (x: Pick<RouteSeries, 'out' | 'back'>) => void }) {
  const m = marketOf(r);
  const key = `${s.out}|${s.back}|${s.nights}|${s.days}|${s.every}|${s.monthly?.nth}|${s.monthly?.weekday}|${s.from}|${s.to}|${s.typeId}|${s.tail}|${s.months}|${g.network?.rev}|${Math.floor(g.now / 360)}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rep: FitReport | null = useMemo(() => (s.tail && g.fleet[s.tail] ? net.tailFit(g, r, s, s.tail) : null), [key]);
  const [pick, setPick] = useState<number | null>(null);
  if (!rep || !m || !s.tail) return null;
  const reg = g.fleet[s.tail].reg;
  if (!rep.total) return null;
  const firstBad = rep.days.findIndex((d) => d.clash.length);
  const i = pick !== null && pick < rep.days.length ? pick : Math.max(0, firstBad);
  const day = rep.days[i];
  const mid = localToUtc(m.from, day.dep + 12 * 60 - s.out, 0);
  const all = rep.fits === rep.total;
  const work = rep.work.filter((w) => w.sta > mid && w.std < mid + DAY);
  return (
    <div className={`tf ${all ? 'ok' : 'bad'}`}>
      <div className="tf-head">
        {all ? <Check className="tf-ico ok" /> : <TriangleAlert className="tf-ico bad" />}
        <b className="small">{all ? `Fits ${reg}` : `Clashes on ${rep.total - rep.fits} of ${rep.total} days`}</b>
        <span className="tf-meter" aria-hidden><i style={{ width: `${(rep.fits / rep.total) * 100}%` }} /></span>
        <span className="small muted">{rep.fits}/{rep.total}</span>
        <Help title={`${reg}'s day`}>
          The top row is {reg}'s other work that day. The bottom row is this route. Red means they overlap. A route needs a turn before and after. When the aircraft starts somewhere else it also needs 6 h to fly in.
        </Help>
      </div>
      <DayBar day={day} mid={mid} work={work} code={m.to} mine={`${m.from}–${m.to}`} />
      <div className="tf-days" role="group" aria-label="Next departures">
        {rep.days.map((d, k) => (
          <button key={d.dep} className={`tf-dot ${d.clash.length ? 'bad' : 'ok'} ${k === i ? 'on' : ''}`} onClick={() => setPick(k)} aria-label={`${fmtDay(d.dep)}: ${d.clash.length ? 'clashes' : 'fits'}`} title={fmtDay(d.dep)} />
        ))}
        <span className="small muted tf-date">{fmtDay(day.dep)}{day.at !== m.from ? ` · from ${day.at}` : ''}</span>
      </div>
      {rep.tips.length > 0 && (
        <div className="tf-tips">
          <span className="small tf-tips-label"><Sparkles className="tf-ico" /> Fits at</span>
          {rep.tips.map((t) => (
            <button key={t.out} className="tf-tip" onClick={() => { setPick(null); onPick({ out: t.out, back: t.back }); }}>
              <b>{hhmm(t.out)}</b>
              <span className={`tf-tip-n ${t.fits === t.total ? 'ok' : ''}`}>{t.fits === t.total ? <Check className="tf-ico" /> : `${t.fits}/${t.total}`}</span>
            </button>
          ))}
        </div>
      )}
      {!all && !rep.tips.length && <div className="small muted">No time of day fits every departure. Try other days or another aircraft.</div>}
    </div>
  );
}
