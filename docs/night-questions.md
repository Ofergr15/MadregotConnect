# Night questions

## Task 104: "today" in plan-inputs and the run-chat AI clock tool
`/api/academy/plan-inputs` (the `weeksToRace` countdown) and the run-chat AI's "what is the date" tool used the server's UTC date. Between 00:00 and 03:00 Israel time that date is still yesterday. PR 104's second commit switches both to `israelToday()`. That changes behaviour: during that window the countdown and the AI's answer move to Israel's date. Should both follow Israel's calendar?
Safe default chosen: yes, Israel's date, as `israelToday()` already does everywhere else. The change is a separate commit, so it can be reverted alone.

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 158 — Weekly summary "best of the week"

- **Should the fastest km count only runs the athlete didn't mark as a race / treadmill, and should `best` be hidden on a week with a single run?** Default shipped: every qualifying run counts (the same set as the summary's km), kms faster than 2:00 are dropped as GPS glitches, and `best` always ships. The client decides what to show.

## Task 184 — weekly summary: group comparison + 4-week trend

- **Group averages: over everyone in the group, or only those who ran that week?** Default shipped (`GET /api/week-story/compare`): only those who ran (a teammate's rest week doesn't lift you up the table), and a group with fewer than 3 runners is left out so "the average" is never one person's km. Only aggregates are returned — no teammate's name or km. The trend compares this activity week (Mon–Sun) with the mean of the previous four, zero weeks counted as zero, ±10% = steady. Open: should academy trainees be compared with their pack, or left out?
- New route + new files only; it doesn't touch `week-story/server.ts` / `summary.ts`, which #258 changes.

## Task 222 — weekly summary card endpoint (builds on #258 + #293)

- **Should the card show a zero-run week (e.g. "no runs this week") instead of `card: null`?** Default shipped: `null`, the same as `?mode=summary`, so the app shows nothing rather than zeros. Saying yes is one branch in `/api/week-story/card`.
## Task 146 — race-day dry run

- **A phone that restarts mid-race loses the distance run while it was off (≈ 700 m for 3 min).** Should the server fill the gap (e.g. estimate from the last pace × offline time, or snap to the next official split), or keep showing only what was measured? Default shipped: nothing changes in the server — the dry run just measures and documents it (docs/race-day-dryrun.md). The board's official splits are unaffected.
