# REPORT v26-neg2 (haggling v2) — head 5b458a8c on origin/v26-neg2 (built on origin/v026)

All four parts done: relationship-driven haggling (continuous relation score: room -8..+10 pts, patience/walk/threat, bold-yes/partway, goodwill dents, fair-deal +1 at >=30, "they remember we pushed hard" 180 d memory, relationship hint wording never a number); REVIEW-fun A-E fixed (fuzzy sensed room with uncertainty band, no cliff; refusal and rival deadline bind — no Counter again after a threat; terms valued by real money on the job; conditions = smallest give into their room, never below asking; hints correct, broker walks sooner, mood moves odds); visual sheet (avatar + mood face, heart meter, hint icon chips, price track with flag/thumb/ghost pins and blurred room zone, needle gauge, term tiles with money bars, round pips, chat log; pop-up art: SIGNED stamp, coins, door, stopwatch; light/dark, reduced motion, phone landscape 2-col); REVIEW-ui 2/10/11/12 fixed.

Negbalance (40 seeds, 127 offers/band): Smart +1.4/+5.2/+13.8/+17.8 % (poor/neutral/good/partner); Probe −1.9/+4.6/+6.3/+13.4; Nudge+5 −7.3/+1.7/+2.0/+4.0; Stubborn −53.7/−31.1/−4.7/+6.7; Greedy −95.9/−82.9/−54.8/−7.8; −5%+MGH ≈ −1.5..−3.4.

Checks: tsc clean; new negotiation2.test.ts (13 tests); negotiation.test.ts updated; contracts+commercial+heads 57 files / 538 tests pass; bots seed 1 & 2 365 --wide --inv 0 errors (margins 8.4 % / 10.8 %, PASS); --det seed 2 identical; invariants Chevron 30 d 0/0; 87 shots in shots/v26-neg2/.

Open items for fix stage:
- What's New v0.26 line (suggested): "Haggling now runs on the relationship: partners give more room, forgive a hard ask and meet you further; unhappy clients walk sooner. The sheet is visual: client mood face, relationship heart, hint icons, a price bar with the room they seem to have, a live risk gauge and term tiles that show their real money. A 'no' means no, and a rival's deadline is matched or lost." (shorten to ≤200 chars, no semicolons)
- Some pop-up screenshots show another message's text: screenshot-script artefact, not the game.
- Softer cancellation tile looks large (~1-1.6 % of job); tooltip explains.
- Partner smart +17.8 % slightly above +10-15 % target: trim partner room bonus +10 → ~+8 points.
- Trial merge into v026 had 1 conflict in OfferModal (take neg2 + reqChips g) per fix STATE 07:00.
