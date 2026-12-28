// v0.7.4 Crew planning: crew sets per type family, the limiting role, seniors in junior seats, joiners, shared
// multi-type cabin crew counted once, and the round-up hire that completes the sets.

import { describe, expect, it } from 'vitest';
import { acceptOffer } from '../contracts';
import { devDryLease, devMixedCrew } from '../contracts/missions';
import { addAircraft, newGame, run } from '../contracts/testkit';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { addCrew } from './fixtures';
import { hireBatch, hireQuote, staffing } from './hr';
import { awayOnDryLease, completeSets, crewPlan, missingFor, roundTargets, roundUpQuote, roundUpRoles, setWords } from './sets';

/** Two A320s (180Y: 1 CPT + 1 FO + 1 PUR + 3 CC), no crew. */
const twoA320 = (): GameState => {
  const g = newGame(11);
  for (const id of Object.keys(g.crew)) delete g.crew[id];
  for (const ac of Object.values(g.fleet)) ac.cabin = { j: 0, w: 0, y: 180, total: 180, label: '180Y', layout: 'all-economy' };
  g.company.policies.extraCabin = 0;
  return g;
};
const a320 = (g: GameState) => crewPlan(g).find((p) => p.family === 'A320')!;

describe('set maths (pure)', () => {
  const set = { CPT: 1, FO: 1, PUR: 1, CC: 3 };
  it('complete sets: the scarcest role decides; pursers fill cabin crew seats; a third pilot is a first officer', () => {
    expect(completeSets(set, { CPT: 10, FO: 9, PUR: 10, CC: 30 })).toBe(9);
    expect(completeSets(set, { CPT: 10, FO: 10, PUR: 10, CC: 28 })).toBe(9);
    expect(completeSets(set, { CPT: 10, FO: 10, PUR: 12, CC: 28 })).toBe(10);
    expect(completeSets({ ...set, FO: 2 }, { CPT: 5, FO: 10, PUR: 5, CC: 15 })).toBe(5);
    expect(completeSets(set, {})).toBe(0);
    expect(completeSets({}, { CPT: 3 })).toBe(0);
  });
  it('missing for a target: exactly the roles short, after the seniors spill down', () => {
    expect(missingFor(set, { CPT: 10, FO: 9, PUR: 10, CC: 28 }, 10).filter((m) => m.count)).toEqual([{ role: 'FO', count: 1 }, { role: 'CC', count: 2 }]);
    expect(missingFor(set, { CPT: 10, FO: 10, PUR: 11, CC: 28 }, 10).filter((m) => m.count)).toEqual([{ role: 'CC', count: 1 }]);
    // a mixed family: fractional crews per set round up per role
    expect(missingFor({ CPT: 1, FO: 1, PUR: 1, CC: 3.5 }, { CPT: 4, FO: 4, PUR: 4, CC: 10 }, 4).filter((m) => m.count)).toEqual([{ role: 'CC', count: 4 }]);
    expect(setWords(set)).toBe('1 CPT + 1 FO + 1 PUR + 3 CC');
  });
});

describe('crewPlan', () => {
  it('an A320 fleet: 2 aircraft × 5 sets = 10 needed; the verdict names the short roles; joiners count only "with joiners"', () => {
    const g = twoA320();
    const ids = addCrew(g, { CPT: 10, FO: 9, PUR: 10, CC: 28 });
    const p = a320(g);
    expect(p).toMatchObject({ aircraft: 2, setsPerAircraft: 5, setsNeeded: 10, setsComplete: 9, setsNow: 9, limiting: 'FO' });
    expect(p.types).toEqual([{ typeId: 'a320ceo', short: 'A320', aircraft: 2, set: { CPT: 1, FO: 1, PUR: 1, CC: 3 } }]);
    expect(p.verdict).toBe('Short: 1 FO, 2 CC');
    expect(p.roles.map((r) => [r.role, r.have, r.need, r.balance])).toEqual([['CPT', 10, 10, 0], ['FO', 9, 10, -1], ['PUR', 10, 10, 0], ['CC', 28, 30, -2]]);
    // a first officer still joining: complete with the joiners, one fewer working now
    g.crew[ids[10]].status = 'joining';
    const q = a320(g);
    expect(q.setsComplete).toBe(9);
    expect(q.setsNow).toBe(8);
    expect(q.roles.find((r) => r.role === 'FO')!.joining).toBe(1);
    // sick and on leave: still on the books (counted as have and as off now)
    g.crew[ids[1]].status = 'sick';
    expect(a320(g).roles.find((r) => r.role === 'CPT')!.away).toBe(1);
    // crew on notice are not counted
    g.crew[ids[2]].notice = { given: g.now, leaves: g.now + 30 * 1440, why: 'test' } as never;
    expect(a320(g).roles.find((r) => r.role === 'CPT')!.have).toBe(9);
  });

  it('round up: complete the 10 needed, or the next whole set count; the quote prices exactly those hires', () => {
    const g = twoA320();
    addCrew(g, { CPT: 10, FO: 9, PUR: 10, CC: 28 });
    const p = a320(g);
    // every role in whole sets: nothing to round up beyond completing the 10 (a spare set is its own choice)
    expect(roundTargets(p)).toEqual({ complete: 10, next: null, spare: 11 });
    expect(roundUpRoles(p, 10)).toEqual([{ role: 'FO', count: 1 }, { role: 'CC', count: 2 }]);
    expect(roundUpRoles(p, 11)).toEqual([{ role: 'CPT', count: 1 }, { role: 'FO', count: 2 }, { role: 'PUR', count: 1 }, { role: 'CC', count: 5 }]);
    const q = roundUpQuote(g, p, 10);
    expect(q.lines.map((l) => [l.req.role, l.req.count, l.req.families ?? null])).toEqual([['FO', 1, null], ['CC', 2, ['A320']]]);
    expect(q.cost).toBe(hireQuote(g, q.lines[0].req).cost + hireQuote(g, q.lines[1].req).cost);
    expect(q.payroll).toBeGreaterThan(0);
    // one confirm hires exactly those; the plan is complete with the joiners
    const r = hireBatch(g, q.lines.map((l) => l.req));
    if (!r.ok) throw new Error(r.error);
    expect(r.data!.crewIds.length).toBe(3);
    const after = a320(g);
    expect(after.setsComplete).toBe(10);
    expect(after.setsNow).toBe(9);
    expect(roundTargets(after).complete).toBeNull();
    expect(after.verdict).toBe('Complete');
    // all or nothing on cash
    g.company.cash = 0;
    expect(hireBatch(g, roundUpQuote(g, after, 11).lines.map((l) => l.req)).ok).toBe(false);
  });

  it('cabin crew on two fleet types are counted once, where the shortfall is larger, and shown as shared', () => {
    const g = twoA320();
    addCrew(g, { CPT: 10, FO: 10, PUR: 10, CC: 30 });
    addAircraft(g, 'a332');
    addCrew(g, { CPT: 5, FO: 5, PUR: 5, CC: 20 }, 'A330/340');
    // four cabin crew on both types: the A330 is short (35 needed: 8 cabin crew a set, its certified minimum), so they count there, once
    const both = addCrew(g, { CC: 4 }, 'A330/340');
    for (const id of both) g.crew[id].ratings = ['A330/340', 'A320'];
    const plans = crewPlan(g);
    const wide = plans.find((p) => p.family === 'A330/340')!;
    const nb = plans.find((p) => p.family === 'A320')!;
    expect(wide.roles.find((r) => r.role === 'CC')).toMatchObject({ have: 24, need: 35, shared: 4 });
    expect(nb.roles.find((r) => r.role === 'CC')).toMatchObject({ have: 30, shared: 0 });
    const total = plans.reduce((s, p) => s + (p.roles.find((r) => r.role === 'CC')?.have ?? 0), 0);
    expect(total).toBe(54);
    // the widebody set: its cabin crew follow its seats
    expect(wide.types[0].set.CC! + wide.types[0].set.PUR!).toBeGreaterThanOrEqual(6);
  });
});

// v0.11 fix: multi-type crew count first in the family they were hired for; Round up reaches zero after one press.
describe('round up with cabin crew on two types', () => {
  /** Two A320s fully crewed but 6 CC short, and an A330 with no cabin crew (short everywhere). */
  const mixed = () => {
    const g = twoA320();
    addCrew(g, { CPT: 10, FO: 10, PUR: 10, CC: 24 });
    addAircraft(g, 'a332');
    addCrew(g, { CPT: 5, FO: 5, PUR: 5, CC: 10 }, 'A330/340');
    g.company.cash = 50_000_000;
    return g;
  };
  const fam = (g: GameState, f: string) => crewPlan(g).find((p) => p.family === f)!;
  const cc = (g: GameState, f: string) => fam(g, f).roles.find((r) => r.role === 'CC')!;

  it('round up twice in a row: the second quote is empty and the button has nothing to offer', () => {
    const g = mixed();
    const p = a320(g);
    expect(roundTargets(p).complete).toBe(10);
    const q = roundUpQuote(g, p, 10, ['A320', 'A330/340']);
    expect(q.lines.map((l) => [l.req.role, l.req.count, l.req.families])).toEqual([['CC', 6, ['A320', 'A330/340']]]);
    const r = hireBatch(g, q.lines.map((l) => l.req));
    if (!r.ok) throw new Error(r.error);
    // the dual-rated hires count in the family they were hired for, not the widebody's (larger) shortfall
    const after = a320(g);
    expect(after.setsComplete).toBe(10);
    expect(cc(g, 'A320')).toMatchObject({ have: 30, joining: 6, shared: 6 });
    expect(cc(g, 'A330/340').have).toBe(10);
    expect(roundTargets(after)).toMatchObject({ complete: null, next: null });
    expect(roundUpQuote(g, after, after.setsNeeded, ['A320', 'A330/340']).lines).toEqual([]);
    // the flexibility, shown on both cards and never counted twice
    expect(after.alsoRated).toEqual([{ family: 'A330/340', label: 'A330/A340', cabin: 6, pilots: 0 }]);
    expect(fam(g, 'A330/340').backupFrom).toEqual([{ family: 'A320', label: 'A320 family', cabin: 6, pilots: 0 }]);
    expect(fam(g, 'A330/340').alsoRated).toEqual([]);
  });

  it('spill-over: crew beyond their home family\'s need fill another family\'s shortfall, else stay home', () => {
    const g = mixed();
    addCrew(g, { CC: 6 });
    // home full: 4 more A320 cabin crew who also hold the A330 go where they are needed
    const extra = addCrew(g, { CC: 4 });
    for (const id of extra) g.crew[id].ratings = ['A320', 'A330/340'];
    expect(cc(g, 'A320')).toMatchObject({ have: 30, shared: 0 });
    expect(cc(g, 'A330/340')).toMatchObject({ have: 14, shared: 4 });
    // nobody short anywhere: the spare ones stay in their home family
    addCrew(g, { CC: 40 }, 'A330/340');
    expect(cc(g, 'A320')).toMatchObject({ have: 34, shared: 4 });
    // a home family under its need takes its own back first
    for (const id of Object.keys(g.crew).filter((id) => g.crew[id].role === 'CC' && g.crew[id].ratings.length === 1 && g.crew[id].ratings[0] === 'A320').slice(0, 3)) delete g.crew[id];
    expect(cc(g, 'A320')).toMatchObject({ have: 31, shared: 4 });
  });

  it('single-type crew (old saves): each counted in their one family, exactly as before', () => {
    const g = mixed();
    const plans = crewPlan(g);
    for (const p of plans) {
      for (const r of p.roles) {
        const n = Object.values(g.crew).filter((c) => !c.notice && c.role === r.role && c.ratings[0] === p.family).length;
        expect(r.have, `${p.family} ${r.role}`).toBe(n);
        expect(r.shared).toBe(0);
      }
      expect(p.alsoRated).toEqual([]);
      expect(p.backupFrom).toEqual([]);
    }
  });
});

// v0.8: sets count only our own crew (UPDATE-0.8.md §6, §7).
describe('crew sets with v0.8 work', () => {
  it("a mixed-crew contract: the client's cabin crew fly their seats for the share of the next 60 days it covers", () => {
    const g = twoA320();
    addCrew(g, { CPT: 10, FO: 10, PUR: 10, CC: 30 });
    const before = a320(g);
    expect(before).toMatchObject({ clientCabin: 0, dryLeased: 0 });
    expect(before.roles.find((r) => r.role === 'CC')!.need).toBe(30);
    expect(devMixedCrew(g)).not.toBe('');
    const k = Object.values(g.contracts).find((x) => x.requirements.clientCabin)!;
    const cc = k.requirements.clientCabin!;
    expect(cc).toMatchObject({ n: 3, of: 4, leads: false });
    const share = (Math.min(k.end, g.now + 60 * DAY) - Math.max(k.start, g.now)) / (60 * DAY);
    const p = a320(g);
    // v0.18.2 the aircraft on the base keeps its sets on station plus one in five (sk), the other 5 at home.
    const S = p.setsNeeded;
    const sk = S - 5;
    expect(sk).toBeGreaterThanOrEqual(2);
    // 3 of the aircraft's 3 cabin crew seats are theirs while it runs; pilots and our purser stay ours.
    expect(p.roles.find((r) => r.role === 'CC')!.need).toBe(Math.ceil(3 * S - 3 * sk * share - 1e-9));
    expect(p.roles.find((r) => r.role === 'PUR')!.need).toBe(S);
    expect(p.roles.find((r) => r.role === 'CPT')!.need).toBe(S);
    expect(p.clientCabin).toBe(Math.round(3 * sk * share));
    // their senior leading: the purser seat is theirs too
    k.requirements.clientCabin = { ...cc, n: 4, leads: true };
    const q = a320(g);
    expect(q.roles.find((r) => r.role === 'PUR')!.need).toBe(Math.ceil(S - sk * share - 1e-9));
    // after the contract: full sets again
    run(g, k.end + DAY);
    expect(a320(g).roles.find((r) => r.role === 'CC')!.need).toBe(30);
  }, 120_000);

  it('an aircraft away on a dry lease needs no sets while the lessee has it', () => {
    const g = twoA320();
    addCrew(g, { CPT: 10, FO: 10, PUR: 10, CC: 30 });
    const id = devDryLease(g);
    expect(id).not.toBe('');
    const o = g.offers[id];
    const acId = o.dryFor ?? Object.keys(g.fleet)[0];
    const r = acceptOffer(g, id, [acId]);
    if (!r.ok) throw new Error(r.error);
    const k = g.contracts[r.data!.contractId];
    // signed, not yet gone: still ours to crew
    expect(awayOnDryLease(g, g.fleet[acId])).toBe(false);
    expect(a320(g)).toMatchObject({ aircraft: 2, setsNeeded: 10, dryLeased: 0 });
    // delivered: the lessee's crews fly it
    run(g, k.start + DAY);
    expect(k.dry?.leasedAt).toBeDefined();
    expect(g.fleet[acId].status).toBe('leasedOut');
    // v0.30.7 back within six months: its crew are kept for its return (the sets stay).
    expect(k.end - g.now).toBeLessThanOrEqual(180 * DAY);
    expect(a320(g)).toMatchObject({ aircraft: 2, setsNeeded: 10, dryLeased: 1, dryKept: 1 });
    // A long lease: the lessee's crews fly it, no sets while it is away.
    k.end = g.now + 400 * DAY;
    expect(a320(g)).toMatchObject({ aircraft: 1, setsNeeded: 5, dryLeased: 1, dryKept: 0 });
    expect(a320(g).roles.find((r) => r.role === 'CC')!.need).toBe(15);
  }, 120_000);
});

describe('Hire and Planning agree (v0.8 fix pack: one source of truth)', () => {
  /** Per family and role, the hire screen's need is the Planning view's (v0.18.3: the third pilot is a first officer). */
  const agree = (g: GameState) => {
    const lines = staffing(g);
    for (const p of crewPlan(g)) {
      const need = (r: string) => p.roles.find((x) => x.role === r)?.need ?? 0;
      for (const r of ['CPT', 'PUR', 'CC'] as const) expect(lines.find((l) => l.family === p.family && l.role === r)?.need ?? 0, `${p.family} ${r}`).toBe(need(r));
      expect(lines.find((l) => l.family === p.family && l.role === 'FO')?.need ?? 0, `${p.family} FO`).toBe(need('FO'));
    }
  };

  it("a mixed-crew contract: the client's cabin crew seats are out of the hire need too", () => {
    const g = twoA320();
    addCrew(g, { CPT: 10, FO: 10, PUR: 10, CC: 30 });
    agree(g);
    expect(devMixedCrew(g)).not.toBe('');
    const cc = staffing(g).find((l) => l.family === 'A320' && l.role === 'CC')!;
    expect(cc.need).toBeLessThan(30);
    agree(g);
  }, 120_000);

  it('an aircraft away on a dry lease: out of the hire need from its delivery ferry on, as in Planning', () => {
    const g = twoA320();
    addCrew(g, { CPT: 10, FO: 10, PUR: 10, CC: 30 });
    const id = devDryLease(g);
    const o = g.offers[id];
    const acId = o.dryFor ?? Object.keys(g.fleet)[0];
    const r = acceptOffer(g, id, [acId]);
    if (!r.ok) throw new Error(r.error);
    const k = g.contracts[r.data!.contractId];
    agree(g);
    expect(staffing(g).find((l) => l.family === 'A320' && l.role === 'CC')!.need).toBe(30);
    // The delivery ferry has left (not yet 'leasedOut'): the lessee's from here on.
    const out = k.dry!.outIds.map((x) => g.flights[x]).filter(Boolean).sort((a, b) => a.std - b.std)[0];
    run(g, out.std + 10);
    expect(awayOnDryLease(g, g.fleet[acId])).toBe(true);
    // v0.30.7 back within six months: kept in the hire need too (Hire and Planning still agree).
    expect(staffing(g).find((l) => l.family === 'A320' && l.role === 'CC')!.need).toBe(30);
    agree(g);
    k.end = g.now + 400 * DAY;
    expect(staffing(g).find((l) => l.family === 'A320' && l.role === 'CC')!.need).toBe(15);
    agree(g);
    run(g, k.start + DAY);
    agree(g);
  }, 120_000);
});
