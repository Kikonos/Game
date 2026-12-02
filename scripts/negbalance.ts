// v0.26 negotiation balance: real generated offers, each haggled in its own copy of the game by a counter policy, at
// four relationship bands (the client's relation score set to −30 poor, 0 neutral, 35 good, 70 partner).
// Usage: npx tsx scripts/negbalance.ts [seeds=40]
// Value of a deal = its real revenue over signing outright at the asking price: the signed price with the terms at
// their real money on the job (MGH against the planned hours, positioning against the aircraft's own empty legs,
// softer cancellation at the expected penalty); a lost deal = 0; accepting outright = 1.

import { askingPrice, counterOffer, feasibilityAll } from '../src/engine/contracts';
import { negBasis, negProfile, proposalRatio, riskBand, termOptions, type NegBasis, type NegTerms } from '../src/engine/contracts/negotiation';
import { generateOffer } from '../src/engine/contracts/offers';
import { levelFor } from '../src/engine/contracts/relations';
import { newGame, run } from '../src/engine/contracts/testkit';
import type { ContractOffer, GameState } from '../src/engine/core/types';
import { DAY } from '../src/engine/core/time';

type Move = { price: number; terms?: NegTerms } | 'accept';
type Policy = (g: GameState, o: ContractOffer, round: number, b: NegBasis) => Move;

const snap = (o: ContractOffer, v: number) => (o.product.kind === 'wet' ? Math.round(v / 5) * 5 : Math.round(v / 1000) * 1000);
const baseOf = (o: ContractOffer) => o.counter?.base ?? askingPrice(o);

/** What the player reads: good tells minus bad ones. */
const read = (g: GameState, o: ContractOffer) => {
  const p = negProfile(g, o);
  return { p, score: p.tells.filter((t) => t.tone === 'good').length - p.tells.filter((t) => t.tone === 'bad').length };
};

/** The highest 2.5 % step (above `from`) whose meter reads at most `max` in the middle. */
const byMeter = (g: GameState, o: ContractOffer, b: NegBasis, max: number, from: number, terms?: NegTerms): number | null => {
  let best: number | null = null;
  for (let s = 1; s <= 16; s++) {
    const price = snap(o, baseOf(o) * (1 + 0.025 * s));
    if (price <= from) continue;
    if (riskBand(g, o, price, terms, b).mid <= max) best = price;
    else break;
  }
  return best;
};

const POLICIES: Record<string, Policy> = {
  // A smart player: reads the tells and the meter, takes a fair answer, never asks as much again after a no.
  smart: (g, o, round, b) => {
    const { p, score } = read(g, o);
    const max = p.style === 'rush' ? 0.2 : score >= 2 ? 0.16 : score >= 0 ? 0.12 : 0.08;
    if (round === 1) {
      const terms: NegTerms | undefined = score >= 1 && termOptions(o).cancel ? { cancel: 1 } : undefined;
      const price = byMeter(g, o, b, max, 0, terms);
      return price ? { price, terms } : 'accept';
    }
    const k = o.counter!;
    if (k.result !== 'halfway' || (k.mood ?? 0) < 0.35) return 'accept';
    const mid = snap(o, ((k.theirs?.price ?? baseOf(o)) + k.price) / 2);
    return mid > (k.theirs?.price ?? 0) && riskBand(g, o, mid, k.terms, b).mid <= max ? { price: mid, terms: k.terms } : 'accept';
  },
  // The review's exploit: step up until the meter leaves 'Safe', step back once, take what comes.
  probe: (g, o, round, b) => {
    if (round > 1) return 'accept';
    const price = byMeter(g, o, b, 0.06, 0);
    return price ? { price } : 'accept';
  },
  // A safe nudge: +5 % once, then take what is offered.
  nudge: (_g, o, round) => (round === 1 ? { price: snap(o, baseOf(o) * 1.05) } : 'accept'),
  // Stubborn: +15 %, and the same again after any answer.
  stubborn: (_g, o, round) => (round === 1 ? { price: snap(o, baseOf(o) * 1.15) } : o.counter!.result === 'threat' ? 'accept' : { price: Math.max(o.counter!.price, (o.counter!.theirs?.price ?? 0) + 5) }),
  // The review's free lunch: −5 % with more guaranteed hours (wet only; others accept outright).
  mghDeal: (_g, o, round) => (round === 1 && termOptions(o).mgh ? { price: snap(o, baseOf(o) * 0.95), terms: { mgh: 1 } } : 'accept'),
  // Greedy: +30 % and keep pushing every round.
  greedy: (_g, o, round) => {
    if (round === 1) return { price: snap(o, baseOf(o) * 1.3) };
    const k = o.counter!;
    return { price: Math.max(snap(o, baseOf(o) * 1.3), (k.theirs?.price ?? baseOf(o)) + (o.product.kind === 'wet' ? 50 : 5000)) };
  },
  // Random: a random step each round, sometimes takes what is offered.
  random: (g, o, round) => {
    const h = (o.id.charCodeAt(o.id.length - 1) * 31 + round * 17 + Math.floor(g.now)) % 100;
    if (round > 1 && h < 45) return 'accept';
    return { price: Math.max(snap(o, baseOf(o) * (1 + 0.025 * (1 + (h % 12)))), (o.counter?.theirs?.price ?? 0) + (o.product.kind === 'wet' ? 10 : 1000)) };
  },
};

const BANDS = { poor: -30, neutral: 0, good: 35, partner: 70 } as const;
type Band = keyof typeof BANDS;

interface Res { value: number; outcome: string; style: string; walked: boolean }

function negotiate(g0: GameState, offerId: string, aircraftId: string, pol: Policy, rel: number): Res {
  const g = structuredClone(g0);
  const o = g.offers[offerId];
  const c = g.clients[o.clientId];
  c.relation = rel;
  if (rel >= 55) c.jobs = Math.max(c.jobs ?? 0, 5);
  c.level = undefined;
  c.level = levelFor(g, c, undefined);
  const style = negProfile(g, o).style;
  const b = negBasis(g, o, aircraftId);
  let outcome = '';
  for (let round = 1; round <= 3; round++) {
    const mv = pol(g, o, round, b);
    if (mv === 'accept') break;
    const r = counterOffer(g, o.id, mv.price, [aircraftId], { terms: mv.terms });
    if (!r.ok) break;
    if (o.status === 'countered') run(g, o.counter!.replyAt + 1);
    outcome = (outcome ? outcome + '>' : '') + (o.counter!.result ?? o.status);
    if (o.status !== 'open') break;
  }
  const k = o.counter;
  if (o.status === 'accepted') {
    const signed = k?.result === 'accepted' ? { price: k.price, terms: k.terms } : { price: k?.theirs?.price ?? askingPrice(o), terms: k?.theirs?.terms };
    return { value: k ? proposalRatio(o, signed.price, signed.terms, b) : 1, outcome, style, walked: false };
  }
  if (o.status === 'open') {
    // Take what is on the table (their answer, or the asking price after a firm no).
    return { value: k?.table && k.theirs ? proposalRatio(o, k.theirs.price, k.theirs.terms, b) : 1, outcome: outcome + '>took', style, walked: false };
  }
  return { value: 0, outcome: outcome || o.status, style, walked: /walked/.test(outcome) };
}

const seeds = Number(process.argv[2] ?? 40);
const all: Record<string, Record<Band, Res[]>> = Object.fromEntries(Object.keys(POLICIES).map((k) => [k, { poor: [], neutral: [], good: [], partner: [] }]));
for (let s = 1; s <= seeds; s++) {
  const g = newGame(1000 + s);
  run(g, g.now + 2 * DAY);
  // The opening market plus a few rush jobs.
  for (const a of ['aogCover', 'adhoc', 'aogCover'] as const) generateOffer(g, a, {});
  const open = Object.values(g.offers).filter((o) => o.status === 'open' && o.product.kind !== 'dry' && !o.call);
  for (const o of open) {
    const fit = feasibilityAll(g, o.id).find((r) => r.level !== 'no');
    if (!fit) continue;
    for (const [name, pol] of Object.entries(POLICIES)) for (const [band, rel] of Object.entries(BANDS) as [Band, number][]) all[name][band].push(negotiate(g, o.id, fit.aircraftId, pol, rel));
  }
}

const pct = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
const line = (rs: Res[]) => {
  const n = rs.length;
  const mean = rs.reduce((s, r) => s + r.value, 0) / Math.max(1, n);
  const lost = rs.filter((r) => r.value === 0).length;
  const walked = rs.filter((r) => r.walked).length;
  const won = rs.filter((r) => r.value > 0).map((r) => r.value).sort((a, b) => a - b);
  const q = (p: number) => won[Math.min(won.length - 1, Math.floor(p * won.length))] ?? 1;
  return `n=${n} mean ${pct(mean - 1).padStart(6)} lost ${((100 * lost) / Math.max(1, n)).toFixed(1).padStart(4)}% walked ${((100 * walked) / Math.max(1, n)).toFixed(1).padStart(4)}% | won p50 ${pct(q(0.5) - 1)} p90 ${pct(q(0.9) - 1)}`;
};
for (const [name, bands] of Object.entries(all)) {
  console.log(`${name}`);
  for (const [band, rs] of Object.entries(bands)) console.log(`  ${band.padEnd(8)} ${line(rs)}`);
  const rs = Object.values(bands).flat();
  const byStyle: Record<string, Res[]> = {};
  for (const r of rs) (byStyle[r.style] ??= []).push(r);
  console.log('  styles   ' + Object.entries(byStyle).map(([st, x]) => `${st} n${x.length} ${pct(x.reduce((s, r) => s + r.value, 0) / x.length - 1)}`).join(' · '));
}
