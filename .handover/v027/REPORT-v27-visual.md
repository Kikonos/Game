# REPORT v27-visual — head 85dd062c on origin/v27-visual (from origin/v026), UI only
Finance: cash 90-day forecast sparkline with low point, ticket chip; revenue split bar (invoiced/earned); profit three bars on zero line; receivables stacked lateness bar; credit line two covenant meters + repayment bars; month-loss reason behind "?", one-offs chip, cost swatch chips.
Company: goal ring gauges + medal chips; Standing/Prestige tick chips; four icon stat tiles + approval badges; policy effect chips, morale 0-100 meter with target tick; descriptions behind "?".
Crew Planning (below gauge card): per-role bar (working/off/joining/need tick, pill); "Shared with 757/767 ?" chip.
Offer dialog: green checks as icon chips (amber/red stay lines); money bar costs/margin; cancel step bars 15/35/60/100 %.
Inbox: 34 px topic icon tile tinted by tone with unread dot; decision time-left ring.
New files: finance/FinVisuals.tsx, finVisual.ts, components/Visual27.tsx, company/companyVisual.ts, crewPlanVisual.ts, offer/OfferVisuals.tsx, offerVisual.ts, inboxVisual.ts, styles/acmi/v027visual.css.
Checks: tsc OK; full vitest 396 files 3199 pass (before 2 CSS-only commits); src/ui 83 files 746 pass at head; new tests 18; build ok; Playwright smoke 3 sizes x light/dark 0 errors; layout lint clean; merges cleanly with v27-crewplan and v27-ops. Shots shots/v27-visual/{before,after}.
WN: "Finance, Company, Crew Planning, offers and the Inbox now show it at a glance: profit steps, covenant meters, goal rings, crew bars per role, check chips and icon tiles. Details sit behind ?"
Open: decision ring unit-tested only; bank covenant card says broken (month-end test) while meters show today's passing figures — maybe add "tested at month end" note; Ladder/Safety/Tips/"One set:"/client bullets untouched; no bots run (UI only).
