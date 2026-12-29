// v0.30.8 a contract's service on board: stars from the leg scores, the last 20 legs as a line, and on a charter the
// catering we load. Onboard sales show as a coin chip on leisure and fan charters.

import { Coins, Star, UtensilsCrossed } from 'lucide-react';
import type { CateringTier, Contract, GameState } from '../../engine/core/types';
import { CATERING, SERVICE, cateringOf, salesOn, serviceStars, setCatering, weCater } from '../../engine/ops/service';
import { Help } from './Help';
import { Seg } from './ui';
import { store } from '../store';

function Stars({ v }: { v: number }) {
  return (
    <span className="sv-stars" role="img" aria-label={`${v} of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} className={v >= i ? 'on' : v >= i - 0.5 ? 'half' : ''} aria-hidden />)}
    </span>
  );
}

function Line({ xs }: { xs: number[] }) {
  if (xs.length < 2) return null;
  const w = 100;
  const h = 24;
  const pts = xs.map((v, i) => `${((i / (xs.length - 1)) * w).toFixed(1)},${(h / 2 - (Math.max(-1, Math.min(1, v)) * h) / 2).toFixed(1)}`).join(' ');
  return <svg viewBox={`0 0 ${w} ${h}`} className="sv-line" aria-hidden><line x1="0" x2={w} y1={h / 2} y2={h / 2} /><polyline points={pts} /></svg>;
}

export function ServicePanel({ g, c }: { g: GameState; c: Contract }) {
  const log = c.serviceLog ?? [];
  const mean = log.length ? log.reduce((s, x) => s + x, 0) / log.length : null;
  const tier = cateringOf(c);
  return (
    <div className="sv-panel">
      <div className="row gap-8 wrap">
        {mean === null ? <span className="small dim">No legs yet</span> : <Stars v={serviceStars(mean)} />}
        <Line xs={log} />
        {salesOn(g, c) && <span className="badge good tiny row gap-4" title="Onboard sales"><Coins className="sc-ico-s" />Sales</span>}
        <Help title="Service on board">Each leg scores the cabin crew's mood, extra cabin crew, the catering and any broken equipment (entertainment, lavatory, oven). The client rates it when the job ends, or monthly on a wet lease. Leisure and fan charters also buy drinks and snacks on board (about ${SERVICE.salesPerPaxH} a passenger an hour).</Help>
      </div>
      {weCater(c) && (
        <div className="row gap-8 wrap mt-8">
          <UtensilsCrossed className="sc-ico-s dim" aria-hidden />
          <Seg<CateringTier> value={tier} onChange={(v) => store.act((gg) => setCatering(gg, c.id, v), { toastOk: false })}
            options={(Object.keys(CATERING) as CateringTier[]).map((k) => ({ value: k, label: <>{CATERING[k].label}{CATERING[k].perPax ? <span className="tiny dim"> ${CATERING[k].perPax}</span> : null}</> }))} />
        </div>
      )}
    </div>
  );
}
