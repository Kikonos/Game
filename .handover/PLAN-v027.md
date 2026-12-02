# After v0.26 is released: v0.27 round (player on a 15 h flight wants development to continue)
Build on the released v0.26 (branch v026 after fix). Do NOT release v0.27: leave it ready (fully checked) for the player's go.
Lanes (opus background agents, 2 at a time, each with a brief built like brief-v26-*.md incl. DESIGN RULE visuals over text):
1. v27-crewplan: FINAL3 F1 (Crew Planning asks to hire while crew are idle; home floor 5 sets per aircraft; needs a bot tuning round with --player on seeds 1-3 + MLA) and the late-added set member who gets their own ticket home on the same flight (bugs lane follow-up) and F37020 JED-PFO way-home (crew lane).
2. v27-ops: contract legs deleted before they flew while the contract stayed signed (CVE871/874/879/896/899 in the Chevron report snapshots, see REPORT-v26-crew.md); mid-summer gaps (a short-notice "rest of summer" ACMI offer type for July-August, balance3.md).
3. v27-visual: apply the visuals-over-text rule to the screens that are still text-heavy (Finance, Company, Crew Planning, Contracts offer dialog, Inbox cards): replace sentences with meters, icons, sparklines; keep "?" for explanations. Screenshots on iPad/iPhone/Mac.
Then integrate v027 -> one review (engine+ui) -> fix -> FINAL-v027.md with VERDICT. Report to the player when they are back.
