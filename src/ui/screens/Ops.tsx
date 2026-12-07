// v0.27.4 Ops: the operations control centre (the player: "like the OCC ... those rooms filled with screens that have
// information", "lots of cool visuals but not super dense") and its MCC tab ("anything maintenance related" in one
// place: book A and C-checks, set the maintenance budget, see findings). Cards fold away (remembered on this device).
// The numbers come from ops/opsLogic.ts (pure, tested); this file only draws them.

import {
  Ban, CalendarClock, ChevronDown, Clock, Coins, Globe, GraduationCap, Hourglass, MapPin, MonitorDot, Plane, PlaneLanding, PlaneTakeoff,
  ShieldCheck, Siren, Thermometer, TreePalm, TriangleAlert, Users, Warehouse, Wrench,
} from 'lucide-react';
import { Children, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { DAY, fmtDate, fmtDayShort, fmtMonth, fmtTime } from '../../engine/core/time';
import type { GameState, MaintenanceEvent, Minute, PmLevel, TechCause } from '../../engine/core/types';
import { PM_LABEL, PM_LEVELS, pmLevel, pmProgress, pmQuote, setPmLevel, setPolicies } from '../../engine/ops';
import { problems } from '../../engine/problems';
import { Help } from '../components/Help';
import { Seg, Toggle } from '../components/ui';
import { money } from '../format';
import { store, useClock, useGame, useStore } from '../store';
import { PM_NOTE } from './Company';
import { ScreenHead } from './common';
import {
  type AcState, baseRows, type BoardRow, checkRows, type CheckRow, CREW_BUCKETS, type CrewBucket, crewPulse, departures, fleetHubs, fleetRows, findings,
  hangarWork, reliability, spendByMonth, wallStats, worldRows,
} from './ops/opsLogic';

type View = 'occ' | 'mcc';

// ---------- small parts ----------

const FOLD_KEY = 'bh.ops.fold';
function readFold(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/** A wall screen: a title bar that folds it away, a live summary that stays when folded. */
function Panel({ id, title, icon, live, tone, wide, help, children }: {
  id: string; title: string; icon: ReactNode; live?: ReactNode; tone?: 'red' | 'amber' | 'good'; wide?: boolean; help?: ReactNode; children: ReactNode;
}) {
  const [folded, setFolded] = useState(() => readFold().has(id));
  const toggle = () => {
    const s = readFold();
    if (folded) s.delete(id);
    else s.add(id);
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify([...s]));
    } catch {
      /* private window: the fold lasts this visit */
    }
    setFolded(!folded);
  };
  return (
    <section className={`occ-panel ${wide ? 'wide' : ''} ${tone ?? ''} ${folded ? 'folded' : ''}`}>
      <header>
        <button className="occ-panel-head" onClick={toggle} aria-expanded={!folded}>
          <span className="occ-panel-ico">{icon}</span>
          <h3>{title}</h3>
          <ChevronDown className="occ-chev" />
        </button>
        {help && <Help title={title}>{help}</Help>}
        {live && <div className="occ-live">{live}</div>}
      </header>
      {!folded && <div className="occ-panel-body">{children}</div>}
    </section>
  );
}

/** A ring gauge (0–1). */
function Ring({ value, size = 64, tone = 'accent', children }: { value: number | null; size?: number; tone?: string; children?: ReactNode }) {
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const v = value === null ? 0 : Math.max(0, Math.min(1, value));
  return (
    <div className="occ-ring" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} className="occ-ring-bg" />
        <circle cx={size / 2} cy={size / 2} r={r} className={`occ-ring-fg t-${tone}`} strokeDasharray={`${c * v} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <div className="occ-ring-in">{children}</div>
    </div>
  );
}

/** A thin meter; tone from how much is used (green, amber over 80 %, red over 95 %). */
function UseBar({ used, booked }: { used: number; booked?: boolean }) {
  const tone = booked ? 'booked' : used >= 0.95 ? 'bad' : used >= 0.8 ? 'warn' : 'good';
  return (
    <div className={`occ-use ${tone}`}>
      <span style={{ width: `${Math.min(1, Math.max(0, used)) * 100}%` }} />
    </div>
  );
}

const inDays = (t: Minute, now: Minute) => {
  const d = (t - now) / DAY;
  if (d < 0) return 'now';
  if (d < 1) return `${Math.max(1, Math.round((t - now) / 60))} h`;
  return `${Math.round(d)} d`;
};

const STATE_LABEL: Record<AcState, string> = { air: 'Airborne', ground: 'On ground', check: 'In check', aog: 'AOG', away: 'Away' };
const STATE_ICON: Record<AcState, ReactNode> = { air: <Plane />, ground: <PlaneLanding />, check: <Wrench />, aog: <Siren />, away: <Ban /> };

const BUCKET_LABEL: Record<CrewBucket, string> = { duty: 'On duty', rest: 'Resting', ready: 'Ready', off: 'Day off', training: 'Training', leave: 'Leave', sick: 'Sick' };

const CAUSE: Record<TechCause, string> = { aog: 'AOG', defect: 'Defect', overrun: 'Check overran', grounded: 'Grounded', diversion: 'Diversion', etops: 'ETOPS' };

const KIND_LABEL: Record<MaintenanceEvent['kind'], string> = { A: 'A-check', C: 'C-check', AOG: 'AOG repair', line: 'Line work', paint: 'Paint', refit: 'Refit', return: 'Lease return' };

// ---------- the screen ----------

export function OpsScreen() {
  const g = useGame();
  useClock();
  const s = useStore();
  const view: View = s.nav.view === 'mcc' ? 'mcc' : 'occ';
  return (
    <div className="screen sc-ops">
      <ScreenHead title={view === 'occ' ? 'Operations control' : 'Maintenance control'}>
        <Seg<View>
          value={view}
          onChange={(v) => store.navigate('ops', { view: v })}
          options={[
            { value: 'occ', label: <span className="occ-tab"><MonitorDot /> OCC</span> },
            { value: 'mcc', label: <span className="occ-tab"><Wrench /> MCC</span> },
          ]}
        />
      </ScreenHead>
      {view === 'occ' ? <Occ g={g} /> : <Mcc g={g} />}
    </div>
  );
}

/** Narrowest column of the panel grid, and the gap (v0274ops.css --occ-gap). */
const COL_MIN = 340;
const COL_GAP = 12;

/**
 * v0.27.4 the panels in as many columns of at least COL_MIN as fit, each next panel in the shortest column (heights
 * measured). CSS columns did this in Chrome, but iPad Safari stacked every panel under the tall departures board and
 * left the space beside it empty (the player saw the crew and alerts only after scrolling).
 */
function Masonry({ children }: { children: ReactNode }) {
  const items = Children.toArray(children);
  const ref = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(1);
  const [hs, setHs] = useState<number[]>([]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = () => {
      setCols(Math.max(1, Math.floor((el.clientWidth + COL_GAP) / (COL_MIN + COL_GAP))));
      const next = items.map((_, i) => Math.round(el.querySelector<HTMLElement>(`[data-cell="${i}"]`)?.offsetHeight ?? 0));
      setHs((prev) => (prev.length === next.length && prev.every((h, i) => Math.abs(h - next[i]) < 2) ? prev : next));
    };
    const ro = new ResizeObserver(read);
    ro.observe(el);
    for (const c of el.querySelectorAll('[data-cell]')) ro.observe(c);
    read();
    return () => ro.disconnect();
  });
  const n = Math.min(cols, Math.max(1, items.length));
  // v0.28.2 (player: the panels flicker) each panel keeps its column while the game runs: the columns are dealt again
  // only when their number or the panels change, or a panel folds or opens (a jump of 120 px or more), never when a
  // list inside grows by a line.
  const dealt = useRef<{ key: string; hs: number[]; lane: number[] } | null>(null);
  const key = `${n}:${items.length}`;
  const moved = !dealt.current || dealt.current.key !== key || hs.some((h, i) => Math.abs(h - (dealt.current!.hs[i] ?? 0)) >= 120);
  if (moved && hs.length === items.length) {
    const tall = new Array<number>(n).fill(0);
    const lane = items.map((_, i) => {
      let k = 0;
      for (let j = 1; j < n; j++) if (tall[j] < tall[k]) k = j;
      tall[k] += (hs[i] || 200) + COL_GAP;
      return k;
    });
    dealt.current = { key, hs, lane };
  }
  const lanes: { i: number; node: ReactNode }[][] = Array.from({ length: n }, () => []);
  items.forEach((node, i) => {
    const k = dealt.current?.key === key ? dealt.current.lane[i] : i % n;
    lanes[Math.min(n - 1, k)].push({ i, node });
  });
  return (
    <div className="occ-grid" ref={ref}>
      {lanes.map((lane, k) => (
        <div className="occ-col" key={k}>
          {lane.map(({ i, node }) => (
            <div className="occ-cell" data-cell={i} key={i}>
              {node}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ---------- OCC ----------

function Occ({ g }: { g: GameState }) {
  return (
    <>
      <Wall g={g} />
      <FleetPanel g={g} />
      <Masonry>
        <BoardPanel g={g} />
        <CrewPanel g={g} />
        <AlertPanel g={g} />
        <BasesPanel g={g} />
        <WorldPanel g={g} />
      </Masonry>
    </>
  );
}

function Wall({ g }: { g: GameState }) {
  const w = wallStats(g);
  const otp = w.landed ? w.onTime / w.landed : null;
  const segs: [AcState, number][] = [['air', w.air], ['ground', w.ground], ['check', w.check], ['aog', w.aog]];
  const n = Math.max(1, w.fleet);
  // The fleet ring: one arc per state.
  const R = 42;
  const C = 2 * Math.PI * R;
  let off = 0;
  return (
    <div className="occ-wall">
      <div className="occ-clock">
        <div className="occ-radar" aria-hidden>
          <span className="occ-sweep" />
          <i /><i /><i />
        </div>
        <div>
          <div className="occ-time num">{fmtTime(g.now)}<small>UTC</small></div>
          <div className="occ-date"><span className="occ-dot-live" /> {fmtDate(g.now, true)}</div>
        </div>
      </div>
      <div className="occ-fleetring" role="img" aria-label={`${w.air} of ${w.fleet} airborne, ${w.ground} on the ground, ${w.check} in a check, ${w.aog} AOG`}>
        <svg viewBox="0 0 100 100" width="96" height="96" aria-hidden>
          <circle cx="50" cy="50" r={R} className="occ-ring-bg" />
          {segs.map(([k, v]) => {
            if (!v) return null;
            const len = (v / n) * C;
            const el = <circle key={k} cx="50" cy="50" r={R} className={`occ-seg s-${k}`} strokeDasharray={`${Math.max(0, len - 2)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 50 50)" />;
            off += len;
            return el;
          })}
        </svg>
        <div className="occ-fleetring-in"><b className="num">{w.air}</b><span>/{w.fleet} up</span></div>
      </div>
      <div className="occ-tiles">
        <Tile icon={<Plane />} label="Airborne" value={w.air} tone="accent" />
        <Tile icon={<PlaneLanding />} label="On ground" value={w.ground} />
        <Tile icon={<Wrench />} label="In check" value={w.check} tone={w.check ? 'info' : undefined} />
        <Tile icon={<Siren />} label="AOG" value={w.aog} tone={w.aog ? 'bad' : undefined} pulse={w.aog > 0} />
        <div className="occ-tile occ-tile-ring">
          <Ring value={otp} size={58} tone={otp === null ? 'accent' : otp >= 0.85 ? 'good' : otp >= 0.7 ? 'warn' : 'bad'}>
            <b className="num">{otp === null ? '–' : Math.round(otp * 100)}</b>
          </Ring>
          <span className="occ-tile-label">On time today <Help title="On time today">Legs landed today (UTC) that left within 15 minutes of schedule.</Help></span>
        </div>
        <Tile icon={<PlaneTakeoff />} label="Legs to go" value={w.toGo} />
        {w.cancelledToday > 0 && <Tile icon={<Ban />} label="Cancelled" value={w.cancelledToday} tone="bad" />}
      </div>
    </div>
  );
}

function Tile({ icon, label, value, tone, pulse }: { icon: ReactNode; label: string; value: number; tone?: string; pulse?: boolean }) {
  return (
    <div className={`occ-tile ${tone ? `t-${tone}` : ''} ${pulse ? 'pulse' : ''}`}>
      <span className="occ-tile-ico">{icon}</span>
      <b className="num">{value}</b>
      <span className="occ-tile-label">{label}</span>
    </div>
  );
}

function FleetPanel({ g }: { g: GameState }) {
  const rows = fleetRows(g);
  const aog = rows.filter((r) => r.state === 'aog').length;
  return (
    <Panel id="fleet" title="Aircraft now" icon={<Plane />} wide tone={aog ? 'red' : undefined} live={<span className="occ-chip">{rows.length}</span>}>
      {rows.length === 0 ? <div className="occ-empty">No aircraft in service</div> : (
        <div className="occ-fleet">
          {rows.map((r) => (
            <button key={r.id} className={`occ-ac s-${r.state}`} onClick={() => store.navigate('map', { sel: { kind: 'aircraft', id: r.id } })}>
              <span className="occ-ac-state" title={STATE_LABEL[r.state]}>{STATE_ICON[r.state]}</span>
              <span className="occ-ac-id"><b>{r.reg}</b><small>{r.type}</small></span>
              <span className="occ-ac-where">{r.nextLeg ?? r.where}</span>
              <span className="occ-ac-track">
                {r.progress !== null ? (
                  <span className="occ-track"><span style={{ width: `${r.progress * 100}%` }} />{r.state === 'air' && <Plane className="occ-track-plane" style={{ left: `${r.progress * 100}%` }} />}</span>
                ) : <span className="occ-track idle" />}
              </span>
              <span className="occ-ac-next">
                {r.next ? <><small>{r.next.what === 'lands' ? 'lands' : r.next.what === 'back' ? 'back' : 'off'}</small> <b className="num">{r.next.t - g.now < DAY ? fmtTime(r.next.t) : fmtDayShort(r.next.t)}</b></> : <small>no legs</small>}
                {r.late > 15 && <span className="occ-late">+{r.late}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}

const BOARD_LABEL: Record<BoardRow['status'], string> = { onTime: 'On time', late: 'Late', boarding: 'Boarding', gone: 'Departed', cancelled: 'Cancelled' };

/** v0.28.2 the departures board always has this many lines (blank ones too), like the real ones: it never jumps. */
const BOARD_SLOTS = 8;
const ALERT_SLOTS = 5;

function BoardPanel({ g }: { g: GameState }) {
  const all = departures(g, 8, 50);
  const rows = all.slice(0, all.length > BOARD_SLOTS ? BOARD_SLOTS - 1 : BOARD_SLOTS);
  const late = rows.filter((r) => r.status === 'late').length;
  const blanks = BOARD_SLOTS - rows.length - (all.length > rows.length ? 1 : 0);
  return (
    <Panel id="board" title="Departures" icon={<PlaneTakeoff />} tone={late ? 'amber' : undefined} live={<span className="occ-chip">next 8 h</span>}>
      {(
        <div className="occ-board" role="table">
          {rows.length === 0 && <div className="occ-flap blank note" role="row"><span>Nothing leaving in the next 8 hours</span></div>}
          {rows.map((r) => (
            <div key={r.id} className={`occ-flap st-${r.status} ${r.kind}`} role="row">
              <span className="num occ-flap-t">{r.status === 'late' || (r.late > 15 && r.status !== 'cancelled') ? <><s>{fmtTime(r.sched)}</s> {fmtTime(r.t)}</> : fmtTime(r.t)}</span>
              <span className="occ-flap-no">{r.no}</span>
              <span className="occ-flap-leg">{r.from}<i>›</i>{r.to}</span>
              <span className="occ-flap-reg">{r.reg}</span>
              <span className="occ-flap-st">{BOARD_LABEL[r.status]}{r.status === 'late' ? ` +${r.late}` : ''}</span>
            </div>
          ))}
          {all.length > rows.length && <div className="occ-flap blank more" role="row"><span>+{all.length - rows.length} more</span></div>}
          {Array.from({ length: Math.max(0, blanks - (rows.length === 0 ? 1 : 0)) }, (_, i) => <div key={`b${i}`} className="occ-flap blank" aria-hidden />)}
        </div>
      )}
    </Panel>
  );
}

function CrewBar({ counts, label }: { counts: Record<CrewBucket, number>; label: string }) {
  const n = CREW_BUCKETS.reduce((s, b) => s + counts[b], 0);
  return (
    <div className="occ-crewbar">
      <span className="occ-crewbar-l">{label} <b className="num">{n}</b></span>
      <div className="occ-stack" role="img" aria-label={`${label}: ${CREW_BUCKETS.filter((b) => counts[b]).map((b) => `${counts[b]} ${BUCKET_LABEL[b].toLowerCase()}`).join(', ')}`}>
        {CREW_BUCKETS.map((b) => counts[b] ? <span key={b} className={`b-${b}`} style={{ flexGrow: counts[b] }} title={`${BUCKET_LABEL[b]} ${counts[b]}`}>{counts[b] / Math.max(1, n) > 0.08 ? counts[b] : ''}</span> : null)}
      </div>
    </div>
  );
}

const OUT_ICON = { sick: <Thermometer />, leave: <TreePalm />, training: <GraduationCap /> };

function CrewPanel({ g }: { g: GameState }) {
  const p = crewPulse(g);
  const [open, setOpen] = useState(false);
  const sick = p.pilots.sick + p.cabin.sick;
  const all = (b: CrewBucket) => p.pilots[b] + p.cabin[b];
  return (
    <Panel id="crew" title="Crew" icon={<Users />} tone={sick ? 'amber' : undefined} live={<><span className="occ-chip">{p.total}</span>{sick > 0 && <span className="occ-chip bad"><Thermometer /> {sick}</span>}</>}>
      <CrewBar label="Pilots" counts={p.pilots} />
      <CrewBar label="Cabin" counts={p.cabin} />
      <div className="occ-legend">
        {CREW_BUCKETS.map((b) => <span key={b}><i className={`b-${b}`} />{BUCKET_LABEL[b]} <b className="num">{all(b)}</b></span>)}
      </div>
      <div className="occ-crew-foot">
        <span><MapPin /> <b className="num">{p.away}</b> away from base</span>
        {p.out.length > 0 && (
          <button className="btn btn-sm btn-ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
            Out now <b className="num">{p.out.length}</b> <ChevronDown className={open ? 'flip' : ''} />
          </button>
        )}
      </div>
      {open && (
        <div className="occ-out">
          {p.out.slice(0, 40).map((o) => (
            <button key={o.id} className={`occ-out-row o-${o.bucket}`} onClick={() => store.openPerson(o.id)}>
              {OUT_ICON[o.bucket]}<span className="grow">{o.name}</span><small>{o.role}</small>
              <span className="num small">{o.until ? `back ${fmtDayShort(o.until)}` : ''}</span>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}

function AlertPanel({ g }: { g: GameState }) {
  const list = problems(g);
  const red = list.filter((p) => p.severity === 'red').length;
  return (
    <Panel id="alerts" title="Alerts" icon={<TriangleAlert />} tone={red ? 'red' : list.length ? 'amber' : 'good'}
      live={list.length ? <>{red > 0 && <span className="occ-chip bad">{red}</span>}<span className="occ-chip warn">{list.length - red}</span></> : <span className="occ-chip good"><ShieldCheck /> clear</span>}>
      {(
        <div className="occ-alerts">
          {list.length === 0 && <div className="occ-alert blank clear"><ShieldCheck /> All clear</div>}
          {list.slice(0, list.length > ALERT_SLOTS ? ALERT_SLOTS - 1 : ALERT_SLOTS).map((p) => (
            <button key={`${p.subject.kind}:${p.subject.ref.id}:${p.title}`} className={`occ-alert ${p.severity}`} onClick={() => store.openModal({ kind: 'problem', subject: p.subject })}>
              <span className="occ-alert-bar" />
              <span className="grow">{p.title}</span>
              {p.by !== undefined && p.by > g.now && <span className="occ-chip"><Hourglass /> {inDays(p.by, g.now)}</span>}
            </button>
          ))}
          {list.length > ALERT_SLOTS && <div className="occ-alert blank more">+{list.length - ALERT_SLOTS + 1} more on the bell</div>}
          {Array.from({ length: Math.max(0, ALERT_SLOTS - Math.max(1, Math.min(list.length, ALERT_SLOTS))) }, (_, i) => <div key={`b${i}`} className="occ-alert blank" aria-hidden />)}
        </div>
      )}
    </Panel>
  );
}

function BasesPanel({ g }: { g: GameState }) {
  const rows = baseRows(g);
  if (!rows.length) return null;
  return (
    <Panel id="bases" title="Crew bases" icon={<MapPin />} live={<span className="occ-chip">{rows.length}</span>}
      help="Crews based away from home for a wet lease. All crews at a base change on the same day.">
      <div className="occ-bases">
        {rows.map((r) => {
          const k = Math.max(0, Math.min(1, (g.now - r.start) / Math.max(1, r.end - r.start)));
          return (
            <div key={r.id} className="occ-base">
              <div className="occ-base-code">{r.base}</div>
              <div className="occ-base-mid">
                <div className="row between gap-8"><b className="ellipsis">{r.client}</b><small className="muted">{r.reg}</small></div>
                <div className="occ-span"><span style={{ width: `${k * 100}%` }} /></div>
                <div className="row between gap-8 small">
                  <span><Users /> <b className="num">{r.crew}</b> on station</span>
                  {r.start > g.now ? <span className="occ-chip">opens in {inDays(r.start, g.now)}</span>
                    : r.change ? <span className="occ-chip info"><CalendarClock /> change in {inDays(r.change, g.now)}</span>
                      : <span className="occ-chip">ends {fmtDayShort(r.end)}</span>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function WorldPanel({ g }: { g: GameState }) {
  const rows = worldRows(g);
  return (
    <Panel id="world" title="World" icon={<Globe />} tone={rows.some((r) => r.closed) ? 'amber' : undefined} live={rows.length ? <span className="occ-chip">{rows.length}</span> : <span className="occ-chip good">quiet</span>}>
      {rows.length === 0 ? <div className="occ-empty">No events touching the network</div> : (
        <div className="occ-world">
          {rows.map((r) => (
            <button key={r.id} className={`occ-ev ${r.closed ? 'closed' : ''} ${r.live ? 'live' : ''}`} onClick={() => store.navigate('map', { sel: { kind: 'event', id: r.id } })}>
              <span className="occ-ev-at">{r.at}</span>
              <span className="grow ellipsis">{r.title}</span>
              <span className="occ-chip">{r.live ? `until ${fmtDayShort(r.end)}` : `from ${fmtTime(r.start)}`}</span>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}

// ---------- MCC ----------

function Mcc({ g }: { g: GameState }) {
  return (
    <>
      <HangarWall g={g} />
      <ChecksPanel g={g} />
      <TimelinePanel g={g} />
      <Masonry>
        <ProgrammePanel g={g} />
        <ReliabilityPanel g={g} />
        <SpendPanel g={g} />
        <HubsPanel g={g} />
      </Masonry>
    </>
  );
}

function HangarWall({ g }: { g: GameState }) {
  const { now, ahead } = hangarWork(g, 30);
  const rows = checkRows(g);
  const grounded = rows.filter((r) => r.grounded).length;
  const dueSoon = rows.filter((r) => !r.out && ((!r.nextA && r.aUsed >= 0.8) || (!r.nextC && r.cUsed >= 0.8))).length;
  const defects = rows.length ? rows.reduce((s, r) => s + r.defects, 0) / rows.length : 0;
  return (
    <div className="occ-wall mcc">
      <div className="occ-tiles">
        <Tile icon={<Wrench />} label="In work" value={now.filter((m) => m.kind !== 'AOG').length} tone="info" />
        <Tile icon={<Siren />} label="AOG" value={now.filter((m) => m.kind === 'AOG').length} tone={now.some((m) => m.kind === 'AOG') ? 'bad' : undefined} pulse={now.some((m) => m.kind === 'AOG')} />
        <Tile icon={<CalendarClock />} label="Booked" value={ahead.length} />
        <Tile icon={<Hourglass />} label="Due soon" value={dueSoon} tone={dueSoon ? 'warn' : undefined} />
        {grounded > 0 && <Tile icon={<Ban />} label="Grounded" value={grounded} tone="bad" pulse />}
        <div className="occ-tile occ-tile-ring">
          <Ring value={1 - defects} size={58} tone={defects < 0.25 ? 'good' : defects < 0.5 ? 'warn' : 'bad'}><b className="num">{Math.round(defects * 100)}</b></Ring>
          <span className="occ-tile-label">Open defects <Help title="Open defects">Small faults deferred under the rules, fleet average (0 to 100). They build with flying and clear at checks. More of them means more technical delays.</Help></span>
        </div>
      </div>
      {now.length > 0 && (
        <div className="occ-inwork">
          {now.map((m) => {
            const k = Math.max(0, Math.min(1, (g.now - m.start) / Math.max(1, m.end - m.start)));
            return (
              <div key={m.id} className={`occ-job j-${m.kind}`}>
                <span className="occ-job-ico">{m.kind === 'AOG' ? <Siren /> : <Wrench />}</span>
                <span className="occ-job-id"><b>{g.fleet[m.aircraftId]?.reg}</b><small>{KIND_LABEL[m.kind]} · {m.at}</small></span>
                <span className="occ-track"><span style={{ width: `${k * 100}%` }} /></span>
                <span className="num small nowrap">back {m.end - g.now < DAY ? fmtTime(m.end) : fmtDayShort(m.end)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CheckCell({ g, r, kind }: { g: GameState; r: CheckRow; kind: 'A' | 'C' }) {
  const used = kind === 'A' ? r.aUsed : r.cUsed;
  const next = kind === 'A' ? r.nextA : r.nextC;
  const due = kind === 'A' ? r.aDue : r.cDue;
  const hours = kind === 'A' ? r.aHoursLeft : r.cHoursLeft;
  return (
    <div className="occ-chk">
      <div className="occ-chk-top">
        <b>{kind}</b>
        {next ? <span className="occ-chip info"><CalendarClock /> {next.status === 'inWork' ? 'in work' : fmtDayShort(next.start)}</span>
          : <span className={`small num ${used >= 0.95 ? 'bad' : used >= 0.8 ? 'warn' : 'muted'}`}>{hours > 0 ? `${hours} h` : 'due'} · {fmtDayShort(due)}</span>}
      </div>
      <UseBar used={used} booked={!!next} />
      {!r.out && next?.status !== 'inWork' && (
        <button className="btn btn-sm occ-plan" onClick={() => store.openModal({ kind: 'check', aircraftId: r.id, checkKind: kind, ...(next ? { replace: next.id } : {}) })}>
          {next ? 'Move' : kind === 'A' ? 'Book' : 'Plan'}
        </button>
      )}
      {r.out && <small className="muted">lessee</small>}
      {due < g.now && !next && <small className="bad">overdue</small>}
    </div>
  );
}

function ChecksPanel({ g }: { g: GameState }) {
  const rows = checkRows(g);
  const red = rows.filter((r) => r.grounded || (!r.nextA && r.aUsed >= 0.95) || (!r.nextC && r.cUsed >= 0.95)).length;
  return (
    <Panel id="checks" title="Check board" icon={<CalendarClock />} wide tone={red ? 'red' : undefined} live={<span className="occ-chip">{rows.length}</span>}
      help="Each bar is how much of the check interval is used. Green is fine, amber is over 80 %, red is over 95 %. Blue means a check is booked. Book an A-check or plan a C-check from here.">
      {rows.length === 0 ? <div className="occ-empty">No aircraft</div> : (
        <div className="occ-checks">
          {rows.map((r) => (
            <div key={r.id} className={`occ-chkrow ${r.out ? 'out' : ''} ${r.grounded ? 'grounded' : ''}`}>
              <button className="occ-ac-id link" onClick={() => store.navigate('fleet', { sel: { kind: 'aircraft', id: r.id } })}><b>{r.reg}</b><small>{r.type}</small></button>
              <CheckCell g={g} r={r} kind="A" />
              <CheckCell g={g} r={r} kind="C" />
              <div className="occ-def" title={`Open defects ${Math.round(r.defects * 100)}`}>
                {[0, 1, 2, 3, 4].map((i) => <i key={i} className={r.defects > i / 5 + 0.02 ? (r.defects >= 0.6 ? 'bad' : r.defects >= 0.3 ? 'warn' : 'on') : ''} />)}
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

const TL_DAYS = 90;

function TimelinePanel({ g }: { g: GameState }) {
  const rows = checkRows(g).filter((r) => !r.out);
  const { now, ahead } = hangarWork(g, TL_DAYS);
  const all = [...now, ...ahead];
  const from = g.now;
  const to = g.now + TL_DAYS * DAY;
  const x = (t: Minute) => `${(Math.max(0, Math.min(1, (t - from) / (to - from)))) * 100}%`;
  const weeks: Minute[] = [];
  for (let t = Math.ceil(from / (7 * DAY)) * 7 * DAY; t < to; t += 7 * DAY) weeks.push(t);
  return (
    <Panel id="timeline" title="Next 90 days" icon={<Clock />} wide live={<span className="occ-chip">{ahead.length} booked</span>}
      help="Booked work per aircraft. A tick marks when a check falls due if it is not booked.">
      <div className="occ-tl">
        <div className="occ-tl-head"><span />
          <div className="occ-tl-scale">{weeks.map((t) => <span key={t} style={{ left: x(t) }}>{fmtDayShort(t).replace(/ \d+$/, '')}</span>)}</div>
        </div>
        {rows.map((r) => (
          <div key={r.id} className="occ-tl-row">
            <span className="occ-tl-reg">{r.reg}</span>
            <div className="occ-tl-lane">
              {weeks.map((t) => <i key={t} className="occ-tl-wk" style={{ left: x(t) }} />)}
              {all.filter((m) => m.aircraftId === r.id && m.end > from).map((m) => (
                <span key={m.id} className={`occ-tl-bar k-${m.kind} ${m.status}`} style={{ left: x(m.start), width: `max(6px, calc(${x(m.end)} - ${x(m.start)}))` }} title={`${KIND_LABEL[m.kind]} · ${m.at} · ${fmtDayShort(m.start)} to ${fmtDayShort(m.end)}`}>
                  {m.end - m.start > 4 * DAY ? m.kind : ''}
                </span>
              ))}
              {!r.nextA && r.aDue < to && <span className="occ-tl-due a" style={{ left: `clamp(8px, ${x(r.aDue)}, calc(100% - 8px))` }} title={`A due ${fmtDayShort(r.aDue)}`}>A</span>}
              {!r.nextC && r.cDue < to && <span className="occ-tl-due c" style={{ left: `clamp(8px, ${x(r.cDue)}, calc(100% - 8px))` }} title={`C due ${fmtDayShort(r.cDue)}`}>C</span>}
            </div>
          </div>
        ))}
        <div className="occ-legend">
          <span><i className="k-A" />A-check</span><span><i className="k-C" />C-check</span><span><i className="k-AOG" />AOG</span><span><i className="k-other" />Other</span>
        </div>
      </div>
    </Panel>
  );
}

function ProgrammePanel({ g }: { g: GameState }) {
  const level = pmLevel(g);
  const k = pmProgress(g);
  const auto = g.company.policies.autoMaintenance;
  return (
    <Panel id="pm" title="Maintenance budget" icon={<Coins />} live={<span className="occ-chip info">{PM_LABEL[level]}</span>} help={PM_NOTE}>
      <div className="occ-pm">
        {PM_LEVELS.map((lv) => {
          const q = pmQuote(g, lv);
          return (
            <button key={lv} className={`occ-pm-tier ${lv === level ? 'on' : ''}`} onClick={() => store.act((gg) => setPmLevel(gg, lv as PmLevel))} aria-pressed={lv === level}>
              <b>{PM_LABEL[lv]}</b>
              <span className="num occ-pm-cost">{money(q.monthly)}<small>/mo</small></span>
              <PmFx label="AOG" v={q.aogLess} />
              <PmFx label="Delays" v={q.delayLess} />
              <PmFx label="Defects" v={q.deferredLess} />
            </button>
          );
        })}
      </div>
      {k < 1 && (
        <div className="occ-ramp small">
          <span>Taking effect</span>
          <div className="occ-use booked"><span style={{ width: `${k * 100}%` }} /></div>
          <span className="num">{Math.round(k * 100)} %</span>
        </div>
      )}
      <div className="occ-auto">
        <span>Auto-book A-checks <Help title="Auto-book A-checks">A-checks are booked by themselves in free slots. C-checks always need you.</Help></span>
        <Toggle on={auto} onChange={(v) => store.act((gg) => setPolicies(gg, { autoMaintenance: v }), { toastOk: false })} label="Auto-book A-checks" />
      </div>
    </Panel>
  );
}

function PmFx({ label, v }: { label: string; v: number }) {
  return (
    <span className="occ-pm-fx">
      <small>{label}</small>
      <span className="occ-pm-bar"><span style={{ width: `${Math.min(100, v * 2)}%` }} /></span>
      <small className="num">{v ? `−${v}%` : '–'}</small>
    </span>
  );
}

function ReliabilityPanel({ g }: { g: GameState }) {
  const rel = reliability(g);
  const list = findings(g, 90, 8);
  const tone = (v: number | null) => (v === null ? 'accent' : v >= 99 ? 'good' : v >= 97 ? 'warn' : 'bad');
  return (
    <Panel id="findings" title="Findings" icon={<ShieldCheck />} live={<span className="occ-chip">{list.length}</span>}
      help="Technical dispatch reliability: the share of departures with no technical delay over 15 minutes or cancellation. Below is the tech log of the last 90 days.">
      <div className="occ-rel">
        <div className="occ-rel-g"><Ring value={rel.d30 === null ? null : (rel.d30 - 90) / 10} size={70} tone={tone(rel.d30)}><b className="num">{rel.d30 === null ? '–' : rel.d30.toFixed(1)}</b></Ring><small>30 days</small></div>
        <div className="occ-rel-g"><Ring value={rel.d90 === null ? null : (rel.d90 - 90) / 10} size={70} tone={tone(rel.d90)}><b className="num">{rel.d90 === null ? '–' : rel.d90.toFixed(1)}</b></Ring><small>90 days</small></div>
      </div>
      {list.length === 0 ? <div className="occ-empty good"><ShieldCheck /> No technical failures</div> : (
        <div className="occ-log">
          {list.map((f, i) => (
            <div key={i} className={`occ-log-row c-${f.cause}`}>
              <span className="num small muted">{fmtDayShort(f.t)}</span>
              <b>{f.reg}</b>
              <span className="grow ellipsis">{CAUSE[f.cause]} · {f.no}</span>
              <span className={`occ-chip ${f.late === null ? 'bad' : 'warn'}`}>{f.late === null ? 'cancelled' : `+${f.late}`}</span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function SpendPanel({ g }: { g: GameState }) {
  const months = spendByMonth(g, 6);
  const max = Math.max(1, ...months.map((m) => m.checks + m.line));
  const last = months[months.length - 1];
  return (
    <Panel id="spend" title="Spend" icon={<Coins />} live={<span className="occ-chip">{money(last ? last.checks + last.line : 0)}</span>}
      help="Maintenance spent each month. Line work covers AOG repairs, parts and the budget fees. The last bar is this month so far.">
      <div className="occ-spend" role="img" aria-label={months.map((m) => `${fmtMonth(m.month, true)} ${money(m.checks + m.line)}`).join(', ')}>
        {months.map((m, i) => (
          <div key={m.month} className={`occ-spend-col ${i === months.length - 1 ? 'cur' : ''}`}>
            <span className="num occ-spend-v">{money(m.checks + m.line)}</span>
            <div className="occ-spend-bar">
              <span className="sp-line" style={{ height: `${(m.line / max) * 100}%` }} />
              <span className="sp-checks" style={{ height: `${(m.checks / max) * 100}%` }} />
            </div>
            <small>{fmtMonth(m.month, true)}</small>
          </div>
        ))}
      </div>
      <div className="occ-legend"><span><i className="sp-checks" />Checks</span><span><i className="sp-line" />Line work</span></div>
    </Panel>
  );
}

function HubsPanel({ g }: { g: GameState }) {
  const hubs = fleetHubs(g);
  if (!hubs.length) return null;
  const max = Math.max(...hubs.map((h) => h.price));
  return (
    <Panel id="hubs" title="C-check shops" icon={<Warehouse />} live={<span className="occ-chip">{hubs.length}</span>}
      help="Where heavy checks can be done for your types. The bar is the price against the dearest shop. Pick the shop when you plan a C-check.">
      <div className="occ-hubs">
        {hubs.map((h) => (
          <div key={h.code} className="occ-hub">
            <b className="occ-hub-code">{h.code}</b>
            <span className="grow ellipsis"><span>{h.city}</span> <small className="muted">{h.families.join(' · ')}</small></span>
            <span className="occ-hub-bar"><span style={{ width: `${(h.price / max) * 100}%` }} /></span>
            <span className="num small">{h.price < 1 ? `−${Math.round((1 - h.price) * 100)}%` : h.price > 1 ? `+${Math.round((h.price - 1) * 100)}%` : 'list'}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}
