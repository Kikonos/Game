// v0.30.8 Company › Safety: the safety office at a glance. A risk dial and its 90-day trend, the reports of the last
// 30 days by kind against the 30 before, campaigns, the emergency response drill and peer support. Explanations sit
// behind the "?".

import { HeartHandshake, LifeBuoy, Megaphone, ShieldCheck } from 'lucide-react';
import { DAY, fmtDate } from '../../../engine/core/time';
import type { GameState, SafetyKind } from '../../../engine/core/types';
import {
  CAMPAIGN_KINDS, SAFETY, SAFETY_LABEL, campaignActive, drillCost, drillCurrent, peerFee, reportCounts, reportsOf, riskIndex, riskTrend, runCampaign, runDrill, setPeerSupport,
} from '../../../engine/ops/safety';
import { Card, Toggle } from '../../components/ui';
import { Help } from '../../components/Help';
import { money } from '../../format';
import { store } from '../../store';

const tone = (v: number) => (v >= SAFETY.noticeAt ? 'bad' : v >= 40 ? 'warn' : 'good');

/** A half dial, 0–100, coloured by band. */
function Dial({ v }: { v: number }) {
  const a = Math.PI * (1 - v / 100);
  const x = 60 + 48 * Math.cos(a);
  const y = 60 - 48 * Math.sin(a);
  return (
    <svg viewBox="0 0 120 70" className={`sf-dial ${tone(v)}`} role="img" aria-label={`Risk ${v} of 100`}>
      <path d="M12 60 A48 48 0 0 1 108 60" className="trk" />
      <path d={`M12 60 A48 48 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`} className="val" />
      <text x="60" y="58" textAnchor="middle" className="num">{v}</text>
    </svg>
  );
}

/** The weekly risk index over 90 days. */
function Spark({ xs }: { xs: number[] }) {
  const w = 160;
  const h = 40;
  const pts = xs.map((v, i) => `${((i / Math.max(1, xs.length - 1)) * w).toFixed(1)},${(h - (v / 100) * h).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="sf-spark" role="img" aria-label="Risk over the last 90 days">
      <line x1="0" x2={w} y1={h - (SAFETY.noticeAt / 100) * h} y2={h - (SAFETY.noticeAt / 100) * h} className="lim" />
      <polyline points={pts} />
    </svg>
  );
}

export function SafetyOffice({ g }: { g: GameState }) {
  const risk = riskIndex(g);
  const now = reportCounts(g, g.now - 30 * DAY, g.now + 1);
  const before = reportCounts(g, g.now - 60 * DAY, g.now - 30 * DAY);
  const kinds = Object.keys(SAFETY_LABEL) as SafetyKind[];
  const top = Math.max(1, ...kinds.map((k) => Math.max(now[k], before[k])));
  const drill = drillCurrent(g);
  const at = g.safety?.drillAt;
  const recent = reportsOf(g, undefined, 8);
  return (
    <div className="sf-grid">
      <Card title={<>Safety risk <Help title="Safety risk">Reports of the last 90 days per aircraft, weighted: incidents most, then defects run to their limit, fatigue, hard landings, discretion. Higher risk means more defects and hard landings. From {SAFETY.noticeAt}, the major clients notice each month. A campaign halves its kind for 90 days.</Help></>} icon={<ShieldCheck className="ico" />}>
        <div className="row gap-16 wrap center">
          <Dial v={risk} />
          <div className="col gap-4"><Spark xs={riskTrend(g)} /><span className="tiny dim">90 days</span></div>
        </div>
      </Card>
      <Card title={<>Reports <Help title="Reports">Filed by crew and engineers. Each row: the last 30 days, the bar behind it the 30 days before.</Help></>} icon={<Megaphone className="ico" />}>
        <div className="sf-bars">
          {kinds.map((k) => (
            <div key={k} className="sf-bar">
              <span className="small">{SAFETY_LABEL[k]}</span>
              <span className="sf-track">
                <i className="prev" style={{ width: `${(before[k] / top) * 100}%` }} />
                <i className="cur" style={{ width: `${(now[k] / top) * 100}%` }} />
              </span>
              <b className="num small">{now[k]}</b>
              {CAMPAIGN_KINDS.includes(k) && (campaignActive(g, k)
                ? <span className="badge good tiny">Campaign</span>
                : <button className="btn btn-sm btn-ghost" disabled={g.company.cash < SAFETY.campaignCost} onClick={() => store.act((gg) => runCampaign(gg, k))} title={`${SAFETY_LABEL[k]} campaign, 90 days, ${money(SAFETY.campaignCost)}`}>Campaign</button>)}
            </div>
          ))}
        </div>
        {recent.length > 0 && <div className="sf-recent">{recent.map((r) => <div key={`${r.t}${r.text}`} className="tiny"><span className="dim">{fmtDate(r.t)}</span> {r.text}</div>)}</div>}
      </Card>
      <Card title={<>Emergency response <Help title="Emergency response">A yearly drill with the airport, the authority and a care team. With a drill in the last year, an incident costs half the client goodwill.</Help></>} icon={<LifeBuoy className="ico" />}>
        <div className="row between gap-8 wrap">
          <span className={`badge ${drill ? 'good' : 'warn'}`}>{drill && at !== undefined ? `Drilled ${fmtDate(at)}` : 'No drill this year'}</span>
          <button className="btn btn-sm btn-primary" disabled={drill || g.company.cash < drillCost(g)} onClick={() => store.act((gg) => runDrill(gg))}>Hold drill · {money(drillCost(g))}</button>
        </div>
        {drill && at !== undefined && <div className="sf-life mt-8"><i style={{ width: `${Math.max(0, 100 - ((g.now - at) / (SAFETY.drillDays * DAY)) * 100)}%` }} /></div>}
      </Card>
      <Card title={<>Peer support <Help title="Peer support">Trained colleagues crew can talk to. Morale falls 30 % less after a hard day, and fewer crew call in fatigued.</Help></>} icon={<HeartHandshake className="ico" />}>
        <div className="row between gap-8">
          <span className="small">{money(peerFee(g))} a month</span>
          <Toggle on={!!g.safety?.peer} onChange={(v) => store.act((gg) => setPeerSupport(gg, v), { toastOk: false })} label="Peer support" />
        </div>
      </Card>
    </div>
  );
}
