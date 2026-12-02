// v0.27 (visuals over text) Crew › Planning's per-role bars in place of the number table: of the crew on the books,
// those working now (solid), away (sick, leave, training: hatched) and joining (light), against the need's tick. Pure.

export interface RoleBar { work: number; away: number; joining: number; need: number }

/** Shares of one track (0..100) for a role: the track runs a little past the larger of have and need. */
export function roleBar(r: { have: number; need: number; joining: number; away: number }): RoleBar {
  const top = Math.max(r.have, r.need, 1) * 1.08;
  const pct = (n: number) => (Math.max(0, n) / top) * 100;
  const joining = Math.min(r.joining, r.have);
  const away = Math.min(r.away, r.have - joining);
  return { work: pct(r.have - joining - away), away: pct(away), joining: pct(joining), need: pct(r.need) };
}
