# FINAL v0.27 (branch v027, head ab7b8ef9, pushed to origin/v027; not released)

Built on origin/v026 7269106f. Merged origin/v27-crewplan 38bc44ee, origin/v27-ops a58240bb, origin/v27-visual 85dd062c (merge commits). One trivial conflict: the two `@import` lines in src/styles/acmi/index.css, both kept.

## What the player sees, by area
- **Crew Planning**: each fleet card has one gauge: need tick, crews you have (solid), joiners (light), idle crew (hatched), with Need / Have / Idle keys and one chip (Short, Hold or Complete, the reason behind "?"). Below it, one bar per role (working, off, joining against the need tick) and a "Shared with ..." chip. It asks to hire only when idle crew can't fill the gap. Fewer crews are needed from November to March (5 sets an aircraft Apr–Oct, 4 Nov–Mar).
- **Crew bookings**: a crew member who joins a set later flies home on the set's own booking. A captain between two tours at one station can fly a trip from elsewhere and go home after it (no false alarm, F37020).
- **Contracts / offers**: new "Rest of summer" wet leases (asked 20 Jun–31 Jul, 4–8 weeks, over by 15 Sep), shown with a turning sun chip and a weeks bar, the reason behind "?". The offer dialog shows passed checks as icon chips, a costs/margin bar and cancellation steps.
- **Crew Control**: Cancel is no longer offered on a delivery ferry (it cancelled the next job, CVE830/CVE869). Cancel and sub-charter cards name the client's flight and the job. Legs an older save lost come back on the plan, or show a red badge on the job and red lines in its sheet.
- **Finance**: profit steps, cash sparkline, receivables by lateness, covenant meters, repayment bars, cost swatch chips. New this round (coordinator ask): the meters read "OK today" / "Broken today" under "Today's figures. The bank tests at month end." with a red "Last month end: broken ×N" badge while a breach stands, so the meters and the breach card no longer disagree.
- **Company**: goal rings and medals, Standing/Prestige tick chips, stat tiles, policy effect chips, a morale meter, descriptions behind "?".
- **Inbox**: topic icon tiles tinted by tone with an unread dot, a time-left ring on decisions.
- **What's New**: new top entry "v0.27 Crew gauge, rest of summer leases, screens at a glance": 3 features, 2 improvements, 5 fixes, all short plain lines (lane lines, the visual lane's line included, plus my two fixes). whatsNew.test.ts and fixpack08.test.ts updated as in v0.26 (lists, indices +1, new v0.27 block).

## Fixes made in integration
1. **Teleport ×5 (crewplan open item: AWL641 MLA–EVN–ISB, 11 Jan 2028). Real, and reproduced on v027** with `--from=xr1-11jan.json --player --routes --base=MLA`. It did not show with plain advanceTo because the bot's crew-control policy is needed. Cause: the player's Delay pushed the legs past the late cap and they were cancelled. A refused crew fix (Crew Control discretion, run in `atomic()`) then ran the roster sync on the live game, which took the pending flight change marks. `restoreState` put the state back without them, so the trip stayed rostered. Its duty "released" at Islamabad and the crew flew home from there. Fix in src/engine/crew/atomic.ts (+ `pendingFlightChanges` in core/entities.ts): `previewCopy` records the pending marks and `restoreState` puts them back. Tests in src/engine/crew/atomicRestore.test.ts (2 new, both fail without the fix). The rerun from the save shows 0 errors.
2. **route-turn ×2 (new on the merged MLA routes run, an older bug the new trajectory exposed)**: BM351/BM352 MLA–BEN, 24–25 Feb 2028, after the Libya closure. `settleOverlaps` left a revenue leg at its time when the empty move put it over the late cap, even when its own job's inbound to that station had just been pushed past it. So the route's return stood before its outbound landed. Fix in src/engine/ops/flights.ts: such a leg now follows its job's inbound. Test in src/engine/ops/flights.test.ts (fails without the fix). The full ops suite passes (58 files, 624 tests).
3. Contract sheet: lost-leg rows are keyed by flight number and date (a reused flight number gave duplicate React keys).

## Item 3: MLA routes margin
The MLA routes gate is still FAIL on merged v027: 18.3 % (crewplan lane 15.4, ops lane 8.3, v026 10.8). The seed 1 gap to v026 is mostly revenue: charter +2.45M and ACMI +1.7M (38 contracts signed vs 31, more ad hoc, sports and repatriation work, war risk from the Libya event with Malta as the staging point). Rent is −0.7M and salaries are flat.

| run | v026 | v027 |
|---|---|---|
| MLA routes s1 / s2 / s3 | 10.8 / 14.0 / 5.2 | 18.3 / 11.2 / 6.4 |
| wide s1 / s2 / s3 | 10.5 / 10.8 / 7.0 | 14.8 / 18.1 / 8.3 |

v026's own lanes ranged from −4.9 to 16.4 % on this run. Each trajectory is mostly chaotic noise, but on average there is a modest upward drift (mean about +3.5 points, 4 of 6 pairs up). A small part of it is systematic: the crewplan lane's seasonal home floor and hold-when-idle cut salaries and hiring by about 0.4M a year on wide s1, about 1.5 points. I made no tune: one knob without a 6-seed balance pass is not safe.

## Checks (head ab7b8ef9; the last commit is UI-only and its UI tests were rerun)
| check | result |
|---|---|
| `npx tsc --noEmit -p .` | clean |
| full vitest `--maxWorkers=2` | 401 files, 3220 tests pass. 2 unhandled vitest-worker "onTaskUpdate" RPC timeouts under load (load average 12), not test failures. Rerun at head: src/ui + src/data 87 files, 785 tests pass |
| bot `1 365 --wide --inv` | 0 errors, 0 warnings. Margin 14.8 % (gate FAIL) |
| bot `2 365 --wide --inv` | 0 errors, 1 warning. Margin 18.1 % (gate FAIL) |
| bot `1 365 --routes --inv --base=MLA` | 0 invariant errors, 19 warnings (ac-plan-overlap / late, as in v026). Margin 18.3 % (gate FAIL) |
| bot `2 365 --det` | identical (two runs, save/load at day 90, save/load at day 200 + 2h17) |
| study run `1 365 --player --inv --crewcheck --routes --base=MLA` | 0 errors, 20 warnings (was 5 teleport errors on crewplan) |
| invariants on a copy of chevron.json, 30 d | 0 errors, 0 warnings (22 Jul → 21 Aug 2028). No lost legs flagged on load |
| `npx vite build` | ok (dist/ not copied to play/: no release) |
| Playwright smoke on the built bundle, Chevron save | iPad 1180x788, iPhone 852x393, Mac 1440x900, each light and dark: every tab and subview, offer dialog, contract sheet, bank, then about 3 game days at 4×. 0 console/page errors, 0 layout-lint problems. 385 shots in /home/user/work/v027/shots/v027-final/ (smoke.json there, the bank's covenant line in v027-ipad-light-bank-covenants.png) |

Logs: /home/user/work/v027/integ/final/ (vitest.txt, s1.txt, s2.txt, mla.txt, det2.txt, inv30.txt, build.txt, smoke.txt). Reproduction scripts and saves: /home/user/work/v027/integ/dbg/. Margin comparisons: /home/user/work/v027/integ/mla-v02*-s*.txt and wide-v02*-s3.txt. STATE: /home/user/work/v027/STATE-integrate.txt.

## Open items
- **Balance**: the margin gate is above the +12 % top on all three gated runs (above). It needs a multi-seed balance pass before or after release, the player's call. It does not block correctness.
- **Crew**: idle share is still about 45 % (target 25 %). The widebody home floor is the same as narrowbody. A few split bookings remain across split-tour parts (crewplan).
- **Summer leases**: the bots never sign "Rest of summer" offers (fleets full), so their economic effect is unmeasured. crew/planRefund.ts matches only the old sub-charter title (ops).
- **Visual**: the decision ring is unit-tested only. Ladder, Safety, Tips, "One set:" and the client bullets are still text-heavy.
- The MLA routes run keeps its v026-style ac-plan-overlap warnings around world-closure holds. A route rotation held for days by a closure can stack onto contract work on the same aircraft (warnings only, now no errors).

VERDICT: v027 READY
