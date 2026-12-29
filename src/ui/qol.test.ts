// v0.30.9 quality of life: search, mute keys, inbox groups, the morning brief, leg money, swipes, the heat map, the
// P&L picture's bars and the Schedule filter.

import { describe, expect, it } from 'vitest';
import { DAY } from '../engine/core/time';
import type { Message } from '../engine/core/types';
import { newGame } from '../engine/contracts/testkit';
import { heatDays, type DayCell } from './modals/personLogic';
import { pnlBars } from './pnlImage';
import { briefOf, fleetProfit, groupMessages, legMoney, muteKey, searchGame } from './qol';
import { schedMatch } from './screens/Schedule';
import { swipeDir } from './useSwipe';

const msg = (id: string, over: Partial<Message> = {}): Message => ({ id, t: 0, tone: 'info', cat: 'ops', title: `Title ${id}`, body: '', read: false, ...over });

describe('v0.30.9 search', () => {
  it('finds an aircraft by its registration and a screen by name; short queries find nothing', () => {
    const g = newGame(3);
    const ac = Object.values(g.fleet)[0];
    expect(searchGame(g, ac.reg.slice(-3)).some((h) => h.kind === 'aircraft' && h.id === ac.id)).toBe(true);
    expect(searchGame(g, 'fin').some((h) => h.kind === 'screen' && h.id === 'finance')).toBe(true);
    expect(searchGame(g, 'x')).toEqual([]);
  });
  it('finds a crew member by surname and caps the list', () => {
    const g = newGame(3);
    const c = Object.values(g.crew)[0];
    expect(searchGame(g, c.last).some((h) => h.kind === 'crew' && h.id === c.id)).toBe(true);
    expect(searchGame(g, 'a', 5).length).toBeLessThanOrEqual(5);
  });
});

describe('v0.30.9 mute and group', () => {
  it('a topic mutes by topic; otherwise by category and the first words of the title', () => {
    expect(muteKey({ topic: 'market', cat: 'commercial', title: 'Anything' })).toBe('t:market');
    expect(muteKey({ cat: 'ops', title: 'CS-TUA landed late at LIS' })).toBe(muteKey({ cat: 'ops', title: 'CS-TEB landed late at FAO' }));
    expect(muteKey({ cat: 'ops', title: 'Fuel price up' })).not.toBe(muteKey({ cat: 'crew', title: 'Fuel price up' }));
  });
  it('messages about one aircraft share a group, newest first, unread counted', () => {
    const ref = { kind: 'aircraft' as const, id: 'a1' };
    const gs = groupMessages([msg('1', { ref, t: 30 }), msg('2', { ref, t: 20, read: true }), msg('3', { t: 10 })]);
    const g1 = gs.find((x) => x.ref?.kind === 'aircraft');
    expect(g1?.msgs.map((m) => m.id)).toEqual(['1', '2']);
    expect(g1?.unread).toBe(1);
    expect(gs.length).toBe(2);
  });
});

describe('v0.30.9 morning brief and leg money', () => {
  it('the brief counts today\'s revenue legs and carries cash', () => {
    const g = newGame(5);
    const b = briefOf(g);
    expect(b.cash).toBe(g.company.cash);
    expect(b.today.every((f) => f.kind === 'revenue' && f.std >= g.now && f.std < g.now + DAY)).toBe(true);
  });
  it('a leg without a contract earns nothing; profit is revenue less cost', () => {
    const g = newGame(5);
    const ac = Object.values(g.fleet)[0];
    const f = { id: 'f1', no: 'X1', from: 'LIS', to: 'FAO', std: g.now + 60, sta: g.now + 120, block: 60, kind: 'ferry', status: 'scheduled', aircraftId: ac.id, delay: 0 } as never;
    const m = legMoney(g, f);
    expect(m.revenue).toBe(0);
    expect(m.profit).toBe(m.revenue - m.cost);
  });
  it('fleet profit has six buckets per aircraft and is cached for the day', () => {
    const g = newGame(5);
    const a = fleetProfit(g);
    for (const ac of Object.values(g.fleet)) expect(a.get(ac.id)?.length).toBe(6);
    expect(fleetProfit(g)).toBe(a);
  });
});

describe('v0.30.9 swipe', () => {
  it('sideways past 60 px and quick is a swipe; slow, short or mostly vertical is not', () => {
    expect(swipeDir(-90, 10, 200)).toBe('left');
    expect(swipeDir(90, -20, 300)).toBe('right');
    expect(swipeDir(40, 0, 100)).toBeNull();
    expect(swipeDir(100, 90, 100)).toBeNull();
    expect(swipeDir(120, 0, 900)).toBeNull();
  });
});

describe('v0.30.9 heat map', () => {
  const cell = (k: number, kind: DayCell['kind']): DayCell => ({ k, start: k * DAY, end: (k + 1) * DAY, date: k + 1, inMonth: true, today: false, past: false, kind, owner: null, icon: 'none' as never, code: '', badge: null, legality: null } as unknown as DayCell);
  it('duty hours per day, 14 hours full; leave, sick and off kept apart', () => {
    const cells = [cell(0, 'trip'), cell(1, 'leave'), cell(2, 'sick'), cell(3, 'off')];
    const h = heatDays(cells, [{ kind: 'duty', start: 6 * 60, end: 13 * 60 }, { kind: 'leave', start: DAY, end: 2 * DAY }]);
    expect(h[0]).toMatchObject({ kind: 'work', hours: 7, heat: 0.5 });
    expect(h.slice(1).map((d) => d.kind)).toEqual(['leave', 'sick', 'off']);
  });
});

describe('v0.30.9 P&L picture', () => {
  it('the six biggest lines, revenue first, zeros left out', () => {
    const bars = pnlBars({ acmiRevenue: 900, fuel: -300, crewPay: -500, charterRevenue: 100, maintenance: 0 } as never);
    expect(bars.map((b) => b.cat)).toEqual(['acmiRevenue', 'charterRevenue', 'fuel', 'crewPay']);
  });
});

describe('v0.30.9 Schedule filter', () => {
  it('all shows every aircraft; a base filter keeps the ones there', () => {
    const g = newGame(5);
    const ac = Object.values(g.fleet)[0];
    expect(schedMatch(g, ac, { kind: 'all', id: '' })).toBe(true);
    expect(schedMatch(g, ac, { kind: 'base', id: ac.at })).toBe(true);
    expect(schedMatch(g, ac, { kind: 'base', id: 'ZZZ' })).toBe(false);
    expect(schedMatch(g, ac, { kind: 'contract', id: 'none' })).toBe(false);
  });
});
