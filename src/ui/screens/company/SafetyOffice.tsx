// v0.30.8 Company › Safety: the safety office at a glance. A risk dial and its 90-day trend, the reports of the last
// 30 days by kind against the 30 before, campaigns, the emergency response drill and peer support. Explanations sit
// behind the "?".

import { BedDouble, HeartHandshake, LifeBuoy, Megaphone, ShieldCheck, TrendingDown, TrendingUp } from 'lucide-react';
import { DAY, fmtDate } from '../../../engine/core/time';
import type { GameState, SafetyKind } from '../../../engine/core/types';
import {
  CAMPAIGN_KINDS, SAFETY, SAFETY_LABEL, campaignActive, drillCost, drillCurrent, peerFee, reportCounts, reportsOf, riskDrivers, riskIndex, riskTrend, runCampaign, runDrill, setPeerSupport,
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
  const w = 300;
  const h = 56;
  const pts = xs.map((v, i) => `${((i / Math.max(1, xs.length - 1)) * w).toFixed(1)},${(h - (v / 100) * h).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="sf-spark" role="img" aria-label="Risk over the last 90 days">
      <line x1="0" x2={w} y1={h - (SAFETY.noticeAt / 100) * h} y2={h - (SAFETY.noticeAt / 100) * h} className="lim" />
      <polyline points={pts} />
    </svg>
  );
}

const KIND_COLOR: Record<SafetyKind, string> = { incident: 'var(--bad)', defect: '#f59e0b', fatigue: '#a78bfa', hardLanding: '#fb7185', discretion: 'var(--accent)', unruly: '#94a3b8', medical: '#34d399' };

export function SafetyOffice({ g }: { g: GameState }) {
  const risk = riskIndex(g);
  const trend = riskTrend(g);
  const was = trend[Math.max(0, trend.length - 5)];
  const now = reportCounts(g, g.now - 30 * DAY, g.now + 1);
  const before = reportCounts(g, g.now - 60 * DAY, g.now - 30 * DAY);
  const kinds = Object.keys(SAFETY_LABEL) as SafetyKind[];
  const top = Math.max(1, ...kinds.map((k) => Math.max(now[k], before[k])));
  const drivers = riskDrivers(g);
  const dSum = drivers.reduce((x, d) => x + d.w, 0);
  const n30 = kinds.reduce((x, k) => x + now[k], 0);
  const camps = CAMPAIGN_KINDS.filter((k) => campaignActive(g, k)).length;
  const drill = drillCurrent(g);
  const at = g.safety?.drillAt;
  const left = drill && at !== undefined ? Math.max(0, 1 - (g.now - at) / (SAFETY.drillDays * DAY)) : 0;
  const recent = reportsOf(g, undefined, 6);
  const delta = risk - was;
  return (
    <div className="sf-grid">
      <Card title={<>Safety risk <Help title="Safety risk">Reports of the last 90 days per aircraft, weighted: incidents most, then defects run to their limit, fatigue, hard landings, discretion. Higher risk means more defects and hard landings. From {SAFETY.noticeAt}, the major clients notice each month. A campaign halves its kind for 90 days.</Help></>} icon={<ShieldCheck className="ico" />} className="sf-risk">
        <div className="sf-risk-top">
          <Dial v={risk} />
          <div className="sf-stats">
            <div className="sf-stat"><b className={`num ${delta > 0 ? 'bad' : delta < 0 ? 'good' : ''}`}>{delta > 0 ? <TrendingUp /> : delta < 0 ? <TrendingDown /> : null}{Math.abs(delta)}</b><span className="tiny dim">vs 4 weeks ago</span></div>
            <div className="sf-stat"><b className="num">{n30}</b><span className="tiny dim">reports, 30 days</span></div>
            <div className="sf-stat"><b className="num">{camps}</b><span className="tiny dim">campaigns on</span></div>
          </div>
        </div>
        <div className="sf-spark-wrap"><Spark xs={trend} /><div className="row between tiny dim"><span>90 days ago</span><span>today</span></div></div>
        <div className="upper dim tiny mt-8">What drives it</div>
        {dSum > 0 ? (
          <>
            <div className="sf-stack" role="img" aria-label="Risk by kind">{drivers.map((d) => <i key={d.kind} style={{ flex: d.w, background: KIND_COLOR[d.kind] }} title={`${SAFETY_LABEL[d.kind]} ${Math.round((d.w / dSum) * 100)} %`} />)}</div>
            <div className="sf-legend">{drivers.slice(0, 5).map((d) => <span key={d.kind} className="tiny"><i style={{ background: KIND_COLOR[d.kind] }} />{SAFETY_LABEL[d.kind]} {Math.round((d.w / dSum) * 100)}%</span>)}</div>
          </>
        ) : <div className="sf-clean small good"><ShieldCheck /> Nothing reported in 90 days</div>}
      </Card>
      <Card title={<>Reports <Help title="Reports">Filed by crew and engineers. Each row: the last 30 days, the bar behind it the 30 days before. A campaign costs {money(SAFETY.campaignCost)} for 90 days.</Help></>} icon={<Megaphone className="ico" />} className="sf-reports">
        <div className="sf-bars">
          {kinds.map((k) => (
            <div key={k} className="sf-bar">
              <span className="small row gap-4"><i className="sf-dot" style={{ background: KIND_COLOR[k] }} />{SAFETY_LABEL[k]}</span>
              <span className="sf-track">
                <i className="prev" style={{ width: `${(before[k] / top) * 100}%` }} />
                <i className="cur" style={{ width: `${(now[k] / top) * 100}%`, background: KIND_COLOR[k] }} />
              </span>
              <b className="num small">{now[k]}</b>
              {CAMPAIGN_KINDS.includes(k) ? (campaignActive(g, k)
                ? <span className="badge good tiny">On</span>
                : <button className="btn btn-sm btn-ghost" disabled={g.company.cash < SAFETY.campaignCost} onClick={() => store.act((gg) => runCampaign(gg, k))} title={`${SAFETY_LABEL[k]} campaign, 90 days, ${money(SAFETY.campaignCost)}`}><Megaphone /></button>) : <span />}
            </div>
          ))}
        </div>
        {recent.length > 0 && <div className="sf-recent">{recent.map((r) => <div key={`${r.t}${r.text}`} className="tiny row gap-6"><i className="sf-dot" style={{ background: KIND_COLOR[r.kind] }} /><span className="dim nowrap">{fmtDate(r.t)}</span><span className="ellipsis">{r.text}</span></div>)}</div>}
      </Card>
      <div className="sf-side">
        <Card title={<>Emergency response <Help title="Emergency response">A yearly drill with the airport, the authority and a care team. With a drill in the last year, an incident costs half the client goodwill.</Help></>} icon={<LifeBuoy className="ico" />} className="sf-erp">
          <div className="sf-erp-row">
            <div className={`sf-ring ${drill ? 'good' : 'warn'}`} style={{ ['--p' as string]: `${left * 100}%` }}><b className="num">{drill ? Math.ceil(left * 12) : 0}</b><span className="tiny dim">months</span></div>
            <div className="col gap-6 grow">
              <span className={`badge ${drill ? 'good' : 'warn'}`}>{drill && at !== undefined ? `Drilled ${fmtDate(at)}` : 'No drill this year'}</span>
              <button className="btn btn-sm btn-primary" disabled={drill || g.company.cash < drillCost(g)} onClick={() => store.act((gg) => runDrill(gg))}>Hold drill · {money(drillCost(g))}</button>
            </div>
          </div>
        </Card>
        <Card title={<>Peer support <Help title="Peer support">Trained colleagues crew can talk to. Morale falls 30 % less after a hard day, and fewer crew call in fatigued.</Help></>} icon={<HeartHandshake className="ico" />} className="sf-peer">
          <div className="row between gap-8">
            <span className="small">{money(peerFee(g))} a month</span>
            <Toggle on={!!g.safety?.peer} onChange={(v) => store.act((gg) => setPeerSupport(gg, v), { toastOk: false })} label="Peer support" />
          </div>
          <div className="sf-chips mt-8">
            <span className={`sf-chip ${g.safety?.peer ? 'on' : ''}`}><HeartHandshake />Morale −30 % hits</span>
            <span className={`sf-chip ${g.safety?.peer ? 'on' : ''}`}><BedDouble />Fewer fatigue calls</span>
          </div>
        </Card>
      </div>
    </div>
  );
}
