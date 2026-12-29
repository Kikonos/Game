// v0.30.9 quality of life dialogs: search (⌘K), the morning brief, a leg at a glance, two offers side by side.

import { AlertTriangle, CalendarClock, Coins, FileSignature, Globe2, Plane, Search, Sun, User, Users, Wrench, Building2, MonitorDot } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fmtDateTime, fmtDay, fmtTime } from '../../engine/core/time';
import { isPilot } from '../../engine/core/perf';
import { Modal } from '../components/ui';
import { CrewFace } from '../components/CrewFace';
import { Help } from '../components/Help';
import { money, moneyDelta } from '../format';
import { briefOf, legMoney, searchGame, type Hit, type HitKind } from '../qol';
import { archLabel, capFirst, offerDays } from '../screens/screenLogic';
import { store, useGame, type Tab } from '../store';

const HIT_ICON: Record<HitKind, ReactNode> = {
  screen: <MonitorDot />, aircraft: <Plane />, flight: <CalendarClock />, crew: <User />, client: <Building2 />, contract: <FileSignature />, airport: <Globe2 />,
};

/** Opens what a search hit names. */
export function openHit(h: Hit): void {
  store.closeModal();
  switch (h.kind) {
    case 'screen': store.navigate(h.id as Tab); break;
    case 'aircraft': store.navigate('fleet', { sel: { kind: 'aircraft', id: h.id } }); break;
    case 'flight': store.openModal({ kind: 'leg', flightId: h.id }); break;
    case 'crew': store.openModal({ kind: 'person', crewId: h.id }); break;
    case 'client': store.openModal({ kind: 'client', clientId: h.id }); break;
    case 'contract': store.openModal({ kind: 'contract', contractId: h.id }); break;
    case 'airport': store.navigate('map', { sel: { kind: 'airport', id: h.id } }); break;
  }
}

export function SearchModal() {
  const g = useGame();
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const hits = useMemo(() => searchGame(g, q), [g, q]);
  useEffect(() => setI(0), [q]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(hits.length - 1, x + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
    else if (e.key === 'Enter' && hits[i]) { e.preventDefault(); openHit(hits[i]); }
  };
  return (
    <Modal title="Search" icon={<Search className="ico" />} onClose={() => store.closeModal()} className="qs-modal">
      <input ref={ref} className="input qs-input" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} placeholder="Reg, flight, crew, client, airport" aria-label="Search" enterKeyHint="go" />
      <div className="qs-list" role="listbox">
        {hits.map((h, n) => (
          <button key={`${h.kind}${h.id}`} role="option" aria-selected={n === i} className={`qs-hit ${n === i ? 'on' : ''}`} onClick={() => openHit(h)} onMouseEnter={() => setI(n)}>
            <span className="qs-ico" aria-hidden>{HIT_ICON[h.kind]}</span>
            <b className="ellipsis">{h.label}</b>
            <span className="tiny dim ellipsis grow">{h.sub}</span>
          </button>
        ))}
        {q.length >= 2 && !hits.length && <div className="small dim">Nothing found</div>}
      </div>
    </Modal>
  );
}

function Tile({ icon, v, label, tone, onClick }: { icon: ReactNode; v: ReactNode; label: string; tone?: string; onClick?: () => void }) {
  return (
    <button className={`br-tile ${tone ?? ''}`} onClick={onClick} disabled={!onClick}>
      <span className="br-ico" aria-hidden>{icon}</span>
      <b className="num">{v}</b>
      <span className="tiny dim">{label}</span>
    </button>
  );
}

export function BriefModal() {
  const g = useGame();
  const b = briefOf(g);
  const go = (t: Tab) => { store.closeModal(); store.navigate(t); };
  return (
    <Modal title={<>Good morning <Help title="Morning brief">Shown when a game opens. Switch it off in Settings.</Help></>} icon={<Sun className="ico" />} onClose={() => store.closeModal()} className="br-modal"
      footer={<><button className="btn btn-ghost" onClick={() => { store.setSettings({ brief: false }); store.closeModal(); }}>Don't show</button><button className="btn btn-primary" onClick={() => store.closeModal()}>Start the day</button></>}>
      <div className="br-tiles">
        <Tile icon={<Coins />} v={money(b.cash)} label={b.perDay === null ? 'cash' : `${moneyDelta(b.perDay)}/day`} tone={b.cash < 0 ? 'bad' : b.perDay !== null && b.perDay < 0 ? 'warn' : 'good'} onClick={() => go('finance')} />
        <Tile icon={<AlertTriangle />} v={b.red + b.decisions} label="need you" tone={b.red + b.decisions ? 'bad' : 'good'} onClick={() => go('inbox')} />
        <Tile icon={<AlertTriangle />} v={b.amber} label="heads-ups" tone={b.amber ? 'warn' : ''} onClick={() => go('inbox')} />
        <Tile icon={<FileSignature />} v={b.offers} label="offers" onClick={() => go('contracts')} />
        <Tile icon={<Wrench />} v={b.mel} label="MEL items" tone={b.mel ? 'warn' : ''} onClick={() => go('fleet')} />
      </div>
      <div className="upper dim mt-12">Next 24 hours · {b.today.length} flights</div>
      <div className="br-flights">
        {b.today.slice(0, 12).map((f) => (
          <button key={f.id} className="br-fl" onClick={() => { store.openModal({ kind: 'leg', flightId: f.id }); }}>
            <span className="mono tiny">{fmtTime(f.std)}</span><b className="mono">{f.no}</b><span className="tiny">{f.from}→{f.to}</span>
            <span className="tiny dim ellipsis">{f.aircraftId ? g.fleet[f.aircraftId]?.reg : ''}</span>
          </button>
        ))}
        {b.today.length > 12 && <span className="tiny dim">+{b.today.length - 12} more</span>}
      </div>
    </Modal>
  );
}

export function LegModal({ flightId }: { flightId: string }) {
  const g = useGame();
  const f = g.flights[flightId];
  if (!f) return null;
  const ac = f.aircraftId ? g.fleet[f.aircraftId] : undefined;
  const m = legMoney(g, f);
  const crew = f.crewIds.map((id) => g.crew[id]).filter(Boolean);
  const k = f.contractId ? g.contracts[f.contractId] : undefined;
  const top = Math.max(1, m.revenue, m.cost);
  return (
    <Modal title={<span className="mono">{f.no} {f.from}→{f.to}</span>} icon={<Plane className="ico" />} onClose={() => store.closeModal()} className="lg-modal"
      footer={<><button className="btn" onClick={() => store.openModal({ kind: 'sheet', refs: [{ kind: 'flight', id: f.id }] })}>Full sheet</button>{f.status === 'scheduled' && <button className="btn" onClick={() => store.openModal({ kind: 'crewControl', flightId: f.id })}><Users /> Crew</button>}<button className="btn btn-primary" onClick={() => store.closeModal()}>Close</button></>}>
      <div className="small muted">{fmtDateTime(f.std)} · {ac?.reg ?? 'no aircraft'} · {f.kind !== 'revenue' ? `${capFirst(f.kind)} · ` : ''}{k?.title ?? ''}</div>
      <div className="lg-money mt-8">
        <div className="lg-bar"><span className="tiny">Revenue</span><i className="rev" style={{ width: `${(m.revenue / top) * 100}%` }} /><b className="num small">{money(m.revenue)}</b></div>
        <div className="lg-bar"><span className="tiny">Direct cost</span><i className="cost" style={{ width: `${(m.cost / top) * 100}%` }} /><b className="num small">{money(m.cost)}</b></div>
        <div className={`lg-profit ${m.profit >= 0 ? 'good' : 'bad'}`}><b className="num">{moneyDelta(m.profit)}</b><span className="tiny dim">this leg <Help title="Leg money">Revenue is the wet rate for the block hours, or the charter price shared over its legs. Direct cost is fuel, fees, maintenance and reserves. Crew pay, rent and overhead are not in it.</Help></span></div>
      </div>
      <div className="upper dim mt-12">Crew</div>
      <div className="lg-crew">
        {crew.length ? crew.map((c) => (
          <button key={c.id} className={`lg-seat ${isPilot(c.role) ? 'pilot' : ''}`} onClick={() => store.openModal({ kind: 'person', crewId: c.id })}>
            <CrewFace c={c} size={34} /><span className="tiny">{c.role}</span>
          </button>
        )) : <span className="small dim">No crew yet</span>}
      </div>
    </Modal>
  );
}

export function CompareModal({ offerIds }: { offerIds: string[] }) {
  const g = useGame();
  const os = offerIds.map((id) => g.offers[id]).filter(Boolean);
  const rows: [string, (o: (typeof os)[number]) => ReactNode, (o: (typeof os)[number]) => number][] = [
    ['Client', (o) => g.clients[o.clientId]?.name ?? '?', () => 0],
    ['Kind', (o) => archLabel(o), () => 0],
    ['Dates', (o) => { const [a, b] = offerDays(o); return `${fmtDay(a)} – ${fmtDay(b)}`; }, () => 0],
    ['Days', (o) => Math.max(1, Math.round((o.end - o.start) / 1440)), () => 0],
    ['Block hours', (o) => Math.round(o.estBH), (o) => o.estBH],
    ['Value', (o) => money(o.estValue), (o) => o.estValue],
    ['Per block hour', (o) => money(o.estBH ? o.estValue / o.estBH : 0), (o) => (o.estBH ? o.estValue / o.estBH : 0)],
    ['Risk', (o) => `${Math.round(Math.max(o.risk.payment, o.risk.disruption, o.risk.politics, o.risk.permit) * 100)} %`, (o) => -Math.max(o.risk.payment, o.risk.disruption, o.risk.politics, o.risk.permit)],
  ];
  return (
    <Modal title="Compare offers" icon={<FileSignature className="ico" />} onClose={() => store.closeModal()} size="wide">
      <div className="cmp-grid" style={{ gridTemplateColumns: `110px repeat(${os.length}, minmax(0, 1fr))` }}>
        <span />
        {os.map((o) => <button key={o.id} className="cmp-head ellipsis" onClick={() => store.openModal({ kind: 'offer', offerId: o.id })}>{o.title}</button>)}
        {rows.map(([label, show, rank]) => {
          const vals = os.map(rank);
          const best = Math.max(...vals);
          const scored = vals.some((v) => v !== vals[0]);
          return [
            <span key={label} className="tiny dim cmp-l">{label}</span>,
            ...os.map((o, n) => <span key={label + o.id} className={`small cmp-v ${scored && vals[n] === best ? 'best' : ''}`}>{show(o)}</span>),
          ];
        })}
      </div>
    </Modal>
  );
}
