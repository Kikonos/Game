// Recurrent checks (crew/recurrent.ts): the 12-month strip on the person sheet and the Crew › People chip with its
// list. Colour carries the state: done green, due or booked amber, lapsed or failed red. Words behind the "?".

import '../../styles/acmi/checks.css';
import { ClipboardCheck } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { DAY, fmtDay } from '../../engine/core/time';
import type { CheckKind, CrewMember, GameState } from '../../engine/core/types';
import { CHECK_LABEL, checkFails, checkStrip, checksSummary, crewName, crewRev, type CheckRow, type StripMark } from '../../engine/crew';
import { store } from '../store';
import { Help } from './Help';
import { PopBox, usePopover } from './Term';

const MON = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const SHORT: Record<CheckKind, string> = { opc: 'Sim', line: 'Line', cc: 'Safety' };
const MARK_WORD: Record<Exclude<StripMark, null>, string> = { done: 'done', fail: 'failed', booked: 'booked', due: 'due', lapsed: 'lapsed' };

export const CHECKS_HELP = (
  <>
    <p>EASA rules. Pilots take a simulator check every 6 months and a line check every 12. Cabin crew take safety training every 12 months.</p>
    <p>Crew control books the sim or ground day on a free day at home. A line check is flown on a normal trip with a check captain on board.</p>
    <p>A lapsed or failed check grounds the person until it is done. Their flights go to others.</p>
    <p>Green done. Amber due or booked. Red lapsed or failed.</p>
  </>
);

/** The 12-month strip on the person sheet: a row per check, months 5 back to 6 ahead. */
export function ChecksStrip({ g, c }: { g: GameState; c: CrewMember }) {
  const s = useMemo(() => checkStrip(g, c), [g, c, Math.floor(g.now / DAY), c.chk]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s.rows.length) return null;
  const fails = checkFails(c, g.now);
  return (
    <div className="ck-strip" role="table" aria-label="Recurrent checks, 12 months">
      <div className="ck-row ck-head" role="row" aria-hidden>
        <span className="ck-lbl tiny dim">Checks <Help title="Recurrent checks">{CHECKS_HELP}</Help></span>
        {s.months.map((m, i) => <span key={m} className={`ck-m tiny ${i === 5 ? 'now' : ''}`}>{MON[m % 12]}</span>)}
      </div>
      {s.rows.map((r) => (
        <div key={r.kind} className="ck-row" role="row">
          <span className="ck-lbl small">{SHORT[r.kind]}</span>
          {r.marks.map((x, i) => (
            <span key={i} className={`ck-cell ${x ?? ''} ${i === 5 ? 'now' : ''}`} role="cell" aria-label={x ? `${CHECK_LABEL[r.kind]} ${MARK_WORD[x]}` : undefined} title={x ? `${CHECK_LABEL[r.kind]}: ${MARK_WORD[x]}` : undefined} />
          ))}
        </div>
      ))}
      {fails > 0 && <div className="tiny bad">{fails} failed in 12 months</div>}
    </div>
  );
}

const ROW_TONE: Record<CheckRow['state'], string> = { ok: 'good', due: 'warn', booked: 'warn', lapsed: 'bad' };
function rowWhen(r: CheckRow): string {
  if (r.state === 'lapsed') return r.day !== undefined ? `grounded to ${fmtDay(r.day + 720)}` : 'grounded';
  if (r.day !== undefined) return `on ${fmtDay(r.day + 720)}`;
  return r.kind === 'line' ? `next trip · to ${fmtDay(r.exp - 1)}` : `to ${fmtDay(r.exp - 1)}`;
}

/**
 * Crew › People: "Checks: 3 due, 0 lapsed", tap for the list. bmxkpujhafabz (the box opened off the left edge, cut at
 * "ecks", over the page): placed on the page by PopBox, under the chip or above it, whole on the screen on every device.
 */
export function ChecksChip({ g }: { g: GameState }) {
  const [open, toggle, close] = usePopover();
  const ref = useRef<HTMLButtonElement>(null);
  // (The words open inside the box: a second box would close this one.)
  const [why, setWhy] = useState(false);
  const day = Math.floor(g.now / DAY);
  const s = useMemo(() => checksSummary(g), [g, day, crewRev(g)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!Object.keys(g.crew).length) return null;
  const tone = s.lapsed ? 'bad' : s.due ? 'warn' : 'good';
  return (
    <>
      <button ref={ref} className={`btn ck-chip ${tone}`} onClick={toggle} aria-expanded={open} aria-label={`Checks: ${s.due} due, ${s.lapsed} lapsed`}>
        <ClipboardCheck />
        <span className="ck-chip-l">Checks</span>
        <span className={`ck-n num ${s.due ? 'warn' : 'off'}`} title="Due this month">{s.due}</span>
        <span className={`ck-n num ${s.lapsed ? 'bad' : 'off'}`} title="Lapsed">{s.lapsed}</span>
      </button>
      {open && ref.current && (
        <PopBox anchor={ref.current} onClose={close} label="Checks" className="ck-pop">
          <div className="row between"><b>Checks</b><button className={`help-q ${why ? 'on' : ''}`} aria-label="Recurrent checks: what it means" aria-expanded={why} onClick={() => setWhy(!why)}>?</button></div>
          {why && <div className="small help-body ck-why">{CHECKS_HELP}</div>}
          <div className="ck-sum">
            <span className={`ck-tile ${s.due ? 'warn' : 'off'}`}><b className="num">{s.due}</b><span className="tiny">due</span></span>
            <span className={`ck-tile ${s.booked ? 'warn' : 'off'}`}><b className="num">{s.booked}</b><span className="tiny">booked</span></span>
            <span className={`ck-tile ${s.lapsed ? 'bad' : 'off'}`}><b className="num">{s.lapsed}</b><span className="tiny">lapsed</span></span>
            <span className={`ck-tile ${s.fails ? 'bad' : 'off'}`}><b className="num">{s.fails}</b><span className="tiny">failed</span></span>
          </div>
          <div className="ck-list">
            {s.rows.slice(0, 60).map(({ crewId, row }) => {
              const c = g.crew[crewId];
              return (
                <button key={`${crewId}:${row.kind}`} className="ck-item" onClick={() => { close(); store.openPerson(crewId); }}>
                  <span className={`ck-dot ${ROW_TONE[row.state]}`} aria-hidden />
                  <span className={`sc-role r-${c.role}`}>{c.role}</span>
                  <span className="ellipsis grow small">{crewName(c)}</span>
                  <span className="tiny muted nowrap">{SHORT[row.kind]} · {rowWhen(row)}</span>
                </button>
              );
            })}
            {!s.rows.length && <div className="small muted">All current.</div>}
            {s.rows.length > 60 && <div className="tiny dim">and {s.rows.length - 60} more</div>}
          </div>
        </PopBox>
      )}
    </>
  );
}
