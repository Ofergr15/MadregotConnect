# Night questions

## Task 104: "today" in plan-inputs and the run-chat AI clock tool
`/api/academy/plan-inputs` (the `weeksToRace` countdown) and the run-chat AI's "what is the date" tool used the server's UTC date. Between 00:00 and 03:00 Israel time that date is still yesterday. PR 104's second commit switches both to `israelToday()`. That changes behaviour: during that window the countdown and the AI's answer move to Israel's date. Should both follow Israel's calendar?
Safe default chosen: yes, Israel's date, as `israelToday()` already does everywhere else. The change is a separate commit, so it can be reverted alone.

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 146 — race-day dry run

- **A phone that restarts mid-race loses the distance run while it was off (≈ 700 m for 3 min).** Should the server fill the gap (e.g. estimate from the last pace × offline time, or snap to the next official split), or keep showing only what was measured? Default shipped: nothing changes in the server — the dry run just measures and documents it (docs/race-day-dryrun.md). The board's official splits are unaffected.

## Task 157 — Kudos counts consistent between feed, run detail and notifications

- **`GET /api/activities/[id]/kudos` has no verified viewer (the service worker calls it), so it answers as a non-staff member: a test account's kudos is hidden from everyone but that account.** Staff see those kudos on the feed card but not here. Default shipped: the member view. Gating the route on a session would change who can call it, so that is left for a decision.

## Task 213 — names next to a choice/vote/answer: sweep

- **Pack breakdowns still name an opted-out runner.** `/api/groups/leaderboard` → `groupLeaderboards` (the pack card's per-person km, summed for the pack total and matched by member id on the pack page) still lists people with `leaderboard_opt_out`; the flat club rankings no longer do. Should the opt-out hide them inside their own pack too? Default shipped: no — the pack card needs them for its total, and the pack sees each other at practice anyway.
- **Event registrations (`/api/events/[id]/registrations`, any member) and the practice lineup (`/api/attendance/lineup`, yes-answers only) name people next to their answer, with no opt-out column.** Want a "don't show me in who's coming" switch? Default shipped: no change (no such flag exists).
