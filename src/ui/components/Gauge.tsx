// v0.7.1 fuel-gauge bars for limits (UPDATE-0.7.1.md §5, §7): a rounded track, the fill in green / amber / red, a
// needle at the value, the label left and '10:45 of 11:00' right, 'by 06:00' under it. Static.

import { fmtDateTime, fmtTime } from '../../engine/core/time';
import type { GaugeSpec } from '../../engine/problems/types';
import { splitGaugeText } from './problemLogic';

/** Cumulative limits (7-day duty, 28-day and year flying) are measured at report, before the duty's own hours. */
const CUMULATIVE = new Set<GaugeSpec['id']>(['duty7d', 'block28d', 'blockYear']);

/** `before`: a caption under a cumulative gauge ('before this trip') where the card's other numbers include the trip. */
export function Gauge({ spec, compact, before }: { spec: GaugeSpec; compact?: boolean; before?: string }) {
  const r = spec.limit > 0 ? spec.value / spec.limit : 0;
  const pct = Math.max(0, Math.min(100, r * 100));
  // '17:25 of 29:15 before CVE353': the numbers stay by the label, what they lead up to goes under the bar (bmxkpj5gvkaz4).
  const [val, tail] = splitGaugeText(spec.text);
  return (
    <div className={`gauge ${spec.tone} ${compact ? 'compact' : ''}`} role="img" aria-label={`${spec.label} ${spec.text}`}>
      <div className="gauge-top">
        <span className="gauge-label">{spec.label}</span>
        <span className={`gauge-val num ${spec.tone}`}>{val}</span>
      </div>
      <div className="gauge-track">
        <span className="gauge-fill" style={{ width: `${pct}%` }} />
        <span className="gauge-needle" style={{ left: `${pct}%` }} />
      </div>
      {tail && <div className="gauge-by tiny dim">{tail}</div>}
      {before && !compact && spec.by === undefined && CUMULATIVE.has(spec.id) && <div className="gauge-by tiny dim">{before}</div>}
      {spec.by !== undefined && !compact && !(spec.id === 'rest' && spec.value >= spec.limit) && <div className="gauge-by tiny dim">{spec.tone === 'good' && spec.id !== 'rest' ? 'until' : 'by'} {spec.unit === 'pct' ? fmtDateTime(spec.by) : fmtTime(spec.by)} UTC</div>}
    </div>
  );
}

/** Up to three gauges in a row (the duty modal's per-seat strip). */
export function GaugeRow({ specs }: { specs: GaugeSpec[] }) {
  if (!specs.length) return null;
  return <div className="gauge-row">{specs.map((s) => <Gauge key={`${s.id}-${s.crewId ?? ''}`} spec={s} compact />)}</div>;
}
