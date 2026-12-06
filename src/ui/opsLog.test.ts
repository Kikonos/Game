// v0.27.7 Needs you on the map and the cards, and the day line.

import { describe, expect, it } from 'vitest';
import { fixtureGame } from '../engine/crew/fixtures';
import { aircraftMarks, catOfCue, catOfMessage, dayLine, keyOf, needsYou, solvedWord, TAG_MIN, type Need } from './opsLog';

const need = (over: Partial<Need>): Need => ({ key: 'k', tone: 'bad', cat: 'crew', title: 'JQ5120 MEL→BNE', tag: 'Crew short · 20:00', badge: 'CREW', when: 0, open: { kind: 'finance' }, ...over });

describe('Needs you (v0.27.7)', () => {
  it('an AOG aircraft needs the player, with its tag and badge; once back in service the line reads "back"', () => {
    const g = fixtureGame(4);
    const ac = Object.values(g.fleet)[0];
    ac.status = 'aog';
    const n = needsYou(g).find((x) => x.key === `aog:${ac.id}`);
    expect(n).toMatchObject({ tone: 'bad', badge: 'AOG', aircraftId: ac.id });
    expect(solvedWord(g, `aog:${ac.id}`)).toBe('back');
  });

  it('the map: a need rings its aircraft (the first, worst one wins); a solved one gets a green tag that fades', () => {
    const marks = aircraftMarks([need({ key: 'a', aircraftId: 'A1' }), need({ key: 'b', aircraftId: 'A1', tone: 'warn', tag: 'Other' })], [
      { key: 'crew:f1', word: 'fixed', aircraftId: 'B2', at: 100 },
      { key: 'crew:f2', word: 'fixed', aircraftId: 'A1', at: 100 },
      { key: 'crew:f3', word: 'cancelled', aircraftId: 'C3', at: 0 },
    ], 100 + TAG_MIN / 2);
    expect(marks.get('A1')).toMatchObject({ tone: 'bad', tag: 'Crew short · 20:00', fade: 1 });
    expect(marks.get('B2')).toMatchObject({ tone: 'good', tag: 'Crew fixed' });
    expect(marks.get('B2')!.fade).toBeCloseTo(0.5);
    // Older than TAG_MIN: gone.
    expect(marks.has('C3')).toBe(false);
  });

  it('lines know their live problem and their filter', () => {
    expect(keyOf('crewShortage', { kind: 'flight', id: 'f9' })).toBe('crew:f9');
    expect(keyOf(undefined, { kind: 'flight', id: 'f9' }, 'crewRed')).toBe('crew:f9');
    expect(keyOf('aog', { kind: 'aircraft', id: 'a1' })).toBe('aog:a1');
    expect(keyOf('paymentIn', { kind: 'flight', id: 'f9' })).toBeUndefined();
    expect(catOfCue('aog')).toBe('fleet');
    expect(catOfCue('offerNew')).toBe('offers');
    expect(catOfMessage({ cat: 'finance' })).toBe('money');
    expect(catOfMessage({ cat: 'ops', topic: 'crewRed' })).toBe('crew');
  });

  it('the day line counts the revenue legs that landed that day and how many on time', () => {
    const g = fixtureGame(4);
    const line = dayLine(g, 0, 1234);
    expect(line.cash).toBe(1234);
    expect(line.legs).toBeGreaterThanOrEqual(0);
    if (!line.legs) expect(line.onTimePct).toBeNull();
  });
});
