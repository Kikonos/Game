// Hire crew (B5): role, type family, base, count; quote (cost, ready date) from crew.hireQuote.
// v0.7.2: cabin crew (PUR/CC) take up to 3 types as tick boxes (price and joining time grow per type); pilots keep one rating.

import { Check, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { CAT_C_QUAL } from '../../data/catC';
import { catCCity, catCOfPattern } from '../../engine/crew/airportQual';
import { ACMI_TYPES_LIST, type RatingFamily } from '../../data/acmiTypes';
import { typeOf } from '../../engine/core/perf';
import { DAY, fmtDate, fmtDay } from '../../engine/core/time';
import type { GameState, Role } from '../../engine/core/types';
import { allCrewBases, crewBases, entryPay, hireCrew, hireQuote, type HireRequest, staffing } from '../../engine/crew';
import { crewTypeBlock } from '../../engine/leasing';
import { Modal, Seg, Stepper } from '../components/ui';
import { Help } from '../components/Help';
import { money } from '../format';
import { KV } from '../screens/common';
import { isPilotRole, ROLE_LABEL, ROLES } from '../screens/screenLogic';
import { store, useGame } from '../store';
import { lockOf } from '../../engine/scenario';
import { LockNote } from '../components/Locked';

/** Families flown or on order first, then the rest of the catalogue; v0.24 the ones we may crew before the others. */
function families(g: GameState): RatingFamily[] {
  const fleet = [...new Set(Object.values(g.fleet).map((a) => typeOf(a.typeId).family))];
  const all = [...new Set(ACMI_TYPES_LIST.map((t) => t.family))];
  const list = [...fleet, ...all.filter((f) => !fleet.includes(f))];
  return [...list.filter((f) => !crewTypeBlock(g, f)), ...list.filter((f) => crewTypeBlock(g, f))];
}

/** v0.24 the '?' by the type field: why some types are greyed out. */
export const AOC_TYPE_NOTE = 'Crew train on our manuals for the type: OM-B, MEL and the training programme. They exist once the type is on our AOC, or its variation is filed (Company › Ladder › Add a type). Widebody operations brings the first widebody type.';

function bases(g: GameState): string[] {
  // Home and our crew bases (crew/crewBase.ts) first, then the stations of our detachments.
  const out = allCrewBases(g);
  for (const d of Object.values(g.deployments)) if (!out.includes(d.base)) out.push(d.base);
  return out;
}

/** Tick-box names for cabin crew types. */
export const FAMILY_TICK: Record<RatingFamily, string> = {
  A320: 'A320 family', B737: '737', 'B757/767': '757/767', 'A330/340': 'A330/A340', B777: '777', B787: '787', A350: 'A350', A380: 'A380', B747: '747',
};
/** Short names for a quote line: 'A320 + A330'. */
const famShort = (f: RatingFamily) => FAMILY_TICK[f].replace(' family', '').replace('/A340', '');
const MAX_TYPES = 3;
/** v0.22 the '?' notes of the hire and round-up dialogs: one text each (they used to be lines at the foot of both). */
export const JOIN_NOTE = 'Cabin crew join in about a week. Pilots take 5–9 weeks: notice periods, checks and line training.';
export const EXTRA_TYPE_NOTE = 'Cabin crew can hold up to 3 types. Each extra type adds half the hiring cost and about 3 days of training.';

export function HireModal({ role: role0, family: fam0, base: base0, count: count0 }: { role?: Role; family?: RatingFamily; base?: string; count?: number }) {
  const g = useGame();
  const fams = families(g);
  const [role, setRole] = useState<Role>(role0 ?? 'CC');
  const [family, setFamily] = useState<RatingFamily>(fam0 ?? fams[0] ?? 'A320');
  // v0.7.2: the cabin crew's ticked types (the first is the primary family).
  const [ticked, setTicked] = useState<RatingFamily[]>([fam0 ?? fams[0] ?? 'A320']);
  const [base, setBase] = useState(base0 ?? g.company.homeBase);
  const [count, setCount] = useState(Math.max(1, Math.min(30, Math.round(count0 ?? 1))));
  const pilot = isPilotRole(role);
  // v0.26 captains for work at a Category C airport: qualified for it during their induction.
  const catC = [...new Set([...Object.values(g.contracts).filter((k) => k.status === 'active' || k.status === 'signed'), ...Object.values(g.offers).filter((o) => o.status === 'open')].flatMap((k) => catCOfPattern(k.pattern)))];
  const [quals, setQuals] = useState<string[]>(() => Object.values(g.contracts).filter((k) => k.status === 'active' || k.status === 'signed').flatMap((k) => catCOfPattern(k.pattern)));
  const qual = role === 'CPT' ? quals.filter((x) => catC.includes(x)) : [];
  const req: HireRequest = pilot ? { role, family, base, count, ...(qual.length ? { airports: qual } : {}) } : { role, family: ticked[0], base, count, families: ticked };
  const q = hireQuote(g, req);
  const lines = staffing(g);
  const shown = pilot ? [family] : ticked;
  // v0.12.1 B757/767: widebody pay while a 767 is in the fleet.
  // Exits round: a new hire starts on the scale's entry step (courses round: cabin crew on the flat rate).
  const salary = entryPay(g, role, req.family);
  const days = Math.max(1, Math.round((q.readyAt - g.now) / DAY));
  const tick = (f: RatingFamily) => {
    if (ticked.includes(f)) { if (ticked.length > 1) setTicked(ticked.filter((x) => x !== f)); }
    else if (ticked.length < MAX_TYPES) setTicked([...ticked, f]);
  };
  const pickRole = (r: Role) => {
    // Switching between pilots and cabin keeps the type in front.
    if (isPilotRole(r) && !pilot) setFamily(ticked[0]);
    if (!isPilotRole(r) && pilot && !ticked.includes(family)) setTicked([family]);
    setRole(r);
  };
  // v0.24 a type not on our AOC (no variation filed) cannot be crewed: the reason under the field, Hire off.
  const blocked = pilot ? crewTypeBlock(g, family) : ticked.map((f) => crewTypeBlock(g, f)).find(Boolean) ?? null;
  const anyBlocked = fams.some((f) => crewTypeBlock(g, f));
  const hire = () => {
    const res = store.act((gg) => hireCrew(gg, req));
    if (res.ok) store.closeModal();
  };
  const who = pilot ? `${count} ${ROLE_LABEL[role].toLowerCase()}${count === 1 ? '' : 's'}` : `${count} ${role === 'PUR' ? `purser${count === 1 ? '' : 's'}` : 'cabin crew'}`;
  return (
    <Modal title="Hire crew" icon={<UserPlus className="accent" />} onClose={() => store.closeModal()} footer={
      <>
        <button className="btn" onClick={() => store.closeModal()}>Cancel</button>
        <button className="btn btn-primary" onClick={hire} disabled={g.company.cash < q.cost || !!lockOf(g, 'hiring', { count }) || !!blocked}><UserPlus /> Hire {count} for {money(q.cost)}</button>
      </>
    }>
      <div className="col gap-16">
        {/* v0.15 a scenario's hiring allowance. */}
        <LockNote why={lockOf(g, 'hiring', { count })} />
        <div className="field">
          <label>Role</label>
          <div className="sc-seg-wrap"><Seg<Role> value={role} onChange={pickRole} options={ROLES.map((r) => ({ value: r, label: r }))} /></div>
          <div className="small muted">{ROLE_LABEL[role]}{pilot ? ' · one type rating' : ' · up to 3 aircraft types'}</div>
        </div>
        {pilot ? (
          <div className="grid-2">
            <div className="field">
              <label>Type rating{anyBlocked && <> <Help title="Types not on our AOC">{AOC_TYPE_NOTE}</Help></>}</label>
              <select className="select" value={family} onChange={(e) => setFamily(e.target.value as RatingFamily)}>
                {fams.map((f) => <option key={f} value={f} disabled={!!crewTypeBlock(g, f) && f !== family}>{f}{crewTypeBlock(g, f) ? ' · not on our AOC' : ''}</option>)}
              </select>
            </div>
            <BaseField g={g} base={base} setBase={setBase} />
          </div>
        ) : (
          <>
            <div className="field">
              <label>Aircraft types <span className="dim">({ticked.length} of {MAX_TYPES})</span> <Help title="Aircraft types">{EXTRA_TYPE_NOTE}{anyBlocked && <><br /><br />{AOC_TYPE_NOTE}</>}</Help></label>
              <div className="hm-ticks" role="group" aria-label="Aircraft types">
                {fams.map((f) => {
                  const on = ticked.includes(f);
                  const full = !on && ticked.length >= MAX_TYPES;
                  const noAoc = !on && !!crewTypeBlock(g, f);
                  return (
                    <button key={f} className={`chip hm-tick ${on ? 'on' : ''}`} aria-pressed={on} disabled={full || noAoc} onClick={() => tick(f)} data-tip={noAoc ? 'Not on our AOC' : full ? 'Up to 3 types' : undefined}>
                      <span className="hm-box" aria-hidden>{on && <Check />}</span>{FAMILY_TICK[f]}
                    </button>
                  );
                })}
              </div>
              {ticked.length >= MAX_TYPES && <div className="tiny dim">Up to 3 types: untick one to pick another.</div>}
            </div>
          </>
        )}
        {role === 'CPT' && catC.length > 0 && (
          <div className="field">
            <label>Airport qualification <Help title="Category C airports">Some airports (mountains, wind shear, a very high runway) need a briefing and a simulator session before a captain flies there. Ticked: done during the induction, {money(CAT_C_QUAL.cost)} each.</Help></label>
            <div className="hm-ticks" role="group" aria-label="Airport qualification">
              {catC.map((code) => {
                const on = quals.includes(code);
                return (
                  <button key={code} className={`chip hm-tick ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setQuals(on ? quals.filter((x) => x !== code) : [...quals, code])}>
                    <span className="hm-box" aria-hidden>{on && <Check />}</span>{catCCity(code)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {/* Right under the type, so a phone shows why Hire is off without scrolling. */}
        {blocked && <div className="small warn">{blocked}.</div>}
        <div className="row between gap-16">
          <div className="row gap-16">
            <div className="field"><label>How many</label><Stepper value={count} min={1} max={30} onChange={setCount} /></div>
            {!pilot && <BaseField g={g} base={base} setBase={setBase} />}
          </div>
          <div className="col hm-cover">
            {shown.map((f) => {
              const what = role;
              const l = lines.find((x) => x.family === f && x.role === role);
              if (!l) return <div key={f} className="small muted">{famShort(f)} {what}: none in the fleet</div>;
              return <div key={f} className={`small ${l.have + (l.covered ?? 0) < l.need ? 'warn' : 'muted'}`}>{famShort(f)} {what}: {l.have} of {l.need} needed{l.shared ? ` (${l.shared} also on another type)` : ''}{l.covered ? ` · ${l.covered} filled by spare pursers` : ''}</div>;
            })}
          </div>
        </div>
        {pilot ? (
          <KV rows={[
            ['Hiring cost', money(q.cost)],
            [<>Ready to fly <Help title="When they join">{JOIN_NOTE} They join at {base}.</Help></>, `${fmtDate(q.readyAt)} (about ${days} day${days === 1 ? '' : 's'})`],
            ['Salary', `${money(salary)} / month each`],
          ]} />
        ) : (
          <div className="hm-quote">
            <b>{who} · {ticked.map(famShort).join(' + ')} · {money(q.cost)} · join {fmtDay(q.readyAt)} (about {days} day{days === 1 ? '' : 's'}) <Help title="When they join">{JOIN_NOTE} They join at {base}.</Help></b>
            <div className="small muted">Salary {money(salary)} / month each · flat rate</div>
          </div>
        )}
        {q.beyondPool > 0 && <div className="small warn">The market has few rated {req.family} {role} free: {q.beyondPool} of these come through an agency (+{money(q.fee)} fee) and take longer to join.</div>}
      </div>
    </Modal>
  );
}

function BaseField({ g, base, setBase }: { g: GameState; base: string; setBase: (b: string) => void }) {
  return (
    <div className="field">
      <label>Base</label>
      <select className="select" value={base} onChange={(e) => setBase(e.target.value)}>
        {bases(g).map((b) => <option key={b} value={b}>{b}{b === g.company.homeBase ? ' (home)' : crewBases(g).includes(b) ? ' (crew base)' : ''}</option>)}
      </select>
    </div>
  );
}
