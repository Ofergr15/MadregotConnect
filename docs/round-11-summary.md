# Round 11 — summary (tasks 296–320)

Several sessions ran the round in parallel on the second computer. Part A (296–300) made the open PRs
landable. Part B (301–320) opened new work from `claude/r11-*` branches. Only the main computer merges.
Nothing was pushed to `main`/`production`. No migration was run and no email or push was sent. `ios/`,
#240, #245, #304, #365, #366 and the nightly a11y workflow were left alone. Nothing under
`.github/workflows` was pushed.

The list comes from `gh pr list --state all --search "head:claude/r11-"` at 29.11 ~10:45 (Israel).
Re-run it for the live picture; states change while the main computer merges.

## Part A — what it did so far

- **296 red CI / 297 conflicts / 298 stacked**: the PRs green and clean on main at ~10:35 are listed
  in `docs/ready-to-merge.md` (#397, task 299). Each also has a "ready" comment: #329, #273 (both
  owner-approved), #333, #331, #190, #241, #318 (after #241), #306 (after #193), #312 (after #258 + #293),
  and the Valencia chain below. The other sessions report their ready PRs to the coordinator, who appends
  them to that file.
- **Main was red** on two tests for part of the morning: `noHebrewLiterals` (ConfirmStrip) and
  `schemaEmbedAmbiguity` (a flags.ts comment from #367). #390 fixed both and is merged. #387 was the
  same fix and is closed as superseded. Every PR whose CI ran before #390 needs main merged in, or a
  fresh push, before its `check` can be green. #368 and #370 already have it.
- **300 Valencia chain**: #154 → #288 (380), #320 → #348 (365, then 382), then #338, #342, #326. All
  are on the ready list. The paste order is in `docs/migrations-pending.md` (#369).

## Part B — every `claude/r11-*` PR

| Task | PR | State | One line |
|---|---|---|---|
| 299 | #397 | open | `docs/ready-to-merge.md`, 16 PRs green and clean |
| 300 | #369 | open | `docs/migrations-pending.md`, Valencia paste order |
| 301 | #388 | open | `scripts/race-day-check.ts`: READY / NOT READY from prod read-only routes |
| 302 | #392 | open | Spectator: opted-out runners never reach a viewer from a cached board (audit + tests) |
| 303 | #395 | open, **conflicting** | Sunday 19:00 weekly summary push, dry-run sender, prefs + quiet hours, flag off |
| 304 | #383 | open | Group chat emoji reactions, member-gated, flag off |
| 306 | #393 | open | Academy weekly report preview page for staff (dry run) |
| 307 | #396 | open | Store order status emails as dry-run previews |
| 308 | #394 | open | Member search API (first name + pack), member-gated, rate-limited |
| 309 | #368 | open | 5 slowest member routes lose 1–5 sequential DB round trips (numbers below) |
| 310 | #370 | open | Hebrew copy pass on strings added since 27.11 (no gender slashes) |
| 311 | #371 | open | m:ss paces never read ":60" (9 formatters) |
| 312 | #372 | open | Academy coach reads/replies only to their own trainees' workout feedback |
| 313 | #373 | open | Week streak keeps last week at Monday 00:00–03:00 Israel on a UTC server |
| 314 | #374 | open | Recurring back pain written in Hebrew is recognised |
| 315 | #375 | open | Bad notification schedule time is a 400; a one-field PUT keeps the stored schedule |
| 316 | #376 | open | Champions `?month=2026-13` is this month, not a 500 |
| 317 | #377 | open | Coach dashboard stats count Israel's month and every delivery |
| 318 | #378 | open | Planned poll with non-string question/options is a 400, not a 500 |
| 319 | #380 | open | JSON body of `null` is a 400, not a 500, in 7 routes |
| 31x | #381 | open | Landing-page club totals count every run once (ordered, error-checked paging) |
| 31x | #382 | open | Staff attention badge reads every feedback message (paged); a failed read is not "waiting" |
| 31x | #391 | open | Squad attendance reads the squads' own RSVPs, paged |
| ci | #387 | closed | Superseded by #390 |
| 320 | this PR | open | This file |

Task 305 (coach tools polish) has no r11 PR in the list.

### 309 numbers (from #368)

The bench is opt-in: `PERF_BENCH=1 PERF_LATENCY_MS=50 npx vitest run src/__tests__/memberRouteLatency.bench.test.ts`.
It runs on the perf-budget seeded club with 50 ms per DB call, median of 3.

| Route | main | #368 |
|---|---|---|
| `/api/club/records?view=buckets` | ~560 ms | ~272 ms |
| `/api/groups/leaderboard` | ~237 ms | ~127 ms |
| `/api/athletes/[id]/stats` | ~164 ms | ~108 ms |
| `/api/feed` | ~236 ms | ~162 ms |
| `/api/week-story` | ~275 ms | ~208 ms |

## Migrations

No r11 Part B PR ships a migration. 407–409 stay free. The pending pastes are the Valencia chain
only (380, 365, 382), in the order given in `docs/migrations-pending.md`.

## Open questions for the owner

1. **#395 conflicts with main.** It needs a merge of main before review.
2. **Task 305** (coach tools web polish) wasn't done this round. Should it carry to round 12?
3. **#310 vs #251.** #370 deliberately leaves the strings that #251's copy lint already rewrites
   (`pushToAthletes`, race-live `viewer.ts`). Merge #251 first or second; they don't overlap.
4. **Mention push wording (#370).** The Hebrew title is now "אזכור מ־{name} · {group}" (neutral) instead of
   "{name} הזכיר/ה אותך". Is that the wording you want?
5. **Bench in CI?** #368's bench is opt-in (skipped by default). Should it become a budget like
   `perfBudget.test.ts`, with a round-trip cap per route?
