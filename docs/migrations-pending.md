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

## Owner item 21 — white papers in the "מקצועי" tab (flag `native_white_papers`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 421 | `supabase/migrations/421_content_white_papers.sql` | pro white papers | `content_items.category` (NULL / `white_paper`), `file_path`, `file_mime` (`application/pdf` / `image/webp`), `file_bytes` (≤ 15 MB), index `(category, created_at DESC)`, **private** bucket `content-files` | **Run after merge; not applied.** After 407. Before it: `GET /api/pro/white-papers` answers `{ available: false, section, publishTo, items: [] }`, POST 503 `unavailable`. Existing rows keep `category` NULL. No storage.objects policy (service role + signed links only). Verify: `SELECT column_name FROM information_schema.columns WHERE table_name = 'content_items' AND column_name IN ('category','file_path','file_mime','file_bytes');` (4) and `SELECT id, public FROM storage.buckets WHERE id = 'content-files';` (public = false). |

## S9 — a record of "view as"

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 465 | `supabase/migrations/465_view_as_log.sql` | view-as record | `view_as_log` (which admin viewed whose account, and when) | **Not applied.** No order with other files. Before it: the view opens as today, nothing is recorded, one log line per view and server. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.view_as_log');` |

## R119 — the club's health declaration (switch `health_declaration`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 466 | `supabase/migrations/466_health_declarations.sql` | health declaration | `health_declarations` (who signed which version, when, the exact text) | **Not applied.** No order with other files. Before it: the routes answer 503 `unavailable`, and a deletion skips the table. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.health_declarations');` Its second part is a draft with no number, `supabase/drafts/health_declaration_v2.NOT-RUN.sql`: after 466, not before the owner says so; the routes need both. |

## 135 — results that enter a top 10 wait for an admin (switch `club_result_approval`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 468 | `supabase/migrations/468_result_approvals.sql` | result approval | `result_approvals` (a result and what was decided about it), `result_approval_events` (who decided, when), function `decide_result_approvals` | **A draft; not applied.** No order with other files. Before it: the switch acts as off and every table is as today; a deletion skips the table. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.result_approvals');` |
| 469 | `supabase/migrations/469_evening_map.sql` | the pack's evening map (R52) | `evening_map_lines` (a run's line, already cut and coarse, until the next evening), `evening_map_people` (who was named on an evening's map, no place in it, until the next evening), `evening_map_squares` (squares of 200 m that a runner's hidden areas are drawn around, 90 days) | **Not applied.** No order with other files; it changes no existing table. Before it: the map answers "nothing yet", and a deletion skips the tables. Service role only (RLS on, no policies). The way back is in the file. Verify: `SELECT to_regclass('public.evening_map_lines'), to_regclass('public.evening_map_people'), to_regclass('public.evening_map_squares');` |

## 136 — the club's file library (switch `file_library`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| none yet | `supabase/drafts/file_library.NOT-RUN.sql` | file library | `file_library_items`, `file_library_log`, the pinned brand folder, **private** bucket `file-library` (200 MB a file) | **A draft without a number; not applied**, so not in `expected-schema.json`. Before it: the page says the library is not set up. Check the storage plan's own file size limit. Service role only (RLS on, no policies). |

## 138 — the club's sponsors (switches `club_sponsors` and `club_sponsor_benefits`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| none yet | `supabase/drafts/club_sponsors.NOT-RUN.sql` | sponsors | on `sponsors`: `kind`, `is_open`, `signed`, `logo_path`, `updated_by`, placement `club`; `sponsor_benefits` (one text per audience); **private** bucket `sponsor-logos` | **A draft without a number; not applied**, so not in `expected-schema.json`. **After 412.** Before it: the page says it is not set up, a member gets an empty list, and `/api/sponsors` answers as today. |

## 23.12 — three more report types (App Store guideline 1.2; switch `chat_reports_in_list`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 462 | `supabase/migrations/462_content_reports_chat_types.sql` | report types | `content_reports.target_type` also takes `group_chat_message`, `meetup_message`, `workout_share` (the CHECK is replaced, no row changes) | **Not applied.** Apply it before the switch is turned on. Switch off: the three are refused with 400, as today. Switch on without it: 503. After either the app sends the report to `/api/feedback`. |

## N-SIGNIN-PWD — a password a member chose (switch `signin_password`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 467 | `supabase/migrations/467_member_passwords.sql` | post-launch/f-signin-pwd | `member_passwords` (scrambled, scrypt), `member_password_tries` (keyed hashes, for the limits) | **Not applied.** No order with other files. One step, with a way back in the file. Before it: the routes answer 503 `unavailable`, and a deletion skips the table |
| none yet | `supabase/drafts/member_password_links.NOT-RUN.sql` | post-launch/signin-v2-srv | `member_password_links` (who sent a link for a password, for whom, when, used or not; keyed hashes) | **A draft without a number; not applied**, so not in `expected-schema.json`. **After 467.** Switch `staff_password_reset`, off. Before it: the routes answer 503 `unavailable`, and a deletion skips the table |

## U21 as manual contact only (switch `u21_contact_only`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| none yet | `supabase/drafts/u21_contact_requests.NOT-RUN.sql` | post-launch/u21-contact-srv | `u21_contact_requests` (name, phone, birth date, a parent's phone under 18, status and its times) | **A draft without a number; not applied**, so not in `expected-schema.json`. Before it: a send answers 503 `unavailable` and says it was not sent, and the staff list says it is not set up. Service role only (RLS on, no policies). |
| none yet | `supabase/drafts/u21_joined_and_moves.NOT-RUN.sql` | UNDER 21 as a regular request | `u21_contact_requests`: status `joined`, `moved_from`, phone and birth date may be empty. `signup_requests`: status `moved` | **After the one above; not applied.** Before it: "joined" and a move answer 503 `unavailable`; the rest works. No row changes. |

## 2.1 — one person who signed up twice (switch `native_mgmt_signup_twins`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| none yet | `supabase/drafts/signup_twins.NOT-RUN.sql` | signup twins | `signup_twins` (two refs, what was decided, by whom and when; no personal data) | **A draft without a number; not applied**, so not in `expected-schema.json`. **After `u21_joined_and_moves`.** Before it: the marks are shown, and a decision answers 503 `unavailable` with nothing changed. No existing row changes. Service role only. |
| none yet | `supabase/drafts/account_joins.NOT-RUN.sql` | account join | `account_joins` (ids, which details changed places, which rows moved; no personal data), functions `join_accounts` and `undo_account_join`, and a trigger on `athletes.status` that acts only on a sleeping account | **A draft without a number; not applied. After the one above.** Before it: joining answers 503 `unavailable` with nothing changed. Tried on a scratch Postgres 16 with made-up rows: after the way back every table is as it was. Service role only. |

## 31.12 — private messages between members (switch `native_member_chat`, default off)

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 471 | `supabase/migrations/471_member_messages.sql` | member chat | `member_messages` (one row per message), function `member_chat_inbox`, and `content_reports.target_type` also takes `member_message` | **Not applied.** After 462, if that one is applied too (471 names its types as well). Before it: `/api/member-chat*` answer 503 `unavailable`. Service role only (RLS on, no policies). Verify: `SELECT to_regclass('public.member_messages');` |

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 473 | `supabase/migrations/473_member_messages_delivered.sql` | ticks in private messages | `member_messages.delivered_at` and an index for it | **Not applied.** After 471. Before it: the sender sees "sent" and then "read", without "delivered". |
