// v0.30.8 deferred defects on the aircraft card: one chip each with a countdown bar to its MEL limit, tap for the
// fix options (book for the next night stop, fix now).

import { Wrench } from 'lucide-react';
import { DAY, fmtDay } from '../../engine/core/time';
import type { Aircraft, GameState } from '../../engine/core/types';
import { CAT_DAYS, DEFECTS, DEFECT, bookDefectFix, fixDefectNow, fixNowWhy, fixStation } from '../../engine/ops/defects';
import { Help } from './Help';
import { money } from '../format';
import { store } from '../store';

export function DefectChips({ g, ac }: { g: GameState; ac: Aircraft }) {
  const list = ac.defects ?? [];
  if (!list.length) return null;
  const why = fixNowWhy(g, ac);
  const mult = fixStation(g, ac).mult;
  return (
    <div className="fl-row small df-row">
      <span className="upper dim nowrap">MEL <Help title="Deferred defects">Faults the aircraft may fly with for a few days (Cat B 3 days, C 10, D 120). Each costs a little per flight or lowers the service. Book the fix for the next night stop (6 h at a station). On its last day it is fixed where the aircraft stands, at {DEFECT.rushMult} times the price and with a late departure.</Help></span>
      <div className="df-chips">
        {list.map((d) => {
          const D = DEFECTS[d.item];
          const left = Math.max(0, (d.due - g.now) / (CAT_DAYS[d.cat] * DAY));
          const days = Math.max(0, Math.ceil((d.due - g.now) / DAY));
          const tone = left < 0.25 ? 'bad' : left < 0.5 ? 'warn' : 'ok';
          return (
            <span key={d.id} className={`df-chip ${tone}`} title={`Due ${fmtDay(d.due)}`}>
              <Wrench aria-hidden />
              <span className="df-l">{D.label}</span>
              <span className="df-d num">{days}d</span>
              <i className="df-bar" style={{ width: `${left * 100}%` }} />
              {d.fixNext
                ? <button className="btn btn-xs btn-ghost" onClick={() => store.act((gg) => bookDefectFix(gg, ac.id, d.id, false), { toastOk: false })} title="Unbook">Booked</button>
                : <button className="btn btn-xs" onClick={() => store.act((gg) => bookDefectFix(gg, ac.id, d.id), { toastOk: false })} title="Fix on the next night stop">Book</button>}
              <button className="btn btn-xs btn-primary" disabled={!!why} title={why ?? `Fix now · ${money(D.fix * mult)}`} onClick={() => store.act((gg) => fixDefectNow(gg, ac.id, d.id))}>{money(D.fix * mult)}</button>
            </span>
          );
        })}
      </div>
    </div>
  );
}
