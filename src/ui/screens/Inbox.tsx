// Inbox (B5): open decisions pinned on top, then messages with category filters; tapping a message marks it
// read and follows its ref (v0.24: a tap unfolds it; its Open button follows the ref). DESIGN.md §6.3. v0.7.1: a 'Problems only' filter, a severity badge on every warning
// (money / passengers / lateness) and an Explain button that unfolds the four-line card in place.

import type { RatingFamily } from '../../data/acmiTypes';
import { AlarmClock, Bell, BellOff, Layers, Banknote, Briefcase, Building2, CheckCheck, ChevronDown, ChevronRight, ChevronUp, Flag, Globe2, HelpCircle, Hourglass, Inbox as InboxIcon, PencilLine, Plane, RefreshCw, Route, ShieldAlert, Tag, TimerOff, TrendingUp, Trophy, Users, Wrench, X } from 'lucide-react';
import { HEAD_DEFS } from '../../data/heads';
import type { HeadId } from '../../engine/core/types';
import { NamedIcon } from '../components/NamedIcon';
import { type ComponentType, useMemo, useState } from 'react';
import { fmtDateTime } from '../../engine/core/time';
import type { GameState, Message } from '../../engine/core/types';
import { hurtBadges, messageBadges, problemAt, problemFor, problems, usdShort } from '../../engine/problems';
import { markRead } from '../../engine/core/messages';
import { reopenLatePayment } from '../../engine/ops';
import { AWARD_REF } from '../../engine/crew/crewMonth';
import { HurtBadges, ProblemCardView } from '../components/ProblemCard';
import { Empty, Tabs } from '../components/ui';
import { groupMessages, muteKey } from '../qol';
import { openRenewal, renewContract } from '../../engine/contracts/renewal';
import { store, useGame } from '../store';
import { Dot, ScreenHead, useRenderCount } from './common';
import { expiryLabel, filterMessages, isOpportunity, isProblemMessage, messageGoLabel, MSG_CATS, offerModal, PROBLEM_RECENT, refTarget, type MsgFilter } from './screenLogic';
import { ScreenHint } from '../components/ScreenHint';
import { msgGlyph, timeLeftShare, type MsgGlyph } from './inboxVisual';
import { Ring } from '../components/Visual27';

const PAGE = 80;

/** Marks a message read and follows its ref (v0.12.1 exported: a toast and its log line open the same way). */
export function openMessage(g: GameState, m: Message) {
  // v0.14.1 (CODE-09) the engine's own action (was a copy of it here).
  if (!m.read) store.update((gg) => void markRead(gg, [m.id]));
  // v0.7: a market alert opens Fleet → Market at its card, unless the offer has gone.
  if (m.ref?.kind === 'market' && !g.market.aircraft.some((o) => o.id === m.ref!.id && o.expires > g.now)) {
    store.toast('info', 'This offer has gone', 'The seller placed the aircraft elsewhere. New offers come every few weeks.');
    return;
  }
  // v0.7.1: a crew shortage still open goes straight to Crew Control.
  if ((m.problem?.kind === 'crewShort' || m.problem?.kind === 'crewIllegal' || m.problem?.kind === 'crewHours' || m.topic === 'crewRed' || m.topic === 'crewHours') && m.ref?.kind === 'flight' && g.flights[m.ref.id]?.status === 'scheduled') {
    return store.openModal({ kind: 'crewControl', flightId: m.ref.id });
  }
  if (m.ref?.kind === 'cash' || m.ref?.kind === 'statement') return store.navigate('finance');
  if (m.ref?.kind === 'decision') {
    if (g.decisions.some((d) => d.id === m.ref!.id)) store.openModal({ kind: 'decision', decisionId: m.ref.id });
    return;
  }
  // v0.10.2 a phone call still open rings again from its Inbox line (v0.14 screenLogic offerModal)
  if (m.ref?.kind === 'offer' && offerModal(g, m.ref.id).kind === 'offerCall') return store.openModal(offerModal(g, m.ref.id));
  // v0.14 a tender opens its bid form on the tender board.
  if (m.ref?.kind === 'tender' && g.com?.tenders.some((t) => t.id === m.ref!.id)) {
    store.navigate('contracts', { view: 'tenders' });
    return store.openModal({ kind: 'tender', tenderId: m.ref.id });
  }
  // Records round: crew of the month opens its choice.
  if (m.ref?.kind === 'crew' && m.ref.id === AWARD_REF) return store.openModal({ kind: 'crewMonth' });
  // v0.18 a message about a person opens their sheet (monthly roster).
  if (m.ref?.kind === 'crew' && g.crew[m.ref.id]) return store.openPerson(m.ref.id);
  // v0.19 a route's note opens its page (or the launch while it is launching).
  if (m.ref?.kind === 'route') {
    const r = g.network?.routes[m.ref.id];
    store.navigate('network');
    if (r && r.status !== 'closed') store.openModal(r.status === 'study' || r.status === 'case' || r.status === 'launching' ? { kind: 'routeLaunch', routeId: r.id } : { kind: 'route', routeId: r.id });
    return;
  }
  // v0.23.1 'Next 757/767 classes can be booked': the planner itself, on that type and crew group.
  const next = m.ref?.kind === 'crew' ? /^classes:(.+):(pilot|cabin)$/.exec(m.ref.id) : null;
  if (next) {
    store.navigate('crew', { view: 'plan' });
    store.openModal({ kind: 'classPlan', family: next[1] as RatingFamily, group: next[2] as 'pilot' | 'cabin' });
    return;
  }
  const link = m.ref ? refTarget(g, m.ref) : null;
  if (!link) return;
  if (link.offerId) {
    store.navigate('contracts', { view: 'market' });
    store.openModal(offerModal(g, link.offerId));
  } else store.navigate(link.tab, { sel: link.sel, view: link.view });
  // Crew problems on a flight still to fly: its sheet carries 'Adjust crew'.
  if (m.cat === 'crew' && m.ref?.kind === 'flight' && g.flights[m.ref.id]?.status === 'scheduled') store.openModal({ kind: 'sheet', refs: [m.ref] });
}

/**
 * v0.9 round 4 (§5.3 override): a head's note carries a Change action: a flight still to fly opens Crew Control, a
 * receivable still unpaid asks the late-payment decision again (the head never takes it twice). What the player then
 * does within 2 h counts as overridden on the Team view.
 */
function changeOf(g: GameState, m: Message): (() => void) | null {
  if (m.topic !== 'head' || !m.ref) return null;
  if (m.ref.kind === 'flight' && g.flights[m.ref.id]?.status === 'scheduled') return () => store.openModal({ kind: 'crewControl', flightId: m.ref!.id });
  if (m.ref.kind === 'receivable' && g.finance.receivables.some((r) => r.id === m.ref!.id && r.paid === null)) {
    return () => {
      const r = store.act((gg) => reopenLatePayment(gg, m.ref!.id), { toastOk: false });
      if (r.ok && r.data) store.openModal({ kind: 'decision', decisionId: r.data.decisionId });
    };
  }
  return null;
}

function Decisions({ g }: { g: GameState }) {
  if (!g.decisions.length) return null;
  return (
    <div className="col gap-8 mb-16">
      {g.decisions.map((d) => {
        const def = d.options.find((o) => o.id === d.defaultOption);
        // v0.7.1: the severity badge from the decision's card (its flight, aircraft or the decision itself).
        const card = (d.ref ? problemAt(g, d.ref) : null) ?? problemAt(g, { kind: 'decision', id: d.id });
        return (
          <button key={d.id} className="card sc-decision-card" onClick={() => store.openModal({ kind: 'decision', decisionId: d.id })}>
            {/* v0.27 (visuals over text) the time left to decide as a ring that empties. */}
            <Ring value={timeLeftShare(g.now, d.t, d.expires)} size={44} tone={timeLeftShare(g.now, d.t, d.expires) < 0.25 ? 'bad' : 'warn'} label={expiryLabel(g.now, d.expires)}><Hourglass className="sc-ico-s" /></Ring>
            <span className="grow col gap-4" style={{ minWidth: 0 }}>
              {/* v0.12.1 the title on its own line: the badges no longer squeeze it to one letter on iPad. */}
              <b className="sc-tile-title">{d.title}</b>
              {card && <span className="row gap-8 wrap"><HurtBadges badges={card.hurt.badges} level={card.hurt.level} /></span>}
              <span className="small muted sc-clamp">{d.body}</span>
              <span className="tiny dim">{expiryLabel(g.now, d.expires)}{def ? ` · then: ${def.label}` : ''}</span>
            </span>
            <span className="btn btn-primary">Decide</span>
          </button>
        );
      })}
    </div>
  );
}

/** The unfolded card under a message: the live problem, or 'dealt with' with the words from when it was posted. */
function Explain({ g, m }: { g: GameState; m: Message }) {
  const card = (m.problem ? problemFor(g, m.problem) : null) ?? (m.ref && !m.problem ? problemAt(g, m.ref) : null);
  if (card) return <>{<ProblemCardView card={card} g={g} />}<CheckedLines m={m} /></>;
  // An offer that has gone was never a problem: no 'dealt with'.
  if (isOpportunity(m)) return <div className="pc dealt"><div className="row gap-8"><Dot tone="off" /><b>This offer has gone</b></div><div className="small muted">The client placed the work elsewhere. New offers land on the Contracts market.</div></div>;
  return (
    <div className="pc dealt">
      <div className="row gap-8"><Dot tone="good" /><b>This has been dealt with</b></div>
      <div className="small muted">{m.body}</div>
      {m.hurt && <div className="row gap-8 small dim">At the time: <HurtBadges badges={hurtBadges(m.hurt)} level={m.hurt.level} /></div>}
    </div>
  );
}

/** Alarm self-check: the evidence a crew alarm was checked with before it chimed (who, which limit, value vs limit, when). */
function CheckedLines({ m }: { m: Message }) {
  if (!m.checked?.length) return null;
  return (
    <div className="sc-checked-box small">
      <b className="good">Checked ✓</b>
      <ul>{m.checked.map((l, i) => <li key={i} className="muted">{l}</li>)}</ul>
    </div>
  );
}

/** v0.9 the row's mark: crew out of hours (TimerOff) and crew shortage (Users) at the red stage, an achievement's trophy,
 *  a department head's icon. v0.27 (visuals over text) every message wears a tile: its topic's or category's icon,
 *  tinted by its tone, with a dot while unread (inboxVisual.ts msgGlyph). */
const GLYPH: Record<Exclude<MsgGlyph, 'head'>, ComponentType<{ className?: string }>> = {
  hours: TimerOff, crewRed: Users, trophy: Trophy, market: Tag, world: Globe2, route: Route, ladder: TrendingUp, scenario: Flag,
  ops: Plane, crew: Users, commercial: Briefcase, tech: Wrench, finance: Banknote, company: Building2, goal: Flag,
};
const GLYPH_LABEL: Partial<Record<MsgGlyph, string>> = { hours: 'Crew out of hours', crewRed: 'Crew shortage', trophy: 'Achievement' };

function MsgIcon({ m }: { m: Message }) {
  const k = msgGlyph(m);
  const head = k === 'head' && m.ref?.kind === 'head' ? HEAD_DEFS[m.ref.id as HeadId] : undefined;
  // A head's note about something else (a receivable, a flight) wears its category's icon.
  const Ico = k === 'head' ? (head ? null : GLYPH[m.cat]) : GLYPH[k];
  const tone = k === 'trophy' ? 'gold' : k === 'crewRed' ? 'bad' : m.tone;
  return (
    <span className={`v27-msg-ico ${tone} ${m.read ? '' : 'unread'}`} aria-label={GLYPH_LABEL[k]} role={GLYPH_LABEL[k] ? 'img' : undefined}>
      {head ? <NamedIcon name={head.icon} className="sc-ico-s" /> : Ico && <Ico className="sc-ico-s" />}
    </span>
  );
}

/** The badge of a message: an offer's money is work on the table (blue), everything else what it costs. */
function MsgBadges({ m }: { m: Message }) {
  if (isOpportunity(m)) return m.hurt && m.hurt.money > 0 ? <span className="pc-badges"><span className="pc-badge opp">{usdShort(m.hurt.money)} of work</span></span> : null;
  const badges = messageBadges(m);
  return badges.length > 0 ? <HurtBadges badges={badges} level={m.hurt?.level ?? 'low'} /> : null;
}

/** 'Problems only': what is wrong right now, worst first (the same list behind every WHY? dot), each a tap to its card. */
function ProblemsNow({ g }: { g: GameState }) {
  const list = problems(g);
  if (!list.length) return null;
  return (
    <div className="col gap-8 mb-16">
      <div className="upper dim">Right now</div>
      {list.slice(0, 12).map((c) => (
        <button key={`${c.subject.kind}:${c.subject.ref.id}`} className={`pc pc-compact pc-now ${c.severity}`} onClick={() => store.openModal({ kind: 'problem', subject: c.subject })}>
          <ShieldAlert className={`sc-ico-s ${c.severity === 'red' ? 'bad' : 'warn'}`} />
          <b className="pc-what-s grow sc-tile-title">{c.what}</b>
          <HurtBadges badges={c.hurt.badges} level={c.hurt.level} />
          <ChevronRight className="sc-ico-s dim" />
        </button>
      ))}
      {list.length > 12 && <div className="tiny dim">… and {list.length - 12} more; the dots on each screen lead to them.</div>}
    </div>
  );
}

export function InboxScreen() {
  useRenderCount('inbox');
  const g = useGame();
  const [cat, setCat] = useState<MsgFilter>('all');
  const [more, setMore] = useState(false);
  const [explain, setExplain] = useState<string | null>(null);
  // v0.24 the message unfolded (one at a time).
  const [openId, setOpenId] = useState<string | null>(null);
  // v0.7: market alerts off hides their messages (they stay in the save).
  // v0.30.9 snoozed messages wait out of sight until their time.
  const msgs = g.messages.filter((m) => (m.topic !== 'market' || store.settings.marketAlerts || m.ref?.kind === 'rfp') && (!m.snooze || m.snooze <= g.now));
  const [grouped, setGrouped] = useState(true);
  const snoozed = g.messages.filter((m) => m.snooze && m.snooze > g.now).length;
  const hour = Math.floor(g.now / 60);
  // The problem filter asks the engine whether each message's problem is still live: once per hour / new message.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => filterMessages(msgs, cat, g), [g, msgs, cat, hour, g.messages.length]);
  // v0.30.9 one line per flight or aircraft: the newest, with the others folded under it.
  const groups = useMemo(() => (grouped ? groupMessages(list) : list.map((m) => ({ key: m.id, msgs: [m], tone: m.tone, unread: m.read ? 0 : 1 }))), [list, grouped]);
  const byLead = new Map(groups.map((x) => [x.msgs[0].id, x.msgs.slice(1)]));
  const lead = groups.map((x) => x.msgs[0]);
  const shown = more ? lead : lead.slice(0, PAGE);
  const unread = msgs.filter((m) => !m.read).length;
  const counts = new Map<string, number>();
  for (const m of msgs) if (!m.read) {
    counts.set(m.cat, (counts.get(m.cat) ?? 0) + 1);
    if (m.topic === 'market') counts.set('market', (counts.get('market') ?? 0) + 1);
    if (m.topic === 'world') counts.set('world', (counts.get('world') ?? 0) + 1);
    if (m.topic === 'network' && !m.read) counts.set('network', (counts.get('network') ?? 0) + 1);
    if (isProblemMessage(m, g)) counts.set('problems', (counts.get('problems') ?? 0) + 1);
  }
  const markAll = () => store.update((gg) => void markRead(gg, gg.messages.filter((m) => store.shows(m)).map((m) => m.id)));
  const anyProblem = problems(g).length > 0 || g.decisions.length > 0 || msgs.some((m) => m.tone === 'bad' && g.now - m.t <= PROBLEM_RECENT);
  const cats: { id: MsgFilter; label: string }[] = [
    MSG_CATS[0],
    ...(anyProblem ? [{ id: 'problems' as const, label: 'Problems only' }] : []),
    ...MSG_CATS.slice(1).filter((c) => msgs.some((m) => m.cat === c.id)),
    ...(msgs.some((m) => m.topic === 'market') ? [{ id: 'market' as const, label: 'Market' }] : []),
    ...(msgs.some((m) => m.topic === 'world') ? [{ id: 'world' as const, label: 'World' }] : []),
    // v0.19 scheduled routes' notes.
    ...(msgs.some((m) => m.topic === 'network') ? [{ id: 'network' as const, label: 'Routes' }] : []),
  ];
  return (
    <div className="screen sc-inbox">
      <ScreenHead hint="inbox" title="Inbox" sub={`${g.decisions.length ? `${g.decisions.length} decision${g.decisions.length > 1 ? 's' : ''} waiting · ` : ''}${unread} unread`}>
        <button className={`btn ${grouped ? 'btn-on' : ''}`} onClick={() => setGrouped(!grouped)} aria-pressed={grouped} title="One line per flight or aircraft"><Layers /> Group</button>
        {snoozed > 0 && <span className="badge tiny row gap-4" title="Snoozed"><AlarmClock className="sc-ico-s" />{snoozed}</span>}
        <button className="btn" onClick={markAll} disabled={!unread}><CheckCheck /> Mark all read</button>
      </ScreenHead>
      <ScreenHint id="inbox" />
      <Decisions g={g} />
      <div className="sc-seg-wrap mb-8">
        <Tabs<MsgFilter> value={cat} onChange={(v) => { setCat(v); setMore(false); }} tabs={cats.map((c) => ({ id: c.id, label: c.label, count: c.id === 'all' ? unread || undefined : counts.get(c.id) }))} />
      </div>
      {cat === 'problems' && <ProblemsNow g={g} />}
      {!list.length ? (
        cat === 'problems' && problems(g).length > 0 ? null : <Empty icon={<InboxIcon />} title={cat === 'problems' ? 'No problems' : 'No messages'} />
      ) : (
        <div className="card sc-list">
          {shown.map((m) => {
            const prob = !!m.problem || m.tone === 'bad' || m.tone === 'warn';
            // v0.24 (the player: "tapping a message should expand the full message") a tap unfolds it in place: the
            // whole text and what can be done with it (open what it is about, explain, change); a second tap folds it.
            const open = openId === m.id;
            const on = open && explain === m.id;
            const change = open ? changeOf(g, m) : null;
            const go = open ? messageGoLabel(g, m.ref) : null;
            const toggle = () => {
              if (open) return setOpenId(null);
              setOpenId(m.id);
              setExplain(null);
              if (!m.read) store.update((gg) => void markRead(gg, [m.id]));
            };
            return (
              <div key={m.id} className={`sc-msg-wrap ${open ? 'on open' : ''}`}>
                <div className="sc-msg-line">
                  <button className={`sc-msg ${m.read ? 'read' : ''}`} onClick={toggle} aria-expanded={open}>
                    <MsgIcon m={m} />
                    <span className="grow col gap-4" style={{ minWidth: 0 }}>
                      {/* v0.12.1 title on its own line, badges and the date below it (iPad tiles showed 'C.'). */}
                      <b className={open ? 'sc-msg-title-open' : 'sc-tile-title'}>{m.title}</b>
                      <span className="row gap-8 wrap">{(byLead.get(m.id)?.length ?? 0) > 0 && <span className="badge tiny" title="More about the same flight or aircraft">+{byLead.get(m.id)!.length}</span>}<MsgBadges m={m} />{m.checked && <span className="sc-checked tiny good nowrap" title={m.checked.join('\n')}>Checked ✓</span>}<span className="tiny dim nowrap">{fmtDateTime(m.t)}</span></span>
                      <span className={`small muted ${open ? 'sc-msg-full' : 'sc-clamp'}`}>{m.body}</span>
                    </span>
                    {open ? <ChevronUp className="sc-ico-s dim" /> : <ChevronDown className="sc-ico-s dim" />}
                  </button>
                </div>
                {open && (byLead.get(m.id)?.length ?? 0) > 0 && (
                  <div className="sc-msg-more">
                    {byLead.get(m.id)!.map((x) => <div key={x.id} className={`tiny sc-msg-sub ${x.tone}`}><span className="dim nowrap">{fmtDateTime(x.t)}</span> <b>{x.title}</b></div>)}
                  </div>
                )}
                {open && (
                  <div className="sc-msg-acts">
                    {/* v0.30.9 a renewal: one tap signs it (same aircraft, same terms). */}
                    {m.topic === 'renewal' && m.ref?.kind === 'offer' && g.offers[m.ref.id]?.repeatOf && openRenewal(g, g.offers[m.ref.id].repeatOf!) && <button className="btn btn-sm btn-good" onClick={() => store.act((gg) => renewContract(gg, gg.offers[(m.ref as { id: string }).id].repeatOf!))}><RefreshCw />Renew</button>}
                    {/* v0.30.9 snooze it, or mute this kind of message (no sound, no badge; still listed here). */}
                    <button className="btn btn-sm btn-ghost" onClick={() => store.update((gg) => { const x = gg.messages.find((y) => y.id === m.id); if (x) x.snooze = gg.now + 4 * 60; })} title="Back in 4 hours"><AlarmClock />4 h</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => store.update((gg) => { const x = gg.messages.find((y) => y.id === m.id); if (x) x.snooze = gg.now + 24 * 60; })} title="Back tomorrow"><AlarmClock />1 day</button>
                    {store.settings.muted.includes(muteKey(m))
                      ? <button className="btn btn-sm btn-ghost" onClick={() => store.setSettings({ muted: store.settings.muted.filter((k) => k !== muteKey(m)) })}><Bell />Unmute</button>
                      : <button className="btn btn-sm btn-ghost" onClick={() => store.setSettings({ muted: [...store.settings.muted, muteKey(m)] })} title="No sound or badge for messages like this"><BellOff />Mute kind</button>}
                    {go && <button className="btn btn-primary btn-sm" onClick={() => openMessage(g, m)}>{go}<ChevronRight /></button>}
                    {prob && (
                      <button className={`btn btn-sm ${on ? 'btn-on' : ''}`} onClick={() => setExplain(on ? null : m.id)} aria-expanded={on}>
                        {on ? <X /> : <HelpCircle />}{on ? 'Hide' : 'Explain'}
                      </button>
                    )}
                    {change && <button className="btn btn-sm" onClick={change} aria-label="Change what the head did"><PencilLine />Change</button>}
                  </div>
                )}
                {on && <div className="sc-msg-card"><Explain g={g} m={m} /></div>}
              </div>
            );
          })}
          {list.length > shown.length && <button className="btn btn-ghost sc-more" onClick={() => setMore(true)}>Show all {list.length}</button>}
        </div>
      )}
    </div>
  );
}
