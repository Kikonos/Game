// v0.27 (visuals over text) small shared pictures: a ring gauge, a row of tick chips for what something brings, stat
// tiles with an icon, and a fact line split into chips. Theme tokens only (styles/acmi/v027visual.css).

import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

/** A ring filled to `value` (0..1) with an icon or a short text in the middle. */
export function Ring({ value, size = 44, tone, children, label }: { value: number; size?: number; tone?: 'good' | 'warn' | 'bad' | 'accent'; children?: ReactNode; label?: string }) {
  const v = Math.max(0, Math.min(1, value));
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  return (
    <span className={`v27-ring ${tone ?? 'accent'}`} style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} className="v27-ring-bg" />
        {v > 0 && <circle cx={size / 2} cy={size / 2} r={r} className="v27-ring-fg" strokeDasharray={`${c * v} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />}
      </svg>
      <span className="v27-ring-in">{children}</span>
    </span>
  );
}

/** What a level brings, as tick chips instead of a bullet list. */
export function TickChips({ items }: { items: string[] }) {
  if (!items.length) return null;
  return <div className="v27-ticks">{items.map((t) => <span key={t} className="v27-tick"><Check aria-hidden />{t}</span>)}</div>;
}

/** An icon, a big number and a short label. */
export function StatTile({ icon, value, label, children }: { icon: ReactNode; value: ReactNode; label: string; children?: ReactNode }) {
  return (
    <div className="v27-stat">
      <span className="v27-stat-ico" aria-hidden>{icon}</span>
      <span className="v27-stat-v num">{value}</span>
      <span className="v27-stat-l">{label}</span>
      {children}
    </div>
  );
}

/**
 * A fact line ('At High: AOGs −55 % · delays −50 % · ≈ +$77K/month') as a muted lead and one chip per part. Pure split
 * in `factParts`.
 */
export function FactChips({ text }: { text: string }) {
  const { lead, parts } = factParts(text);
  if (!parts.length) return null;
  return (
    <span className="v27-facts">
      {lead && <span className="v27-facts-lead">{lead}</span>}
      {parts.map((p) => <span key={p} className="v27-fact">{p}</span>)}
    </span>
  );
}

/** 'At High: a · b' → lead 'At High', parts [a, b]; 'a · b vs Low' → parts [a, b vs Low]. */
export function factParts(text: string): { lead: string | null; parts: string[] } {
  const m = /^([^:·]{1,24}):\s*(.*)$/.exec(text.trim());
  const lead = m ? m[1] : null;
  const rest = m ? m[2] : text.trim();
  return { lead, parts: rest.split(' · ').map((s) => s.trim()).filter(Boolean) };
}
