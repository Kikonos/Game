// v0.26 the negotiation sheet in the offer dialog: the client's style, mood and tells, their offer against ours, the
// price and terms we trade, a risk meter and the rounds so far. The odds stay hidden; details behind the '?'.

import { Handshake } from 'lucide-react';
import { Help } from '../../components/Help';
import { Stepper } from '../../components/ui';
import {
  lossRisk, MAX_ROUNDS, moodLabel, moodOf, NEG_STYLE_NAME, negProfile, offerTermOptions, riskLabel, termsText, type NegTerms,
} from '../../../engine/contracts';
import type { ContractOffer, GameState } from '../../../engine/core/types';

/** Price steps: 2.5 % of the round-one asking price each, from −5 % to +40 %. */
export const NEG_MIN_STEP = -2;
export const NEG_MAX_STEP = 16;

/** The price at a step, rounded like the market quotes ($5 per BH, $1,000 on a charter, $50 a month). */
export function negPrice(o: Pick<ContractOffer, 'product'>, base: number, step: number): number {
  const v = base * (1 + 0.025 * step);
  const q = o.product.kind === 'wet' ? 5 : o.product.kind === 'charter' ? 1000 : 50;
  return Math.round(v / q) * q;
}

/** The lowest step that asks more than the client's proposal on the table (round one: the floor step). */
export function negMinStep(o: ContractOffer, base: number): number {
  const theirs = o.counter?.theirs?.price;
  if (!theirs || !o.counter?.result) return NEG_MIN_STEP;
  for (let s = NEG_MIN_STEP; s <= NEG_MAX_STEP; s++) if (negPrice(o, base, s) > theirs) return s;
  return NEG_MAX_STEP;
}

const REPLY_WORD: Record<string, string> = {
  accepted: 'said yes', halfway: 'met us partway', condition: 'yes, with a condition', refused: 'would not move', threat: 'match it or lose it', walked: 'walked away',
};

export function NegotiationSheet({ g, o, base, step, setStep, terms, setTerms, fmtP: fmtP0, lift, editable }: {
  g: GameState; o: ContractOffer; base: number; step: number; setStep: (s: number) => void; terms: NegTerms; setTerms: (t: NegTerms) => void;
  fmtP: (v: number) => string; lift: number; editable: boolean;
}) {
  // A charter under $1M in full dollars: the rounds move a few hundred, which '$87K' hides.
  const fmtP = (v: number) => (o.product.kind === 'charter' && v < 1_000_000 ? `$${Math.round(v).toLocaleString('en-US')}` : fmtP0(v));
  const pr = negProfile(g, o);
  const k = o.counter;
  const round = Math.min(MAX_ROUNDS, (k?.round ?? 0) + (editable ? 1 : 0)) || 1;
  const mood = moodLabel(moodOf(g, o));
  const price = negPrice(o, base, step);
  const theirs = k?.theirs?.price ?? base;
  const risk = riskLabel(lossRisk(g, o, price, terms));
  const opt = offerTermOptions(o);
  const theirTerms = termsText(o, k?.theirs?.terms);
  const ourTerms = termsText(o, terms);
  const pct = Math.round(((price / base) - 1) * 1000) / 10;
  const toggle = (key: keyof NegTerms, v: 1 | -1) => setTerms({ ...terms, [key]: terms[key] === v ? undefined : v });
  const log = k?.log ?? [];
  return (
    <div className="v8-box neg-sheet">
      <div className="row gap-8 neg-head">
        <Handshake className="sc-ico-s accent" />
        <b className="grow">Negotiation</b>
        <span className="tiny muted">Round {round} of {MAX_ROUNDS}</span>
        <Help title="How the haggling works">
          <p>Send a price and, if you like, other terms. The client answers in game time: yes, a move partway, yes with a condition, no, a deadline before a rival gets it, or they walk away.</p>
          <p>The hints show how much room they may have. A client in a rush pays more; a broker or a client with another quote walks sooner. Each push costs some of their patience.</p>
          <p>Three rounds at most. If they say yes to your proposal, it is signed: also a price under the asking one.</p>
          <p>Terms: more guaranteed hours (MGH) or positioning paid are worth money to us and cost the client; fewer MGH or positioning on us ease the deal. Softer cancellation halves what we would pay if we cancel.</p>
        </Help>
      </div>
      <div className="row gap-6 wrap neg-client">
        <span className="chip sc-chip">{NEG_STYLE_NAME[pr.style]}</span>
        <span className={`small neg-mood ${mood.tone}`}>Mood: {mood.text}</span>
      </div>
      {pr.tells.length > 0 && (
        <ul className="neg-tells">
          {pr.tells.map((t, i) => <li key={i} className={`small ${t.tone}`}>{t.text}</li>)}
        </ul>
      )}
      <div className="neg-table">
        <div className="col">
          <span className="tiny dim upper">{k?.theirs ? 'Their offer' : 'Asking'}</span>
          <b className="num">{fmtP(theirs * lift)}</b>
          {theirTerms && <span className="tiny muted">{theirTerms}</span>}
        </div>
        <div className="col">
          <span className="tiny dim upper">{editable ? 'Your proposal' : 'You asked'}</span>
          <b className="num">{fmtP((editable ? price : k?.price ?? price) * lift)} <span className={`tiny ${pct >= 0 ? 'dim' : 'warn'}`}>{editable ? `${pct >= 0 ? '+' : ''}${pct}%` : ''}</span></b>
          {(editable ? ourTerms : termsText(o, k?.terms)) && <span className="tiny muted">{editable ? ourTerms : termsText(o, k?.terms)}</span>}
        </div>
      </div>
      {editable && (
        <>
          <div className="row gap-8 wrap neg-price">
            <span className="small muted">Price</span>
            <Stepper value={step} min={negMinStep(o, base)} max={NEG_MAX_STEP} onChange={setStep} format={(v) => <span className="num">{fmtP(negPrice(o, base, v) * lift)}</span>} />
          </div>
          {(opt.mgh || opt.pos || opt.cancel) && (
            <div className="row gap-6 wrap neg-terms">
              {opt.mgh && <button className={`btn btn-sm ${terms.mgh === 1 ? 'on' : ''}`} aria-pressed={terms.mgh === 1} onClick={() => toggle('mgh', 1)}>More MGH</button>}
              {opt.mgh && <button className={`btn btn-sm ${terms.mgh === -1 ? 'on' : ''}`} aria-pressed={terms.mgh === -1} onClick={() => toggle('mgh', -1)}>Fewer MGH</button>}
              {opt.pos === 1 && <button className={`btn btn-sm ${terms.pos === 1 ? 'on' : ''}`} aria-pressed={terms.pos === 1} onClick={() => toggle('pos', 1)}>Positioning paid</button>}
              {opt.pos === -1 && <button className={`btn btn-sm ${terms.pos === -1 ? 'on' : ''}`} aria-pressed={terms.pos === -1} onClick={() => toggle('pos', -1)}>Positioning on us</button>}
              {opt.cancel && <button className={`btn btn-sm ${terms.cancel ? 'on' : ''}`} aria-pressed={!!terms.cancel} onClick={() => setTerms({ ...terms, cancel: terms.cancel ? undefined : 1 })}>Softer cancellation</button>}
            </div>
          )}
          <div className="row gap-8 neg-risk">
            <span className="small muted">Risk</span>
            <span className={`neg-meter l${risk.level}`} aria-label={`Risk: ${risk.text}`}>{[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= risk.level ? 'on' : ''} />)}</span>
            <span className={`small ${risk.tone}`}>{risk.text}</span>
          </div>
          {price < base && <span className="tiny warn">Under the asking price: if they say yes, we are bound to it.</span>}
          {round === MAX_ROUNDS && <span className="tiny warn">Last round: their answer is final.</span>}
        </>
      )}
      {log.length > 0 && (
        <ol className="neg-log">
          {log.slice(-6).map((e, i) => (
            <li key={i} className="tiny">
              {e.who === 'us' ? <b>You</b> : <b className="accent">They</b>}{' '}
              {e.who === 'them' && e.kind ? `${REPLY_WORD[e.kind] ?? e.kind}${e.kind !== 'walked' && e.price ? ` · ${fmtP(e.price * lift)}` : ''}` : fmtP(e.price * lift)}
              {e.terms && termsText(o, e.terms) ? ` · ${termsText(o, e.terms)}` : ''}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
