// Records round: the one write path into a crew member's monthly record counts (CrewMember.rec). Its own small file
// so the modules that feed it (morale.ts late changes, hr.ts sick calls, index.ts legs flown) import no record logic.

import { monthKey } from '../core/time';
import type { CrewMember, CrewRecMonth, Minute } from '../core/types';

/** Adds n to one count of the calendar month of t (UTC). */
export function bumpRec(c: CrewMember, t: Minute, key: keyof CrewRecMonth, n = 1): void {
  if (!n) return;
  const rec = (c.rec ??= {});
  const m = (rec[monthKey(t)] ??= {});
  m[key] = (m[key] ?? 0) + n;
}
