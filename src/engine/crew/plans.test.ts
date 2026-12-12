// Crew planning round: Crew › Plans (crew/plans.ts). Everything booked or under way for crew is listed, and each can be
// called off through the engine: an upgrade leaves the person a first officer, a base move leaves them at the old base,
// money comes back through the ledger where the rules say so, and the roster stays whole (a save plays on cleanly).

import { describe, expect, it } from 'vitest';
import { addFlight } from '../core/entities';
import { BAL } from '../core/balance';
import { DAY, HOUR } from '../core/time';
import type { GameState, SimEvent } from '../core/types';
import { deserialize, serialize } from '../save';
import { advanceTo } from '../sim';
import { addCrew, everyTypeOnAoc, fixtureGame } from './fixtures';
import { bookUpgrades } from './career';
import { CREW_BASE, moveToBase, openCrewBase } from './crewBase';
import { enrolCadets } from './cadets';
import { onTrainingDone, trainCrew } from './hr';
import { cancelPlan, crewPlans, planCancelQuote } from './plans';
import { conversionEarliest, startConversion } from './conversion';
import { nextCheckDay } from './recurrent';
import { fixture } from '../fixtures/compatKit';

const training = (g: GameState) => g.finance.current.lines.training ?? 0;
const hiring = (g: GameState) => g.finance.current.lines.hiring ?? 0;

function game(): GameState {
  const g = everyTypeOnAoc(fixtureGame(7));
  g.company.cash = 20_000_000;
  return g;
}

describe('Crew › Plans: the list', () => {
  it('lists upgrades, classes, base moves and cadets with who, from and to, dates and progress', () => {
    const g = game();
    const [fo] = addCrew(g, { FO: 1 }, 'B737');
    g.crew[fo].totalHours = 5_000;
    expect(bookUpgrades(g, { group: 'pilot', family: 'B737', n: 1, picks: [fo] }).ok).toBe(true);
    const cc = addCrew(g, { CC: 2 }, 'A320');
    expect(startConversion(g, { crewIds: cc, family: 'B737', start: conversionEarliest(g) }).ok).toBe(true);
    expect(enrolCadets(g, { family: 'A320', count: 2 }).ok).toBe(true);
    const rows = crewPlans(g);
    const up = rows.find((r) => r.kind === 'upgrade')!;
    expect(up).toMatchObject({ crewId: fo, from: 'FO', to: 'CPT', status: 'underway', what: 'Command course' });
    expect(up.ticks!.length).toBe(3);
    const k = rows.find((r) => r.kind === 'class')!;
    expect(k).toMatchObject({ status: 'booked', people: 2, to: '737', progress: 0 });
    expect(rows.find((r) => r.kind === 'cadets')).toMatchObject({ people: 2, status: 'underway', phase: 'Selection' });
    // Ten days on, the upgrade has moved along.
    g.now += 10 * DAY;
    expect(crewPlans(g).find((r) => r.kind === 'upgrade')!.progress).toBeGreaterThan(0.2);
  });
});

describe('Crew › Plans: calling things off', () => {
  it('an upgrade called off: still a first officer, back on the roster, no refund once begun, a career dent', () => {
    const g = game();
    const [fo] = addCrew(g, { FO: 1 }, 'B737');
    const c = g.crew[fo];
    c.totalHours = 5_000;
    expect(trainCrew(g, fo, 'command', 'B737').ok).toBe(true);
    expect(c.status).toBe('training');
    const item = g.training.find((t) => t.crewId === fo)!;
    g.now += 3 * DAY;
    const id = `course:${item.id}`;
    const q = planCancelQuote(g, id);
    expect(q).toMatchObject({ block: null, refund: 0, lost: item.cost, morale: BAL.career.skipShock });
    const morale = c.morale;
    const before = training(g);
    expect(cancelPlan(g, id).ok).toBe(true);
    expect(training(g)).toBe(before);
    expect(c.role).toBe('FO');
    expect(c.status).not.toBe('training');
    expect(g.training.some((t) => t.id === item.id)).toBe(false);
    // The days spent stay on record; nothing blocks them from now on.
    expect((c.blocks ?? []).every((b) => b.to <= g.now)).toBe(true);
    expect(c.morale).toBeCloseTo(morale + BAL.career.skipShock, 5);
    // The course's end event finds nothing: still a first officer.
    onTrainingDone(g, { t: item.end, type: 'training.done', id: item.id } as SimEvent);
    expect(c.role).toBe('FO');
    expect(crewPlans(g).some((r) => r.id === id)).toBe(false);
  });

  it('an airport course not begun: refunded by the class rule (half inside 14 days)', () => {
    const g = game();
    const [cpt] = addCrew(g, { CPT: 1 }, 'A320');
    delete g.crew[cpt].airports;
    expect(trainCrew(g, cpt, 'airport', 'A320', 'FNC').ok).toBe(true);
    const item = g.training.find((t) => t.crewId === cpt && t.kind === 'airport')!;
    const id = `course:${item.id}`;
    const before = training(g);
    expect(planCancelQuote(g, id).refund).toBe(Math.round(item.cost * 0.5));
    expect(cancelPlan(g, id).ok).toBe(true);
    expect(training(g) - before).toBe(Math.round(item.cost * 0.5));
  });

  it('a class called off goes through cancelConversion: the refund through the ledger, ratings unchanged', () => {
    const g = game();
    const cc = addCrew(g, { CC: 2 }, 'A320');
    expect(startConversion(g, { crewIds: cc, family: 'B737', start: g.now + 30 * DAY }).ok).toBe(true);
    const row = crewPlans(g).find((r) => r.kind === 'class')!;
    const q = planCancelQuote(g, row.id);
    expect(q.refund).toBeGreaterThan(0);
    const before = training(g);
    expect(cancelPlan(g, row.id).ok).toBe(true);
    expect(training(g) - before).toBe(q.refund);
    for (const id of cc) expect(g.crew[id].ratings).toEqual(['A320']);
    expect(crewPlans(g).some((r) => r.kind === 'class')).toBe(false);
  });

  it('a base move called off before they leave: based at the old base, relocation back, morale undone', () => {
    const g = game();
    const ac = Object.values(g.fleet)[0];
    let t = g.now + 2 * DAY;
    for (let i = 0; i < 30; i++, t += 6 * HOUR) addFlight(g, { no: `TS${900 + i}`, aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'BRU', to: 'LIS', std: t, sta: t + 3 * HOUR });
    expect(openCrewBase(g, 'BRU').ok).toBe(true);
    const c = Object.values(g.crew).find((x) => x.loc === 'LIS' && x.base === 'LIS' && x.status === 'available' && !x.notice)!;
    const morale = c.morale;
    expect(moveToBase(g, [c.id], 'BRU').ok).toBe(true);
    expect(c.baseMove).toMatchObject({ from: 'LIS', cost: CREW_BASE.relocation });
    const row = crewPlans(g).find((r) => r.kind === 'base')!;
    expect(row).toMatchObject({ crewId: c.id, from: 'LIS', to: 'BRU', status: 'underway' });
    const before = hiring(g);
    const cash = g.company.cash;
    expect(planCancelQuote(g, row.id)).toMatchObject({ block: null, refund: CREW_BASE.relocation });
    expect(cancelPlan(g, row.id).ok).toBe(true);
    expect(c.base).toBe('LIS');
    expect(c.loc).toBe('LIS');
    expect(c.baseMove).toBeUndefined();
    expect(c.morale).toBeCloseTo(morale, 5);
    expect(hiring(g) - before).toBe(CREW_BASE.relocation);
    expect(g.company.cash - cash).toBe(CREW_BASE.relocation);
    expect(crewPlans(g).some((r) => r.kind === 'base')).toBe(false);
    // A move already travelled cannot be called off.
    expect(moveToBase(g, [c.id], 'BRU').ok).toBe(true);
    c.loc = 'BRU';
    expect(crewPlans(g).some((r) => r.kind === 'base')).toBe(false);
    expect(cancelPlan(g, `base:${c.id}`).ok).toBe(false);
  });

  it('cadets stopped: no refund of the stage under way, nothing more paid, they leave the list', () => {
    const g = game();
    expect(enrolCadets(g, { family: 'A320', count: 3 }).ok).toBe(true);
    const row = crewPlans(g).find((r) => r.kind === 'cadets')!;
    const q = planCancelQuote(g, row.id);
    expect(q.refund).toBe(0);
    expect(q.saved).toBeGreaterThan(0);
    const before = training(g);
    expect(cancelPlan(g, row.id).ok).toBe(true);
    expect(training(g)).toBe(before);
    expect((g.cadets ?? []).every((k) => k.dropped?.byUs)).toBe(true);
    expect(crewPlans(g).some((r) => r.kind === 'cadets')).toBe(false);
  });

  it('plays on cleanly after an upgrade and a base move are called off, and the save loads', () => {
    const g = game();
    const ac = Object.values(g.fleet)[0];
    let t = g.now + 2 * DAY;
    for (let i = 0; i < 30; i++, t += 6 * HOUR) addFlight(g, { no: `TS${900 + i}`, aircraftId: ac.id, contractId: null, kind: 'revenue', from: 'BRU', to: 'LIS', std: t, sta: t + 3 * HOUR });
    openCrewBase(g, 'BRU');
    const movers = Object.values(g.crew).filter((x) => x.loc === 'LIS' && x.base === 'LIS' && x.status === 'available' && !x.notice).slice(0, 3);
    expect(moveToBase(g, movers.map((c) => c.id), 'BRU').ok).toBe(true);
    const [fo] = addCrew(g, { FO: 1 }, 'A320');
    g.crew[fo].totalHours = 5_000;
    expect(trainCrew(g, fo, 'command', 'A320').ok).toBe(true);
    advanceTo(g, g.now + 6 * HOUR);
    for (const r of crewPlans(g).filter((x) => x.kind === 'base' || x.kind === 'upgrade')) if (!planCancelQuote(g, r.id).block) expect(cancelPlan(g, r.id).ok).toBe(true);
    advanceTo(g, g.now + 4 * DAY);
    for (const c of movers) if (!c.baseMove) expect(['LIS', 'BRU']).toContain(c.base);
    expect(g.crew[fo].role).toBe('FO');
    const back = deserialize(serialize(g));
    expect(back.crew[fo].role).toBe('FO');
  }, 120_000);
});

describe('Crew › Plans: a check day', () => {
  it('a booked check day moves to the next free day before it expires: one day booked, never dropped', () => {
    const g = deserialize(fixture('v0242-vj723'));
    const ready = () => Object.values(g.crew).filter((c) => c.chk?.bk && !c.chk.bk.retake && c.chk.bk.from > g.now && nextCheckDay(g, c) !== null);
    for (let i = 0; i < 8 && !ready().length; i++) advanceTo(g, g.now + 7 * DAY);
    const c = ready()[0];
    expect(c).toBeDefined();
    const old = { ...c.chk!.bk! };
    const row = crewPlans(g).find((r) => r.id === `check:${c.id}`)!;
    expect(row).toMatchObject({ kind: 'check', status: 'booked', start: old.from });
    const day = nextCheckDay(g, c)!;
    expect(planCancelQuote(g, row.id)).toMatchObject({ block: null, verb: 'Move day' });
    expect(cancelPlan(g, row.id).ok).toBe(true);
    expect(c.chk!.bk!.from).toBe(day);
    expect(c.chk!.bk!.from).toBeGreaterThan(old.from);
    expect(c.chk!.bk!.to).toBeLessThanOrEqual(c.chk![old.k]!);
    const rc = (c.blocks ?? []).filter((b) => b.rc);
    expect(rc).toHaveLength(1);
    expect(rc[0]).toMatchObject({ from: day, to: c.chk!.bk!.to });
  }, 120_000);
});
