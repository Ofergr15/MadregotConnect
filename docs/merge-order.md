# Merge order for the open PRs

Generated 2026-11-28 18:46 (origin/main 6e4f56d1) from a trial merge of every open PR onto `origin/main` (`git merge-tree`, nothing merged, no branch changed). 139 open PRs; 2678 pairs touch a shared file and conflict, **228 of them on something other than `docs/night-questions.md`** (that file is append-only and its conflicts are a union — and after task 210 new PRs write `docs/night-questions/<task>.md` instead).

## Rules used

1. No migration and no exposure change first, then exposure changes, then PRs that ship a migration (paste the SQL right after that PR deploys).
2. Inside a tier: PRs that merge clean onto main now first, then by how many other open PRs they conflict with (fewest first) — each merge then breaks as little as possible.
3. A PR that contains or is stacked on another goes right after it (table below). Stacked PRs: after the base merges, retarget to `main`.
4. Held PRs are at the end and are not part of the order.
5. After every merge, the next PR in the list may need `git merge origin/main` (never a force-push); the pair table says which.

## Dependencies (merge the left one first)

| First | Then | Why |
|---|---|---|
| #143 | #163 | stacked on #143 (email center); #163 itself on hold |
| #163 | #215 | stacked on #163 |
| #186 | #219 | stacked on #186 |
| #222 | #223 | stacked on #222 |
| #246 | #255 | contains #246 — variants stored as `/api/files` links |
| #233 | #263 | stacked on #233 (seed) |
| #154 | #288 | contains #154 (stop-sharing) — share expiry reads `sharing_stopped_at` |
| #224 | #308 | stacked on #224 |
| #263 | #309 | stacked on #263 |
| #292 | #315 | stacked on #292 |

## Order

| # | PR | Title | Tier | Clean on main now? | Conflicts with (open PRs, excluding night-questions) | Migration |
|---|---|---|---|---|---|---|
| 1 | #88 | feat(academy): academy-pack server — band on /me, GET own self-reports, same-day lock | 0 | yes | — | — |
| 2 | #153 | fix(auth): PWA Strava fallback handoff (Q26-1) | 0 | yes | — | — |
| 3 | #158 | fix(quality-session): Drive folder retry + staff alert (Q27-1) | 0 | yes | — | — |
| 4 | #159 | fix(cron): pin cron route functions to fra1 (Q27-7) | 0 | yes | — | — |
| 5 | #173 | i18n: planner watch tracker to messages + no-hardcoded-Hebrew ratchet test | 0 | yes | — | — |
| 6 | #183 | fix(mgmt): web staff-screen friction audit + 10 fixes (task 51) | 0 | yes | — | — |
| 7 | #185 | feat(integrity): read-only data-integrity checks + script + docs (task 66) | 0 | yes | — | — |
| 8 | #186 | feat(push): one payload builder + push targets list (task 52) | 0 | yes | — | — |
| 9 | #192 | i18n(en): wording pass — Hebrew calques and grammar, 16 strings (task 69) | 0 | yes | — | — |
| 10 | #199 | feat(security): frame-ancestors, referrer, permissions headers + report-only CSP (task 74) | 0 | yes | — | — |
| 11 | #233 | feat(dev): scripts/seed-dev.mts — deterministic fake club for the dev project, refuses pro | 0 | yes | — | — |
| 12 | #263 | feat(dev-seed): races, weekly snapshots, academy + opt-in chat for local demos (task 173,  | 0 | yes | — | — |
| 13 | #268 | test(lib): coverage for badges engine, podium server/notify, week-setup server — 75.6% → ~ | 0 | yes | — | — |
| 14 | #282 | test(verdicts): snapshot the four verdict engines on 10 anonymised real-shape runs (task 1 | 0 | yes | — | — |
| 15 | #300 | docs+fix: round-7 summary; benchmark time rounding/parse, scheduled-push time zone (task 2 | 0 | yes | — | — |
| 16 | #178 | design: design-language doc + brand/orange/ink tokens (task 48) | 0 | yes | #190 | — |
| 17 | #187 | feat(observability): PII-free JSON logs, x-request-id on /api, cron/tick error summary (ta | 0 | yes | #18 | — |
| 18 | #188 | chore(dead-code): remove 35 unreferenced exports in src/lib + charts (task 71, part 1) | 0 | yes | #18 | — |
| 19 | #190 | chore(dead-code): remove unused components (task 71, part 2) | 0 | yes | #178 | — |
| 20 | #194 | i18n(he): running-terms glossary + he.json aligned to it, 41 strings (task 70) | 0 | yes | #251 | — |
| 21 | #205 | refactor(types): remove any from records, club-records, workout-parsing, push badge read ( | 0 | yes | #18 | — |
| 22 | #214 | perf(feed): one day_sessions read per page, one strength read, satellites in the batch (ta | 0 | yes | #160 | — |
| 23 | #218 | feat(race-live): GPS finish detection + results freeze after the race window (task 82) | 0 | yes | #253 | — |
| 24 | #248 | feat(manager-home): waiting counts + this week by pack (task 150) | 0 | yes | #241 | — |
| 25 | #250 | feat(race-live): race-day dry run — 25 runners × 20 s × 4 h (task 146) | 0 | yes | #241 | — |
| 26 | #256 | docs(api): OpenAPI 3.1 spec for public + member routes, generated + freshness test (task 1 | 0 | yes | #241 | — |
| 27 | #258 | feat(week-summary): best of the week - longest run, fastest km, streaks (task 158) | 0 | yes | #241 | — |
| 28 | #266 | docs(flags): feature-flag audit — 113 keys, readers, stale switches, removal plan (task 16 | 0 | yes | #241 | — |
| 29 | #270 | refactor(types): no any in coach roster + testing readiness; src/ no-any ratchet outside a | 0 | yes | #241 | — |
| 30 | #276 | feat(race-live): load guard — per-runner/per-viewer limits, cached snapshot under load (ta | 0 | yes | #241 | — |
| 31 | #281 | docs: race-day runbook — T-24h/T-1h/start/finish checks, health API, rollback (task 177) | 0 | yes | #241 | — |
| 32 | #286 | test(i18n): ICU parse/kind/tag parity for he+en; fix en editVideosHint unclosed tag (task  | 0 | yes | #241 | — |
| 33 | #294 | fix(dates): activity dates through utils helpers + ratchet (task 195) | 0 | yes | #241 | — |
| 34 | #295 | docs: web release checklist — migrations, flags, What's New approval, verify, rollback (ta | 0 | yes | #241 | — |
| 35 | #298 | chore(dead-code): remove 4 unreferenced components (task 200) | 0 | yes | #241 | — |
| 36 | #299 | feat(dev-seed): race-live scenario — a marathon in progress with every runner state (task  | 0 | yes | #241 | — |
| 37 | #304 | ci: parallel typecheck/test-shards/lint/build + cached node_modules, under 4 min (task 228 | 0 | yes | #241 | — |
| 38 | #314 | perf(dashboard): page JS 126 → 29 kB gzip — share sheet + session modal on demand, release | 0 | yes | #241 | — |
| 39 | #203 | test(perf): response-size budget for 10 main GET routes on a seeded club (task 67) | 0 | yes | #235, #241 | — |
| 40 | #224 | refactor(types): remove any from 6 api routes + ratchet on src/app/api (task 103) | 0 | yes | #18, #230 | — |
| 41 | #227 | feat(api): zod body validation on 20 hot handlers; bad input → 400 (task 107) | 0 | yes | #18, #200 | — |
| 42 | #243 | fix(group-chat): membership + message hardening (Q28-2, Q28-5) | 0 | yes | #232, #260 | — |
| 43 | #247 | feat(feed): first comment + latest 2 on long threads; blocked commenters out of preview/co | 0 | yes | #18, #241 | — |
| 44 | #251 | i18n(he): copy lint for gender slashes + masculine imperatives, 126 he.json fixes (task 17 | 0 | yes | #194, #241 | — |
| 45 | #253 | feat(race-live): stale rows show last split + 'עודכן לפני X דק׳' (task 147) | 0 | yes | #218, #241 | — |
| 46 | #257 | fix(kudos): run-detail kudos count and givers match the feed; exact givenByMe (task 157) | 0 | yes | #241, #311 | — |
| 47 | #265 | feat(events): event schedule in venue + Israel time; Valencia departures and 08:15 start ( | 0 | yes | #18, #241 | — |
| 48 | #269 | feat(polls): per-pack results breakdown, staff-only (task 154) | 0 | yes | #241, #303 | — |
| 49 | #273 | fix(surveys): only a poll's audience votes / sees who voted + docs/round-6-summary.md (tas | 0 | yes | #18, #241 | — |
| 50 | #277 | test(contracts): JSON Schemas for the 20 iOS routes + breaking-change gate (task 197) | 0 | yes | #18, #241 | — |
| 51 | #290 | fix(data): page five more reads past Supabase's 1000-row cap (task 194) | 0 | yes | #18, #241 | — |
| 52 | #292 | feat(api): stable error `code` on the shared error paths + catalogue, client fallback, rat | 0 | yes | #18, #241 | — |
| 53 | #296 | feat(push): dry-run transport — full pipeline + per-device delivery log, nothing sent (tas | 0 | yes | #18, #241 | — |
| 54 | #308 | refactor(types): remove any from the next 10 api routes + lower the ratchet (task 230, sta | 0 | yes | #18, #230 | — |
| 55 | #206 | test(a11y): axe-core Playwright checks for 10 main pages on a fake-env build; crash-screen | 0 | yes | #241, #242, #264 | — |
| 56 | #226 | refactor(dates): api day math through utils helpers + Israel-day fix in 2 routes (task 104 | 0 | yes | #18, #155, #241 | — |
| 57 | #230 | feat(garmin): back off on a refused credential + reconnect state for the member (task 94) | 0 | yes | #224, #241, #308 | — |
| 58 | #242 | test(a11y): Playwright smoke + axe on a seeded fake club, 10 main pages; label-in-name + c | 0 | yes | #206, #241, #264 | — |
| 59 | #244 | ci(release): prod route smoke gate (Q28-1) | 0 | yes | #18, #89, #90 | — |
| 60 | #249 | fix(feed): stable keyset cursor — strict parse, µs-safe encode, id-dedupe (task 161) | 0 | yes | #18, #84, #241 | — |
| 61 | #264 | test(race-live): Playwright smoke for the live viewer + event-page entry on seeded data (t | 0 | yes | #206, #241, #242 | — |
| 62 | #303 | fix(surveys): anonymous polls never return voter names, staff included (task 212) | 0 | yes | #18, #241, #269 | — |
| 63 | #311 | fix(privacy): names next to a choice — kudos givers need a session, opted-out runners off  | 0 | yes | #18, #241, #257 | — |
| 64 | #315 | feat(api): error codes on the 16 iOS-called routes + 13 busy ones; client fallback err.cod | 0 | yes | #18, #84, #241 | — |
| 65 | #217 | feat(club-numbers): activity week (Mon–Sun) behind club_numbers_activity_week, default off | 0 | yes | #90, #180, #182, #200 | — |
| 66 | #235 | perf(api): web asks for narrow shapes — activities?shape=list, club/records?view=buckets ( | 0 | yes | #84, #182, #203, #241 | — |
| 67 | #252 | feat(mentions): @mentions in group chat, @Name previews, one push per tag, blocks respecte | 0 | yes | #18, #241, #305, #307 | — |
| 68 | #181 | feat(feed): quiet one-row activity card behind web_feed_quiet flag (task 49) | 0 | yes | #90, #180, #182, #191, #200 | — |
| 69 | #259 | fix(prs): twin-safe new-PR detection, once per run; feed card behind personal_record_feed  | 0 | yes | #90, #180, #182, #200, #241 | — |
| 70 | #272 | feat(reliability): one retry/backoff helper for Strava, Resend, web push, APNs, Anthropic  | 0 | yes | #18, #143, #163, #215, #241 | — |
| 71 | #231 | fix(api): every 4xx/5xx body carries error; 87 raw .message 500s → internalErrorBody; shap | 0 | yes | #18, #83, #84, #160, #236, #255 | — |
| 72 | #229 | refactor(pace): one m:ss formatter + strict parser in src/lib/pace (task 105) | 0 | only night-questions | — | — |
| 73 | #238 | fix(lib): challenges on the Israel day; DST-safe Garmin/Apple workout dates + round-4 summ | 0 | no: `src/lib/watch/providers/apple.ts` | — | — |
| 74 | #309 | feat(dev-seed): npm run seed:demo — one command for a full demo club (task 234, stacked on | 0 | only night-questions | — | — |
| 75 | #234 | refactor(groups): colours/names via resolveGroup in 4 more places + ratchet (task 106) | 0 | only night-questions | #18 | — |
| 76 | #84 | feat(api): ?as=member "how teammates see me" preview | 0 | no: `src/app/api/feed/route.ts` | #18, #231, #235, #249, #315 | — |
| 77 | #200 | fix(shoes): twins counted once, paged mileage, default-off retire alert (task 59) | 0 | no: `src/lib/shoes.ts` | #90, #143, #163, #180, #181, #182, #191, #215, #217, #227, #245, #259, #305 | — |
| 78 | #182 | feat(home): today + pack pace first, behind web_week_today_first (task 50) | 0 | no: `src/app/(app)/dashboard/page.tsx` | #90, #143, #163, #180, #181, #191, #200, #215, #217, #225, #235, #245, #259, #305 | — |
| 79 | #241 | test(speed): threads + un-isolated pool for leak-free files — npm test ~38 s → ~16 s (task | 0 | no: `CLAUDE.md`, `docs/night-questions.md` | #83, #89, #90, #143, #154, #163, #203, #206, #215, #226, #230, #235, #242, #245, #247, #248, #249, #250, #251, #252, #253, #254, #255, #256, #257, #258, #259, #260, #261, #262, #264, #265, #266, #267, #269, #270, #271, #272, #273, #274, #275, #276, #277, #278, #279, #280, #281, #283, #284, #285, #286, #287, #288, #289, #290, #291, #292, #293, #294, #295, #296, #297, #298, #299, #301, #302, #303, #304, #306, #307, #310, #311, #312, #313, #314, #315 | — |
| 80 | #193 | feat(academy): week-vs-plan API with four engines' verdicts (task 55) | 1 | yes | — | — |
| 81 | #201 | feat(profile): cached headline endpoint on the activity week (task 60) | 1 | yes | — | — |
| 82 | #219 | feat(push): url → native target map, one source, attached by the payload builder + GET /ap | 1 | yes | — | — |
| 83 | #261 | feat(retention): daily purge of old notifications, logs, race positions — dry run by defau | 1 | yes | #241 | — |
| 84 | #271 | feat(status): staff GET /api/admin/status — syncs, crons, error counts, queues (task 165) | 1 | yes | #241 | — |
| 85 | #279 | feat(garmin): staff credential health — who Garmin refused, with a reconnect prompt (task  | 1 | yes | #241 | — |
| 86 | #287 | feat(finance): who-hasn't-paid list + CSV export, manager-only (task 188) | 1 | yes | #241 | — |
| 87 | #289 | feat(photos): gallery albums per club week / event, paged, signed thumbnails (task 183) | 1 | yes | #241 | — |
| 88 | #293 | feat(week-summary): group comparison + 4-week trend on the activity week (task 184) | 1 | yes | #241 | — |
| 89 | #306 | feat(academy): trainee week view API — seven plan days, four engines, watch-first (task 22 | 1 | yes | #241 | — |
| 90 | #312 | feat(week-summary): GET /api/week-story/card — one read for the iOS card + contract test ( | 1 | yes | #241 | — |
| 91 | #313 | feat(academy): coach dashboard API — this week + last 4, missed-quality flags, own trainee | 1 | yes | #241 | — |
| 92 | #291 | feat(race-live): post-race results data — reconciled finish times, Garmin wins (task 179) | 1 | yes | #241, #262 | — |
| 93 | #87 | feat(api): /api/admin/surveys/recurring — recurring survey templates CRUD | 1 | yes | #18, #89, #90 | — |
| 94 | #191 | feat(weekly-summary): opt-in Sunday 'your week' push, dry-run only (task 54) | 1 | yes | #90, #180, #181, #182, #200 | — |
| 95 | #237 | feat(chat): member-gated, paginated message search within a group (task 88) | 1 | only night-questions | — | — |
| 96 | #240 | feat(records): club records podium per distance — tie rules + manual-entry gate (task 90) | 1 | only night-questions | — | — |
| 97 | #225 | feat(events): RSVP reminder data for staff — who hasn't answered, dry run, default off (ta | 1 | only night-questions | #90, #180, #182 | — |
| 98 | #232 | feat(chat): unread per group in one Stream query + idempotent mark-read (task 87) | 1 | only night-questions | #243, #305, #307 | — |
| 99 | #89 | feat(plans): nutrition plans — PUT edit, members-only GET, dev allowlist | 1 | no: `CLAUDE.md` | #18, #83, #87, #90, #143, #154, #163, #215, #241, #244, #245, #288 | — |
| 100 | #180 | feat(features): GET /api/features/catalog — every flag with Hebrew label, description, ena | 1 | no: `src/lib/features/flags.ts` | #90, #143, #163, #181, #182, #191, #200, #215, #217, #225, #245, #259, #305 | — |
| 101 | #90 | feat(auth): native Strava sign-in → madregot://auth/strava (signed state + claim-login) | 1 | no: `CLAUDE.md`, `src/__tests__/featureFlagsBuild16.test.ts`, `src/lib/features/flags.ts` | #18, #83, #87, #89, #143, #154, #163, #180, #181, #182, #191, #200, #215, #217, #225, #241, #244, #245, #259, #288, #305 | — |
| 102 | #179 | feat(admin): sign-up queue API with reject reasons + 10-min undo (task 62) | 2 | yes | — | 240 |
| 103 | #196 | test(db): types vs migrations drift test; fix enum names; migration 241 records athlete_st | 2 | yes | — | 241 |
| 104 | #155 | fix(moderation,records): atomic report dedupe; weekly day bars follow the board (Q26-7, Q2 | 2 | yes | #226 | 226 |
| 105 | #195 | feat(store): order status history + staff-only API, migration 231 (task 56) | 2 | yes | #228 | 231 |
| 106 | #228 | feat(store): order status transition rules + reason on the audit row, migration 250 (task  | 2 | yes | #195 | 231, 250 |
| 107 | #254 | feat(admin): who hasn't run + bulk-message dry run, rate-limited and audited (task 151) | 2 | yes | #241 | 325 |
| 108 | #267 | feat(composer): scheduled messages/polls model + dry-run sender cron (task 153) | 2 | yes | #241 | 327 |
| 109 | #275 | feat(chat): read receipts + per-member unread, migration 345 (task 180) | 2 | yes | #241 | 345 |
| 110 | #278 | feat(join): join-request decision — reason, pace-based group suggestion, audit (task 186,  | 2 | yes | #241 | 350 |
| 111 | #280 | feat(chat): 15-min edit/delete window, staff delete, audit row per change, migration 346 ( | 2 | yes | #241 | 346 |
| 112 | #283 | feat(pain): staff follow-up status + private notes, routed recipients only (task 187, migr | 2 | yes | #241 | 351 |
| 113 | #284 | fix(strava): verify webhook events + dedupe across instances (task 192) | 2 | yes | #241 | 356 |
| 114 | #301 | feat(attendance): member self check-in + staff day view, migration 352 (task 189) | 2 | yes | #241 | 352 |
| 115 | #302 | feat(coach): private coach notes per athlete, staff-scoped, migration 353 (task 190) | 2 | yes | #241 | 353 |
| 116 | #189 | feat(group-chat): rate limit + report-a-message, migration 230 (task 53) | 2 | yes | #305, #307 | 230 |
| 117 | #260 | feat(packs): atomic, audited pack move with a watch effect summary (task 152) | 2 | yes | #241, #243 | 326 |
| 118 | #262 | feat(race-live): admin race settings API, poll_to ≥ start + 6:30 (task 148) | 2 | yes | #241, #291 | 320 |
| 119 | #297 | feat(moderation): staff queue, dismiss/resolve/hide on the target, audit trail, migration  | 2 | yes | #241, #310 | 348 |
| 120 | #310 | feat(moderation): auto-hide after N reports from different members, staff pushed, dismiss  | 2 | yes | #241, #297 | 348 |
| 121 | #160 | fix(grading): lane detection needs evidence (Q27-2, Q27-3) | 2 | yes | #18, #214, #231 | 227 |
| 122 | #246 | feat(storage): private buckets — 8 of 9 go private, read via gated /api/files (migration 2 | 2 | yes | #18, #255, #285 | 300 |
| 123 | #274 | feat(cron): overlap lock so no two syncs run at once (task 193) | 2 | yes | #223, #236, #241 | 355 |
| 124 | #285 | feat(chat): photo messages — private bucket, 3 sizes, 5-min signed links, migration 347 (t | 2 | yes | #241, #246, #255 | 347 |
| 125 | #255 | feat(images): sized WebP variants on upload — avatars 128/512, feed photos 640/1080 (task  | 2 | yes | #18, #231, #241, #246, #285 | 300 |
| 126 | #307 | feat(chat): mute a group chat / leave and rejoin it, migration 370 (task 220) | 2 | yes | #189, #232, #241, #252, #305 | 370 |
| 127 | #154 | fix(race-live): stop-sharing holds (Q26-5) | 2 | yes | #83, #89, #90, #143, #163, #215, #241, #288 | 225 |
| 128 | #288 | feat(race-live): live share expiry — no position after stop-sharing or finish + 2 h (task  | 2 | yes | #83, #89, #90, #143, #154, #163, #215, #241 | 225 |
| 129 | #305 | feat(group-chat): per-member mute (migration 370) | 2 | yes | #90, #180, #182, #189, #200, #232, #252, #307 | 370 |
| 130 | #143 | b25: club email center — one template, welcome + newsletter, delivery tracking | 2 | yes | #18, #83, #89, #90, #154, #180, #182, #200, #241, #272, #288 | 222 |
| 131 | #236 | feat(cron): every cron writes a cron_runs row + staff GET /api/admin/cron-runs (task 93, m | 2 | only night-questions | #223, #231, #274 | 251 |
| 132 | #83 | feat(account): complete anonymise_athlete (204) + admin deletion route | 2 | no: `CLAUDE.md` | #89, #90, #143, #154, #163, #215, #231, #241, #245, #288 | 204 |
| 133 | #18 | U21 + Valencia server: native contracts, APNs (off by default), forecast, updates by event | 2 | no: `.github/workflows/ci.yml`, `docs/contracts/README.md`, `docs/contracts/logging-redaction.md`, `docs/contracts/public-route-abuse.md`, `docs/contracts/remote-native-backend.md`, `docs/contracts/test-account-isolation.md`, `docs/contracts/u21-register.md`, `docs/contracts/valencia.md`, `src/__tests__/activityDetailsContract.test.ts`, `src/__tests__/devAllowlistE2E.test.ts`, `src/__tests__/devApiAllowlist.test.ts`, `src/__tests__/devSurfaceEmailGuard.test.ts`, `src/__tests__/emailCodeLogin.test.ts`, `src/__tests__/emailCodeVerifyRace.test.ts`, `src/__tests__/eventCourseGpx.test.ts`, `src/__tests__/eventForecast.test.ts`, `src/__tests__/feedContract.test.ts`, `src/__tests__/hidePendingAthletes.test.ts`, `src/__tests__/notificationsSeen.test.ts`, `src/__tests__/testAccountGaps.test.ts`, `src/__tests__/testAccountIsolation.test.ts`, `src/__tests__/testAccountReadPaths.test.ts`, `src/__tests__/testActorNotifications.test.ts`, `src/__tests__/trackAReadContract.test.ts`, `src/__tests__/u21AdminPage.test.tsx`, `src/__tests__/u21EnvGuard.test.ts`, `src/__tests__/u21JoinFlowEntry.test.tsx`, `src/__tests__/u21RegisterConcurrency.test.ts`, `src/__tests__/u21RegisterContract.test.ts`, `src/__tests__/u21RegisterRoute.test.ts`, `src/__tests__/u21RegistrationsRoute.test.ts`, `src/__tests__/valenciaContract.test.ts`, `src/app/api/academy/register/route.ts`, `src/app/api/academy/segments/route.ts`, `src/app/api/activities/analysis/route.ts`, `src/app/api/activities/details/route.ts`, `src/app/api/athletes/[id]/records/run/[activityId]/route.ts`, `src/app/api/athletes/[id]/stats/route.ts`, `src/app/api/athletes/connect/route.ts`, `src/app/api/athletes/route.ts`, `src/app/api/auth/email-code/route.ts`, `src/app/api/club/champions/route.ts`, `src/app/api/club/today/route.ts`, `src/app/api/dashboard/weekly/route.ts`, `src/app/api/events/[id]/forecast/route.ts`, `src/app/api/events/[id]/route.ts`, `src/app/api/events/route.ts`, `src/app/api/feed/comments/route.ts`, `src/app/api/feed/like/route.ts`, `src/app/api/feed/likes/route.ts`, `src/app/api/feed/route.ts`, `src/app/api/groups/leaderboard/route.ts`, `src/app/api/groups/standings/route.ts`, `src/app/api/notifications/seen/route.ts`, `src/app/api/public/signup/route.ts`, `src/app/api/search/route.ts`, `src/app/api/surveys/[id]/route.ts`, `src/app/api/u21/register/route.ts`, `src/app/api/u21/registrations/route.ts`, `src/app/register/U21RegisterEntry.tsx`, `src/lib/apns.ts`, `src/lib/athletes/test-accounts.ts`, `src/lib/club-updates/server.ts`, `src/lib/dev-api-allowlist.ts`, `src/lib/email/send.ts`, `src/lib/events.ts`, `src/lib/events/forecast-cache.ts`, `src/lib/events/forecast.ts`, `src/lib/feed/context.ts`, `src/lib/feed/notify.ts`, `src/lib/feed/project.ts`, `src/lib/feed/test-account-filter.ts`, `src/lib/notifications/staff.ts`, `src/lib/prs/club-records-store.ts`, `src/lib/push.ts`, `src/lib/signup-queue.ts`, `src/lib/u21/env-guard.ts`, `src/lib/u21/register-guard.ts`, `src/proxy.ts` | #84, #87, #89, #90, #143, #160, #163, #187, #188, #205, #215, #223, #224, #226, #227, #231, #234, #244, #246, #247, #249, #252, #255, #265, #272, #273, #277, #290, #292, #296, #303, #308, #311, #315 | 180, 181, 182, 183 |

Tier: 0 = no migration, no exposure change; 1 = exposure change (new route or a CLAUDE.md "exposure" note), no migration; 2 = ships a migration file.

## Held / not in the order

- #163 review(email-center): #143 fixes: click-link privacy, suppression, resend guard, send budg — owner: after Valencia (6.12)
- #208 feat(auth): admin login by JWT + role; shared password behind ADMIN_PASSWORD_LOGIN, defaul — owner: hold until 7.12
- #215 fix(email-center): budget-cut bulk send stays unsent and resumes with only who was missed  — waits for held #163
- #222 perf(volume): per-(athlete, week) cache keyed on a trigger-bumped change stamp, behind WEE — held: after Valencia, only if profile is slow
- #223 perf(profile): precomputed all-time/year/month totals refreshed on sync, behind PROFILE_ST — recommended close
- #245 feat(access): access groups + per-user screen sets (admin-only, migration 222 file only) — other session — not touched here

## Conflicting pairs (non-trivial), by file

| File | Pairs |
|---|---|
| `CLAUDE.md` | #83×#89, #83×#90, #83×#143, #83×#154, #83×#163, #83×#215, #83×#231, #83×#241, #83×#245, #83×#288, #87×#89, #87×#90, #89×#90, #89×#143, #89×#154, #89×#163, #89×#215, #89×#241, #89×#244, #89×#245, #89×#288, #90×#143, #90×#154, #90×#163, #90×#180, #90×#181, #90×#182, #90×#191, #90×#200, #90×#215, #90×#217, #90×#225, #90×#241, #90×#244, #90×#245, #90×#259, #90×#288, #90×#305, #143×#154, #143×#241, #143×#288, #154×#163, #154×#215, #154×#241, #163×#241, #163×#288, #203×#241, #206×#241, #215×#241, #215×#288, #226×#241, #230×#241, #235×#241, #241×#242, #241×#245, #241×#247, #241×#248, #241×#249, #241×#250, #241×#251, #241×#252, #241×#253, #241×#254, #241×#255, #241×#256, #241×#257, #241×#258, #241×#259, #241×#260, #241×#261, #241×#262, #241×#264, #241×#265, #241×#266, #241×#267, #241×#269, #241×#270, #241×#271, #241×#272, #241×#273, #241×#274, #241×#275, #241×#276, #241×#277, #241×#278, #241×#279, #241×#280, #241×#281, #241×#283, #241×#284, #241×#285, #241×#286, #241×#287, #241×#288, #241×#289, #241×#290, #241×#291, #241×#292, #241×#293, #241×#294, #241×#295, #241×#296, #241×#297, #241×#298, #241×#299, #241×#301, #241×#302, #241×#303, #241×#304, #241×#306, #241×#307, #241×#310, #241×#311, #241×#312, #241×#313, #241×#314, #241×#315 |
| `src/app/api/feed/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315, #84×#231, #84×#235, #84×#249, #84×#315 |
| `src/lib/features/flags.ts` | #87×#90, #90×#143, #90×#154, #90×#163, #90×#180, #90×#181, #90×#182, #90×#191, #90×#200, #90×#215, #90×#217, #90×#225, #90×#241, #90×#244, #90×#245, #90×#259, #90×#288, #90×#305, #143×#180, #163×#180, #180×#181, #180×#182, #180×#191, #180×#200, #180×#215, #180×#217, #180×#225, #180×#245, #180×#259, #180×#305, #181×#182, #181×#191, #181×#200, #182×#191, #182×#200, #191×#200 |
| `src/app/api/academy/segments/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315, #160×#231 |
| `.github/workflows/ci.yml` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `docs/contracts/README.md` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `docs/contracts/logging-redaction.md` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `docs/contracts/public-route-abuse.md` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `docs/contracts/remote-native-backend.md` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `docs/contracts/test-account-isolation.md` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `docs/contracts/u21-register.md` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `docs/contracts/valencia.md` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/activityDetailsContract.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/devAllowlistE2E.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/devApiAllowlist.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/devSurfaceEmailGuard.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/emailCodeLogin.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/emailCodeVerifyRace.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/eventCourseGpx.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/eventForecast.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/feedContract.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/hidePendingAthletes.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/testAccountGaps.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/testAccountIsolation.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/testAccountReadPaths.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/testActorNotifications.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/trackAReadContract.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/u21AdminPage.test.tsx` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/u21EnvGuard.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/u21JoinFlowEntry.test.tsx` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/u21RegisterConcurrency.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/u21RegisterContract.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/u21RegisterRoute.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/u21RegistrationsRoute.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/valenciaContract.test.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/academy/register/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/activities/analysis/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/activities/details/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/athletes/[id]/stats/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/athletes/connect/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/athletes/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/auth/email-code/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/club/champions/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/club/today/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/dashboard/weekly/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/events/[id]/forecast/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/events/[id]/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/events/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/feed/comments/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/feed/like/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/feed/likes/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/groups/leaderboard/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/groups/standings/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/public/signup/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/search/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/surveys/[id]/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/u21/register/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/u21/registrations/route.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/register/U21RegisterEntry.tsx` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/apns.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/athletes/test-accounts.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/dev-api-allowlist.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/email/send.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/events.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/events/forecast-cache.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/events/forecast.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/feed/notify.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/feed/test-account-filter.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/prs/club-records-store.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/push.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/signup-queue.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/u21/env-guard.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/u21/register-guard.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/proxy.ts` | #18×#84, #18×#87, #18×#89, #18×#90, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/__tests__/notificationsSeen.test.ts` | #18×#87, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/athletes/[id]/records/run/[activityId]/route.ts` | #18×#87, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/app/api/notifications/seen/route.ts` | #18×#87, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/club-updates/server.ts` | #18×#87, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/feed/context.ts` | #18×#87, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/feed/project.ts` | #18×#87, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#223, #18×#224, #18×#226, #18×#227, #18×#231, #18×#234, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#308, #18×#311, #18×#315 |
| `src/lib/notifications/staff.ts` | #18×#87, #18×#143, #18×#160, #18×#163, #18×#187, #18×#188, #18×#205, #18×#215, #18×#224, #18×#226, #18×#227, #18×#231, #18×#244, #18×#246, #18×#247, #18×#249, #18×#252, #18×#255, #18×#265, #18×#272, #18×#273, #18×#277, #18×#290, #18×#292, #18×#296, #18×#303, #18×#311, #18×#315 |
| `src/__tests__/featureFlagsBuild16.test.ts` | #87×#90, #90×#143, #90×#154, #90×#163, #90×#180, #90×#181, #90×#182, #90×#191, #90×#200, #90×#215, #90×#217, #90×#225, #90×#241, #90×#244, #90×#245, #90×#259, #90×#288, #90×#305 |
| `src/app/(app)/dashboard/page.tsx` | #143×#182, #163×#182, #181×#182, #182×#191, #182×#200, #182×#215, #182×#217, #182×#225, #182×#235, #182×#245, #182×#259, #182×#305 |
| `src/lib/shoes.ts` | #143×#200, #163×#200, #181×#200, #191×#200, #200×#215, #200×#217, #200×#227, #200×#245, #200×#259, #200×#305 |
| `src/app/api/group-chat/messages/route.ts` | #189×#305, #189×#307, #252×#305, #252×#307, #305×#307 |
| `src/__tests__/deviceApiContract.test.ts` | #18×#277, #18×#292, #18×#315 |
| `src/__tests__/weeklyPlanContract.test.ts` | #18×#277, #18×#290, #18×#315 |
| `src/app/api/cron/sync/route.ts` | #223×#236, #223×#274, #236×#274 |
| `src/app/api/feed/items/[id]/route.ts` | #18×#315, #231×#255, #246×#255 |
| `src/app/api/group-chat/route.ts` | #232×#305, #232×#307, #305×#307 |
| `src/lib/email/transport.ts` | #143×#272, #163×#272, #215×#272 |
| `docs/storage-paths.md` | #246×#285, #255×#285 |
| `package.json` | #206×#264, #242×#264 |
| `src/__tests__/inboxContract.test.ts` | #18×#277, #18×#315 |
| `src/__tests__/weeklyDashboardContract.test.ts` | #18×#277, #18×#315 |
| `src/app/api/athletes/me/route.ts` | #224×#230, #230×#308 |
| `src/app/api/feed/media/route.ts` | #231×#255, #246×#255 |
| `docs/contracts/feed.md` | #18×#249 |
| `docs/route-auth-inventory.md` | #262×#291 |
| `messages/he.json` | #194×#251 |
| `playwright.a11y.config.ts` | #206×#242 |
| `src/__tests__/perf-budget/budget.json` | #203×#235 |
| `src/__tests__/perfBudget.test.ts` | #203×#235 |
| `src/__tests__/storeOrderStatusHistory.test.ts` | #195×#228 |
| `src/app/(app)/dashboard/race-live/[eventId]/page.tsx` | #218×#253 |
| `src/app/api/activities/[id]/kudos/route.ts` | #257×#311 |
| `src/app/api/admin/content/surveys/[id]/route.ts` | #269×#303 |
| `src/app/api/admin/store/orders/[id]/history/route.ts` | #195×#228 |
| `src/app/api/admin/store/orders/[id]/route.ts` | #195×#228 |
| `src/app/api/athletes/[id]/connections/route.ts` | #18×#84 |
| `src/app/api/athletes/avatar/route.ts` | #246×#255 |
| `src/app/api/athletes/badges/route.ts` | #18×#84 |
| `src/app/api/athletes/summary/route.ts` | #18×#315 |
| `src/app/api/cron/photos-mirror/route.ts` | #231×#236 |
| `src/app/api/cron/race-live/route.ts` | #231×#236 |
| `src/app/api/feed/posts/route.ts` | #246×#255 |
| `src/app/api/group-chat/mute/route.ts` | #305×#307 |
| `src/app/api/moderation/reports/route.ts` | #297×#310 |
| `src/app/api/records/weekly/route.ts` | #155×#226 |
| `src/app/page.tsx` | #206×#242 |
| `src/components/birthday/BirthdayYearCard.tsx` | #178×#190 |
| `src/lib/feed/plan-verdicts.ts` | #160×#214 |
| `src/lib/group-chat/server.ts` | #232×#243 |
| `src/lib/groups/pack-move.ts` | #243×#260 |
| `src/lib/race-live/server.ts` | #154×#288 |
| `src/lib/store/order-history.ts` | #195×#228 |
| `src/lib/watch/devices.ts` | #18×#188 |

## How to regenerate

`git fetch origin`, list open PRs with `gh pr list --state open --json number,title,headRefName,baseRefName,state`, then for every PR `git merge-tree --write-tree origin/main <head>` (conflicts with main) and, for every pair that touches a common file, `git merge-tree --write-tree --merge-base=origin/main <main+A> <main+B>`. Read-only: no checkout, no push.
## Updated in round 8 (by merging, never a rebase or force-push)

- **206:** #218 has origin/main merged in (keeps #167 resume / race window / 8 s, #202's 3-min stale, plus GPS finish ≥ 42.3 km and results freeze).
- **207:** #230 and #226 have origin/main merged in.
- **209:** #154 has main merged in (stop-sharing on top of #167 resume). #288 has #154 merged in. #246 has main merged in plus a `docs/storage-paths.md` row. #255 has #246 merged in. #143 has main merged in; then #143 went into #163 and #163 into #215 (conflict resolution only, #163 still held). #227, #228, #231, #233, #235, #242 and #263 have main merged in, and their night question moved to `docs/night-questions/task-*.md`. #276 needed no change: it merges clean with the updated #154.

Race-day (Valencia 6.12) PRs, in a working order: #154 → #288, then #218, #276 (independent of each other now).
