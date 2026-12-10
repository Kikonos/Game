// v0.28.4 Move crew to another type in one step (the player: "I have too many first officers on 737, and I wanted to
// convert 5 into the 777. There's no easy way for me to do that all at once"): the proposal, its rules, crew bids and
// the one-confirm booking, on a built fleet of 737s and a 777.

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { DAY } from '../core/time';
import type { GameState } from '../core/types';
import { addAircraft, newGame } from '../contracts/testkit';
import { addCrew, everyTypeOnAoc } from './fixtures';
import { classOf, conversionEarliest } from './conversion';
import { bidChance, bidsFor, bookMove, crewBids, defaultMove, MOVE, moveCandidates, moveProposal, type MoveRequest } from './convertMany';
import { staffing } from './hr';

/** Three 737-800s and a 777-200, 737 crews with spare first officers, two 777 crews. */
function fleet(seed = 11): { g: GameState; fo737: string[] } {
  const g = everyTypeOnAoc(newGame(seed));
  for (const id of Object.keys(g.crew)) delete g.crew[id];
  const old = Object.keys(g.fleet);
  for (const t of ['b738', 'b738', 'b738', 'b772']) addAircraft(g, t);
  for (const id of old) delete g.fleet[id];
  g.company.cash = 50_000_000;
  if (!g.company.approvals.includes('widebody')) g.company.approvals.push('widebody');
  addCrew(g, { CPT: 16, PUR: 16, CC: 60 }, 'B737');
  const fo737 = addCrew(g, { FO: 26 }, 'B737');
  addCrew(g, { CPT: 2, FO: 2 }, 'B777');
  // Hire dates one day apart (seniority): the first added is the most senior.
  fo737.forEach((id, i) => (g.crew[id].hired = g.now - (400 - i) * DAY));
  return { g, fo737 };
}

const line = (g: GameState, f: string, r: string) => staffing(g).find((l) => l.family === f && l.role === r)!;

describe('move crew to another type (one step)', () => {
  it("the player's case: 5 737 first officers to the 777, booked with one confirm", () => {
    const { g, fo737 } = fleet();
    const before737 = line(g, 'B737', 'FO');
    const before777 = line(g, 'B777', 'FO');
    expect(before737.have).toBeGreaterThan(before737.need);
    const req = { from: 'B737', role: 'FO', to: 'B777', n: 5, start: conversionEarliest(g) } as const;
    const p = moveProposal(g, req);
    expect(p.chosen).toHaveLength(5);
    for (const id of p.chosen) expect(fo737).toContain(id);
    expect(p.plan.ok).toBe(true);
    expect(p.plan.classes).toHaveLength(1);
    expect(p.plan.classes[0].no).toBe('B777-P1');
    expect(p.plan.cost).toBe(5 * BAL.conv.pilotCost.wide);
    expect(p.source).toMatchObject({ now: before737.have, after: before737.have - 5, during: before737.have - 5, need: before737.need });
    expect(p.target).toMatchObject({ now: before777.have, after: before777.have + 5, need: before777.need });
    expect(p.bondMonths).toBe(BAL.conv.bondMonths);
    // Each leaves the roster the day before the class and is back at its end.
    const k = p.plan.classes[0];
    for (const id of p.chosen) expect(p.away[id]).toEqual({ off: k.start - DAY, back: k.end });

    const cash = g.company.cash;
    const r = bookMove(g, req);
    expect(r.ok).toBe(true);
    for (const id of p.chosen) expect(classOf(g, id)?.family).toBe('B777');
    expect(cash - g.company.cash).toBe(5 * BAL.conv.pilotCost.wide);
    // The Planning numbers move with them: 5 fewer on the 737, 5 more (in class) on the 777.
    expect(line(g, 'B737', 'FO').have).toBe(before737.have - 5);
    expect(line(g, 'B777', 'FO').have).toBe(before777.have + 5);
  });

  it('proposal order: crew who asked first, then the longest serving; n is capped by who can go', () => {
    const { g, fo737 } = fleet();
    const cands = moveCandidates(g, 'B737', 'FO', 'B777');
    expect(cands).toHaveLength(fo737.length);
    for (let i = 1; i < cands.length; i++) {
      const a = cands[i - 1];
      const b = cands[i];
      expect(Number(a.bid) > Number(b.bid) || (a.bid === b.bid && a.hired <= b.hired)).toBe(true);
    }
    const p = moveProposal(g, { from: 'B737', role: 'FO', to: 'B777', n: 3, start: conversionEarliest(g) });
    expect(p.chosen).toEqual(cands.slice(0, 3).map((c) => c.id));
    expect(p.passedOver).toEqual([]);
    expect(moveProposal(g, { from: 'B737', role: 'FO', to: 'B777', n: 999, start: conversionEarliest(g) }).chosen.length).toBe(Math.min(MOVE.max, fo737.length));
  });

  it('who cannot go: on notice, already rated, already in a class', () => {
    const { g, fo737 } = fleet();
    g.crew[fo737[0]].notice = { given: g.now, leaves: g.now + 60 * DAY } as never;
    g.crew[fo737[1]].ratings = ['B737', 'B777'];
    expect(bookMove(g, { from: 'B737', role: 'FO', to: 'B777', n: 0, start: conversionEarliest(g), picks: [fo737[2]] }).ok).toBe(true);
    const ids = moveCandidates(g, 'B737', 'FO', 'B777').map((c) => c.id);
    expect(ids).not.toContain(fo737[0]);
    expect(ids).not.toContain(fo737[1]);
    expect(ids).not.toContain(fo737[2]);
    expect(ids).toHaveLength(fo737.length - 3);
  });

  it('bids: deterministic, more likely onto a better-paid type, none for a type held', () => {
    const { g, fo737 } = fleet();
    const c = g.crew[fo737[0]];
    expect(bidChance(g, c, 'B777')).toBeGreaterThan(bidChance(g, c, 'A320'));
    expect(bidChance(g, c, 'B777')).toBeLessThanOrEqual(MOVE.bidMax);
    expect(bidChance(g, g.crew[Object.keys(g.crew).find((id) => g.crew[id].ratings[0] === 'B777' && g.crew[id].role === 'FO')!], 'B737')).toBe(MOVE.bidLower);
    expect(bidsFor(g, c, 'B737')).toBe(false);
    const a = fo737.map((id) => bidsFor(g, g.crew[id], 'B777'));
    expect(fo737.map((id) => bidsFor(g, g.crew[id], 'B777'))).toEqual(a);
    // Modest: never all of them.
    expect(a.filter(Boolean).length).toBeLessThan(fo737.length / 2);
    // The People list's tags: only crew of a rank the 777 is short of, onto the 777.
    for (const [id, f] of crewBids(g)) {
      expect(f).toBe('B777');
      expect(g.crew[id].ratings).not.toContain('B777');
    }
  });

  it('passing a bidder over for someone junior dents their morale (career), once, at booking', () => {
    // A save whose seed gives a bidder with someone junior who did not ask.
    let found: { g: GameState; bidder: string; junior: string } | null = null;
    for (let s = 1; s < 60 && !found; s++) {
      const { g, fo737 } = fleet();
      g.seed = s;
      const bids = fo737.filter((id) => bidsFor(g, g.crew[id], 'B777'));
      const bidder = bids[0];
      const junior = bidder ? fo737.slice(fo737.indexOf(bidder) + 1).find((id) => !bids.includes(id)) : undefined;
      if (bidder && junior) found = { g, bidder, junior };
    }
    expect(found).not.toBeNull();
    const { g, bidder, junior } = found!;
    const req: MoveRequest = { from: 'B737', role: 'FO', to: 'B777', n: 1, start: conversionEarliest(g), picks: [junior] };
    const p = moveProposal(g, req);
    expect(p.passedOver).toContain(bidder);
    const m0 = g.crew[bidder].morale;
    const j0 = g.crew[junior].morale;
    expect(bookMove(g, req).ok).toBe(true);
    expect(g.crew[bidder].morale).toBeCloseTo(Math.max(0, m0 + MOVE.skipShock), 5);
    expect(g.crew[bidder].moraleWhy?.career).toBe(MOVE.skipShock);
    expect(g.crew[junior].morale).toBe(j0);
    expect(g.messages.some((m) => /passed over/.test(m.title))).toBe(true);
    // The proposal itself never passes a bidder over.
    const { g: h } = fleet();
    h.seed = g.seed;
    expect(moveProposal(h, { from: 'B737', role: 'FO', to: 'B777', n: 2, start: conversionEarliest(h) }).passedOver).toEqual([]);
  });

  it('a fresh dialog: the 777 short of pilots takes 737 first officers; a meter hint prefills it', () => {
    const { g } = fleet();
    const fo = line(g, 'B777', 'FO');
    const spare = line(g, 'B737', 'FO').have - line(g, 'B737', 'FO').need;
    const d = defaultMove(g, { family: 'B777', role: 'FO' });
    expect(d).toEqual({ from: 'B737', role: 'FO', to: 'B777', n: Math.min(fo.need - fo.have, spare) });
    // A meter with spare: crew move out to the type short of them.
    expect(defaultMove(g, { family: 'B737', role: 'FO' })).toMatchObject({ from: 'B737', role: 'FO', to: 'B777' });
    expect(defaultMove(g)?.to).toBe('B777');
  });

  it('pure: a proposal changes nothing and spends no random draw', () => {
    const { g } = fleet();
    const before = JSON.stringify(g);
    moveProposal(g, { from: 'B737', role: 'FO', to: 'B777', n: 5, start: conversionEarliest(g) });
    defaultMove(g);
    crewBids(g);
    expect(JSON.stringify(g)).toBe(before);
  });
});
