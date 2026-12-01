// v0.26 negotiation balance: real generated offers, each haggled in its own copy of the game by a counter policy.
// Usage: npx tsx scripts/negbalance.ts [seeds=40]
// Value of a deal = signed price / asking price (+ the traded terms' weight); a lost deal = 0; accepting outright = 1.

import { askingPrice, counterOffer, feasibilityAll } from '../src/engine/contracts';
import { negProfile, termOptions, termsWeight, type NegTerms } from '../src/engine/contracts/negotiation';
import { generateOffer } from '../src/engine/contracts/offers';
import { newGame, run } from '../src/engine/contracts/testkit';
import type { ContractOffer, GameState } from '../src/engine/core/types';
import { DAY } from '../src/engine/core/time';

type Policy = (g: GameState, o: ContractOffer, round: number) => { price: number; terms?: NegTerms } | 'accept';

const snap = (o: ContractOffer, v: number) => (o.product.kind === 'wet' ? Math.round(v / 5) * 5 : Math.round(v / 1000) * 1000);

/** What the player reads: good tells minus bad ones. */
const read = (g: GameState, o: ContractOffer) => {
  const p = negProfile(g, o);
  return { p, score: p.tells.filter((t) => t.tone === 'good').length - p.tells.filter((t) => t.tone === 'bad').length };
};

const POLICIES: Record<string, Policy> = {
  // A smart player: reads the tells, pushes harder on a rush client, takes a fair answer, pushes once more when keen.
  smart: (g, o, round) => {
    const base = o.counter?.base ?? askingPrice(o);
    const { p, score } = read(g, o);
    if (round === 1) {
      const pct = p.style === 'rush' ? 0.3 : score >= 2 ? 0.175 : score >= 1 ? 0.15 : score >= 0 ? 0.1 : 0.05;
      const opt = termOptions(o);
      const terms: NegTerms | undefined = score >= 1 && opt.cancel ? { cancel: 1 } : undefined;
      return { price: snap(o, base * (1 + pct)), terms };
    }
    const k = o.counter!;
    if (k.result === 'threat' || k.result === 'condition' || round > 2) return 'accept';
    if ((k.result === 'halfway' || k.result === 'refused') && (k.mood ?? 0) >= 0.4 && score >= 0) return { price: snap(o, ((k.theirs?.price ?? base) + k.price) / 2 + (o.product.kind === 'wet' ? 5 : 1000)), terms: k.terms };
    return 'accept';
  },
  // A safe nudge: +5 % once, then take what is offered.
  nudge: (_g, o, round) => (round === 1 ? { price: snap(o, (o.counter?.base ?? askingPrice(o)) * 1.05) } : 'accept'),
  // Greedy: +30 % and keep pushing every round.
  greedy: (_g, o, round) => {
    const base = o.counter?.base ?? askingPrice(o);
    if (round === 1) return { price: snap(o, base * 1.3) };
    const k = o.counter!;
    return { price: Math.max(snap(o, base * 1.3), (k.theirs?.price ?? base) + (o.product.kind === 'wet' ? 50 : 5000)) };
  },
  // Random: a random step each round, sometimes takes what is offered.
  random: (g, o, round) => {
    const base = o.counter?.base ?? askingPrice(o);
    const h = (o.id.charCodeAt(o.id.length - 1) * 31 + round * 17 + Math.floor(g.now)) % 100;
    if (round > 1 && h < 45) return 'accept';
    return { price: Math.max(snap(o, base * (1 + 0.025 * (1 + (h % 12)))), (o.counter?.theirs?.price ?? 0) + (o.product.kind === 'wet' ? 10 : 1000)) };
  },
};

interface Res { value: number; outcome: string; style: string; arch: string }

function negotiate(g0: GameState, offerId: string, aircraftId: string, pol: Policy): Res {
  const g = structuredClone(g0);
  const o = g.offers[offerId];
  const style = negProfile(g, o).style;
  const base = askingPrice(o);
  let outcome = '';
  for (let round = 1; round <= 3; round++) {
    const mv = pol(g, o, round);
    if (mv === 'accept') break;
    const r = counterOffer(g, o.id, mv.price, [aircraftId], { terms: mv.terms });
    if (!r.ok) break;
    run(g, o.counter!.replyAt + 1);
    outcome = (outcome ? outcome + '>' : '') + (o.counter!.result ?? o.status);
    if (o.status !== 'open') break;
  }
  if (o.status === 'accepted') {
    const k = Object.values(g.contracts).find((c) => c.offerId === o.id);
    const signed = k ? (k.product.kind === 'wet' ? k.product.ratePerBH : k.product.kind === 'charter' ? k.product.price : 0) : 0;
    return { value: signed / base + termsWeight(o.counter?.result === 'accepted' ? o.counter.terms : o.counter?.theirs?.terms), outcome, style, arch: o.archetype };
  }
  if (o.status === 'open') {
    // Take what is on the table (their answer, or the asking price after a firm no).
    const k = o.counter;
    return { value: (k?.table ? askingPrice(o) / base + termsWeight(k.theirs?.terms) : 1), outcome: outcome + '>took', style, arch: o.archetype };
  }
  return { value: 0, outcome: outcome || o.status, style, arch: o.archetype };
}

const seeds = Number(process.argv[2] ?? 40);
const all: Record<string, Res[]> = Object.fromEntries(Object.keys(POLICIES).map((k) => [k, []]));
for (let s = 1; s <= seeds; s++) {
  const g = newGame(1000 + s);
  run(g, g.now + 2 * DAY);
  // The opening market plus a few rush jobs.
  for (const a of ['aogCover', 'adhoc', 'aogCover'] as const) generateOffer(g, a, {});
  const open = Object.values(g.offers).filter((o) => o.status === 'open' && o.product.kind !== 'dry' && !o.call);
  for (const o of open) {
    const fit = feasibilityAll(g, o.id).find((r) => r.level !== 'no');
    if (!fit) continue;
    for (const [name, pol] of Object.entries(POLICIES)) all[name].push(negotiate(g, o.id, fit.aircraftId, pol));
  }
}

const pct = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
for (const [name, rs] of Object.entries(all)) {
  const n = rs.length;
  const mean = rs.reduce((s, r) => s + r.value, 0) / Math.max(1, n);
  const lost = rs.filter((r) => r.value === 0).length;
  const won = rs.filter((r) => r.value > 0).map((r) => r.value).sort((a, b) => a - b);
  const q = (p: number) => won[Math.min(won.length - 1, Math.floor(p * won.length))] ?? 0;
  const sd = Math.sqrt(rs.reduce((s, r) => s + (r.value - mean) ** 2, 0) / Math.max(1, n));
  console.log(`${name.padEnd(7)} n=${n} mean ${pct(mean - 1)} sd ${(sd * 100).toFixed(1)} lost ${((100 * lost) / n).toFixed(1)}% | won: p10 ${pct(q(0.1) - 1)} p50 ${pct(q(0.5) - 1)} p90 ${pct(q(0.9) - 1)} max ${pct((won[won.length - 1] ?? 1) - 1)}`);
  const byStyle: Record<string, Res[]> = {};
  for (const r of rs) (byStyle[r.style] ??= []).push(r);
  console.log('        ' + Object.entries(byStyle).map(([st, x]) => `${st} n${x.length} ${pct(x.reduce((s, r) => s + r.value, 0) / x.length - 1)} lost ${((100 * x.filter((r) => !r.value).length) / x.length).toFixed(0)}%`).join(' · '));
  const outs: Record<string, number> = {};
  for (const r of rs) outs[r.outcome.split('>')[0] || 'none'] = (outs[r.outcome.split('>')[0] || 'none'] ?? 0) + 1;
  console.log('        first answers: ' + Object.entries(outs).map(([k, v]) => `${k} ${v}`).join(', '));
}
