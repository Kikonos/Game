// v0.26 the player: "I always have a ton of receivables overdue from late payers, reduce late paying significantly
// but not all the way, I like the challenge". Most clients pay within terms, a minority late, a rare few very late;
// an older save's clients pay as new ones do (once), and the offer still shows a late payer.

import { describe, expect, it } from 'vitest';
import { invoice } from '../core/ledger';
import { DAY } from '../core/time';
import type { Client } from '../core/types';
import { payChip, riskChips } from '../../ui/screens/screenLogic';
import { PAY, retunePay } from './payRisk';
import { loadRelations } from './relations';
import { newGame } from './testkit';

describe('late payers (v0.26)', () => {
  it('across a new game\'s clients: about 9 in 10 invoices on time, very late (30+ days) rare', () => {
    const g = newGame(7);
    const cls = Object.values(g.clients).filter((c) => !c.id.startsWith('cn'));
    let n = 0, late = 0, very = 0;
    for (const c of cls) for (let i = 0; i < 20; i++) {
      const r = invoice(g, { clientId: c.id, contractId: null, desc: 'Test', amount: 1000, cat: 'charterRevenue', dueDays: 14 });
      const d = (r.payAt - r.due) / DAY;
      n++;
      if (d > 0) late++;
      if (d >= 30) very++;
    }
    expect(late / n).toBeGreaterThan(0.04);
    expect(late / n).toBeLessThan(0.16);
    expect(very / n).toBeLessThan(0.03);
  });

  it('an older save: a client on the v0.25 figures is retuned once and its open invoices come in by its new latest', () => {
    const g = newGame(7);
    const c = Object.values(g.clients).find((x) => x.kind === 'government' && x.risk === 'low')!;
    c.payReliability = 0.85;
    c.lateDays = [0, 15];
    const r = invoice(g, { clientId: c.id, contractId: null, desc: 'Old', amount: 1000, cat: 'charterRevenue', dueDays: 7 });
    r.payAt = r.due + 80 * DAY;
    loadRelations(g);
    expect(c.payReliability).toBe(PAY.governmentLow.payReliability);
    expect(c.lateDays).toEqual(PAY.governmentLow.lateDays);
    expect(r.payAt).toBe(Math.max(g.now + DAY, r.due + 12 * DAY));
    // A second load changes nothing (no new figure repeats an old one).
    const before = JSON.stringify(g.clients);
    loadRelations(g);
    expect(JSON.stringify(g.clients)).toBe(before);
    const olds = new Set(['0.92:3:12', '0.7:7:40', '0.85:0:15', '0.2:25:90', '0.85:5:20', '0.4:15:60', '0.8:5:25', '0.9:3:15', '0.75:5:30', '0.95:2:10', '0.88:5:20']);
    for (const p of Object.values(PAY)) expect(olds.has(`${p.payReliability}:${p.lateDays[0]}:${p.lateDays[1]}`)).toBe(false);
    // A route partner keeps its agreed terms.
    const partner = { id: 'cnX', payReliability: 0.85, lateDays: [5, 20] } as unknown as Client;
    expect(retunePay(partner)).toBe(false);
    expect(partner.payReliability).toBe(0.85);
  });

  it('a save straight from v0.24 (no risk tier yet): the tier is seeded and its open invoices come in on the new terms too', () => {
    // REVIEW-fun 1: the raw Chevron save had PT MFA's $326K paid 88 days late after the load.
    const g = newGame(7);
    const c = Object.values(g.clients).find((x) => x.kind === 'government' && x.risk === 'low')!;
    const a = Object.values(g.clients).find((x) => x.kind === 'airline' && x.risk === 'high')!;
    for (const [x, rel, late] of [[c, 0.2, [25, 90]], [a, 0.7, [7, 40]]] as const) {
      delete x.risk;
      x.payReliability = rel;
      x.lateDays = [late[0], late[1]];
    }
    const r = invoice(g, { clientId: c.id, contractId: null, desc: 'Old', amount: 326000, cat: 'charterRevenue', dueDays: 7 });
    r.payAt = r.due + 88 * DAY;
    const ra = invoice(g, { clientId: a.id, contractId: null, desc: 'Old', amount: 1000, cat: 'charterRevenue', dueDays: 7 });
    ra.payAt = ra.due + 3 * DAY;
    loadRelations(g);
    expect(c.risk).toBe('low');
    expect(c.payReliability).toBe(PAY.governmentLow.payReliability);
    expect(r.payAt).toBe(Math.max(g.now + DAY, r.due + PAY.governmentLow.lateDays[1] * DAY));
    expect(g.queue.some((e) => e.type === 'payment' && e.id === r.id && e.t === r.payAt)).toBe(true);
    // Already inside its new latest: left alone.
    expect(ra.payAt).toBe(ra.due + 3 * DAY);
    // Once: a second load changes nothing.
    const before = JSON.stringify(g.finance.receivables);
    loadRelations(g);
    expect(JSON.stringify(g.finance.receivables)).toBe(before);
  });

  it('the offer shows the pay record: nothing for a good payer, a warning for a sometimes-late one, Late payer for the worst', () => {
    expect(payChip({ ...PAY.airlineLow, level: 'new' })).toBeNull();
    expect(payChip({ ...PAY.airlineHigh, level: 'new' })).toMatchObject({ label: 'Pays late sometimes', tone: 'warn' });
    expect(payChip({ ...PAY.governmentHigh, level: 'new' })).toMatchObject({ label: 'Late payer', tone: 'bad' });
    expect(payChip({ ...PAY.governmentHigh, level: 'new' })!.tip).toBe('About 6 in 10 invoices are paid late, 20–75 days after the due date');
    // A trusted client pays better (+0.10): a sometimes-late airline becomes a good payer.
    expect(payChip({ ...PAY.airlineHigh, level: 'trusted' })).toBeNull();
    const chips = riskChips({ payment: 0.55, disruption: 0, politics: 0, permit: 0 }, { ...PAY.governmentHigh, level: 'new' });
    expect(chips.map((x) => x.label)).toEqual(['Late payer']);
  });
});
