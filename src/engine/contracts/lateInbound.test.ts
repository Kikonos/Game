// v0.30.1 (summerSurge scenario, EC-LRC LS1040 / ISQ229) a Manchester base signed with the aircraft still on its way
// back from the Caribbean: the empty SFJ–MAN waits for the ferry crew's rest and lands 06:11, the first wave was due
// out at 05:00. Feasibility reads the move from the landing (on time); the plan showed LS1040 at 05:00, before the
// aircraft landed (ac-plan-overlap), until the gate moved it. Fixture: the scenario at 11 Jun 2027 04:00, before o463.

import { readFileSync } from 'node:fs';
import LZString from 'lz-string';
import { describe, expect, it } from 'vitest';
import { flightsOf } from '../core/entities';
import { typeOf } from '../core/perf';
import { deserialize } from '../save';
import { acceptOffer } from '.';

describe('v0.30.1 a job signed with the aircraft arriving late', () => {
  it('the first wave is planned behind the empty leg in, and the signing line says it starts late', () => {
    const g = deserialize(LZString.decompressFromBase64(readFileSync(new URL('../fixtures/save-v0301-summersurge-lrc.lz.txt', import.meta.url), 'utf8'))!);
    const ac = Object.values(g.fleet).find((a) => a.reg === 'EC-LRC')!;
    const r = acceptOffer(g, 'o463', [ac.id]);
    if (!r.ok) throw new Error(r.error);
    const k = r.data!.contractId;
    const turn = typeOf(ac.typeId).turnMin;
    const legs = flightsOf(g, ac.id).filter((f) => f.status === 'scheduled' || f.status === 'enroute');
    for (let i = 1; i < legs.length; i++) expect(legs[i].std, `${legs[i].no} after ${legs[i - 1].no}`).toBeGreaterThanOrEqual(legs[i - 1].sta + turn);
    const first = legs.filter((f) => f.contractId === k && f.kind === 'revenue')[0];
    const inbound = legs[legs.indexOf(first) - 1];
    expect(inbound.to).toBe(first.from);
    expect(first.std).toBe(inbound.sta + turn);
    expect(first.schedStd).toBeLessThan(first.std);
    const msg = g.messages.find((m) => m.title.startsWith('Signed') && m.ref?.id === k);
    expect(msg?.body).toContain(`Starts late: ${first.no}`);
  }, 60_000);
});
