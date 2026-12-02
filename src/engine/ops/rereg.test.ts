// v0.26 re-registering an aircraft (ops/rereg.ts): validation and uniqueness, the cost through the ledger, the night
// out of service, a check that carries the marks, the lessor, save and load, and older saves left as they were.

import { describe, expect, it } from 'vitest';
import { fixture } from '../fixtures/compatKit';
import { createGame } from '../newGame';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { flightsOf } from '../core/entities';
import { scheduleCheck } from './maintenance';
import { checkRegistration, regsInUse, suggestRegistration } from './registration';
import { aircraftByReg, bookRereg, cancelRereg, exRegLine, reregBlocked, reregOf, reregQuote, sequenceMark } from './rereg';

const livery = { primary: '#0b1f4d', secondary: '#f5c451', tail: 'sweep' as const };
const game = (base = 'LIS', seed = 3) => createGame({ name: 'Test Air', code: 'TA', livery, base, seed });
const owned = (g: GameState) => Object.values(g.fleet).find((a) => a.ownership.kind === 'owned')!;
const leased = (g: GameState) => Object.values(g.fleet).find((a) => a.ownership.kind === 'dryLeaseIn')!;
const quiet = new Set<never>();
const seqSuffix = (g: GameState, id: string) => sequenceMark(g, g.fleet[id]).slice(g.company.regPrefix.length);

describe('re-register: the mark', () => {
  it('keeps the state prefix and checks the registry format', () => {
    const g = game('LIS');
    const ac = owned(g);
    expect(reregQuote(g, ac.id, 'AB').why).toBe('T + 2 letters');
    expect(reregQuote(g, ac.id, 'XQZ').why).toBe('T + 2 letters');
    const q = reregQuote(g, ac.id, 'TQX');
    expect(q.reg).toBe('CS-TQX');
    expect(q.ok).toBe(true);
    // a pasted prefix is dropped, lower case raised
    expect(reregQuote(g, ac.id, 'cs-tqx').reg).toBe('CS-TQX');
    const mt = game('MLA');
    expect(reregQuote(mt, owned(mt).id, 'ABC').reg).toBe('9H-ABC');
    expect(reregQuote(mt, owned(mt).id, 'AB1').ok).toBe(false);
  });

  it('refuses its own mark, another of our aircraft and a mark booked for another', () => {
    const g = game('LIS');
    const a = owned(g);
    const b = leased(g);
    expect(reregQuote(g, a.id, a.reg.slice(3)).why).toMatch(/registration now/);
    expect(reregQuote(g, a.id, b.reg.slice(3)).why).toBe(`Already used by our ${b.reg}`);
    expect(bookRereg(g, a.id, 'TQX').ok).toBe(true);
    // reserved at the registry while booked: not for the other aircraft, not for a new one
    expect(reregQuote(g, b.id, 'TQX').ok).toBe(false);
    expect(checkRegistration(g, 'TQX').ok).toBe(false);
    expect(regsInUse(g).has('CS-TQX')).toBe(true);
  });

  it('charges the personalised-mark fee only for a mark of our choice', () => {
    const g = game('LGW');
    const a = owned(g);
    const seq = reregQuote(g, a.id, seqSuffix(g, a.id));
    expect(seq.personal).toBe(false);
    expect(seq.lines.some((l) => l.id === 'personal')).toBe(false);
    const own = reregQuote(g, a.id, 'TQXA');
    expect(own.personal).toBe(true);
    // UK CAA out-of-sequence mark £428
    expect(own.lines.find((l) => l.id === 'personal')?.amount).toBe(540);
    expect(own.total - seq.total).toBe(540);
  });
});

describe('re-register: cost, downtime and the new mark', () => {
  it('posts every line through the ledger when the marks go on, and the old mark goes into the history', () => {
    const g = game('LIS');
    const a = owned(g);
    const old = a.reg;
    const q = reregQuote(g, a.id, 'TQX');
    expect(q.ok && q.slot).toBeTruthy();
    // registry, radio licence, Mode S, the marks, insurance; no lessor on an owned aircraft
    expect(q.lines.map((l) => l.id)).toEqual(['cert', 'personal', 'radio', 'modeS', 'marks', 'insurance']);
    expect(q.total).toBe(q.lines.reduce((t, l) => t + l.amount, 0));
    expect(q.total).toBeGreaterThan(4000);
    expect(q.total).toBeLessThan(15000);
    const r = bookRereg(g, a.id, 'TQX');
    expect(r.ok).toBe(true);
    const m = g.maintenance[(r as { data: { maintId: string } }).data.maintId];
    expect(m.kind).toBe('paint');
    expect(m.at).toBe(q.slot!.shop);
    expect(m.end - m.start).toBe(10 * 60);
    expect(m.start).toBeGreaterThanOrEqual(g.now + 5 * DAY);
    expect(a.reg).toBe(old);
    // no flight in the night in the hangar
    expect(flightsOf(g, a.id).some((f) => f.status === 'scheduled' && f.std < m.end && f.sta > m.start)).toBe(false);
    advanceTo(g, m.start + 60, quiet);
    expect(a.status).toBe('maintenance');
    expect(a.maintId).toBe(m.id);
    // nothing is paid until the marks go on; then the statement lines move by exactly these
    advanceTo(g, m.end - 1, quiet);
    const before = { ...g.finance.current.lines };
    const cashBefore = g.company.cash;
    advanceTo(g, m.end, quiet);
    expect(m.status).toBe('done');
    expect(a.reg).toBe('CS-TQX');
    expect(a.exRegs).toEqual([{ reg: old, until: m.end }]);
    expect(exRegLine(a)).toBe(`ex ${old}`);
    expect(aircraftByReg(g, old)?.id).toBe(a.id);
    expect(a.status).toBe('available');
    const d = (k: string) => (g.finance.current.lines as Record<string, number>)[k] - ((before as Record<string, number>)[k] ?? 0);
    expect(d('paint')).toBe(-q.lines.find((l) => l.id === 'marks')!.amount);
    expect(d('approvals')).toBe(-(q.lines.filter((l) => l.cat === 'approvals').reduce((t, l) => t + l.amount, 0)));
    expect(cashBefore - g.company.cash).toBeGreaterThanOrEqual(q.total);
    // the old mark is never given out again
    expect(checkRegistration(g, old.slice(3)).ok).toBe(false);
    expect(regsInUse(g).has(old)).toBe(true);
    expect(suggestRegistration(g, 'x')).not.toBe(old);
  });

  it('can be called off free while planned, and the mark is free again', () => {
    const g = game('LIS');
    const a = owned(g);
    const cash = g.company.cash;
    expect(bookRereg(g, a.id, 'TQX').ok).toBe(true);
    expect(reregBlocked(g, a.id)).toMatch(/already booked/);
    expect(cancelRereg(g, a.id).ok).toBe(true);
    expect(reregOf(g, a.id)).toBeUndefined();
    expect(g.company.cash).toBe(cash);
    expect(checkRegistration(g, 'TQX').ok).toBe(true);
  });

  it('rides on an A-check booked in the window: no extra night, the check paid apart', () => {
    const g = game('LIS');
    const a = owned(g);
    // at the end of the registry's lead time: no free night before it
    const at = g.now + 5 * DAY;
    const c = scheduleCheck(g, a.id, 'A', at, g.company.homeBase, { dropLegs: true });
    expect(c.ok).toBe(true);
    const chk = g.maintenance[(c as { data: { maintId: string } }).data.maintId];
    const q = reregQuote(g, a.id, 'TQX');
    expect(q.check?.id).toBe(chk.id);
    expect(q.slot).toBeNull();
    expect(q.lines.find((l) => l.id === 'marks')?.label).toMatch(/during the A-check/);
    const n = Object.keys(g.maintenance).length;
    expect(bookRereg(g, a.id, 'TQX').ok).toBe(true);
    expect(Object.keys(g.maintenance).length).toBe(n);
    expect(chk.rereg?.to).toBe('CS-TQX');
    advanceTo(g, chk.end - 1, quiet);
    const before = { ...g.finance.current.lines };
    advanceTo(g, chk.end + 1, quiet);
    expect(chk.status).toBe('done');
    expect(a.reg).toBe('CS-TQX');
    expect((g.finance.current.lines.checks ?? 0) - (before.checks ?? 0)).toBe(-chk.cost);
    expect((g.finance.current.lines.paint ?? 0) - (before.paint ?? 0)).toBe(-q.lines.find((l) => l.id === 'marks')!.amount);
  });
});

describe('re-register: a leased aircraft', () => {
  it('needs the lessor: a consent fee and a longer lead, refused near the lease end or short-term', () => {
    const g = game('LIS');
    const b = leased(g);
    const o = b.ownership as Extract<typeof b.ownership, { kind: 'dryLeaseIn' }>;
    const q = reregQuote(g, b.id, 'TQX');
    expect(q.lines.find((l) => l.id === 'consent')?.cat).toBe('consent');
    expect(q.leadDays).toBe(12);
    if (q.slot) expect(q.slot.start).toBeGreaterThanOrEqual(g.now + 12 * DAY);
    const end = o.leaseEnd;
    o.leaseEnd = g.now + 100 * DAY;
    expect(reregQuote(g, b.id, 'TQX').ok).toBe(false);
    expect(reregBlocked(g, b.id)).toMatch(/says no/);
    expect(bookRereg(g, b.id, 'TQX').ok).toBe(false);
    o.leaseEnd = end;
    o.spot = { airline: 'X', base: 'LIS' };
    expect(reregBlocked(g, b.id)).toMatch(/short-term/);
  });
});

describe('re-register: saves', () => {
  it('a booking and a done re-registration survive save and load, and play on the same', () => {
    const g = game('LIS', 5);
    const a = owned(g);
    const r = bookRereg(g, a.id, 'TQX');
    expect(r.ok).toBe(true);
    const m = g.maintenance[(r as { data: { maintId: string } }).data.maintId];
    const h = deserialize(serialize(g));
    expect(h.maintenance[m.id].rereg?.to).toBe('CS-TQX');
    advanceTo(g, m.end + DAY, quiet);
    advanceTo(h, m.end + DAY, quiet);
    expect(h.fleet[a.id].reg).toBe('CS-TQX');
    expect(h.fleet[a.id].exRegs).toEqual(g.fleet[a.id].exRegs);
    expect(h.company.cash).toBe(g.company.cash);
    const k = deserialize(serialize(h));
    expect(k.fleet[a.id].reg).toBe('CS-TQX');
    expect(k.fleet[a.id].exRegs?.[0].reg).toBe(a.exRegs![0].reg);
  });

  it('an older save loads untouched: no history, no booking, the same marks in use', () => {
    const g = deserialize(fixture('v0182-cp7040'));
    expect(Object.values(g.fleet).some((a) => a.exRegs)).toBe(false);
    expect(Object.values(g.maintenance).some((m) => m.rereg)).toBe(false);
    const regs = new Set(Object.values(g.fleet).map((a) => a.reg.toUpperCase()));
    for (const f of Object.values(g.flights)) if (f.charter?.reg) regs.add(f.charter.reg.toUpperCase());
    expect([...regsInUse(g)].sort()).toEqual([...regs].sort());
    const again = deserialize(serialize(g));
    expect(Object.values(again.fleet).map((a) => a.reg)).toEqual(Object.values(g.fleet).map((a) => a.reg));
  });
});

describe('v0.26 review: the maintenance planner moving an A-check keeps its new marks (REVIEW-engine 3)', () => {
  it('a clash moves the check and the marks go with it', async () => {
    const { newGame, owned } = await import('../contracts/testkit');
    const { nextPlanned } = await import('./maintenance');
    const { dailyHeads, hireHead, unlockHead } = await import('./heads');
    const { addFlight } = await import('../core/entities');
    const { blockMinutes } = await import('../core/perf');
    const g = newGame(7, 'LIS');
    const a = owned(g);
    for (const f of Object.values(g.flights)) if (f.aircraftId === a.id) f.status = 'cancelled';
    for (const m of Object.values(g.maintenance)) if (m.aircraftId === a.id) m.status = 'cancelled';
    const at = Math.ceil((g.now + 5 * DAY) / 60) * 60;
    expect(scheduleCheck(g, a.id, 'A', at, g.company.homeBase, { dropLegs: true }).ok).toBe(true);
    const r = bookRereg(g, a.id, 'TQX');
    expect(r.ok).toBe(true);
    const chk = nextPlanned(g, a.id, 'A')!;
    expect(chk.rereg?.to).toBe('CS-TQX');
    unlockHead(g, 'maintPlanner');
    expect(hireHead(g, 'maintPlanner', 2).ok).toBe(true);
    const b = blockMinutes(a.typeId, 'LIS', 'FNC');
    addFlight(g, { no: 'AW1', aircraftId: a.id, contractId: null, kind: 'revenue', from: 'LIS', to: 'FNC', std: chk.start + 60, sta: chk.start + 60 + b, pax: 100 });
    addFlight(g, { no: 'AW2', aircraftId: a.id, contractId: null, kind: 'revenue', from: 'FNC', to: 'LIS', std: chk.start + 105 + b, sta: chk.start + 105 + 2 * b, pax: 100 });
    dailyHeads(g);
    const n = nextPlanned(g, a.id, 'A')!;
    expect(n.id).not.toBe(chk.id);
    expect(g.maintenance[chk.id].status).toBe('cancelled');
    expect(n.rereg?.to).toBe('CS-TQX');
    expect(reregOf(g, a.id)?.id).toBe(n.id);
    expect(g.messages.some((m) => /The new marks CS-TQX go on during it/.test(m.body))).toBe(true);
  });
});

describe('v0.26 review: the next mark in sequence (REVIEW-ui 8)', () => {
  it('is the same for every aircraft at one moment; once booked, the next one', () => {
    const g = game('LIS');
    const ids = Object.keys(g.fleet);
    const marks = new Set(ids.map((id) => sequenceMark(g, g.fleet[id])));
    expect(marks.size).toBe(1);
    const first = [...marks][0];
    const ac = owned(g);
    const r = bookRereg(g, ac.id, first.slice(g.company.regPrefix.length));
    if (!r.ok) return;
    expect(sequenceMark(g, g.fleet[ids[0]])).not.toBe(first);
  });
});
