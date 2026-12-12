// Cadet academy (crew/cadets.ts): stages charged through the ledger one at a time, cadets kept out of g.crew until
// they join as first officers on the junior pay step with a 5-year bond, dropouts drawn from the game RNG
// (deterministic), the bond repaid on a resignation, and old saves without cadets.

import { describe, expect, it } from 'vitest';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { advanceTo } from '../sim';
import { deserialize, serialize } from '../save';
import { everyTypeOnAoc, fixtureGame } from './fixtures';
import { CADET, cadetBlock, cadetCost, cadetQuote, cadetsTraining, dailyCadets, enrolCadets } from './cadets';
import { crewPay, entryPay, payFor } from './generate';
import { resignChance, resignNow } from './morale';
import { staffing } from './hr';

const rich = (seed = 5): GameState => {
  const g = everyTypeOnAoc(fixtureGame(seed));
  g.company.cash = 20_000_000;
  return g;
};
const training = (g: GameState) => g.finance.current.lines.training ?? 0;
const idsOf = (r: ReturnType<typeof enrolCadets>): string[] => (r.ok ? r.data!.ids : []);

/** Steps the cadets' day by day (dailyCadets alone, the clock moved by hand) to `t`. */
function stepTo(g: GameState, t: number): void {
  while (g.now < t) {
    g.now = Math.min(t, g.now + DAY);
    dailyCadets(g);
  }
}

describe('cadet academy', () => {
  it('the programme: four stages, about 17 months and 90k a cadet', () => {
    expect(CADET.stages.map((s) => s.kind)).toEqual(['selection', 'theory', 'flying', 'type']);
    expect(cadetCost()).toBe(90_000);
    const days = CADET.stages.reduce((s, x) => s + x.days, 0);
    expect(days / 30.44).toBeGreaterThan(16);
    expect(days / 30.44).toBeLessThan(19);
    const g = rich();
    const q = cadetQuote(g, 4);
    expect(q.total).toBe(360_000);
    expect(q.now).toBe(16_000);
    expect(q.stages[0].from).toBeGreaterThan(g.now);
    expect(q.joinAt).toBe(q.stages[3].to);
    expect(q.expected).toBeLessThan(4);
    expect(q.expected).toBeGreaterThan(3);
  });

  it('enrolling charges the first stage only, through the ledger; cadets are not crew', () => {
    const g = rich();
    const crew = Object.keys(g.crew).length;
    const cash = g.company.cash;
    const t0 = training(g);
    const res = enrolCadets(g, { family: 'A320', count: 3 });
    expect(res.ok).toBe(true);
    expect(g.company.cash).toBe(cash - 3 * CADET.stages[0].cost);
    expect(training(g) - t0).toBe(-3 * CADET.stages[0].cost);
    expect(Object.keys(g.crew).length).toBe(crew);
    for (const id of idsOf(res)) expect(g.crew[id]).toBeUndefined();
    expect(cadetsTraining(g)).toHaveLength(3);
    // Staffing never counts them.
    const before = JSON.stringify(staffing(rich()));
    expect(JSON.stringify(staffing(g))).toBe(before);
  });

  it('refuses a bad intake', () => {
    const g = rich();
    expect(cadetBlock(g, { family: 'A320', count: 0 })).toMatch(/between 1 and/);
    expect(cadetBlock(g, { family: 'A320', count: CADET.maxIntake + 1 })).toMatch(/between 1 and/);
    expect(cadetBlock(g, { family: 'A320', count: 2, base: 'XXX' })).toBe('Unknown base');
    g.company.cash = 1_000;
    expect(enrolCadets(g, { family: 'A320', count: 2 }).ok).toBe(false);
    // Off our AOC: no type rating for a type we have no manuals for.
    const h = fixtureGame();
    h.company.cash = 1_000_000;
    h.company.aocFamilies = ['A320'];
    expect(cadetBlock(h, { family: 'B777', count: 1 })).not.toBeNull();
  });

  it('each stage is paid as it starts, and they join as first officers with about 250 h, the junior step and a bond', () => {
    const g = rich();
    // No dropouts in this run: the course itself.
    const drops = CADET.stages.map((s) => s.drop);
    CADET.stages.forEach((s) => (s.drop = 0));
    try {
      const res = enrolCadets(g, { family: 'A320', count: 2 });
      const ids = idsOf(res);
      const k0 = g.cadets![0];
      const lastNo = g.stats.staffNo ?? 0;
      let paid = CADET.stages[0].cost * 2;
      for (let i = 0; i < 3; i++) {
        stepTo(g, k0.ends[i] - DAY);
        expect(k0.stage).toBe(i);
        const t = training(g);
        stepTo(g, k0.ends[i] + DAY);
        expect(k0.stage).toBe(i + 1);
        expect(training(g) - t).toBe(-CADET.stages[i + 1].cost * 2);
        paid += CADET.stages[i + 1].cost * 2;
        for (const id of ids) expect(g.crew[id]).toBeUndefined();
      }
      expect(paid).toBe(cadetCost() * 2);
      const t = training(g);
      stepTo(g, k0.ends[3] + DAY);
      // Joining costs nothing more.
      expect(training(g)).toBe(t);
      for (const id of ids) {
        const c = g.crew[id];
        expect(c).toBeDefined();
        expect(c.role).toBe('FO');
        expect(c.status).toBe('available');
        expect(c.ratings).toEqual(['A320']);
        expect(c.base).toBe(g.company.homeBase);
        expect(c.loc).toBe(g.company.homeBase);
        expect(c.totalHours).toBeGreaterThanOrEqual(CADET.hours[0]);
        expect(c.totalHours).toBeLessThanOrEqual(CADET.hours[1]);
        // Exits round: the junior step is a share of the entry step of the pay scale (crew/payScale.ts).
        expect(c.salary).toBe(Math.round((entryPay(g, 'FO', 'A320') * CADET.payStep) / 100) * 100);
        expect(c.salary).toBeLessThan(payFor(g, 'FO', 'A320'));
        expect(c.bondUntil! - g.now).toBeGreaterThan(5 * 365 * DAY - 2 * DAY);
        expect(c.cadet!.cost).toBe(cadetCost());
        // v0.29.1 a staff number from the day they join, after everyone signed before.
        expect(c.staffNo).toBeGreaterThan(lastNo);
        // Bonded: resignations are rarer.
        const free = { ...c, bondUntil: undefined };
        expect(resignChance(g, c)).toBeLessThan(resignChance(g, free));
      }
      expect(cadetsTraining(g)).toHaveLength(0);
      expect(g.messages.some((m) => /cadets joined as first officers/.test(m.title))).toBe(true);
      // The junior step ends: the full scale from that day (and crewPay agrees, so the pay rounds keep it).
      const c = g.crew[ids[0]];
      stepTo(g, c.cadet!.stepUntil + DAY);
      // Exits round: by then two years served, so the scale's step for that (crew/payScale.ts), not the bare scale.
      expect(c.salary).toBe(crewPay(g, { ...c, cadet: undefined }));
      expect(c.salary).toBeGreaterThanOrEqual(payFor(g, 'FO', 'A320'));
      expect(crewPay(g, c)).toBe(c.salary);
      // Records go after 60 days.
      stepTo(g, g.now + (CADET.keepDays + 1) * DAY);
      expect(g.cadets).toHaveLength(0);
    } finally {
      CADET.stages.forEach((s, i) => (s.drop = drops[i]));
    }
  });

  it('a former cadet who resigns inside the bond repays its unexpired share through the ledger', () => {
    const g = rich();
    const drops = CADET.stages.map((s) => s.drop);
    CADET.stages.forEach((s) => (s.drop = 0));
    try {
      const id = idsOf(enrolCadets(g, { family: 'A320', count: 1 }))[0];
      stepTo(g, g.cadets![0].ends[3] + DAY);
      const c = g.crew[id];
      stepTo(g, c.cadet!.joined + Math.round(365.25 * DAY));
      const cash = g.company.cash;
      const t = training(g);
      expect(resignNow(g, id)).toBe(true);
      const back = g.company.cash - cash;
      // About four fifths of 90k after one year of five.
      expect(back).toBeGreaterThan(70_000);
      expect(back).toBeLessThan(74_000);
      expect(training(g) - t).toBe(back);
      expect(g.messages[0].body).toMatch(/training bond repays/);
    } finally {
      CADET.stages.forEach((s, i) => (s.drop = drops[i]));
    }
  });

  it('dropouts come from the game RNG: the same seed gives the same cadets the same fate', () => {
    const keep = CADET.keepDays;
    CADET.keepDays = 100_000;
    const fate = (seed: number) => {
      const g = rich(seed);
      enrolCadets(g, { family: 'A320', count: 12 });
      enrolCadets(g, { family: 'A320', count: 12 });
      stepTo(g, g.cadets![0].ends[3] + DAY);
      return { list: g.cadets!.map((k) => [k.id, k.first, k.last, k.dropped?.stage ?? -1, k.joined ?? -1, k.paid]), cash: g.company.cash };
    };
    const a = fate(11);
    expect(fate(11)).toEqual(a);
    CADET.keepDays = keep;
    // 24 cadets: some left, most joined, and nobody who left paid past their stage.
    const left = a.list.filter((x) => x[3] !== -1);
    expect(left.length).toBeGreaterThan(0);
    expect(left.length).toBeLessThan(12);
    for (const x of left) {
      const stage = x[3] as number;
      expect(x[5]).toBe(CADET.stages.slice(0, stage + 1).reduce((s, y) => s + y.cost, 0));
    }
  });

  it('the day handler runs the course in a played game (the first stage ends, the second is charged)', () => {
    const g = rich();
    enrolCadets(g, { family: 'A320', count: 2 });
    const k = g.cadets![0];
    const all = () => [...g.finance.history, g.finance.current].reduce((s, st) => s + (st.lines.training ?? 0), 0);
    const t = all();
    advanceTo(g, k.ends[0] + DAY + 60, new Set());
    const alive = g.cadets!.filter((x) => !x.dropped);
    for (const x of alive) {
      expect(x.stage).toBe(1);
      expect(x.paid).toBe(CADET.stages[0].cost + CADET.stages[1].cost);
    }
    // The second stage charged through the ledger (other training may come on top in a played game).
    expect(all() - t).toBeLessThanOrEqual(-alive.length * CADET.stages[1].cost);
  });

  it('old saves (no cadets) load, and a save with cadets loads the same', () => {
    const g = rich();
    const txt = serialize(g);
    expect(txt.includes('"cadets"')).toBe(false);
    const back = deserialize(txt);
    expect(back.cadets).toBeUndefined();
    dailyCadets(back);
    expect(enrolCadets(back, { family: 'A320', count: 2 }).ok).toBe(true);
    const again = deserialize(serialize(back));
    expect(again.cadets).toEqual(back.cadets);
  });
});
