// v0.27.7 the Ops log (opsLog.ts): no pop-ups. The top bar's split-flap board shows the newest event; the log folds
// to a strip of dots on the right edge (newest on top, a red count for what needs the player) and opens as its own
// column, so the map makes room and nothing floats on top. A phone keeps the strip; its log opens full screen.

import {
  Check, ChevronLeft, ChevronRight, DollarSign, FileSignature, Info, Pin, Play, PlaneLanding, PlaneTakeoff, Trophy, Users, Volume2, VolumeX, Wrench, X,
} from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DAY, fmtDate, fmtTime } from '../../engine/core/time';
import type { GameState, Ref } from '../../engine/core/types';
import { opsStripFacts } from '../../engine/ops';
import { problemAt } from '../../engine/problems';
import { money } from '../format';
import { openToast } from '../game/Toasts';
import {
  DIET_CHOICES, DIET_NAME, KIND_LABEL, KIND_TONE, LOG_CAT_LABEL, LOG_CATS, SOUND_KINDS, solvedWord, unseenCount,
  type LogCat, type LogEntry, type LogTone, type Need, type SoundKind,
} from '../opsLog';
import { sound } from '../sound';
import { store, useClock, useGame, useStore } from '../store';
import { countdown } from './opsStripLogic';

/** The registration a line is about (its aircraft, its flight's aircraft, its check's aircraft). */
export function regOf(g: GameState, ref?: Ref): string | undefined {
  if (!ref) return undefined;
  const id = ref.kind === 'aircraft' ? ref.id : ref.kind === 'flight' ? g.flights[ref.id]?.aircraftId : ref.kind === 'maint' ? g.maintenance?.[ref.id]?.aircraftId : undefined;
  return id ? g.fleet[id]?.reg : undefined;
}

const CAT_ICON: Record<LogCat, ReactNode> = {
  crew: <Users />, fleet: <Wrench />, offers: <FileSignature />, money: <DollarSign />, flights: <PlaneLanding />, other: <Info />,
};
function iconOf(e: Pick<LogEntry, 'cat' | 'trophy' | 'title'>): ReactNode {
  if (e.trophy) return <Trophy />;
  if (e.cat === 'flights' && /departed|took off/i.test(e.title)) return <PlaneTakeoff />;
  return CAT_ICON[e.cat];
}

/** v0.27.8 a tap on an aircraft's ring, tag or card: the aircraft is selected and what it needs opens over it. */
export function openMark(aircraftId: string, n: Need) {
  store.select({ kind: 'aircraft', id: aircraftId });
  openNeed(n);
}

/** Opens what a Needs-you item is about. */
export function openNeed(n: Need) {
  const o = n.open;
  if (o.kind === 'crewControl') store.openModal({ kind: 'crewControl', flightId: o.flightId });
  else if (o.kind === 'decision') store.openModal({ kind: 'decision', decisionId: o.decisionId });
  else if (o.kind === 'finance') store.navigate('finance');
  else {
    const card = store.game ? problemAt(store.game, { kind: 'aircraft', id: o.aircraftId }) : null;
    if (card) store.openModal({ kind: 'problem', subject: card.subject });
    else store.navigate('fleet', { sel: { kind: 'aircraft', id: o.aircraftId } });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The board (top bar).

const CELL_W = 12;
/** A line is news on the board for this long (game minutes); after it, what needs the player, else the next departure. */
const FRESH_MIN = 60;

interface BoardFace { key: string; time: string; reg?: string; head: string; sub: string; tone: LogTone | 'next' }

function boardFace(g: GameState, log: LogEntry[], needs: Need[], shown: number, unseen: number): BoardFace {
  const e = log.find((x) => !x.day && x.tone !== 'dim');
  const more = unseen > 1 ? ` · ${unseen - 1} more new` : '';
  if (e && g.now - e.at <= FRESH_MIN) {
    return { key: `e${e.id}:${e.n}`, time: fmtTime(e.at), reg: regOf(g, e.ref), head: e.title, sub: `${e.body ?? ''}${e.n > 1 ? ` · ×${e.n}` : ''}${more}`.replace(/^ · /, ''), tone: e.tone };
  }
  const n = needs[0];
  if (n) {
    return { key: `n${n.key}`, time: fmtTime(n.when > g.now ? n.when : g.now), reg: n.aircraftId ? g.fleet[n.aircraftId]?.reg : undefined, head: n.title, sub: `Needs you${needs.length > 1 ? ` · ${needs.length} items` : ''}${more}`, tone: n.tone };
  }
  const f = opsStripFacts(g);
  if (f.next) {
    const reg = f.next.aircraftId ? g.fleet[f.next.aircraftId]?.reg : undefined;
    return { key: `x${f.next.flightId}`, time: fmtTime(f.next.dep), reg, head: `Next ${f.next.no} ${f.next.from}→${f.next.to}`, sub: `${countdown(f.next.dep, shown)}${f.fleet ? ` · ${f.airborne}/${f.fleet} airborne` : ''}${more}`, tone: 'next' };
  }
  return { key: 'quiet', time: fmtTime(shown), head: 'All quiet', sub: f.fleet ? `${f.airborne}/${f.fleet} airborne${more}` : 'No aircraft yet', tone: 'next' };
}

/** One row of split-flap cells; a new face flips in cell by cell. */
function Flaps({ text, cls, k }: { text: string; cls: string; k: string }) {
  return (
    <span className={`ob-flaps ${cls}`} aria-hidden>
      {[...text].map((c, i) => (
        <span key={`${k}:${i}`} className="ob-cell" style={{ animationDelay: `${Math.min(i, 30) * 22}ms` }}>{c === ' ' ? ' ' : c}</span>
      ))}
    </span>
  );
}

/** v0.27.7 the departure board in the top bar: the newest event; a tap opens the Ops log. */
export function OpsBoard({ compact }: { compact: boolean }) {
  const s = useStore();
  const g = useGame();
  const t = useClock();
  const shown = Math.floor(t / 5) * 5;
  const unseen = unseenCount(s.log, s.logSeen);
  const face = boardFace(g, s.log, s.needs, shown, unseen);
  const box = useRef<HTMLButtonElement>(null);
  const [cells, setCells] = useState(compact ? 18 : 30);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const w = el.querySelector<HTMLElement>('.ob-line1')?.clientWidth ?? 0;
      setCells(Math.max(6, Math.floor(w / CELL_W)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const time = face.time;
  // A narrow board (a phone) drops the registration before the words.
  const reg = face.reg && cells - time.length - face.reg.length - 2 >= 10 ? face.reg : '';
  const room = cells - time.length - 1 - (reg ? reg.length + 1 : 0);
  const head = face.head.toUpperCase();
  const headCut = room <= 1 ? '' : head.length > room ? `${head.slice(0, room - 1)}…` : head;
  const dots = s.log.filter((x) => !x.day && x.tone !== 'dim').slice(0, 5);
  const open = () => (compact ? store.openModal({ kind: 'opsLog' }) : store.setLogOpen(!s.settings.opsLogOpen));
  return (
    <button ref={box} className={`ob-board t-${face.tone}`} onClick={open} aria-label={`${face.reg ? `${face.reg}, ` : ''}${face.head}. ${face.sub}. Open the Ops log`} title="Ops log">
      <span className="ob-lines">
        <span className="ob-line1">
          <Flaps text={time} cls="ob-time" k={face.key} />
          {reg && <Flaps text={reg} cls="ob-reg" k={face.key} />}
          {headCut && <Flaps text={headCut} cls="ob-head" k={face.key} />}
        </span>
        {!compact && <span className="ob-sub">{face.sub}</span>}
      </span>
      {!compact && (
        <span className="ob-dots" aria-hidden>
          {dots.map((d) => <i key={d.id} className={`ob-dot t-${d.tone} ${d.id > s.logSeen ? 'new' : ''}`} />)}
        </span>
      )}
      <ChevronRight className="ob-go" aria-hidden />
    </button>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The log itself (the open column, and the phone's full screen).

type Filter = LogCat | 'all';

function NeedsBox({ g, needs }: { g: GameState; needs: Need[] }) {
  if (!needs.length) return null;
  return (
    <section className="ol-needs" aria-label={`Needs you, ${needs.length}`}>
      <div className="ol-needs-h"><Pin aria-hidden />Needs you · {needs.length}</div>
      {needs.slice(0, 6).map((n) => {
        const reg = n.aircraftId ? g.fleet[n.aircraftId]?.reg : undefined;
        return (
          <button key={n.key} className={`ol-need t-${n.tone}`} onClick={() => openNeed(n)}>
            <span className="ol-ico">{CAT_ICON[n.cat]}</span>
            {reg && <span className="ol-reg">{reg}</span>}
            <span className="ol-need-x"><b>{n.title}</b>{n.tag !== n.title && <span>{n.tag}</span>}</span>
            <span className="ol-fix">{n.open.kind === 'crewControl' ? 'Fix' : 'Open'}</span>
          </button>
        );
      })}
      {needs.length > 6 && <div className="ol-needs-more">+{needs.length - 6} more</div>}
    </section>
  );
}

function DayRow({ e }: { e: LogEntry }) {
  const d = e.day!;
  return (
    <div className="ol-day">
      <div className="ol-day-h"><i />{fmtDate(d.day)}<i /></div>
      <div className="ol-day-chips">
        <span className="ol-pill"><PlaneLanding aria-hidden />{d.legs} leg{d.legs === 1 ? '' : 's'}</span>
        {d.onTimePct !== null && <span className={`ol-pill ${d.onTimePct >= 85 ? 'good' : d.onTimePct >= 70 ? 'warn' : 'bad'}`}><Check aria-hidden />{d.onTimePct}% on time</span>}
        {d.cash !== undefined && <span className={`ol-pill ${d.cash >= 0 ? 'good' : 'bad'}`}>{d.cash >= 0 ? '+' : '−'}{money(Math.abs(d.cash))}</span>}
      </div>
    </div>
  );
}

function Row({ g, e, live }: { g: GameState; e: LogEntry; live: Set<string> }) {
  const reg = regOf(g, e.ref);
  const done = e.key && !live.has(e.key) ? solvedWord(g, e.key) : null;
  const can = !!(e.ref || e.msgId);
  return (
    <button className={`ol-row t-${e.tone} ${done ? 'done' : ''}`} onClick={() => can && openToast(e)} disabled={!can}>
      <span className="ol-t">{fmtTime(e.at)}</span>
      <span className="ol-ico">{iconOf(e)}</span>
      <span className="ol-x">
        <span className="ol-title">{reg && <span className="ol-reg">{reg}</span>}{e.title}</span>
        {e.body && <span className="ol-body">{e.body}</span>}
      </span>
      {e.n > 1 && <span className="ol-n">×{e.n}</span>}
      {done && <span className="ol-done"><Check aria-hidden />{done}</span>}
    </button>
  );
}

/** The log's body: filters, Needs you, the lines and day lines. */
export function LogBody({ onClose, full }: { onClose: () => void; full?: boolean }) {
  const s = useStore();
  const g = useGame();
  const [filter, setFilter] = useState<Filter>('all');
  const [panel, setPanel] = useState(false);
  const live = useMemo(() => new Set(s.needs.map((n) => n.key)), [s.needs]);
  const counts = new Map<LogCat, number>();
  for (const e of s.log) if (!e.day) counts.set(e.cat, (counts.get(e.cat) ?? 0) + 1);
  const list = filter === 'all' ? s.log : s.log.filter((e) => e.day || e.cat === filter);
  // Day lines with nothing of the filter between them stay out.
  const rows = list.filter((e, i) => !e.day || (i > 0 && !list[i - 1].day) || filter === 'all');
  useEffect(() => { store.markLogSeen(); }, [s.log]);
  return (
    <div className={`ol-body-wrap ${full ? 'full' : ''}`}>
      <header className="ol-head">
        <b>Ops log</b>
        <span className="ol-head-sub">newest on top</span>
        <button className={`ol-icon-btn ${panel ? 'on' : ''}`} onClick={() => setPanel((v) => !v)} aria-label="Sounds" aria-expanded={panel} title="Sounds">
          {s.settings.sound ? <Volume2 /> : <VolumeX />}
        </button>
        <button className="ol-icon-btn" onClick={onClose} aria-label={full ? 'Close the Ops log' : 'Fold the Ops log'} title={full ? 'Close' : 'Fold'}>
          {full ? <X /> : <ChevronRight />}
        </button>
      </header>
      {panel ? <div className="ol-list"><SoundPanel inline onClose={() => setPanel(false)} /></div> : <>
      <div className="ol-chips" role="tablist" aria-label="Show">
        {(['all', ...LOG_CATS.filter((c) => counts.get(c))] as Filter[]).map((c) => (
          <button key={c} role="tab" aria-selected={filter === c} className={`ol-chip c-${c} ${filter === c ? 'on' : ''}`} onClick={() => setFilter(c)}>
            <i />{c === 'all' ? 'All' : LOG_CAT_LABEL[c]} <b>{c === 'all' ? s.log.filter((e) => !e.day).length : counts.get(c)}</b>
          </button>
        ))}
      </div>
      <NeedsBox g={g} needs={s.needs} />
      <div className="ol-list">
        {!rows.length && <div className="ol-empty">Nothing yet. Every event lands here, newest on top.</div>}
        {rows.slice(0, 200).map((e) => (e.day ? <DayRow key={e.id} e={e} /> : <Row key={e.id} g={g} e={e} live={live} />))}
      </div>
      </>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The column on the right: the folded strip, or the open log.

/** Hour marks down the strip: one every 2 game hours between the dots. */
function stripDots(log: LogEntry[], now: number): ({ mark: string } | { e: LogEntry })[] {
  const out: ({ mark: string } | { e: LogEntry })[] = [];
  let block = -1;
  for (const e of log) {
    if (e.day) continue;
    const b = Math.floor(e.at / 120);
    if (b !== block) {
      block = b;
      if (out.length || now - e.at > 60) out.push({ mark: fmtTime(b * 120) });
    }
    out.push({ e });
    if (out.length > 70) break;
  }
  return out;
}

export function OpsLogColumn({ compact }: { compact: boolean }) {
  const s = useStore();
  const g = useGame();
  const [panel, setPanel] = useState(false);
  const open = s.settings.opsLogOpen && !compact;
  if (open) return <aside className="oplog open" aria-label="Ops log"><LogBody onClose={() => store.setLogOpen(false)} /></aside>;
  const go = () => (compact ? store.openModal({ kind: 'opsLog' }) : store.setLogOpen(true));
  const n = s.needs.length;
  const worst = s.needs[0]?.tone ?? 'warn';
  const dots = stripDots(s.log, g.now);
  const unseen = unseenCount(s.log, s.logSeen);
  return (
    <aside className="oplog fold" aria-label="Ops log, folded">
      <button className="ol-unfold" onClick={go} aria-label={`Open the Ops log${unseen ? `, ${unseen} new` : ''}`} title="Ops log"><ChevronLeft /></button>
      {n > 0 && <button className={`ol-count t-${worst}`} onClick={go} aria-label={`${n} need${n === 1 ? 's' : ''} you`} title="Needs you">{n > 99 ? '99+' : n}</button>}
      <button className="ol-dots" onClick={go} aria-hidden tabIndex={-1}>
        {dots.map((d, i) => ('mark' in d
          ? <span key={`m${i}`} className="ol-mark">{d.mark}</span>
          : <i key={d.e.id} className={`ol-dot t-${d.e.tone} ${d.e.id > s.logSeen ? 'new' : ''} ${g.now - d.e.at > DAY / 4 ? 'old' : ''}`} />))}
      </button>
      <button className={`ol-sound ${panel ? 'on' : ''}`} onClick={() => setPanel((v) => !v)} aria-label="Sounds" aria-expanded={panel} title="Sounds">
        {s.settings.sound ? <Volume2 /> : <VolumeX />}
      </button>
      {panel && <SoundPanel onClose={() => setPanel(false)} />}
    </aside>
  );
}

/** The phone's log, full screen (a dialog of its own). */
export function OpsLogSheet() {
  return (
    <div className="oplog-full" role="dialog" aria-label="Ops log">
      <LogBody full onClose={() => store.closeModal()} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The sound diet: one row per kind of event.

const RULE: Record<SoundKind, string> = {
  needs: 'Always sounds',
  problem: 'One per batch',
  offer: 'One per batch',
  good: 'One per batch',
  small: 'Payments, crew joined, notes',
  flights: 'Every departure and landing',
};

/** The sound diet's rows (also in Settings › Sound). */
export function DietRows() {
  const st = useStore().settings;
  const d = st.diet;
  const set = (k: SoundKind, v: (typeof DIET_CHOICES)[number]) => store.setSettings({ diet: { ...d, kinds: { ...d.kinds, [k]: v } } });
  const next = (k: SoundKind) => {
    const opts = k === 'needs' ? DIET_CHOICES.filter((c) => c !== 'off') : DIET_CHOICES;
    const i = opts.indexOf(d.kinds[k]);
    const v = opts[(i + 1) % opts.length];
    set(k, v);
    if (v !== 'off') sound.test(v);
  };
  return (
    <div className="diet">
      {SOUND_KINDS.map((k) => {
        const v = d.kinds[k];
        return (
          <div key={k} className={`diet-row t-${KIND_TONE[k]}`}>
            <i className="diet-dot" />
            <div className="diet-x"><b>{KIND_LABEL[k]}</b><span>{RULE[k]}</span></div>
            <button className={`diet-pick ${v === 'off' ? 'off' : ''}`} onClick={() => next(k)} aria-label={`${KIND_LABEL[k]}: ${DIET_NAME[v]}. Tap for another sound`}>
              {v === 'off' ? <VolumeX aria-hidden /> : <Volume2 aria-hidden />}{DIET_NAME[v]}
            </button>
            <button className="diet-play" onClick={() => v !== 'off' && sound.test(v)} disabled={v === 'off'} aria-label={`Play ${DIET_NAME[v]}`}><Play /></button>
          </div>
        );
      })}
      <div className="diet-rules">
        <button className={`diet-rule ${d.gap ? 'on' : ''}`} onClick={() => store.setSettings({ diet: { ...d, gap: !d.gap } })} aria-pressed={d.gap}>{d.gap && <Check aria-hidden />}Same kind twice: wait 2 min</button>
        <button className={`diet-rule ${d.quiet4x ? 'on' : ''}`} onClick={() => store.setSettings({ diet: { ...d, quiet4x: !d.quiet4x } })} aria-pressed={d.quiet4x}>{d.quiet4x && <Check aria-hidden />}Silent at 4×</button>
      </div>
    </div>
  );
}

/** The sound panel from the speaker icon. */
function SoundPanel({ onClose, inline }: { onClose: () => void; inline?: boolean }) {
  const st = useStore().settings;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inline) return;
    const off = (e: PointerEvent) => { const t = e.target as HTMLElement; if (!ref.current?.contains(t) && !t.closest?.('.ol-sound')) onClose(); };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [onClose, inline]);
  return (
    <div ref={ref} className={`snd-panel ${inline ? 'inline' : ''}`} role="dialog" aria-label="Sounds">
      <div className="snd-head">
        <Volume2 aria-hidden /><b>Sounds</b>
        <button className={`snd-master ${st.sound ? 'on' : ''}`} onClick={() => store.setSettings({ sound: !st.sound })} aria-pressed={st.sound}>{st.sound ? 'On' : 'Off'}</button>
        <button className="ol-icon-btn" onClick={onClose} aria-label="Close"><X /></button>
      </div>
      <div className={st.sound ? '' : 'snd-dim'}><DietRows /></div>
    </div>
  );
}
