// Crew bases (crew/crewBase.ts): our bases with their crew, opening one where we fly most (near home), and moving crew
// to a base (volunteers marked; the others lose morale; a relocation allowance each).

import { Check, Hand, Home, MapPin, Plus, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { DAY } from '../../engine/core/time';
import type { GameState } from '../../engine/core/types';
import {
  allCrewBases, basedAt, baseMoveQuote, baseMoveRows, closeCrewBase, CREW_BASE, crewBaseCandidates, crewBases, moveToBase, openBaseBlock, openCost, openCrewBase,
} from '../../engine/crew';
import { Modal, Seg } from '../components/ui';
import { Help } from '../components/Help';
import { money } from '../format';
import { isPilotRole } from '../screens/screenLogic';
import { store, useGame } from '../store';

const city = (code: string) => AIRPORT_BY_CODE[code]?.city ?? code;

const HOW = `Crew live at their base: trips end there, and per diems and hotels are paid only away from it. Opening a base costs ${money(CREW_BASE.openCost)} and ${money(CREW_BASE.monthly)} a month. Trips are still planned from home, so crew based here fly the detachments stationed here and are flown to work that starts elsewhere. Only airports near home qualify.`;
const MOVE_HELP = `Each person moved gets ${money(CREW_BASE.relocation)} to relocate. Volunteers (the hand) are glad to go. Others lose morale. They finish the work they have, then fly to their new base.`;

type Group = 'all' | 'pilots' | 'cabin';

function MovePanel({ g, to }: { g: GameState; to: string }) {
  const [group, setGroup] = useState<Group>('all');
  const [from, setFrom] = useState<string>('any');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [more, setMore] = useState(false);
  const day = Math.floor(g.now / DAY);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => baseMoveRows(g, to), [g, to, day, Object.keys(g.crew).length]);
  const shown = rows.filter((r) => {
    const c = g.crew[r.id];
    if (!c) return false;
    if (group === 'pilots' && !isPilotRole(c.role)) return false;
    if (group === 'cabin' && isPilotRole(c.role)) return false;
    return from === 'any' || c.base === from;
  }).sort((a, b) => (a.why ? 1 : 0) - (b.why ? 1 : 0) || (b.glad ? 1 : 0) - (a.glad ? 1 : 0));
  const list = more ? shown : shown.slice(0, 40);
  const ids = [...picked].filter((id) => g.crew[id]);
  const q = baseMoveQuote(g, ids, to);
  const flip = (id: string) => {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicked(n);
  };
  const glad = shown.filter((r) => r.glad && !r.why);
  const move = () => {
    const r = store.act((gg) => (moveToBase(gg, ids, to)));
    if (r.ok) setPicked(new Set());
  };
  return (
    <div className="cb-move card">
      <div className="row between gap-8 wrap">
        <b>Move crew to {city(to)} <Help title="Moving crew">{MOVE_HELP}</Help></b>
        <div className="row gap-8 wrap">
          <Seg<Group> value={group} onChange={setGroup} options={[{ value: 'all', label: 'All' }, { value: 'pilots', label: 'Pilots' }, { value: 'cabin', label: 'Cabin' }]} />
          {allCrewBases(g).length > 2 && (
            <select className="select" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From base">
              <option value="any">Any base</option>
              {allCrewBases(g).filter((b) => b !== to).map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          )}
          <button className="btn btn-sm" onClick={() => setPicked(new Set(glad.map((r) => r.id)))} disabled={!glad.length}><Hand /> Volunteers {glad.length}</button>
        </div>
      </div>
      <div className="cb-people">
        {list.map((r) => {
          const c = g.crew[r.id];
          const on = picked.has(r.id);
          return (
            <button key={r.id} className={`cb-person ${on ? 'on' : ''}`} disabled={!!r.why} onClick={() => flip(r.id)} aria-pressed={on}>
              <span className={`rb-check ${on ? 'on' : ''}`} aria-hidden>{on && <Check />}</span>
              <span className={`sc-role r-${c.role}`}>{c.role}</span>
              <span className="ellipsis grow">{c.last}, {c.first}</span>
              {r.why ? <span className="tiny dim nowrap">{r.why}</span> : r.glad ? <span className="cb-glad" title="Would go gladly"><Hand /></span> : <span className="tiny bad nowrap">−{Math.abs(CREW_BASE.forced)}</span>}
            </button>
          );
        })}
        {!shown.length && <div className="small muted sc-pad">Nobody here.</div>}
        {shown.length > list.length && <button className="btn btn-ghost" onClick={() => setMore(true)}>Show all {shown.length}</button>}
      </div>
      <div className="row between gap-8 wrap cb-move-foot">
        <span className="small">{q.n ? <><b className="num">{q.n}</b> crew · <b className="num">{money(q.cost)}</b> · <span className="good">{q.glad} glad</span>{q.forced ? <> · <span className="bad">{q.forced} unhappy</span></> : null}</> : <span className="muted">Pick who moves</span>}</span>
        <button className="btn btn-primary" onClick={move} disabled={!q.n || g.company.cash < q.cost}><Users /> Move {q.n || ''}</button>
      </div>
    </div>
  );
}

export function CrewBaseModal() {
  const g = useGame();
  const bases = crewBases(g);
  const [to, setTo] = useState<string | null>(bases[0] ?? null);
  const day = Math.floor(g.now / DAY);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cands = useMemo(() => crewBaseCandidates(g), [g, day, bases.length]);
  const maxF = Math.max(1, ...cands.map((c) => c.flights));
  const home = g.company.homeBase;
  const card = (code: string) => {
    const b = basedAt(g, code);
    const isHome = code === home;
    return (
      <div key={code} className={`cb-base ${to === code ? 'on' : ''}`}>
        <button className="cb-base-main" onClick={() => setTo(code)} aria-pressed={to === code}>
          {isHome ? <Home className="sc-ico-s" /> : <MapPin className="sc-ico-s accent" />}
          <span className="col">
            <b>{city(code)} <span className="muted small">{code}</span></b>
            <span className="tiny muted">{isHome ? 'Home base' : `${money(CREW_BASE.monthly)} a month`}</span>
          </span>
          <span className="cb-count num"><Users className="sc-ico-s dim" /> {b.crew}{b.hires ? <span className="tiny muted"> +{b.hires}</span> : null}</span>
        </button>
        {!isHome && b.crew + b.hires + b.cadets === 0 && <button className="btn btn-sm btn-ghost" onClick={() => { store.act((gg) => closeCrewBase(gg, code)); if (to === code) setTo(null); }}>Close</button>}
      </div>
    );
  };
  return (
    <Modal title={<>Crew bases <Help title="Crew bases">{HOW}</Help></>} icon={<MapPin className="accent" />} size="wide" className="cb-modal" onClose={() => store.closeModal()} footer={<button className="btn" onClick={() => store.closeModal()}>Close</button>}>
      <div className="col gap-12">
        <div className="cb-bases">{[home, ...bases].map(card)}</div>
        {to && <MovePanel key={to} g={g} to={to} />}
        {bases.length < CREW_BASE.max && (
          <div className="cb-cands">
            <div className="small muted">{bases.length ? 'Open another base' : 'Open a base'} · where we fly from most, 60 days</div>
            {cands.length ? cands.map((c) => {
              const why = openBaseBlock(g, c.code);
              return (
                <div key={c.code} className={`cb-cand ${c.why ? 'off' : ''}`}>
                  <span className="cb-cand-name"><b>{city(c.code)}</b> <span className="muted small">{c.code}</span></span>
                  <span className="cb-flights" title={`${c.flights} flights`}><span style={{ width: `${(c.flights / maxF) * 100}%` }} /></span>
                  <span className="tiny num muted nowrap">{c.flights} · {c.tzH ? `${c.tzH} h` : 'same time'}</span>
                  {c.why ? <span className="tiny dim cb-why">{c.why}</span>
                    : <button className="btn btn-sm" disabled={!!why} data-tip={why ?? undefined} onClick={() => { const r = store.act((gg) => openCrewBase(gg, c.code)); if (r.ok) setTo(c.code); }}><Plus /> {money(openCost(g))}</button>}
                </div>
              );
            }) : <div className="small muted">No regular flying away from home yet.</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}
