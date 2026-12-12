import { describe, expect, it } from 'vitest';
import { newGame } from '../../engine/contracts/testkit';
import { HOUR } from '../../engine/core/time';
import type { ReachSpec, TimelineSpec } from '../../engine/problems/types';
import { actionTarget, crewBanner, decisionBodyTail, moreReasons, reachLayout, reachLimited, reachTone, reachVerdict, restNow, splitGaugeText, termSegments, timelineLayout } from './problemLogic';

describe('glossary wrapping', () => {
  it('wraps whole words once, longest first, case-insensitively', () => {
    const segs = termSegments('The FDP runs long after the deadhead; a rest in a restaurant is no rest.');
    expect(segs.filter((s) => s.term).map((s) => [s.text, s.term])).toEqual([['FDP', 'fdp'], ['deadhead', 'deadhead'], ['rest', 'rest']]);
    expect(segs.map((s) => s.text).join('')).toBe('The FDP runs long after the deadhead; a rest in a restaurant is no rest.');
  });
  it('prefers the longer phrase and honours the card terms list', () => {
    expect(termSegments('after a weekly rest').find((s) => s.term)?.term).toBe('recovery');
    expect(termSegments('after a weekly rest', ['rest']).find((s) => s.term)?.term).toBe('rest');
    expect(termSegments('nothing here')).toEqual([{ text: 'nothing here' }]);
  });
});

const spec: ReachSpec = { from: 'LIS', to: 'DUS', now: 0, mustLandBy: 8 * HOUR, report: 9 * HOUR, departure: 10 * HOUR, earliestArrival: 11 * HOUR, legs: [{ no: 'TP 1342', airline: 'TAP', from: 'LIS', to: 'DUS', dep: 7 * HOUR, arr: 11 * HOUR }], gapMin: 3 * HOUR };

describe('reach bar', () => {
  it('orders the ticks in time, alternates the rows and draws the gap in red', () => {
    const lay = reachLayout(spec);
    expect(lay.ticks.map((t) => t.key)).toEqual(['now', 'must', 'report', 'dep', 'arr']);
    expect(lay.ticks.map((t) => t.side)).toEqual(['above', 'below', 'above', 'below', 'above']);
    expect(lay.gap).not.toBeNull();
    expect(lay.gap!.x1).toBeGreaterThan(lay.gap!.x0);
    for (const t of lay.ticks) expect(t.x).toBeGreaterThanOrEqual(0);
    expect(reachVerdict(spec)).toBe('The earliest flight lands 3 h too late');
    expect(reachVerdict({ ...spec, earliestArrival: 7 * HOUR + 20, gapMin: -40 })).toBe('The earliest flight lands with 40 min to spare');
    expect(reachLayout({ ...spec, gapMin: -40 }).gap).toBeNull();
    // Ticks bunched at the end: labels of one row keep their distance, the ticks stay put, nothing leaves the bar.
    const tight = reachLayout({ ...spec, now: 0, mustLandBy: 590, report: 600, departure: 610, earliestArrival: 595, gapMin: 5 });
    for (const side of ['above', 'below'] as const) {
      const row = tight.ticks.filter((t) => t.side === side);
      for (let i = 1; i < row.length; i++) expect((row[i].lx ?? row[i].x) - (row[i - 1].lx ?? row[i - 1].x)).toBeGreaterThanOrEqual(24);
    }
    for (const t of tight.ticks) { expect(t.lx ?? t.x).toBeLessThanOrEqual(100); expect(t.x).toBe(tight.ticks.find((u) => u.key === t.key)!.x); }
  });
  it('v0.12.1 a label drawn right-aligned at the edge keeps its neighbour half a label further off', () => {
    // iPad Crew Control (S1027 DE3020): now 00:00, must land by 02:00, report 03:00, earliest 03:55, departs 04:00.
    const lay = reachLayout({ ...spec, now: 0, mustLandBy: 120, report: 180, departure: 240, earliestArrival: 235, gapMin: 115 });
    const above = lay.ticks.filter((t) => t.side === 'above');
    const dep = above.find((t) => t.key === 'dep')!;
    const report = above.find((t) => t.key === 'report')!;
    expect(dep.lx!).toBeGreaterThan(92);
    expect(dep.lx! - report.lx!).toBeGreaterThanOrEqual(36);
  });
  it('lays a timeline out on the same scale', () => {
    const tl: TimelineSpec = { from: 0, to: 600, marks: [{ t: 0, label: 'Fault' }, { t: 540, label: 'Repaired', tone: 'good' }], spans: [{ from: 0, to: 540, label: 'Repair', tone: 'bad' }] };
    const lay = timelineLayout(tl);
    expect(lay.ticks).toHaveLength(2);
    expect(lay.spans[0].x1).toBeGreaterThan(lay.spans[0].x0);
  });
});

describe('card actions and banners', () => {
  it('maps modal actions to our modal specs and tabs', () => {
    const g = newGame();
    expect(actionTarget(g, { id: 'cc', label: 'x', open: { modal: 'crewControl', id: 'f1' } })).toEqual({ modal: { kind: 'crewControl', flightId: 'f1' } });
    expect(actionTarget(g, { id: 'h', label: 'x', open: { modal: 'hire', id: 'CPT' } })).toEqual({ modal: { kind: 'hire', role: 'CPT' } });
    expect(actionTarget(g, { id: 'h', label: 'x', open: { modal: 'hire', id: 'A330/340' } })).toEqual({ modal: { kind: 'hire', family: 'A330/340' } });
    expect(actionTarget(g, { id: 's', label: 'x', open: { tab: 'finance' } })).toEqual({ nav: { tab: 'finance', view: undefined, sel: undefined } });
    expect(actionTarget(g, { id: 's', label: 'x', open: { modal: 'subcharter', id: 'nope' } })).toBeNull();
    expect(actionTarget(g, { id: 'd', label: 'x', open: { modal: 'decision', id: 'gone' } })).toEqual({ nav: { tab: 'inbox' } });
  });
  it('v0.18: a person opens their own sheet (a person who left: the Crew list)', () => {
    const g = newGame();
    const id = Object.keys(g.crew)[0];
    expect(actionTarget(g, { id: 'p', label: 'x', open: { modal: 'crew', id } } as never)).toEqual({ modal: { kind: 'person', crewId: id } });
    expect(actionTarget(g, { id: 'p', label: 'x', open: { tab: 'crew', sel: { kind: 'crew', id } } } as never)).toEqual({ modal: { kind: 'person', crewId: id } });
    expect(actionTarget(g, { id: 'p', label: 'x', open: { modal: 'crew', id: 'gone' } } as never)).toEqual({ nav: { tab: 'crew', view: 'people' } });
  });
  it('v0.7.2: sale, C-check hub and crew rest actions', () => {
    const g = newGame();
    expect(actionTarget(g, { id: 'sell', label: 'Sale…', open: { modal: 'sell', id: 'a1' } })).toEqual({ modal: { kind: 'sell', aircraftId: 'a1' } });
    expect(actionTarget(g, { id: 'c', label: 'x', open: { modal: 'cCheck', id: 'a1' } })).toEqual({ modal: { kind: 'check', aircraftId: 'a1', checkKind: 'C' } });
    expect(actionTarget(g, { id: 'planCheck', label: 'Plan at Sofia', open: { modal: 'check', id: 'a1' } })).toEqual({ modal: { kind: 'check', aircraftId: 'a1', checkKind: 'C' } });
    expect(actionTarget(g, { id: 'planCheck', label: 'Plan check', open: { modal: 'check', id: 'a1' } })).toEqual({ modal: { kind: 'check', aircraftId: 'a1' } });
    expect(actionTarget(g, { id: 'refit', label: 'Plan crew rest', open: { modal: 'refit', id: 'a1' } })).toEqual({ modal: { kind: 'refit', aircraftId: 'a1', section: 'rest' } });
    // v0.7.3 the cabin rest card's 'Plan a lower-deck module' picks that refit.
    expect(actionTarget(g, { id: 'refit', label: 'Plan a lower-deck module', open: { modal: 'refit', id: 'a1' } })).toEqual({ modal: { kind: 'refit', aircraftId: 'a1', section: 'rest', restOption: 'ldmcr' } });
  });
  it('tones the CREW SHORTAGE banner by the ladder stage', () => {
    expect(crewBanner(undefined, 30)).toBeNull();
    expect(crewBanner('amber', 30)).toBe('amber');
    expect(crewBanner('amber', 10)).toBe('red');
    expect(crewBanner('red', 30)).toBe('red');
  });
});

describe('v0.7.1 fix round 1: plain-language helpers', () => {
  const reach: ReachSpec = { from: 'LIS', to: 'DUS', now: 0, mustLandBy: 6 * HOUR, report: 7 * HOUR, departure: 8 * HOUR, earliestArrival: 5 * HOUR + 15, legs: [{ no: 'TP 1342', airline: 'TAP', from: 'LIS', to: 'DUS', dep: 2 * HOUR, arr: 5 * HOUR + 15 }], gapMin: -45 };
  it('reads amber, not green, when the ride lands in time but the day would run too long', () => {
    expect(reachVerdict(reach)).toBe('The earliest flight lands with 45 min to spare');
    expect(reachVerdict(reach, true)).toBe('The earliest flight lands with 45 min to spare, but the day would then run too long');
    expect(reachTone(reach, true)).toBe('warn');
    expect(reachTone({ ...reach, gapMin: 30 }, true)).toBe('bad');
    expect(reachLimited({ why: 'Your free captains are in Lisbon: flown in the same day their day would be too long, and after a night\'s rest they report too late.', terms: ['deadhead'] })).toBe(true);
    expect(reachLimited({ why: 'Your free captains are in Lisbon and the earliest they can land is 11:40.', terms: ['deadhead'] })).toBe(false);
  });
  it('keeps only the tail of a decision body the card already tells', () => {
    const card = { what: 'LO5102 has no pilots', why: 'Your free captains are in Lisbon.', hurt: { text: 'Yes: 306 passengers' } } as never as Parameters<typeof decisionBodyTail>[1];
    expect(decisionBodyTail('LO5102 has no pilots. Your free captains are in Lisbon. Yes: 306 passengers. It has been waiting 2h 00m at Warsaw.', card)).toBe('It has been waiting 2h 00m at Warsaw.');
    expect(decisionBodyTail('LO5102 has been waiting 2h at Warsaw: no legal CPT can take it.', card)).toBe('LO5102 has been waiting 2h at Warsaw: no legal CPT can take it.');
    expect(decisionBodyTail('anything', null)).toBe('anything');
    // Round 4: the gate decision writes the WHAT without ' for AWQ102' and the hurt as prose (no 'Yes: ').
    const ooh = { what: 'Ana Silva (captain) is out of hours for AWQ102', why: "Ana's day would run 12:32; the limit is 12:30.", hurt: { text: 'Yes: 108 passengers, ~19.5 h late, $19K penalty' } } as never as Parameters<typeof decisionBodyTail>[1];
    expect(decisionBodyTail("Ana Silva (captain) is out of hours. Ana's day would run 12:32; the limit is 12:30. 108 passengers, ~19.5 h late, $19K penalty. It has been waiting 2h 00m at Cagliari.", ooh)).toBe('It has been waiting 2h 00m at Cagliari.');
    // The extra-rotation card's WHY is the whole body: nothing is left to show twice.
    const body = 'MAN–ORY–MAN on 29 Mar, off blocks 17:00 local: 2.5 BH, paid only above the 55 hours guaranteed that month.';
    expect(decisionBodyTail(body, { what: 'Client asks for an extra rotation', why: body, hurt: { text: '$1.2K maintenance' } } as never as Parameters<typeof decisionBodyTail>[1])).toBe('');
  });
  it('shows one reason per person: a single location line, nothing the root cause already says', () => {
    const busy = { code: 'busy' as const, text: 'busy on DE3000 to Budapest until 16:50', all: ['On another trip until 28 Apr', 'Overlaps another duty', 'At VCE, not CMN', 'At CMN, not LIS', 'Short of rest (8:00 of 10:00)'] };
    expect(moreReasons(busy)).toEqual(['Short of rest (8:00 of 10:00)']);
    const place = { code: 'place' as const, text: 'in Venice, landing 11:40 at the earliest', all: ['At VCE, not CMN', 'At CMN, not LIS', 'FDP 12:10 > 11:00'] };
    expect(moreReasons(place)).toEqual(['FDP 12:10 > 11:00']);
    const rest = { code: 'rest' as const, text: 'resting until 09:10', all: ['Rest 7:30 of 10:00', 'At VCE, not CMN', 'At CMN, not LIS', 'At VCE, not CMN'] };
    expect(moreReasons(rest)).toEqual(['Rest 7:30 of 10:00', 'At VCE, not CMN']);
  });
  it('measures the rest gauge now on the crew card, dropping the by once complete', () => {
    const spec = { id: 'rest' as const, label: 'Rest', value: 600, limit: 600, unit: 'hm' as const, text: '10:00 of 10:00', tone: 'good' as const, by: 150 };
    const resting = restNow(spec, 0);
    expect(resting.text).toBe('7:30 of 10:00');
    expect(resting.by).toBe(150);
    expect(resting.tone).toBe('warn');
    expect(resting.value).toBe(450);
    // v0.14.1 (merge) a finished rest reads the rest really taken (started at 150 − 600), never '10:00 of 10:00'.
    expect(restNow(spec, 200)).toMatchObject({ text: '10:50 · min 10:00', value: 600, tone: 'good', by: undefined });
    expect(restNow(spec, 150 + 11 * 60 + 30)).toMatchObject({ text: '21:30 · min 10:00' });
    expect(restNow({ ...spec, value: 120, text: '2:00 of 10:00', tone: 'bad' }, 0)).toMatchObject({ text: '7:30 of 10:00', tone: 'warn', by: 150 });
    // a rest between two later duties has not started: left as planned
    expect(restNow({ ...spec, by: 2000 }, 0)).toMatchObject({ by: 2000, text: '10:00 of 10:00' });
    expect(restNow({ ...spec, id: 'fdp' }, 0).text).toBe('10:00 of 10:00');
  });
  it('sends every glossary Show me to a view the screen knows, in its own words', async () => {
    const { glossaryTarget, KNOWN_VIEWS } = await import('./problemLogic');
    const { GLOSSARY } = await import('../../data/glossary');
    for (const e of Object.values(GLOSSARY)) {
      if (!e.where) continue;
      const t = glossaryTarget(e.where);
      if (t.view) expect(KNOWN_VIEWS[t.tab]).toContain(t.view);
      expect(t.label).not.toMatch(/roster$|policies$/);
    }
    expect(glossaryTarget({ tab: 'crew', view: 'roster' })).toEqual({ tab: 'crew', view: 'board', label: 'Crew › Roster board' });
    expect(glossaryTarget({ tab: 'crew', view: 'policies' })).toEqual({ tab: 'company', view: undefined, label: 'Company › Policies' });
    expect(glossaryTarget({ tab: 'map' })).toEqual({ tab: 'map', view: undefined, label: 'Ops Map' });
  });
});

describe('gauge text', () => {
  it('keeps the numbers by the label and moves what they lead up to under the bar (bmxkpj5gvkaz4)', () => {
    expect(splitGaugeText('17:25 of 29:15 before CVE353')).toEqual(['17:25 of 29:15', 'before CVE353']);
    expect(splitGaugeText('6:10 of 10:00 before the next duty')).toEqual(['6:10 of 10:00', 'before the next duty']);
    expect(splitGaugeText('10:50 · min 10:00')).toEqual(['10:50 · min 10:00', '']);
    expect(splitGaugeText('7:30 of 10:00 by 06:00')).toEqual(['7:30 of 10:00 by 06:00', '']);
  });
});
