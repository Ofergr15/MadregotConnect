# Round 8 — summary (tasks 206–235)

Written 28.11.2026 by the session that ran tasks 228–235. The PR list comes from `gh pr list` at that moment; other sessions ran tasks 206–227 in parallel, so their rows show where each stood then.

## PRs (every `claude/r8-*` branch at the time of writing)

| PR | task | state | base | what |
|---|---|---|---|---|
| #303 | 212 | open | main | fix(surveys): anonymous polls never return voter names, staff included (task 212) |
| #304 | 228 | open | main | ci: parallel typecheck/test-shards/lint/build + cached node_modules, under 4 min (task 228) — workflow commit needs push |
| #306 | 224 | open | main | feat(academy): trainee week view API — seven plan days, four engines, watch-first (task 224, stacked on #193) |
| #307 | 220 | open | main | feat(chat): mute a group chat / leave and rejoin it, migration 370 (task 220) |
| #308 | 230 | open | claude/r4-103-no-any-api | refactor(types): remove any from the next 10 api routes + lower the ratchet (task 230, stacked on #224) |
| #309 | 234 | open | claude/r6-173-seed-extras | feat(dev-seed): npm run seed:demo — one command for a full demo club (task 234, stacked on #263) |
| #310 | 223 | open | main | feat(moderation): auto-hide after N reports from different members, staff pushed, dismiss restores (task 223) |
| #311 | 213 | open | main | fix(privacy): names next to a choice — kudos givers need a session, opted-out runners off two boards (task 213) |
| #312 | 222 | open | main | feat(week-summary): GET /api/week-story/card — one read for the iOS card + contract test (task 222) |
| #313 | 225 | open | main | feat(academy): coach dashboard API — this week + last 4, missed-quality flags, own trainees only (task 225) |
| #314 | 231 | open | main | perf(dashboard): page JS 126 → 29 kB gzip — share sheet + session modal on demand, release notes server-only (task 231) |
| #315 | 232 | open | claude/r7-202-error-codes | feat(api): error codes on the 16 iOS-called routes + 13 busy ones; client fallback err.code (task 232, stacked on #292) |
| #316 | 214 | open | main | feat(race-live): official chip time beats Garmin in the results (task 214, builds on #291) |
| #317 | 219 | open | main | feat(chat): one push planner for group chat messages + @mentions, mute/blocks respected, staff dry run (task 219) |
| #318 | 229 | open | claude/r4-109-test-speed | test(speed): pool split module + guard that no test file is lost by the speed split (task 229, stacked on #241) |
| #319 | 211 | open | main | test: fix the load-only flake in nativeSupabaseProxy.test.ts — 5/5 old runs fail under load, 20/20 new pass (task 211) |
| #320 | 215 | open | main | feat(race-live): estimate a restarted phone's offline gap, behind RACE_LIVE_GAP_FILL (task 215, migration 365) |
| #321 | 226 | open | main | feat(academy): weekly report on plan + activity anchors, dry-run preview endpoint (task 226) |
| #322 | 221 | open | main | feat(photos): staff web upload into gallery albums — multi-file, 640/1080 WebP, member-only signed reads, migration 371 (task 221) |
| #323 | 216 | open | main | feat(race-live): staff preflight — config, window, runners, positions, cron, health in one answer (task 216) |
| #324 | 227 | open | main | feat(academy): coach invite by email (dry-run mail) + token-scoped join, migration 375 (task 227) |
| #325 | 210 | open | main | docs: night questions one file per PR under docs/night-questions/ (task 210) |
| #326 | 217 | open | main | test(race-live): end-to-end replay of 25 runners through the real routes, 5 checkpoints + final results (task 217) |
| #327 | 233 | open | claude/r7-197-ios-contract-tests | test(contracts): every iOS-called route has a contract or a stated reason — 32 schemas (task 233, stacked on #277) |
| this PR | 235 | open | main | docs: round-8 summary + api bug hunt (calendar dates, manual-run caps) |

**Stacked PRs** (the base is another open PR's branch; merge the base first and GitHub retargets to main):

| PR | stacked on | why |
|---|---|---|
| #308 (230) | #224 | the `src/app/api` no-any ratchet lives in #224 |
| #315 (232) | #292 | the error-code catalogue, `errorCodeOf()` and the ratchet live in #292 |
| #327 (233) | #277 | the iOS contract files and gate live in #277 |
| #318 (229) | #241 | the threads + shared pool config lives in #241 |
| #309 (234) | #263 → #233 | `scripts/seed-dev.mts` and the seed modules; carries #299's `race-live.ts` byte-identical |

## Conflicts that remain (trial merges with `git merge-tree`, 28.11 evening)

- **`docs/night-questions.md`**: every round-4/6/7/8 branch appends to it, so they all conflict with each other there. Union the lines, or merge task 210 (one file per PR) first.
- **#241 × main: `CLAUDE.md`.** #318 inherits it. Resolve when #241 is updated, then #318 follows.
- **#224 baseline drift (not a textual conflict).** #224's `noAnyApiRatchet.baseline.json` was taken on an older main. Files main has changed since may now count differently, and the test fails both above the baseline and on a stale one. Re-run the ratchet after merging #224, and before #308.
- **#228 (#304): the workflow commit is not on GitHub.** This token has no `workflow` scope. The PR holds the docs commit only; the CI commit `0e37370e` is local in `~/work/mc-r8-228`. Push it with:
  `gh auth refresh -h github.com -u Ofergr15 -s workflow && cd ~/work/mc-r8-228 && git push origin claude/r8-228-ci-parallel`
- Otherwise the r8 branches merge cleanly onto main and with each other. #292 × #277 is clean, and so is #309 × #299.

## Owner questions (each PR shipped the safe default; also in docs/night-questions.md on that branch)

| PR | question | default shipped |
|---|---|---|
| #304 (228) | push the workflow commit (command above); keep `check` as the single required status? | nothing changes in CI until pushed; keep `check` |
| #318 (229) | turn on vitest's experimental `fsModuleCache`? | no |
| #314 (231) | a loading state the first time the share sheet opens? | no placeholder |
| #315 (232) | `/api/auth/email-code`: keep its own codes (`wrong-code`, `expired`, …) or fold them into the catalogue? | keep its own |
| #327 (233) | contract the academy trainee routes (phase 2) now? | no, listed as excluded with the reason |
| #309 (234) | link the demo's runs to shoes so the shoe screen shows mileage? | no |
| this PR (235) | manual runs: are 300 km / 48 h the right caps, and is "no later than tomorrow" right? | yes, both |
| this PR (235) | champions: refuse a race date after today? | yes |

Tasks 206–227 are owned by the other round-8 sessions; their questions are in their own PRs.

## Bug hunt in `src/app/api/**` (this PR, each fix with tests)

1. **`POST /api/athletes/activities/manual`**
   - An impossible date (`2026-02-30`) or time (`25:99`) matched the shape checks and built an invalid timestamp, so the request failed as a 500 with the Postgres message in `details`. Both are 400s now. A junk time shape still falls back to 07:00, as before.
   - A run dated next month was accepted and counted on that week's leaderboard and streak. Dates after tomorrow (Israel) are now refused; tomorrow is allowed for a member abroad.
   - 100,000 km in one entry was accepted. Caps are now 300 km and 48 h.
   - The DB message stays in the log and is no longer returned in the response body. Test: `manualActivityValidation.test.ts`.
2. **`/api/admin/champions` (POST, PATCH, bulk).** An impossible race date was a 500 ("save failed"). A date after today put a result on the board before the race was run. Both are refused now. Test: `championsRaceDate.test.ts`, which fails on the old code.
3. **`POST /api/week-setup/done`.** A `2026-02-30` week still pushed every admin "… לשבוע מוכנים" about a week that doesn't exist. A calendar date is required now. Test: `weekSetupDoneDate.test.ts`.
4. **`POST /api/stories/mark` and `PUT /api/admin/birthdays`:** the same calendar check (`isCalendarDate`, `lib/academy/test-input.ts`).

Checked and found fine: every `limit`/`offset` query parameter in `src/app/api` is already clamped (`clampFeedLimit`, `clampLimit`, `Math.min/max`).

## Notes

- Machine load was 55–290 the whole round, from parallel sessions' builds and test runs. Every full-suite failure was a 5 s timeout that passes when the file runs alone. `nativeSupabaseProxy` is the known flake (task 211).
- The network dropped once mid-round. Work in progress was kept in the worktrees and nothing was redone.
