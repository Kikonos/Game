// Careers round: seniority, the upgrade proposal (most senior eligible first, skipping costs career morale), the
// phased command course with a pass chance (a fail goes back to FO with a retry date), career pressure (bounded), and
// older saves.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { next } from '../core/rng';
import { DAY, dayStart, monthKey } from '../core/time';
import type { CrewMember, GameState, SimEvent, TrainingItem } from '../core/types';
import { deserialize } from '../save';
import { fixture } from '../fixtures/compatKit';
import { addCrew, everyTypeOnAoc, fixtureGame as fixtureGame0 } from './fixtures';
import {
  bookUpgrades, careerLadder, careerPull, careerWait, onUpgradeCheck, passChance, seniorityList, seniorityOf, upgradeCheck, upgradePhases, upgradeProposal,
} from './career';
import { onTrainingDone, trainCrew } from './hr';
import { dailyMorale } from './morale';

const fixtureGame = (seed?: number) => everyTypeOnAoc(fixtureGame0(seed));
const MONTH = 30.44 * DAY;

/** Five fresh B737 first officers with command hours, hired a day apart (the first most senior). */
function ladder(g: GameState, n = 5): CrewMember[] {
  const ids = addCrew(g, { FO: n }, 'B737');
  return ids.map((id, i) => {
    const c = g.crew[id];
    c.hired = g.now - (n - i) * DAY;
    c.totalHours = 5_000;
    return c;
  });
}

/** An RNG state whose next draw is at least `p` (so a chance(p) roll fails). */
function failingRng(p: number): number {
  for (let r = 1; ; r++) if (next({ rng: r }) >= p) return r;
}

describe('seniority', () => {
  it('by hire date within each group, ties by id; pilots and cabin apart', () => {
    const g = fixtureGame(3);
    const fos = ladder(g, 4);
    const cc = addCrew(g, { CC: 2 }, 'B737').map((id) => g.crew[id]);
    cc[0].hired = Math.min(...Object.values(g.crew).map((x) => x.hired)) - DAY;
    const pilots = seniorityList(g, 'pilot');
    expect(fos.map((c) => pilots.indexOf(c.id))).toEqual([...fos.map((c) => pilots.indexOf(c.id))].sort((a, b) => a - b));
    // The same hire date: by id (shorter ids, made earlier, first).
    const same = Object.values(g.crew).filter((c) => c.role === 'CPT' || c.role === 'FO').filter((c) => c.hired === g.started);
    const order = pilots.filter((id) => same.some((c) => c.id === id));
    expect(order).toEqual([...order].sort((a, b) => a.length - b.length || (a < b ? -1 : 1)));
    // Cabin crew have their own list; an earlier cabin hire does not move a pilot.
    expect(seniorityList(g, 'cabin')[0]).toBe(cc[0].id);
    expect(pilots).not.toContain(cc[0].id);
    expect(seniorityOf(g, cc[0].id)).toEqual({ n: 1, of: seniorityList(g, 'cabin').length });
  });
});

describe('the upgrade proposal', () => {
  it('proposes the most senior eligible; hours, grade D, a final warning, a retry date and a bond rule people out', () => {
    const g = fixtureGame(3);
    const [a, b, c, d, e] = ladder(g);
    b.totalHours = 3_500;
    c.warn = { level: 3, at: g.now, why: 'Conduct' };
    d.upgradeRetry = g.now + 30 * DAY;
    e.bondUntil = g.now + 300 * DAY;
    expect(upgradeCheck(g, b).key).toBe('hours');
    expect(upgradeCheck(g, c).key).toBe('warning');
    expect(upgradeCheck(g, d).key).toBe('retry');
    expect(upgradeCheck(g, e).key).toBe('bond');
    const p = upgradeProposal(g, { group: 'pilot', family: 'B737', n: 1 });
    const mine = new Set([a, b, c, d, e].map((x) => x.id));
    expect(p.candidates.filter((x) => mine.has(x.id)).map((x) => x.id)).toEqual([a.id]);
    // A grade D record (late on every leg, often sick): out too.
    a.rec = { [monthKey(g.now)]: { l: 20, ot: 0, ss: 3, sd: 50 } };
    expect(upgradeCheck(g, a).key).toBe('grade');
    expect(upgradeProposal(g, { group: 'pilot', family: 'B737', n: 1 }).candidates.some((x) => x.id === a.id)).toBe(false);
  });

  it('skipping a more senior eligible person costs them career morale and one Inbox note', () => {
    const g = fixtureGame(3);
    g.company.cash = 10_000_000;
    const [a, b, c] = ladder(g, 3);
    const p0 = upgradeProposal(g, { group: 'pilot', family: 'B737', n: 1 });
    expect(p0.chosen.length).toBe(1);
    const first = p0.candidates[0].id;
    // The player picks the most junior of ours instead: everyone eligible more senior than them is skipped.
    const p = upgradeProposal(g, { group: 'pilot', family: 'B737', n: 1, picks: [c.id] });
    expect(p.chosen).toEqual([c.id]);
    expect(p.skipped).toContain(a.id);
    expect(p.skipped).toContain(b.id);
    expect(p.skipped).toContain(first);
    expect(p.skipped).not.toContain(c.id);
    // The vacancy chain: one more captain after, one first officer fewer during and after.
    expect(p.upper.after).toBe(p.upper.now + 1);
    expect(p.lower.after).toBe(p.lower.now - 1);
    expect(p.outside.n).toBe(1);
    expect(p.cost).toBe(BAL.commandUpgrade.cost);
    const before = { m: a.morale, msgs: g.messages.length, cash: g.company.cash };
    const r = bookUpgrades(g, { group: 'pilot', family: 'B737', n: 1, picks: [c.id] });
    expect(r.ok).toBe(true);
    expect(a.morale).toBeCloseTo(before.m + BAL.career.skipShock, 5);
    expect(a.moraleWhy?.career).toBeCloseTo(BAL.career.skipShock, 5);
    expect(g.messages.filter((m) => /skipped/.test(m.title)).length).toBe(1);
    expect(g.company.cash).toBe(before.cash - BAL.commandUpgrade.cost);
    expect(g.training.find((t) => t.crewId === c.id)?.check).toBe(true);
    expect(g.stats.upgradedAt?.B737).toBe(g.now);
  });

  it('booking by seniority skips nobody', () => {
    const g = fixtureGame(3);
    g.company.cash = 10_000_000;
    ladder(g, 3);
    const p = upgradeProposal(g, { group: 'pilot', family: 'B737', n: 2 });
    expect(p.skipped).toEqual([]);
    const r = bookUpgrades(g, { group: 'pilot', family: 'B737', n: 2 });
    expect(r.ok && r.data?.skipped).toBe(0);
  });

  it('cabin crew: the purser course from BAL.career.purserMinHours, always passes', () => {
    const g = fixtureGame(3);
    const [x, y] = addCrew(g, { CC: 2 }, 'B737').map((id) => g.crew[id]);
    x.totalHours = BAL.career.purserMinHours;
    y.totalHours = BAL.career.purserMinHours - 1;
    expect(upgradeCheck(g, x).ok).toBe(true);
    expect(upgradeCheck(g, y).key).toBe('hours');
    const p = upgradeProposal(g, { group: 'cabin', family: 'B737', n: 1, picks: [x.id] });
    expect(p.to).toBe('PUR');
    expect(p.pass).toBe(1);
  });
});

describe('the command course', () => {
  it('pass chance: about 70 % at C, 95 % at A, held within bounds, rising with the score', () => {
    expect(passChance(BAL.records.grades.C)).toBeCloseTo(0.7, 5);
    expect(passChance(BAL.records.grades.A)).toBeCloseTo(0.95, 5);
    expect(passChance(0)).toBe(BAL.career.pass.min);
    expect(passChance(100)).toBe(BAL.career.pass.max);
    for (let s = 0; s < 100; s++) expect(passChance(s + 1)).toBeGreaterThanOrEqual(passChance(s));
  });

  it('four phases inside the 42 days', () => {
    const t0 = 100 * DAY;
    const ph = upgradePhases(t0);
    expect(ph.map((p) => p.key)).toEqual(['ground', 'sim', 'line', 'check']);
    expect(ph[0].from).toBe(t0);
    expect(ph[3].to).toBe(dayStart(t0) + BAL.commandUpgrade.days * DAY);
    for (let i = 1; i < ph.length; i++) expect(ph[i].from).toBe(ph[i - 1].to);
    expect(BAL.career.phases.reduce((s, p) => s + p[2], 0)).toBe(BAL.commandUpgrade.days);
  });

  it('a fail goes back to FO with a note and a retry date; deterministic', () => {
    const play = () => {
      const g = fixtureGame(3);
      g.company.cash = 10_000_000;
      const [a] = ladder(g, 1);
      expect(trainCrew(g, a.id, 'command', 'B737').ok).toBe(true);
      const item = g.training.find((t) => t.crewId === a.id)!;
      g.now = item.end;
      g.rng = failingRng(BAL.career.pass.max);
      const m0 = a.morale;
      onTrainingDone(g, { t: g.now, seq: 0, type: 'training.done', id: item.id } as unknown as SimEvent);
      return { g, a, m0 };
    };
    const { g, a, m0 } = play();
    expect(a.role).toBe('FO');
    expect(a.status).not.toBe('training');
    expect(a.blocks?.some((b) => b.why === 'training') ?? false).toBe(false);
    expect(a.upgradeRetry).toBe(g.now + Math.round(BAL.career.retryMonths * MONTH));
    expect(a.morale).toBeCloseTo(m0 + BAL.career.failMorale, 5);
    expect(g.messages.some((m) => /did not pass the command check/.test(m.title))).toBe(true);
    expect(upgradeCheck(g, a).key).toBe('retry');
    // After the retry date they are eligible again.
    g.now = a.upgradeRetry! + 1;
    expect(upgradeCheck(g, a).ok).toBe(true);
    // The same game twice: the same draw.
    expect(play().a.upgradeRetry).toBe(a.upgradeRetry);
  });

  it('a pass makes a captain', () => {
    const g = fixtureGame(3);
    g.company.cash = 10_000_000;
    const [a] = ladder(g, 1);
    trainCrew(g, a.id, 'command', 'B737');
    const item = g.training.find((t) => t.crewId === a.id)!;
    g.now = item.end;
    // The first state whose draw is below the floor: always a pass.
    let r = 1;
    while (next({ rng: r }) >= BAL.career.pass.min) r++;
    g.rng = r;
    expect(onUpgradeCheck(g, item, a)).toBe(true);
  });
});

describe('career pressure', () => {
  it('nothing in the grace year; then a small daily pull, capped, stronger after an outside captain hire', () => {
    const g = fixtureGame(3);
    const [a] = ladder(g, 1);
    a.hired = g.now - 6 * MONTH;
    a.totalHours = BAL.commandUpgrade.minHours + 2_000;
    expect(careerPull(g, a)).toEqual({ drift: 0, resignX: 1 });
    a.hired = g.now - 20 * MONTH;
    const w = careerWait(g, a)!;
    expect(w.months).toBeGreaterThan(19);
    const p1 = careerPull(g, a);
    expect(p1.drift).toBeLessThan(0);
    expect(p1.resignX).toBeGreaterThan(1);
    // Years later: capped.
    a.hired = g.now - 20 * 12 * MONTH;
    a.totalHours = 30_000;
    const p2 = careerPull(g, a);
    expect(p2.drift).toBe(BAL.career.wait.max);
    expect(p2.resignX).toBe(1 + BAL.career.wait.resignMax);
    (g.stats.cptOutsideAt ??= {}).B737 = g.now - DAY;
    expect(careerPull(g, a).drift).toBeCloseTo(BAL.career.wait.max * BAL.career.wait.outsideX, 5);
    // An upgrade booked in their family resets the clock; a captain or a junior FO feels nothing.
    (g.stats.upgradedAt ??= {}).B737 = g.now - DAY;
    expect(careerPull(g, a).drift).toBe(0);
    a.role = 'CPT';
    expect(careerPull(g, a)).toEqual({ drift: 0, resignX: 1 });
  });

  it('a long wait moves morale only a few points at rest', () => {
    const g = fixtureGame(3);
    const [a, b] = ladder(g, 2);
    a.hired = g.now - 10 * 12 * MONTH;
    a.totalHours = 30_000;
    (g.stats.cptOutsideAt ??= {}).B737 = g.now;
    b.totalHours = 2_000;
    a.morale = b.morale = 65;
    for (let i = 0; i < 150; i++) {
      g.now += DAY;
      dailyMorale(g);
    }
    if (a.notice || b.notice) return;
    const gap = b.morale - a.morale;
    expect(gap).toBeGreaterThan(1);
    expect(gap).toBeLessThanOrEqual((-BAL.career.wait.max * BAL.career.wait.outsideX) / BAL.morale.revert + 0.5);
    expect(a.moraleWhy?.career ?? 0).toBeLessThan(-0.5);
  });
});

describe('older saves', () => {
  it('a real older save loads; the ladder, proposals and the career pull work on it', () => {
    const g = deserialize(fixture('v08'));
    const fam = Object.values(g.crew).find((c) => c.role === 'FO')?.ratings[0];
    expect(fam).toBeDefined();
    const rows = careerLadder(g, 'pilot', fam!);
    expect(rows.length).toBeGreaterThan(0);
    for (const c of Object.values(g.crew)) {
      const p = careerPull(g, c);
      expect(Number.isFinite(p.drift) && Number.isFinite(p.resignX)).toBe(true);
      expect(c.upgradeRetry).toBeUndefined();
    }
    const p = upgradeProposal(g, { group: 'pilot', family: fam!, n: 2 });
    expect(Number.isFinite(p.cost)).toBe(true);
  });

  it('a command course booked before this round (no check) always passes', () => {
    const g = fixtureGame(3);
    const [a] = ladder(g, 1);
    const item: TrainingItem = { id: 'told', crewId: a.id, kind: 'command', family: 'B737', start: g.now, end: g.now + 42 * DAY, cost: 0 };
    g.training.push(item);
    a.status = 'training';
    g.now = item.end;
    g.rng = failingRng(BAL.career.pass.max);
    onTrainingDone(g, { t: g.now, seq: 0, type: 'training.done', id: item.id } as unknown as SimEvent);
    expect(a.role).toBe('CPT');
  });
});
