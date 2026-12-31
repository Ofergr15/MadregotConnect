# Migrations pending — Valencia race-live chain (round 11, task 300)

Files only; nothing here is applied. Paste each into the Supabase SQL editor **after its PR merges**,
in this order. Every file is idempotent (`ADD COLUMN IF NOT EXISTS`), so a re-paste is harmless.
All code paths work before the paste (each route falls back when the column is missing).

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 1 | `supabase/migrations/380_race_position_sharing_stopped.sql` | #154 (also carried, byte-identical, by #288) | `race_entries.sharing_stopped_at`, `race_positions.source` | Paste once, when the first of #154 / #288 merges. "Stop sharing my location" holds only after this. |
| 2 | `supabase/migrations/365_race_positions_gap_fill.sql` | #320 (also carried, byte-identical, by #348) | `race_positions.gap_fill_m` | Read/written only with `RACE_LIVE_GAP_FILL=1` (default off). |
| 3 | `supabase/migrations/382_race_positions_gap_fill_sec.sql` | #348 | `race_positions.gap_fill_sec` | **After 365.** Verify: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'race_positions' AND column_name = 'gap_fill_sec');` |
| 4 | `supabase/migrations/399_race_official_audit.sql` | claude/r17-official-results-admin | table `race_official_audit` | Audit of the staff's gun-time edits and pasted official results. Optional: until pasted the writes save and the audit is skipped. |

#338 (spectator polish), #342 (results feed) and #326 (replay e2e) carry no migration.

Merge order for the chain: #154 → #288, #320 → #348, then #338, #342, #326. 380 and 365 are
independent of each other; the numbers are not the paste order (365 was reserved earlier, 380/382
later), so follow the table, not the file names.

Already on main and needed by the board: `320_race_live_start_at.sql` (gun time, added by #262; whether it is pasted on prod is not checked here).

## S4 — race results v2 (flag `race_results_v2`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 404 | `supabase/migrations/404_race_result_links.sql` | S4 race results | `race_result_links` (staff attach / no-run / hide per runner per race), `race_live_config.race_time_zone` | **Needs the owner's OK; not applied.** Before it: results derive automatically (`linksReady: false`), `PUT …/watch-link` answers 503 `unavailable`, the zone is inferred (Valencia → Europe/Madrid, else Israel). |

## Roi 12.12 item 12 — content items (flag `content_items`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 407 | `supabase/migrations/407_content_items.sql` | content items | `content_items` (event / zoom / content, audience club / academy / pack) | **Not applied.** Before it: GET answers `{ available: false }`, POST 503 `unavailable`. Service role only (RLS on, no policies). |

## Set 12.12 B5 — season change (flag `native_season_change`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 413 | `supabase/migrations/413_season_change.sql` | season change | `seasons` (draft / open / archived, one draft + one open at most), `season_answers` (continue / move per runner per season) | **Run after merge; not applied.** Before it: `GET /api/season/next` answers `season: null`, `GET /api/admin/season/next` 404 `not_found`, the POSTs and PUT 503 `unavailable`. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.seasons'), to_regclass('public.season_answers');` |

## T122 — workout library (flag `workout_library`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 406 | `supabase/migrations/406_workout_library.sql` | T122 | `workout_library` (one row per distinct workout per pack; RLS on, no policies) | **Ofer/Mac must apply; not applied.** Before it: plan saves skip the library silently, `GET /api/workouts/library` answers 200 `{ available: false, items: [] }`. Verify: `SELECT to_regclass('public.workout_library');` |

## Roi 12.12 item 4 — pro tab (flag `native_pro_tab`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 410 | `supabase/migrations/410_pro_weeks.sql` | pro week | `pro_weeks` (one row per plan week: focus, strength, nutrition, author) | **Not applied — run after merge.** Before it: GET answers the week with no sections, PUT 503 `unavailable`. Service role only (RLS on, no policies). |
## Roi 12.12 item 18 — sponsors (flag `native_sponsors`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 412 | `supabase/migrations/412_sponsors.sql` | sponsors | `sponsors` (name, tagline, https logo/link, placement home / event + event_id, active window, sort order) | **Not applied; run after merge.** Before it: `GET /api/sponsors` answers `200 { sponsors: [] }` (no card). Service role only (RLS on, no policies). |
## Owner item 14 — online academy track (flag `academy_online_track`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 420 | `supabase/migrations/420_academy_online_track.sql` | s3-academy-online-track | `athletes.academy_track_source`, `athletes.academy_online_cohort_id`, `academy_online_cohorts` (Zoom link + biweekly meeting per cohort), `academy_online_goals.updated_at/updated_by` | **Not applied; run after merge, after 411.** Before it: the track comes from the stored questionnaire when unset, cohort routes 503 `unavailable`, online trainees fall back to the season Zoom. Service role only. |
## Set 13.12 — online academy (flag `native_academy_online`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 411 | `supabase/migrations/411_academy_online.sql` | academy-online | `academy_online_goals`, `athletes.academy_track` | Not applied. Before it: `/api/academy/online/me` answers frontal + no goals, goal routes 503 `unavailable`. |
## Roi 12.12 item 12 option a — week suggestions (flag `ai_week_suggest`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 409 | `supabase/migrations/409_week_suggestions.sql` | week-suggestion | `week_suggestions` (staff drafts of next week per pack) | Not applied. Before it the routes answer 503 `unavailable`. |

## Set 13.12 C10 — U21 youth closed world (flags `youth_u21` / `u21_entry` stay off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 414 | `supabase/migrations/414_youth_closed_world.sql` | U21 closed world | `athletes.is_youth` (+ partial index), `athletes.birth_date` (already on prod: no-op), CHECK `u21` role ⇒ `is_youth`, `youth_health` (staff-only health card), `youth_guardian_consent` (consent history), `u21` rows in `role_tab_permissions` + `role_mobile_tab_permissions` | **Run after merge; not applied.** Before it: the gate sees no `is_youth` column, so there are no youth and nothing is filtered. Service role only for the two new tables (RLS on, anon/authenticated revoked). Verify: `SELECT column_name FROM information_schema.columns WHERE table_name = 'athletes' AND column_name IN ('is_youth','birth_date');` and `SELECT to_regclass('public.youth_health'), to_regclass('public.youth_guardian_consent');` and `SELECT count(*) FROM role_tab_permissions WHERE role = 'u21';` (20). |
| 415 | `supabase/migrations/415_youth_messages.sql` | U21 youth messages | `youth_messages` (one youth ↔ the club's staff, text only, append-only), `u21` / `messages` row in `role_mobile_tab_permissions` + `role_tab_permissions` (u21 only) | **Run after merge, after 414; not applied.** Before it: GET/POST /api/youth/messages answer 503 `unavailable` (flag `youth_u21` off → 404 first). Service role only (RLS on, anon/authenticated revoked). Verify: `SELECT to_regclass('public.youth_messages');` and `SELECT role, tab, enabled FROM role_mobile_tab_permissions WHERE tab = 'messages';` (one row, `u21` / true) and the same on `role_tab_permissions`. |

## Owner 13.12 F3 — notifications read sync (flag `notif_read_sync`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 417 | `supabase/migrations/417_notification_read_state.sql` | notif-read-sync | `notification_read_state` (athlete × inbox `you`/`club` → `last_seen_at`, `last_seen_id`) | **Not applied; run after merge.** 415 / 416 belong to other lanes. Before it: `GET /api/notifications/read-state` answers every inbox as never marked, `POST /api/notifications/mark-all-read` 503 `unavailable`, the inbox as before. Service role only (RLS on, anon/authenticated revoked). Verify: `SELECT to_regclass('public.notification_read_state');` |

## F1 13.12 — pace band as a setting (flag `pace_band_setting`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 416 | `supabase/migrations/416_pace_band_settings.sql` | pace band setting | `pace_band_settings` (scope club / pack / trainee, `scope_key`, `sec_per_km` 0..30) | **Run after merge; not applied.** Before it: with the flag on every runner resolves to the default ±2, `GET /api/pace-band` answers `available: false`, the PUTs 503 `unavailable`; with the flag off nothing reads it. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.pace_band_settings');` |

## Owner item 21 — white papers in the "מקצועי" tab (flag `pro_white_papers`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 421 | `supabase/migrations/421_content_white_papers.sql` | pro white papers | `content_items.category` (NULL / `white_paper`), `file_path`, `file_mime` (`application/pdf` / `image/webp`), `file_bytes` (≤ 15 MB), index `(category, created_at DESC)`, **private** bucket `content-files` | **Run after merge; not applied.** After 407. Before it: `GET /api/pro/white-papers` answers `{ available: false, items: [] }`, POST 503 `unavailable`. Existing rows keep `category` NULL. No storage.objects policy (service role + signed links only). Verify: `SELECT column_name FROM information_schema.columns WHERE table_name = 'content_items' AND column_name IN ('category','file_path','file_mime','file_bytes');` (4) and `SELECT id, public FROM storage.buckets WHERE id = 'content-files';` (public = false). |

## S9 — a record of "view as"

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 465 | `supabase/migrations/465_view_as_log.sql` | view-as record | `view_as_log` (which admin viewed whose account, and when) | **Not applied.** No order with other files. Before it: the view opens as today, nothing is recorded, one log line per view and server. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.view_as_log');` |

## R119 — the club's health declaration (switch `health_declaration`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 466 | `supabase/migrations/466_health_declarations.sql` | health declaration | `health_declarations` (who signed which version, when, the exact text) | **Not applied.** No order with other files. Before it: the routes answer 503 `unavailable`, and a deletion skips the table. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.health_declarations');` |

## 135 — results that enter a top 10 wait for an admin (switch `club_result_approval`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 468 | `supabase/migrations/468_result_approvals.sql` | result approval | `result_approvals` (a result and what was decided about it), `result_approval_events` (who decided, when), function `decide_result_approvals` | **A draft; not applied.** No order with other files. Before it: the switch acts as off and every table is as today; a deletion skips the table. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.result_approvals');` |

## Session feedback — after quality sessions, long runs and the week (switch `session_review`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 453 | `supabase/migrations/453_session_reviews.sql` | #924 | `session_reviews` (one answer per runner per review), `session_review_questions` (admins' extra questions) | **Not applied.** No order with other files. Paste before switching it on: until then keep the switch off (with it on, the review form, its save and the staff summary fail, and the push stops each tick). Service role only. Verify: `SELECT to_regclass('public.session_reviews');` |

## Strava sign-in from the installed web app (no switch)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 469 | `supabase/migrations/469_login_handoff_code.sql` | Strava sign-in from the installed web app | `login_handoffs.grant_hash`, `login_handoffs.grant_attempts` | **Not applied.** Paste before the release that has the code; safe with the code that is live now. Before it: a Strava sign-in from the installed web app finishes where the login ended and isn't handed back to the app. Verify: `SELECT column_name FROM information_schema.columns WHERE table_name = 'login_handoffs' AND column_name LIKE 'grant_%';` returns 2 rows |
