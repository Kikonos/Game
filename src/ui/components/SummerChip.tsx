// v0.27 a 'rest of summer' wet lease at a glance: a sun and a bar of its weeks (4–8 of an 8-week summer), the why
// behind the tooltip (contracts/summerLift.ts).
import { Sun } from 'lucide-react';
import type { SummerLift } from '../../engine/core/types';

const MAX_WEEKS = 8;

export function SummerChip({ s, compact }: { s: SummerLift; compact?: boolean }) {
  return (
    <span className={`v27-summer ${compact ? 'compact' : ''}`} data-tip={`Rest of summer: ${s.weeks} weeks. ${s.cause[0].toUpperCase()}${s.cause.slice(1)}.`} aria-label={`Rest of summer, ${s.weeks} weeks`}>
      <Sun className="v27-sun" aria-hidden />
      <span className="v27-weeks" aria-hidden>
        {Array.from({ length: MAX_WEEKS }, (_, i) => <i key={i} className={i < s.weeks ? 'on' : ''} />)}
      </span>
      <span className="num">{s.weeks} wk</span>
    </span>
  );
}
