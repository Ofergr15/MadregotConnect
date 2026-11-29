# Night questions

## Task 104: "today" in plan-inputs and the run-chat AI clock tool
`/api/academy/plan-inputs` (the `weeksToRace` countdown) and the run-chat AI's "what is the date" tool used the server's UTC date. Between 00:00 and 03:00 Israel time that date is still yesterday. PR 104's second commit switches both to `israelToday()`. That changes behaviour: during that window the countdown and the AI's answer move to Israel's date. Should both follow Israel's calendar?
Safe default chosen: yes, Israel's date, as `israelToday()` already does everywhere else. The change is a separate commit, so it can be reverted alone.

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 197 — iOS route contracts

- **Should a new enum value (e.g. a sixth feed item `type`) count as breaking?** Default shipped: yes — Swift `Codable` string enums throw on an unknown value, so `iosRouteContracts` fails until the baseline is re-accepted (`cp docs/contracts/ios-routes.json docs/contracts/ios-routes.baseline.json`). If the native app decodes enums leniently (`unknown` fallback case), say so and the rule can drop to a warning.

## Task 233 — contracts for every iOS-called route

- **Contract the academy trainee routes (`/api/academy/today`, `/api/academy/workout`, `/api/academy/week*`) now?** Default shipped: no. `ios/docs/API_CONTRACT.md` marks them phase 2, so they are listed in `docs/contracts/ios-called-routes.json` as excluded with that reason (as are `feed/posts`, `feed/media`, the Strava callback redirect, and the gap proposals that have no route yet). When the app starts calling one, flip its entry to a `contract` id and add the schema; the test forces both.
## Task 176 — Race-live load guard

- **Are the in-memory, per-instance limits right for race morning: 12 position writes/min per runner, 6 board builds/min per viewer, degraded mode at 8 boards building at once or 80 built in 10 s on one instance?** Default shipped: those numbers. A viewer over the limit gets their own last board back (200, `degraded: "viewer-limit"`); a busy instance serves one shared no-viewer snapshot per event (no positions, no opted-out runners, rebuilt at most every 15 s); a failing DB serves the last snapshot up to 10 min old (`degraded: "error"`). Cached boards never carry positions older than 60 s. The viewer page ignores the new `degraded`/`snapshotAt` fields for now; showing a "delayed" note is a UI follow-up.
## Task 146 — race-day dry run

- **A phone that restarts mid-race loses the distance run while it was off (≈ 700 m for 3 min).** Should the server fill the gap (e.g. estimate from the last pace × offline time, or snap to the next official split), or keep showing only what was measured? Default shipped: nothing changes in the server — the dry run just measures and documents it (docs/race-day-dryrun.md). The board's official splits are unaffected.

## Task 216 — race preflight

- **`GET /api/race-live/{eventId}/preflight` is staff-wide (any coach) and read-only. Should the window check also compare against the gun time (event start, venue time) instead of only "≥ 6.5 h long and on the race day"?** Default shipped: length + race day only — the gun-time rule needs #262's `race_start_at` / #265's venue time zone, both still open; once they merge it is one more check.

## Task 148 — race settings admin API

- **Window bounds beyond the task's rule.** Shipped: `pollTo ≥ start + 6:30` (the task), plus `pollFrom ≤ start`, `pollFrom` no more than 12 h before the gun, `pollTo` no more than 24 h after it, and the start on the event's date (±1 day). Times must carry an explicit zone (`+01:00` / `Z`) — a zoneless time is refused, since the admin is in Israel and the race in Spain. Should `pollFrom` have a tighter lead (e.g. ≤ 2 h)? Default: 12 h. Migration 320 (`race_live_config.race_start_at` + a CHECK with the same 6:30 rule) is a file only, not applied; until it is, the endpoint answers 503 and `PUT …/config` keeps working as before.

## Task 179 — Post-race results data

- **"Garmin wins" applied literally: a synced Garmin activity's time beats the staff-typed official chip time?** Default shipped: yes — order is Garmin activity > Strava activity > live finish split (manual > feed > LiveTrack). The activity time is its elapsed time (pauses included; moving time only if migration 166 is missing), from a run on the event's date of 40.1–45.6 km. Every source is returned next to the chosen one with `deltaToLiveSec`, so a watch stopped late is visible. If the official chip time should win instead, it is a one-line change in `reconcile()`. API only (`GET /api/race-live/{eventId}/results`, same gate as the board); no page yet.

## Task 214 — Valencia results: official chip time beats Garmin

- **Answers #291's question with the owner default: a staff-typed official chip time (live split source `manual`) now beats a synced Garmin/Strava run.** Order: chip time > Garmin > Strava > other live split (organizer feed, LiveTrack, replay). The watch run stays on the row (`activity`) so a gap is still visible. Question left: should an organizer-feed time (source `feed`, also the race's own clock) beat Garmin too? Default shipped: no — only the staff-typed time is treated as official.
