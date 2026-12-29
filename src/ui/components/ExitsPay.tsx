// Exits round UI pieces: the 5-square meter, a person's pay step chart, the four ways out compared (person card and
// Crew › Pay), the pay scale table and the union card. Short labels; the why behind a '?'. Courses round: cabin crew
// and pursers show one flat rate each (the two rates side by side), not a step chart.

import '../../styles/acmi/exits.css';
import { DoorOpen, Gavel, HandCoins, Handshake, Megaphone, Scissors } from 'lucide-react';
import { useMemo, useState, type ComponentType } from 'react';
import { BAL } from '../../engine/core/balance';
import { DAY, fmtDate, fmtDay } from '../../engine/core/time';
import type { CrewMember, ExitKind, GameState, Role } from '../../engine/core/types';
import {
  costMeter, crewRev, crewUtilisation, EXIT_LABEL, EXIT_ORDER, exitOptions, flatPay, letGo, noticeMeter, payScaleTable, scaleBase, scaleSteps, settleUnion, stepIndex, teamMeter, unionMeter, unionPayroll, unionView, yearsServed, type ExitOption, type UnionOption,
} from '../../engine/crew';
import { Help } from './Help';
import { unionNames } from '../../engine/crew/union';
import { RankMark } from './RankMark';
import { store } from '../store';

const k = (v: number) => (v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M` : v >= 1000 ? `$${Math.round(v / 1000)}K` : `$${Math.round(v)}`);
const usd = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0');

/** Five squares, `n` filled; tone colours the filled ones. */
export function Squares({ n, tone = 'accent', label }: { n: number; tone?: 'good' | 'warn' | 'bad' | 'accent'; label?: string }) {
  return (
    <span className={`xp-sq ${tone}`} role="img" aria-label={label ?? `${n} of 5`}>
      {[0, 1, 2, 3, 4].map((i) => <i key={i} className={i < n ? 'on' : ''} />)}
    </span>
  );
}

/** A level's tone: 0–1 good, 2–3 warn, 4–5 bad (cost, notice, union risk). */
const levelTone = (n: number): 'good' | 'warn' | 'bad' => (n <= 1 ? 'good' : n <= 3 ? 'warn' : 'bad');

// ---------- pay steps ----------

const YEARS_WORD = (y: number) => (y === 0 ? 'Start' : `${y} yr`);

/** The cabin's two flat rates as bars, the person's own lit (and pay they kept above it). */
function FlatRateChart({ g, c }: { g: GameState; c: CrewMember }) {
  const rate = (r: Role) => scaleSteps(g, r, scaleBase(g, { role: r, ratings: c.ratings }))[0].pay;
  const rows = (['CC', 'PUR'] as Role[]).map((r) => ({ r, pay: rate(r) }));
  const max = Math.max(c.salary, ...rows.map((x) => x.pay));
  return (
    <div className="xp-steps">
      <div className="row between small">
        <span className="muted">Pay</span>
        <span className="num"><b>{usd(c.salary)}</b><span className="dim"> a month · flat rate</span></span>
      </div>
      <div className="xp-flat" role="img" aria-label={`Flat rate: cabin crew ${usd(rows[0].pay)}, purser ${usd(rows[1].pay)}`}>
        {rows.map((x) => (
          <span key={x.r} className={`xp-flat-row ${x.r === c.role ? 'on' : ''}`}>
            <em>{x.r === 'CC' ? 'Cabin crew' : 'Purser'}</em>
            <span className="xp-flat-track"><span style={{ width: `${(x.pay / max) * 100}%` }} /></span>
            <b className="num">{usd(x.pay)}</b>
          </span>
        ))}
      </div>
      <div className="tiny muted">{c.payKeep ? `Kept above the rate: ${usd(c.salary)}. ` : ''}Same for everyone in the rank. Union deals raise it.</div>
    </div>
  );
}

/** A person's pay scale as small bars, their step lit; the next step's date (cabin crew: the flat rate). */
export function PayStepChart({ g, c }: { g: GameState; c: CrewMember }) {
  if (flatPay(c.role)) return <FlatRateChart g={g} c={c} />;
  const base = scaleBase(g, c);
  const steps = scaleSteps(g, c.role, base);
  const yrs = yearsServed(g.now, c.hired);
  const at = stepIndex(yrs);
  const max = Math.max(...steps.map((s) => s.pay), c.salary);
  const min = Math.min(...steps.map((s) => s.pay)) * 0.85;
  // The next step that pays more than they earn now (pay kept above the scale waits for one).
  const ni = steps.findIndex((s, i) => i > at && s.pay > c.salary);
  const nextAt = ni < 0 ? null : c.hired + steps[ni].years * 365.25 * DAY;
  return (
    <div className="xp-steps">
      <div className="row between small">
        <span className="muted">Pay</span>
        <span className="num"><b>{usd(c.salary)}</b><span className="dim"> a month · step {at + 1} of {steps.length}</span></span>
      </div>
      <div className="xp-bars" role="img" aria-label={`Pay step ${at + 1} of ${steps.length}`}>
        {steps.map((s, i) => (
          <span key={s.years} className={`xp-bar ${i === at ? 'on' : i < at ? 'past' : ''}`} title={`${YEARS_WORD(s.years)}: ${usd(s.pay)}`}>
            <span style={{ height: `${Math.max(8, ((s.pay - min) / (max - min)) * 100)}%` }} />
            <em>{YEARS_WORD(s.years)}</em>
          </span>
        ))}
      </div>
      <div className="tiny muted">
        {c.payKeep ? 'Kept above the scale. ' : ''}
        {nextAt !== null ? `Next rise ${fmtDate(nextAt)}: ${usd(steps[ni].pay)}` : 'Top step'}
      </div>
    </div>
  );
}

// ---------- the four ways out ----------

const EXIT_ICON: Record<ExitKind, ComponentType<{ className?: string }>> = { probation: DoorOpen, dismissal: Gavel, redundancy: Scissors, package: HandCoins };

const EXIT_SHORT: Record<ExitKind, string> = { probation: 'Probation', dismissal: 'Dismissal', redundancy: 'Redundancy', package: 'Package' };

function ExitRow({ o, act, sub }: { o: ExitOption; act?: () => void; sub?: string }) {
  const Icon = EXIT_ICON[o.kind];
  const teamTone = o.team > 0 ? 'good' : o.team < 0 ? 'bad' : 'accent';
  const note = sub ?? (o.ok ? null : o.why);
  return (
    <div className={`xp-ex-row ${o.ok ? '' : 'off'}`} role="row">
      <span className="xp-ex-way"><Icon className="xp-ico" /><b className="ellipsis" title={EXIT_LABEL[o.kind]}>{EXIT_SHORT[o.kind]}</b></span>
      <span className="xp-ex-m"><Squares n={o.meters.cost} tone={levelTone(o.meters.cost)} label={`Cost ${o.meters.cost} of 5`} /><em className="num">{o.cost ? k(o.cost) : '$0'}</em></span>
      <span className="xp-ex-m"><Squares n={o.meters.notice} tone={levelTone(o.meters.notice)} label={`Notice ${o.meters.notice} of 5`} /><em className="num">{o.noticeDays} d</em></span>
      <span className="xp-ex-m"><Squares n={o.meters.team} tone={teamTone} label={`Team morale ${o.meters.team} of 5`} /><em className="num">{o.team ? signed(o.team) : '0'}</em></span>
      <span className="xp-ex-m"><Squares n={o.meters.union} tone={levelTone(o.meters.union)} label={`Union risk ${o.meters.union} of 5`} /><em className="num">{o.union ? `+${o.union}` : '0'}</em></span>
      <span className="xp-ex-act">{o.ok && act && <button className="btn btn-sm xp-ex-btn" onClick={act}>{o.kind === 'redundancy' || o.kind === 'package' ? 'Group' : 'Choose'}</button>}</span>
      {note && <span className="tiny muted xp-ex-note">{note}</span>}
    </div>
  );
}

const ExitHead = () => (
  <div className="xp-ex-row xp-ex-th tiny upper dim" role="row">
    <span>Way out</span><span>Cost</span><span title="Notice">Days</span><span>Team</span><span>Union</span><span />
  </div>
);

/** The person card's ways out: the four compared, and probation or dismissal done from here (with a confirm). */
export function ExitTable({ g, c }: { g: GameState; c: CrewMember }) {
  const [ask, setAsk] = useState<ExitKind | null>(null);
  // The utilisation (surplus, last in first out) once a game day and crew change, not every frame.
  const day = Math.floor(g.now / DAY);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const u = useMemo(() => crewUtilisation(g), [g, day, crewRev(g)]);
  const opts = exitOptions(g, c.id, u);
  const sure = ask ? opts.find((o) => o.kind === ask) : undefined;
  const act = (o: ExitOption) => () => (o.kind === 'probation' || o.kind === 'dismissal' ? setAsk(o.kind) : store.navigate('crew', { view: 'use' }));
  return (
    <div className="xp-ex" role="table" aria-label="Ways out">
      <ExitHead />
      {opts.map((o) => <ExitRow key={o.kind} o={o} act={act(o)} />)}
      {sure && (
        <div className="xp-ex-sure small">
          <span className="grow">{EXIT_LABEL[sure.kind]}: last day {fmtDay(sure.leaves - DAY)}{sure.cost ? `, ${k(sure.cost)} now` : ', nothing to pay'}.</span>
          <button className="btn btn-sm btn-ghost" onClick={() => setAsk(null)}>Cancel</button>
          <button className="btn btn-sm btn-danger" onClick={() => { store.act((gg) => letGo(gg, c.id, sure.kind as 'probation' | 'dismissal')); setAsk(null); }}>Give notice</button>
        </div>
      )}
    </div>
  );
}

/** Crew › Pay: the four ways out in general (typical numbers for a cabin crew member with 2 years). */
export function ExitCompare() {
  const E = BAL.exits;
  const pay = 2000;
  const typical = (kind: ExitKind): ExitOption => {
    const months = kind === 'probation' ? 0 : kind === 'dismissal' ? E.dismissal.severanceMonths : kind === 'redundancy' ? Math.max(1, (E.redundancy.daysPerYear / 30) * 2) : (E.redundancy.daysPerYear / 30) * 2 + E.package.sizes[1].months;
    const days = kind === 'probation' ? E.probation.noticeDays : kind === 'dismissal' ? E.dismissal.noticeDays : kind === 'redundancy' ? 60 : E.package.noticeDays;
    const team = kind === 'probation' ? E.probation.morale : kind === 'dismissal' ? E.dismissal.moraleGood : kind === 'redundancy' ? -6 : 0;
    const union = kind === 'dismissal' ? E.dismissal.unionRisk : kind === 'redundancy' ? E.redundancy.unionRisk : 0;
    return { kind, ok: true, why: null, cost: pay * months, months, noticeDays: days, leaves: 0, team, union, meters: { cost: costMeter(months), notice: noticeMeter(days), team: teamMeter(team), union: unionMeter(union) } };
  };
  const when: Record<ExitKind, string> = { probation: 'First 6 months', dismissal: 'After a final warning', redundancy: 'Surplus, newest first', package: 'Offered to a group' };
  return (
    <div className="xp-ex" role="table" aria-label="Ways out compared">
      <ExitHead />
      {EXIT_ORDER.map((kind) => (
        <ExitRow key={kind} o={typical(kind)} sub={when[kind]} />
      ))}
    </div>
  );
}

// ---------- the pay scale ----------

const ROLE_WORD: Record<Role, string> = { CPT: 'Captain', FO: 'First officer', PUR: 'Purser', CC: 'Cabin crew' };

/** Every rank's steps, the people on each step as a dot strip. */
export function PayScaleTable({ g }: { g: GameState }) {
  const rows = payScaleTable(g, (c) => scaleBase(g, c));
  const years = BAL.payScale.years;
  return (
    <div className="xp-scale" role="table" aria-label="Pay scales">
      <div className="xp-sc-row xp-sc-th tiny upper dim" role="row">
        <span>Rank</span>
        {years.map((y) => <span key={y} className="num">{YEARS_WORD(y)}</span>)}
      </div>
      {rows.map((r) => {
        const most = Math.max(1, ...r.onStep);
        // Courses round: one flat rate, the same from the first day.
        if (r.flat) return (
          <div key={`${r.role}:${r.base}`} className="xp-sc-row small" role="row">
            <span className="xp-sc-who"><RankMark role={r.role} /><span className="xp-ex-name"><span className="ellipsis">{ROLE_WORD[r.role]}</span><span className="tiny dim">Flat rate</span></span></span>
            <span className="xp-sc-flat" title={`${r.people} people`}>
              <span className="xp-sc-band" />
              <b className="num">{(r.steps[0].pay / 1000).toFixed(2)}K</b>
            </span>
          </div>
        );
        return (
          <div key={`${r.role}:${r.base}`} className="xp-sc-row small" role="row">
            <span className="xp-sc-who"><RankMark role={r.role} /><span className="xp-ex-name"><span className="ellipsis">{ROLE_WORD[r.role]}</span>{r.label !== 'All types' && <span className="tiny dim">{r.label === 'Widebody' ? 'Widebody' : 'Narrowbody'}</span>}</span></span>
            {r.steps.map((s, i) => (
              <span key={s.years} className="xp-sc-cell num" title={`${r.onStep[i]} people`}>
                <b>{(s.pay / 1000).toFixed(s.pay >= 10_000 ? 1 : 2)}K</b>
                <span className="xp-sc-heat"><span style={{ width: `${(r.onStep[i] / most) * 100}%` }} /></span>
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}

// ---------- the union ----------

/** A strike risk as five squares (20 points a square). */
export const RiskSquares = ({ risk }: { risk: number }) => <Squares n={Math.min(5, Math.ceil(risk / 20))} tone={risk >= 60 ? 'bad' : risk >= 30 ? 'warn' : 'good'} label={`Strike risk ${risk}%`} />;

/** An option's three meters: cost (a share of the payroll), morale, strike risk. */
export function UnionMeters({ o, payroll }: { o: UnionOption; payroll: number }) {
  const share = payroll ? (o.cost / payroll) * 100 : 0;
  return (
    <span className="xp-um">
      <span className="xp-um-m"><em>Cost</em><Squares n={o.cost ? Math.min(5, Math.max(1, Math.round(share))) : 0} tone={levelTone(Math.round(share))} /><b className="num">{o.cost ? `${k(o.cost)}/mo` : '$0'}</b></span>
      <span className="xp-um-m"><em>Morale</em><Squares n={Math.min(5, Math.abs(o.morale))} tone={o.morale >= 0 ? 'good' : 'bad'} /><b className="num">{signed(o.morale)}</b></span>
      <span className="xp-um-m"><em>Strike</em><RiskSquares risk={o.risk} /><b className="num">{o.risk}%</b></span>
    </span>
  );
}

/** The cabin's flat rate for a rank now (agreements included). */
const cabinRate = (g: GameState, r: Role) => scaleSteps(g, r, scaleBase(g, { role: r, ratings: ['A320'] }))[0].pay;

const PHASE: Record<string, string> = { calm: 'Agreement in force', talks: 'Talks open', ballot: 'Strike ballot', strikeCalled: 'Strike called', strike: 'On strike' };

/** The union card: the agreement, the next talks, the risk, settle when it is open. */
export function UnionCard({ g }: { g: GameState }) {
  const v = unionView(g);
  const unions = unionNames(g);
  const u = v.state;
  const hot = v.phase !== 'calm';
  const when = v.phase === 'calm' ? `Talks ${fmtDay(v.next)}` : v.phase === 'talks' ? `Answer by ${fmtDay(v.next)}` : v.phase === 'ballot' ? `Ballot ${fmtDay(v.next)}` : v.phase === 'strikeCalled' ? `Strike ${fmtDay(v.next)}` : `Back ${fmtDay(v.next)}`;
  const talks = v.phase === 'talks' ? g.decisions.find((d) => d.kind === 'unionTalks') : undefined;
  return (
    <section className={`card xp-union ${hot ? 'hot' : ''}`} aria-label="Union">
      <div className="lv-head">
        {hot ? <Megaphone className="sc-ico bad" aria-hidden /> : <Handshake className="sc-ico" aria-hidden />}
        <h3>Unions</h3>
        <span className={`badge ${v.phase === 'calm' ? '' : v.phase === 'talks' ? 'warn' : 'bad'}`}>{PHASE[v.phase]}</span>
        <span className="grow" />
        <Help title="Union talks">
          <p>Pilots ({unions[0]}) and cabin crew ({unions[1]}) agree pay with the company every two years.</p>
          <p>A deal raises the pilot scales and the cabin's two flat rates.</p>
          <p>A refusal can lead to a strike ballot. A strike is announced two weeks ahead and lasts a day. Half the cabin crew at base stay home.</p>
          <p>Redundancies and dismissals raise the risk. It eases each month.</p>
          <p>You can settle any time before a strike ends.</p>
        </Help>
      </div>
      <div className="xp-u-grid">
        <div className="xp-u-tile"><span className="tiny upper dim">Strike risk</span><RiskSquares risk={u.risk} /><b className="num">{u.risk}%</b></div>
        <div className="xp-u-tile"><span className="tiny upper dim">Agreed so far</span><b className="num">{v.risePct ? `+${v.risePct}%` : 'None'}</b><span className="tiny muted">{u.leaveDays ? `+${u.leaveDays} leave days` : `${u.round} deal${u.round === 1 ? '' : 's'}`}</span></div>
        <div className="xp-u-tile"><span className="tiny upper dim">Next</span><b>{when}</b></div>
      </div>
      <div className="xp-u-rates tiny muted" aria-label="Cabin flat rates">
        <span>Cabin flat rates</span>
        {(['CC', 'PUR'] as Role[]).map((r) => <span key={r} className="xp-u-rate"><RankMark role={r} /><b className="num">{usd(cabinRate(g, r))}</b></span>)}
      </div>
      {talks && <button className="btn btn-primary" onClick={() => store.openModal({ kind: 'decision', decisionId: talks.id })}>Open the talks</button>}
      {v.settle && v.phase !== 'talks' && (
        <div className="xp-u-settle">
          <UnionMeters o={v.settle} payroll={unionPayroll(g)} />
          <button className="btn btn-primary" onClick={() => store.act((gg) => settleUnion(gg))}>Settle: {v.settle.pct}% rise</button>
        </div>
      )}
      {!!u.log?.length && (
        <div className="xp-u-log tiny muted">
          {[...u.log].reverse().slice(0, 3).map((l) => <span key={`${l.at}:${l.what}`}>{fmtDay(l.at)} · {l.what === 'rise' ? `${l.pct}% rise` : l.what === 'trade' ? `${l.pct}% and leave` : l.what === 'refuse' ? 'Refused' : l.what === 'strike' ? 'Strike' : l.what === 'settle' ? 'Settled' : 'Ballot fell short'}</span>)}
        </div>
      )}
    </section>
  );
}
