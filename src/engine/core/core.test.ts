import { describe, expect, it } from 'vitest';
import { ACMI_TYPES_LIST } from '../../data/acmiTypes';
import { AIRPORT_BY_CODE } from '../../data/airports';
import { demoFlights } from '../dev';
import { createGame } from '../newGame';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import { flightsOf, liveFlightsOf, takeRelink, touchFlights, touchStatus } from './entities';
import { blockMinutes, cabinMinimum, complement, etopsNeeded, planSector, runwayFit } from './perf';
import { pop, schedule } from './queue';
import { DAY, START, fmtTime, fromUTC, localOffset, monthKey } from './time';
import type { GameState } from './types';

const newGame = (seed = 7): GameState =>
  createGame({ name: 'Atlântica Wings', code: 'AW', livery: { primary: '#0b1f4d', secondary: '#f5c451', tail: 'sweep' }, base: 'LIS', seed });

describe('new game (Startup)', () => {
  it('creates two A320ceo at base, one owned and one leased', () => {
    const g = newGame();
    const fleet = Object.values(g.fleet);
    expect(fleet).toHaveLength(2);
    expect(fleet.every((a) => a.typeId === 'a320ceo' && a.at === 'LIS' && a.status === 'available')).toBe(true);
    expect(fleet.map((a) => a.ownership.kind).sort()).toEqual(['dryLeaseIn', 'owned']);
    expect(fleet[0].reg.startsWith('CS-T')).toBe(true);
    expect(g.now).toBe(START);
  });

  it('hires about five crew sets per aircraft, all A320-rated and named', () => {
    const g = newGame();
    const crew = Object.values(g.crew);
    expect(crew).toHaveLength(60);
    expect(crew.filter((c) => c.role === 'CPT')).toHaveLength(10);
    expect(crew.every((c) => c.ratings.includes('A320') && c.first && c.last && c.base === 'LIS')).toBe(true);
  });

  it('is deterministic for a seed', () => {
    expect(JSON.stringify(newGame(42))).toEqual(JSON.stringify(newGame(42)));
    const a = newGame(42);
    const b = newGame(42);
    expect(Object.values(a.crew).map((c) => c.last)).toEqual(Object.values(b.crew).map((c) => c.last));
  });
});

describe('event queue and clock', () => {
  it('pops in (time, seq) order', () => {
    const g = newGame();
    g.queue = [];
    schedule(g, 50, 'payment', 'b');
    schedule(g, 10, 'payment', 'a');
    schedule(g, 50, 'payment', 'c');
    expect([pop(g)!.id, pop(g)!.id, pop(g)!.id]).toEqual(['a', 'b', 'c']);
  });

  it('runs daily rollovers and closes the month statement', () => {
    const g = newGame();
    // Honour no pause reasons: urgent offers (B1) and month-end (B3) would otherwise stop the clock.
    const r = advanceTo(g, START + 32 * DAY, new Set());
    expect(r.events).toBeGreaterThanOrEqual(32);
    expect(g.now).toBe(START + 32 * DAY);
    expect(g.finance.history).toHaveLength(1);
    expect(g.finance.history[0].month).toBe(monthKey(START));
    expect(g.finance.current.month).toBe(monthKey(START) + 1);
  });

  it('flies demo flights: aircraft depart and arrive on time', () => {
    const g = newGame();
    demoFlights(g, ['FAO'], 1);
    const ac = Object.values(g.fleet)[0];
    const [out, back] = flightsOf(g, ac.id);
    advanceTo(g, out.std + 5);
    expect(ac.status).toBe('flying');
    expect(ac.flightId).toBe(out.id);
    // v0.25: a random gate delay (e.g. late ground handling) can hold the return; allow for it.
    advanceTo(g, back.sta + 3 * 60);
    expect(out.status).toBe('done');
    expect(back.status).toBe('done');
    expect(ac.at).toBe('LIS');
    expect(ac.cycles).toBeGreaterThan(0);
  });

  it('v0.7 status-only touches: lists stay put, live legs follow, only that aircraft is due a relink', () => {
    const g = newGame();
    demoFlights(g, ['FAO'], 1);
    const ac = Object.values(g.fleet)[0];
    const list = flightsOf(g, ac.id);
    const [out] = list;
    takeRelink(g);
    advanceTo(g, out.std + 5);
    expect(out.status).toBe('enroute');
    expect(flightsOf(g, ac.id)).toBe(list);
    expect(liveFlightsOf(g, ac.id)).toContain(out);
    advanceTo(g, out.sta + 30);
    expect(out.status).toBe('done');
    expect(liveFlightsOf(g, ac.id)).not.toContain(out);
    expect(liveFlightsOf(g, ac.id).every((f) => f.status === 'scheduled' || f.status === 'enroute')).toBe(true);
    touchStatus(g, ac.id);
    expect(takeRelink(g)).toEqual({ all: false, ids: new Set([ac.id]) });
    touchFlights(g);
    expect(takeRelink(g).all).toBe(true);
  });
});

describe('saves', () => {
  it('round-trips through JSON', () => {
    const g = newGame();
    advanceTo(g, START + 3 * DAY);
    const back = deserialize(serialize(g));
    expect(back.now).toBe(g.now);
    expect(Object.keys(back.crew)).toEqual(Object.keys(g.crew));
    expect(back.queue.length).toBe(g.queue.length);
  });
});

describe('time zones', () => {
  it('applies EU summer time', () => {
    expect(localOffset('LIS', fromUTC(2027, 1, 15))).toBe(0);
    expect(localOffset('LIS', fromUTC(2027, 7, 15))).toBe(60);
    expect(localOffset('VNO', fromUTC(2027, 7, 15))).toBe(180);
    expect(fmtTime(fromUTC(2027, 7, 15, 12), 'MAD')).toBe('14:00');
    expect(localOffset('JFK', fromUTC(2027, 7, 15))).toBe(-240);
    expect(localOffset('DEL', fromUTC(2027, 7, 15))).toBe(330);
  });
});

describe('performance and fit', () => {
  it('has data for every shortlist type and airport runway lengths', () => {
    expect(ACMI_TYPES_LIST.length).toBeGreaterThanOrEqual(15);
    for (const c of ['KBL', 'DIL', 'JED', 'MED', 'BKO', 'GOM', 'JUB', 'MGQ', 'BGF']) expect(AIRPORT_BY_CODE[c]?.runwayM).toBeGreaterThan(1000);
  });

  it('gives plausible block times', () => {
    const lisFao = blockMinutes('a320ceo', 'LIS', 'FAO');
    expect(lisFao).toBeGreaterThanOrEqual(45);
    expect(lisFao).toBeLessThanOrEqual(65);
    const lisGru = blockMinutes('b763', 'LIS', 'GRU');
    expect(lisGru).toBeGreaterThan(9 * 60);
    expect(lisGru).toBeLessThan(11 * 60);
  });

  it('reproduces the Dili case: 777 prohibited, 767 payload-limited with stops', () => {
    expect(runwayFit('b772', 'DIL')).toBe('no');
    expect(runwayFit('b763', 'DIL')).toBe('limited');
    expect(planSector('b772', 'LIS', 'DIL').ok).toBe(false);
    // v0.12.1 only the take-off end limits: Dubai–Dili lands on the short runway nonstop, the way back stops.
    expect(planSector('b763', 'DXB', 'DIL').techStops).toEqual([]);
    const p = planSector('b763', 'DIL', 'DXB');
    expect(p.ok).toBe(true);
    expect(p.techStops.length).toBeGreaterThan(0);
  });

  it('needs ETOPS for an oceanic twin sector but not inside Europe', () => {
    expect(etopsNeeded('a320ceo', 'LIS', 'MAD')).toBe(0);
    expect(etopsNeeded('b763', 'LIS', 'GRU')).toBeGreaterThanOrEqual(120);
    expect(etopsNeeded('a343', 'LIS', 'GRU')).toBe(0);
  });

  it('builds crew complements', () => {
    expect(cabinMinimum('a320ceo', 180)).toBe(4);
    expect(complement('a320ceo', 180)).toEqual(['CPT', 'FO', 'PUR', 'CC', 'CC', 'CC']);
    expect(complement('b763', 267, { augment: 1, extraCabin: 1 })).toEqual(['CPT', 'FO', 'FO', 'PUR', 'CC', 'CC', 'CC', 'CC', 'CC', 'CC']);
    expect(complement('a35u', 161).slice(0, 3)).toEqual(['CPT', 'FO', 'PUR']);
    expect(complement('a388', 471).filter((r) => r === 'PUR')).toEqual(['PUR', 'PUR']);
    expect(complement('a35u', 161, { augment: 2 }).slice(0, 4)).toEqual(['CPT', 'CPT', 'FO', 'FO']);
  });
});

// ---------- v0.12.1 Round F lane D: dates and time zones ----------

describe('v0.12.1 time zones and long dates', () => {
  it('D14 Egypt keeps summer time (last Friday of April to the last Thursday of October); Tijuana follows the US change', async () => {
    const { fromUTC, localOffset } = await import('./time');
    expect(localOffset('HRG', fromUTC(2028, 7, 15))).toBe(180);
    expect(localOffset('HRG', fromUTC(2028, 1, 15))).toBe(120);
    // 2028: from 00:00 local on Fri 28 Apr to 24:00 local on Thu 26 Oct.
    expect(localOffset('CAI', fromUTC(2028, 4, 27, 21, 59))).toBe(120);
    expect(localOffset('CAI', fromUTC(2028, 4, 27, 22, 0))).toBe(180);
    expect(localOffset('CAI', fromUTC(2028, 10, 26, 20, 59))).toBe(180);
    expect(localOffset('CAI', fromUTC(2028, 10, 26, 21, 0))).toBe(120);
    expect(localOffset('TIJ', fromUTC(2028, 7, 15))).toBe(-420);
    expect(localOffset('TIJ', fromUTC(2028, 1, 15))).toBe(-480);
    // The rest of Mexico has no summer time; Los Cabos is UTC−7.
    expect(localOffset('MEX', fromUTC(2028, 7, 15))).toBe(-360);
    expect(localOffset('SJD', fromUTC(2028, 7, 15))).toBe(-420);
  });

  it('v0.29 Calgary keeps Mountain time and Halifax Atlantic time (WS8000 reports 05:30 local, not 04:30)', async () => {
    const { fromUTC, localOffset } = await import('./time');
    expect(localOffset('YYC', fromUTC(2030, 8, 7))).toBe(-360);
    expect(localOffset('YYC', fromUTC(2030, 1, 15))).toBe(-420);
    expect(localOffset('YEG', fromUTC(2030, 8, 7))).toBe(-360);
    expect(localOffset('YHZ', fromUTC(2030, 8, 7))).toBe(-180);
    expect(localOffset('YHZ', fromUTC(2030, 1, 15))).toBe(-240);
    expect(localOffset('YVR', fromUTC(2030, 8, 7))).toBe(-420);
  });

  it('D13 a date in another year, or far off, carries its year', async () => {
    const { fmtDayRel, fmtWeekdayTime, fromUTC } = await import('./time');
    expect(fmtDayRel(fromUTC(2028, 11, 28), fromUTC(2027, 11, 18))).toBe('28 Nov 2028');
    expect(fmtDayRel(fromUTC(2027, 12, 2), fromUTC(2027, 11, 18))).toBe('2 Dec 2027');
    expect(fmtDayRel(fromUTC(2028, 1, 2), fromUTC(2027, 12, 20))).toBe('2 Jan 2028');
    expect(fmtWeekdayTime(fromUTC(2027, 10, 29, 7, 20))).toBe('Fri 07:20');
  });

  it('v0.24.1 every calendar date carries its year (the short form for narrow places)', async () => {
    const { fmtDay, fmtDayShort, fmtDayRange, fmtDateTime, fmtMonth, joinDays, fromUTC } = await import('./time');
    expect(fmtDay(fromUTC(2027, 10, 29))).toBe('29 Oct 2027');
    expect(fmtDayShort(fromUTC(2027, 10, 29))).toBe('29 Oct 27');
    expect(fmtDayShort(fromUTC(2030, 1, 5))).toBe('5 Jan 30');
    expect(fmtDateTime(fromUTC(2027, 10, 29, 14, 5))).toBe('29 Oct 2027 14:05');
    expect(fmtDayRange(fromUTC(2027, 11, 4), fromUTC(2027, 11, 7))).toBe('4–7 Nov 2027');
    expect(fmtDayRange(fromUTC(2027, 10, 28), fromUTC(2027, 11, 3))).toBe('28 Oct–3 Nov 2027');
    expect(fmtDayRange(fromUTC(2027, 12, 28), fromUTC(2028, 1, 3))).toBe('28 Dec 2027–3 Jan 2028');
    expect(fmtDayRange(fromUTC(2027, 11, 4, 1), fromUTC(2027, 11, 4, 20))).toBe('4 Nov 2027');
    expect(fmtMonth(2027 * 12 + 9)).toBe('Oct 2027');
    expect(fmtMonth(2027 * 12 + 9, true)).toBe('Oct 27');
    expect(joinDays('1 Jun 2027', '31 Aug 2027')).toBe('1 Jun – 31 Aug 2027');
    expect(joinDays('20 Dec 2027', '5 Jan 2028', '–')).toBe('20 Dec 2027–5 Jan 2028');
    expect(joinDays('4 Jun 2027', '4 Jun 2027')).toBe('4 Jun 2027');
  });
});
