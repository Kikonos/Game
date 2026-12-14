// Exits round: the four ways out (probation, dismissal, redundancy last in first out, a voluntary package), the pay
// scale's steps (old saves never cut), and union talks with their strike path.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { DAY, monthKey, monthStart } from '../core/time';
import type { CrewMember, GameState } from '../core/types';
import { run } from '../contracts/testkit';
import { deserialize, serialize } from '../save';
import { fixture } from '../fixtures/compatKit';
import { resolveDecision } from '../ops/events';
import { addCrew, fixtureGame } from './fixtures';
import { exitOptions, letGo, offerPackage, packageChance, packageQuote } from './exits';
import { crewPay } from './generate';
import { dailyPay } from './hr';
import { stepFactor, stepIndex, yearsServed } from './payScale';
import { giveWarning } from './record';
import { crewUtilisation, makeRedundant, redundancyQuote } from './utilisation';
import { dailyUnion, ensureUnion, settleUnion, unionOptions, unionView } from './union';

const YEAR = 365 * DAY;
const opt = (g: GameState, id: string, kind: string) => exitOptions(g, id).find((o) => o.kind === kind)!;
const others = (g: GameState, c: CrewMember) => Object.values(g.crew).filter((x) => x.id !== c.id && x.role === c.role && x.status !== 'joining');

describe('probation release', () => {
  it('only in the first 6 months, a week, nothing to pay, through the notice mechanics', () => {
    const g = fixtureGame(4);
    const [a, b] = addCrew(g, { CC: 2 });
    g.crew[a].hired = g.now - 30 * DAY;
    g.crew[b].hired = g.now - 200 * DAY;
    expect(opt(g, a, 'probation').ok).toBe(true);
    expect(opt(g, b, 'probation').why).toMatch(/^Probation ended/);
    expect(letGo(g, b, 'probation').ok).toBe(false);
    const cash = g.company.cash;
    expect(letGo(g, a, 'probation').ok).toBe(true);
    expect(g.company.cash).toBe(cash);
    expect(g.crew[a].notice).toEqual({ given: g.now, leaves: g.now + 7 * DAY, kind: 'probation' });
    expect(g.stats.exits?.probation).toBe(1);
    expect(opt(g, a, 'probation').why).toBe('Already leaving');
    run(g, g.now + 9 * DAY);
    expect(g.crew[a]).toBeUndefined();
  });
});

describe('dismissal', () => {
  it('only after a final warning; a small settlement through the ledger; colleagues read the record', () => {
    const g = fixtureGame(4);
    const [id] = addCrew(g, { FO: 1 });
    const c = g.crew[id];
    expect(opt(g, id, 'dismissal').why).toBe('Needs a final warning first');
    for (let i = 0; i < 3; i++) expect(giveWarning(g, id, 'Conduct').ok).toBe(true);
    const o = opt(g, id, 'dismissal');
    expect(o.ok).toBe(true);
    expect(o.cost).toBe(Math.round(c.salary * BAL.exits.dismissal.severanceMonths));
    expect(o.noticeDays).toBe(BAL.exits.dismissal.noticeDays);
    // A new hire's record is an ordinary B: colleagues are a little worried.
    expect(o.team).toBe(BAL.exits.dismissal.moraleGood);
    const team = others(g, c);
    const m0 = team.map((x) => x.morale);
    const cash = g.company.cash;
    const risk = ensureUnion(g).risk;
    expect(letGo(g, id, 'dismissal').ok).toBe(true);
    expect(g.company.cash).toBe(cash - o.cost);
    expect(g.finance.current.lines.salaries).toBeLessThanOrEqual(-o.cost);
    expect(c.notice?.kind).toBe('dismissal');
    expect(c.notice?.paid).toBe(o.cost);
    expect(team.some((x, i) => x.morale < m0[i])).toBe(true);
    expect(ensureUnion(g).risk).toBe(risk + BAL.exits.dismissal.unionRisk);
  });

  it('a poor record (C or D) lifts the team a little', () => {
    const g = fixtureGame(4);
    const [id] = addCrew(g, { FO: 1 });
    const c = g.crew[id];
    // Many sick spells: a poor sickness record.
    c.rec = { [monthKey(g.now)]: { ss: 6, sd: 20, l: 20, ot: 10, ds: 6 } };
    for (let i = 0; i < 3; i++) giveWarning(g, id, 'Sick days');
    expect(opt(g, id, 'dismissal').team).toBe(BAL.exits.dismissal.moralePoor);
  });
});

describe('redundancy: last in, first out', () => {
  it('the newest hires of the group go first; severance by years served; the unions take note', () => {
    const g = fixtureGame();
    addCrew(g, { FO: 8 });
    const fos = Object.values(g.crew).filter((c) => c.role === 'FO').sort((a, b) => (a.id < b.id ? -1 : 1));
    fos.forEach((c, i) => (c.hired = g.now - (i + 1) * 200 * DAY));
    const u = crewUtilisation(g);
    const s = u.surplus.find((x) => x.role === 'FO')!;
    expect(s.n).toBeGreaterThan(0);
    const q = redundancyQuote(g, 'A320', 'FO', s.n);
    const newest = [...fos].filter((c) => u.people.find((p) => p.id === c.id && !p.away)).sort((a, b) => b.hired - a.hired).slice(0, s.n).map((c) => c.id);
    expect(q.ids).toEqual(newest);
    const months = (c: CrewMember) => Math.max(1, ((14 / 30) * (g.now - c.hired)) / YEAR);
    expect(q.severance).toBe(Math.round(q.ids.reduce((t, id) => t + g.crew[id].salary * months(g.crew[id]), 0)));
    // The person card agrees: the first in line can go, the oldest hire cannot.
    expect(opt(g, q.ids[0], 'redundancy').ok).toBe(true);
    expect(opt(g, fos[fos.length - 1].id, 'redundancy').ok).toBe(false);
    const cash = g.company.cash;
    const risk = ensureUnion(g).risk;
    expect(makeRedundant(g, 'A320', 'FO', s.n).ok).toBe(true);
    expect(g.company.cash).toBe(cash - q.severance);
    expect(ensureUnion(g).risk).toBe(risk + BAL.exits.redundancy.unionRisk);
    for (const id of q.ids) expect(g.crew[id].notice?.kind).toBe('redundancy');
  });
});

describe('voluntary package', () => {
  it('deterministic acceptance from morale, tenure and size; paid through the ledger; no morale cost', () => {
    const g = fixtureGame(7);
    addCrew(g, { CC: 12 });
    const ccs = Object.values(g.crew).filter((c) => c.role === 'CC');
    ccs.forEach((c, i) => {
      c.hired = g.now - (i % 6) * YEAR - 30 * DAY;
      c.morale = 40 + (i % 5) * 8;
    });
    const a = packageQuote(g, 'A320', 'CC', 'fair', 50);
    expect(packageQuote(g, 'A320', 'CC', 'fair', 50)).toEqual(a);
    expect(packageQuote(deserialize(serialize(g)), 'A320', 'CC', 'fair', 50)).toEqual(a);
    expect(packageQuote(g, 'A320', 'CC', 'big', 50).expected).toBeGreaterThan(packageQuote(g, 'A320', 'CC', 'small', 50).expected);
    // Lower morale and more years served make a yes likelier.
    const c = ccs[0];
    const p0 = packageChance(g, c, 'fair');
    c.morale -= 20;
    expect(packageChance(g, c, 'fair')).toBeGreaterThan(p0);
    c.morale += 20;
    c.hired -= 3 * YEAR;
    expect(packageChance(g, c, 'fair')).toBeGreaterThan(p0);
    c.hired += 3 * YEAR;
    const q = packageQuote(g, 'A320', 'CC', 'big', 3);
    expect(q.ids.length).toBeGreaterThan(0);
    expect(q.ids.length).toBeLessThanOrEqual(3);
    const months = (x: CrewMember) => ((14 / 30) * (g.now - x.hired)) / (365.25 * DAY) + 6;
    expect(q.cost).toBe(Math.round(q.ids.reduce((t, id) => t + g.crew[id].salary * months(g.crew[id]), 0)));
    const stay = ccs.filter((x) => !q.ids.includes(x.id));
    const m0 = stay.map((x) => x.morale);
    const cash = g.company.cash;
    expect(offerPackage(g, 'A320', 'CC', 'big', 3).ok).toBe(true);
    expect(g.company.cash).toBe(cash - q.cost);
    for (const id of q.ids) expect(g.crew[id].notice?.kind).toBe('package');
    expect(stay.map((x) => x.morale)).toEqual(m0);
  });
});

describe('pay scale steps', () => {
  it('pilot steps rise with years served; a new hire starts on the entry step; cabin crew on one flat rate', () => {
    expect(stepIndex(0.5)).toBe(0);
    expect(stepIndex(1)).toBe(1);
    expect(stepIndex(4)).toBe(3);
    expect(stepIndex(30)).toBe(BAL.payScale.years.length - 1);
    for (let y = 1; y < 15; y++) expect(stepFactor('CPT', y)).toBeGreaterThanOrEqual(stepFactor('CPT', y - 1));
    // Courses round: cabin crew and pursers have no steps.
    for (let y = 0; y < 15; y++) for (const r of ['CC', 'PUR'] as const) expect(stepFactor(r, y)).toBe(1);
    const g = fixtureGame(2);
    const [cc] = addCrew(g, { CC: 1 });
    expect(g.crew[cc].salary).toBe(BAL.salary.CC[0]);
  });

  it('roughly cost-neutral for a pilot crew spread over its first three years', () => {
    let s = 0;
    const n = 300;
    for (let i = 0; i < n; i++) s += stepFactor('FO', (i / n) * 3.2 + 0.15);
    expect(Math.abs(s / n - 1)).toBeLessThan(0.02);
  });

  it('old saves move to their step and never lose pay; passing a step at a month start lifts the pay', () => {
    const g0 = fixtureGame(3);
    const file = JSON.parse(serialize(g0)) as { state: GameState };
    const ids = Object.keys(file.state.crew).sort();
    ids.forEach((id, i) => {
      const c = file.state.crew[id];
      c.hired = file.state.now - (i % 8) * YEAR - 10 * DAY;
      c.salary = BAL.salary[c.role][0];
    });
    delete file.state.stats.payScaleOnLoad;
    const before = Object.fromEntries(ids.map((id) => [id, file.state.crew[id].salary]));
    const g = deserialize(JSON.stringify(file));
    expect(g.stats.payScaleOnLoad).toBe(true);
    let up = 0;
    let kept = 0;
    for (const id of ids) {
      const c = g.crew[id];
      expect(c.salary).toBeGreaterThanOrEqual(before[id]);
      if (c.salary > before[id]) up++;
      if (c.payKeep) kept++;
    }
    expect(up).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
    // The first days of the next month: nobody is cut, someone with kept pay stays on it.
    const k = monthKey(g.now);
    g.now = monthStart(k + 1) + 60;
    g.finance.current.month = k + 1;
    dailyPay(g);
    for (const id of ids) expect(g.crew[id].salary).toBeGreaterThanOrEqual(before[id]);
    // Someone in their second year passes two years: up a step at the next month start.
    // (A pilot: cabin crew have one flat rate since the courses round.)
    const c = Object.values(g.crew).find((x) => (x.role === 'CPT' || x.role === 'FO') && stepIndex(yearsServed(g.now, x.hired)) === 1 && !x.payKeep && x.status !== 'joining')!;
    const pay = c.salary;
    c.hired = g.now - 2 * YEAR - DAY;
    g.now = monthStart(k + 2) + 60;
    g.finance.current.month = k + 2;
    dailyPay(g);
    expect(c.salary).toBeGreaterThan(pay);
    expect(c.salary).toBe(crewPay(g, c));
    expect(g.messages.some((m) => / moved up a pay step$/.test(m.title))).toBe(true);
  });
});

describe('union talks', () => {
  it('first talks 6 to 12 months on, decided by the seed; a rise is paid on the scales from next month', () => {
    const g = fixtureGame(5);
    const u = ensureUnion(g);
    expect(u.next - g.now).toBeGreaterThanOrEqual(6 * 30 * DAY);
    expect(u.next - g.now).toBeLessThanOrEqual(12 * 31 * DAY);
    expect(ensureUnion(fixtureGame(5)).next).toBe(u.next);
    u.next = g.now;
    dailyUnion(g);
    const d = g.decisions.find((x) => x.kind === 'unionTalks')!;
    expect(d.options.map((o) => o.id)).toEqual(['rise', 'trade', 'refuse']);
    expect(d.defaultOption).toBe('rise');
    const o = unionOptions(g)[0];
    expect(o.cost).toBeGreaterThan(0);
    const c = Object.values(g.crew).find((x) => x.status !== 'joining' && !x.payKeep)!;
    const pay = crewPay(g, c);
    expect(resolveDecision(g, d.id, 'rise').ok).toBe(true);
    expect(u.rise).toBeCloseTo(1 + o.pct / 100, 6);
    expect(u.round).toBe(1);
    expect(u.next - g.now).toBeGreaterThan(23 * 30 * DAY);
    expect(crewPay(g, c)).toBeGreaterThan(pay);
    const k = monthKey(g.now);
    g.now = monthStart(k + 1) + 60;
    g.finance.current.month = k + 1;
    dailyPay(g);
    expect(c.salary).toBe(crewPay(g, c));
    expect(u.paid).toBe(u.rise);
    expect(g.messages.some((m) => /^Pay rise of/.test(m.title))).toBe(true);
  });

  it('a refusal raises the risk, a ballot gives notice, the strike takes cabin crew off and settling calls it off', () => {
    const g = fixtureGame(5);
    run(g, g.now + 2 * DAY);
    const u = ensureUnion(g);
    u.next = g.now;
    dailyUnion(g);
    const d = g.decisions.find((x) => x.kind === 'unionTalks')!;
    const risk = u.risk;
    expect(resolveDecision(g, d.id, 'refuse').ok).toBe(true);
    expect(u.risk).toBe(risk + BAL.union.refuseRisk);
    expect(u.ballot).toBeDefined();
    expect(unionView(g).phase).toBe('ballot');
    // A sure ballot.
    u.risk = 100;
    g.now = u.ballot!;
    dailyUnion(g);
    expect(u.strike).toBeDefined();
    const s = u.strike!;
    expect(s.from - g.now).toBeGreaterThanOrEqual(BAL.union.noticeDays * DAY);
    expect(s.to - s.from).toBe(BAL.union.strikeDays * DAY);
    expect(s.crewIds.length).toBeGreaterThan(0);
    for (const id of s.crewIds) expect(g.crew[id].blocks?.some((b) => b.strike && b.from === s.from)).toBe(true);
    expect(g.messages.some((m) => /^Cabin crew strike on/.test(m.title))).toBe(true);
    expect(g.decisions.some((x) => x.kind === 'unionStrike')).toBe(true);
    expect(unionView(g).phase).toBe('strikeCalled');
    // Settle: the rise signed, the strike called off, nobody blocked.
    expect(settleUnion(g).ok).toBe(true);
    expect(u.strike).toBeUndefined();
    expect(u.round).toBe(1);
    for (const id of s.crewIds) expect(g.crew[id].blocks?.some((b) => b.strike && b.to > g.now) ?? false).toBe(false);
    expect(g.decisions.some((x) => x.kind === 'unionStrike')).toBe(false);
    expect(settleUnion(g).ok).toBe(false);
  });

  it('a strike that goes ahead ends on its day; the game plays on identically after a reload', () => {
    const g = fixtureGame(5);
    run(g, g.now + 2 * DAY);
    const u = ensureUnion(g);
    u.next = g.now;
    dailyUnion(g);
    resolveDecision(g, g.decisions.find((x) => x.kind === 'unionTalks')!.id, 'refuse');
    u.risk = 100;
    run(g, u.ballot! + DAY);
    expect(u.strike).toBeDefined();
    const to = u.strike!.to;
    const h = deserialize(serialize(g));
    run(g, to + 2 * DAY);
    run(h, to + 2 * DAY);
    expect(g.union?.strike).toBeUndefined();
    expect(g.union?.log?.some((x) => x.what === 'strike')).toBe(true);
    expect(JSON.stringify(h.union)).toBe(JSON.stringify(g.union));
    expect(h.company.cash).toBe(g.company.cash);
  });
});

describe('older saves', () => {
  it('a real older save (v0.8 fixture) loads: steps applied, nobody cut, union made on the first day', () => {
    const raw = JSON.parse(fixture('v08')) as { state: GameState };
    const before = Object.fromEntries(Object.values(raw.state.crew).map((c) => [c.id, c.salary]));
    const g = deserialize(fixture('v08'));
    expect(g.stats.payScaleOnLoad).toBe(true);
    for (const c of Object.values(g.crew)) expect(c.salary).toBeGreaterThanOrEqual(before[c.id]);
    expect(g.union).toBeUndefined();
    run(g, g.now + 2 * DAY);
    expect(g.union).toBeDefined();
    expect(g.union!.next - g.now).toBeGreaterThan(5 * 30 * DAY);
  });
});
