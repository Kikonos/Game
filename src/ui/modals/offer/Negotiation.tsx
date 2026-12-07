// v0.26 the negotiation sheet in the offer dialog, visual first (the player: "cool visuals, I prefer visuals rather
// than text"): the client as an avatar with a mood face and a patience bar, the relationship as a heart meter, each
// hint an icon chip (full sentence in its tooltip), a price track from −5 % to +40 % with their offer, our proposal
// and the room they seem to have as a fuzzy zone, a live risk gauge, icon term tiles with their money on the job, the
// rounds as pips with each answer's icon, and the rounds as a short chat. The odds stay hidden; details behind '?'.

import { useMemo, type ReactNode } from 'react';
import {
  ArrowLeftRight, Briefcase, CalendarClock, CalendarRange, ClipboardCheck, Clock, Coins, DoorClosed, Hand, Handshake, Heart, HeartHandshake, History, Landmark, Minus, Plane,
  PlaneTakeoff, Plus, ShieldCheck, Snowflake, Star, Sun, Timer, Wallet,
} from 'lucide-react';
import { Help } from '../../components/Help';
import {
  feasibility, jobDayRange, MAX_ROUNDS, moodLabel, moodOf, NEG_STYLE_NAME, negBasis, negProfile, offerTermOptions, origStart, riskBand, riskLabel, shiftRange, termMoney, termsText, withShift,
  type NegTerms, type TellIcon,
} from '../../../engine/contracts';
import { DAY, toDate } from '../../../engine/core/time';
import type { ContractOffer, GameState } from '../../../engine/core/types';
import { moneyDelta } from '../../format';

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

/** v0.26 round 2 (UI review #12) one way to show a price everywhere in the offer dialog: full dollars for a charter
 *  under $1M (the rounds move a few hundred, which '$87K' hides), else the dialog's own format. */
export function negFmt(o: Pick<ContractOffer, 'product'>, fmt: (v: number) => string): (v: number) => string {
  return (v: number) => (o.product.kind === 'charter' && v < 1_000_000 ? `$${Math.round(v).toLocaleString('en-US')}` : fmt(v));
}

const TELL_ICON: Record<TellIcon, typeof Clock> = {
  clock: Clock, rival: Plane, first: Star, sun: Sun, snow: Snowflake, wallet: Wallet, heart: Heart, broker: Briefcase, gov: Landmark, memory: History,
};

type Kind = 'accepted' | 'halfway' | 'condition' | 'refused' | 'threat' | 'walked';
export const NEG_ANSWER: Record<Kind, { icon: typeof Clock; word: string; tone: string }> = {
  accepted: { icon: Handshake, word: 'Yes', tone: 'good' },
  halfway: { icon: ArrowLeftRight, word: 'Partway', tone: 'warn' },
  condition: { icon: ClipboardCheck, word: 'Condition', tone: 'warn' },
  refused: { icon: Hand, word: 'Firm', tone: 'muted' },
  threat: { icon: Timer, word: 'Rival deadline', tone: 'bad' },
  walked: { icon: DoorClosed, word: 'Walked', tone: 'bad' },
};

/** The client's face: initials, and a mouth that curves with the mood (0 cross … 1 keen). */
function MoodFace({ mood, initials, hue }: { mood: number; initials: string; hue: number }) {
  const curve = Math.round((mood - 0.45) * 18);
  return (
    <span className="neg-avatar">
      <svg className="neg-face" viewBox="0 0 48 48" width="48" height="48" aria-hidden>
        <circle cx="24" cy="24" r="22" style={{ fill: `hsl(${hue} 50% 42%)` }} />
        {mood < 0.3 && <><path d="M13 16 l8 3" className="neg-face-line" /><path d="M35 16 l-8 3" className="neg-face-line" /></>}
        <circle cx="17" cy="22" r="2.6" className="neg-face-eye" />
        <circle cx="31" cy="22" r="2.6" className="neg-face-eye" />
        <path d={`M15 32 Q24 ${32 + curve} 33 32`} className="neg-face-line neg-face-mouth" />
      </svg>
      <span className="neg-ini">{initials}</span>
    </span>
  );
}

/** The risk gauge: a needle on green → amber → red; the shaded band is what we cannot be sure of. */
function RiskGauge({ lo, mid, hi }: { lo: number; mid: number; hi: number }) {
  const ang = (r: number) => -90 + 180 * Math.sqrt(Math.min(1, Math.max(0, r)));
  const pt = (a: number, rad: number) => [50 + rad * Math.sin((a * Math.PI) / 180), 52 - rad * Math.cos((a * Math.PI) / 180)];
  const arc = (a0: number, a1: number, rad: number) => {
    const [x0, y0] = pt(a0, rad), [x1, y1] = pt(a1, rad);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${rad} ${rad} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };
  const zones: [number, number, string][] = [[0, 0.06, 'good'], [0.06, 0.15, 'warn'], [0.15, 0.3, 'warn2'], [0.3, 0.5, 'bad'], [0.5, 1, 'bad2']];
  const lab = riskLabel(mid);
  return (
    <div className={`neg-gauge ${lab.tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(mid * 100)} aria-label={`Risk of losing it: ${lab.text}`}>
      <svg viewBox="0 0 100 58" width="132" height="77" aria-hidden>
        {zones.map(([a, b, c]) => <path key={c} d={arc(ang(a), ang(b), 40)} className={`neg-gz ${c}`} />)}
        <path d={arc(ang(lo), Math.max(ang(lo) + 3, ang(hi)), 47)} className="neg-gband" />
        <g className="neg-needle" style={{ transform: `rotate(${ang(mid)}deg)` }}>
          <path d="M50 54 L47.5 50 L50 15 L52.5 50 Z" />
        </g>
        <circle cx="50" cy="52" r="4.5" className="neg-hub" />
      </svg>
      <b className={`small ${lab.tone}`}>{lab.text}</b>
    </div>
  );
}

const pctOf = (v: number, base: number) => (v / Math.max(1, base) - 1) * 100;
/** Where a price sits on the track (−5 % … +40 %), as a CSS left %. */
const at = (pct: number) => `${Math.max(0, Math.min(100, ((pct + 5) / 45) * 100)).toFixed(2)}%`;

const WD = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/**
 * v0.28.2 (player, Sal wet lease) new dates: the start day as a row of day cells a week either side of theirs, each
 * marked when the aircraft fits starting that day, their day ringed, ours filled. The job keeps its length.
 */
function DatePicker({ g, o, shift, setShift, aircraftId, fitOpts }: {
  g: GameState; o: ContractOffer; shift: number; setShift: (d: number) => void; aircraftId?: string; fitOpts?: { paint?: boolean; cabin?: boolean };
}) {
  const rg = shiftRange(g, o)!;
  const s0 = origStart(o);
  const days = Array.from({ length: rg.max - rg.min + 1 }, (_, i) => rg.min + i);
  // Which start days the aircraft fits (quick checks, once per aircraft, game hour and option).
  const fits = useMemo(() => {
    if (!aircraftId || !g.fleet[aircraftId]) return null;
    const out: Record<number, boolean> = {};
    for (const d of days) out[d] = !withShift(o, d, () => feasibility(g, o.id, aircraftId, { ...fitOpts, quick: true })).checks.some((c) => c.level === 'no' && !(c.id === 'paint' && fitOpts?.paint === false));
    return out;
  }, [o.id, aircraftId, Math.floor(g.now / 60), fitOpts?.paint, fitOpts?.cabin, rg.min]); // eslint-disable-line react-hooks/exhaustive-deps
  const reg = aircraftId ? g.fleet[aircraftId]?.reg : undefined;
  const range = withShift(o, shift, () => jobDayRange(o));
  const ok = fits?.[shift];
  return (
    <div className="neg-dates">
      <div className="row gap-8 neg-dates-head">
        <CalendarRange className="sc-ico-s" />
        <span className="small grow"><b>{range}</b>{shift ? <span className="muted"> · {Math.abs(shift)} day{Math.abs(shift) === 1 ? '' : 's'} {shift > 0 ? 'later' : 'earlier'}</span> : <span className="muted"> · their dates</span>}</span>
        {reg && fits && <span className={`tiny neg-dates-fit ${ok ? 'good' : 'bad'}`}>{reg} {ok ? 'fits' : 'does not fit'}</span>}
        <Help title="New dates">
          <p>Ask the client to move the whole job a few days. It keeps its length.</p>
          <p>Pick the first day. A green mark: the aircraft fits starting that day. The ring is their day.</p>
          <p>Moving costs them a little, like a small price rise. The gauge shows the risk.</p>
        </Help>
      </div>
      <div className="neg-days" role="radiogroup" aria-label="First day">
        {days.map((d) => {
          const t = toDate(s0 + d * DAY);
          return (
            <button key={d} role="radio" aria-checked={d === shift} className={`neg-day ${d === shift ? 'on' : ''} ${d === 0 ? 'theirs' : ''} ${fits ? (fits[d] ? 'fit' : 'nofit') : ''}`}
              title={`${d === 0 ? 'Their first day' : `${Math.abs(d)} day${Math.abs(d) === 1 ? '' : 's'} ${d > 0 ? 'later' : 'earlier'}`}${fits ? (fits[d] ? ': fits' : ': does not fit') : ''}`}
              onClick={() => setShift(d)}>
              <span className="neg-day-wd">{WD[t.getUTCDay()]}</span>
              <span className="neg-day-n num">{t.getUTCDate()}</span>
              <i />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function NegotiationSheet({ g, o, base, step, setStep, terms, setTerms, fmtP, lift, editable, aircraftId, fitOpts }: {
  g: GameState; o: ContractOffer; base: number; step: number; setStep: (s: number) => void; terms: NegTerms; setTerms: (t: NegTerms) => void;
  fmtP: (v: number) => string; lift: number; editable: boolean; aircraftId?: string; fitOpts?: { paint?: boolean; cabin?: boolean };
}) {
  const pr = negProfile(g, o);
  const k = o.counter;
  const round = Math.min(MAX_ROUNDS, (k?.round ?? 0) + (editable ? 1 : 0)) || 1;
  const moodV = moodOf(g, o);
  const mood = moodLabel(moodV);
  const ac = aircraftId ?? k?.aircraftIds?.[0];
  // The job's real hours on the aircraft (what the terms are worth): once per aircraft, game minute and answer.
  const basis = useMemo(() => negBasis(g, o, ac), [o.id, ac, g.now, k?.result]); // eslint-disable-line react-hooks/exhaustive-deps
  const minStep = negMinStep(o, base);
  const price = negPrice(o, base, step);
  const theirs = k?.theirs?.price ?? base;
  const band = riskBand(g, o, price, terms, basis);
  const opt = offerTermOptions(o);
  const pct = Math.round(pctOf(price, base) * 10) / 10;
  const toggle = (key: keyof NegTerms, v: 1 | -1) => setTerms({ ...terms, [key]: terms[key] === v ? undefined : v });
  const log = k?.log ?? [];
  const name = g.clients[o.clientId]?.name ?? 'Client';
  const initials = name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const heart = pr.tells.find((t) => t.icon === 'heart');
  const chips = pr.tells.filter((t) => t.icon !== 'heart');
  // The relationship as a meter: −40 or worse empty, 70 or better full.
  const relFill = Math.round(((pr.rel + 1) / 2) * 100);
  const lo = pr.sensed * (1 - pr.fuzz) * 100, hi = pr.sensed * (1 + pr.fuzz) * 100;
  const lastUs = [...log].reverse().find((e) => e.who === 'us');
  const answers = log.filter((e) => e.who === 'them' && e.kind) as { kind: Kind }[];
  const theirTerms = k?.theirs?.terms;
  const condMoney = theirTerms ? termMoney(o, basis, theirTerms) : 0;
  const shown = editable ? price : k?.price ?? price;
  const tile = (key: 'mgh' | 'pos' | 'cancel', v: 1 | -1, icon: ReactNode, label: string, tip: string) => {
    const m = termMoney(o, basis, { [key]: v }) * lift;
    const on = terms[key] === v;
    const w = Math.min(100, Math.round((Math.abs(m) / Math.max(1, basis.value * 0.1)) * 100));
    return (
      <button key={`${key}${v}`} className={`neg-tile ${on ? 'on' : ''} ${m >= 500 ? 'up' : m <= -500 ? 'down' : 'zero'}`} aria-pressed={on} title={tip}
        onClick={() => (key === 'cancel' ? setTerms({ ...terms, cancel: terms.cancel ? undefined : 1 }) : toggle(key, v))}>
        <span className="neg-tile-ico">{icon}</span>
        <span className="neg-tile-lab">{label}</span>
        <span className="neg-tile-val num">{Math.abs(m) < 500 ? '$0' : moneyDelta(m)}</span>
        <span className="neg-tile-bar"><i style={{ width: `${w}%` }} /></span>
      </button>
    );
  };
  return (
    <div className="v8-box neg-sheet">
      <div className="row gap-8 neg-head">
        <Handshake className="sc-ico-s accent" />
        <b className="grow">Negotiation</b>
        <span className="neg-pips" role="img" aria-label={`Round ${round} of ${MAX_ROUNDS}`}>
          {Array.from({ length: MAX_ROUNDS }, (_, i) => {
            const a = answers[i] ? NEG_ANSWER[answers[i].kind] : null;
            const Icon = a?.icon;
            return <span key={i} className={`neg-pip ${a ? `done ${a.tone}` : i === round - 1 && editable ? 'now' : ''}`} title={a ? a.word : `Round ${i + 1}`}>{Icon ? <Icon /> : i + 1}</span>;
          })}
        </span>
        <Help title="How the haggling works">
          <p>Send a price and, if you like, other terms. The client answers in game time: yes, a move partway, yes with a condition, no, a deadline before a rival gets it, or they walk away.</p>
          <p>The relationship matters most. A partner has more room, forgives a hard ask and meets you further; an unhappy client walks or goes to a rival much sooner. A fair deal with a client who trusts you adds a little goodwill; a walk-away costs some.</p>
          <p>The shaded zone on the price bar is the room they seem to have: a guess, not a promise. The hints and knowing them well make it narrower. The gauge moves as you set the price; its pale band is the uncertainty.</p>
          <p>A "no" means no: asking as much again will likely end it. A rival's deadline is matched or lost, not countered. Three rounds at most; a yes is signed, also under the asking price.</p>
          <p>Each term shows its money on this job: more guaranteed hours count only where the plan flies fewer hours; positioning counts its own empty legs; softer cancellation halves what we would pay if we cancel, times the small chance we do.</p>
          <p>Some jobs can move a few days. Pick a new first day to make it fit your schedule.</p>
        </Help>
      </div>

      <div className="neg-client">
        <div className="neg-who">
          <MoodFace mood={moodV} initials={initials} hue={hue} />
          <div className="col neg-who-txt">
            <span className="tiny dim upper">{NEG_STYLE_NAME[pr.style]}</span>
            <b className={`small ${mood.tone}`}>{mood.text}</b>
            <span className="neg-patience" title={`Patience: ${mood.text}`}><i className={mood.tone} style={{ width: `${Math.max(4, Math.round(moodV * 100))}%` }} /></span>
          </div>
        </div>
        <div className={`neg-rel ${heart?.tone ?? 'info'}`} title={heart?.text} aria-label={heart?.text}>
          {pr.rel >= 0.75 ? <HeartHandshake /> : <Heart />}
          <span className="col">
            <span className="small">{heart?.short ?? 'Relationship'}</span>
            <span className="neg-relbar"><i style={{ width: `${relFill}%` }} /></span>
          </span>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="neg-chips">
          {chips.map((t, i) => {
            const Icon = TELL_ICON[t.icon];
            return <span key={i} className={`neg-chip ${t.tone}`} title={t.text} aria-label={t.text}><Icon />{t.short}</span>;
          })}
        </div>
      )}

      <div className="neg-track-wrap">
        <div className="neg-track-labels">
          <span className="col"><span className="tiny dim upper"><i className="neg-key them" />{k?.theirs ? 'Their offer' : 'Asking'}</span><b className="num">{fmtP(theirs * lift)}</b></span>
          <span className="col right"><span className="tiny dim upper"><i className="neg-key us" />{editable ? 'Your price' : 'You asked'}</span>
            <b className="num accent">{fmtP(shown * lift)}{editable && <span className={`tiny ${pct >= 0 ? 'dim' : 'warn'}`}> {pct >= 0 ? '+' : ''}{pct}%</span>}</b></span>
        </div>
        <div className="neg-track">
          <span className="neg-rail" />
          <span className="neg-fill" style={{ left: at(pctOf(Math.min(theirs, shown), base)), width: `calc(${at(pctOf(Math.max(theirs, shown), base))} - ${at(pctOf(Math.min(theirs, shown), base))})` }} />
          <span className="neg-zone" style={{ left: at(lo), width: `calc(${at(hi)} - ${at(lo)})` }} title="The room they seem to have (a guess)" />
          <span className="neg-tick" style={{ left: at(0) }} />
          {editable && lastUs && <span className={`neg-pin ghost ${k?.result === 'refused' ? 'no' : ''}`} style={{ left: at(pctOf(lastUs.price, base)) }} title={`Last ask ${fmtP(lastUs.price * lift)}${k?.result === 'refused' ? ': they said no' : ''}`} />}
          <span className="neg-pin them" style={{ left: at(pctOf(theirs, base)) }} />
          <span className={`neg-pin us ${editable ? '' : 'sent'}`} style={{ left: at(pctOf(shown, base)) }} />
          {editable && (
            <input type="range" className="neg-range" min={NEG_MIN_STEP} max={NEG_MAX_STEP} step={1} value={step} aria-label="Your price"
              onChange={(e) => setStep(Math.max(minStep, Number(e.target.value)))} />
          )}
        </div>
        <div className="neg-track-scale tiny dim">
          <span style={{ left: at(0) }}>Asking</span><span style={{ left: at(20) }}>+20%</span><span style={{ left: at(40) }}>+40%</span>
        </div>
      </div>

      {editable && (
        <div className="neg-mid">
          <button className="btn neg-step" aria-label="Lower" onClick={() => setStep(Math.max(minStep, step - 1))} disabled={step <= minStep}><Minus /></button>
          <RiskGauge {...band} />
          <button className="btn neg-step" aria-label="Higher" onClick={() => setStep(Math.min(NEG_MAX_STEP, step + 1))} disabled={step >= NEG_MAX_STEP}><Plus /></button>
        </div>
      )}

      {editable && (opt.mgh || opt.pos || opt.cancel) && (
        <div className="neg-tiles">
          {opt.mgh && tile('mgh', 1, <CalendarClock />, 'More MGH', 'Guaranteed hours +15 %: worth only the hours their plan does not fly')}
          {opt.mgh && tile('mgh', -1, <CalendarClock />, 'Fewer MGH', 'Guaranteed hours −15 %: eases the client, costs the hours we no longer bill')}
          {opt.pos === 1 && tile('pos', 1, <PlaneTakeoff />, 'Positioning paid', 'The client pays our empty positioning legs')}
          {opt.pos === -1 && tile('pos', -1, <PlaneTakeoff />, 'Positioning on us', 'We fly the empty positioning legs at our cost')}
          {opt.cancel && tile('cancel', 1, <ShieldCheck />, 'Softer cancel', 'Halves the penalty if we cancel: worth that, times the small chance we do')}
        </div>
      )}

      {editable && shiftRange(g, o) && (
        <DatePicker g={g} o={o} shift={terms.shift ?? 0} setShift={(d) => setTerms({ ...terms, shift: d || undefined })} aircraftId={ac} fitOpts={fitOpts} />
      )}

      {theirTerms && k?.result !== 'accepted' && o.status === 'open' && (
        <div className={`neg-cond ${condMoney < -499 ? 'bad' : condMoney > 499 ? 'good' : ''}`}>
          <ClipboardCheck />
          <span className="small grow">Their terms: {termsText(o, theirTerms)}</span>
          <b className="small num">{Math.abs(condMoney) < 500 ? '$0' : moneyDelta(condMoney * lift)}</b>
        </div>
      )}
      {k?.result === 'threat' && o.status === 'open' && (
        <div className="neg-cond bad"><Timer /><span className="small grow">Match {fmtP(theirs * lift)} or {k.threat ?? 'a rival'} gets it</span></div>
      )}
      {editable && price < base && <span className="tiny warn">Under the asking price: if they say yes, we are bound to it.</span>}
      {editable && round === MAX_ROUNDS && <span className="tiny warn">Last round: their answer is final.</span>}

      {log.length > 0 && (
        <ol className="neg-chat">
          {log.slice(-6).map((e, i) => {
            const a = e.who === 'them' && e.kind ? NEG_ANSWER[e.kind as Kind] : null;
            const Icon = a?.icon;
            return (
              <li key={i} className={`neg-bubble ${e.who} ${a?.tone ?? ''}`}>
                {Icon && <Icon />}
                <span className="small">{a ? a.word : 'You'}{e.kind !== 'walked' && e.price ? ` · ${fmtP(e.price * lift)}` : ''}</span>
                {e.terms && termsText(o, e.terms) && <span className="tiny muted">{termsText(o, e.terms)}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** v0.26 the client's answer as a short animation (the reply pop-up): a stamped deal, coins for a bold yes, a door closing. */
export function NegAnswerArt({ o }: { o: ContractOffer }) {
  const k = o.counter;
  const kind = (k?.result ?? 'refused') as Kind;
  const a = NEG_ANSWER[kind];
  const Icon = a.icon;
  const signed = kind === 'accepted' && o.status === 'accepted';
  return (
    <div className={`neg-art ${kind} ${a.tone}`} aria-hidden>
      {kind === 'walked' ? (
        <svg viewBox="0 0 64 64" width="64" height="64" className="neg-door">
          <rect x="16" y="6" width="32" height="52" rx="2" className="neg-door-frame" />
          <g className="neg-door-leaf"><rect x="18" y="8" width="28" height="48" rx="1" /><circle cx="41" cy="33" r="2" className="neg-door-knob" /></g>
        </svg>
      ) : <span className="neg-art-ico"><Icon /></span>}
      {signed && <span className="neg-stamp">SIGNED</span>}
      {signed && k?.bold && <span className="neg-coins">{[0, 1, 2, 3, 4].map((i) => <Coins key={i} style={{ animationDelay: `${i * 90}ms`, left: `${8 + i * 19}%` }} />)}</span>}
      {!signed && <b className={`small ${a.tone}`}>{a.word}</b>}
    </div>
  );
}
