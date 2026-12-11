// Records round: crew of the month (engine/crew/crewMonth.ts). The month's nominees side by side, each with their grade
// and record bars for that month; a tap on 'Pick' gives the bonus. Opens from its Inbox message. Lazy chunk.

import '../../styles/acmi/records.css';
import { Trophy } from 'lucide-react';
import { flag } from '../../data/countries';
import { BAL } from '../../engine/core/balance';
import { fmtDate, fmtMonth } from '../../engine/core/time';
import { awardOpen, pickCrewOfMonth } from '../../engine/crew/crewMonth';
import { crewName } from '../../engine/crew/generate';
import { recordOf } from '../../engine/crew/record';
import { GradeMark, RecordBars } from '../components/RecordCard';
import { Help } from '../components/Help';
import { RankMark } from '../components/RankMark';
import { Modal } from '../components/ui';
import { money } from '../format';
import { ROLE_LABEL } from '../screens/screenLogic';
import { store, useGame } from '../store';

export default function CrewMonthModal() {
  const g = useGame();
  const aw = g.crewAward;
  const close = () => store.closeModal();
  const A = BAL.records.award;
  if (!aw) {
    return (
      <Modal title="Crew of the month" icon={<Trophy className="cm-trophy" />} onClose={close}>
        <p className="muted">No choice open now. The next one comes at the month end.</p>
      </Modal>
    );
  }
  const open = awardOpen(g);
  const pick = (id: string) => {
    const r = store.act((gg) => pickCrewOfMonth(gg, id));
    if (r.ok) close();
  };
  return (
    <Modal size="wide" title={`Crew of the month · ${fmtMonth(aw.mk)}`} icon={<Trophy className="cm-trophy" />} onClose={close}>
      <div className="col gap-12">
        <div className="row gap-8 wrap">
          <span className="chip sc-chip good">Bonus {money(A.usd)}</span>
          <span className="chip sc-chip good">Morale +{A.morale}</span>
          <span className="chip sc-chip good">Their fleet +{A.colleagues}</span>
          <span className="grow" />
          <span className="small dim">{aw.picked ? 'Picked' : open ? `Open to ${fmtDate(aw.until)}` : 'Closed'}</span>
          <Help title="Crew of the month">
            <p>The best records of the month, for crew who flew at least {A.minLegs} legs.</p>
            <p>Your pick gets a bonus and a lift in morale. Their fleet's crews get a small lift too.</p>
            <p>No pick: it closes after {A.days} days. Nothing happens.</p>
          </Help>
        </div>
        <div className="cm-list">
          {aw.ids.map((id) => {
            const c = g.crew[id];
            if (!c) return null;
            const r = recordOf(g, id, { upTo: aw.mk, months: 1 });
            const won = aw.picked === id;
            return (
              <div key={id} className={`cm-card ${won ? 'on' : ''}`}>
                <div className="cm-who">
                  <GradeMark grade={r.grade} size="small" />
                  <div className="col" style={{ minWidth: 0 }}>
                    <span className="row gap-4" style={{ minWidth: 0 }}><span aria-hidden>{flag(c.nationality)}</span><button className="cm-name" onClick={() => store.openPerson(id)}>{crewName(c)}</button><RankMark role={c.role} /></span>
                    <span className="tiny dim ellipsis">{ROLE_LABEL[c.role]} · {c.ratings[0]} · {r.legs} legs</span>
                  </div>
                </div>
                <RecordBars r={r} compact />
                {won ? <span className="badge good cm-pick"><Trophy className="rec-chip-ico" />Crew of the month</span>
                  : <button className="btn btn-sm cm-pick" disabled={!open} onClick={() => pick(id)}><Trophy /> Pick</button>}
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
