// Courses round (the player: "Also remove pay scales for cabin crew. In most airlines, it's fixed, especially ACMI. The
// only pay difference is between CC and purser."). Cabin crew and pursers are on one flat rate each, raised by union
// deals; pilots keep their steps. An older save's cabin crew paid above the rate keep their pay (payKeep) until the rate
// passes it; nobody's pay goes down. New hires and new pursers get the flat rate.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { DAY, monthKey, monthStart } from '../core/time';
import type { GameState, SimEvent } from '../core/types';
import { deserialize, serialize } from '../save';
import { addCrew, fixtureGame } from './fixtures';
import { crewPay, entryPay, scaleBase } from './generate';
import { dailyPay, onTrainingDone, trainCrew } from './hr';
import { payScaleTable, scaleSteps } from './payScale';
import { ensureUnion } from './union';

const YEAR = 365.25 * DAY;
const r10 = (v: number) => Math.round(v / 10) * 10;

describe('cabin crew on one flat rate', () => {
  it('the same pay at any years served; only cabin crew against purser differs; pilots keep their steps', () => {
    const g = fixtureGame(3);
    const ratings = ['A320' as const];
    for (const y of [0, 1, 3, 8, 20]) {
      expect(crewPay(g, { role: 'CC', ratings, hired: g.now - y * YEAR })).toBe(BAL.salary.CC[0]);
      expect(crewPay(g, { role: 'PUR', ratings, hired: g.now - y * YEAR })).toBe(BAL.salary.PUR[0]);
    }
    expect(crewPay(g, { role: 'FO', ratings, hired: g.now - 10 * YEAR })).toBeGreaterThan(crewPay(g, { role: 'FO', ratings, hired: g.now }));
    expect(entryPay(g, 'CC', 'A330/340')).toBe(BAL.salary.CC[0]);
    expect(scaleSteps(g, 'CC', BAL.salary.CC[0])).toEqual([{ years: 0, pay: BAL.salary.CC[0] }]);
    expect(scaleSteps(g, 'CPT', BAL.salary.CPT[0]).length).toBe(BAL.payScale.years.length);
    const rows = payScaleTable(g, (c) => scaleBase(g, c));
    for (const r of rows) {
      expect(r.flat).toBe(r.role === 'CC' || r.role === 'PUR');
      expect(r.steps.length).toBe(r.flat ? 1 : BAL.payScale.years.length);
    }
  });

  it('union deals raise the flat rates', () => {
    const g = fixtureGame(3);
    ensureUnion(g).rise = 1.03;
    expect(crewPay(g, { role: 'CC', ratings: ['A320'], hired: g.now - 5 * YEAR })).toBe(r10(BAL.salary.CC[0] * 1.03));
    expect(crewPay(g, { role: 'PUR', ratings: ['A320'] })).toBe(r10(BAL.salary.PUR[0] * 1.03));
  });

  it('a new purser gets the purser rate', () => {
    const g = fixtureGame(3);
    g.company.cash = 10_000_000;
    const [id] = addCrew(g, { CC: 1 });
    const c = g.crew[id];
    c.totalHours = 2_000;
    expect(trainCrew(g, id, 'sccm', 'A320').ok).toBe(true);
    const item = g.training.find((t) => t.crewId === id)!;
    g.now = item.end;
    onTrainingDone(g, { t: item.end, type: 'training.done', id: item.id } as SimEvent);
    expect(c.role).toBe('PUR');
    expect(c.salary).toBe(BAL.salary.PUR[0]);
  });

  it('an older save: nobody is cut, pay above the rate is kept until a deal passes it, pay below rises to it', () => {
    const g0 = fixtureGame(3);
    const file = JSON.parse(serialize(g0)) as { state: GameState };
    const cabin = Object.keys(file.state.crew).filter((id) => file.state.crew[id].role === 'CC').sort();
    const [hi, lo] = cabin;
    // Paid on the old steps: a 12-year cabin crew member at 1.2 and a new one at 0.95.
    file.state.crew[hi].salary = r10(BAL.salary.CC[0] * 1.2);
    file.state.crew[lo].salary = r10(BAL.salary.CC[0] * 0.95);
    delete file.state.crew[hi].payKeep;
    delete file.state.stats.cabinFlatOnLoad;
    const g = deserialize(JSON.stringify(file));
    expect(g.stats.cabinFlatOnLoad).toBe(true);
    expect(g.crew[hi].payKeep).toMatchObject({ pay: r10(BAL.salary.CC[0] * 1.2), role: 'CC' });
    expect(g.crew[hi].salary).toBe(r10(BAL.salary.CC[0] * 1.2));
    expect(g.crew[lo].salary).toBe(BAL.salary.CC[0]);
    expect(g.messages.some((m) => m.title === 'Cabin crew on one flat rate')).toBe(true);
    // Loading again changes nothing.
    const again = deserialize(serialize(g));
    expect(again.crew[hi].salary).toBe(g.crew[hi].salary);
    // A month start: still kept.
    const k = monthKey(g.now);
    g.now = monthStart(k + 1) + 60;
    g.finance.current.month = k + 1;
    dailyPay(g);
    expect(g.crew[hi].salary).toBe(r10(BAL.salary.CC[0] * 1.2));
    // A deal that lifts the rate past it: the rate, and nothing kept.
    ensureUnion(g).rise = 1.25;
    g.now = monthStart(k + 2) + 60;
    g.finance.current.month = k + 2;
    dailyPay(g);
    expect(g.crew[hi].payKeep).toBeUndefined();
    expect(g.crew[hi].salary).toBe(r10(BAL.salary.CC[0] * 1.25));
  });
});
