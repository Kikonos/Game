# BLOCK HOURS — working notes for Claude

A realistic browser ACMI / wet-lease / charter airline sim. Vite 6, React 19, strict TypeScript, vitest. Live at https://kikonos.github.io/Game/play/.

## Standing player preferences (always apply)
- **Visuals over text.** Show state with meters, gauges, icons, colour, small charts and motion. Keep labels short. Put explanations behind a "?".
- **Plain, short wording.** No jargon, no long paragraphs, no em dashes or semicolons in player text.
- **Realism.** Real companies, governments, airports and numbers, kept neutral (no invented wrongdoing).
- **Devices.** iPad 1180x788 touch PWA (main), iPhone 852x393, Mac 1440x900, Windows. Check each.
- **Keep working.** After a usage-limit stop, resume about a minute after the reset.
- **Releases** to main / claude/contrail-airline-game only with the player's explicit go.

## Engine rules
- Deterministic: the game RNG only, never Date.now() or Math.random() in the engine.
- Money only through the ledger.
- SAVE_VERSION 1: new fields get `??=` defaults and onLoad repairs. Old saves must always load.

## Checks before a release
- `npx tsc --noEmit -p .` and the full vitest suite (`--maxWorkers=2`).
- Bots: `npx tsx scripts/acmi-bot.ts <seed> 365 --wide --inv` (seeds 1, 2), `1 365 --routes --inv --base=MLA`, `2 365 --det` (identical).
- `npx tsx scripts/invariants.ts save <file> 30` on a copy of a real save.
- `npx vite build`, then copy dist/ to play/.
- Every player bug report fixed in the release: add its id to src/data/fixedReports.ts (the game deletes fixed reports when it opens).
