// Company (B5): reputation, approvals (apply, progress), policies and goals; competitors for context.
// v0.7: the Ladder across the top (Ladder.tsx); IOSA and DG stay below as other approvals. DESIGN.md §6.3.

import { AocTypes } from './company/AocTypes';
import { Award, BadgeCheck, Building2, CalendarDays, ChevronRight, Flag as FlagIcon, Medal, Palette, Plane, Settings2, ShieldCheck, Target, Users } from 'lucide-react';
import { rivalSummary, standing, STANDING_NAME } from '../../engine/contracts';
import { BAL } from '../../engine/core/balance';
import { fmtDate } from '../../engine/core/time';
import type { BuyBackMode, GameState, PmLevel, Policies } from '../../engine/core/types';
import { artFor } from '../../data/acmiTypes';
import { APPROVALS, applyApproval, approvalBlocker, GOALS, liveryOf, paintStatus, PM_LABEL, PM_LEVELS, pmLevel, pmProgress, pmQuote, setFleetLivery, setPmLevel, setPolicies, type ApprovalDef } from '../../engine/ops';
import { moraleSummary, policyPreview } from '../../engine/crew';
import { AircraftArt } from '../components/AircraftArt';
import { ScenarioPanel } from '../modals/ScenarioModals';
import { TailBadge } from '../components/Logo';
import { Bar, Card, Seg, Stepper, Tabs, Toggle } from '../components/ui';
import { Help } from '../components/Help';
import { money } from '../format';
import { store, useGame } from '../store';
import { ScreenHead, useRenderCount } from './common';
import { LadderCard } from './Ladder';
import { SafetyCard } from './Safety';
import { RivalsView } from './Rivals';
import { TeamView } from './Team';
import { AchievementsView } from './Achievements';
import { achievementsView, headsView } from '../../engine/ops';
import { ScreenHint } from '../components/ScreenHint';
import { PrestigeCard } from './company/PrestigeCard';
import { FactChips, Ring, StatTile, TickChips } from '../components/Visual27';
import { goalOrder, type GoalTile } from './company/companyVisual';

type View = 'overview' | 'team' | 'rivals' | 'achievements';

/** v0.8 company standing (§1.6): three static steps, what this one brings, what is missing for the next. */
export function StandingCard({ g }: { g: GameState }) {
  const st = standing(g);
  return (
    <Card title="Standing" icon={<Medal className="ico" />} sub={st.text}>
      <div className="v8-tiers" role="img" aria-label={`Standing: ${st.name}`}>
        {([0, 1, 2] as const).map((t) => (
          <span key={t} className={`v8-tier ${t === st.tier ? 'on' : t < st.tier ? 'past' : ''}`}>{STANDING_NAME[t]}</span>
        ))}
      </div>
      <div className="mt-8"><TickChips items={st.effects} /></div>
      {st.progress.length > 0 && (
        <div className="col gap-8 mt-8">
          {st.progress.map((p) => (
            <div key={p.label} className="v8-prog">
              <div className="row between small"><span className="muted">{p.label}</span><span className={`num ${p.have >= p.need ? 'good' : ''}`}>{p.have} / {p.need}</span></div>
              <Bar value={p.need ? p.have / p.need : 1} size="thin" tone={p.have >= p.need ? 'good' : undefined} />
            </div>
          ))}
        </div>
      )}
      {st.next && <div className="small mt-8"><span className="muted">Still needed:</span> {st.next}</div>}
    </Card>
  );
}

/** v0.7: approvals outside the Ladder (IOSA, DG). */
const OTHER = new Set(['iosa', 'dg']);

function Reputation({ g }: { g: GameState }) {
  const r = g.company.reputation;
  const row = (label: string, v: number, tip: string) => (
    <div className="sc-rep">
      <div className="row between"><span className="row gap-8"><b>{label}</b><Help title={label}>{tip}</Help></span><span className="num">{Math.round(v)}</span></div>
      <Bar value={v / 100} tone={v >= 60 ? 'good' : v >= 40 ? 'warn' : 'bad'} />
    </div>
  );
  return (
    <div className="col gap-12">
      {row('Reliable', r.reliable, 'On-time departures, completed programmes and legal crews raise it. AOGs, cancellations and sub-charters lower it.')}
      {row('Clean', r.clean, 'Humanitarian and repatriation work raise it. Deportation and other sensitive flying lower it.')}
    </div>
  );
}

function apply(a: ApprovalDef) {
  store.openModal({
    kind: 'confirm', title: `Apply for ${a.name}?`, confirm: `Apply for ${money(a.cost)}`,
    body: `${a.desc} Costs ${money(a.cost)} and takes about ${a.days} days.`,
    onConfirm: () => store.act((g) => applyApproval(g, a.id)),
  });
}

function Approvals({ g }: { g: GameState }) {
  const c = g.company;
  return (
    <div className="sc-list">
      {APPROVALS.filter((a) => OTHER.has(a.id)).map((a) => {
        const held = c.approvals.includes(a.id);
        const p = c.pendingApprovals.find((x) => x.id === a.id);
        const block = held || p ? null : approvalBlocker(g, a.id);
        const prog = p ? Math.min(1, Math.max(0, (g.now - p.started) / Math.max(1, p.done - p.started))) : 0;
        return (
          <div key={a.id} className="sc-list-row">
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row gap-8"><b>{a.name}</b><Help title={a.name}>{a.desc}</Help>{held && <span className="badge good"><BadgeCheck /> Held</span>}{p && <span className="badge info">In progress</span>}</div>
              {p && (
                <div className="row gap-8 small mt-8"><Bar value={prog} size="thin" /><span className="nowrap dim">ready {fmtDate(p.done)}</span></div>
              )}
              {block && <div className="tiny warn">{block}</div>}
            </div>
            {!held && !p && (
              <div className="right nowrap">
                <div className="num"><b>{money(a.cost)}</b></div>
                <div className="tiny dim">{a.days} days</div>
              </div>
            )}
            {!held && !p && <button className="btn" disabled={!!block} onClick={() => apply(a)}>Apply</button>}
          </div>
        );
      })}
    </div>
  );
}

const signedK = (v: number) => `${v >= 0 ? '+' : '−'}${money(Math.abs(v))}`;

/**
 * v0.6: one-line morale / cost effect of a policy (policyPreview, pure): the current setting against the market
 * standard, or at the market standard what the next step up would do.
 */
function effect(g: GameState, market: Partial<Policies>, up: Partial<Policies>, label: string, morale: (p: Policies) => string | null): string {
  const p = g.company.policies;
  const atMarket = (Object.keys(market) as (keyof Policies)[]).every((k) => p[k] === market[k]);
  const other = atMarket ? up : market;
  const pv = policyPreview(g, other);
  const sign = atMarket ? 1 : -1;
  const dT = Math.round(sign * (pv.target - pv.targetNow) * 10) / 10;
  // No closed month yet: estimate from the crew on the books instead of the (empty) finance history.
  const dC = g.finance.history.length ? sign * (pv.costPerMonth - pv.costNow) : sign * (estPolicyCost(g, { ...p, ...other }) - estPolicyCost(g, p));
  const parts: string[] = [];
  const m = morale(atMarket ? { ...p, ...up } : p);
  if (m) parts.push(m);
  else if (dT) parts.push(`Morale target ${dT > 0 ? '+' : '−'}${Math.abs(dT)}`);
  if (Math.abs(dC) >= 500) parts.push(`≈ ${signedK(dC)}/month`);
  if (!parts.length) return atMarket ? 'Market standard' : '';
  return atMarket ? `${label}: ${parts.join(' · ')}` : `${parts.join(' · ')} vs market`;
}

/** v0.24 the '?' of the maintenance programme row. */
export const PM_NOTE = 'Low is the approved minimum: checks at their intervals, small defects deferred under the MEL. Medium adds daily and weekly checks and fixes defects at the night stop. High is a full reliability programme: parts that fail most are changed before they fail, engines are trend-monitored, and a spares pool and a reliability engineer support the fleet. Each step costs more per block hour plus a monthly fee per aircraft. The effect builds over about six weeks, and the technical reliability the Ladder reads is a 90- or 180-day record, so it climbs over months.';

/** v0.24 the line under the maintenance programme row: what the level costs and does (vs Low), and when in full. */
function pmEffect(g: GameState): string {
  const level = pmLevel(g);
  const q = pmQuote(g, level === 'low' ? 'high' : level);
  const parts = [`AOGs −${q.aogLess} %`, `delays −${q.delayLess} %`, `defects −${q.deferredLess} %`];
  if (q.monthly >= 500) parts.push(`≈ ${signedK(q.monthly)}/month`);
  const k = pmProgress(g);
  const since = g.company.pm?.since ?? g.now;
  const full = k < 1 ? ` · in full ${fmtDate(since + BAL.pm.rampDays * 24 * 60)}` : '';
  return level === 'low' ? `At High: ${parts.join(' · ')}` : `${parts.join(' · ')} vs Low${full}`;
}

/** Days a month crew spend away from base (hotel nights, per diems) in the start-of-game estimate. */
const AWAY_DAYS = 14;

/** Monthly per diems and hotels at policies p for the crew on the books (estimate before the first closed month). */
function estPolicyCost(g: GameState, p: Policies): number {
  let v = 0;
  for (const c of Object.values(g.crew)) v += AWAY_DAYS * ((BAL.perDiem[c.role] ?? 54) * (p.perDiemPct / 100) + (BAL.hotelPerNight[p.hotelTier] ?? BAL.hotelPerNight[4]));
  return v;
}

const hotelMorale = (p: Policies) => {
  const d = BAL.morale.hotelDay[p.hotelTier] ?? 0;
  return d ? `Morale ${d > 0 ? '+' : '−'}${Math.abs(d)}/night away` : null;
};

function PolicyForm({ g }: { g: GameState }) {
  const p = g.company.policies;
  const set = (patch: Partial<Policies>) => store.act((gg) => setPolicies(gg, patch), { toastOk: false });
  // v0.22 `help`: the rule behind a policy sits behind a '?' by its name; the line under it stays a short fact.
  // v0.27 (visuals over text) the line under a policy's name moved behind its '?'; its effect shows as chips.
  const row = (label: string, desc: string, ctl: React.ReactNode, fx?: string, help?: string) => (
    <div className="set-row sc-policy"><div><b>{label}</b> <Help title={label}><p>{desc}.</p>{help && <p>{help}</p>}</Help>{fx && <div className="tiny sc-policy-fx"><FactChips text={fx} /></div>}</div>{ctl}</div>
  );
  const market = policyPreview(g, { perDiemPct: 100, rotationWeeks: 5, hotelTier: 4 });
  return (
    <div className="col">
      {row('Auto-roster', 'Crew new and changed flights automatically', <Toggle on={p.autoRoster} onChange={(v) => set({ autoRoster: v })} label="Auto-roster" />)}
      {row('Use tight duties', 'Allow duties within 30 min of a limit', <Toggle on={p.allowTight} onChange={(v) => set({ allowTight: v })} label="Tight duties" />)}
      {row('Auto deadhead', 'Buy deadhead tickets for crew automatically', <Toggle on={p.autoDeadhead} onChange={(v) => set({ autoDeadhead: v })} label="Auto deadhead" />)}
      {/* v0.12.1 day-off buy-back (crew/buyBack.ts) */}
      {row('Buy back days off', "Twice a day's pay · the day is given back later", <Seg<BuyBackMode> value={p.buyBack ?? 'auto'} onChange={(v) => set({ buyBack: v })} options={[{ value: 'auto', label: 'Automatically' }, { value: 'ask', label: 'Ask me' }, { value: 'never', label: 'Never' }]} />, undefined, 'Crew held back only by a day off are asked to work it. Never against the rest rules, and at most once a month each.')}
      {row('Auto A-checks', 'Plan A-checks in free slots (C-checks need you)', <Toggle on={p.autoMaintenance} onChange={(v) => set({ autoMaintenance: v })} label="Auto A-checks" />)}
      {/* v0.24 the fleet's preventive maintenance programme (ops/pm.ts). */}
      {row('Maintenance programme', 'More checks and parts changed early: fewer AOGs and defects', <Seg<PmLevel> value={pmLevel(g)} onChange={(v) => store.act((gg) => setPmLevel(gg, v))} options={PM_LEVELS.map((v) => ({ value: v, label: PM_LABEL[v] }))} />, pmEffect(g), PM_NOTE)}
      {row('Default extra cabin crew', 'Above the legal minimum', <Stepper value={p.extraCabin} min={0} max={BAL.crewExtra.cabinMax} onChange={(v) => set({ extraCabin: v })} />)}
      {row('Crew hotels', 'Wet leases: client hotels', <Seg<number> value={p.hotelTier} onChange={(v) => set({ hotelTier: v as Policies['hotelTier'] })} options={[3, 4, 5].map((v) => ({ value: v, label: `${v}★` }))} />, effect(g, { hotelTier: 4 }, { hotelTier: 5 }, 'At 5★', hotelMorale))}
      {row('Per diems', '100% is the market rate', <Stepper value={p.perDiemPct} min={80} max={150} step={10} onChange={(v) => set({ perDiemPct: v })} format={(v) => `${v}%`} />, effect(g, { perDiemPct: 100 }, { perDiemPct: 110 }, 'At 110%', () => null))}
      {row('Rotation', 'Weeks away before crews rotate home', <Seg<number> value={p.rotationWeeks} onChange={(v) => set({ rotationWeeks: v as Policies['rotationWeeks'] })} options={[4, 5, 6].map((v) => ({ value: v, label: `${v} wk` }))} />, effect(g, { rotationWeeks: 5 }, { rotationWeeks: 4 }, 'At 4 weeks', () => null))}
      {/* v0.27 (visuals over text) morale now against the target (and the market policies' target) on one 0-100 meter. */}
      <div className="sc-policy sc-policy-sum v27-morale">
        <div className="row between gap-8"><span><b>Crew morale</b> <Help title="Crew morale target">Crew drift toward the target. Hotels, long tours and time back from leave move them day to day.{market.target !== market.targetNow ? ` At market policies the target is ${market.target}.` : ''}</Help></span>
          <span className="small muted nowrap">{Object.keys(g.crew).length ? <>now <b className="num">{moraleSummary(g).avg}</b> · </> : null}target <b className="num">{market.targetNow}</b></span></div>
        <div className="v27-meter" role="img" aria-label={`Morale ${Object.keys(g.crew).length ? `now ${moraleSummary(g).avg}, ` : ''}target ${market.targetNow}${market.target !== market.targetNow ? `, ${market.target} at market policies` : ''}`}>
          {Object.keys(g.crew).length > 0 && <span className={`v27-meter-fill ${moraleSummary(g).avg >= market.targetNow ? 'good' : 'warn'}`} style={{ width: `${Math.max(0, Math.min(100, moraleSummary(g).avg))}%` }} />}
          <span className="v27-meter-tick" style={{ left: `${Math.max(0, Math.min(100, market.targetNow))}%` }} />
          {market.target !== market.targetNow && <span className="v27-meter-tick ghost" style={{ left: `${Math.max(0, Math.min(100, market.target))}%` }} />}
        </div>
      </div>
    </div>
  );
}

/** v0.27 (visuals over text) the goals as ring tiles: open ones first (furthest along first), those done as medals. */
function Goals({ g }: { g: GameState }) {
  const tiles: GoalTile[] = GOALS.map((d) => {
    const st = g.goals.find((x) => x.id === d.id);
    let v = 0;
    try {
      v = st?.done ? 1 : d.progress(g);
    } catch {
      v = 0;
    }
    return { id: d.id, title: d.title, desc: d.desc, done: st?.done ?? null, progress: v };
  });
  const { open, done } = goalOrder(tiles);
  return (
    <div className="col gap-12">
      <div className="v27-goals">
        {open.map((t) => (
          <div key={t.id} className="v27-goal" title={t.desc}>
            <Ring value={t.progress} size={46} tone={t.progress > 0 ? 'accent' : undefined} label={`${t.title}: ${Math.min(99, Math.floor(t.progress * 100))}%`}>
              {t.progress > 0 ? <span className="num">{Math.min(99, Math.floor(t.progress * 100))}</span> : <Target className="sc-ico-s dim" />}
            </Ring>
            <span className="v27-goal-t">{t.title}</span>
          </div>
        ))}
      </div>
      {done.length > 0 && (
        <div className="v27-medals" aria-label={`${done.length} goals done`}>
          {done.map((t) => (
            <span key={t.id} className="v27-medal" title={`${t.desc} Done ${fmtDate(t.done!)}`}><Award className="sc-ico-s good" aria-hidden />{t.title}</span>
          ))}
        </div>
      )}
    </div>
  );
}

function LiveryCard({ g }: { g: GameState }) {
  const c = g.company;
  const fleet = Object.values(g.fleet);
  const count = { company: 0, white: 0, custom: 0, client: 0 };
  for (const ac of fleet) count[liveryOf(g, ac).source]++;
  const locked = fleet.filter((ac) => paintStatus(g, ac.id).locked).length;
  const others = fleet.length - count.company - locked;
  const typeId = artFor(fleet[0]?.typeId ?? 'a320ceo', fleet[0]?.variant);
  const parts = [
    `${count.company} in company colours`,
    count.white ? `${count.white} all white` : '',
    count.custom ? `${count.custom} custom` : '',
    count.client ? `${count.client} in client colours` : '',
  ].filter(Boolean);
  const applyAll = () => store.openModal({
    kind: 'confirm', title: 'Company livery on every aircraft?', confirm: 'Use on all aircraft',
    body: `${others} aircraft with their own livery go back to the company colours.${locked ? ` ${locked} in client colours keep them.` : ''} Free and instant.`,
    onConfirm: () => store.act((gg) => setFleetLivery(gg, 'company')),
  });
  return (
    <Card title="Livery" icon={<Palette className="ico" />} actions={<TailBadge primary={c.livery.primary} secondary={c.livery.secondary} code={c.code} livery={c.livery} size={34} />}>
      <div className="sc-livery-art"><AircraftArt typeId={typeId} livery={c.livery} code={c.code} name={c.name} /></div>
      <div className="small muted">{fleet.length ? parts.join(' · ') : 'No aircraft yet.'}</div>
      <div className="row gap-8 mt-12 wrap">
        <button className="btn btn-primary grow" onClick={() => store.openModal({ kind: 'livery', target: 'company' })}><Palette /> Edit livery</button>
        <button className="btn grow" onClick={applyAll} disabled={others <= 0}>Use on all aircraft</button>
      </div>
    </Card>
  );
}

export function CompanyScreen() {
  useRenderCount('company');
  const g = useGame();
  const c = g.company;
  const fleet = Object.values(g.fleet).length;
  // v0.8: Overview · Rivals (Clients moved to Contracts in v0.11) (older deep links such as 'ladder' land on the overview).
  const nv = store.nav.view;
  const view: View = nv === 'rivals' || nv === 'team' || nv === 'achievements' ? nv : 'overview';
  const heads = headsView(g);
  const waiting = heads.filter((h) => h.unlocked && !h.person).length + heads.reduce((n, h) => n + h.proposals.length, 0);
  const got = achievementsView(g).filter((a) => a.at !== null).length;
  return (
    <div className={`screen sc-company v8-company ${view}`}>
      <ScreenHead hint={view === 'team' ? 'team' : view === 'overview' ? 'company' : undefined} title={c.name} sub={`${c.icao} · callsign ${c.callsign} · home base ${c.homeBase}${c.ceo && c.ceo !== 'You' ? ` · CEO ${c.ceo}` : ''}`}>
        <Tabs<View> value={view} onChange={(v) => store.navigate('company', { view: v })} tabs={[
          { id: 'overview', label: 'Overview' },
          { id: 'team', label: 'Team', count: waiting || undefined },
          { id: 'rivals', label: 'Rivals', count: g.rivals.filter((r) => (r.status ?? 'active') === 'active').length || undefined },
          { id: 'achievements', label: 'Achievements', count: got || undefined },
        ]} />
      </ScreenHead>
      {(view === 'team' || view === 'overview') && <ScreenHint id={view === 'team' ? 'team' : 'company'} />}
      {view === 'team' && <TeamView g={g} />}
      {view === 'achievements' && <AchievementsView g={g} />}
      {view === 'rivals' && <RivalsView g={g} />}
      {view === 'overview' && <Overview g={g} fleet={fleet} />}
    </div>
  );
}

function Overview({ g, fleet }: { g: GameState; fleet: number }) {
  const c = g.company;
  return (
    <>
      {/* v0.12 a scenario's goals first. */}
      {g.scen && <ScenarioPanel g={g} />}
      <LadderCard g={g} />
      {/* v0.17 Types on our AOC (ui/screens/company/AocTypes.tsx; lane market-ui; renders nothing in step 0). */}
      <AocTypes g={g} />
      <SafetyCard g={g} />
      <div className="sc-company-cols">
        <div className="col gap-16">
          <LiveryCard g={g} />
          <Card title="Reputation" icon={<ShieldCheck className="ico" />}><Reputation g={g} /></Card>
          {/* v0.16 the prestige ladder: our level and what the next one needs (ui/screens/company/PrestigeCard.tsx). */}
          <PrestigeCard g={g} />
          <StandingCard g={g} />
          <Card title={<>Goals <Help title="Goals">{GOALS.map((d) => <p key={d.id}><b>{d.title}</b>: {d.desc}</p>)}</Help></>} icon={<FlagIcon className="ico" />}><Goals g={g} /></Card>
          <Card title="Company" icon={<Building2 className="ico" />}>
            {/* v0.27 (visuals over text) four tiles; the approvals held as badges. */}
            <div className="v27-stats">
              {/* v0.15 a scenario's airline had its AOC for years. */}
              <StatTile icon={<CalendarDays />} value={fmtDate(g.company.aocAt ?? g.started)} label="Operating since" />
              <StatTile icon={<Plane />} value={fleet} label="Aircraft" />
              <StatTile icon={<Users />} value={Object.keys(g.crew).length} label="Crew" />
              <StatTile icon={<BadgeCheck />} value={c.approvals.length} label="Approvals held" />
            </div>
            {c.approvals.length > 0 && (
              <div className="v27-ticks mt-8">{c.approvals.map((a) => <span key={a} className="v27-tick"><BadgeCheck aria-hidden />{APPROVALS.find((x) => x.id === a)?.name ?? a.toUpperCase()}</span>)}</div>
            )}
          </Card>
        </div>
        <div className="col gap-16">
          <Card title="Policies" icon={<Settings2 className="ico" />}><PolicyForm g={g} /></Card>
          <Card title="Other approvals" icon={<BadgeCheck className="ico" />} bodyClass="flush"><Approvals g={g} /></Card>
          {g.rivals.length > 0 && (
            <button className="card v8-rivals-link" onClick={() => store.navigate('company', { view: 'rivals' })}>
              <span className="grow">{rivalSummary(g)}</span><ChevronRight className="sc-ico-s dim" />
            </button>
          )}
        </div>
      </div>
    </>
  );
}
