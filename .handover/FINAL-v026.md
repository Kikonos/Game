# v0.26 FINAL (fix lane): branch v026, head 7269106f, pushed

Built on v025c (6002f6b1, the unreleased v0.25). Merged this round: v26-routeac (ad279f4d), v26-routeedit (27831fa6), v26-neg2 (5b458a8c). Earlier: v26-crew, v26-bugs, v26-logos, v26-counter, v26-rereg (integrate, 6460b43a).

## What the player will see, per item of the request

**Bug report (67 reports from v0.24.2)**
- Crew alarms: every crew-short card says what to do, and its first button does it (Crew Control row, Hire). No early heads-up for a trip the roster will crew itself with a 72 h buy-back. The rest card names the real next duty. New hires who join later are not listed. Closures that end in time no longer read "no crew can be flown in". New in this lane: the Rest gauge shows the rest that is actually short, in red (snap 23 CVE845 read green "10:50 min 10:00" under "only 6:10 rest"). A rest a few minutes short now hurts by that wait, not by "about 7.5 h late, $30K" (TB4020).
- iPad: the page no longer zooms on a double tap or a pinch outside the map. Double tap still zooms the map.
- Honiara and long positioning: more than two fuel stops flies as ferry days. When there is no way, the reason is given in plain words.
- Late payers: about 9 in 10 airline invoices paid on time. Offers show a pay-record chip. New in this lane: a save straight from v0.24 (the player's Chevron) also gets this. Its open invoices are pulled in on the new terms. Raw chevron.json over 90 days: overdue averages 0.4 invoices / $65K (was 2.9 / $536K), 96 % on time. The PT MFA $326K no longer pays 88 days late.
- Conversion pop-up loop: gone. The same message twice shows once.
- Funchal "needs qualification": Category C airports (FNC, INN, KTM, LPB, CUZ) need a qualified captain. A simulator day costs $4K. Signing books it. New in this lane: the sim day goes on a working day in the week before the job, never on a day off and never in the middle of a tour. The chip is green once the captains hold the airport ("Funchal: 24 captains qualified"). The offer check counts the same captains signing books (a set and a spare) and says how many go to the sim and what it costs ("Training required: Funchal · 3 captains to the sim ($12K)"). The explanation sits behind "?". An older save also credits captains on the type who flew a past job there: Chevron now has 10 captains with FNC (it had 0).

**Logos**: 24 airline-style two-tone marks, and old logos are migrated. New in this lane: the North star (Chevron's old Polaris) no longer has a ring through its points, which read as a rifle sight. It is now a four-point star with a sparkle. Logo tiles sit on a dark or light backing that contrasts with the company colours.

**Re-registration**: Re-register from the Fleet card, with the real cost lines, a hangar night (or riding along with a check) and the "ex" history. New in this lane: the sheet shows the old mark struck through and the new one, with the hangar night on a day strip. The date and the Later button come before the cost lines, so they are on screen on an iPhone. "Next in sequence" is one mark for the whole fleet. The maintenance planner moving a clashing A-check keeps the new marks booked on it.

**Counter-offer / haggling** (v26-neg2): haggling depends on the relationship. Partners give more room and meet you further. Unhappy clients walk sooner. A "no" is binding, and a rival's deadline must be matched or the deal is lost. Terms are valued at their real money on the job. The sheet is visual: a mood face, a relationship heart, hint chips, a price track with a blurred room zone, a needle risk gauge, term tiles and round pips. The sheet opens in view on iPhone and iPad. New in this lane: a strong partner's extra room is trimmed from 10 to 6 points. negbalance over 40 seeds, smart policy: poor +1.4 %, neutral +5.2 %, good +11.0 %, partner +14.1 % (target 10 to 15 %). Greedy still loses (partner −18 %, neutral −83 %).

**Routes (also in this release)**
- A route's chosen aircraft flies its rotations, with an icon saying why one does not. New in this lane: the icon is also on the Schedule blocks. A sub-charter with business seats sold goes to an operator with a business cabin (premium ACMI) when one exists. A ceased operator is never picked.
- Route editor: one sheet with a 12-month forecast, the one-off cost and tips. New in this lane (its open item 1): a retime of up to an hour moves departures in place, sub-charters too (operator change fee by notice, 0 at 14+ days). Passengers are told, nobody is refunded, and the reputation takes one small hit. Hand-moved and cancelled departures keep their place. LIS–CMN (chevron-2aug), 15 min: before, about −$325K, 29 sub-charters cancelled and reputation 4.6 → 0. Now $4K, 0 cancelled, 0 refunds, reputation −0.05, the 3 sub-charters fly at the new time. A 90-minute or late change still follows the change rules.

What's New v0.26 has lines for all of the above (11 features, 14 improvements, 4 fixes).

## Review findings

| Finding | Status |
|---|---|
| FUN 1 raw v0.24.2 saves keep very late invoices | FIXED (seedRisk returns changed; loadRelations pulls open invoices in), test |
| FUN 2-5, ENGINE 1 (haggling) | v26-neg2 lane, merged |
| FUN 6 out-of-hours hurt overstated | FIXED (restWaitHurt), test |
| ENGINE 2 Cat C sim day on day off / too early | FIXED (catCDay; before the job's first leg), tests |
| ENGINE 3 maintPlanner drops rereg | FIXED, test |
| ENGINE 4 retunePay reload determinism | FIXED. Cause: the early-home note's one-line-per-person memory was module-level and shared by two games in one process (the harness ran both side by side). Now per game. v0721-trip, v0182-leave, v020-guiana, v0231-dk983, v06, v073 all identical side by side. Test |
| UI 1 rest gauge contradicts text | FIXED, test |
| UI 2, 10, 11, 12 | v26-neg2 lane, merged |
| UI 3 crosshair logo | FIXED (northstar redrawn) |
| UI 4 Cat C chip always amber | FIXED (reqChips gets g), test |
| UI 5 offer OK at sets, signing trains sets+1 | FIXED (check uses sets+1), test |
| UI 6 Cat C text too long | FIXED (short label, detail behind "?"; any feasibility detail over 70 chars goes behind "?") |
| UI 7 seedAirportQuals misses past jobs | FIXED, test |
| UI 8 sequence mark differs per aircraft | FIXED, test |
| UI 9 ReregModal below fold / all text | FIXED (marks picture, day strip, date first; iPhone shot) |
| UI 13 logo tiles hard to see | FIXED (contrast backing) |
| routeedit open 1 (15-min retime cancels subs) | FIXED, test on the 2 Aug save fixture |
| routeac open: icons on Schedule, J-cabin sub operator, iPhone/Mac shots | DONE (shots /home/user/work/v026/shots/v026-fix) |
| Regression found in pre-run: worldTour tests (sim day booked mid-tour) | FIXED |

## Checks (all on 7269106f; logs /home/user/work/v026/fix-logs/final/)

| Check | Result |
|---|---|
| tsc --noEmit | clean |
| full vitest (--maxWorkers=2) | 391 files, 3181 tests passed, exit 0 |
| bot 1 365 --wide --inv | 0 invariant errors, 0 warnings |
| bot 2 365 --wide --inv | 0 invariant errors, 2 warnings (sby-uncalled) |
| bot 1 365 --routes --inv --base=MLA | 0 invariant errors, 7 warnings |
| bot 2 365 --det | identical (two runs, save/load day 90 and day 200+2h17) |
| invariants, Chevron save copy, 30 d | 0 errors, 0 warnings (647 legs) |
| vite build | ok |
| Playwright smoke, built bundle, Chevron save, iPad 1180x788 / iPhone 852x393 / Mac 1440x900 | 0 console or page errors on each (every tab, an offer with the negotiation sheet, an aircraft, about 1160 game minutes run). Shots: /home/user/work/v026/shots/v026-final |
| negbalance 40 seeds | partner smart +14.1 %, in target |

The bots exit 1 only on KPI balance rows, none of them invariant errors. The widebody ladder, widebody signed, flying-day spread and average days off 8.3 also failed on v025c and at integration. Heads' share failed on seed 1 here (it failed on seed 2 at integration). "A dry lease" (a target of at least 2 across seeds 1 to 6) shows no dry lease on seeds 1 and 2 here. It passed on both at integration, so it is worth a look in balance work. It is a per-seed target, not a defect.

## Open items
- Not done: per-class or seasonal fares and a catering level in the route editor. No crew check before a rotation is reclaimed by its chosen aircraft. F37020 JED–PFO way-home alarm (WRONG). A set member added later gets their own ticket home.
- A premium sub-charter operator costs the same as a plain one (subCost ignores the operator's price factor).
- In chevron.json both routes are winding down, so Edit route is hidden there. It shows on the chevron-2aug save.
- The softer-cancellation term tile looks large next to its real value (about 1 to 1.6 % of the job). Its tooltip explains it.

VERDICT: v026 READY
