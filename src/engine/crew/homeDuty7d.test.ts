// Crew-planning round (26 Oct 2026): a ticket home is positioning, and positioning is duty (ORO.FTL.210: 60 h in any
// 7 days). The ticket home for crew left away (stranded, or before a leave) was timed after their rest and the 168 h
// recovery only. Bot seed 5: an FO sent home from Riyadh after six long days flew the 01:00 home, 65:31 of duty in 7 days.

import { describe, expect, it } from 'vitest';
import { newGame } from '../contracts/testkit';
import { DAY } from '../core/time';
import { evalSegs } from './rules';
import { sendStrandedHome } from './roster';
import { ctxOf, crewIx, segsOf, touchCrew } from './timeline';

const H = 60;

describe('a ticket home after a long week away', () => {
  it('waits at the hotel until it fits the 7-day duty limit', () => {
    const g = newGame(21);
    const c = Object.values(g.crew).find((x) => x.role === 'FO' && x.status === 'available' && x.loc === x.base)!;
    c.loc = 'MAD';
    c.standby = [];
    // Six 10-hour days away, one a day, the last ending 14 h ago: rested, but at 60 h of duty in the week.
    const s0 = g.now - 6 * DAY;
    c.log = Array.from({ length: 6 }, (_, i) => ({ start: s0 + i * DAY, end: s0 + i * DAY + 10 * H, fdp: 10 * H, block: 7 * H, sectors: 2, augmented: false, disruptive: false }));
    c.lastRecovery = s0;
    c.restUntil = c.log[5].end + 12 * H;
    touchCrew(g);
    sendStrandedHome(g);
    const t = (crewIx(g).tickets.get(c.id) ?? []).find((f) => f.status === 'scheduled' && f.to === c.base)!;
    expect(t).toBeDefined();
    const bad = evalSegs(ctxOf(g, c), segsOf(g, c)).filter((i) => i.level === 'illegal');
    expect(bad.map((i) => i.text)).toEqual([]);
    expect(t.std).toBeGreaterThan(g.now + 12 * H);
  });
});

// Debug round (17 Dec 2026, the player's save 1211): Gustavo Castro (CPT) at Réunion, 42:35 of duty in the week, on a
// hotel standby 00:00–12:00. At 00:00 the daily run checked his ticket home for 01:00 (its check-in left the window
// out), booked the 03:00 seat (check-in 02:00, inside it) and the engine made the window a call-out: 60:10 of duty in 7
// days (the checker read 62:40). Two holes: the seat was not checked again on the duty limits, and a check-in inside a
// running window read it as dropped (only a duty counts as a call-out in standbyView).
describe('a ticket home whose seat is later than the hour checked', () => {
  it('is judged again on the 7-day duty, with the standby it then cuts into', () => {
    const g = newGame(21);
    const c = Object.values(g.crew).find((x) => x.role === 'CPT' && x.status === 'available' && x.loc === x.base && x.base === 'LIS')!;
    c.loc = 'RUN';
    // 42:30 of duty in the week, rested now; a hotel standby at Réunion runs from now for 12 h.
    const s0 = g.now - 6 * DAY + 60;
    c.log = Array.from({ length: 6 }, (_, i) => ({ start: s0 + i * DAY, end: s0 + i * DAY + 7 * H + 5, fdp: 7 * H + 5, block: 5 * H, sectors: 2, augmented: false, disruptive: false }));
    c.lastRecovery = s0;
    c.restUntil = g.now;
    c.standby = [{ from: g.now, to: g.now + 12 * H, kind: 'hotel', at: 'RUN' }];
    touchCrew(g);
    sendStrandedHome(g);
    const bad = evalSegs(ctxOf(g, c), segsOf(g, c)).filter((i) => i.level === 'illegal');
    expect(bad.map((i) => i.text)).toEqual([]);
  });
});
