# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 88 — group chat message search

- **What does search cover?** Safe default shipped: top-level messages in that one group only. Thread replies and deleted messages are left out. The query must be 2–100 characters, pages are 20 by default (50 at most), and paging uses Stream's cursor. Open: include thread replies (each result would open its thread)?
- **Stream plan:** search uses Stream's server-side message search. If the plan doesn't include it, the endpoint returns 503 "search unavailable" and nothing else breaks.
## Task 87 — group chat unread counts + mark-read

- **Should a staff member's unread badge count every group's chat?** Staff can enter every group, but Stream keeps a read point only for channel members. Safe default shipped: the count is Stream's per-member counter, so a group chat staff have never joined shows 0 for them, and there is no badge noise from groups they don't follow. Open: should staff get the full count across all groups?
- **Mark-read while an admin is "viewing as" a member** does nothing, so it never moves the real member's read point. Open: confirm.
## Task 92 — RSVP reminder (GET /api/events/[id]/rsvp-reminder)

- **Should the reminder actually send a push, and to whom?** Safe default shipped: data only (dry run). Staff see who hasn't answered and the push copy they would get; nothing is sent, and the endpoint 404s until `event_rsvp_reminder` is turned on. Open: send on a staff tap, or on a schedule (e.g. 2 days before)? Everyone active, or only the event's group?
- **Is a cancel an answer?** Default: yes — a cancelled registration means "not coming" and is not nagged.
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

## Task 154 — Poll results per pack

- **Should a runner count in the pack they were in when they answered, rather than the pack they are in now?** Default shipped: the pack they are in now, matching the "who hasn't answered" list on the same screen. `byGroup` holds counts only (asked, answered, per option, response %), so it is identical for anonymous polls. Note: the existing `options[].people` names on this route are returned even for an anonymous poll. That is unchanged here and left for the screen to hide; tell me if the server should drop them.
## Task 168 — Data retention

- **Turn the purge on, and are the windows right?** Default shipped: the daily job is a **dry run** (counts only) until `RETENTION_PURGE=on` is set in Vercel. Windows: notifications 400 d (sent/cancelled, never ledger or recurring), push deliveries 90 d, client events 90 d, email log 365 d (bounces/complaints kept), race positions 2 d, login codes/handoffs 7 d after expiry. Chat is not purged (no approved policy).
## Task 189 — attendance: member self check-in

- **Should self check-in be limited to a time window around a practice (e.g. 60 min before to 90 min after), or to days with a session?** Default shipped: any time on the same Israel date, today only, active members only; it is a claim the coach confirms through the existing `PUT /api/attendance/presence` (staff marking already existed, so this PR adds only the member side + a staff day view `GET /api/attendance/checkins`). A self check-in never writes `practice_presence`.
## Task 190 — private coach notes per athlete

- **Who should see a runner's coach notes?** Default shipped: the same scope as their pain reports (admins + club coaches for club runners; the academy manager + the runner's own academy coaches for trainees); edit/delete by the author or an admin; soft delete. Never the runner (even if staff), never any member response — a test fails if any other file reads `athlete_coach_notes`.
## Task 187 — pain report staff follow-up

- **Should a follow-up "closed" also resolve the runner's report (stop the 2-day check-in questions)?** Default shipped: no — follow-up status is the staff side only; closing the report stays on `POST /api/pain-reports/{id}/close`. Who may work it: the report's routed recipients (`painRecipientIds`, i.e. the `pain_report` routing rows) plus admins; a coach the routing screen switched off can still read the report but gets 403 on the follow-up.
## Task 153 — Scheduled messages/polls (composer model + dry-run sender)

- **When should the composer really send, and should `/api/cron/scheduled-composer` be put on a schedule?** Default shipped: the model is a separate table (`scheduled_composer_items`, migration 327, file only), so the real sender (`/api/cron/notifications`, which reads `scheduled_notifications`) never sees these rows. The cron is a dry run only: it records each due occurrence in `scheduled_composer_dry_runs` with its audience and device counts, then moves the item on to its next time. It is NOT in vercel.json. Writes are for approvers, admins and the super user (the same people who publish surveys); reads are for any staff member. "High" importance is stored but changes nothing yet; it is meant to map to a time-sensitive push once sending exists.
## Task 152 — Move runner between packs (atomic)

- **Should the existing coach move in PUT /api/athletes (the web pack sheet) also go through `move_athlete_group()` once migration 326 is applied?** Default shipped: no. The new `POST /api/admin/pack-move` (for the native screens) is atomic and audited: one function writes group_id, the pack history and the audit row in a single transaction, and returns 409 until 326 is pasted. PUT /api/athletes keeps its current best-effort path. Any staff member can move a runner, the same as today. The move takes effect from today, and a member's pending Saturday change is cancelled and named in the summary.
## Task 151 — "Who hasn't run" + bulk message

- **Should the bulk message to "who hasn't run" really send (one `coach_message` per person, the same as POST /api/coach/message), and is 20 dry runs an hour per staff member the right limit?** Default shipped: dry run only — `dryRun: false` is refused with 400; every dry run is an audit row in `staff_bulk_message_log` (migration 325, file only), and those rows are the rate limit (20/hour per staff member). "Hasn't run" = no run in the current activity week (Monday–Sunday, the watch's week); strength sessions don't count as a run.
## Task 164 — Sized image variants

- **Backfill variants for avatars and feed photos uploaded before this?** Default shipped: no backfill. Only new uploads get `sized/…@128/512.webp` (avatars) and `@640/1080.webp` (feed photos); an old URL has no `sz=` marker and is drawn as before. A one-off script could re-render the existing ~club-size set; not written, it would write to prod storage.
- **Supabase's own image transformations (`/render/image/…?width=`) instead?** Default: not used — it needs the Pro plan's transformation add-on and bills per origin image; the upload-time copies cost one sharp pass and a few KB of storage each.

## Task 183 — photo gallery albums

- **Which week should the gallery group by?** Default shipped: the *plan* week (Sunday–Saturday), because a photo folder is a club session and sessions are planned Sun–Sat. Not the activity week. Event albums take every folder dated inside the event's `[date, end_date]`. `GET /api/photos/albums?by=week|event` (keyset `cursor`) and `GET /api/photos/albums/photos?key=` (offset paging) use the existing signing (mirrored copy, else a signed Drive link), member-only. Open: Monday weeks instead, and should videos be in albums too (photos only for now)?
## Task 226 — Academy weekly report anchors + dry-run preview

- **The km column counts the Monday activity week inside the reported plan week (watch's numbers). If the report day is ever set to Sunday, that activity week is still running when the mail goes — send on Monday only, or keep the configurable day?** Default shipped: day stays configurable (default Monday, when both weeks are complete); the mail's note names the exact Mon–Sun dates the km cover.
- **Should an academy coach be able to preview (dry run) only their own trainees' rows?** Default shipped: yes — coach sees own rows and no recipient addresses; the manager sees the whole mail exactly as it would go.
## Task 185 — staff moderation API

- **Should the reporter be told when their report is acted on?** Default shipped: nobody is notified — not the reporters, not the author. `POST /api/moderation/reports {reportId, action: dismiss|resolve|hide, note?}` decides on the report's *target*, so every open report on that post/comment/message closes at once, and one `moderation_actions` row (migration 348) records who, what, the outcome and how many reports it closed. "Hide" uses the content's own soft delete (feed `deleted_at`, Stream soft delete for chat). Drive photos answer 422. Open: notify reporters? And should hide on a photo untag/hide it from the gallery?
- Separate routes (`/api/moderation/reports`, `/api/moderation/actions`); the existing `/api/moderation/report` (and #155's dedupe change to it) is untouched.
## Task 220 — group chat mute / leave (migration 385, on 370's `group_chat_mutes`)

- **May a runner leave their own group's chat (not just mute it)?** Default shipped: yes, like WhatsApp — leaving only removes them from the chat (list, Stream channel, pushes), never from the group, and they can rejoin any time with no approval. Staff can't see who left. If you want "mute only" for a member's own group, it is one check in `/api/group-chat/leave`.
- **Mute lengths:** shipped 8 hours / 1 week / always (WhatsApp's set). Say if you want different ones.

## Task 219 — group chat push payloads (builds on #220's mute)

- Decided by the owner (29.11): aligned to main's b27 chat @mention push — kind `group_chat_mention`, main's routing (a mute wins over a mention) and main's copy. The planner keeps its own value: one planner for the real send and the staff dry run, mutes (timed + b27 on/off) and blocks respected, the dry run names nobody.
## Task 191 — Garmin credential health for staff

- **Should the reconnect prompt be pushed to the member automatically, or only shown to staff to send?** Default shipped: built, never sent. `GET /api/admin/garmin-health` returns it per refused athlete in their language; nothing sends it. #230 already gives the member's own screen `garminReconnect`.
## Task 186 — join-request decision: reason, pace suggestion, audit

- **Should approve fall back to the pace suggestion when the approver sends no group?** Default shipped: no — the suggestion is applied only with an explicit `acceptSuggestion: true`; without a group it is still `group-required`. The reason is staff-only and never mailed. #179's reason codes (on `signup_requests`) and this free-text audit row can coexist; say if you want one of them only.
## Task 193 — cron overlap lock

- **When the lock table cannot be read (migration 355 not applied, database hiccup), should the sync run anyway or skip?** Default shipped: run anyway (fail open), logged as `[cron-lock] ... running unlocked` — the same behaviour as before the lock existed. Only `cron/sync` takes the lock; `withCronLock` is generic if you want it on tick/wellness too.
## Task 165 — Staff status API

- **Want a web page on top of `GET /api/admin/status`, and alert thresholds?** Default shipped: the API only (counts + timestamps, staff-only, no-store). No thresholds are applied; the public `/api/health` keeps the alerting verdicts. Cron detail is per-cron once `cron_runs` (#236) is applied, the tick heartbeat until then.

## Task 197 — iOS route contracts

- **Should a new enum value (e.g. a sixth feed item `type`) count as breaking?** Default shipped: yes — Swift `Codable` string enums throw on an unknown value, so `iosRouteContracts` fails until the baseline is re-accepted (`cp docs/contracts/ios-routes.json docs/contracts/ios-routes.baseline.json`). If the native app decodes enums leniently (`unknown` fallback case), say so and the rule can drop to a warning.

## Task 233 — contracts for every iOS-called route

- **Contract the academy trainee routes (`/api/academy/today`, `/api/academy/workout`, `/api/academy/week*`) now?** Default shipped: no. `ios/docs/API_CONTRACT.md` marks them phase 2, so they are listed in `docs/contracts/ios-called-routes.json` as excluded with that reason (as are `feed/posts`, `feed/media`, the Strava callback redirect, and the gap proposals that have no route yet). When the app starts calling one, flip its entry to a `contract` id and add the schema; the test forces both.
## Task 170: no `any` outside catch clauses

- **Should the src/ ratchet fail on a stale baseline, like #224's does for src/app/api?** Default shipped: no. It fails only when a file gains an `any`. #205 and #224 remove `any` in parallel, so a strict check would turn main red for whichever PR merged second. Once those merge, switching to strict is a one-line change.

## Task 232 — error codes on the remaining routes

- **Should `/api/auth/email-code` keep its own codes (`wrong-code`, `expired`, `bad-code`, `unknown-link`) or fold them into the catalogue (`session_invalid` / `bad_request` / `not_found`)?** Default shipped: its own codes, the same slugs its `error` already carried — the sign-in screen has to tell "wrong code, N left" from "expired", and two 401s with one catalogue code can't. The remaining ~1,935 inline literals stay on the ratchet; this PR converted the 16 iOS-called routes and 13 busy routes no open PR touches.
## Task 166 — One retry/backoff helper

- **Should Garmin calls retry?** Default shipped: no (1 attempt). Garmin SSO locks accounts that log in too often and #230 already backs off a refused credential; a GET-only retry for activity downloads can be switched on in `RETRY_POLICY.garmin` later.
- **Retry pushes on a timeout?** Default: no — a timed-out push may already be on the phone, and a duplicate notification is worse than a missed retry. Pushes retry only on refused connections, 429 and 503.
## Task 149 — Valencia schedule in Israel and Spain time

- **Where do the departures live, and should events carry an explicit time zone?** The server has no departure-specific data: the Wed/Thu/Fri 2–4.12 departures are whatever events (or event blocks) the staff authored, so the tests use fixture events at Ben Gurion. Shipped: every event in `GET /api/events` and `GET /api/events/{id}` gets an additive `schedule` (UTC `starts_at` + the wall clock at the venue and in Israel), the zone read from the venue's coordinates (Israel / Spain) and otherwise Israel. Default: no migration, no `time_zone` column — if a future trip is outside Israel/Spain, add `events.time_zone` (the code already honours it when present). Also: if the departures are inside a `schedule`/`travel_lodging` block rather than their own events, their times are not converted — tell me the block's config shape and I'll cover it.
## Task 156 — @mentions in comments and group chat

- **Should a mention reach a coach whose `teammates` category is at its staff default (off)?** Default shipped: no — a mention is kind `mention` → category `teammates`, so a coach who never turned teammates on is not pushed (the inbox row is still written). Say if mentions should bypass the staff-quiet default.
- **Group chat text now carries the feed's `@[Name](id)` token when the composer inserts one.** The web/native chat bubble must render it as @Name (`renderMentionSegments`). Default: server only; no client change in this PR.
## Task 204 — seed: race-live in progress

- **Wire `buildRaceLiveScenario` into `scripts/seed-dev.mts` once #233/#263 merge (runners = the seed club's first 8, viewers = 3 others, anchor = the seed's anchor date at 10:25Z)?** Default shipped: the pure builder and its tests only. `scripts/seed-dev.mts` does not exist on main yet, and editing it here would conflict with #233/#263. The access-groups scenario is not built: its tables come from #245, which is unmerged.

## Task 176 — Race-live load guard

- **Are the in-memory, per-instance limits right for race morning: 12 position writes/min per runner, 6 board builds/min per viewer, degraded mode at 8 boards building at once or 80 built in 10 s on one instance?** Default shipped: those numbers. A viewer over the limit gets their own last board back (200, `degraded: "viewer-limit"`); a busy instance serves one shared no-viewer snapshot per event (no positions, no opted-out runners, rebuilt at most every 15 s); a failing DB serves the last snapshot up to 10 min old (`degraded: "error"`). Cached boards never carry positions older than 60 s. The viewer page ignores the new `degraded`/`snapshotAt` fields for now; showing a "delayed" note is a UI follow-up.

## Task 146 — race-day dry run

- **A phone that restarts mid-race loses the distance run while it was off (≈ 700 m for 3 min).** Should the server fill the gap (e.g. estimate from the last pace × offline time, or snap to the next official split), or keep showing only what was measured? Default shipped: nothing changes in the server — the dry run just measures and documents it (docs/race-day-dryrun.md). The board's official splits are unaffected.
## Task 182 — group chat photo messages

- **How long should a chat photo link live, and should we keep the camera original?** Default shipped: links are signed for 5 minutes per read (the client re-asks with `GET /api/group-chat/photos?messageIds=`), and only three re-encoded WebP sizes (320 / 1080 / 2048 long edge, EXIF and GPS dropped) are stored in the private `group-chat-media` bucket (migration 347) — the original is never kept. Open: longer TTL for flaky connections, or a full-resolution download for staff?
- Built standalone from main (does not import #255's variant helpers or #246's `/api/files` route, both still open); when those merge, the sharp step can move onto `lib/images/variants-server.ts`.

## Task 157 — Kudos counts consistent between feed, run detail and notifications

- **`GET /api/activities/[id]/kudos` has no verified viewer (the service worker calls it), so it answers as a non-staff member: a test account's kudos is hidden from everyone but that account.** Staff see those kudos on the feed card but not here. Default shipped: the member view. Gating the route on a session would change who can call it, so that is left for a decision.

## Task 213 — names next to a choice/vote/answer: sweep

- **Pack breakdowns still name an opted-out runner.** `/api/groups/leaderboard` → `groupLeaderboards` (the pack card's per-person km, summed for the pack total and matched by member id on the pack page) still lists people with `leaderboard_opt_out`; the flat club rankings no longer do. Should the opt-out hide them inside their own pack too? Default shipped: no — the pack card needs them for its total, and the pack sees each other at practice anyway.
- **Event registrations (`/api/events/[id]/registrations`, any member) and the practice lineup (`/api/attendance/lineup`, yes-answers only) name people next to their answer, with no opt-out column.** Want a "don't show me in who's coming" switch? Default shipped: no change (no such flag exists).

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
