// Game shell for iPad landscape: top bar (company, UTC clock, speed control, cash, alerts, menu)
// and a left rail of nine screens (v0.23.1 Network). No ticker (calm visuals). DESIGN.md §6.1. Owner: architect → B5.
// v0.7.2: the live ops strip (OpsStrip) fills the space between the speed control and cash.

import {
  Bell, Search, Menu, Pause, Play, TrendingDown, TrendingUp,
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { fmtDate, fmtTime } from '../../engine/core/time';
import { TailBadge } from '../components/Logo';
import { money, moneyDelta } from '../format';
import { GameModals, GlobalModals } from '../game/Modals';
import { ErrorBoundary } from '../ErrorBoundary';
import { OpsMap } from '../map/OpsMap';
import { CompanyScreen } from '../screens/Company';
import { ContractsScreen } from '../screens/Contracts';
import { CrewScreen } from '../screens/Crew';
import { FinanceScreen } from '../screens/Finance';
import { FleetScreen } from '../screens/Fleet';
import { InboxScreen } from '../screens/Inbox';
import { NetworkScreen } from '../screens/Network';
import { OpsScreen } from '../screens/Ops';
import { ScheduleScreen } from '../screens/Schedule';
import { OpsBoard, OpsLogColumn, openNeed } from './OpsLog';
import { FavBar } from './FavBar';
import { NAV } from './nav';
import { ScenarioChip } from '../modals/ScenarioModals';
import { profitPerDay } from './cashRate';
import { type GameSpeed, SPEED_LABEL, type Tab, store, useClock, useGame, useStore } from '../store';
import { useMedia, useTier } from '../useMedia';
import { CLOCK_STEP, SPEEDS } from '../../engine/core/time';
import { ScreenHint } from '../components/ScreenHint';
import { eventAction, isSaveCombo, KEY_EVENT, keyCapture, navTitle, normKey, pauseYields, speedHint, type KeyAction } from '../keymap';
import { deviceNow } from '../device';

export { NAV } from './nav';

const count = (n: number) => (n > 99 ? '99+' : String(n));

/** Badges: open offers on Contracts; on Inbox the bell's rule (decisions + unread bad/warn), a dot for other unread. */
function useNavBadges(): Partial<Record<Tab, string>> {
  const g = useGame();
  // v0.16.1 the badge counts what the Market tab lists: never an offer the player's filter hides.
  const offers = Object.values(g.offers).filter((o) => o.status === 'open' && !o.hidden).length;
  // v0.30.9 a number for red only (decisions and bad news); amber and the rest are a dot (amber coloured).
  const red = g.decisions.length + g.messages.filter((m) => !m.read && m.tone === 'bad' && store.shows(m)).length;
  const b: Partial<Record<Tab, string>> = {};
  if (offers) b.contracts = count(offers);
  if (red) b.inbox = count(red);
  // v0.7: hidden market alerts don't light the dot.
  else if (g.messages.some((m) => !m.read && store.shows(m))) b.inbox = g.messages.some((m) => !m.read && m.tone === 'warn' && store.shows(m)) ? 'amber' : '';
  return b;
}

/** UTC date and time; the label moves in CLOCK_STEP minutes so it never flickers. */
function Clock() {
  const t = useClock();
  const s = store;
  const step = CLOCK_STEP[s.speed];
  const shown = Math.floor(t / step) * step;
  return (
    <div className="clock">
      <span className="date">{fmtDate(shown, true)}</span>
      <span className="time">{fmtTime(shown)} UTC</span>
    </div>
  );
}

/** v0.24.1 the speed actions (keymap.ts; by default 1, 2 and 4, and 3 for 4× as before). */
const SPEED_OF: Partial<Record<KeyAction, GameSpeed>> = { speed1: SPEEDS[0], speed2: SPEEDS[1], speed3: SPEEDS[2] };


/** Pause + labelled speeds (1× 2× 4×); static amber while a decision holds time. */
function SpeedControl() {
  const s = useStore();
  const hover = useMedia('(hover: hover)');
  const blocked = s.blocked;
  const running = !s.paused && !blocked;
  const hint = blocked ? 'Time is paused until you decide' : hover ? speedHint(s.settings.keys) || undefined : undefined;
  return (
    <div className={`speed ${blocked ? 'blocked' : ''}`} role="group" aria-label="Game speed" title={hint}>
      <button className={`sp-pause ${running ? '' : 'on'}`} onClick={() => s.togglePause()} aria-label={s.paused ? 'Resume' : 'Pause'} aria-pressed={!running}>
        {s.paused ? <Play /> : <Pause />}
      </button>
      <span className="sp-sep" aria-hidden />
      {SPEEDS.map((sp) => (
        <button key={sp} className={s.speed === sp ? (running ? 'on' : 'sel') : ''} onClick={() => s.setSpeed(sp)} aria-label={`Speed ${SPEED_LABEL[sp]}`} aria-pressed={running && s.speed === sp}>
          {SPEED_LABEL[sp]}
        </button>
      ))}
    </div>
  );
}

function CompanyPill() {
  const g = useGame();
  const c = g.company;
  return (
    <button className="airline-pill" onClick={() => store.navigate('company')} aria-label={`${c.name}: company`}>
      <TailBadge primary={c.livery.primary} secondary={c.livery.secondary} code={c.code} size={30} livery={c.livery} />
      <div className="col" style={{ gap: 2, minWidth: 0 }}>
        <span className="name ellipsis">{c.name}</span>
        <span className="lvl ellipsis">{c.icao} · {c.homeBase}</span>
      </div>
    </button>
  );
}

function CashBlock() {
  const g = useGame();
  const cash = g.company.cash;
  // v0.12 profit per day (green / red), recomputed at most hourly.
  const hour = Math.floor(g.now / 60);
  const rate = useMemo(() => profitPerDay(g), [g, hour]); // eslint-disable-line react-hooks/exhaustive-deps
  const rateText = rate ? `${moneyDelta(Math.round(rate.perDay))}/day` : '';
  const rateWhy = rate ? (rate.basis === 'lastMonth' ? 'Profit per day last month' : 'Profit per day this month, with rent, insurance, overhead, salaries and one-off costs (approvals, checks, refits, hiring, compensation) spread over the month') : '';
  return (
    <button className="tb-cash" onClick={() => store.navigate('finance')} aria-label={`Cash ${money(cash)}${rate ? `, ${rateText}` : ''}: finance`} title={rateWhy || undefined}>
      {/* v0.12 '$2.97M cash' on one line; the profit-per-day pill under the amount, right edges aligned */}
      <span className={`v ${cash < 0 ? 'bad' : ''}`}>{money(cash)}</span>
      <span className="sl">cash</span>
      {rate && (
        <span className={`tb-rate ${rate.perDay >= 0 ? 'up' : 'down'}`}>
          {rate.perDay >= 0 ? <TrendingUp aria-hidden /> : <TrendingDown aria-hidden />}
          <b>{money(Math.abs(Math.round(rate.perDay)))}</b><i>/day</i>
        </span>
      )}
    </button>
  );
}

/** v0.30.9 why is this red: a decision first, else the soonest red need, else the Inbox. */
export function fixTop(): void {
  const g = store.game;
  if (!g) return;
  if (g.decisions.length) return store.openModal({ kind: 'decision', decisionId: g.decisions[0].id });
  const n = [...store.needs].filter((x) => x.tone === 'bad').sort((a, b) => a.when - b.when)[0] ?? [...store.needs].sort((a, b) => a.when - b.when)[0];
  if (n) openNeed(n);
  else store.navigate('inbox');
}

function Alerts() {
  const g = useGame();
  const n = g.decisions.length + g.messages.filter((m) => !m.read && m.tone === 'bad' && store.shows(m)).length;
  const amber = !n && g.messages.some((m) => !m.read && m.tone === 'warn' && store.shows(m));
  return (
    <>
      {/* v0.30.9 search everything (⌘K / Ctrl+K). */}
      <button className="btn btn-ghost btn-icon" onClick={() => store.openModal({ kind: 'search' })} aria-label="Search" title="Search (⌘K)"><Search /></button>
      <span className="bell-wrap">
        <button className="btn btn-ghost btn-icon bell" onClick={() => store.navigate('inbox')} aria-label={`Inbox${n ? `, ${n} alerts` : amber ? ', heads-ups' : ''}`}>
          <Bell />
          {amber && <span className="pip dot amber" />}
        </button>
        {/* v0.30.9 the red count is its own button: straight to the most urgent fix. */}
        {n > 0 && <button className="pip pip-go" onClick={fixTop} title="Fix the most urgent" aria-label={`${n} alerts: fix the most urgent`}>{count(n)}</button>}
      </span>
      <button className="btn btn-ghost btn-icon" onClick={() => store.openModal({ kind: 'menu' })} aria-label="Menu"><Menu /></button>
    </>
  );
}

function TopBar({ compact }: { compact: boolean }) {
  const s = useStore();
  return (
    <header className="topbar">
      <CompanyPill />
      <div className="tb-sep" />
      <Clock />
      <SpeedControl />
      {/* v0.27.7 the departure board: the newest event (no pop-ups). v0.28.1 it also says why the clock stopped. */}
      <div className="tb-strip">
        <OpsBoard compact={compact} />
      </div>
      <div className="tb-right">
        {/* v0.12 a scenario's stars so far and its days left (a tap: the goals). */}
        {s.game?.scen && <ScenarioChip g={s.game} />}
        <CashBlock />
        <Alerts />
      </div>
    </header>
  );
}

function Rail() {
  const s = useStore();
  const badges = useNavBadges();
  // v0.24.1 a keyboard's shortcut in each button's tooltip (not on touch-only devices: no hover, no keys).
  const keyTips = deviceNow().input !== 'touch';
  return (
    <nav className="sidebar rail" aria-label="Sections">
      {NAV.map((n) => {
        const active = s.nav.tab === n.tab;
        const b = badges[n.tab];
        return (
          <button key={n.tab} className={`nav-item ${active ? 'active' : ''}`} onClick={() => s.navigate(n.tab)} data-nav={n.tab} title={keyTips ? navTitle(n.label, s.settings.keys, n.tab) : undefined} aria-current={active ? 'page' : undefined} aria-label={b === 'amber' ? `${n.label}, heads-ups` : b ? `${n.label}, ${b}` : b === '' ? `${n.label}, unread` : n.label}>
            <span className="ico">
              {n.icon}
              {b !== undefined && <span className={`nb ${b === 'amber' ? 'dot amber' : b ? (n.tab === 'contracts' ? 'info' : '') : 'dot'}`}>{b === 'amber' ? '' : b}</span>}
            </span>
            <span className="lbl">{n.short}</span>
          </button>
        );
      })}
    </nav>
  );
}

export function Shell() {
  const s = useStore();
  const tier = useTier();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // v0.24.1 Settings › Key bindings is waiting for a key: that press is its.
      if (keyCapture.on) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      // v0.24.1 ⌘S / Ctrl+S saves now (the browser's "save page" is no use here).
      if (isSaveCombo(e)) {
        e.preventDefault();
        if (e.repeat || !store.game || store.game.gameOver) return;
        const ok = store.saveAuto(true);
        store.toast(ok ? 'good' : 'bad', ok ? 'Saved' : 'Could not save', ok ? undefined : 'Browser storage is full or unavailable.');
        return;
      }
      // v0.30.9 ⌘K / Ctrl+K: search.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!e.repeat && store.game && !store.game.gameOver) store.openModal({ kind: 'search' });
        return;
      }
      // v0.12 ⌘1 / Ctrl+1 belong to the browser (tabs).
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // v0.30.9 the arrow keys step the boards a day too.
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !store.modal && (store.nav.tab === 'schedule' || store.nav.tab === 'crew')) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(KEY_EVENT, { detail: e.key === 'ArrowLeft' ? 'boardBack' : 'boardFwd' }));
        return;
      }
      if (e.key === 'Escape') {
        if (!store.modal && !e.repeat) store.openModal({ kind: 'menu' });
        return;
      }
      const a = eventAction(store.settings.keys, e);
      if (!a) return;
      const free = !store.modal;
      const tab = store.nav.tab;
      // Held keys repeat only the zoom and the day steps.
      if (e.repeat && !(a === 'zoomIn' || a === 'zoomOut' || a === 'boardBack' || a === 'boardFwd')) return;
      if (a === 'pause') {
        // v0.25 Space on a focused dialog button presses the button; it does not also pause or run the game.
        if (pauseYields(normKey(e), !!store.modal, document.activeElement as HTMLElement | null)) return;
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur?.();
        store.togglePause();
      } else if (SPEED_OF[a]) {
        if (free) store.setSpeed(SPEED_OF[a]!);
      } else if (a.startsWith('tab.')) {
        if (free) store.navigate(a.slice(4) as Tab);
      } else if (a === 'keys') {
        if (free || store.modal?.kind === 'menu' || store.modal?.kind === 'settings') store.openModal({ kind: 'keys' });
      } else if (free && (((a === 'zoomIn' || a === 'zoomOut') && tab === 'map') || (a.startsWith('board') && (tab === 'schedule' || tab === 'crew')))) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(KEY_EVENT, { detail: a }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const tab = s.nav.tab;
  return (
    <div className={`shell acmi ${tier === 'compact' ? 'compact-acmi' : 'medium'} ${s.settings.opsLogOpen && tier !== 'compact' ? 'log-open' : ''}`}>
      <TopBar compact={tier === 'compact'} />
      <Rail />
      <main className={`main ${tab === 'map' ? 'no-scroll' : ''} ${s.settings.favs.length || s.settings.practice ? 'has-favs' : ''}`}>
        <FavBar />
        {/* v0.14.1 (CODE-06) a screen that fails to draw shows a calm panel; the bar, the rail and the game go on. */}
        <ErrorBoundary scope="screen" resetKey={tab}>
        {tab === 'map' && <OpsMap />}
        {/* The map hint sits where the selection panel opens: hidden while one is open. */}
        {tab === 'map' && !s.nav.sel && <ScreenHint id="map" className="float" />}
        {tab === 'ops' && <OpsScreen />}
        {tab === 'contracts' && <ContractsScreen />}
        {tab === 'network' && <NetworkScreen />}
        {tab === 'schedule' && <ScheduleScreen />}
        {tab === 'crew' && <CrewScreen />}
        {tab === 'fleet' && <FleetScreen />}
        {tab === 'finance' && <FinanceScreen />}
        {tab === 'company' && <CompanyScreen />}
        {tab === 'inbox' && <InboxScreen />}
        </ErrorBoundary>
      </main>
      {/* v0.27.7 the Ops log: folded to a strip of dots on the right edge, or open as its own column. */}
      <ErrorBoundary scope="screen" resetKey="oplog">
        <OpsLogColumn compact={tier === 'compact'} />
      </ErrorBoundary>
      <ErrorBoundary scope="modal" resetKey={s.modal}>
        <GameModals />
        <GlobalModals />
      </ErrorBoundary>
    </div>
  );
}
