// Records round: the crew record and grade, crew of the month (a bonus through the ledger, the choice closing), warnings
// (a clean year clears them) and older saves without any of the new fields.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { DAY, monthKey, monthStart } from '../core/time';
import type { CrewMember, CrewRecMonth, GameState } from '../core/types';
import { run } from '../contracts/testkit';
import { demoFlights } from '../dev';
import { deserialize, serialize } from '../save';
import { fixture } from '../fixtures/compatKit';
import { addCrew, fixtureGame } from './fixtures';
import { closeRecordMonth, giveWarning, gradeOf, noteCheckFail, recordOf, recordsOnLoad, warningOf } from './record';
import { AWARD_REF, awardOpen, crewOfMonth, nominees, pickCrewOfMonth } from './crewMonth';
import { lateChange } from './morale';

const crew = (g: GameState) => Object.values(g.crew).sort((a, b) => (a.id < b.id ? -1 : 1));
const setMonth = (c: CrewMember, mk: number, m: CrewRecMonth) => ((c.rec ??= {})[mk] = m);

describe('crew record and grade', () => {
  it('an empty record is an ordinary B', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    const r = recordOf(g, c.id);
    expect(r.legs).toBe(0);
    expect(r.onTimeShare).toBeNull();
    expect(r.checkFails).toBe(0);
    expect(r.grade).toBe('B');
    expect(r.score).toBeGreaterThanOrEqual(70);
    expect(r.score).toBeLessThan(85);
    // An unknown id reads the same (other features may ask about crew who left).
    expect(recordOf(g, 'nobody').grade).toBe('B');
  });

  it('grades follow the cut-offs', () => {
    expect(gradeOf(100)).toBe('A');
    expect(gradeOf(85)).toBe('A');
    expect(gradeOf(84)).toBe('B');
    expect(gradeOf(70)).toBe('B');
    expect(gradeOf(55)).toBe('C');
    expect(gradeOf(54)).toBe('D');
  });

  it('a punctual, healthy crew member with good service and late changes taken is an A; a poor record a D', () => {
    const g = fixtureGame(3);
    const [a, b] = crew(g);
    const mk = monthKey(g.now);
    a.discretion = 0;
    b.discretion = 0;
    for (let i = 0; i < 6; i++) setMonth(a, mk - i, { l: 30, ot: 29, sv: 30 * 35, sn: 30, lc: 1 });
    for (let i = 0; i < 6; i++) setMonth(b, mk - i, { l: 30, ot: 18, sv: -30 * 30, sn: 30, ds: 2 });
    setMonth(b, mk - 2, { ...b.rec![mk - 2], ss: 3, sd: 12 });
    const ra = recordOf(g, a.id);
    const rb = recordOf(g, b.id);
    expect(ra.legs).toBe(180);
    expect(ra.onTimeShare).toBeCloseTo(29 / 30, 3);
    expect(ra.grade).toBe('A');
    expect(rb.sickSpells).toBe(3);
    expect(rb.bradford).toBe(9 * 12);
    expect(rb.discretion).toBe(12);
    expect(rb.grade).toBe('D');
    expect(ra.score).toBeGreaterThan(rb.score);
    // Months outside the 12-month window do not count.
    setMonth(a, mk - 12, { l: 100, ot: 0 });
    expect(recordOf(g, a.id).legs).toBe(180);
  });

  it("this month's discretion counts live, and the month close writes it in before salaries reset it", () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    c.discretion = 2;
    expect(recordOf(g, c.id).discretion).toBe(2);
    const next = monthStart(monthKey(g.now) + 1);
    g.now = next;
    closeRecordMonth(g);
    expect(c.rec?.[monthKey(next - 1)]?.ds).toBe(2);
  });

  it('checkFails: the recurrent-checks extension point lowers the checks bar and the score', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    const before = recordOf(g, c.id);
    expect(before.parts.checks).toBe(1);
    noteCheckFail(g, c.id);
    const after = recordOf(g, c.id);
    expect(after.checkFails).toBe(1);
    expect(after.points.checks).toBe(-BAL.records.checks.fail);
    expect(after.parts.checks).toBeLessThan(before.parts.checks);
    expect(after.score).toBeLessThan(before.score);
  });

  it('nothing on file moves nothing: a thin record is not graded (New, or Not enough data)', () => {
    const g = fixtureGame(3);
    const [a, b] = crew(g);
    a.discretion = 0;
    b.discretion = 0;
    const r = recordOf(g, a.id);
    expect(r.rated).toBe(false);
    expect(r.points.onTime).toBe(0);
    expect(r.points.service).toBe(0);
    expect(r.points.discretion).toBe(0);
    // Hired years ago: not enough data, not New.
    a.hired = g.now - 400 * DAY;
    expect(recordOf(g, a.id).status).toBe('thin');
    b.hired = g.now - 10 * DAY;
    expect(recordOf(g, b.id).status).toBe('new');
    // Graded once 12 legs over 2 months are on file.
    const mk = monthKey(g.now);
    setMonth(a, mk, { l: 11, ot: 11 });
    expect(recordOf(g, a.id).rated).toBe(false);
    setMonth(a, mk - 1, { l: 1, ot: 1 });
    expect(recordOf(g, a.id).status).toBe('rated');
  });

  it('pilots have no service mark; cabin crew do', () => {
    const g = fixtureGame(3);
    const pilot = crew(g).find((c) => c.role === 'CPT' || c.role === 'FO')!;
    const cabin = crew(g).find((c) => c.role === 'CC' || c.role === 'PUR')!;
    const mk = monthKey(g.now);
    for (const c of [pilot, cabin]) setMonth(c, mk, { l: 20, ot: 18, sv: 20 * 60, sn: 20 });
    const rp = recordOf(g, pilot.id);
    const rc = recordOf(g, cabin.id);
    expect(rp.pilot).toBe(true);
    expect(rp.service).toBeNull();
    expect(rp.serviceLegs).toBe(0);
    expect(rp.points.service).toBe(0);
    expect(rc.serviceLegs).toBe(20);
    expect(rc.points.service).toBeGreaterThan(0);
  });

  it('a warning on file lowers the score, a final one most', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    const s0 = recordOf(g, c.id).score;
    giveWarning(g, c.id, 'Conduct');
    const s1 = recordOf(g, c.id).score;
    giveWarning(g, c.id, 'Conduct');
    giveWarning(g, c.id, 'Conduct');
    const s3 = recordOf(g, c.id).score;
    expect(s1).toBe(s0 - BAL.records.warnPts[0]);
    expect(s3).toBe(s0 - BAL.records.warnPts[2]);
  });

  it('records spread over the grades: an average year is a B, a punctual healthy one an A, a poor one C or D', () => {
    const g = fixtureGame(3);
    const [a, b, c] = crew(g).filter((x) => x.role === 'CC' || x.role === 'PUR');
    const mk = monthKey(g.now);
    for (const x of [a, b, c]) x.discretion = 0;
    for (let i = 0; i < 12; i++) {
      setMonth(a, mk - i, { l: 25, ot: 25, sv: 25 * 45, sn: 25 });
      setMonth(b, mk - i, { l: 25, ot: 23, sv: 25 * 22, sn: 25 });
      setMonth(c, mk - i, { l: 25, ot: 20, sv: 25 * 5, sn: 25 });
    }
    setMonth(c, mk - 3, { ...c.rec![mk - 3], ss: 2, sd: 6 });
    expect(recordOf(g, a.id).grade).toBe('A');
    expect(recordOf(g, b.id).grade).toBe('B');
    expect(['C', 'D']).toContain(recordOf(g, c.id).grade);
  });

  it('a late change taken counts on the record', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    g.now = g.started + 5 * DAY;
    lateChange(g, c.id, g.now + 24 * 60);
    expect(recordOf(g, c.id).lateChanges).toBe(1);
  });

  it('flying fills the record: legs, on time and service for each operating crew member', () => {
    const g = fixtureGame(5);
    g.company.cash = 50_000_000;
    demoFlights(g, ['FAO', 'PMI', 'OPO'], 3, 'revenue');
    run(g, g.now + 4 * DAY);
    const flown = crew(g).filter((c) => (recordOf(g, c.id).legs ?? 0) > 0);
    expect(flown.length).toBeGreaterThan(0);
    for (const c of flown) {
      const r = recordOf(g, c.id);
      expect(r.onTime).toBeLessThanOrEqual(r.legs);
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
    }
    expect(flown.some((c) => recordOf(g, c.id).serviceLegs > 0)).toBe(true);
  });

  it('the month close keeps 13 months', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    const mk = monthKey(g.now);
    for (let i = 0; i < 16; i++) setMonth(c, mk - i, { l: 1 });
    g.now = monthStart(mk + 1);
    closeRecordMonth(g);
    expect(Object.keys(c.rec!).map(Number).sort((a, b) => a - b)[0]).toBe(mk - 11);
  });
});

describe('crew of the month', () => {
  /** Four crew who flew last month, best first; the clock at the new month's first minute. */
  function setup() {
    const g = fixtureGame(4);
    const mk = monthKey(g.now);
    const [a, b, c, d, e] = crew(g);
    setMonth(a, mk, { l: 40, ot: 40, sv: 40 * 40, sn: 40, lc: 2 });
    setMonth(b, mk, { l: 40, ot: 38, sv: 40 * 30, sn: 40 });
    setMonth(c, mk, { l: 40, ot: 34, sv: 40 * 10, sn: 40 });
    setMonth(d, mk, { l: 40, ot: 28, sv: 0, sn: 40 });
    // Too few legs to be nominated.
    setMonth(e, mk, { l: 2, ot: 2 });
    for (const x of crew(g)) x.discretion = 0;
    g.now = monthStart(mk + 1);
    return { g, mk, a, b, c, d, e };
  }

  it('the three best records of the month are put up in the Inbox', () => {
    const { g, mk, a, b, c, d, e } = setup();
    const n = g.messages.length;
    crewOfMonth(g);
    expect(g.crewAward?.mk).toBe(mk);
    expect(g.crewAward?.ids).toEqual([a.id, b.id, c.id]);
    expect(g.crewAward?.ids).not.toContain(d.id);
    expect(g.crewAward?.ids).not.toContain(e.id);
    expect(g.messages.length).toBe(n + 1);
    expect(g.messages[0].ref).toEqual({ kind: 'crew', id: AWARD_REF });
    expect(g.decisions.length).toBe(0);
    expect(awardOpen(g)).toBe(true);
    // Run twice the same month: one choice.
    crewOfMonth(g);
    expect(g.messages.length).toBe(n + 1);
  });

  it('the pick gets the bonus through the ledger and a morale lift; their fleet a small one', () => {
    const { g, b } = setup();
    crewOfMonth(g);
    const cash = g.company.cash;
    const line = g.finance.current.lines.salaries ?? 0;
    const fam = b.ratings[0];
    const mate = crew(g).find((x) => x.id !== b.id && x.ratings.includes(fam) && !x.notice && x.status !== 'joining')!;
    const m0 = b.morale;
    const mate0 = mate.morale;
    const r = pickCrewOfMonth(g, b.id);
    expect(r.ok).toBe(true);
    expect(g.company.cash).toBe(cash - BAL.records.award.usd);
    expect(g.finance.current.lines.salaries).toBe(line - BAL.records.award.usd);
    expect(b.morale).toBeCloseTo(Math.min(100, m0 + BAL.records.award.morale), 2);
    expect(b.moraleWhy?.recognition).toBeGreaterThan(0);
    expect(mate.morale).toBeCloseTo(Math.min(100, mate0 + BAL.records.award.colleagues), 2);
    expect(b.cotm).toBe(g.now);
    // Once only.
    expect(pickCrewOfMonth(g, b.id).ok).toBe(false);
    expect(g.company.cash).toBe(cash - BAL.records.award.usd);
    // Not nominated again for a while.
    expect(nominees(g, g.crewAward!.mk).map((x) => x.id)).not.toContain(b.id);
  });

  it('ignored, the choice closes without effect', () => {
    const { g, a } = setup();
    crewOfMonth(g);
    const cash = g.company.cash;
    const m0 = a.morale;
    g.now = g.crewAward!.until;
    expect(awardOpen(g)).toBe(false);
    const r = pickCrewOfMonth(g, a.id);
    expect(r.ok).toBe(false);
    expect(g.company.cash).toBe(cash);
    expect(a.morale).toBe(m0);
    expect(a.cotm).toBeUndefined();
  });

  it('someone on a warning or not on the list cannot be picked', () => {
    const { g, a, d } = setup();
    expect(giveWarning(g, a.id, 'Late for report').ok).toBe(true);
    crewOfMonth(g);
    expect(g.crewAward!.ids).not.toContain(a.id);
    expect(pickCrewOfMonth(g, a.id).ok).toBe(false);
    expect(g.crewAward!.ids).toContain(d.id);
  });

  it('nobody qualifies: no message', () => {
    const g = fixtureGame(4);
    const n = g.messages.length;
    g.now = monthStart(monthKey(g.now) + 1);
    crewOfMonth(g);
    expect(g.crewAward).toBeUndefined();
    expect(g.messages.length).toBe(n);
  });
});

describe('warnings', () => {
  it('steps up from a talk to a final warning, each with a small morale cost', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    expect(warningOf(c).level).toBe(0);
    const m0 = c.morale;
    expect(giveWarning(g, c.id, '').ok).toBe(false);
    const r1 = giveWarning(g, c.id, 'Sick days');
    expect(r1.ok && r1.data?.level).toBe(1);
    expect(c.morale).toBeLessThan(m0);
    expect(c.moraleWhy?.warning).toBe(BAL.records.warn.morale[0]);
    expect(giveWarning(g, c.id, 'Sick days').ok).toBe(true);
    expect(giveWarning(g, c.id, 'Conduct').ok).toBe(true);
    expect(warningOf(c, g.now)).toMatchObject({ level: 3, why: 'Conduct' });
    expect(c.warn?.level).toBe(3);
    expect(giveWarning(g, c.id, 'Again').ok).toBe(false);
  });

  it('a clean 12 months removes it', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    giveWarning(g, c.id, 'Late for report');
    const at = g.now;
    g.now = at + 300 * DAY;
    closeRecordMonth(g);
    expect(c.warn?.level).toBe(1);
    g.now = at + BAL.records.warn.keepDays * DAY;
    expect(warningOf(c, g.now).level).toBe(0);
    closeRecordMonth(g);
    expect(c.warn).toBeUndefined();
    // A new warning after that starts again at a talk.
    expect(giveWarning(g, c.id, 'Late for report').ok && c.warn?.level).toBe(1);
  });

  it('nobody leaving gets one', () => {
    const g = fixtureGame(3);
    const c = crew(g)[0];
    c.notice = { given: g.now, leaves: g.now + 30 * DAY };
    expect(giveWarning(g, c.id, 'Conduct').ok).toBe(false);
  });
});

describe('older saves', () => {
  it('a save without any record fields loads; sick calls on file go in once', () => {
    const g0 = fixtureGame(6);
    const c0 = crew(g0)[0];
    c0.blocks = [{ from: g0.now - 5 * DAY, to: g0.now - 2 * DAY, why: 'sick' }];
    const file = JSON.parse(serialize(g0)) as { state: GameState };
    for (const c of Object.values(file.state.crew)) {
      delete c.rec;
      delete c.warn;
      delete c.cotm;
    }
    delete file.state.crewAward;
    delete file.state.stats.recOnLoad;
    const g = deserialize(JSON.stringify(file));
    for (const c of Object.values(g.crew)) {
      expect(warningOf(c, g.now).level).toBe(0);
      const r = recordOf(g, c.id);
      expect(['A', 'B', 'C', 'D']).toContain(r.grade);
      expect(Number.isFinite(r.score)).toBe(true);
    }
    const r = recordOf(g, c0.id);
    expect(r.sickSpells).toBe(1);
    expect(r.sickDays).toBe(3);
    expect(g.stats.recOnLoad).toBe(true);
    // A second load does not count them again.
    recordsOnLoad(g);
    const g2 = deserialize(serialize(g));
    expect(recordOf(g2, c0.id).sickSpells).toBe(1);
    // A crew of the month and a pick work on it.
    expect(awardOpen(g2)).toBe(false);
  });

  it('a real older save (v0.8 fixture) loads with empty records and no warnings', () => {
    const g = deserialize(fixture('v08'));
    expect(g.stats.recOnLoad).toBe(true);
    for (const c of Object.values(g.crew)) {
      expect(c.warn).toBeUndefined();
      expect(Number.isFinite(recordOf(g, c.id).score)).toBe(true);
    }
    expect(g.crewAward).toBeUndefined();
  });

  it('a new hire starts with an empty record', () => {
    const g = fixtureGame(3);
    const ids = addCrew(g, { CC: 1 });
    expect(recordOf(g, ids[0]).grade).toBe('B');
  });
});
