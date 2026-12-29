// Ops Map (B4): the calm, full-bleed live map (DESIGN.md §6.2). Night terminator and the selected
// aircraft's arcs under the airports; offer pins and every aircraft above, drawn where it really is
// (parked at a stand, in the hangar, or gliding along its great circle to its eta). Right-hand
// panels for the selection, a fleet strip bottom left and an "up next" card top left.
// v0.5.2: every airborne leg shows its path (typed: operating / positioning / ferry), airline legs our crew
// ride are grey icons with their flight number; Up Next and the panels carry the same type labels.
// v0.7: aircraft appear at their handover site once handed over (DELIVERY tag until home); a selected aircraft's
// arcs show its whole delivery / return / refit ferry chain.
// v0.7.2: Up Next is a compact departures board (5 rows, grid lines, the "?" legend in its header) that folds away.
// v0.8: world-event zones painted with the land (static), their labels and event pins (tap → event panel); a
// dry-leased-out aircraft stands at the lessee's base in their paint with a LEASED tag.
// v0.9: CREW OUT OF HOURS beside CREW SHORT (Up Next, fleet chips, legend); a selected aircraft's crew changes at a fuel
// stop (slip crews' airline legs and a tappable crew-change mark, static; panel per crew change).
// v0.12 Visual A: a soft day/night (city lights removed in v0.11.2 at the player's ask), top-down silhouettes per type, flown/to-go lines with contrails,
// weather and closure marks on airports, and spotter mode (binoculars: follow one airborne aircraft, a view only).

import { ArrowLeftRight, Binoculars, ChevronDown, ChevronLeft, ChevronRight, CloudLightning, ChevronUp, HelpCircle, LayoutGrid, TimerOff, Users, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PopBox, usePopover } from '../components/Term';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { typeOf } from '../../engine/core/perf';
import { DAY, fmtTime } from '../../engine/core/time';
import type { GameState, Ref } from '../../engine/core/types';
import { slipsOfAircraft } from '../../engine/crew';
import { commercialFlightsBetween, FLIGHT_TYPE_HINT, FLIGHT_TYPE_LABEL, worldEventPins, worldZones } from '../../engine/ops';
import { store, useClock, useGame, useStore, useTheme } from '../store';
import { aircraftMarks, stripOrder } from '../opsLog';
import { ghostOut } from '../motion';
import { openMark } from '../shell/OpsLog';
import { COMPACT_SHORT, useTouch } from '../useMedia';
import { AircraftLayer, ArcsLayer, CommercialLayer, DiversionLayer, divMarks, HIT_R, type LiveShared, NightLayer, newShared, PathsLayer, PinsLayer, pinOffset, SlipArcsLayer, SlipMarksLayer, TAG_DY, WeatherLayer, WX_OFF } from './LiveLayers';
import { SpotterPanel } from './Spotter';
import { SIL_COLOURS, silhouette } from './silhouettes';
import { nextDeparture, SPOT_SECONDS, spotList, spotNext } from './spotter';
import { wxMarks, type WxMark } from './weather';
import { MapPanel, TypeKey } from './MapPanels';
import { RouteCard, RouteLinesLayer, routeSectors } from '../screens/network/live';
import { KEY_EVENT } from '../keymap';
import { ALERT_CHIP, awaitingDelivery, chipInfo, commercialById, fleetGroups, fitCodes, onMap, fitFresh, isCommercialId, JET_PATH, mapAirports, offerPins, parseSlipId, pickNearest, placeEventPins, placeSlipMarks, selectedLegs, shortIndex, slipArcs, slipWindow, tourRoutes, upNextFolded, upNextRows, upNextWhen } from './mapLogic';
import { EventPinsLayer, hatchUnit, ZoneGround, ZoneLabels } from './WorldLayer';
import { type FocusAt, type MapAirport, type MapLayerCtx, type Pad, type View, WorldMap } from './WorldMap';
import { HintNote } from '../components/ScreenHint';
import { cssRect } from '../device';
import { safe } from './safe';
import { GlobeButton, GlobeHost, GlobeNote, useGlobe } from './GlobeSwitch';

/** Panel width (px) kept clear when revealing a selection, and the fleet strip's height. */
const PANEL_W = 360;
const STRIP_H = 70;
/** Screen px around an aircraft icon its labels can reach (left, top, right, bottom: reg and DELIVERY tag under it). */
const AC_LABEL_BOX: [number, number, number, number] = [36, 20, 36, 46];

/** The aircraft of a crew-change selection id. */
const slipAcOf = (g: GameState, id: string) => {
  const f = parseSlipId(id);
  return f ? g.flights[f]?.aircraftId ?? undefined : undefined;
};

/** View per game, so a tab switch returns to the same framing. */
const views = new WeakMap<GameState, { view: View | null }>();

/** Full chips (172 px) up to this many aircraft (fewer with the panel open), compact ones (136 px) beyond. */
const FULL_CHIPS = 5;

/**
 * v0.18.3 the fleet strip: one row of chips that ends before the map's control column (zoom, globe, full screen) and
 * scrolls sideways (touch with momentum and snap, trackpad, and a mouse wheel turned sideways). Soft fades mark the
 * hidden ends; '+N' pages to the next chips; past the room, an All aircraft chip opens a sorted sheet (flying, next
 * departure, on the ground, leased out or delivering). Was: a fixed row whose last chips ran under the controls and
 * could not be reached.
 */
function FleetStrip({ g, sel, panelOpen, marks }: { g: GameState; sel?: Ref; panelOpen: boolean; marks: ReturnType<typeof aircraftMarks> }) {
  // v0.28.1 aircraft that need the player first (most urgent first), back in place once solved.
  const needs = store.needs;
  const list = stripOrder(Object.values(g.fleet), needs);
  const lead = list[0] && needs.some((n) => n.aircraftId === list[0].id) ? list[0].id : '';
  const row = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ over: false, left: false, hidden: 0 });
  const [all, setAll] = useState(false);
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const over = el.scrollWidth > el.clientWidth + 2;
    const r = el.getBoundingClientRect();
    let hidden = 0;
    for (const c of el.children) if ((c as HTMLElement).getBoundingClientRect().right > r.right + 2) hidden++;
    setEdge((e) => (e.over === over && e.left === el.scrollLeft > 2 && e.hidden === hidden ? e : { over, left: el.scrollLeft > 2, hidden }));
  }, []);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // A mouse wheel turned up/down scrolls the row sideways; the map under it never zooms from the strip.
    const wheel = (e: WheelEvent) => {
      e.stopPropagation();
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      e.preventDefault();
      if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) el.scrollLeft += e.deltaX;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { ro.disconnect(); el.removeEventListener('wheel', wheel); };
  }, [measure, list.length]);
  // A new alarm brings the row back to its start, where the aircraft now is.
  useEffect(() => {
    if (lead) row.current?.scrollTo({ left: 0, behavior: 'smooth' });
  }, [lead]);
  // The selected aircraft's chip scrolls into view (tapped on the map, or from the sheet).
  useEffect(() => {
    if (sel?.kind !== 'aircraft') return;
    // By hand on the row only (scrollIntoView would also nudge the map, an overflow-hidden scroller).
    const el = row.current;
    const c = el?.querySelector<HTMLElement>(`[data-ac="${sel.id}"]`);
    if (!el || !c) return;
    const a = c.offsetLeft - el.offsetLeft;
    const pad = 48;
    if (a - pad < el.scrollLeft) el.scrollTo({ left: Math.max(0, a - pad), behavior: 'smooth' });
    else if (a + c.offsetWidth + pad > el.scrollLeft + el.clientWidth) el.scrollTo({ left: a + c.offsetWidth + pad - el.clientWidth, behavior: 'smooth' });
  }, [sel?.kind, sel?.id]);
  if (!list.length) return null;
  // Fixed-width chips: the hourly status text never reflows the strip.
  const compact = list.length > (panelOpen ? FULL_CHIPS - 1 : FULL_CHIPS);
  // v0.7.1: a crew-short flight turns its aircraft's chip amber/red ("CREW SHORT 08:34").
  const short = shortIndex(g).byAircraft;
  const page = (dir: 1 | -1) => {
    const el = row.current;
    if (el) el.scrollBy({ left: dir * Math.max(120, el.clientWidth - 80), behavior: 'smooth' });
  };
  const fades = `${edge.left ? ' fade-l' : ''}${edge.over && edge.hidden ? ' fade-r' : ''}`;
  return (
    <div className={`ops-strip ${compact ? 'compact' : ''}`}>
      {edge.over && (
        <button className="ops-all-btn" onClick={() => setAll((v) => !v)} aria-expanded={all} aria-label={`All aircraft (${list.length})`} title="All aircraft">
          <LayoutGrid aria-hidden /><span className="ops-all-n num">{list.length}</span>
        </button>
      )}
      <div className="ops-strip-wrap">
        <div ref={row} className={`ops-strip-row${fades}`} role="list" aria-label="Fleet" onScroll={measure}>
          {list.map((ac) => {
            const ci = chipInfo(g, ac, g.now, short.get(ac.id));
            const on = sel?.kind === 'aircraft' && sel.id === ac.id;
            // v0.27.7 Needs you on its card: a glow and a short badge (CREW, HOURS, AOG).
            const mk = marks.get(ac.id);
            const alert = mk && mk.tone !== 'good' ? mk : null;
            return (
              <button key={ac.id} data-ac={ac.id} role="listitem" className={`ops-chip ${on ? 'on' : ''} ${alert ? `alert t-${alert.tone}` : ''}`} title={`${ac.reg} · ${alert ? `${alert.tag} · ` : ''}${ci.line}`} onClick={() => (alert?.need ? openMark(ac.id, alert.need) : store.select(on ? undefined : { kind: 'aircraft', id: ac.id }))}>
                {alert?.badge && <span className="ops-chip-badge" aria-hidden>{alert.badge}</span>}
                <span className={`op-dot ${ci.tone}`} aria-hidden />
                <span className="ops-chip-t">
                  <b className="mono">{ac.reg}</b>
                  <span className="small muted mono">{compact ? ci.short : ci.line}</span>
                </span>
              </button>
            );
          })}
        </div>
        {edge.left && <button className="ops-strip-back" onClick={() => page(-1)} aria-label="Earlier aircraft" title="Earlier aircraft"><ChevronLeft aria-hidden /></button>}
      </div>
      {edge.over && edge.hidden > 0 && (
        <button className="ops-more" onClick={() => page(1)} aria-label={`${edge.hidden} more aircraft`} title="More aircraft"><span className="num">+{edge.hidden}</span><ChevronRight aria-hidden /></button>
      )}
      {all && <FleetSheet g={g} sel={sel} onClose={() => setAll(false)} short={short} />}
    </div>
  );
}

/** v0.18.3 All aircraft: the whole fleet in groups, one tap selects (and closes). Esc or a tap elsewhere closes. */
function FleetSheet({ g, sel, onClose, short }: { g: GameState; sel?: Ref; onClose: () => void; short: ReturnType<typeof shortIndex>['byAircraft'] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = (e: PointerEvent) => { const t = e.target as HTMLElement; if (!ref.current?.contains(t) && !t.closest?.('.ops-all-btn')) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', off, true); document.removeEventListener('keydown', key); };
  }, [onClose]);
  const groups = fleetGroups(g, g.now);
  return (
    <div ref={ref} className="ops-all card" role="dialog" aria-label="All aircraft">
      <div className="row between ops-all-h"><span className="upper dim">All aircraft · {Object.keys(g.fleet).length}</span><button className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close"><X /></button></div>
      <div className="ops-all-body">
        {groups.map((gr) => (
          <div key={gr.key} className="ops-all-g">
            <div className="tiny upper dim ops-all-gt">{gr.title} · {gr.ids.length}</div>
            {gr.ids.map((id) => {
              const ac = g.fleet[id];
              const ci = chipInfo(g, ac, g.now, short.get(id));
              const on = sel?.kind === 'aircraft' && sel.id === id;
              return (
                <button key={id} className={`ops-all-row ${on ? 'on' : ''}`} onClick={() => { store.select({ kind: 'aircraft', id }); onClose(); }}>
                  <span className={`op-dot ${ci.tone}`} aria-hidden />
                  <b className="mono">{ac.reg}</b>
                  <span className="tiny dim">{typeOf(ac.typeId).short}</span>
                  <span className="small muted mono ops-all-l">{ci.line}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Whole UTC days from `now` to `t` (0 = today), shown as +1 after a time on a later day. */
const dayOff = (now: number, t: number) => Math.floor(t / DAY) - Math.floor(now / DAY);

/** '07:00', '07:00+1' tomorrow, 'Mon 07:00' this week, '5 Apr 07:00' further out (v0.25: never cut off). */
function depLabel(now: number, t: number) {
  const d = dayOff(now, t);
  if (d > 1) return <>{upNextWhen(now, t)}</>;
  return <>{fmtTime(t)}{d === 1 && <sup className="dim">+1</sup>}</>;
}

/** v0.7.1 colour legend for the map's crew layer: what the lines, icons, dots and chips mean. */
const LEGEND: { swatch: ReactNode; label: ReactNode }[] = [
  { swatch: <TypeKey type="operating" />, label: 'Solid green: our aircraft flying passengers' },
  { swatch: <TypeKey type="positioning" />, label: 'Dotted amber: our aircraft flying empty (positioning or ferry)' },
  { swatch: <TypeKey type="deadhead" />, label: 'Thin dotted grey: our crew riding an airline or a private jet' },
  { swatch: <svg width={16} height={16} viewBox="0 0 24 24" aria-hidden><path d={JET_PATH} fill="#848ea2" stroke="#d3d9e4" strokeWidth={1.5} /></svg>, label: 'Grey icon: an airline flight or a private jet (their aircraft, our crew)' },
  { swatch: <span className="op-dot good" />, label: 'Green dot: the flight has a legal crew' },
  { swatch: <span className="op-dot warn" />, label: 'Amber: tight, or a crew shortage two days out' },
  { swatch: <span className="op-dot bad" />, label: 'Red: no legal crew, under 12 hours to go (CREW SHORTAGE)' },
  { swatch: <TimerOff className="ops-help-ooh" aria-hidden />, label: 'Crew out of hours: someone rostered has reached a legal limit' },
  { swatch: <ArrowLeftRight className="ops-help-slip" aria-hidden />, label: 'Crew change at a fuel stop: a fresh crew flies in and takes over' },
  { swatch: <span className="op-dot air" />, label: 'Blue: airborne' },
  { swatch: <span className="op-dot" />, label: 'Grey chip: idle, or a delivery not yet started' },
  { swatch: <span className="ops-help-ap" />, label: 'White dot: an airport we fly to, or where our crew are at a hotel' },
  // v0.12 Visual A.
  { swatch: <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden><path d="M1 8H8" stroke="var(--path-operating)" strokeWidth={2} /><path d="M9 8H15" stroke="var(--path-operating)" strokeWidth={2} strokeDasharray="2.5 2" /></svg>, label: 'Solid behind an aircraft: flown; dashed ahead: still to fly' },
  { swatch: <CloudLightning className="ops-help-wx" aria-hidden />, label: 'Storm, cloud or moon on an airport: closed or limited by weather, a curfew or an event. Tap it' },
  { swatch: <Binoculars className="ops-help-spot" aria-hidden />, label: 'Binoculars: spotter mode. Follow one aircraft and watch it fly' },
  // v0.12 our aircraft are painted by family, so the type reads at a glance.
  {
    swatch: <svg width={16} height={16} viewBox="-8 -8 16 16" aria-hidden><path d={silhouette('a320ceo', 15).body} fill={SIL_COLOURS[0].colour} /></svg>,
    label: <span className="ops-help-fams">Our aircraft, coloured by family: {SIL_COLOURS.map((c) => <span key={c.family} className="ops-help-fam"><i style={{ background: c.colour }} />{c.label}</span>)}</span>,
  },
];

function MapLegend() {
  // v0.23.1 on the page itself, whole on the screen (Term.tsx PopBox): inside the Up next panel it was cut off by the
  // panel's own edge, and lost entirely with the panel folded (player report bmwdgkcfg2ur3).
  const [open, toggle, close] = usePopover();
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <div className="ops-help">
      <button ref={ref} className="btn btn-ghost btn-icon ops-help-btn" onClick={toggle} aria-label="What the colours mean" aria-expanded={open} title="What the colours mean"><HelpCircle /></button>
      {open && ref.current && (
        <PopBox anchor={ref.current} onClose={close} label="What the colours mean" className="ops-help-pop">
          <HintNote id="map" />
          <div className="row between ops-help-h"><span className="upper dim">What the colours mean</span><button className="btn btn-ghost btn-icon" onClick={close} aria-label="Close"><X /></button></div>
          {LEGEND.map((l, i) => <div key={i} className="ops-help-row"><span className="ops-help-sw">{l.swatch}</span><span>{l.label}</span></div>)}
        </PopBox>
      )}
    </div>
  );
}

/** Up Next fold: a per-viewer convenience (browser storage can be missing or blocked; defaults open). v0.25 a phone on
 *  its side starts folded (the board covered a third of the map) until the player opens it ('0' remembers that). */
const FOLD_KEY = 'bh:upNextCollapsed';
const readFold = () => {
  let v: string | null = null;
  try { v = localStorage.getItem(FOLD_KEY); } catch { /* not stored */ }
  return upNextFolded(v, typeof window !== 'undefined' && !!window.matchMedia?.(COMPACT_SHORT).matches);
};
const writeFold = (v: boolean) => {
  try { localStorage.setItem(FOLD_KEY, v ? '1' : '0'); } catch { /* not stored */ }
};

/** Up Next rows (a departures board). */
const NEXT_ROWS = 5;

/** v0.30.9 the next 6 hours as a line: one dot per departure (green on time, amber late, red needs you); tap: the leg. */
function Next6({ g, now }: { g: GameState; now: number }) {
  const span = 6 * 60;
  const short = shortIndex(g).byFlight;
  const legs = Object.values(g.flights).filter((f) => f.aircraftId && f.kind !== 'deadhead' && (f.status === 'scheduled' || f.status === 'enroute') && f.std + f.delay >= now - 30 && f.std + f.delay < now + span);
  if (!legs.length) return null;
  return (
    <div className="nx6" aria-label={`${legs.length} departures in the next 6 hours`}>
      <span className="nx6-line" aria-hidden>{[1, 2, 3, 4, 5].map((h) => <i key={h} style={{ left: `${(h / 6) * 100}%` }} />)}</span>
      {legs.map((f) => {
        const t = Math.max(0, f.std + f.delay - now);
        const tone = short.has(f.id) ? 'bad' : f.delay > 15 ? 'warn' : f.status === 'enroute' ? 'air' : 'good';
        return <button key={f.id} className={`nx6-dot ${tone}`} style={{ left: `${(t / span) * 100}%` }} onClick={() => store.openModal({ kind: 'leg', flightId: f.id })} title={`${f.no} ${f.from}→${f.to}${f.delay > 15 ? ` · ${f.delay} min late` : ''}`} aria-label={`${f.no} ${f.from} to ${f.to}`} />;
      })}
      <span className="nx6-l tiny dim">now</span><span className="nx6-r tiny dim">+6 h</span>
    </div>
  );
}

function UpNext({ g }: { g: GameState }) {
  // Steps with the clock label (10–30 game min), so a leg that has gone drops out between hourly emits.
  const now = useClock();
  const [folded, setFolded] = useState(readFold);
  const list = upNextRows(g, NEXT_ROWS, now);
  if (!list.length) return null;
  const dated = list.some((r) => dayOff(now, r.t) > 1);
  // v0.27.9 folding slides the list up and away (motion.ts); unfolding slides it down (v0279motion.css).
  const fold = () => {
    if (!folded) ghostOut(document.querySelector('.ops-next-grid'), 'fold');
    setFolded((v) => { writeFold(!v); return !v; });
  };
  return (
    <div className={`ops-next card${dated ? ' dated' : ''}${folded ? ' folded' : ''}`} aria-label="Up next">
      <div className="ops-next-h">
        <span className="upper dim">Up next</span>
        <MapLegend />
        <button className="btn btn-ghost btn-icon ops-next-fold" onClick={fold} aria-expanded={!folded} aria-label={folded ? 'Show up next' : 'Fold up next'} title={folded ? 'Show' : 'Fold'}>
          {folded ? <ChevronDown /> : <ChevronUp />}
        </button>
      </div>
      {!folded && <Next6 g={g} now={now} />}
      {!folded && (
        <div className="ops-next-grid" role="list">
          {list.map((r) => (
            // v0.7.1: a private jet row names the jet type under "Private jet"; a crew-short flight carries the CREW SHORT chip.
            <button key={r.id} role="listitem" className={`ops-next-row ${r.type}${r.jet ? ' jet' : ''}`} onClick={() => r.sel && store.select(r.sel)} title={r.jet ? 'A chartered private jet positioning our crew' : FLIGHT_TYPE_HINT[r.type]}>
              <span className="mono">{depLabel(now, r.t)}</span>
              <b className={`ellipsis${r.jet ? '' : ' mono'}`}>{r.who}</b>
              <span className="mono muted">{r.from}→{r.to}</span>
              <span className={`ops-type ${r.type}`}>
                <TypeKey type={r.type} />
                {r.alert ? <span className={`ops-short ${r.alert}`}>{ALERT_CHIP[r.alertKind ?? 'short']}</span> : r.jet ? 'Private jet' : FLIGHT_TYPE_LABEL[r.type]}
                {r.crew ? <span className="ops-type-n" aria-label={`${r.crew} crew`}><Users aria-hidden />{r.crew}</span> : null}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The watched aircraft landed (or one took off while we waited): move on at once. Checked with the clock label in its
 * own small component, so the map itself never re-renders with the clock.
 */
function SpotWatch({ id, onMove }: { id: string | null; onMove: () => void }) {
  const clock = useClock();
  const g = useGame();
  useEffect(() => {
    const air = spotList(g);
    if (id ? !air.some((a) => a.id === id) : air.length > 0) onMove();
  }, [clock, g, id, onMove]);
  return null;
}

/** Spotter: which aircraft (null: the next departure), the last one watched (for the round), a counter that re-aims the map. */
interface Spot { id: string | null; last: string | null; n: number; since: number }

const navSig = () => `${store.nav.tab}|${store.nav.view ?? ''}|${store.nav.sel ? `${store.nav.sel.kind}:${store.nav.sel.id}` : ''}`;

export function OpsMap() {
  const touch = useTouch();
  const g = useGame();
  const theme = useTheme();
  // v0.27.7 Needs you on the map and the cards (and problems just solved, a green tag that fades).
  const st = useStore();
  const tagStep = Math.floor(g.now / 10);
  const acMarks = useMemo(() => aircraftMarks(st.needs, st.solved, g.now), [st.needs, st.solved, tagStep]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = store.nav.sel;
  // v0.12 spotter mode (a view only: never touches the game or its clock).
  const [spot, setSpot] = useState<Spot | null>(null);
  // v0.24.1 a tapped route line: its route card (the routes flying that sector).
  const [routeCard, setRouteCard] = useState<string[] | null>(null);
  useEffect(() => { if (sel) setRouteCard(null); }, [sel]);
  // v0.24.1 the + and - keys (Shell.tsx): the map's own zoom buttons, flat or globe.
  useEffect(() => {
    const h = (e: Event) => {
      const a = (e as CustomEvent<string>).detail;
      if (a !== 'zoomIn' && a !== 'zoomOut') return;
      document.querySelector<HTMLButtonElement>(`.ops-map [aria-label="${a === 'zoomIn' ? 'Zoom in' : 'Zoom out'}"]`)?.click();
    };
    window.addEventListener(KEY_EVENT, h);
    return () => window.removeEventListener(KEY_EVENT, h);
  }, []);
  const spotNav = useRef('');
  // v0.15 the 3D globe (lazy; the flat map stays the default and keeps its view).
  const globe = useGlobe();
  const startSpot = () => {
    if (store.nav.sel) store.select(undefined);
    spotNav.current = navSig();
    const id = spotNext(g, null);
    setSpot({ id, last: id, n: 1, since: performance.now() });
  };
  const nextSpot = useCallback(() => setSpot((s) => {
    if (!s) return s;
    const id = spotNext(store.game!, s.last);
    return { id, last: id ?? s.last, n: s.n + 1, since: performance.now() };
  }), []);
  // Any navigation (another tab, a selection on the map) ends it.
  const sig = navSig();
  useEffect(() => { if (spot && sig !== spotNav.current) setSpot(null); }, [sig, spot]);

  // About every 60 s of real time, the next airborne aircraft (not while the page is hidden).
  useEffect(() => {
    if (!spot) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (performance.now() - spot.since >= SPOT_SECONDS * 1000 && spotList(store.game!).length > 1) nextSpot();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [spot, nextSpot]);
  const selCm = sel?.kind === 'flight' && isCommercialId(sel.id) ? sel.id : undefined;
  // v0.9 a crew change (slip at a fuel stop): its panel keeps the aircraft's arcs and slip legs on the map.
  const selSlip = sel?.kind === 'flight' ? parseSlipId(sel.id) : null;
  const slipAc = selSlip ? g.flights[selSlip]?.aircraftId ?? undefined : undefined;
  const arcAc = sel?.kind === 'aircraft' ? sel.id : slipAc;
  const panelOpen = !!spot || (!sel && !!routeCard) || (!!sel && (sel.kind === 'aircraft' || sel.kind === 'airport' || sel.kind === 'offer' || sel.kind === 'event' || !!selCm || !!selSlip));
  const sharedRef = useRef<LiveShared | null>(null);
  const shared = (sharedRef.current ??= newShared());
  let memo = views.get(g);
  if (!memo) views.set(g, (memo = { view: null }));

  const hour = Math.floor(g.now / 60);
  const v = store.version;
  const apList = useMemo(() => mapAirports(g), [g, hour, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const pins = useMemo(() => offerPins(g), [g, hour, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const legs = useMemo(() => (arcAc ? selectedLegs(g, arcAc) : []), [g, hour, v, arcAc]); // eslint-disable-line react-hooks/exhaustive-deps
  const nextArcs = useMemo(() => legs.filter((l) => !l.current), [legs]);
  // v0.19 our scheduled routes as faint dashed lines (lowest layer); they change only when a route opens or closes.
  const routeKey = Object.values(g.network?.routes ?? {}).map((r) => `${r.id}:${r.status}`).join();
  const routeLines = useMemo(() => routeSectors(g), [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // v0.9 §W.4 the selected aircraft's crew changes: static marks and the slip crews' airline legs (hourly).
  const slips = useMemo(() => (arcAc ? safe(() => slipsOfAircraft(g, arcAc, ...slipWindow(g.now)), []) : []), [g, hour, v, arcAc]); // eslint-disable-line react-hooks/exhaustive-deps
  const slipMarks = useMemo(() => placeSlipMarks(slips), [slips]);
  // v0.11 diverted flights: the planned destination ringed, the alternate marked.
  const divs = useMemo(() => divMarks(g), [g, hour, v]); // eslint-disable-line react-hooks/exhaustive-deps
  // v0.12 weather and closure marks (cleared ones go with the next emit).
  const wx = useMemo(() => safe(() => wxMarks(g), [] as WxMark[]), [g, hour, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const slipLegs = useMemo(() => safe(() => slipArcs(g, slips), []), [g, slips]); // eslint-disable-line react-hooks/exhaustive-deps
  const marked = useMemo(() => new Set(apList.filter((a) => a.label).map((a) => a.code)), [apList]);
  // v0.8 world: zones keep their array identity while unchanged (drawn once); pins step with the hourly emit.
  const zones = useMemo(() => safe(() => worldZones(g), []), [g, hour, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const evPins = useMemo(() => placeEventPins(safe(() => worldEventPins(g), []), marked, new Set(pins.map((p) => p.code))), [g, hour, v, marked, pins]); // eslint-disable-line react-hooks/exhaustive-deps
  const selEv = sel?.kind === 'event' ? sel.id : undefined;
  const selAp = sel?.kind === 'airport' ? sel.id : undefined;
  // Ends of the airline legs our crew ride this hour (dots; codes when selected).
  const cmAps = useMemo(() => {
    const h0 = hour * 60;
    const out = new Map<string, boolean>();
    for (const cf of commercialFlightsBetween(g, h0, h0 + 60)) for (const c of [cf.leg.from, cf.leg.to]) out.set(c, (out.get(c) ?? false) || cf.id === selCm);
    return out;
  }, [g, hour, v, selCm]); // eslint-disable-line react-hooks/exhaustive-deps
  // v0.12.1 a world tour's route line while it runs (its stops labelled).
  const tours = useMemo(() => safe(() => tourRoutes(g), []), [g, hour, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const airports: MapAirport[] = useMemo(() => {
    const legAps = new Set([...legs.flatMap((l) => [l.from, l.to]), ...slipLegs.flatMap((l) => [l.from, l.to]), ...slipMarks.map((m) => m.at), ...tours.flatMap((r) => [r.from, r.to])]);
    const out: MapAirport[] = apList.map((a) => ({ code: a.code, state: a.hub ? 'hub' : 'served', label: a.label || legAps.has(a.code) || !!cmAps.get(a.code) }));
    for (const c of legAps) if (!apList.some((a) => a.code === c)) out.push({ code: c, state: 'served', label: true });
    for (const [c, lab] of cmAps) if (AIRPORT_BY_CODE[c] && !out.some((a) => a.code === c)) out.push({ code: c, state: 'served', label: lab });
    if (selAp && !out.some((a) => a.code === selAp)) out.push({ code: selAp, state: 'served', label: true });
    return out;
  }, [apList, legs, selAp, cmAps, slipLegs, slipMarks, tours]);

  /** Airports and projection shared.aps was built for (rebuilt only when they change). */
  const apsFor = useRef<{ a: MapAirport[] | null; proj: MapLayerCtx['proj'] | null }>({ a: null, proj: null });
  const refs = useRef({ g, pins, evPins, slipMarks, marked, airports, wx, acMarks, proj: null as MapLayerCtx['proj'] | null });
  refs.current.g = g;
  refs.current.acMarks = acMarks;
  refs.current.wx = wx;
  refs.current.slipMarks = slipMarks;
  refs.current.pins = pins;
  refs.current.evPins = evPins;
  refs.current.marked = marked;
  refs.current.airports = airports;

  /** Map point of a pin group (its screen-px offset scaled by map units per px). */
  const pinPoint = (code: string, unit: number): [number, number] | null => {
    const a = AIRPORT_BY_CODE[code];
    const q = a && refs.current.proj?.([a.lon, a.lat]);
    if (!q) return null;
    const [ox, oy] = pinOffset(refs.current.marked.has(code));
    return [q[0] + ox * unit, q[1] + oy * unit];
  };

  // The nearest aircraft, offer pin or airport dot within a finger's reach wins; airports fall through to WorldMap.
  const onTap = useCallback((m: [number, number], unit: number, finger: boolean) => {
    const r = (finger ? HIT_R.touch : HIT_R.mouse) * unit;
    const { g: game, pins: pinList, evPins: evList, slipMarks: smList, airports: aps, wx: wxList, proj } = refs.current;
    type Hit = { x: number; y: number; item: Ref | null | (() => void) };
    const items: Hit[] = [];
    // v0.12 a weather mark opens what the game has on it: the open card, the diverted aircraft, the event.
    for (const m of wxList) {
      const ap = AIRPORT_BY_CODE[m.at];
      const q = ap && proj?.([ap.lon, ap.lat]);
      const tapIt = 'decision' in m.tap ? () => { const id = (m.tap as { decision: string }).decision; if (game.decisions.some((d) => d.id === id)) store.openModal({ kind: 'decision', decisionId: id }); } : (m.tap as { sel: Ref }).sel;
      if (q) items.push({ x: q[0] + WX_OFF[0] * unit, y: q[1] + WX_OFF[1] * unit, item: tapIt });
    }
    for (const [id, p] of shared.ac) {
      if (!game.fleet[id]) continue;
      // v0.27.8 an aircraft that needs the player: its ring and its tag open the fix (crew control, the AOG card...).
      const need = refs.current.acMarks.get(id)?.need;
      if (!need) { items.push({ x: p[0], y: p[1], item: { kind: 'aircraft', id } }); continue; }
      const fix = () => openMark(id, need);
      items.push({ x: p[0], y: p[1], item: fix });
      items.push({ x: p[0], y: p[1] - TAG_DY * unit, item: fix });
    }
    for (const [id, p] of shared.cm) items.push({ x: p[0], y: p[1], item: { kind: 'flight', id } });
    for (const p of pinList) {
      const q = pinPoint(p.code, unit);
      if (q) items.push({ x: q[0], y: q[1], item: p.offers.length === 1 ? { kind: 'offer', id: p.offers[0].id } : { kind: 'airport', id: p.code } });
    }
    for (const p of evList) {
      const ap = AIRPORT_BY_CODE[p.at];
      const q = ap && proj?.([ap.lon, ap.lat]);
      if (q) items.push({ x: q[0] + p.off[0] * unit, y: q[1] + p.off[1] * unit, item: { kind: 'event', id: p.eventId } });
    }
    for (const s of smList) {
      const ap = AIRPORT_BY_CODE[s.at];
      const q = ap && proj?.([ap.lon, ap.lat]);
      if (q) items.push({ x: q[0] + s.off[0] * unit, y: q[1] + s.off[1] * unit, item: { kind: 'flight', id: s.id } });
    }
    for (const a of aps) {
      const ap = AIRPORT_BY_CODE[a.code];
      const q = ap && proj?.([ap.lon, ap.lat]);
      if (q) items.push({ x: q[0], y: q[1], item: null });
    }
    const hit = pickNearest(items, m[0], m[1], r);
    if (!hit) return false;
    if (typeof hit === 'function') hit();
    else store.select(hit);
    return true;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onSelect = useCallback((code: string | null) => { if (code) setRouteCard(null); store.select(code ? { kind: 'airport', id: code } : undefined); }, []);
  const routeLinesRef = useRef(routeLines);
  routeLinesRef.current = routeLines;
  const onSelectRoute = useCallback((id: string | null) => {
    const l = id ? routeLinesRef.current.find((x) => x.id === id) : undefined;
    setRouteCard(l ? l.routes : null);
    if (l) store.select(undefined);
  }, []);
  const fitFn = useCallback(() => fitCodes(refs.current.g), []);
  const fitCentre = useCallback(() => (fitFresh(refs.current.g) ? refs.current.g.company.homeBase : undefined), []);
  const revealPad = useCallback((): Pad => {
    // v0.8: an event pin is small and often far off (Iceland, Sudan): keep it clear of the open Up Next card too.
    const s = store.nav.sel;
    let top = 12;
    if (s?.kind === 'event') {
      const card = document.querySelector('.ops-map .ops-next:not(.folded)');
      const map = document.querySelector('.ops-map');
      if (card && map) top = Math.max(top, cssRect(card).bottom - cssRect(map).top + 12);
    }
    return [top, s ? PANEL_W + 40 : 12, STRIP_H + 8, 12];
  }, []);

  const focusKey = sel && panelOpen ? `${sel.kind}:${sel.id}` : '';
  const focus = useMemo(() => {
    if (!sel || !focusKey) return null;
    return {
      key: focusKey,
      at: (): FocusAt | null => {
        const apPt = (code: string) => {
          const a = AIRPORT_BY_CODE[code];
          return (a && refs.current.proj?.([a.lon, a.lat])) || null;
        };
        if (sel.kind === 'aircraft') {
          // Its reg and DELIVERY tag (under a parked icon) stay clear too.
          const at = shared.ac.get(sel.id);
          if (at) return { pts: [at], box: AC_LABEL_BOX };
          // Not on the map yet (before a handover abroad): reveal where it will be handed over.
          const ac = refs.current.g.fleet[sel.id];
          return ac && !onMap(ac) ? apPt(ac.at) : null;
        }
        if (sel.kind === 'flight' && parseSlipId(sel.id)) {
          // A crew change: its mark at the fuel stop (and the aircraft, when it is on the map).
          const m = refs.current.slipMarks.find((x) => x.id === sel.id);
          const at = m && apPt(m.at);
          const ac = slipAcOf(refs.current.g, sel.id);
          const q = ac ? shared.ac.get(ac) : undefined;
          return at ? { pts: q ? [at, q] : [at], box: [40 - m.off[0], 40, 40, 40 + m.off[1]] } : null;
        }
        if (sel.kind === 'flight') {
          // An airline leg: the icon first, then where it lands and any aircraft our crew are going to collect there.
          const at = shared.cm.get(sel.id);
          if (!at) return null;
          const cf = commercialById(refs.current.g, sel.id);
          const pts: [number, number][] = [at];
          const to = cf && apPt(cf.leg.to);
          if (to) pts.push(to);
          if (cf) for (const ac of awaitingDelivery(refs.current.g, cf.leg.to)) { const q = shared.ac.get(ac.id); if (q) pts.push(q); }
          return { pts, box: AC_LABEL_BOX };
        }
        if (sel.kind === 'airport') {
          const a = AIRPORT_BY_CODE[sel.id];
          return (a && refs.current.proj?.([a.lon, a.lat])) || null;
        }
        if (sel.kind === 'event') {
          // Its pin (off the map once the event is over: nothing to reveal).
          const p = refs.current.evPins.find((x) => x.eventId === sel.id);
          const at = p && apPt(p.at);
          // A roomy box: the pin (up-left of its airport) lands well inside, clear of the zoom buttons by the panel.
          return at ? { pts: [at], box: [40 - p.off[0], 40 - p.off[1], 90, 40] } : null;
        }
        const o = refs.current.g.offers[sel.id];
        return o ? pinPoint(o.pin, 0) : null;
      },
    };
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // v0.12 spotter: the map follows the watched aircraft (or the next departure's, on its stand), clear of the panel.
  const spotTarget = spot ? spot.id ?? nextDeparture(g, g.now)?.ac.id ?? null : null;
  const follow = useMemo(() => (spot && spotTarget ? {
    key: `${spot.n}:${spotTarget}`,
    at: () => shared.ac.get(spotTarget) ?? null,
    pad: [12, PANEL_W + 40, STRIP_H + 8, 12] as Pad,
    // About 3,500 km across the map: close enough to see the aircraft's shape, wide enough to see where it goes.
    zoom: 7,
  } : null), [spot?.n, spotTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  // v0.18 the globe draws the same marks and follows the same aircraft in spotter mode.
  const globeMarks = useMemo(() => ({ pins, marked, evPins, wx, slipMarks, divs, zones }), [pins, marked, evPins, wx, slipMarks, divs, zones]);
  const globeFollow = useMemo(() => (spot && spotTarget ? { key: `${spot.n}:${spotTarget}`, id: spotTarget } : null), [spot?.n, spotTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  const selAc = sel?.kind === 'aircraft' ? sel.id : undefined;
  const selPin = sel?.kind === 'offer' || sel?.kind === 'airport' ? sel.id : undefined;

  return (
    <div className={`ops-map ${panelOpen ? 'panel-open' : ''}`}>
      {globe.on ? (
        <GlobeHost g={g} airports={airports} nextArcs={nextArcs} tours={tours} marks={globeMarks} slipLegs={slipLegs} follow={globeFollow} sel={sel} theme={theme} accent={g.company.livery.secondary} panelOpen={panelOpen} routeLines={routeLines} routeSel={routeCard ?? undefined} onRoute={setRouteCard} onFlat={() => globe.show(false)} onFail={globe.fail} />
      ) : (
      <WorldMap
        extraControls={store.settings.globe && !globe.failed ? <GlobeButton onClick={() => globe.show(true)} /> : undefined}
        routes={tours}
        airports={airports}
        fitFn={fitFn}
        fitCentre={fitCentre}
        fitPad={[24, 24, STRIP_H, 24]}
        animate={false}
        accent={g.company.livery.secondary}
        selected={sel?.kind === 'airport' ? sel.id : null}
        onSelect={onSelect}
        onSelectRoute={routeLines.length ? onSelectRoute : undefined}
        hitRoutes={routeLines}
        onTap={onTap}
        revealPad={revealPad}
        focus={focus}
        memo={memo}
        follow={follow}
        tilt={store.settings.mapTilt}
        wrap
        backdrop={(ctx) => <NightLayer shared={shared} theme={theme} rot={ctx.rot} onScreen={ctx.onScreen} />}
        ground={(ctx) => <ZoneGround zones={zones} proj={ctx.proj} hatch={hatchUnit(ctx.px, ctx.k)} />}
        underlay={(ctx) => {
          refs.current.proj = ctx.proj;
          if (apsFor.current.a !== airports || apsFor.current.proj !== ctx.proj) {
            apsFor.current = { a: airports, proj: ctx.proj };
            shared.aps = airports.flatMap((a) => {
              const ap = AIRPORT_BY_CODE[a.code];
              const p = ap && ctx.proj([ap.lon, ap.lat]);
              return p ? [p] : [];
            });
          }
          // The current leg is always drawn by the live paths; the arcs add the selected aircraft's next legs.
          return (
            <>
              <ZoneLabels zones={zones} proj={ctx.proj} unit={ctx.unit} selected={selEv ? zones.find((z) => z.eventId === selEv)?.eventId : undefined} />
              <PathsLayer shared={shared} />
              <SlipArcsLayer arcs={slipLegs} proj={ctx.proj} />
              <ArcsLayer legs={nextArcs} proj={ctx.proj} />
            </>
          );
        }}
        layers={(ctx) => (
          <>
            <PinsLayer pins={pins} marked={marked} proj={ctx.proj} unit={ctx.unit} selected={selPin} touch={touch} />
            <EventPinsLayer pins={evPins} proj={ctx.proj} unit={ctx.unit} selected={selEv} />
            <SlipMarksLayer marks={slipMarks} proj={ctx.proj} unit={ctx.unit} selected={selSlip ? sel?.id : undefined} />
            <DiversionLayer marks={divs} proj={ctx.proj} unit={ctx.unit} />
            <WeatherLayer marks={wx} proj={ctx.proj} unit={ctx.unit} />
            <CommercialLayer shared={shared} />
            <AircraftLayer ctx={ctx} g={g} shared={shared} selected={selAc ?? (spot?.id || undefined)} selectedFlight={selCm} alerts={acMarks} />
            {/* v0.25 r2 our scheduled routes' faint dashes above the aircraft: a block parked at the route's end no longer hides them. */}
            {routeLines.length > 0 && <RouteLinesLayer lines={routeLines} proj={ctx.proj} selected={routeCard ?? undefined} />}
          </>
        )}
      />
      )}
      <GlobeNote show={globe.failed} />
      <UpNext g={g} />
      <FleetStrip g={g} sel={sel} panelOpen={panelOpen} marks={acMarks} />
      {spot && <SpotWatch id={spot.id} onMove={nextSpot} />}
      {spot ? <SpotterPanel g={g} id={spot.id} onNext={nextSpot} onClose={() => setSpot(null)} canNext={spotList(g).length > 1} /> : !sel && routeCard ? <RouteCard g={g} routeIds={routeCard} onClose={() => setRouteCard(null)} /> : <MapPanel g={g} sel={sel} />}
      {!spot && <button className="btn btn-icon ops-spot-btn" onClick={startSpot} aria-label="Spotter: watch the planes" title="Spotter: watch the planes"><Binoculars /></button>}
    </div>
  );
}
