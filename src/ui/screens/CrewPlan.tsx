// v0.7.4 Crew planning (Crew screen, third view): per aircraft type family the crew SETS needed, complete now and with
// the joiners, a clean per-role table and one verdict line; Round up opens the hire flow pre-filled with exactly the
// crew that complete the sets. The People view keeps a one-line summary per family that links here.

import { AlertTriangle, CalendarClock, Check, ChevronDown, ChevronUp, GraduationCap, CirclePause, UserPlus, Mountain } from 'lucide-react';
import { useState } from 'react';
import type { RatingFamily } from '../../data/acmiTypes';
import type { GameState } from '../../engine/core/types';
import { awayOnDryLease, crewGapsSoon, type SoonGap, crewPeakCard, crewPlan, familyMoves, type FamilyMove, crewUtilisation, deploymentSets, planHoldLine, familyName, peakForecast, peakGroups, peakId, roundTargets, setWords, UTIL_TYPICAL, type FamilyPlan } from '../../engine/crew';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { fmtDay } from '../../engine/core/time';
import { runAction } from '../components/ProblemCard';
import { typeOf } from '../../engine/core/perf';
import { Term } from '../components/Term';
import { Help } from '../components/Help';
import { store } from '../store';
import { baseDay, isPilotRole } from './screenLogic';
import { PEAK_LINES, PEAK_WHY, peakShown, perAircraftText, planSentence, setsWhyLines } from './crewPlanLogic';
import { lockOf } from '../../engine/scenario';
import { LockNote } from '../components/Locked';
import { useClassPlanWarmup } from '../modals/ClassPlanModal';

const ROLE_WORD: Record<string, string> = { CPT: 'Captains', FO: 'First officers', PUR: 'Pursers', CC: 'Cabin crew' };
/** v0.22 the '?' on the Have column: where crew rated on two fleets are counted (it used to be a bracket on every line). */
const DUAL_NOTE = 'They count once: in the fleet they were hired for, and as backup in the other. When their own fleet has all it needs, the spare ones count where they are needed.';

/**
 * Crew types held with no aircraft of them flying (converted ahead, or left over): idle but paid. `leased`: every
 * aircraft of the type is away on a dry lease (v0.8), so the crew wait for its return.
 */
function idleTypes(g: GameState, plans: FamilyPlan[]): { family: RatingFamily; pilots: number; cabin: number; leased: boolean }[] {
  const flown = new Set(plans.map((p) => p.family));
  const away = new Set(Object.values(g.fleet).filter((ac) => awayOnDryLease(g, ac)).map((ac) => typeOf(ac.typeId).family));
  const idle = new Map<RatingFamily, { pilots: number; cabin: number }>();
  for (const c of Object.values(g.crew)) {
    for (const f of c.ratings) {
      if (flown.has(f)) continue;
      const x = idle.get(f) ?? { pilots: 0, cabin: 0 };
      if (isPilotRole(c.role)) x.pilots++;
      else x.cabin++;
      idle.set(f, x);
    }
  }
  return [...idle].map(([family, x]) => ({ family, ...x, leased: away.has(family) }));
}

/** One family: sets, the verdict, the role table and the round-up buttons. */
/**
 * v0.27.2 the player (bmx88grky7uf1): "Revert to the old Crew planning panel, this one is too confusing." The v0.24
 * card is back (sets needed, complete now, with joiners, one bar, the verdict and the role table); v0.27's hire hold
 * stays as one line under the verdict.
 */
/** v0.30.3 one converting line: '4 CPT to the 777 · from 9 Oct', '4 CPT from the 737 · fly it 19 Nov', '9 FO to CPT · by 16 Oct'. */
function moveWords(g: GameState, m: FamilyMove): string {
  const day = baseDay(g, m.at);
  if (m.dir === 'hire') return `${m.n} ${m.role} hired · ${m.n === 1 ? 'joins' : 'last joins'} ${day}`;
  if (m.dir === 'up') return `${m.n} ${m.role} → ${m.to} · ${m.at <= g.now ? 'done' : `by ${day}`}`;
  if (m.dir === 'out') return `${m.n} ${m.role} → ${m.other ?? 'another type'} · ${m.at <= g.now ? 'in class' : `from ${day}`}`;
  return `${m.n} ${m.role} from ${m.other ?? 'another type'} · flying ${day}`;
}

/** v0.30.4 'Not enough pilots soon: 4 CPT 1 to 7 Oct · 6 FO 1 to 10 Oct.' */
function soonWords(g: GameState, xs: SoonGap[]): string {
  return xs.map((x) => `${x.short} ${x.role} ${baseDay(g, x.from)} to ${baseDay(g, x.to - 1)}`).join(' · ');
}

function FamilyCard({ g, p, lock, trainLock, booked, held, moves, soon }: { g: GameState; p: FamilyPlan; lock?: string | null; trainLock?: string | null; booked?: string | null; held?: string | null; moves?: FamilyMove[]; soon?: SoonGap[] }) {
  const t = roundTargets(p);
  const short = p.setsComplete < p.setsNeeded;
  const pct = (n: number) => `${Math.min(100, (n / Math.max(1, p.setsNeeded)) * 100)}%`;
  return (
    <div className={`card cp-card ${short ? 'short' : ''}`}>
      <div className="row between gap-8 cp-head">
        {/* v0.14 why N per aircraft, what limits them, who fills which seats (three short lines); v0.22 behind the '?'. */}
        <span className="row gap-8"><b className="cp-name">{p.label}</b>
          <Help title="How crew sets work">{setsWhyLines(p).map((l) => <p key={l}>{l}</p>)}</Help>
        </span>
        <span className="small muted">{p.types.map((x) => `${x.short} ×${x.aircraft}`).join(' · ')}</span>
      </div>
      {/* v0.28.1 the player (bmxde3sg2jwcc): "Why is each type info huge? Make them compact again." The three numbers
          sit in one row with a thin bar, the table rows are tight, and the crew shared with other fleets are one chip
          (the lines behind its '?'). */}
      <div className="cp-sets cp-tight">
        <span className="cp-stat"><span className="tiny dim">Need</span><b className="num">{p.setsNeeded}</b><span className="tiny muted">{perAircraftText(p.setsNeeded, p.aircraft, p.setsPerAircraft)}/ac</span></span>
        <span className="cp-stat"><span className="tiny dim">Now</span><b className={`num ${p.setsNow < p.setsNeeded ? 'warn' : ''}`}>{p.setsNow}</b></span>
        <span className="cp-stat"><span className="tiny dim">With joiners</span><b className={`num ${short ? 'warn' : 'good'}`}>{p.setsComplete}</b>{p.limiting && <span className="tiny muted">{p.limiting} short</span>}</span>
        <span className="cp-bar" aria-hidden>
          <span className="cp-bar-now" style={{ width: pct(p.setsNow) }} />
          <span className="cp-bar-join" style={{ width: pct(p.setsComplete) }} />
        </span>
      </div>
      <div className={`small cp-verdict ${short && !held ? 'warn' : 'good'}`}>{p.verdict}</div>
      {soon && soon.length > 0 && (
        <div className="small bad row gap-4 cp-soon"><AlertTriangle className="sc-ico-s" /> Not enough pilots soon: {soonWords(g, soon)}
          <Help title="Not enough pilots soon"><p>Day by day for the next 4 weeks: the flying against the pilots free to fly it. Hires count from the day they join.</p><p>Hiring now arrives too late. Sub-charter or delay those flights in Crew Control.</p></Help>
        </div>
      )}
      {/* v0.27 no hire while idle crew cover the gap: said in one line, the why behind '?'. */}
      {held && (
        <div className="small muted row gap-4 cp-hold"><CirclePause className="sc-ico-s" /> {held}
          <Help title="No need to hire yet"><p>Idle: under {UTIL_TYPICAL.idle28} h flown in 28 days. Crew with nothing on the roster for 28 days fill the gap first.</p></Help>
        </div>
      )}
      <table className="cp-table cp-tight">
        <thead>
          <tr><th>Role</th><th>Have{(p.alsoRated.length > 0 || p.backupFrom.length > 0) && <> <Help title="Crew rated on two fleets">{DUAL_NOTE}</Help></>}</th><th>Need</th><th>Joining</th><th>Converting <Help title="Converting"><p>In: crew in a type change class onto this fleet, or on a command or purser course here. They count in the rank and fleet they will fly.</p><p>Out: crew leaving for a class on another fleet, or up a rank. They no longer count here.</p></Help></th><th>Off</th><th>Short / over</th></tr>
        </thead>
        <tbody>
          {p.roles.map((r) => (
            <tr key={r.role}>
              <td><b>{r.role}</b> <span className="tiny muted cp-role-w">{ROLE_WORD[r.role]}</span></td>
              <td className="num">{r.shared ? <span className="tiny muted cp-shared" title={`${r.shared} shared with another fleet`}>{r.shared} shared</span> : null}{r.have}</td>
              <td className="num">{r.need}</td>
              <td className="num">{r.joining - r.convIn || '–'}</td>
              <td className="num cp-conv">{r.convIn > 0 && <span className="good">+{r.convIn}</span>}{r.convIn > 0 && r.convOut > 0 && ' '}{r.convOut > 0 && <span className="warn">−{r.convOut}</span>}{!r.convIn && !r.convOut && '–'}</td>
              <td className="num">{r.away || '–'}</td>
              <td className={`num ${r.balance < 0 ? 'warn' : r.balance > 0 ? 'muted' : 'good'}`}>
                {r.covered > 0 && <span className="tiny muted cp-shared">{coverWords(r).trim()}</span>}
                {r.balance < 0 ? `short ${-r.balance}` : r.balance > 0 ? `+${r.balance}` : 'exact'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row gap-6 cp-notes tiny muted">
        <span><Term id="crewSet">One set</Term>: {p.types.map((x) => `${p.types.length > 1 ? `${x.short} ` : ''}${setWords(x.set)}`).join(' · ')}{p.augmented ? ' · plus a third pilot on long days' : ''}</span>
        {(p.alsoRated.length > 0 || p.backupFrom.length > 0) && (
          <span className="cp-pill">{sharedChip(p)}
            <Help title="Crew rated on two fleets">
              {p.alsoRated.map((b) => <p key={`a${b.family}`}>{b.spill ? `${backupWho(b)} hired for the ${b.label} also rated here. Counted here.` : `${backupWho(b)} also rated on the ${b.label}. Counted here.`}</p>)}
              {p.backupFrom.map((b) => <p key={`f${b.family}`}>{b.spill ? `${backupWho(b)} hired here also rated on the ${b.label}. Counted in the ${b.label}.` : `${backupWho(b)} from the ${b.label} also rated here. Counted in the ${b.label}.`}</p>)}
            </Help>
          </span>
        )}
        {p.clientCabin > 0 && <span className="cp-pill"><Term id="dampLease">Mixed crew</Term> {p.clientCabin} client cabin</span>}
        {p.dryLeased > 0 && <span className="cp-pill" data-tip={p.dryKept ? 'Back within 6 months: its crew are kept and counted' : 'Away for longer: the lessee’s crews fly it'}>{p.dryLeased} dry-leased out{p.dryKept ? ' · crew kept' : ''}</span>}
      </div>
      {moves && moves.length > 0 && (
        <div className="row gap-6 cp-moves tiny">
          {moves.map((m) => <span key={`${m.dir}${m.role}${m.other ?? m.to}`} className={`cp-pill cp-mv ${m.dir}`}>{m.dir === 'out' ? '−' : '+'} {moveWords(g, m)}</span>)}
        </div>
      )}
      {booked && <div className="tiny muted cp-backup">{booked}</div>}
      {/* v0.15 a scenario's hiring allowance. */}
      <LockNote why={lock} />
      <div className="row gap-8 cp-actions">
        {t.complete !== null ? (
          <button className={`btn btn-sm ${held ? '' : 'btn-primary'}`} onClick={() => store.openModal({ kind: 'roundUp', family: p.family, target: t.complete! })}><UserPlus /> Hire to complete {t.complete} sets</button>
        ) : (
          // v0.14 a complete family: a quiet 'Sets complete' and the round-up as a small secondary button.
          <span className="small good row gap-4 cp-done"><Check className="sc-ico-s" /> Sets complete</span>
        )}
        {t.complete === null && t.next !== null && (
          <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'roundUp', family: p.family, target: t.next! })}><UserPlus /> Round up to {t.next} sets</button>
        )}
        {t.complete === null && t.next === null && (
          <button className="btn btn-ghost btn-sm" onClick={() => store.openModal({ kind: 'roundUp', family: p.family, target: t.spare })}>Add a spare set</button>
        )}
        {/* v0.23 train the crew we have onto this type: the class planner. */}
        <button className={`btn btn-sm cp-classes ${trainLock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'classPlan', family: p.family })} disabled={!!trainLock} data-tip={trainLock ?? undefined}><GraduationCap /> Plan classes</button>
        {/* v0.27.2 the player: bulk Category C airport training for this type's captains. */}
        <button className={`btn btn-sm btn-ghost ${trainLock ? 'locked' : ''}`} onClick={() => store.openModal({ kind: 'airportQual', family: p.family })} disabled={!!trainLock} data-tip={trainLock ?? undefined}><Mountain /> Airports (Cat C)</button>
      </div>
    </div>
  );
}

/** v0.11.2 seniors in junior seats: 'with 2 PUR' on the cabin crew row, '2 in CC seats' on the pursers' row. */
function coverWords(r: { role: string; covered: number }): string {
  if (r.role === 'CC') return ` with ${r.covered} PUR`;
  return ` ${r.covered} in CC seats`;
}

/** v0.28.1 one chip for the crew shared with other fleets: '↔ 757/767 · 79'. */
function sharedChip(p: FamilyPlan): string {
  const fams = [...new Set([...p.alsoRated, ...p.backupFrom].map((b) => b.label))];
  const n = [...p.alsoRated, ...p.backupFrom].reduce((s, b) => s + b.cabin + b.pilots, 0);
  return `↔ ${fams.join(', ')} · ${n} shared`;
}

/** '3 cabin crew' / '2 pilots and 3 cabin crew'. */
function backupWho(b: { cabin: number; pilots: number }): string {
  const parts = [b.pilots ? `${b.pilots} pilot${b.pilots === 1 ? '' : 's'}` : '', b.cabin ? `${b.cabin} cabin crew` : ''].filter(Boolean);
  return parts.join(' and ');
}

/**
 * Peak-staffing round: the busy months ahead short of crew (crew/forecast.ts), shown only when there is a gap. One
 * short line each (bmxi1b1w24vte People, bmxkazb4aet70 Planning too: the four-line card took the screen), the card
 * behind "Details" in its "?". Planning (`full`) lists every one; People the serious first, two and "+N more".
 */
export function PeakHeadsUp({ g, full }: { g: GameState; full?: boolean }) {
  const [open, setOpen] = useState(false);
  const groups = peakGroups(peakForecast(g));
  if (!groups.length) return null;
  const rows = groups.map((xs) => ({ xs, id: peakId(xs[0].month, xs[0].family), serious: xs.some((x) => x.serious) }));
  const { shown, more } = peakShown(rows, !!full, open);
  return (
    <div className="cp-peak cp-peak-s" aria-label="Busy months ahead">
      {shown.map(({ xs, id, serious }) => {
        const card = crewPeakCard(g, id);
        if (!card) return null;
        const hire = card.actions[0];
        const Ico = serious ? AlertTriangle : CalendarClock;
        return (
          <div key={id} className={`cp-peak-line${serious ? ' serious' : ''}`}>
            <Ico className="sc-ico-s cp-peak-ico" aria-hidden />
            <span className="small cp-peak-text">{card.what}<span className="muted cp-peak-by"> · hire by {fmtDay(Math.min(...xs.map((x) => x.hireBy)))}</span></span>
            <Help title="Busy month ahead">
              <p>{PEAK_WHY}</p>
              <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'problem', subject: card.subject })}>Details</button>
            </Help>
            {hire && <button className="btn btn-sm" onClick={() => runAction(g, hire)}><UserPlus /> {hire.label}</button>}
          </div>
        );
      })}
      {(more > 0 || (open && rows.length > PEAK_LINES)) && (
        <button className="btn btn-ghost btn-sm cp-peak-more" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronUp /> : <ChevronDown />} {open ? 'Fewer' : `${more} more`}
        </button>
      )}
    </div>
  );
}

export function CrewPlanView({ g }: { g: GameState }) {
  const plans = crewPlan(g);
  const idle = idleTypes(g, plans);
  // v0.27 every card's gauge reads the idle crew (Utilisation's under-15-h count).
  const u = crewUtilisation(g);
  const mv = familyMoves(g);
  const soon = crewGapsSoon(g);
  // v0.23.1 the planner for the card most likely opened, worked out in idle time (Plan classes then opens at once).
  useClassPlanWarmup(g, plans.map((p) => p.family), !!lockOf(g, 'training'));
  return (
    <div className="cp-view">
      <PeakHeadsUp g={g} full />
      {!plans.length && <div className="small muted">No aircraft in the fleet yet.</div>}
      <div className="cp-grid">
        {plans.map((p) => <FamilyCard key={p.family} g={g} p={p} moves={mv.get(p.family)} soon={soon.filter((x) => x.family === p.family)} lock={lockOf(g, 'hiring')} trainLock={lockOf(g, 'training')} held={p.setsComplete < p.setsNeeded ? planHoldLine(g, p, u) : null} />)}
      </div>
      {idle.length > 0 && (
        <div className="small muted cp-idle">
          {idle.map((x) => `${familyName(x.family)}: ${x.pilots ? `${x.pilots} pilot${x.pilots === 1 ? '' : 's'}` : ''}${x.pilots && x.cabin ? ' and ' : ''}${x.cabin ? `${x.cabin} cabin crew` : ''} hold it; ${x.leased ? 'its aircraft are away on dry lease' : 'no aircraft of it in the fleet'}`).join(' · ')}
        </div>
      )}
    </div>
  );
}

/** People view: one plain sentence per fleet ('A320: 2 of 5 full crews · short 6 cabin crew'), tap → Planning. */
/**
 * Rotations round (v0.16.4): one line per crew set on station, so the player sees the rotations as they run: "Set 2 at
 * Hamburg: 23 of 35 days · home 7 Jun", and under it who went home early and why.
 */
export function DeploymentStrip({ g }: { g: GameState }) {
  const lines = deploymentSets(g);
  if (!lines.length) return null;
  // Two deployments at one station (two aircraft): each line names its aircraft.
  const perBase = new Map<string, Set<string>>();
  for (const l of lines) perBase.set(l.base, (perBase.get(l.base) ?? new Set()).add(l.deploymentId));
  const regOf = (id: string) => g.fleet[g.deployments[id]?.aircraftId ?? '']?.reg;
  return (
    <div className="cp-deploy">
      <div className="tiny dim">On station · crews rotate every {g.company.policies.rotationWeeks} weeks <Help title="Crews on station">Days off are spent at the hotel. A set stays to the end when the deployment ends within a week of its change.</Help></div>
      <div className="cp-strip">
        {lines.map((l) => {
          const city = AIRPORT_BY_CODE[l.base]?.city ?? l.base;
          return (
            <div key={`${l.deploymentId}:${l.set}`} className={`cp-chip static ${l.crew ? '' : 'short'}`}>
              <span className="cp-line">
                <b>Set {l.set + 1} at {city}{(perBase.get(l.base)?.size ?? 0) > 1 && regOf(l.deploymentId) ? ` · ${regOf(l.deploymentId)}` : ''}</b>
                <span>{l.crew ? `${l.day} of ${l.of} days · home ${fmtDay(l.home)}` : `not crewed yet · ${l.of}-day tour to ${fmtDay(l.home)}`}</span>
                {l.early.map((e) => <span key={e.name} className="tiny warn">{e.name} goes home early: {e.why}</span>)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function PlanStrip({ g, onOpen }: { g: GameState; onOpen: () => void }) {
  const plans = crewPlan(g);
  if (!plans.length) return null;
  return (
    <div className="cp-strip">
      {plans.map((p) => {
        const short = p.setsComplete < p.setsNeeded;
        // v0.14 one sentence (was the label, 'n of m sets' and the shortfall as role codes).
        const text = planSentence(p);
        const cut = text.indexOf(': ');
        return (
          <button key={p.family} className={`cp-chip ${short ? 'short' : ''}`} onClick={onOpen} aria-label={`${text}. Open crew planning`}>
            <span className="cp-line"><b>{text.slice(0, cut)}</b><span className={short ? 'warn' : 'good'}>{text.slice(cut + 1)}</span></span>
          </button>
        );
      })}
    </div>
  );
}
