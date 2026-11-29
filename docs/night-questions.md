# Night questions

Moved: one file per PR under [`docs/night-questions/`](night-questions/README.md), so branches stop
conflicting on this file. Do not append here; add `docs/night-questions/task-<NNN>-<slug>.md`.
## Task 104: "today" in plan-inputs and the run-chat AI clock tool
`/api/academy/plan-inputs` (the `weeksToRace` countdown) and the run-chat AI's "what is the date" tool used the server's UTC date. Between 00:00 and 03:00 Israel time that date is still yesterday. PR 104's second commit switches both to `israelToday()`. That changes behaviour: during that window the countdown and the AI's answer move to Israel's date. Should both follow Israel's calendar?
Safe default chosen: yes, Israel's date, as `israelToday()` already does everywhere else. The change is a separate commit, so it can be reverted alone.

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 94 — Garmin auth-failure backoff

- **Are the backoff steps right?** Default shipped: a refused credential is retried every tick for the first hour (a blip heals itself), then once an hour, then every 6 hours after a day (288 refused logins/day → 4). A member's own sync and a reconnect always try. No flag: it only ever reduces calls for credentials Garmin already refuses. Say if you want it behind a flag or with different steps.
- **Should the member get a push asking them to reconnect?** Default: no push; the profile already shows the red reconnect state, and /api/athletes/me now also returns `garminReconnect: { needed, since, nextRetryAt }` for the native app.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 164 — Sized image variants

- **Backfill variants for avatars and feed photos uploaded before this?** Default shipped: no backfill. Only new uploads get `sized/…@128/512.webp` (avatars) and `@640/1080.webp` (feed photos); an old URL has no `sz=` marker and is drawn as before. A one-off script could re-render the existing ~club-size set; not written, it would write to prod storage.
- **Supabase's own image transformations (`/render/image/…?width=`) instead?** Default: not used — it needs the Pro plan's transformation add-on and bills per origin image; the upload-time copies cost one sharp pass and a few KB of storage each.

## Task 183 — photo gallery albums

- **Which week should the gallery group by?** Default shipped: the *plan* week (Sunday–Saturday), because a photo folder is a club session and sessions are planned Sun–Sat. Not the activity week. Event albums take every folder dated inside the event's `[date, end_date]`. `GET /api/photos/albums?by=week|event` (keyset `cursor`) and `GET /api/photos/albums/photos?key=` (offset paging) use the existing signing (mirrored copy, else a signed Drive link), member-only. Open: Monday weeks instead, and should videos be in albums too (photos only for now)?

## Task 221 — gallery: staff web upload (builds on #255 + #289, migration 371)

- **Should uploaded photos also appear inside the Drive album view (`/api/photos/albums/photos`)?** Default shipped: no, they are read from their own `GET /api/photos/uploads?album=<same key>` so #289's Drive listing is untouched; merging the two lists into one album page is a small follow-up once both are in. Only 640/1080 WebP copies are kept (EXIF/GPS stripped, no original) — say if you want the camera originals kept for staff download.
## Task 204 — seed: race-live in progress

- **Wire `buildRaceLiveScenario` into `scripts/seed-dev.mts` once #233/#263 merge (runners = the seed club's first 8, viewers = 3 others, anchor = the seed's anchor date at 10:25Z)?** Default shipped: the pure builder and its tests only. `scripts/seed-dev.mts` does not exist on main yet, and editing it here would conflict with #233/#263. The access-groups scenario is not built: its tables come from #245, which is unmerged.
## Task 176 — Race-live load guard

- **Are the in-memory, per-instance limits right for race morning: 12 position writes/min per runner, 6 board builds/min per viewer, degraded mode at 8 boards building at once or 80 built in 10 s on one instance?** Default shipped: those numbers. A viewer over the limit gets their own last board back (200, `degraded: "viewer-limit"`); a busy instance serves one shared no-viewer snapshot per event (no positions, no opted-out runners, rebuilt at most every 15 s); a failing DB serves the last snapshot up to 10 min old (`degraded: "error"`). Cached boards never carry positions older than 60 s. The viewer page ignores the new `degraded`/`snapshotAt` fields for now; showing a "delayed" note is a UI follow-up.
## Task 146 — race-day dry run

- **A phone that restarts mid-race loses the distance run while it was off (≈ 700 m for 3 min).** Should the server fill the gap (e.g. estimate from the last pace × offline time, or snap to the next official split), or keep showing only what was measured? Default shipped: nothing changes in the server — the dry run just measures and documents it (docs/race-day-dryrun.md). The board's official splits are unaffected.

## Task 147 — race-live viewer stale fallbacks

- **Stale after 2 min (the task) or 3 min (the 28.11 decision in viewer.ts)?** Default shipped: 3 min, the existing `STALE_MS` — LiveTrack posts every 2 min, so a 2 min threshold would flicker healthy runners to "not updated" between posts. The new last-split line and "עודכן לפני X דק׳" (row and board-wide) follow `STALE_MS`, so switching to 2 min is a one-constant change. Finish detection (≥ 42.3 km) and the results freeze are PR #218 and are not repeated here.

## Task 174 — race-live Playwright smoke

- **Admin race settings have no web screen, so the smoke covers only the viewer and the event-page button.** Race settings are the config API (`PUT /api/race-live/[eventId]/config`; task 148 adds the admin endpoint). Default: no UI test until there is a screen. Should the web get a staff settings page, or is that native-only?
- **When should it run?** Default: by hand, `npm run test:race-live` (a fake-env build plus 6 tests, about 13 s once built). It is not on pull_request or nightly. Suggestion: run it once before 6.12.
## Task 216 — race preflight

- **`GET /api/race-live/{eventId}/preflight` is staff-wide (any coach) and read-only. Should the window check also compare against the gun time (event start, venue time) instead of only "≥ 6.5 h long and on the race day"?** Default shipped: length + race day only — the gun-time rule needs #262's `race_start_at` / #265's venue time zone, both still open; once they merge it is one more check.

## Task 148 — race settings admin API

- **Window bounds beyond the task's rule.** Shipped: `pollTo ≥ start + 6:30` (the task), plus `pollFrom ≤ start`, `pollFrom` no more than 12 h before the gun, `pollTo` no more than 24 h after it, and the start on the event's date (±1 day). Times must carry an explicit zone (`+01:00` / `Z`) — a zoneless time is refused, since the admin is in Israel and the race in Spain. Should `pollFrom` have a tighter lead (e.g. ≤ 2 h)? Default: 12 h. Migration 320 (`race_live_config.race_start_at` + a CHECK with the same 6:30 rule) is a file only, not applied; until it is, the endpoint answers 503 and `PUT …/config` keeps working as before.

## Task 179 — Post-race results data

- **"Garmin wins" applied literally: a synced Garmin activity's time beats the staff-typed official chip time?** Default shipped: yes — order is Garmin activity > Strava activity > live finish split (manual > feed > LiveTrack). The activity time is its elapsed time (pauses included; moving time only if migration 166 is missing), from a run on the event's date of 40.1–45.6 km. Every source is returned next to the chosen one with `deltaToLiveSec`, so a watch stopped late is visible. If the official chip time should win instead, it is a one-line change in `reconcile()`. API only (`GET /api/race-live/{eventId}/results`, same gate as the board); no page yet.

## Task 214 — Valencia results: official chip time beats Garmin

- **Answers #291's question with the owner default: a staff-typed official chip time (live split source `manual`) now beats a synced Garmin/Strava run.** Order: chip time > Garmin > Strava > other live split (organizer feed, LiveTrack, replay). The watch run stays on the row (`activity`) so a gap is still visible. Question left: should an organizer-feed time (source `feed`, also the race's own clock) beat Garmin too? Default shipped: no — only the staff-typed time is treated as official.
