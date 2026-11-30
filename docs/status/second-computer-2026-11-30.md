# Second computer — status (2026-11-30)

Generated from `gh pr list` on 2026-11-30. **Nothing was merged from this computer.** No `ios/`, no `.github/workflows`, no DB/prod writes, #245/#365/#366 untouched.

## Rounds

| Round | Tasks | Status |
|---|---|---|
| 1 | 1–15 | done |
| Night | 48–75 | done |
| 4 | 76–115 | done (85, 86, 89, 91, 112 skipped — covered by night PRs) |
| 5 | 116–145 | **not done here** — task list never received |
| 6 | 146–175 | done (160, 162, 163 skipped — covered) |
| 7 | 176–205 | done (201 skipped — lint already 0) |
| 8 | 206–235 | done (206/207/209 = merges into existing PRs) |
| 9 | 236–265 | done |
| 10 | — | run on the main computer |
| 11 | 296–320 | done (305 skipped — pages only on open #353/#355) |

**In progress:** nothing.

**Failed / blocked, and why:**
- #240, #304 and the nightly a11y workflow: pushing `.github/workflows` needs the `workflow` scope — owner declined. Left alone.
- Closing #253, #264, #363 (main already contains their work): blocked by the permission system — owner to close.
- 42 PRs show **red CI** only because their last CI run (07:32–09:21 on 29.11) ran before #390 made main green (09:41). Re-run CI on them (`gh pr checks` → re-run failed jobs) or merge main in; no code change expected.
- Production is behind main: `/api/health` and the race preflight return 404 on prod (found by #388). **Deploy before 6.12.**
- Prod DB reads with the service key are blocked here, so prices/verification were done from files + one pasted SQL.

## Open PRs from this computer

143 open. CLEAN+green: 98 · red CI (stale): 42 · DIRTY: 3.

| # | Title | State | Migration | Exposure | Valencia | Ready? |
|---|---|---|---|---|---|---|
| #143 | b25: club email center — one template, welcome + newsletter, delivery tracking | DIRTY | 222 | no |  | no |
| #153 | fix(auth): PWA Strava fallback handoff (Q26-1) | CLEAN | — | no |  | yes |
| #154 | fix(race-live): stop-sharing holds (Q26-5) | CLEAN | 380 | yes | yes | yes |
| #155 | fix(moderation,records): atomic report dedupe; weekly day bars follow the board (Q26-7, Q2 | CLEAN | 226 | yes |  | yes |
| #160 | fix(grading): lane detection needs evidence (Q27-2, Q27-3) | CLEAN | 227 | no |  | yes |
| #163 | review(email-center): #143 fixes: click-link privacy, suppression, resend guard, send budg | CLEAN | — | no |  | after base PR (branch claude/pensive-johnson-fbs70l) — after #143 |
| #179 | feat(admin): sign-up queue API with reject reasons + 10-min undo (task 62) | CLEAN | 240 | yes |  | yes |
| #180 | feat(features): GET /api/features/catalog — every flag with Hebrew label, description, ena | CLEAN | — | no |  | yes |
| #188 | chore(dead-code): remove 35 unreferenced exports in src/lib + charts (task 71, part 1) | CLEAN | — | no |  | yes |
| #189 | feat(group-chat): rate limit + report-a-message, migration 230 (task 53) | CLEAN | 230 | no |  | yes |
| #190 | chore(dead-code): remove unused components (task 71, part 2) | CLEAN | — | no |  | yes |
| #191 | feat(weekly-summary): opt-in Sunday 'your week' push, dry-run only (task 54) | CLEAN | — | yes |  | yes |
| #193 | feat(academy): week-vs-plan API with four engines' verdicts (task 55) | CLEAN | — | yes |  | yes |
| #195 | feat(store): order status history + staff-only API, migration 231 (task 56) | CLEAN | 231 | yes |  | yes |
| #196 | test(db): types vs migrations drift test; fix enum names; migration 241 records athlete_st | CLEAN | 241 | no |  | yes |
| #200 | fix(shoes): twins counted once, paged mileage, default-off retire alert (task 59) | CLEAN | — | no |  | yes |
| #201 | feat(profile): cached headline endpoint on the activity week (task 60) | CLEAN | — | yes |  | yes |
| #208 | feat(auth): admin login by JWT + role; shared password behind ADMIN_PASSWORD_LOGIN, defaul | CLEAN | — | yes |  | yes |
| #215 | fix(email-center): budget-cut bulk send stays unsent and resumes with only who was missed  | CLEAN | — | no |  | after base PR (branch claude/q-8-email-review) — after #163 |
| #222 | perf(volume): per-(athlete, week) cache keyed on a trigger-bumped change stamp, behind WEE | CLEAN | 270 | no |  | yes |
| #225 | feat(events): RSVP reminder data for staff — who hasn't answered, dry run, default off (ta | CLEAN | — | yes |  | yes |
| #228 | feat(store): order status transition rules + reason on the audit row, migration 250 (task  | CLEAN | 231, 250 | no |  | yes — after #195 |
| #229 | refactor(pace): one m:ss formatter + strict parser in src/lib/pace (task 105) | red CI (stale) | — | no |  | re-run CI |
| #231 | fix(api): every 4xx/5xx body carries error; 87 raw .message 500s → internalErrorBody; shap | red CI (stale) | — | no |  | re-run CI |
| #232 | feat(chat): unread per group in one Stream query + idempotent mark-read (task 87) | CLEAN | — | no |  | yes |
| #234 | refactor(groups): colours/names via resolveGroup in 4 more places + ratchet (task 106) | red CI (stale) | — | no |  | re-run CI |
| #236 | feat(cron): every cron writes a cron_runs row + staff GET /api/admin/cron-runs (task 93, m | CLEAN | 383 | yes |  | yes |
| #237 | feat(chat): member-gated, paginated message search within a group (task 88) | CLEAN | — | yes |  | yes |
| #240 | feat(records): club records podium per distance — tie rules + manual-entry gate (task 90) | DIRTY | — | no |  | no |
| #241 | test(speed): threads + un-isolated pool for leak-free files — npm test ~38 s → ~16 s (task | CLEAN | — | no |  | yes |
| #246 | feat(storage): private buckets — 8 of 9 go private, read via gated /api/files (migration 2 | CLEAN | 300 | yes |  | yes |
| #247 | feat(feed): first comment + latest 2 on long threads; blocked commenters out of preview/co | CLEAN | — | yes |  | yes |
| #248 | feat(manager-home): waiting counts + this week by pack (task 150) | red CI (stale) | — | no |  | re-run CI |
| #249 | fix(feed): stable keyset cursor — strict parse, µs-safe encode, id-dedupe (task 161) | red CI (stale) | — | no |  | re-run CI |
| #251 | i18n(he): copy lint for gender slashes + masculine imperatives, 126 he.json fixes (task 17 | red CI (stale) | — | no |  | re-run CI |
| #252 | feat(mentions): @mentions in group chat, @Name previews, one push per tag, blocks respecte | CLEAN | — | no |  | yes |
| #253 | feat(race-live): stale rows show last split + 'עודכן לפני X דק׳' (task 147) | red CI (stale) | — | no | yes | re-run CI |
| #254 | feat(admin): who hasn't run + bulk-message dry run, rate-limited and audited (task 151) | CLEAN | 325 | yes |  | yes |
| #255 | feat(images): sized WebP variants on upload — avatars 128/512, feed photos 640/1080 (task  | CLEAN | 300 | yes |  | yes — after #246 |
| #256 | docs(api): OpenAPI 3.1 spec for public + member routes, generated + freshness test (task 1 | red CI (stale) | — | no |  | re-run CI |
| #257 | fix(kudos): run-detail kudos count and givers match the feed; exact givenByMe (task 157) | CLEAN | — | yes |  | yes |
| #258 | feat(week-summary): best of the week - longest run, fastest km, streaks (task 158) | red CI (stale) | — | no |  | re-run CI |
| #259 | fix(prs): twin-safe new-PR detection, once per run; feed card behind personal_record_feed  | CLEAN | — | yes |  | yes |
| #260 | feat(packs): atomic, audited pack move with a watch effect summary (task 152) | CLEAN | 326 | no |  | yes |
| #261 | feat(retention): daily purge of old notifications, logs, race positions — dry run by defau | red CI (stale) | — | no | yes | re-run CI |
| #264 | test(race-live): Playwright smoke for the live viewer + event-page entry on seeded data (t | red CI (stale) | — | no | yes | re-run CI |
| #265 | feat(events): event schedule in venue + Israel time; Valencia departures and 08:15 start ( | CLEAN | — | no | yes | yes |
| #266 | docs(flags): feature-flag audit — 113 keys, readers, stale switches, removal plan (task 16 | red CI (stale) | — | no |  | re-run CI |
| #267 | feat(composer): scheduled messages/polls model + dry-run sender cron (task 153) | CLEAN | 327 | no |  | yes |
| #269 | feat(polls): per-pack results breakdown, staff-only (task 154) | CLEAN | — | yes |  | yes |
| #270 | refactor(types): no any in coach roster + testing readiness; src/ no-any ratchet outside a | red CI (stale) | — | no |  | re-run CI |
| #271 | feat(status): staff GET /api/admin/status — syncs, crons, error counts, queues (task 165) | CLEAN | — | yes |  | yes |
| #272 | feat(reliability): one retry/backoff helper for Strava, Resend, web push, APNs, Anthropic  | CLEAN | — | no |  | yes |
| #273 | fix(surveys): only a poll's audience votes / sees who voted + docs/round-6-summary.md (tas | CLEAN | — | yes |  | yes |
| #274 | feat(cron): overlap lock so no two syncs run at once (task 193) | CLEAN | 355 | no |  | yes |
| #275 | feat(chat): read receipts + per-member unread, migration 345 (task 180) | CLEAN | 345 | yes |  | yes |
| #277 | test(contracts): JSON Schemas for the 20 iOS routes + breaking-change gate (task 197) | red CI (stale) | — | no |  | re-run CI |
| #278 | feat(join): join-request decision — reason, pace-based group suggestion, audit (task 186,  | CLEAN | 350 | yes |  | yes |
| #279 | feat(garmin): staff credential health — who Garmin refused, with a reconnect prompt (task  | CLEAN | — | yes |  | yes |
| #280 | feat(chat): 15-min edit/delete window, staff delete, audit row per change, migration 346 ( | CLEAN | 346 | no |  | yes |
| #281 | docs: race-day runbook — T-24h/T-1h/start/finish checks, health API, rollback (task 177) | red CI (stale) | — | no | yes | re-run CI |
| #283 | feat(pain): staff follow-up status + private notes, routed recipients only (task 187, migr | CLEAN | 351 | yes |  | yes |
| #284 | fix(strava): verify webhook events + dedupe across instances (task 192) | CLEAN | 356 | no |  | yes |
| #285 | feat(chat): photo messages — private bucket, 3 sizes, 5-min signed links, migration 347 (t | CLEAN | 347 | yes |  | yes |
| #286 | test(i18n): ICU parse/kind/tag parity for he+en; fix en editVideosHint unclosed tag (task  | red CI (stale) | — | no |  | re-run CI |
| #287 | feat(finance): who-hasn't-paid list + CSV export, manager-only (task 188) | CLEAN | — | yes |  | yes |
| #288 | feat(race-live): live share expiry — no position after stop-sharing or finish + 2 h (task  | CLEAN | 380 | yes | yes | yes — after #154 |
| #289 | feat(photos): gallery albums per club week / event, paged, signed thumbnails (task 183) | CLEAN | — | yes |  | yes |
| #290 | fix(data): page five more reads past Supabase's 1000-row cap (task 194) | red CI (stale) | — | no |  | re-run CI |
| #292 | feat(api): stable error `code` on the shared error paths + catalogue, client fallback, rat | CLEAN | — | no |  | yes |
| #293 | feat(week-summary): group comparison + 4-week trend on the activity week (task 184) | CLEAN | — | yes |  | yes |
| #294 | fix(dates): activity dates through utils helpers + ratchet (task 195) | red CI (stale) | — | no |  | re-run CI |
| #295 | docs: web release checklist — migrations, flags, What's New approval, verify, rollback (ta | red CI (stale) | — | no |  | re-run CI |
| #296 | feat(push): dry-run transport — full pipeline + per-device delivery log, nothing sent (tas | red CI (stale) | — | no |  | re-run CI |
| #297 | feat(moderation): staff queue, dismiss/resolve/hide on the target, audit trail, migration  | CLEAN | 348 | yes |  | yes |
| #298 | chore(dead-code): remove 4 unreferenced components (task 200) | red CI (stale) | — | no |  | re-run CI |
| #301 | feat(attendance): member self check-in + staff day view, migration 352 (task 189) | CLEAN | 352 | yes |  | yes |
| #302 | feat(coach): private coach notes per athlete, staff-scoped, migration 353 (task 190) | CLEAN | 353 | yes |  | yes |
| #303 | fix(surveys): anonymous polls never return voter names, staff included (task 212) | red CI (stale) | — | yes |  | re-run CI |
| #304 | ci: parallel typecheck/test-shards/lint/build + cached node_modules, under 4 min (task 228 | DIRTY | — | no |  | no |
| #306 | feat(academy): trainee week view API — seven plan days, four engines, watch-first (task 22 | CLEAN | — | yes |  | yes — after #193 |
| #307 | feat(chat): mute a group chat / leave and rejoin it, migration 370 (task 220) | CLEAN | 382 | yes |  | yes |
| #310 | feat(moderation): auto-hide after N reports from different members, staff pushed, dismiss  | CLEAN | 348 | yes |  | yes — after #297 |
| #311 | fix(privacy): names next to a choice — kudos givers need a session, opted-out runners off  | red CI (stale) | — | yes |  | re-run CI |
| #312 | feat(week-summary): GET /api/week-story/card — one read for the iOS card + contract test ( | CLEAN | — | yes |  | yes — after #258, #293 |
| #313 | feat(academy): coach dashboard API — this week + last 4, missed-quality flags, own trainee | CLEAN | — | yes |  | yes |
| #314 | perf(dashboard): page JS 126 → 29 kB gzip — share sheet + session modal on demand, release | red CI (stale) | — | no |  | re-run CI |
| #315 | feat(api): error codes on the 16 iOS-called routes + 13 busy ones; client fallback err.cod | CLEAN | — | no |  | after base PR (branch claude/r7-202-error-codes) — after #292 |
| #317 | feat(chat): one push planner for group chat messages + @mentions, mute/blocks respected, s | CLEAN | 382 | yes |  | yes — after #307 |
| #318 | test(speed): pool split module + guard that no test file is lost by the speed split (task  | CLEAN | — | no |  | after base PR (branch claude/r4-109-test-speed) — after #241 |
| #320 | feat(race-live): estimate a restarted phone's offline gap, behind RACE_LIVE_GAP_FILL (task | CLEAN | 365 | no | yes | yes |
| #321 | feat(academy): weekly report on plan + activity anchors, dry-run preview endpoint (task 22 | CLEAN | — | yes |  | yes |
| #322 | feat(photos): staff web upload into gallery albums — multi-file, 640/1080 WebP, member-onl | CLEAN | 371 | yes |  | yes — after #255, #289 |
| #324 | feat(academy): coach invite by email (dry-run mail) + token-scoped join, migration 375 (ta | CLEAN | 375 | yes |  | yes |
| #326 | test(race-live): end-to-end replay of 25 runners through the real routes, 5 checkpoints +  | CLEAN | — | no | yes | yes |
| #327 | test(contracts): every iOS-called route has a contract or a stated reason — 32 schemas (ta | CLEAN | — | no |  | after base PR (branch claude/r7-197-ios-contract-tests) — after #277 |
| #328 | docs+fix: round-8 summary; real calendar dates + manual-run caps in 5 api routes (task 235 | red CI (stale) | — | no |  | re-run CI |
| #329 | perf(race-live): spectators read one shared 5 s snapshot of the board (task 218) | CLEAN | — | no | yes | yes |
| #331 | feat(chat): web group chat with a per-member mute bell and quiet unread badge (task 245) | CLEAN | — | no |  | yes |
| #333 | docs(race-live): race PRs not merged yet — trial-merge dry run PASS + #276×#329 resolution | CLEAN | — | no | yes | yes |
| #334 | feat(observability): Sentry-style server error groups + staff "שגיאות השרת" page, migratio | CLEAN | 397 | yes |  | yes |
| #335 | feat(staff): "מחכה לך" page in a new כלי צוות hub — join, pain, unpaid with their actions  | CLEAN | — | no |  | yes — after #248 |
| #337 | feat(chat): web group chat photos — send, signed links per read, in-page viewer (task 246) | CLEAN | 347 | no |  | yes |
| #338 | feat(race-live): spectator viewer — Hebrew + English, per-runner 'updated X ago', offline  | CLEAN | — | no | yes | yes |
| #339 | feat(staff): "מי עוד לא רץ" page with a dry-run bulk message + preview (task 251, on #254) | red CI (stale) | 325 | yes |  | re-run CI — after #254 |
| #340 | feat(week-summary): web weekly summary card at /dashboard/my-week, matching the app (task  | red CI (stale) | — | no |  | re-run CI |
| #342 | feat(race-live): post-race results card per finisher, chip time when typed, dry run by def | CLEAN | — | yes | yes | yes |
| #343 | feat(staff): pack move screen — watch-effect summary shown before confirm (task 252, on #2 | CLEAN | 326 | yes |  | yes — after #260 |
| #344 | feat(photos): web gallery albums page with an in-page viewer, over #289 (task 248) | red CI (stale) | — | no |  | re-run CI |
| #347 | feat(composer): read-only dry-run send for a scheduled message/poll draft (task 253a, on # | CLEAN | 327 | yes |  | yes — after #267 |
| #348 | feat(race-live): estimated offline segment flagged on the board and left out of the ETA; n | CLEAN | 365, 382 | no | yes | yes — after #320 |
| #349 | feat(staff): scheduled messages/polls composer UI with dry-run send (task 253, on #267 + # | CLEAN | 327 | yes |  | yes |
| #351 | fix(feed): one source for kudos/comment counts and 'liked by me' — feed, run detail, like  | CLEAN | — | no |  | yes |
| #352 | a11y(chat): stable mute name, unread read as sentences, named file input + axe/keyboard te | CLEAN | 347 | no |  | yes — after #337 |
| #353 | feat(staff): coach notes + pain follow-ups on the athlete page, staff-only; members never  | CLEAN | 351, 353 | no |  | yes — after #302, #283 |
| #355 | feat(staff): attendance day view — self check-ins beside coach marks, confirm in one tap ( | CLEAN | 352 | yes |  | yes — after #301 |
| #356 | a11y(week-summary): day bars say their km to a screen reader + axe/keyboard tests (task 26 | red CI (stale) | — | no |  | re-run CI — after #340 |
| #357 | a11y(mentions): the @mention box is named when no label points at it + tests (task 262, af | red CI (stale) | — | no |  | re-run CI |
| #363 | fix(i18n): race-live viewer strings into messages/, off the no-Hebrew allowlist (ConfirmSt | CLEAN | — | yes | yes | yes |
| #368 | perf(api): 5 slowest member routes lose 1-5 sequential DB round trips, numbers inside (tas | CLEAN | — | no |  | yes |
| #369 | docs: migrations pending for the Valencia race-live chain, with paste order (task 300) | CLEAN | — | no | yes | yes |
| #370 | i18n(he): neutral copy for strings added since 27.11, no gender slashes (task 310) | CLEAN | — | no |  | yes |
| #371 | fix(format): m:ss paces and times never read ":60" — 9 formatters round the total first (t | red CI (stale) | — | no |  | re-run CI |
| #372 | fix(privacy): academy coach replies to / reads only their own trainees' workout feedback ( | red CI (stale) | — | no |  | re-run CI |
| #373 | fix(streak): week streak keeps last week at Monday 00:00–03:00 Israel on a UTC server (tas | red CI (stale) | — | no |  | re-run CI |
| #374 | fix(feedback): recurring back pain written in Hebrew is recognised (task 314) | red CI (stale) | — | no |  | re-run CI |
| #375 | fix(notifications): a bad schedule time is a 400; a one-field PUT keeps the stored schedul | red CI (stale) | — | no |  | re-run CI |
| #376 | fix(records): champions ?month=2026-13 is this month, not a 500 (task 316) | red CI (stale) | — | no |  | re-run CI |
| #377 | fix(dashboard): coach stats count Israel's month and every delivery (task 317) | red CI (stale) | — | no |  | re-run CI |
| #378 | fix(week-setup): a planned poll with a non-string question/options is a 400, not a 500 (ta | red CI (stale) | — | no |  | re-run CI |
| #380 | fix(api): a JSON body of null is a 400, not a 500, in 7 routes (task 319) | red CI (stale) | — | no |  | re-run CI |
| #381 | fix(public): landing-page club totals count every run once — ordered, error-checked paging | red CI (stale) | — | no |  | re-run CI |
| #382 | fix(staff): attention badge reads every feedback thread message — paged; a failed read is  | red CI (stale) | — | no |  | re-run CI |
| #383 | feat(group-chat): emoji reactions on messages, member-gated, flag off (task 304) | CLEAN | — | no |  | yes |
| #388 | feat(race-live): scripts/race-day-check.ts — READY / NOT READY from prod read-only routes  | CLEAN | — | no | yes | yes |
| #391 | fix(standings): squad attendance reads the squads' own RSVPs, paged (round-11 bug hunt) | red CI (stale) | — | no |  | re-run CI |
| #392 | fix(race-live): opted-out runners never reach a spectator from a cached board — audit + te | CLEAN | — | no | yes | yes |
| #393 | feat(academy): weekly report preview page for staff, dry run (task 306) | CLEAN | — | no |  | yes |
| #394 | feat(search): member search API — first name + pack, member-gated, rate-limited (task 308) | CLEAN | — | no |  | yes |
| #395 | feat(week-summary): Sunday 19:00 weekly summary push — dry-run sender, prefs + quiet hours | CLEAN | — | no |  | yes |
| #396 | feat(store): order status emails as dry-run previews for staff (task 307) | CLEAN | — | no |  | yes |
| #397 | docs: ready-to-merge list — 16 PRs green and clean on main (task 299) | CLEAN | — | no |  | yes |
| #398 | docs: round-11 summary — every r11 PR, Part A status, open questions (task 320) | CLEAN | — | no |  | yes |

**Other sessions' PRs (not touched):** #18 (u21-personal-coach, DIRTY), #83 (feat/account-deletion-anonymise, DIRTY), #84 (feat/as-member-preview, DIRTY), #87 (feat/recurring-surveys-api, CLEAN), #88 (feat/academy-pack-server, CLEAN), #89 (feat/nutrition-plans-api, DIRTY), #90 (feat/native-strava-signin, DIRTY), #245 (feat/access-groups, CLEAN), #384 (fix/race-live-db-errors, red CI (stale)), #386 (fix/strava-webhook-oracle, red CI (stale)), #389 (fix/rsvp-waitlist-order, red CI (stale))

## Recommended merge order (ready ones)

Valencia first, then no-migration/no-exposure, then exposure changes, then migrations. A base PR always comes before what is built on it.

| Step | PR | Why here |
|---|---|---|
| 1 | #265 feat(events): event schedule in venue + Israel time; Valenci | Valencia |
| 2 | #326 test(race-live): end-to-end replay of 25 runners through the | Valencia |
| 3 | #329 perf(race-live): spectators read one shared 5 s snapshot of  | Valencia |
| 4 | #333 docs(race-live): race PRs not merged yet — trial-merge dry r | Valencia |
| 5 | #338 feat(race-live): spectator viewer — Hebrew + English, per-ru | Valencia |
| 6 | #369 docs: migrations pending for the Valencia race-live chain, w | Valencia |
| 7 | #388 feat(race-live): scripts/race-day-check.ts — READY / NOT REA | Valencia |
| 8 | #392 fix(race-live): opted-out runners never reach a spectator fr | Valencia |
| 9 | #342 feat(race-live): post-race results card per finisher, chip t | Valencia; exposure |
| 10 | #363 fix(i18n): race-live viewer strings into messages/, off the  | Valencia; exposure |
| 11 | #320 feat(race-live): estimate a restarted phone's offline gap, b | Valencia; migration 365 |
| 12 | #348 feat(race-live): estimated offline segment flagged on the bo | Valencia; migration 365,382; after #320 |
| 13 | #154 fix(race-live): stop-sharing holds (Q26-5) | Valencia; migration 380; exposure |
| 14 | #288 feat(race-live): live share expiry — no position after stop- | Valencia; migration 380; exposure; after #154 |
| 15 | #153 fix(auth): PWA Strava fallback handoff (Q26-1) | safe |
| 16 | #180 feat(features): GET /api/features/catalog — every flag with  | safe |
| 17 | #188 chore(dead-code): remove 35 unreferenced exports in src/lib  | safe |
| 18 | #190 chore(dead-code): remove unused components (task 71, part 2) | safe |
| 19 | #200 fix(shoes): twins counted once, paged mileage, default-off r | safe |
| 20 | #232 feat(chat): unread per group in one Stream query + idempoten | safe |
| 21 | #241 test(speed): threads + un-isolated pool for leak-free files  | safe |
| 22 | #252 feat(mentions): @mentions in group chat, @Name previews, one | safe |
| 23 | #272 feat(reliability): one retry/backoff helper for Strava, Rese | safe |
| 24 | #292 feat(api): stable error `code` on the shared error paths + c | safe |
| 25 | #331 feat(chat): web group chat with a per-member mute bell and q | safe |
| 26 | #335 feat(staff): "מחכה לך" page in a new כלי צוות hub — join, pa | after #248 |
| 27 | #351 fix(feed): one source for kudos/comment counts and 'liked by | safe |
| 28 | #368 perf(api): 5 slowest member routes lose 1-5 sequential DB ro | safe |
| 29 | #370 i18n(he): neutral copy for strings added since 27.11, no gen | safe |
| 30 | #383 feat(group-chat): emoji reactions on messages, member-gated, | safe |
| 31 | #393 feat(academy): weekly report preview page for staff, dry run | safe |
| 32 | #394 feat(search): member search API — first name + pack, member- | safe |
| 33 | #395 feat(week-summary): Sunday 19:00 weekly summary push — dry-r | safe |
| 34 | #396 feat(store): order status emails as dry-run previews for sta | safe |
| 35 | #397 docs: ready-to-merge list — 16 PRs green and clean on main ( | safe |
| 36 | #398 docs: round-11 summary — every r11 PR, Part A status, open q | safe |
| 37 | #191 feat(weekly-summary): opt-in Sunday 'your week' push, dry-ru | exposure |
| 38 | #193 feat(academy): week-vs-plan API with four engines' verdicts  | exposure |
| 39 | #201 feat(profile): cached headline endpoint on the activity week | exposure |
| 40 | #208 feat(auth): admin login by JWT + role; shared password behin | exposure |
| 41 | #225 feat(events): RSVP reminder data for staff — who hasn't answ | exposure |
| 42 | #237 feat(chat): member-gated, paginated message search within a  | exposure |
| 43 | #247 feat(feed): first comment + latest 2 on long threads; blocke | exposure |
| 44 | #257 fix(kudos): run-detail kudos count and givers match the feed | exposure |
| 45 | #259 fix(prs): twin-safe new-PR detection, once per run; feed car | exposure |
| 46 | #269 feat(polls): per-pack results breakdown, staff-only (task 15 | exposure |
| 47 | #271 feat(status): staff GET /api/admin/status — syncs, crons, er | exposure |
| 48 | #273 fix(surveys): only a poll's audience votes / sees who voted  | exposure |
| 49 | #279 feat(garmin): staff credential health — who Garmin refused,  | exposure |
| 50 | #287 feat(finance): who-hasn't-paid list + CSV export, manager-on | exposure |
| 51 | #289 feat(photos): gallery albums per club week / event, paged, s | exposure |
| 52 | #293 feat(week-summary): group comparison + 4-week trend on the a | exposure |
| 53 | #306 feat(academy): trainee week view API — seven plan days, four | exposure; after #193 |
| 54 | #312 feat(week-summary): GET /api/week-story/card — one read for  | exposure; after #258, #293 |
| 55 | #313 feat(academy): coach dashboard API — this week + last 4, mis | exposure |
| 56 | #321 feat(academy): weekly report on plan + activity anchors, dry | exposure |
| 57 | #160 fix(grading): lane detection needs evidence (Q27-2, Q27-3) | migration 227 |
| 58 | #189 feat(group-chat): rate limit + report-a-message, migration 2 | migration 230 |
| 59 | #196 test(db): types vs migrations drift test; fix enum names; mi | migration 241 |
| 60 | #222 perf(volume): per-(athlete, week) cache keyed on a trigger-b | migration 270 |
| 61 | #195 feat(store): order status history + staff-only API, migratio | migration 231; exposure |
| 62 | #228 feat(store): order status transition rules + reason on the a | migration 231,250; after #195 |
| 63 | #260 feat(packs): atomic, audited pack move with a watch effect s | migration 326 |
| 64 | #267 feat(composer): scheduled messages/polls model + dry-run sen | migration 327 |
| 65 | #274 feat(cron): overlap lock so no two syncs run at once (task 1 | migration 355 |
| 66 | #280 feat(chat): 15-min edit/delete window, staff delete, audit r | migration 346 |
| 67 | #284 fix(strava): verify webhook events + dedupe across instances | migration 356 |
| 68 | #337 feat(chat): web group chat photos — send, signed links per r | migration 347 |
| 69 | #352 a11y(chat): stable mute name, unread read as sentences, name | migration 347; after #337 |
| 70 | #302 feat(coach): private coach notes per athlete, staff-scoped,  | migration 353; exposure |
| 71 | #283 feat(pain): staff follow-up status + private notes, routed r | migration 351; exposure |
| 72 | #353 feat(staff): coach notes + pain follow-ups on the athlete pa | migration 351,353; after #302, #283 |
| 73 | #155 fix(moderation,records): atomic report dedupe; weekly day ba | migration 226; exposure |
| 74 | #179 feat(admin): sign-up queue API with reject reasons + 10-min  | migration 240; exposure |
| 75 | #236 feat(cron): every cron writes a cron_runs row + staff GET /a | migration 383; exposure |
| 76 | #246 feat(storage): private buckets — 8 of 9 go private, read via | migration 300; exposure |
| 77 | #254 feat(admin): who hasn't run + bulk-message dry run, rate-lim | migration 325; exposure |
| 78 | #255 feat(images): sized WebP variants on upload — avatars 128/51 | migration 300; exposure; after #246 |
| 79 | #275 feat(chat): read receipts + per-member unread, migration 345 | migration 345; exposure |
| 80 | #278 feat(join): join-request decision — reason, pace-based group | migration 350; exposure |
| 81 | #285 feat(chat): photo messages — private bucket, 3 sizes, 5-min  | migration 347; exposure |
| 82 | #297 feat(moderation): staff queue, dismiss/resolve/hide on the t | migration 348; exposure |
| 83 | #301 feat(attendance): member self check-in + staff day view, mig | migration 352; exposure |
| 84 | #307 feat(chat): mute a group chat / leave and rejoin it, migrati | migration 382; exposure |
| 85 | #310 feat(moderation): auto-hide after N reports from different m | migration 348; exposure; after #297 |
| 86 | #317 feat(chat): one push planner for group chat messages + @ment | migration 382; exposure; after #307 |
| 87 | #322 feat(photos): staff web upload into gallery albums — multi-f | migration 371; exposure; after #255, #289 |
| 88 | #324 feat(academy): coach invite by email (dry-run mail) + token- | migration 375; exposure |
| 89 | #334 feat(observability): Sentry-style server error groups + staf | migration 397; exposure |
| 90 | #343 feat(staff): pack move screen — watch-effect summary shown b | migration 326; exposure; after #260 |
| 91 | #347 feat(composer): read-only dry-run send for a scheduled messa | migration 327; exposure; after #267 |
| 92 | #349 feat(staff): scheduled messages/polls composer UI with dry-r | migration 327; exposure |
| 93 | #355 feat(staff): attendance day view — self check-ins beside coa | migration 352; exposure; after #301 |

After re-running CI, the 42 stale-red PRs slot into the same rule. Stacked PRs (base ≠ main): #163→claude/pensive-johnson-fbs70l, #215→claude/q-8-email-review, #315→claude/r7-202-error-codes, #318→claude/r4-109-test-speed, #327→claude/r7-197-ios-contract-tests — retarget to main after their base merges.

## Migrations not yet applied (files on open PRs) — paste order

> ⚠️ **Migration number collision — 382:** `382_race_positions_gap_fill_sec.sql` (#348) and `382_group_chat_member_settings.sql` (#307, #317) share the number. Pasting both as "382" risks one being skipped. **Recommended:** renumber #348's file to **384** (first free number on main + every open PR; next free: 384, 385, 386), then the Valencia paste order becomes 380 → 365 → 384. Not changed in code by this report (docs only).

Valencia chain first (from #369): **380 → 365 → 382**. Then ascending. **300 only after #246 is deployed and an avatar loads via `/api/files`.** Code tolerates each migration being absent unless noted.

| # | PR | Verify SELECT | When |
|---|---|---|---|
| 380 | #154 | `(see PR body)` | any time |
| 380 | #288 | `(see PR body)` | any time |
| 365 | #320 | `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'race_positions' AND column_name = 'gap_fill_m') AS ok;` | any time |
| 365 | #348 | `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'race_positions' AND column_name = 'gap_fill_sec');` | any time |
| 382 | #307 | `SELECT to_regclass('public.group_chat_member_settings') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.group_chat` | any time |
| 382 | #317 | `(see PR body)` | any time |
| 382 | #348 | `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'race_positions' AND column_name = 'gap_fill_sec');` | any time |
| 222 | #143 | `(see PR body)` | any time |
| 226 | #155 | `SELECT to_regclass('public.uq_content_reports_reporter_target') IS NOT NULL AS ok;` | before deploy |
| 227 | #160 | `SELECT 1 FROM pg_constraint WHERE conname = 'activity_plan_matches_resolved_lane_check') THEN ALTER TABLE activity_plan_matches ADD CONSTRAINT activity_plan_mat` | before deploy |
| 230 | #189 | `SELECT pg_get_constraintdef(oid) LIKE '%group_chat_message%' AS ok FROM pg_constraint WHERE conname = 'content_reports_target_type_check';` | before deploy |
| 231 | #195 | `SELECT to_regclass('public.store_order_status_events') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.store_order` | before deploy |
| 231 | #228 | `SELECT to_regclass('public.store_order_status_events') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.store_order` | before deploy |
| 240 | #179 | `(see PR body)` | any time |
| 241 | #196 | `SELECT enum_range(NULL::athlete_status);` | before deploy |
| 250 | #228 | `SELECT to_regclass('public.store_order_status_events') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.store_order` | before deploy |
| 270 | #222 | `SELECT DISTINCT athlete_id FROM new_rows WHERE athlete_id IS NOT NULL); ELSIF TG_OP = 'DELETE' THEN UPDATE athletes a SET activities_changed_at = clock_timestam` | any time |
| 300 | #246 | `SELECT policies did not change that. After this, these eight are read only through -- GET /api/files/<bucket>/<path> (verified member → 302 to a 10-minute signe` | after deploy + check |
| 300 | #255 | `(see PR body)` | after deploy + check |
| 325 | #254 | `(see PR body)` | any time |
| 325 | #339 | `(see PR body)` | any time |
| 326 | #260 | `(see PR body)` | any time |
| 326 | #343 | `(see PR body)` | any time |
| 327 | #267 | `(see PR body)` | any time |
| 327 | #347 | `(see PR body)` | any time |
| 327 | #349 | `(see PR body)` | any time |
| 345 | #275 | `SELECT to_regclass('public.athletes_group_id_idx') IS NOT NULL AND to_regclass('public.athletes_staff_role_idx') IS NOT NULL AS ok;` | any time |
| 346 | #280 | `SELECT to_regclass('public.group_chat_message_audit') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.group_chat_m` | any time |
| 347 | #285 | `SELECT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'group-chat-media' AND public = false) AS ok;` | any time |
| 347 | #337 | `(see PR body)` | any time |
| 347 | #352 | `(see PR body)` | any time |
| 348 | #297 | `SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.moderation_actions')), false) AND to_regclass('public.moderation_actions_created_idx') IS NO` | any time |
| 348 | #310 | `(see PR body)` | any time |
| 350 | #278 | `SELECT to_regclass('public.join_request_audit') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.join_request_audit` | any time |
| 351 | #283 | `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pain_reports' AND column_name = 'followup_updated_at') AND EXISTS (SELE` | any time |
| 351 | #353 | `(see PR body)` | any time |
| 352 | #301 | `SELECT to_regclass('public.practice_checkins') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.practice_checkins')` | any time |
| 352 | #355 | `(see PR body)` | any time |
| 353 | #302 | `SELECT to_regclass('public.athlete_coach_notes') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.athlete_coach_not` | any time |
| 353 | #353 | `(see PR body)` | any time |
| 355 | #274 | `SELECT to_regclass('public.cron_locks') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.cron_locks')), false) AND ` | any time |
| 356 | #284 | `SELECT to_regclass('public.strava_webhook_events') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.strava_webhook_` | any time |
| 371 | #322 | `SELECT to_regclass('public.gallery_photos') IS NOT NULL AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.gallery_photos')), fal` | any time |
| 375 | #324 | `SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.academy_coach_invites')), false) AND to_regclass('public.academy_coach_invites_token_idx') I` | any time |
| 383 | #236 | `SELECT tablename, rowsecurity FROM pg_tables WHERE tablename = 'cron_runs';` | before deploy |
| 397 | #334 | `SELECT to_regclass('public.server_error_groups') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'record_server_errors');` | after deploy |

## Open questions for the owner

- Deploy prod before 6.12 (prod is behind main).
- Close #253, #264, #363 (superseded).
- #395 Sunday weekly push vs the Saturday "השבוע שלך" push — keep both?
- #252: keep its "no push to a tagged member who blocked the author" + per-mention banner tag on top of main's mention push?
- #291/#316: chip time beats Garmin — confirmed as shipped.
- Migration 382 collision (#348 vs #307/#317): OK to renumber #348 to 384?
- Round 5 (116–145): run it here?
- Podium: name of the 2nd runner who didn't order (deck says "רץ 17").

## What I would do next

- Re-run CI on the 42 stale-red PRs (no code change) — then ~135 are mergeable.
- Merge in the order above; after each wave, merge main into the next stacked PRs.
- Paste migrations in the order above; run each verify SELECT.
- Deploy prod, run `scripts/race-day-check.ts` (#388) → READY, rehearse live tracking with 2–3 phones.

## Waiting for owner + main computer (2026-11-30, after the merge pass)

**Not merged from here:** the squash-merge was blocked by the permission system on this computer. The 19 PRs below meet every rule (CI green, CLEAN, no migration, no exposure, no ios/) — merge them from the main computer in this order:

`#265 → #326 → #329 → #333 → #338 → #369 → #388 → #392 → #190 → #200 → #241 → #252 → #272 → #331 → #351 → #368 → #370 → #397 → #398`

**CI:** the 42 "red" PRs failed only `noHebrewLiterals` + `schemaEmbedAmbiguity` (fixed on main by #390). A re-run reuses the old merge commit, so 41 were updated with main via GitHub "Update branch" (merge, no rebase) and CI is re-running. **#270** has a real conflict in `src/lib/race-live/results.ts` — needs a manual merge.

**#348:** migration renumbered 382 → **384** (`384_race_positions_gap_fill_sec.sql`); Valencia paste order is now **380 → 365 → 384**.

### Held: migration or exposure change (do not merge without the owner)

| # | Title | Why held | Migration | Verify SELECT |
|---|---|---|---|---|
| #153 | fix(auth): PWA Strava fallback handoff (Q26-1) | auth | — | — |
| #154 | fix(race-live): stop-sharing holds (Q26-5) | exposure (PR body) | 380 | `(see PR body)` |
| #155 | fix(moderation,records): atomic report dedupe; weekly day ba | exposure (PR body) | 226 | `SELECT to_regclass('public.uq_content_reports_reporter_target') IS NOT NULL AS ok;` |
| #160 | fix(grading): lane detection needs evidence (Q27-2, Q27-3) | migration | 227 | `SELECT 1 FROM pg_constraint WHERE conname = 'activity_plan_matches_lane_source_check') AS ok;` |
| #179 | feat(admin): sign-up queue API with reject reasons + 10-min  | exposure (PR body), new route | 240 | `(see PR body)` |
| #180 | feat(features): GET /api/features/catalog — every flag with  | new route | — | — |
| #188 | chore(dead-code): remove 35 unreferenced exports in src/lib  | auth | — | — |
| #189 | feat(group-chat): rate limit + report-a-message, migration 2 | new route | 230 | `SELECT pg_get_constraintdef(oid) LIKE '%group_chat_message%' AS ok FROM pg_constraint WHERE conname = 'content_reports_target_type_check';` |
| #191 | feat(weekly-summary): opt-in Sunday 'your week' push, dry-ru | exposure (PR body), new route | — | — |
| #193 | feat(academy): week-vs-plan API with four engines' verdicts  | exposure (PR body), new route | — | — |
| #195 | feat(store): order status history + staff-only API, migratio | exposure (PR body), new route | 231 | `(see PR body)` |
| #196 | test(db): types vs migrations drift test; fix enum names; mi | migration | 241 | `SELECT enum_range(NULL::athlete_status);` |
| #201 | feat(profile): cached headline endpoint on the activity week | exposure (PR body), new route | — | — |
| #208 | feat(auth): admin login by JWT + role; shared password behin | auth, exposure (PR body), gate inventory | — | — |
| #222 | perf(volume): per-(athlete, week) cache keyed on a trigger-b | migration | 270 | `SELECT DISTINCT athlete_id FROM new_rows WHERE athlete_id IS NOT NULL);` |
| #225 | feat(events): RSVP reminder data for staff — who hasn't answ | exposure (PR body), new route | — | — |
| #228 | feat(store): order status transition rules + reason on the a | new route | 231, 250 | `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'store_order_status_events' AND colum` |
| #232 | feat(chat): unread per group in one Stream query + idempoten | new route | — | — |
| #236 | feat(cron): every cron writes a cron_runs row + staff GET /a | auth, exposure (PR body), new route | 383 | `SELECT tablename, rowsecurity FROM pg_tables WHERE tablename = 'cron_runs';` |
| #237 | feat(chat): member-gated, paginated message search within a  | exposure (PR body), new route | — | — |
| #246 | feat(storage): private buckets — 8 of 9 go private, read via | auth, exposure (PR body), gate inventory, new route, storage | 300 | `SELECT id, public FROM storage.buckets WHERE public ORDER BY id;` |
| #247 | feat(feed): first comment + latest 2 on long threads; blocke | exposure (PR body) | — | — |
| #254 | feat(admin): who hasn't run + bulk-message dry run, rate-lim | exposure (PR body), new route | 325 | `(see PR body)` |
| #255 | feat(images): sized WebP variants on upload — avatars 128/51 | auth, exposure (PR body), gate inventory, new route, storage | 300 | `(see PR body)` |
| #257 | fix(kudos): run-detail kudos count and givers match the feed | exposure (PR body) | — | — |
| #259 | fix(prs): twin-safe new-PR detection, once per run; feed car | exposure (PR body) | — | — |
| #260 | feat(packs): atomic, audited pack move with a watch effect s | new route | 326 | `(see PR body)` |
| #261 | feat(retention): daily purge of old notifications, logs, rac | new route | — | — |
| #267 | feat(composer): scheduled messages/polls model + dry-run sen | new route | 327 | `(see PR body)` |
| #269 | feat(polls): per-pack results breakdown, staff-only (task 15 | exposure (PR body) | — | — |
| #271 | feat(status): staff GET /api/admin/status — syncs, crons, er | exposure (PR body), new route | — | — |
| #273 | fix(surveys): only a poll's audience votes / sees who voted  | exposure (PR body) | — | — |
| #274 | feat(cron): overlap lock so no two syncs run at once (task 1 | migration | 355 | `SELECT 1 FROM pg_proc WHERE proname = 'cron_lock_release') AS ok;` |
| #275 | feat(chat): read receipts + per-member unread, migration 345 | exposure (PR body), new route | 345 | `(see PR body)` |
| #278 | feat(join): join-request decision — reason, pace-based group | exposure (PR body), new route | 350 | `(see PR body)` |
| #279 | feat(garmin): staff credential health — who Garmin refused,  | exposure (PR body), new route | — | — |
| #280 | feat(chat): 15-min edit/delete window, staff delete, audit r | migration | 346 | `(see PR body)` |
| #283 | feat(pain): staff follow-up status + private notes, routed r | exposure (PR body), new route | 351 | `(see PR body)` |
| #284 | fix(strava): verify webhook events + dedupe across instances | migration | 356 | `(see PR body)` |
| #285 | feat(chat): photo messages — private bucket, 3 sizes, 5-min  | exposure (PR body), new route, storage | 347 | `SELECT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'group-chat-media' AND public = false) AS ok;` |
| #287 | feat(finance): who-hasn't-paid list + CSV export, manager-on | exposure (PR body), new route | — | — |
| #288 | feat(race-live): live share expiry — no position after stop- | exposure (PR body) | 380 | `(see PR body)` |
| #289 | feat(photos): gallery albums per club week / event, paged, s | exposure (PR body), new route | — | — |
| #292 | feat(api): stable error `code` on the shared error paths + c | auth | — | — |
| #293 | feat(week-summary): group comparison + 4-week trend on the a | exposure (PR body), new route | — | — |
| #297 | feat(moderation): staff queue, dismiss/resolve/hide on the t | exposure (PR body), new route | 348 | `(see PR body)` |
| #301 | feat(attendance): member self check-in + staff day view, mig | exposure (PR body), new route | 352 | `(see PR body)` |
| #302 | feat(coach): private coach notes per athlete, staff-scoped,  | exposure (PR body), new route | 353 | `(see PR body)` |
| #303 | fix(surveys): anonymous polls never return voter names, staf | exposure (PR body) | — | — |
| #306 | feat(academy): trainee week view API — seven plan days, four | exposure (PR body), new route | — | — |
| #307 | feat(chat): mute a group chat / leave and rejoin it, migrati | exposure (PR body), gate inventory, new route | 382 | `(see PR body)` |
| #310 | feat(moderation): auto-hide after N reports from different m | exposure (PR body), new route | 348 | `(see PR body)` |
| #311 | fix(privacy): names next to a choice — kudos givers need a s | exposure (PR body) | — | — |
| #312 | feat(week-summary): GET /api/week-story/card — one read for  | exposure (PR body), gate inventory, new route | — | — |
| #313 | feat(academy): coach dashboard API — this week + last 4, mis | exposure (PR body), new route | — | — |
| #317 | feat(chat): one push planner for group chat messages + @ment | exposure (PR body), gate inventory, new route | 382 | `(see PR body)` |
| #320 | feat(race-live): estimate a restarted phone's offline gap, b | migration | 365 | `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'race_positions' AND column_name = 'g` |
| #321 | feat(academy): weekly report on plan + activity anchors, dry | exposure (PR body), new route | — | — |
| #322 | feat(photos): staff web upload into gallery albums — multi-f | exposure (PR body), gate inventory, new route, storage | 371 | `SELECT 1 FROM storage.buckets WHERE id = 'gallery-uploads' AND public = false) AS ok;` |
| #324 | feat(academy): coach invite by email (dry-run mail) + token- | exposure (PR body), new route | 375 | `(see PR body)` |
| #334 | feat(observability): Sentry-style server error groups + staf | auth, exposure (PR body), new route | 397 | `SELECT 1 FROM pg_proc WHERE proname = 'record_server_errors');` |
| #335 | feat(staff): "מחכה לך" page in a new כלי צוות hub — join, pa | auth | — | — |
| #337 | feat(chat): web group chat photos — send, signed links per r | new route, storage | 347 | `(see PR body)` |
| #339 | feat(staff): "מי עוד לא רץ" page with a dry-run bulk message | auth, exposure (PR body), new route | 325 | `(see PR body)` |
| #340 | feat(week-summary): web weekly summary card at /dashboard/my | gate inventory, new route | — | — |
| #342 | feat(race-live): post-race results card per finisher, chip t | exposure (PR body), gate inventory, new route | — | — |
| #343 | feat(staff): pack move screen — watch-effect summary shown b | auth, exposure (PR body), new route | 326 | `(see PR body)` |
| #344 | feat(photos): web gallery albums page with an in-page viewer | new route | — | — |
| #347 | feat(composer): read-only dry-run send for a scheduled messa | exposure (PR body), new route | 327 | `(see PR body)` |
| #348 | feat(race-live): estimated offline segment flagged on the bo | migration | 365, 384 | `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'race_positions' AND column_name = 'gap_fill_sec');` |
| #349 | feat(staff): scheduled messages/polls composer UI with dry-r | auth, exposure (PR body), new route | 327 | `(see PR body)` |
| #352 | a11y(chat): stable mute name, unread read as sentences, name | new route, storage | 347 | `(see PR body)` |
| #353 | feat(staff): coach notes + pain follow-ups on the athlete pa | new route | 351, 353 | `(see PR body)` |
| #355 | feat(staff): attendance day view — self check-ins beside coa | auth, exposure (PR body), new route | 352 | `(see PR body)` |
| #356 | a11y(week-summary): day bars say their km to a screen reader | gate inventory, new route | — | — |
| #363 | fix(i18n): race-live viewer strings into messages/, off the  | exposure (PR body) | — | — |
| #383 | feat(group-chat): emoji reactions on messages, member-gated, | new route | — | — |
| #393 | feat(academy): weekly report preview page for staff, dry run | new route | — | — |
| #394 | feat(search): member search API — first name + pack, member- | gate inventory, new route | — | — |
| #395 | feat(week-summary): Sunday 19:00 weekly summary push — dry-r | gate inventory, new route | — | — |
| #396 | feat(store): order status emails as dry-run previews for sta | new route | — | — |

**Left alone by instruction:** #240, #304 (workflow scope), #143, #245 and other sessions' PRs.

## Update 2026-11-30 (fix round) — ready to merge under the SAFE rule

SAFE = CI `check` green · mergeable CLEAN · base main · no file in supabase/migrations · no exposure (no src/lib/auth, middleware, storage, gate-inventory change, new API route, or "Exposure" section) · no ios/ · no .github.

**32 PRs are SAFE now** (merge from the main computer; this computer's merge was blocked by the permission system):

| # | Title |
|---|---|
| #190 | chore(dead-code): remove unused components (task 71, part 2) |
| #200 | fix(shoes): twins counted once, paged mileage, default-off retire aler |
| #241 | test(speed): threads + un-isolated pool for leak-free files — npm test |
| #252 | feat(mentions): @mentions in group chat, @Name previews, one push per  |
| #265 | feat(events): event schedule in venue + Israel time; Valencia departur |
| #272 | feat(reliability): one retry/backoff helper for Strava, Resend, web pu |
| #326 | test(race-live): end-to-end replay of 25 runners through the real rout |
| #329 | perf(race-live): spectators read one shared 5 s snapshot of the board  |
| #331 | feat(chat): web group chat with a per-member mute bell and quiet unrea |
| #333 | docs(race-live): race PRs not merged yet — trial-merge dry run PASS +  |
| #338 | feat(race-live): spectator viewer — Hebrew + English, per-runner 'upda |
| #351 | fix(feed): one source for kudos/comment counts and 'liked by me' — fee |
| #357 | a11y(mentions): the @mention box is named when no label points at it + |
| #368 | perf(api): 5 slowest member routes lose 1-5 sequential DB round trips, |
| #369 | docs: migrations pending for the Valencia race-live chain, with paste  |
| #370 | i18n(he): neutral copy for strings added since 27.11, no gender slashe |
| #371 | fix(format): m:ss paces and times never read ":60" — 9 formatters roun |
| #372 | fix(privacy): academy coach replies to / reads only their own trainees |
| #373 | fix(streak): week streak keeps last week at Monday 00:00–03:00 Israel  |
| #374 | fix(feedback): recurring back pain written in Hebrew is recognised (ta |
| #375 | fix(notifications): a bad schedule time is a 400; a one-field PUT keep |
| #376 | fix(records): champions ?month=2026-13 is this month, not a 500 (task  |
| #377 | fix(dashboard): coach stats count Israel's month and every delivery (t |
| #378 | fix(week-setup): a planned poll with a non-string question/options is  |
| #380 | fix(api): a JSON body of null is a 400, not a 500, in 7 routes (task 3 |
| #381 | fix(public): landing-page club totals count every run once — ordered,  |
| #382 | fix(staff): attention badge reads every feedback thread message — page |
| #388 | feat(race-live): scripts/race-day-check.ts — READY / NOT READY from pr |
| #391 | fix(standings): squad attendance reads the squads' own RSVPs, paged (r |
| #392 | fix(race-live): opted-out runners never reach a spectator from a cache |
| #397 | docs: ready-to-merge list — 16 PRs green and clean on main (task 299) |
| #398 | docs: round-11 summary — every r11 PR, Part A status, open questions ( |

**Fix-round PRs (30.11):** #399 (re-lands #219, new member-only route → held: exposure) · #400 (re-lands #308) · #403 (re-lands #263/#309/#336, dev seed) · #401 (route-gate test parses code, not comments) · #402 #404 #405 #406 #407 #408 (Hebrew copy) · #251 green · #307/#317 moved onto main's `group_chat_mutes` (382 dropped; #307 adds **385** ALTER) · #348 migration 382 → **384** · #270 conflict fixed · #229 updated.

**CI:** none red. #407, #408 still running at the time of writing.

**Strava webhook:** #386 closes the membership oracle (answers `{}` before any read); neither PR fully stops anyone triggering syncs — set `STRAVA_WEBHOOK_SUBSCRIPTION_ID` and refuse when unset, plus a per-athlete cooldown (follow-up). Merge #386 first; #284 then needs its route rewrite dropped.

**Migration paste order now:** Valencia 380 → 365 → 384; chat mute 385 (with #307). 382 no longer exists anywhere.

## Refresh 2026-11-30 (round 12, task 337) — ready under the SAFE rule

Same SAFE rule as above: CI `check` green, mergeable, base main, no `supabase/migrations` file, no exposure (no src/lib/auth, middleware, storage, gate-inventory change, new API route or "Exposure" section), no ios/, no .github. "Mergeable" includes UNSTABLE when the only thing pending is the Vercel preview. Nothing was merged from this computer.

**Main was red after the 30.11 merge wave.** `raceLiveSpectator` broke when #338 and #384 landed together. #409 fixed it and is merged.

**What this round did:** every DIRTY PR from this computer had origin/main merged in. There was no rebase and no force-push, conflicts were resolved keeping both sides, and tsc + eslint + full vitest passed before each push.
- About 40 PRs only conflicted on `docs/night-questions.md`, which has `merge=union` in .gitattributes. **GitHub ignores that attribute**, so these PRs go DIRTY again every time main appends to the file. Merging main in again is all they need.
- Code conflicts were resolved by hand:
  - #392: the spectator snapshot is also dropped on opt-out, with a test.
  - #368 and #247: feed/context.ts.
  - #191 and #395: flags.ts.
  - #154, #288 and #348: the race-live fail-loud reads. #348's spectator snapshot now reads gap-fill positions the same way liveBoard does.
  - #307 and #317: the chat push planner now takes main's per-mention banner tag.
  - #292: race-live codes, plus 6 new inline bodies that got codes so the ratchet stays at 2158.
  - #328: stories/mark.
  - #270: main added 5 `any`; I typed them instead of raising the ratchet baseline.
  - #256: OpenAPI spec regenerated.
  - #318: merged main and retargeted to main, since #241 is merged.
  - #315: #292 merged in.
- #410–#420 (round 12) were stale-red only because main was red. I updated them with GitHub "Update branch". #411 then needed a one-line test-mock fix.

**SAFE now (38):**

| # | Title |
|---|---|
| #229 | refactor(pace): one m:ss formatter + strict parser in src/lib/pace |
| #231 | fix(api): every 4xx/5xx body carries error; raw .message 500s → internalErrorBody |
| #234 | refactor(groups): colours/names via resolveGroup in 4 more places + ratchet |
| #248 | feat(manager-home): waiting counts + this week by pack |
| #249 | fix(feed): stable keyset cursor |
| #251 | i18n(he): copy lint for gender slashes + masculine imperatives |
| #253 | feat(race-live): stale rows show last split (superseded by main — close?) |
| #264 | test(race-live): Playwright smoke for the live viewer (superseded — close?) |
| #270 | refactor(types): no any in coach roster + src/ no-any ratchet |
| #277 | test(contracts): JSON Schemas for the 20 iOS routes |
| #281 | docs: race-day runbook |
| #286 | test(i18n): ICU parse/kind/tag parity |
| #290 | fix(data): page five more reads past the 1000-row cap |
| #294 | fix(dates): activity dates through utils helpers + ratchet |
| #295 | docs: web release checklist |
| #296 | feat(push): dry-run transport |
| #298 | chore(dead-code): remove 4 unreferenced components |
| #314 | perf(dashboard): page JS 126 → 29 kB gzip |
| #328 | docs+fix: round-8 summary; real calendar dates in 5 routes |
| #402 #404 #405 #406 #407 #408 | i18n(he): neutral copy (web) |
| #412 | fix(race-live): poller checked against real Valencia 2025 results |
| #413 #414 #415 #416 #417 #418 #419 #420 | round-12 bug hunt fixes |
| #422 #423 #424 #425 | i18n(he): neutral copy in src/lib (task 339) |

**CI still running at the time of writing** (green before the latest main merge): #254 #255 #256 #258 #259 #260 #261 #266 #315 #318.

**Held (not SAFE):** migration / exposure / new route / stacked, as in the table above. Plus #421, the Strava webhook extras: migration 386, stacked on #386.

**Superseded — owner to close** (closing from here is blocked by the permission system):
- #257: #351 already is task 257.
- #311: after merging main its diff is one doc file.
- #253, #264, #363: listed earlier.

**#284 closed** in favour of #386. Its extras are in #421.

**Left alone:** #240 and #304 (workflow scope), #143 (and #163/#215 on it), #245, #427 (round 12, active, stacked on #412), and other sessions' PRs (#18 #83 #84 #87 #88 #89 #90 #386).

**Migration paste order now:** Valencia 380 → 365 → 384; chat mute 385 (with #307); Strava webhook 386 (#421, after #386).
