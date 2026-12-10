// v0.28.4 Crew needed per type (Crew › People): one small card per fleet family, its full crews against the need and a
// meter per rank (captains, first officers, cabin) from the Planning view's numbers (sets.ts crewPlan). Red when short.
// A tap on a meter opens Move crew prefilled (short: crew move in, spare: crew move out); the type name opens Planning.

import { useMemo } from 'react';
import type { GameState, Role } from '../../engine/core/types';
import { crewPlan, crewRev, type FamilyPlan } from '../../engine/crew';
import { lockOf } from '../../engine/scenario';
import { store } from '../store';
import { fleetShort } from './crewPlanLogic';

interface Meter { key: string; label: string; role: Role; have: number; need: number; short: number }

/** CPT, FO and cabin (pursers and cabin crew together, pursers in cabin crew seats counted) of a family. Pure. */
export function needMeters(p: Pick<FamilyPlan, 'roles'>): Meter[] {
  const r = (x: Role) => p.roles.find((y) => y.role === x);
  const out: Meter[] = [];
  for (const role of ['CPT', 'FO'] as Role[]) {
    const x = r(role);
    if (x && (x.need || x.have)) out.push({ key: role, label: role, role, have: x.have, need: x.need, short: Math.max(0, -x.balance) });
  }
  const pur = r('PUR');
  const cc = r('CC');
  if ((pur?.need ?? 0) + (cc?.need ?? 0) + (pur?.have ?? 0) + (cc?.have ?? 0) > 0) {
    const short = Math.max(0, -(pur?.balance ?? 0)) + Math.max(0, -(cc?.balance ?? 0));
    // The rank to move: the one short, else cabin crew.
    const role: Role = (pur?.balance ?? 0) < 0 && (pur?.balance ?? 0) <= (cc?.balance ?? 0) ? 'PUR' : 'CC';
    out.push({ key: 'cab', label: 'Cabin', role, have: (pur?.have ?? 0) + (cc?.have ?? 0), need: (pur?.need ?? 0) + (cc?.need ?? 0), short });
  }
  return out;
}

export function CrewNeedStrip({ g, onPlan }: { g: GameState; onPlan: () => void }) {
  const day = Math.floor(g.now / 1440);
  const plans = useMemo(() => crewPlan(g), [g, day, crewRev(g), Object.keys(g.fleet).length]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!plans.length) return null;
  const lock = lockOf(g, 'training');
  return (
    <div className="cn-strip" aria-label="Crew needed per type">
      {plans.map((p) => {
        const short = p.setsComplete < p.setsNeeded;
        return (
          <div key={p.family} className={`cn-card ${short ? 'short' : ''}`}>
            <button className="cn-head" onClick={onPlan} aria-label={`${p.label}: ${Math.min(p.setsComplete, p.setsNeeded)} of ${p.setsNeeded} full crews. Open planning`}>
              <b className="ellipsis">{fleetShort(p.family, p.types.map((t) => t.typeId))}</b>
              <span className={`num small ${short ? 'bad' : 'good'}`}>{Math.min(p.setsComplete, p.setsNeeded)}/{p.setsNeeded}</span>
              <span className="tiny dim">crews</span>
            </button>
            <div className="cn-meters">
              {needMeters(p).map((m) => {
                const r = m.need ? m.have / m.need : 1;
                const tone = m.short ? 'bad' : r > 1.15 ? 'info' : 'good';
                return (
                  <button key={m.key} className={`cn-meter ${tone}`} disabled={!!lock} onClick={() => store.openModal({ kind: 'moveCrew', hint: { family: p.family, role: m.role } })}
                    aria-label={`${p.label} ${m.label}: ${m.have} of ${m.need}${m.short ? `, ${m.short} short` : ''}. Move crew`} title={m.short ? `${m.short} short. Tap to move crew in` : `${m.have - m.need} spare. Tap to move crew`}>
                    <span className="cn-lbl tiny">{m.label}</span>
                    <span className="cn-bar"><span style={{ width: `${Math.min(100, r * 100)}%` }} /></span>
                    <span className={`cn-num tiny num ${m.short ? 'bad' : ''}`}>{m.short ? `−${m.short}` : m.have > m.need ? `+${m.have - m.need}` : '✓'}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
