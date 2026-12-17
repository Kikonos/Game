// Debug round (Dec 2026), Hajj Airlift at its start: 'duty dugg lists missing ticket fny' (eight duties). The roster run
// bought a trip's ticket home and the next trip it planned for the same crew dropped it (CrewPlan.drop), but the crew
// index's ticket → duty map does not know tickets bought in the same run, so the duty kept listing the ticket.

import { describe, expect, it } from 'vitest';
import { createScenario } from '../scenario';

describe('a ticket dropped in the roster run that bought it', () => {
  it('Hajj Airlift starts with no duty listing a ticket that is gone', () => {
    const g = createScenario('hajjAirlift');
    const gone = Object.values(g.duties).flatMap((d) => d.deadheadIds.filter((id) => !g.flights[id]).map((id) => `${d.id}:${id}`));
    expect(gone).toEqual([]);
  }, 60_000);
});
