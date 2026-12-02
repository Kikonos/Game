// v0.26 the player (Funchal offer): "Crew needs qualification to fly there" — expected "Training required". Category C
// airports (EASA AMC1 ORO.FC.105(c)): a captain needs the airport's qualification (a briefing and a simulator day)
// before flying there; the roster only seats qualified captains; signing books it; Train qualifies one; an older
// save gives it to the pilots who already flew there.

import { describe, expect, it } from 'vitest';
import { CAT_C, CAT_C_QUAL, isCatC } from '../../data/catC';
import { acceptOffer } from '../contracts';
import { feasibility } from '../contracts/feasibility';
import { legsOffer, newGame, owned } from '../contracts/testkit';
import { DAY, dayStart } from '../core/time';
import { advanceTo } from '../sim';
import { reqChips } from '../../ui/screens/screenLogic';
import { seedAirportQuals } from './airportQual';
import { trainCrew } from './hr';

const fncCaptains = (g: ReturnType<typeof newGame>) =>
  Object.values(g.flights).filter((f) => f.to === 'FNC' || f.from === 'FNC').flatMap((f) => f.crewIds).map((id) => g.crew[id]).filter((c) => c?.role === 'CPT');

describe('Category C airports (v0.26)', () => {
  it('Funchal, Innsbruck and Kathmandu are Category C; Lisbon is not', () => {
    for (const c of ['FNC', 'INN', 'KTM']) expect(isCatC(c), c).toBe(true);
    expect(isCatC('LIS')).toBe(false);
    expect(Object.keys(CAT_C).length).toBeGreaterThanOrEqual(3);
  });

  it('the offer says training is required; signing books the simulator; only qualified captains fly it', () => {
    const g = newGame(3);
    const ac = owned(g);
    const dep = dayStart(g.now) + 4 * DAY + 9 * 60;
    const o = legsOffer(g, [['LIS', 'FNC', dep], ['FNC', 'LIS', dep + 4 * 60]]);
    expect(reqChips(o.requirements, o.pattern).map((c) => c.label)).toContain('Training required: Funchal');
    const rep = feasibility(g, o.id, ac.id);
    expect(rep.checks.find((c) => c.label.startsWith('Training required: Funchal'))?.level).toBe('warn');
    const cash = g.company.cash;
    expect(acceptOffer(g, o.id, [ac.id]).ok).toBe(true);
    const booked = g.training.filter((t) => t.kind === 'airport' && t.airport === 'FNC');
    expect(booked.length).toBeGreaterThanOrEqual(2);
    expect(booked.every((t) => t.cost === CAT_C_QUAL.cost && t.end - t.start === DAY)).toBe(true);
    expect(g.messages.some((m) => /^Funchal qualification booked: \d captains$/.test(m.title))).toBe(true);
    expect(g.company.cash).toBeLessThan(cash);
    advanceTo(g, dep - 60);
    const caps = fncCaptains(g);
    expect(caps.length).toBeGreaterThan(0);
    for (const c of caps) expect(c.airports).toContain('FNC');
  });

  it('Train: a captain qualifies for an airport in a day at the simulator; not twice; not a first officer', () => {
    const g = newGame(3);
    const cpt = Object.values(g.crew).find((c) => c.role === 'CPT')!;
    const fo = Object.values(g.crew).find((c) => c.role === 'FO')!;
    expect(trainCrew(g, fo.id, 'airport', fo.ratings[0], 'INN').ok).toBe(false);
    expect(trainCrew(g, cpt.id, 'airport', cpt.ratings[0], 'LIS').ok).toBe(false);
    const r = trainCrew(g, cpt.id, 'airport', cpt.ratings[0], 'INN');
    expect(r.ok && r.msg).toMatch(/Innsbruck qualification/);
    expect(trainCrew(g, cpt.id, 'airport', cpt.ratings[0], 'INN').ok).toBe(false);
    advanceTo(g, dayStart(g.now) + 2 * DAY + 60);
    expect(g.crew[cpt.id].airports).toEqual(['INN']);
    expect(trainCrew(g, cpt.id, 'airport', cpt.ratings[0], 'INN').ok).toBe(false);
  });

  it('the simulator is at home: a captain away is not booked on signing, and Train says to book it once home', () => {
    const g = newGame(3);
    const ac = owned(g);
    const caps = Object.values(g.crew).filter((c) => c.role === 'CPT');
    const away = caps[0];
    away.loc = 'MAD';
    const r = trainCrew(g, away.id, 'airport', away.ratings[0], 'INN');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/away in Madrid: book it once home/);
    const dep = dayStart(g.now) + 4 * DAY + 9 * 60;
    const o = legsOffer(g, [['LIS', 'FNC', dep], ['FNC', 'LIS', dep + 4 * 60]]);
    expect(acceptOffer(g, o.id, [ac.id]).ok).toBe(true);
    const booked = g.training.filter((t) => t.kind === 'airport' && t.airport === 'FNC');
    expect(booked.length).toBeGreaterThan(0);
    expect(booked.some((t) => t.crewId === away.id)).toBe(false);
  });

  it('signing books the simulator on a working day in the week before the first leg there, never on a day off (REVIEW-engine 2)', async () => {
    const { isOff } = await import('./dayPlan');
    const g = newGame(3);
    const ac = owned(g);
    const dep = dayStart(g.now) + 20 * DAY + 9 * 60;
    // Every captain is off the two days before the trip: the training department picks another day.
    const caps = Object.values(g.crew).filter((c) => c.role === 'CPT');
    const o = legsOffer(g, [['LIS', 'FNC', dep], ['FNC', 'LIS', dep + 4 * 60]]);
    expect(acceptOffer(g, o.id, [ac.id]).ok).toBe(true);
    const booked = g.training.filter((t) => t.kind === 'airport' && t.airport === 'FNC');
    expect(booked.length).toBeGreaterThanOrEqual(2);
    for (const t of booked) {
      expect(t.start).toBeLessThan(dayStart(dep));
      expect(t.start).toBeGreaterThanOrEqual(dayStart(dep) - 7 * DAY);
      expect(isOff(g, t.crewId, t.start + 12 * 60)).toBe(false);
    }
    expect(caps.length).toBeGreaterThan(0);
    expect(g.messages.some((m) => /simulator day (on|between) /.test(m.body))).toBe(true);
    advanceTo(g, dep - 60);
    for (const c of fncCaptains(g)) expect(c.airports).toContain('FNC');
  });

  it('with the captains qualified the chip is green and the check ok; short, it says how many go to the sim (REVIEW-ui 4-6)', () => {
    const g = newGame(3);
    const ac = owned(g);
    const dep = dayStart(g.now) + 4 * DAY + 9 * 60;
    const o = legsOffer(g, [['LIS', 'FNC', dep], ['FNC', 'LIS', dep + 4 * 60]]);
    const warn = feasibility(g, o.id, ac.id).checks.find((c) => c.label.startsWith('Training required: Funchal'))!;
    expect(warn.label).toMatch(/^Training required: Funchal · \d captains? to the sim \(\$[\d,.]+K?\)$/);
    expect(warn.detail!.length).toBeLessThan(300);
    for (const c of Object.values(g.crew)) if (c.role === 'CPT') c.airports = ['FNC'];
    const chip = reqChips(o.requirements, o.pattern, { g }).find((c) => /Funchal/.test(c.label))!;
    expect(chip.tone).toBe('good');
    expect(chip.label).toMatch(/^Funchal: \d+ captains qualified$/);
    const ok = feasibility(g, o.id, ac.id).checks.find((c) => /Funchal/.test(c.label))!;
    expect(ok.level).toBe('ok');
    // The offer is ok only with as many as signing books (a set and a spare): nobody is booked on signing.
    expect(acceptOffer(g, o.id, [ac.id]).ok).toBe(true);
    expect(g.training.filter((t) => t.kind === 'airport').length).toBe(0);
  });

  it('an older save: pilots who flew to a Category C airport hold it, once', () => {
    const g = newGame(3);
    const cpt = Object.values(g.crew).find((c) => c.role === 'CPT')!;
    const other = Object.values(g.crew).filter((c) => c.role === 'CPT')[1];
    delete g.stats.v026;
    cpt.flown = [{ s: g.now - DAY, e: g.now - DAY + 300, legs: [['X1', 'LIS', 'FNC', g.now - DAY, g.now - DAY + 100, 'operating'], ['X2', 'FNC', 'LIS', g.now - DAY + 150, g.now - DAY + 250, 'operating']] }];
    other.flown = [{ s: g.now - DAY, e: g.now - DAY + 300, legs: [['X3', 'LIS', 'INN', g.now - DAY, g.now - DAY + 100, 'deadhead']], pax: true }];
    seedAirportQuals(g);
    expect(cpt.airports).toEqual(['FNC']);
    expect(other.airports ?? []).toEqual([]);
    cpt.airports = [];
    seedAirportQuals(g);
    expect(cpt.airports).toEqual([]);
  });

  it('an older save: a job into a Category C airport done months ago briefed the pilots rated on its type then (REVIEW-ui 7)', () => {
    const g = newGame(3);
    const ac = owned(g);
    const dep = dayStart(g.now) + 4 * DAY + 9 * 60;
    const o = legsOffer(g, [['LIS', 'FNC', dep], ['FNC', 'LIS', dep + 4 * 60]]);
    expect(acceptOffer(g, o.id, [ac.id]).ok).toBe(true);
    const k = Object.values(g.contracts).find((x) => x.aircraftIds.includes(ac.id) && x.pattern.kind === 'legs' && x.pattern.legs.some((l) => l.to === 'FNC'))!;
    k.status = 'completed';
    for (const c of Object.values(g.crew)) c.airports = [];
    g.training = g.training.filter((t) => t.kind !== 'airport');
    delete g.stats.v026;
    const late = Object.values(g.crew).find((c) => c.role === 'CPT')!;
    late.hired = k.end + DAY;
    seedAirportQuals(g);
    const caps = Object.values(g.crew).filter((c) => c.role === 'CPT' && c.id !== late.id && c.ratings.some((r) => r === (ac.typeId && g.crew[c.id].ratings[0])));
    expect(caps.some((c) => c.airports?.includes('FNC'))).toBe(true);
    expect(late.airports ?? []).toEqual([]);
  });
});
