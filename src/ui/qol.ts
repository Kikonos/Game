// v0.30.9 quality of life: the pure helpers behind search (⌘K), the morning brief, muting a kind of message, the
// Inbox groups, a leg at a glance and the profit per aircraft. Read-only over the game state.

import { AIRPORTS } from '../data/airports';
import { DAY } from '../engine/core/time';
import type { Aircraft, Flight, GameState, Message, Ref } from '../engine/core/types';
import { legCostEstimate } from '../engine/ops/flights';
import type { Tab } from './store';

// ---------- search ----------

export type HitKind = 'screen' | 'aircraft' | 'flight' | 'crew' | 'client' | 'contract' | 'airport';
export interface Hit { kind: HitKind; id: string; label: string; sub: string; score: number }

const SCREENS: [Tab, string][] = [
  ['map', 'Ops Map'], ['ops', 'Ops'], ['contracts', 'Contracts'], ['network', 'Network'], ['schedule', 'Schedule'], ['crew', 'Crew'],
  ['fleet', 'Fleet'], ['finance', 'Finance'], ['company', 'Company'], ['inbox', 'Inbox'],
];

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

/** 3 a whole match, 2 a start, 1 inside, 0 none. Pure. */
function score(text: string, q: string): number {
  const t = norm(text);
  if (!q || !t) return 0;
  if (t === q) return 3;
  if (t.startsWith(q)) return 2;
  return t.includes(q) ? 1 : 0;
}

/** Everything that matches `query`: screens, aircraft, flights (3 days either side), crew, clients, contracts, airports. Pure. */
export function searchGame(g: GameState, query: string, max = 24): Hit[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const out: Hit[] = [];
  const add = (kind: HitKind, id: string, label: string, sub: string, ...texts: string[]) => {
    const s = Math.max(...texts.map((x) => score(x, q)));
    if (s) out.push({ kind, id, label, sub, score: s });
  };
  for (const [tab, label] of SCREENS) add('screen', tab, label, 'Screen', label);
  for (const a of Object.values(g.fleet)) add('aircraft', a.id, a.reg, `${a.typeId.toUpperCase()} · ${a.at}`, a.reg, a.reg.replace('-', ''));
  for (const f of Object.values(g.flights)) {
    if (f.kind === 'deadhead' || Math.abs(f.std - g.now) > 3 * DAY) continue;
    add('flight', f.id, f.no, `${f.from}→${f.to}`, f.no);
  }
  for (const c of Object.values(g.crew)) add('crew', c.id, `${c.first} ${c.last}`, `${c.role} · ${c.base}`, `${c.first} ${c.last}`, c.last, String(c.staffNo ?? ''));
  for (const c of Object.values(g.clients)) add('client', c.id, c.name, 'Client', c.name);
  for (const k of Object.values(g.contracts)) if (k.status === 'active' || k.status === 'signed') add('contract', k.id, k.title, g.clients[k.clientId]?.name ?? 'Contract', k.title);
  if (q.length >= 3) for (const a of AIRPORTS) add('airport', a.code, `${a.code} ${a.city}`, a.name, a.code, a.city);
  const order: HitKind[] = ['screen', 'aircraft', 'flight', 'crew', 'contract', 'client', 'airport'];
  return out.sort((a, b) => b.score - a.score || order.indexOf(a.kind) - order.indexOf(b.kind) || a.label.localeCompare(b.label)).slice(0, max);
}

// ---------- muting ----------

/** A kind of message, stable across its instances: the topic, else the category and the title's plain words. Pure. */
export function muteKey(m: Pick<Message, 'topic' | 'cat' | 'title'>): string {
  if (m.topic && m.topic !== 'head') return `t:${m.topic}`;
  const words = m.title.split(/\s+/).filter((w) => w && !/[0-9]/.test(w) && !/^[A-Z]/.test(w) && !/[-:]$/.test(w)).map((w) => w.toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean);
  return `c:${m.cat}:${words.slice(0, 4).join(' ')}`;
}

// ---------- Inbox groups ----------

export interface MsgGroup { key: string; ref?: Ref; msgs: Message[]; tone: Message['tone']; unread: number }

const TONE_RANK: Record<Message['tone'], number> = { bad: 3, warn: 2, good: 1, info: 0 };

/** Messages about the same flight or aircraft in one group (newest first); the rest stay alone. Pure. */
export function groupMessages(msgs: Message[]): MsgGroup[] {
  const by = new Map<string, MsgGroup>();
  const out: MsgGroup[] = [];
  for (const m of msgs) {
    const key = m.ref && (m.ref.kind === 'flight' || m.ref.kind === 'aircraft') ? `${m.ref.kind}:${m.ref.id}` : `m:${m.id}`;
    let grp = by.get(key);
    if (!grp) {
      grp = { key, ref: m.ref, msgs: [], tone: m.tone, unread: 0 };
      by.set(key, grp);
      out.push(grp);
    }
    grp.msgs.push(m);
    if (!m.read) grp.unread++;
    if (TONE_RANK[m.tone] > TONE_RANK[grp.tone]) grp.tone = m.tone;
  }
  return out;
}

// ---------- the morning brief ----------

export interface Brief {
  cash: number;
  perDay: number | null;
  red: number;
  amber: number;
  decisions: number;
  today: Flight[];
  offers: number;
  mel: number;
}

/** What the day holds when the game opens: cash, alarms, the next 24 hours of flights. Pure. */
export function briefOf(g: GameState): Brief {
  const unread = g.messages.filter((m) => !m.read);
  const today = Object.values(g.flights).filter((f) => f.kind === 'revenue' && f.std >= g.now && f.std < g.now + DAY && f.status === 'scheduled').sort((a, b) => a.std - b.std);
  const last = g.finance.history.at(-1);
  const net = last ? Object.values(last.lines).reduce((s, v) => s + (v ?? 0), 0) : null;
  return {
    cash: g.company.cash,
    perDay: net === null ? null : Math.round(net / 30),
    red: unread.filter((m) => m.tone === 'bad').length,
    amber: unread.filter((m) => m.tone === 'warn').length,
    decisions: g.decisions.length,
    today,
    offers: Object.values(g.offers).filter((o) => o.status === 'open' && !o.hidden).length,
    mel: Object.values(g.fleet).reduce((n, a) => n + (a.defects?.length ?? 0), 0),
  };
}

// ---------- money per leg and per aircraft ----------

/** A leg's revenue: the wet rate for its hours, or the charter's price shared over its legs. Pure. */
let legsCache: { key: string; by: Map<string, number> } | null = null;
/** Revenue legs per contract still in the flight table (cached per game hour and table size). */
function charterLegs(g: GameState, contractId: string): number {
  const fl = Object.values(g.flights);
  const key = `${g.seed}:${Math.floor(g.now / 60)}:${fl.length}`;
  if (legsCache?.key !== key) {
    const by = new Map<string, number>();
    for (const f of fl) if (f.contractId && f.kind === 'revenue') by.set(f.contractId, (by.get(f.contractId) ?? 0) + 1);
    legsCache = { key, by };
  }
  return legsCache.by.get(contractId) ?? 0;
}

export function legRevenue(g: GameState, f: Flight): number {
  const k = f.contractId ? g.contracts[f.contractId] : undefined;
  if (!k) return 0;
  const p = k.product;
  // A wet lease bills positioning when the contract says so; every other non-revenue leg earns nothing.
  if (p.kind === 'wet' && f.kind === 'positioning' && p.positioningBillable) return Math.round((p.ratePerBH * f.block) / 60);
  if (f.kind !== 'revenue') return 0;
  if (p.kind === 'wet') return Math.round((p.ratePerBH * f.block) / 60 + (p.cycleFee ?? 0));
  if (p.kind === 'charter') {
    // The price shared by block time over the planned programme, else evenly over its legs.
    if (k.planRevMin) return Math.round((p.price * f.block) / k.planRevMin);
    const n = charterLegs(g, k.id);
    return n ? Math.round(p.price / n) : 0;
  }
  return 0;
}

/** A leg at a glance: revenue, direct costs and their difference. Pure. */
export function legMoney(g: GameState, f: Flight): { revenue: number; cost: number; profit: number } {
  const ac = f.aircraftId ? g.fleet[f.aircraftId] : undefined;
  const revenue = legRevenue(g, f);
  const est = ac ? legCostEstimate(g, f, ac) : null;
  const cost = est ? Math.round(est.fuel + est.fees + est.maint + est.reserves) : 0;
  return { revenue, cost, profit: revenue - cost };
}

/** Profit per aircraft over the last `months` (flown legs' revenue less their direct costs, then rent). Pure. */
export function aircraftProfit(g: GameState, ac: Aircraft, months = 6): number[] {
  return fleetProfit(g, months).get(ac.id) ?? new Array(months).fill(0);
}

let profitCache: { key: string; map: Map<string, number[]> } | null = null;

/** Every aircraft's monthly profit (30-day buckets, oldest first) less dry-lease rent. Cached per game day. */
export function fleetProfit(g: GameState, months = 6): Map<string, number[]> {
  const fl = Object.values(g.flights);
  const key = `${g.seed}:${Math.floor(g.now / DAY)}:${fl.length}:${months}`;
  if (profitCache?.key === key) return profitCache.map;
  const span = 30 * DAY;
  const start = g.now - months * span;
  const map = new Map<string, number[]>();
  for (const ac of Object.values(g.fleet)) map.set(ac.id, new Array(months).fill(0));
  for (const f of fl) {
    if (!f.aircraftId || f.status !== 'done' || f.std < start || f.std > g.now) continue;
    const row = map.get(f.aircraftId);
    if (!row) continue;
    row[Math.min(months - 1, Math.floor((f.std - start) / span))] += legMoney(g, f).profit;
  }
  for (const ac of Object.values(g.fleet)) {
    const rent = ac.ownership.kind === 'dryLeaseIn' ? ac.ownership.rentPerMonth : 0;
    map.set(ac.id, map.get(ac.id)!.map((v) => Math.round(v - rent)));
  }
  profitCache = { key, map };
  return map;
}
