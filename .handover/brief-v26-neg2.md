
You work on BLOCK HOURS, a realistic browser ACMI/charter airline sim with scheduled routes (Vite 6, React 19, strict TS, vitest; deterministic engine: no Date.now/Math.random in engine, use the game RNG; money moves ONLY through the ledger; SAVE_VERSION 1 with ??= defaults and onLoad repairs; old saves must keep loading). Live is v0.24.2. Branch v025c (origin/v025c, head 6002f6b1) is the finished, fully checked but not yet released v0.25 (notes: /home/user/wt/notes/.handover/FINAL3-v025.md if present, else git show origin/wip/handover:.handover/FINAL3-v025.md). This round, v0.26, builds on v025c and will be released to main together with v0.25.
The player (company "Chevron" in the current save) is a working flight attendant; wants realism (real companies, real numbers, real procedures), plain short wording, uncluttered UI, explanations only behind "?" popovers (src/ui/components/Help.tsx). Plays on iPad home-screen PWA (1180x788 touch), iPhone 852x393, Mac 1440x900 (keyboard), Windows.
Inputs (do not edit): /home/user/work/v026/bugs.json (the player's bug report export from v0.24.2), split into /home/user/work/v026/reports/ (INDEX.txt lists all 67 reports; each NN-id.json = what/expected/context, NN-id.snapshot.lz.txt = the save at the moment of the report, NN-id.jpg = screenshot) and the player's current save /home/user/work/v026/chevron.json (Chevron, 2028). Snapshots and the save load through the engine's deserialize (src/engine/save.ts; it handles the 'lz1:' prefix); copy files before use.

DESIGN RULE (the player's standing preference, applies to everything you build): prefer visuals over text. Show state with meters, gauges, bars, icons, colour, small charts, avatars and motion; keep words to short labels; explanations behind "?". When you add or change UI, first ask how it could be shown instead of written.
Tools: bot `npx tsx scripts/acmi-bot.ts <seed> <days> [--wide --inv --routes --det --player --base=X --crewcheck]`; invariants `npx tsx scripts/invariants.ts save <file> <days>`; scripts/crewcheck.ts; scripts/zplay.ts; Playwright (require('playwright'), chromium.launch() with no options; never run playwright install).
The container restarts every 25–50 minutes: keep your STATE file, commit WIP after each item, push often, and resume from STATE and an existing worktree when present.
4 CPUs shared with another agent: vitest --maxWorkers=2 on targeted files. Commit messages end with exactly:
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01RF9bn7dpReK5tAwKUQRQ8G
(no model names anywhere). Never force-push. Never touch main, claude/contrail-airline-game, v025, v025b or v025c. Do not release. Do not edit src/data/whatsNew.ts except where told.

## Your lane: v26-neg2 — haggling v2: relationship-driven, fair, and visual
Setup: `git -C /home/user/Game fetch -q origin v026 && git -C /home/user/Game worktree add -b v26-neg2 /home/user/wt/v26-neg2 origin/v026 && cp -al /home/user/Game/node_modules /home/user/wt/v26-neg2/node_modules` (if it exists you are resuming). STATE /home/user/work/v026/STATE-v26-neg2.txt. Push to origin v26-neg2. Budget about 3 h; commit after every step. Do not edit whatsNew.ts (the final fix stage does).
Fix these review findings in src/engine/contracts/negotiation.ts and the sheet (details in /home/user/work/v026/REVIEW-fun.md and REVIEW-engine.md, with scripts under the scratchpad paths named there):
A. The risk meter must not reveal the hidden room: losses rise smoothly past the room (no cliff one step past it), and the meter shows a fuzzy band (uncertainty that the hints and the relationship narrow), so "step up until it changes colour" is no longer a sure thing.
B. "Refused" and "Match it or lose it" get teeth: after a refusal, asking the same or more is much likelier to end in a walk-away (and costs goodwill); after a rival threat the player can only match/accept or lose it (countering higher is treated as walking).
C. Terms are valued by their real money effect on the job, not fixed % (MGH against the planned hours/targetBH, positioning against the job's real positioning hours, softer cancellation against the expected cancel cost): no free lunch from "More MGH" at -5% (review: 18/18 accepted, +10% revenue) and no trap from "Fewer MGH"/"positioning at our cost" on AOG cover; the sheet shows the money impact of each term and of a client's condition before accepting.
D. Tells that point the right way (broker, tight budget vs urgency) and a mood that really changes the odds.
E. Update scripts/negbalance.ts to score terms by real revenue, and report the distributions by relationship band.
## Player request added after the build (do this FIRST, before the review findings)
The player: "For the new bargaining system, take into account the current relationship with the airline. If it has a high relationship, they should be more amenable to our haggling, and the opposite should also be true."
Today src/engine/contracts/negotiation.ts negProfile only nudges room by the discrete level (partner +0.03, trusted +0.02, unhappy -0.03) and patience a little. Make the relationship a real, felt driver, using the client's continuous relation score (not only the level), on every part of the negotiation:
- room (how far over asking they can go): roughly from about -8 points for a very poor relation to about +10 points for a strong partner, smoothly;
- patience and the chance to walk away: a strong relation rarely walks after a push and answers with a condition or partway instead; a poor relation walks or goes to a rival much sooner;
- bold-yes chance and how far "partway" moves toward us: higher with a good relation;
- the relation dent when a push fails: smaller for partners (they forgive a hard ask), bigger for unhappy clients; a well-judged deal with a high-relation client can even add a little relation;
- the tells: show the relationship plainly (e.g. "Long-standing partner: will go the extra mile", "They trust us", "Lukewarm", "They are unhappy with us: tread carefully"), never numbers; the "?" explains that relationship matters.
Keep it deterministic and save compatible. Add tests (same offer, different relation scores: ordered outcomes) and re-run scripts/negbalance.ts split by relation band (poor / neutral / good / partner): report mean gain, loss rate and walk rate per band. Target: smart haggling with a partner averages clearly more (e.g. +10-15 %) with a low loss rate; with an unhappy client even a modest push is risky (loss rate several times higher). No band where pushing is strictly dominant. Mention the change in What's New v0.26.

## Second player request for the haggling (do it right after the relationship item)
"For the new haggling system, make sure there's cool visuals for it. I prefer visuals rather than text." Redesign the negotiation sheet (src/ui/modals/offer/Negotiation.tsx, src/styles/acmi/v026neg.css) to be visual first, text second:
- a tug-of-war / price track: their offer and our proposal as two markers on a bar from asking price to +40 %, with the client's hidden room shown only as a fuzzy zone they can sense (wider/narrower with relationship and hints), animating when the answer arrives;
- the client as a small avatar or logo with a mood face/gauge (Keen to Losing patience) that changes as you push;
- the relationship as a heart/handshake meter; urgency as a clock; rivals as a little competing aircraft icon; season as a sun/snow icon; each tell an icon chip with a one- or two-word label (full sentence in its tooltip/"?");
- the risk meter as a needle gauge or traffic light that moves live while you drag the price;
- the rounds as three dots/steps, with each answer as an icon (handshake, split, condition, firm, stopwatch for a rival deadline, door for walk-away);
- the reply pop-up with a short animation: deal stamped "SIGNED", coins for a bold yes, a door closing for walk-away;
- term toggles as icon buttons (MGH, positioning, cancellation).
Light and dark themes, touch-friendly (44 px targets), works on iPad 1180x788, iPhone 852x393 and Mac; respect reduced-motion. Screenshots on the three devices; look at them critically and iterate until it looks polished and game-like.


Checks: tsc, negotiation tests (update/add for every change), full contracts tests, bots 1,2 365 --wide --inv 0 errors, --det seed 2 identical, invariants on the Chevron save 30 days, Playwright shots of the new sheet on iPad/iPhone/Mac light+dark into /home/user/work/v026/shots/v26-neg2/ (look at them critically and iterate).

## Final report
Return your report as your final message: branch, head, pushed, what the player sees (incl. negbalance by relationship band), checks, open items.
