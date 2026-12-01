// v0.6 (UPDATE-0.6.md §C2): governments mostly pay late (RESEARCH §4.3: 30–90 days).

import { describe, expect, it } from 'vitest';
import { BAL } from '../core/balance';
import { invoice } from '../core/ledger';
import { DAY } from '../core/time';
import { newGame } from './testkit';

describe('payers', () => {
  it('governments of higher-risk countries are late in about half of 1,000 invoices, 20–75 days (v0.26)', () => {
    const g = newGame(5);
    // v0.25 by country risk: a low-risk state (the EU, the UK, North America ...) mostly pays on time.
    const gov = Object.values(g.clients).find((c) => c.kind === 'government' && c.risk === 'high')!;
    expect(gov, 'a higher-risk government in the game').toBeDefined();
    expect(gov.payReliability).toBe(0.45);
    let late = 0;
    for (let i = 0; i < 1000; i++) {
      const r = invoice(g, { clientId: gov.id, contractId: null, desc: 'Test', amount: 1000, cat: 'charterRevenue', dueDays: 30 });
      const days = (r.payAt - r.due) / DAY;
      if (days > BAL.graceDays) {
        late++;
        expect(days).toBeGreaterThanOrEqual(20);
        expect(days).toBeLessThanOrEqual(75);
      }
    }
    expect(late / 1000).toBeGreaterThanOrEqual(0.45);
    expect(late / 1000).toBeLessThanOrEqual(0.65);
  });
});
