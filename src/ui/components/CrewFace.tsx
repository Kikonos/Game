// v0.30.9 a crew member at a glance: their initials in a circle, a small face for their mood (happy, fine, low).

import type { CrewMember } from '../../engine/core/types';

export function moodTone(morale: number): 'good' | 'warn' | 'bad' {
  return morale >= 65 ? 'good' : morale >= 40 ? 'warn' : 'bad';
}

export function CrewFace({ c, size = 30 }: { c: Pick<CrewMember, 'first' | 'last' | 'morale'>; size?: number }) {
  const tone = moodTone(c.morale);
  // The mouth: a smile, a straight line or a frown.
  const mouth = tone === 'good' ? 'M3 6.5 Q6 9.5 9 6.5' : tone === 'warn' ? 'M3.5 7.5 H8.5' : 'M3 8.5 Q6 5.5 9 8.5';
  return (
    <span className={`cf cf-${tone}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }} title={`Mood ${Math.round(c.morale)}`} aria-hidden>
      {(c.first[0] ?? '').toUpperCase()}{(c.last[0] ?? '').toUpperCase()}
      <svg className="cf-mood" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5.5" /><circle className="e" cx="4.2" cy="4.6" r=".8" /><circle className="e" cx="7.8" cy="4.6" r=".8" /><path d={mouth} /></svg>
    </span>
  );
}
