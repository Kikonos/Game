// Contracts (B5): Market (offer cards, urgent first), Active (MGH progress, next flight, crew problems,
// cancel with penalty) and Missed. DESIGN.md §6.3.

import { AlertTriangle, CalendarRange, ChevronRight, Clock, Columns2, Crown, FileSearch, FileText, Inbox as InboxIcon, Medal, PhoneIncoming, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { SummerChip } from '../components/SummerChip';
import { flag } from '../../data/countries';
import { contractProgress, counterView, idleWindows, type IdleWindow, leadDays, offerClientLine, offerCompetition, standing } from '../../engine/contracts';
import { dryLeaseView, marketOutlook } from '../../engine/ops';
import { OutlookTiles } from '../modals/V08Modals';
import { v08Chips } from './v08Logic';
import { flightsRev } from '../../engine/core/entities';
import { DAY, fmtDateTime, fmtDay, joinDays } from '../../engine/core/time';
import type { Contract, ContractOffer, GameState } from '../../engine/core/types';
import { shortFlights } from '../../engine/crew';
import { problemAt } from '../../engine/problems';
import { ProblemCardView } from '../components/ProblemCard';
import { Why } from '../components/Why';
import { Bar, Empty, Seg, Tabs } from '../components/ui';
import { money } from '../format';
import { store, useClock, useGame } from '../store';
import { ArchIcon, Chips, ScreenHead, useRenderCount } from './common';
import { contractColor } from './palette';
import { archLabel, COUNTDOWN_MIN, expiryLabel, fuelLine, offerModal, liveHook, marketOffers, missedOffers, productLine, reqChips, riskChips, routeSummary, offerSpan, v09Chips } from './screenLogic';
import { LeadsView, leadsUrgent, salesTabCount } from './contracts/SalesView';
import { FilterView, HiddenOffersRow, OfferQuickChips } from './contracts/FilterView';
import { hiddenOffers } from '../../engine/contracts/filter';
import { clientStars, PRESTIGE_NAME, playerLevel, playerStars, starsLabel } from '../../engine/contracts/prestige';
import { ClientStars } from '../components/ClientStars';
import { OriginTag, ShapeTags } from '../components/ShapeTags';
import { contractOrigin, offerOrigin } from '../../engine/commercial';
import { shapeOf } from '../../engine/contracts/shape';
import { analystView } from '../../engine/ops';
import { ScreenHint } from '../components/ScreenHint';
import { clientList } from '../../engine/contracts';
import { ClientsView } from './Clients';
import { openTenders, TendersView } from './Tenders';
import { MarketsView } from './Markets';
import { lockOf, rulesOf } from '../../engine/scenario';
import { LockedPanel, LockNote } from '../components/Locked';
import { isRouteContract, routeName, seasonWord } from './network/networkLogic';

type View = 'market' | 'active' | 'tenders' | 'missed' | 'clients' | 'markets' | /** v0.16.3 the Market hub's Leads segment (was the Sales tab) */ 'leads' | 'filter';
/** v0.16.3 the Market hub's segments; 'sales' (old links) opens Leads. */
type Hub = 'market' | 'leads' | 'tenders';
const HUB: Record<string, Hub> = { market: 'market', leads: 'leads', sales: 'leads', tenders: 'tenders' };

/** v0.14 the card's time left: hours and minutes ticking with the clock in the last 6 h, a phone call marked. */
function OfferLeft({ o, now }: { o: ContractOffer; now: number }) {
  const left = o.expires - now;
  return left < COUNTDOWN_MIN ? <OfferCountdown o={o} /> : <span className={`small num ${left < 12 * 60 ? 'warn' : 'muted'}`}>{expiryLabel(now, o.expires)}</span>;
}
function OfferCountdown({ o }: { o: ContractOffer }) {
  const now = Math.floor(useClock());
  const left = o.expires - now;
  return (
    <span className={`small num row gap-4 nowrap v14-left ${left <= 60 ? 'bad' : 'warn'}`}>
      {o.call ? <PhoneIncoming className="sc-ico-s" /> : <Clock className="sc-ico-s" />}{expiryLabel(now, o.expires)}
    </span>
  );
}

function OfferCard({ g, o, windows, cmp, onCmp }: { g: GameState; o: ContractOffer; windows: IdleWindow[]; cmp?: boolean; onCmp?: () => void }) {
  const hook = liveHook(g, o, windows);
  const cl = g.clients[o.clientId];
  const lead = leadDays(g, o.start);
  // v0.5.2: the client always answers before the offer lapses; its clock is paused while the counter is pending.
  const cv = counterView(g, o.id);
  const pending = cv?.state === 'pending';
  const paint = o.paint ? [{ label: `Their livery${o.paint.required ? ' · required' : ''}`, tone: o.paint.required ? ('warn' as const) : undefined, tip: o.paint.kind === 'full' ? 'Full repaint in the client colours for the contract' : 'Client titles and logo on a white aircraft' }] : [];
  // v0.7.4 the client's cabin request (a quick reconfiguration at their expense).
  const cabin = o.cabin ? [{ label: `Their cabin: ${o.cabin.layout === 'two-class' ? 'two-class' : 'all economy'}${o.cabin.required ? ' · required' : ''}`, tone: o.cabin.required ? ('warn' as const) : undefined, tip: `A 48 h reconfiguration before the start; they pay ${o.cabin.clientShare >= 1 ? 'all of it' : 'half'}${o.cabin.revert ? ', and for putting it back' : ''}` }] : [];
  // v0.9 the analyst's score (when hired and on): once per offer and game hour.
  const av = useMemo(() => analystView(g, o.id), [g, o.id, o.status, Math.floor(g.now / 60)]); // eslint-disable-line react-hooks/exhaustive-deps
  const chips = [...v09Chips(o, av), ...paint, ...cabin, ...reqChips(o.requirements, o.pattern, { shape: true, g }), ...riskChips(o.risk, g.clients[o.clientId])];
  // v0.16.3 the restructuring label the client prices in.
  if (o.distressPct) chips.unshift({ label: `Restructuring ${Math.round(o.distressPct * 100)} %`, tone: 'warn', tip: 'The client knows the company is in a court-protected restructuring and prices the risk' });
  // v0.7.1 §13: a WHY? dot when the offer can't be flown as it stands or a counter is about to expire.
  const prob = problemAt(g, { kind: 'offer', id: o.id });
  return (
    <button className={`card sc-offer ${o.urgency}`} onClick={() => store.openModal(offerModal(g, o.id))}>
      <div className="row between sc-offer-top">
        <span className="row gap-8 upper dim ellipsis"><ArchIcon a={o.archetype} />{archLabel(o)}</span>
        <span className="row gap-8 nowrap">
          {/* v0.30.9 tick two or three to compare side by side. */}
          {onCmp && <span role="checkbox" aria-checked={!!cmp} tabIndex={0} className={`of-cmp ${cmp ? 'on' : ''}`} title="Compare" aria-label="Compare" onClick={(e) => { e.stopPropagation(); onCmp(); }} onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onCmp(); } }}><Columns2 /></span>}
          {prob && <Why refs={{ kind: 'offer', id: o.id }} tone={prob.severity === 'red' ? 'bad' : 'warn'} label={`${prob.what}: why?`} />}
          {/* v0.16 a stretch offer: a client one level above ours. */}
          {o.stretch && <span className="badge pr-stretch" data-tip="A client with more stars than yours: a taste of what's to come">Stretch offer</span>}
          {/* v0.19.4 out of reach for the fleet today (a double-decker load). */}
          {o.reach && <span className="badge pr-stretch" data-tip="No aircraft of ours can fly it yet: a taste of progression">Stretch: out of reach</span>}
          {/* v0.27 a 'rest of summer' lease: a sun and its weeks. */}
          {o.summer && <SummerChip s={o.summer} compact />}
          {o.urgency !== 'normal' && <span className={`badge ${o.urgency === 'urgent' ? 'bad' : 'warn'}`}>{o.urgency === 'urgent' ? 'Urgent' : 'Short notice'}</span>}
          {pending ? (
            <span className="small accent nowrap" data-tip="The offer cannot lapse while the client considers your counter">Clock paused</span>
          ) : (
            <OfferLeft o={o} now={g.now} />
          )}
        </span>
      </div>
      <div className="sc-offer-title ellipsis">{o.title}</div>
      <div className="small muted row gap-8">
        <span className="ellipsis">{cl ? `${flag(cl.country)} ${cl.name}` : 'Client'}</span>
        {cl && <ClientStars n={clientStars(cl)} size={11} />}
        {o.broker && <span className="chip sc-chip sc-broker">via {o.broker}</span>}
        {/* v0.20.1 won in a tender or worked from a lead: a small tag (the story is in the offer). */}
        <OriginTag v={offerOrigin(g, o)} />
      </div>
      {/* v0.18 body and haul at a glance, beside the route. */}
      <div className="sc-offer-route-row"><span className="sc-offer-route mono ellipsis">{routeSummary(o.pattern)}</span><ShapeTags s={shapeOf(o)} compact /></div>
      <div className="small muted">{offerSpan(o)} · {lead <= 0 ? 'starts now' : `starts in ${lead} d`}</div>
      <div className="row between sc-offer-money">
        <b>{productLine(o.product, o)}</b>
        <span className="muted small">est. <b className="num">{money(o.estValue)}</b></span>
      </div>
      {/* v0.16 (G) who pays the fuel, on every card. */}
      <div className="small muted">{fuelLine(o.product)}</div>
      <Chips chips={v08Chips(o, offerClientLine(g, o.id), offerCompetition(g, o.id).level)} />
      <Chips chips={chips.slice(0, 4)} />
      {cv && <div className={`small sc-counter-line ${cv.tone === 'info' ? 'accent' : cv.tone}`}>{cv.text}</div>}
      {hook && !cv && <div className="small dim ellipsis">{hook}</div>}
    </button>
  );
}

/**
 * v0.16.3 the Market hub's segmented control: Offers · Leads · Tenders with their counts (Leads amber when one goes
 * cold within three days), so bidding on a lead sits next to the offers (the player: "the sales tab should be a sub tab
 * under market for easier access to bid for leads").
 */
function MarketSeg({ g, hub, counts }: { g: GameState; hub: Hub; counts: Record<Hub, number> }) {
  const hot = leadsUrgent(g);
  const label = (name: string, n: number, warn = 0) => <>{name}{n > 0 && <span className={`mh-count ${warn ? 'hot' : ''}`}>{n}</span>}</>;
  return (
    <div className="mh-seg" data-hub={hub}>
      <Seg<Hub> value={hub} options={[
        { value: 'market', label: label('Offers', counts.market) },
        { value: 'leads', label: label('Leads', counts.leads, hot) },
        { value: 'tenders', label: label('Tenders', counts.tenders) },
      ]} onChange={(v) => store.navigate('contracts', { view: v })} />
      {hub === 'leads' && hot > 0 && <span className="small mh-urgent">{hot} lead{hot === 1 ? '' : 's'} go{hot === 1 ? 'es' : ''} cold within 3 days</span>}
    </div>
  );
}

function Market({ g }: { g: GameState }) {
  const list = marketOffers(g);
  const [cmp, setCmp] = useState<string[]>([]);
  const rev = flightsRev(g);
  const day = Math.floor(g.now / DAY);
  // Follow-on hints are checked against today's idle windows (they go stale once the aircraft moves).
  const windows = useMemo(() => (list.some((o) => o.hook) ? idleWindows(g) : []), [g, rev, day, list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // v0.15 a scenario's market: closed (a calm notice), or only its kind of work (a line above the offers).
  const r = rulesOf(g);
  const lock = r && r.market !== 'on' ? lockOf(g, 'market') ?? lockOf(g, 'market', { archetype: 'dryLeaseOut' }) : null;
  if (r?.market === 'off') return <LockedPanel title="No new work in this scenario" why={lock ?? ''}>Your signed work is under Active.</LockedPanel>;
  const note = r?.market === 'themed' ? <LockNote className="mb-8" why={`This scenario’s market: ${r.say?.market ?? r.why}.`} /> : null;
  // v0.18 quick chips (body, haul) whenever there is anything on the market or they are set.
  const quick = list.length || hiddenOffers(g).length || g.filter?.bodies?.length || g.filter?.hauls?.length ? <OfferQuickChips g={g} /> : null;
  if (!list.length) {
    return (
      <>
        {note}
        {quick}
        {hiddenOffers(g).length ? (
          <Empty icon={<InboxIcon />} title="No offers fit your filter">Tap All above, or open the hidden ones below.</Empty>
        ) : (
          <Empty icon={<InboxIcon />} title="No offers right now" />
        )}
        <HiddenOffersRow g={g} />
      </>
    );
  }
  // v0.16 "N offers hidden by your filter" (ui/screens/contracts/FilterView.tsx).
  const picked = cmp.filter((id) => list.some((o) => o.id === id));
  const flip = (id: string) => setCmp((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-3)));
  return <>{note}{quick}
    {picked.length > 0 && <div className="of-cmp-bar"><Columns2 /><span className="small grow">{picked.length} to compare</span><button className="btn btn-sm btn-ghost" onClick={() => setCmp([])}>Clear</button><button className="btn btn-sm btn-primary" disabled={picked.length < 2} onClick={() => store.openModal({ kind: 'compare', offerIds: picked })}>Compare</button></div>}
    <div className="sc-offer-grid">{list.map((o) => <OfferCard key={o.id} g={g} o={o} windows={windows} cmp={picked.includes(o.id)} onCmp={list.length > 1 ? () => flip(o.id) : undefined} />)}</div><HiddenOffersRow g={g} /></>;
}

const STATUS_LABEL: Record<Contract['status'], string> = { signed: 'Signed', active: 'Flying', completed: 'Completed', cancelled: 'Cancelled' };

/**
 * v0.25 one compact card per contract (the player: fewer lines): the title, its state, one line of who, which aircraft,
 * when and how far along, the month's MGH for a wet lease and any crew problem. The crew setting, the sub-charter and
 * cancel live in the contract's sheet (tap the card).
 */
function ContractRow({ g, c, sel }: { g: GameState; c: Contract; sel: boolean }) {
  const p = contractProgress(g, c.id);
  const cl = g.clients[c.clientId];
  const regs = c.aircraftIds.map((id) => g.fleet[id]?.reg ?? '?').join(' + ');
  const next = p.nextFlightId ? g.flights[p.nextFlightId] : undefined;
  // v0.7.1 §4: the crew problem told as the four-line card (the same one as the sheet, the duty modal and the Inbox);
  // the warning ladder's short flights of this contract count too.
  const shortId = p.problemFlightId ?? shortFlights(g).find((x) => g.flights[x.flightId]?.contractId === c.id)?.flightId;
  const prob = shortId ? g.flights[shortId] : undefined;
  const card = prob ? problemAt(g, { kind: 'flight', id: prob.id }) : null;
  const open = c.status === 'signed' || c.status === 'active';
  // v0.14.1 (UI-5) a dry lease by its lease (the map panel's dates and invoiced total), not legs and accrual.
  const dry = c.product.kind === 'dry' ? dryLeaseView(g, c.id) : null;
  const mghR = p.mgh > 0 ? p.bhMonth / p.mgh : 0;
  const sheet = () => store.openModal({ kind: 'contract', contractId: c.id });
  const facts = [
    cl?.name ?? 'Client', regs, dry ? joinDays(fmtDay(dry.lease[0]), fmtDay(dry.lease[1])) : offerSpan(c),
    open ? (dry ? `${dry.fhSoFar.toLocaleString('en-US')} FH flown` : `${p.legsDone}/${p.legsTotal} legs`) : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className={`card sc-contract v25-contract ${sel ? 'selected' : ''} ${open ? '' : 'closed'}`} style={{ ['--kc' as string]: contractColor(c.color) }}>
      <div className="sc-contract-main">
        <div className="row gap-8 sc-contract-head">
          <ArchIcon a={c.archetype} />
          <button className="v24-contract-title ellipsis" onClick={sheet}>{c.title}</button>
          {c.summer && open && <SummerChip s={c.summer} compact />}
          {c.status !== 'active' && <span className={`badge ${c.status === 'cancelled' ? 'bad' : ''}`}>{STATUS_LABEL[c.status]}</span>}
          {/* v0.27 legs an older save lost, no aircraft free (contracts/lostLegs.ts): a red mark with the count. */}
          {open && !!c.lostLegs?.length && <button className="badge bad row gap-4" onClick={sheet} data-tip={`${c.lostLegs.length} leg${c.lostLegs.length > 1 ? 's' : ''} with no aircraft`} aria-label="Legs with no aircraft"><AlertTriangle className="sc-ico-s" />{c.lostLegs.length}</button>}
          <ShapeTags s={shapeOf(c, (id) => g.fleet[id]?.typeId)} compact className="sc-contract-shape" />
          <OriginTag v={contractOrigin(g, c)} help />
        </div>
        <button className="v25-contract-line small muted ellipsis" onClick={sheet}>
          <span className="mono-regs">{facts}</span>
          {open && next && <span className="v25-next"> · Next <span className="mono">{next.no}</span> {fmtDateTime(next.std)}</span>}
        </button>
      </div>
      {open && c.product.kind === 'wet' && p.mgh > 0 && (
        <div className="sc-mgh" data-tip="Billable block hours this month against the minimum guarantee (MGH)">
          <div className="row between small"><span className="muted">MGH</span><span className="num">{p.bhMonth.toFixed(0)} / {p.mgh.toFixed(0)} BH</span></div>
          <Bar value={mghR} tone={mghR >= 1 ? 'good' : 'warn'} size="thin" />
        </div>
      )}
      <div className="sc-contract-actions">
        {open && <button className="btn" onClick={() => store.navigate('schedule', { sel: { kind: 'aircraft', id: c.aircraftIds[0] }, view: String(Math.max(g.now, next?.std ?? c.start)) })} aria-label="Show on schedule" data-tip="On the schedule"><CalendarRange /></button>}
        {/* v0.24 the whole contract, read back; v0.25 with the crew setting, sub-charter and cancel. */}
        <button className="btn" onClick={sheet} aria-label="View the contract" data-tip="The contract"><FileText /></button>
      </div>
      {/* The crew problem on its own row, the card's full width: beside the MGH bar it was squeezed to half (iPhone). */}
      {prob && (
        <div className="v25-contract-prob">
          {card ? (
            <ProblemCardView card={card} g={g} hideActions>
              <button className="btn btn-primary btn-sm" onClick={() => store.openModal({ kind: 'crewControl', flightId: prob.id })}><Users /> Crew Control</button>
              <button className="btn btn-sm" onClick={() => store.openModal({ kind: 'duty', id: prob.id })}>Adjust crew</button>
            </ProblemCardView>
          ) : (
            <button className="sc-prob small bad row gap-4" onClick={() => store.openModal({ kind: 'duty', id: prob.id })}><AlertTriangle className="sc-ico-s" />Crew problem on <span className="mono">{prob.no} {prob.from}→{prob.to}</span> {fmtDateTime(prob.std)}<span className="sc-prob-go"><Users className="sc-ico-s" /> Fix crew</span></button>
          )}
        </div>
      )}
    </div>
  );
}

/** v0.19 one compact line per open route contract ('Scheduled · LIS–OXB · summer 2027'); tap: the route page. */
function RouteContractLines({ g }: { g: GameState }) {
  const list = Object.values(g.contracts).filter((c) => isRouteContract(c) && (c.status === 'signed' || c.status === 'active') && c.sched && g.network?.routes[c.sched.routeId]);
  if (!list.length) return null;
  return (
    <div className="card sc-list sc-route-lines">
      {list.sort((a, b) => a.start - b.start).map((c) => {
        const r = g.network!.routes[c.sched!.routeId];
        return (
          <button key={c.id} className="sc-list-row sc-route-line" onClick={() => store.openModal({ kind: 'route', routeId: r.id })}>
            <ArchIcon a={c.archetype} />
            <span className="grow ellipsis small"><span className="upper dim">Scheduled</span> · <b>{routeName(r)}</b> · {seasonWord(c.sched!.season)}</span>
            <ChevronRight className="sc-ico-s dim" />
          </button>
        );
      })}
    </div>
  );
}

function Active({ g, sel }: { g: GameState; sel: string | null }) {
  const rev = flightsRev(g);
  const hour = Math.floor(g.now / 60);
  const ids = Object.keys(g.contracts).join();
  const [open, closed] = useMemo(() => {
    // v0.19 route contracts (our scheduled flying) are one compact line each, below the ACMI work.
    const all = Object.values(g.contracts).filter((c) => !isRouteContract(c));
    const o = all.filter((c) => c.status === 'signed' || c.status === 'active').sort((a, b) => a.start - b.start);
    const cl = all.filter((c) => (c.status === 'completed' || c.status === 'cancelled') && c.end > g.now - 60 * DAY).sort((a, b) => b.end - a.end).slice(0, 8);
    return [o, cl];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g, rev, hour, ids]);
  const routeLines = <RouteContractLines g={g} />;
  const flying = open.filter((c) => c.status === 'active');
  const upcoming = open.filter((c) => c.status === 'signed');
  if (!open.length && !closed.length) {
    return (
      <>
        <Empty icon={<FileSearch />} title="No contracts yet">Accept an offer from the Market tab.</Empty>
        {routeLines}
      </>
    );
  }
  return (
    <div className="col gap-12">
      {/* v0.25 grouped: what flies now, then what is signed and still to come. */}
      {flying.length > 0 && <div className="upper dim">Flying now</div>}
      {flying.map((c) => <ContractRow key={c.id} g={g} c={c} sel={sel === c.id} />)}
      {upcoming.length > 0 && <div className={`upper dim ${flying.length ? 'mt-8' : ''}`}>Signed, upcoming</div>}
      {upcoming.map((c) => <ContractRow key={c.id} g={g} c={c} sel={sel === c.id} />)}
      {routeLines}
      {closed.length > 0 && <div className="upper dim mt-8">Recently finished</div>}
      {closed.map((c) => <ContractRow key={c.id} g={g} c={c} sel={sel === c.id} />)}
    </div>
  );
}

const MISSED_LABEL: Partial<Record<ContractOffer['status'], string>> = { lost: 'Lost', expired: 'Expired', declined: 'Declined' };

function Missed({ g }: { g: GameState }) {
  const list = missedOffers(g);
  if (!list.length) return <Empty icon={<InboxIcon />} title="Nothing missed">Kept here for two weeks.</Empty>;
  return (
    <div className="card sc-list">
      {list.map((o) => (
        <div key={o.id} className="sc-list-row">
          <ArchIcon a={o.archetype} />
          <div className="grow">
            <div className="row gap-8"><b className="ellipsis">{o.title}</b><ShapeTags s={shapeOf(o)} compact /></div>
            <div className="small muted ellipsis">{[g.clients[o.clientId]?.name, routeSummary(o.pattern), offerSpan(o)].filter(Boolean).join(' · ')}</div>
            {o.lostWhy && <div className="small warn ellipsis">{o.lostTo ?? 'A rival'} {o.lostWhy}</div>}
          </div>
          <div className="right small nowrap">
            <div className={o.status === 'lost' ? 'warn' : 'muted'}>{MISSED_LABEL[o.status]}{o.lostTo ? ` to ${o.lostTo}` : ''}</div>
            <div className="dim">{o.closedAt ? fmtDay(o.closedAt) : ''} · {money(o.estValue)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** v0.8 the standing strip (tap: Company › Overview) and the market outlook tiles (tap: the outlook dialog). */
function HeadStrip({ g }: { g: GameState }) {
  const day = Math.floor(g.now / DAY);
  // Standing and the outlook move at most daily / monthly.
  const [st, o] = useMemo(() => [standing(g), marketOutlook(g)], [g, day, g.company.standing]); // eslint-disable-line react-hooks/exhaustive-deps
  const lv = playerLevel(g);
  return (
    <div className="v8-head-strip">
      <button className={`v8-standing t${st.tier}`} onClick={() => store.navigate('company', { view: 'overview' })} aria-label={`Standing: ${st.name}`}>
        <Medal className="sc-ico-s" />
        <span className="col" style={{ minWidth: 0 }}>
          <b className="ellipsis">{st.name}<span className="muted v8-st-text"> · {st.text.toLowerCase()}</span></b>
          {st.next && <span className="small dim ellipsis">{st.next}</span>}
        </span>
        <ChevronRight className="sc-ico-s dim" />
      </button>
      {/* v0.16 our level on the client ladder (offers come at this level; tap: the Prestige card). */}
      {/* v0.16.1 shown as stars (the engine's level behind them). */}
      <button className="pr-level" onClick={() => store.navigate('company', { view: 'overview' })} aria-label={`Your rating: ${starsLabel(playerStars(g))}, ${PRESTIGE_NAME[lv]}`} data-tip="Offers come at your stars, with one stretch offer a month from a client with more">
        <Crown className="sc-ico-s" /><ClientStars n={playerStars(g)} size={13} label="" /><span className="small muted">{PRESTIGE_NAME[lv]}</span>
      </button>
      <button className="v8-outlook-btn" onClick={() => store.openModal({ kind: 'outlook' })} aria-label="Market outlook">
        <OutlookTiles o={o} now={g.now} />
      </button>
    </div>
  );
}

export function ContractsScreen() {
  useRenderCount('contracts');
  const g = useGame();
  const nav = store.nav;
  const raw = nav.view === 'sales' ? 'leads' : nav.view;
  const view = (['market', 'active', 'tenders', 'missed', 'clients', 'markets', 'leads', 'filter'].includes(raw ?? '') ? raw : 'market') as View;
  const hub: Hub | null = HUB[view] ?? null;
  const nMarket = marketOffers(g).length;
  const nLeads = salesTabCount(g);
  const nTenders = openTenders(g);
  const nActive = Object.values(g.contracts).filter((c) => (c.status === 'signed' || c.status === 'active') && !isRouteContract(c)).length;
  const nMissed = missedOffers(g).length;
  // v0.11 Clients moved here from Company. Same rule as the Clients list's first filter (a job done, a contract or an open offer); moves at most daily.
  const day = Math.floor(g.now / 1440);
  const nClients = useMemo(() => clientList(g, 'working').length, [g, day, store.editCount]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="screen sc-contracts">
      <ScreenHead hint="contracts" title="Contracts">
        <Tabs<View> value={hub ? 'market' : view} onChange={(v) => store.navigate('contracts', { view: v })} tabs={[
          // v0.16.3 one Market tab: offers, the leads pipeline and the tender board as segments (Sales and Tenders were tabs).
          { id: 'market', label: 'Market', count: nMarket + nLeads + nTenders || undefined },
          { id: 'active', label: 'Active', count: nActive },
          // v0.23.1 the Network moved to its own screen (the rail, under Contracts).
          { id: 'missed', label: 'Missed', count: nMissed },
          { id: 'clients', label: 'Clients', count: nClients || undefined },
          // v0.14 market presence, the trade fairs and sales trips (moved here from Company › Team).
          { id: 'markets', label: 'Markets' },
          // v0.16 the offer filter.
          { id: 'filter', label: 'Filter' },
        ]} />
      </ScreenHead>
      <ScreenHint id="contracts" />
      <HeadStrip g={g} />
      {hub && <MarketSeg g={g} hub={hub} counts={{ market: nMarket, leads: nLeads, tenders: nTenders }} />}
      {view === 'market' && <Market g={g} />}
      {view === 'leads' && <LeadsView g={g} />}
      {view === 'tenders' && <TendersView g={g} />}
      {view === 'active' && <Active g={g} sel={nav.sel?.kind === 'contract' ? nav.sel.id : null} />}
      {view === 'missed' && <Missed g={g} />}
      {view === 'clients' && <ClientsView g={g} />}
      {view === 'markets' && <MarketsView g={g} />}
      {view === 'filter' && <FilterView g={g} />}
    </div>
  );
}
