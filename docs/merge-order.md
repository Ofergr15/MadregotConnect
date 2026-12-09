# Merge order for the open PRs

Generated 2026-11-28 22:37 (origin/main 0dfd0b48b) from a trial merge of every open PR onto `origin/main` (`git merge-tree`, nothing merged, no branch changed). 151 open PRs; 3488 pairs touch a shared file and conflict, **124 of them on something other than `docs/night-questions.md`** (that file is append-only and its conflicts are a union — and after task 210 new PRs write `docs/night-questions/<task>.md` instead).

## Since round 8 (refreshed 28.11 evening, round 9 task 240)

- **Merged by the main computer today** (no longer listed): #316 #262 #276 #332 #243 #181 #217 #244 #226 #206 #224 #203 #250 #218 #214, among others.
- **Closed as superseded:** #223 (owner decision: close), #291 (→ #316), #323 (→ #332). #252 stays open: only its group-chat push loop is superseded by #317; its feed-comment mentions are not.
- **Renumbered on branches** (the main computer): #154/#288 225 → 380, #307/#317 370 → 382, #236 251 → 383. Each PR body has a **Migration** section with the SQL, a verify SELECT and before/after deploy; PRs that change who can read what have an **Exposure** section.
- **Right now:** 104 of 151 open PRs conflict with `main`; for 71 of them the only conflict is `docs/night-questions.md`. **Merge #325 first** — after it, that file stops colliding.

## Rules used

0. Valencia (6.12) first is a product rule, not encoded here: the race PRs (#154, #288, #316, #320, #326, #329, #253, #262, #264, #276) are marked in Blockers when they wait on something.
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
| #246 | #255 | contains #246 — variants stored as `/api/files` links |
| #233 | #263 | stacked on #233 (seed) |
| #154 | #288 | contains #154 (stop-sharing) — share expiry reads `sharing_stopped_at` |
| #193 | #306 | stacked on #193 |
| #263 | #309 | stacked on #263 |
| #297 | #310 | stacked on #297 (moderation_actions 348) |
| #258 | #312 | reads #258 best-of + #293 compare |
| #293 | #312 | reads #258 best-of + #293 compare |
| #292 | #315 | stacked on #292 |
| #307 | #317 | stacked on #307 (mute/leave + migration 382) |
| #241 | #318 | stacked on #241 |
| #255 | #322 | needs #255 variants + #289 albums |
| #289 | #322 | needs #255 variants + #289 albums |
| #277 | #327 | stacked on #277 |
| #309 | #336 | stacked on #309 |

## Order

| # | PR | Title | Tier | Clean on main now? | Blockers | Conflicts with (open PRs, excluding night-questions) | Migration |
|---|---|---|---|---|---|---|---|
| 1 | #153 | fix(auth): PWA Strava fallback handoff (Q26-1) | 0 | yes | — | — | — |
| 2 | #188 | chore(dead-code): remove 35 unreferenced exports in src/lib + charts (task 71, part 1) | 0 | yes | — | — | — |
| 3 | #227 | feat(api): zod body validation on 20 hot handlers; bad input → 400 (task 107) | 0 | yes | — | — | — |
| 4 | #299 | feat(dev-seed): race-live scenario — a marathon in progress with every runner state (task  | 0 | yes | — | — | — |
| 5 | #319 | test: fix the load-only flake in nativeSupabaseProxy.test.ts — 5/5 old runs fail under loa | 0 | yes | — | — | — |
| 6 | #326 | test(race-live): end-to-end replay of 25 runners through the real routes, 5 checkpoints +  | 0 | yes | — | — | — |
| 7 | #329 | perf(race-live): spectators read one shared 5 s snapshot of the board (task 218) | 0 | yes | — | — | — |
| 8 | #330 | docs: merge order for the open PRs from a trial-merge conflict map (task 208) | 0 | yes | — | — | — |
| 9 | #333 | docs(race-live): race PRs not merged yet — trial-merge dry run PASS + #276×#329 resolution | 0 | yes | — | — | — |
| 10 | #341 | fix(i18n): ConfirmStrip strings into messages/ — with #338, main's noHebrewLiterals test i | 0 | yes | — | — | — |
| 11 | #346 | test(speed): CI measured (7:00 → ~2:30 once #304 lands) + the slow tests trimmed (task 260 | 0 | yes | — | — | — |
| 12 | #354 | fix(grading): Strava-only interval copies graded on the right laps — 6×2 km 3/6 → 6/6 (tas | 0 | yes | — | — | — |
| 13 | #359 | a11y(photos): the photo viewer takes focus on open and gives it back on close + axe/keyboa | 0 | yes | — | — | — |
| 14 | #361 | docs: round-9 summary — PRs, migrations with paste order, exposure, open questions (task 2 | 0 | yes | — | — | — |
| 15 | #350 | fix(totals): one year/month km + run-count helper — profile, stat tiles, monthly board, ch | 0 | yes | — | #231 | — |
| 16 | #253 | feat(race-live): stale rows show last split + 'עודכן לפני X דק׳' (task 147) | 0 | yes | — | #338, #358 | — |
| 17 | #264 | test(race-live): Playwright smoke for the live viewer + event-page entry on seeded data (t | 0 | yes | — | #338, #358 | — |
| 18 | #233 | feat(dev): scripts/seed-dev.mts — deterministic fake club for the dev project, refuses pro | 0 | yes | — | #263, #309, #336 | — |
| 19 | #263 | feat(dev-seed): races, weekly snapshots, academy + opt-in chat for local demos (task 173,  | 0 | yes | #233 first | #233, #309, #336 | — |
| 20 | #360 | fix(api): impossible calendar dates are a 400, not a 500 or the wrong day — 44 routes + ra | 0 | yes | — | #231, #265, #315 | — |
| 21 | #331 | feat(chat): web group chat with a per-member mute bell and quiet unread badge (task 245) | 0 | yes | — | #337, #345, #352, #357 | — |
| 22 | #231 | fix(api): every 4xx/5xx body carries error; 87 raw .message 500s → internalErrorBody; shap | 0 | yes | — | #160, #236, #255, #322, #342, #350, #360 | — |
| 23 | #345 | feat(mentions): @-autocomplete in the web group chat (room members) + keyboard combobox fo | 0 | yes | — | #182, #191, #200, #331, #337, #352, #357 | — |
| 24 | #357 | a11y(mentions): the @mention box is named when no label points at it + tests (task 262, af | 0 | yes | — | #182, #191, #200, #331, #337, #345, #352 | — |
| 25 | #190 | chore(dead-code): remove unused components (task 71, part 2) | 0 | no: `src/components/birthday/BirthdayYearCard.tsx` | — | — | — |
| 26 | #219 | feat(push): url → native target map, one source, attached by the payload builder + GET /ap | 0 | no: `docs/push-targets.md`, `src/lib/notifications/payload.ts`, `src/lib/notifications/push-targets.ts` | — | — | — |
| 27 | #229 | refactor(pace): one m:ss formatter + strict parser in src/lib/pace (task 105) | 0 | only night-questions | — | — | — |
| 28 | #230 | feat(garmin): back off on a refused credential + reconnect state for the member (task 94) | 0 | no: `src/app/api/athletes/me/route.ts` | — | — | — |
| 29 | #234 | refactor(groups): colours/names via resolveGroup in 4 more places + ratchet (task 106) | 0 | only night-questions | — | — | — |
| 30 | #235 | perf(api): web asks for narrow shapes — activities?shape=list, club/records?view=buckets ( | 0 | no: `src/__tests__/perf-budget/budget.json`, `src/__tests__/perfBudget.test.ts` | — | — | — |
| 31 | #238 | fix(lib): challenges on the Israel day; DST-safe Garmin/Apple workout dates + round-4 summ | 0 | no: `src/lib/watch/providers/apple.ts` | — | — | — |
| 32 | #240 | feat(records): club records podium per distance — tie rules + manual-entry gate (task 90) | 0 | only night-questions | — | — | — |
| 33 | #242 | test(a11y): Playwright smoke + axe on a seeded fake club, 10 main pages; label-in-name + c | 0 | no: `playwright.a11y.config.ts`, `src/app/page.tsx` | — | — | — |
| 34 | #248 | feat(manager-home): waiting counts + this week by pack (task 150) | 0 | only night-questions | — | — | — |
| 35 | #249 | fix(feed): stable keyset cursor — strict parse, µs-safe encode, id-dedupe (task 161) | 0 | only night-questions | — | — | — |
| 36 | #251 | i18n(he): copy lint for gender slashes + masculine imperatives, 126 he.json fixes (task 17 | 0 | no: `docs/night-questions.md`, `messages/he.json` | — | — | — |
| 37 | #256 | docs(api): OpenAPI 3.1 spec for public + member routes, generated + freshness test (task 1 | 0 | only night-questions | — | — | — |
| 38 | #258 | feat(week-summary): best of the week - longest run, fastest km, streaks (task 158) | 0 | only night-questions | — | — | — |
| 39 | #261 | feat(retention): daily purge of old notifications, logs, race positions — dry run by defau | 0 | only night-questions | — | — | — |
| 40 | #266 | docs(flags): feature-flag audit — 113 keys, readers, stale switches, removal plan (task 16 | 0 | only night-questions | — | — | — |
| 41 | #270 | refactor(types): no any in coach roster + testing readiness; src/ no-any ratchet outside a | 0 | only night-questions | — | — | — |
| 42 | #281 | docs: race-day runbook — T-24h/T-1h/start/finish checks, health API, rollback (task 177) | 0 | only night-questions | — | — | — |
| 43 | #286 | test(i18n): ICU parse/kind/tag parity for he+en; fix en editVideosHint unclosed tag (task  | 0 | only night-questions | — | — | — |
| 44 | #290 | fix(data): page five more reads past Supabase's 1000-row cap (task 194) | 0 | only night-questions | — | — | — |
| 45 | #294 | fix(dates): activity dates through utils helpers + ratchet (task 195) | 0 | only night-questions | — | — | — |
| 46 | #295 | docs: web release checklist — migrations, flags, What's New approval, verify, rollback (ta | 0 | only night-questions | — | — | — |
| 47 | #296 | feat(push): dry-run transport — full pipeline + per-device delivery log, nothing sent (tas | 0 | only night-questions | — | — | — |
| 48 | #298 | chore(dead-code): remove 4 unreferenced components (task 200) | 0 | only night-questions | — | — | — |
| 49 | #304 | ci: parallel typecheck/test-shards/lint/build + cached node_modules, under 4 min (task 228 | 0 | only night-questions | workflow commit 0e37370e still needs a token with workflow scope | — | — |
| 50 | #314 | perf(dashboard): page JS 126 → 29 kB gzip — share sheet + session modal on demand, release | 0 | only night-questions | — | — | — |
| 51 | #325 | docs: night questions one file per PR under docs/night-questions/ (task 210) | 0 | only night-questions | — | — | — |
| 52 | #328 | docs+fix: round-8 summary; real calendar dates + manual-run caps in 5 api routes (task 235 | 0 | no: `docs/night-questions.md`, `src/app/api/admin/champions/route.ts` | — | — | — |
| 53 | #344 | feat(photos): web gallery albums page with an in-page viewer, over #289 (task 248) | 0 | only night-questions | — | — | — |
| 54 | #241 | test(speed): threads + un-isolated pool for leak-free files — npm test ~38 s → ~16 s (task | 0 | no: `CLAUDE.md`, `docs/night-questions.md` | — | #318 | — |
| 55 | #277 | test(contracts): JSON Schemas for the 20 iOS routes + breaking-change gate (task 197) | 0 | only night-questions | — | #327 | — |
| 56 | #292 | feat(api): stable error `code` on the shared error paths + catalogue, client fallback, rat | 0 | only night-questions | — | #315 | — |
| 57 | #308 | refactor(types): remove any from the next 10 api routes + lower the ratchet (task 230, sta | 0 | no: `src/__tests__/noAnyApiRatchet.baseline.json` | — | #18 | — |
| 58 | #318 | test(speed): pool split module + guard that no test file is lost by the speed split (task  | 0 | no: `CLAUDE.md`, `docs/night-questions.md` | #241 first | #241 | — |
| 59 | #327 | test(contracts): every iOS-called route has a contract or a stated reason — 32 schemas (ta | 0 | only night-questions | #277 first | #277 | — |
| 60 | #340 | feat(week-summary): web weekly summary card at /dashboard/my-week, matching the app (task  | 0 | only night-questions | — | #356 | — |
| 61 | #356 | a11y(week-summary): day bars say their km to a screen reader + axe/keyboard tests (task 26 | 0 | only night-questions | — | #340 | — |
| 62 | #232 | feat(chat): unread per group in one Stream query + idempotent mark-read (task 87) | 0 | no: `docs/night-questions.md`, `src/app/api/group-chat/route.ts`, `src/lib/group-chat/server.ts` | — | #307, #317 | — |
| 63 | #252 | feat(mentions): @mentions in group chat, @Name previews, one push per tag, blocks respecte | 0 | no: `docs/night-questions.md`, `src/app/api/group-chat/messages/route.ts` | partly superseded by #317 (chat loop); feed-comment mentions only here — merge before #317 | #307, #317 | — |
| 64 | #265 | feat(events): event schedule in venue + Israel time; Valencia departures and 08:15 start ( | 0 | only night-questions | — | #18, #360 | — |
| 65 | #272 | feat(reliability): one retry/backoff helper for Strava, Resend, web push, APNs, Anthropic  | 0 | only night-questions | — | #143, #163, #215 | — |
| 66 | #309 | feat(dev-seed): npm run seed:demo — one command for a full demo club (task 234, stacked on | 0 | only night-questions | #263 first | #233, #263, #336 | — |
| 67 | #315 | feat(api): error codes on the 16 iOS-called routes + 13 busy ones; client fallback err.cod | 0 | only night-questions | #292 first | #18, #292, #360 | — |
| 68 | #336 | feat(dev-seed): chat photos, mutes, stale live runner, weekly coverage for the demo club ( | 0 | only night-questions | #309 first | #233, #263, #309 | — |
| 69 | #180 | feat(features): GET /api/features/catalog — every flag with Hebrew label, description, ena | 0 | no: `src/lib/features/flags.ts` | — | #90, #225, #245, #259 | — |
| 70 | #182 | feat(home): today + pack pace first, behind web_week_today_first (task 50) | 0 | no: `src/app/(app)/dashboard/page.tsx`, `src/lib/features/flags.ts` | — | #191, #200, #345, #357 | — |
| 71 | #200 | fix(shoes): twins counted once, paged mileage, default-off retire alert (task 59) | 0 | no: `src/lib/features/flags.ts`, `src/lib/shoes.ts` | — | #182, #191, #345, #357 | — |
| 72 | #358 | a11y(race-live): predicted finish read with its label + axe/keyboard tests (task 262, afte | 0 | only night-questions | — | #154, #253, #264, #288, #338 | — |
| 73 | #193 | feat(academy): week-vs-plan API with four engines' verdicts (task 55) | 1 | yes | — | — | — |
| 74 | #201 | feat(profile): cached headline endpoint on the activity week (task 60) | 1 | yes | — | — | — |
| 75 | #273 | fix(surveys): only a poll's audience votes / sees who voted + docs/round-6-summary.md (tas | 1 | yes | — | — | — |
| 76 | #338 | feat(race-live): spectator viewer — Hebrew + English, per-runner 'updated X ago', offline  | 1 | yes | — | #154, #253, #264, #288, #358 | — |
| 77 | #237 | feat(chat): member-gated, paginated message search within a group (task 88) | 1 | only night-questions | — | — | — |
| 78 | #271 | feat(status): staff GET /api/admin/status — syncs, crons, error counts, queues (task 165) | 1 | only night-questions | — | — | — |
| 79 | #279 | feat(garmin): staff credential health — who Garmin refused, with a reconnect prompt (task  | 1 | only night-questions | — | — | — |
| 80 | #287 | feat(finance): who-hasn't-paid list + CSV export, manager-only (task 188) | 1 | only night-questions | — | — | — |
| 81 | #289 | feat(photos): gallery albums per club week / event, paged, signed thumbnails (task 183) | 1 | only night-questions | — | — | — |
| 82 | #293 | feat(week-summary): group comparison + 4-week trend on the activity week (task 184) | 1 | only night-questions | — | — | — |
| 83 | #306 | feat(academy): trainee week view API — seven plan days, four engines, watch-first (task 22 | 1 | only night-questions | #193 first | — | — |
| 84 | #312 | feat(week-summary): GET /api/week-story/card — one read for the iOS card + contract test ( | 1 | only night-questions | #258 first; #293 first | — | — |
| 85 | #313 | feat(academy): coach dashboard API — this week + last 4, missed-quality flags, own trainee | 1 | only night-questions | — | — | — |
| 86 | #321 | feat(academy): weekly report on plan + activity anchors, dry-run preview endpoint (task 22 | 1 | only night-questions | — | — | — |
| 87 | #225 | feat(events): RSVP reminder data for staff — who hasn't answered, dry run, default off (ta | 1 | only night-questions | — | #180 | — |
| 88 | #247 | feat(feed): first comment + latest 2 on long threads; blocked commenters out of preview/co | 1 | only night-questions | — | #351 | — |
| 89 | #259 | fix(prs): twin-safe new-PR detection, once per run; feed card behind personal_record_feed  | 1 | only night-questions | — | #180 | — |
| 90 | #269 | feat(polls): per-pack results breakdown, staff-only (task 154) | 1 | only night-questions | — | #303 | — |
| 91 | #257 | fix(kudos): run-detail kudos count and givers match the feed; exact givenByMe (task 157) | 1 | only night-questions | — | #311, #351 | — |
| 92 | #303 | fix(surveys): anonymous polls never return voter names, staff included (task 212) | 1 | only night-questions | — | #18, #269 | — |
| 93 | #311 | fix(privacy): names next to a choice — kudos givers need a session, opted-out runners off  | 1 | only night-questions | — | #257, #351 | — |
| 94 | #342 | feat(race-live): post-race results card per finisher, chip time when typed, dry run by def | 1 | no: `docs/night-questions.md`, `docs/route-auth-inventory.md` | — | #231, #236 | — |
| 95 | #351 | fix(feed): one source for kudos/comment counts and 'liked by me' — feed, run detail, like  | 1 | only night-questions | — | #247, #257, #311 | — |
| 96 | #191 | feat(weekly-summary): opt-in Sunday 'your week' push, dry-run only (task 54) | 1 | no: `src/lib/features/flags.ts` | — | #182, #200, #345, #357 | — |
| 97 | #335 | feat(staff): "מחכה לך" page in a new כלי צוות hub — join, pain, unpaid with their actions  | 1 | no: `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` | — | #339, #343, #349, #353, #355 | — |
| 98 | #155 | fix(moderation,records): atomic report dedupe; weekly day bars follow the board (Q26-7, Q2 | 2 | yes | — | — | 226 |
| 99 | #179 | feat(admin): sign-up queue API with reject reasons + 10-min undo (task 62) | 2 | yes | — | — | 240 |
| 100 | #196 | test(db): types vs migrations drift test; fix enum names; migration 241 records athlete_st | 2 | yes | paste 241 on its own (55P04) | — | 241 |
| 101 | #195 | feat(store): order status history + staff-only API, migration 231 (task 56) | 2 | yes | — | #228 | 231 |
| 102 | #228 | feat(store): order status transition rules + reason on the audit row, migration 250 (task  | 2 | yes | — | #195 | 231, 250 |
| 103 | #334 | feat(observability): Sentry-style server error groups + staff "שגיאות השרת" page, migratio | 2 | yes | — | #236 | 397 |
| 104 | #320 | feat(race-live): estimate a restarted phone's offline gap, behind RACE_LIVE_GAP_FILL (task | 2 | yes | — | #154, #288, #348 | 365 |
| 105 | #246 | feat(storage): private buckets — 8 of 9 go private, read via gated /api/files (migration 2 | 2 | yes | paste 300 only AFTER deploy + an avatar loads via /api/files | #255, #285, #322, #337, #352 | 300 |
| 106 | #337 | feat(chat): web group chat photos — send, signed links per read, in-page viewer (task 246) | 2 | yes | — | #246, #255, #322, #331, #345, #352, #357 | 347 |
| 107 | #154 | fix(race-live): stop-sharing holds (Q26-5) | 2 | yes | — | #143, #163, #215, #288, #320, #338, #348, #358 | 380 |
| 108 | #288 | feat(race-live): live share expiry — no position after stop-sharing or finish + 2 h (task  | 2 | yes | #154 first | #143, #154, #163, #215, #320, #338, #348, #358 | 380 |
| 109 | #254 | feat(admin): who hasn't run + bulk-message dry run, rate-limited and audited (task 151) | 2 | only night-questions | — | — | 325 |
| 110 | #275 | feat(chat): read receipts + per-member unread, migration 345 (task 180) | 2 | only night-questions | 345 uses CREATE INDEX CONCURRENTLY — run each statement alone | — | 345 |
| 111 | #278 | feat(join): join-request decision — reason, pace-based group suggestion, audit (task 186,  | 2 | only night-questions | — | — | 350 |
| 112 | #280 | feat(chat): 15-min edit/delete window, staff delete, audit row per change, migration 346 ( | 2 | only night-questions | — | — | 346 |
| 113 | #283 | feat(pain): staff follow-up status + private notes, routed recipients only (task 187, migr | 2 | only night-questions | — | — | 351 |
| 114 | #284 | fix(strava): verify webhook events + dedupe across instances (task 192) | 2 | only night-questions | — | — | 356 |
| 115 | #301 | feat(attendance): member self check-in + staff day view, migration 352 (task 189) | 2 | only night-questions | — | — | 352 |
| 116 | #302 | feat(coach): private coach notes per athlete, staff-scoped, migration 353 (task 190) | 2 | only night-questions | — | — | 353 |
| 117 | #324 | feat(academy): coach invite by email (dry-run mail) + token-scoped join, migration 375 (ta | 2 | only night-questions | — | — | 375 |
| 118 | #160 | fix(grading): lane detection needs evidence (Q27-2, Q27-3) | 2 | no: `src/lib/feed/plan-verdicts.ts` | — | #231 | 227 |
| 119 | #260 | feat(packs): atomic, audited pack move with a watch effect summary (task 152) | 2 | no: `docs/night-questions.md`, `src/lib/groups/pack-move.ts` | — | #343 | 326 |
| 120 | #274 | feat(cron): overlap lock so no two syncs run at once (task 193) | 2 | only night-questions | — | #236 | 355 |
| 121 | #297 | feat(moderation): staff queue, dismiss/resolve/hide on the target, audit trail, migration  | 2 | only night-questions | — | #310 | 348 |
| 122 | #310 | feat(moderation): auto-hide after N reports from different members, staff pushed, dismiss  | 2 | only night-questions | #297 first | #297 | 348 |
| 123 | #347 | feat(composer): read-only dry-run send for a scheduled message/poll draft (task 253a, on # | 2 | only night-questions | — | #267 | 327 |
| 124 | #189 | feat(group-chat): rate limit + report-a-message, migration 230 (task 53) | 2 | no: `src/app/api/group-chat/messages/route.ts` | — | #307, #317 | 230 |
| 125 | #267 | feat(composer): scheduled messages/polls model + dry-run sender cron (task 153) | 2 | only night-questions | — | #347, #349 | 327 |
| 126 | #285 | feat(chat): photo messages — private bucket, 3 sizes, 5-min signed links, migration 347 (t | 2 | only night-questions | — | #246, #255, #322 | 347 |
| 127 | #348 | feat(race-live): estimated offline segment flagged on the board and left out of the ETA; n | 2 | only night-questions | — | #154, #288, #320 | 365, 382 |
| 128 | #236 | feat(cron): every cron writes a cron_runs row + staff GET /api/admin/cron-runs (task 93, m | 2 | only night-questions | exposure: signed-in staff can start any cron by POST and read its full reply | #231, #274, #334, #342 | 383 |
| 129 | #307 | feat(chat): mute a group chat / leave and rejoin it, migration 370 (task 220) | 2 | no: `docs/night-questions.md`, `src/app/api/group-chat/messages/route.ts`, `src/app/api/group-chat/mute/route.ts`, `src/app/api/group-chat/route.ts` | owner question: two mutes (main's #305 on/off + this timed one) — default keeps both (docs/night-questions/307.md) | #189, #232, #252, #317 | 382 |
| 130 | #317 | feat(chat): one push planner for group chat messages + @mentions, mute/blocks respected, s | 2 | no: `docs/night-questions.md`, `src/app/api/group-chat/messages/route.ts`, `src/app/api/group-chat/mute/route.ts`, `src/app/api/group-chat/route.ts` | #307 first; after #307; a tag reaches a muted member here vs #252's merge (muted gets nothing) | #189, #232, #252, #307 | 382 |
| 131 | #339 | feat(staff): "מי עוד לא רץ" page with a dry-run bulk message + preview (task 251, on #254) | 2 | no: `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` | — | #335, #343, #349, #353, #355 | 325 |
| 132 | #353 | feat(staff): coach notes + pain follow-ups on the athlete page, staff-only; members never  | 2 | only night-questions | — | #335, #339, #343, #349, #355 | 351, 353 |
| 133 | #355 | feat(staff): attendance day view — self check-ins beside coach marks, confirm in one tap ( | 2 | no: `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` | — | #335, #339, #343, #349, #353 | 352 |
| 134 | #255 | feat(images): sized WebP variants on upload — avatars 128/512, feed photos 640/1080 (task  | 2 | only night-questions | #246 first; after #246 is deployed | #231, #246, #285, #322, #337, #352 | 300 |
| 135 | #322 | feat(photos): staff web upload into gallery albums — multi-file, 640/1080 WebP, member-onl | 2 | only night-questions | #255 first; #289 first; paste 371 after #255/#289 deploy | #231, #246, #255, #285, #337, #352 | 371 |
| 136 | #343 | feat(staff): pack move screen — watch-effect summary shown before confirm (task 252, on #2 | 2 | no: `docs/night-questions.md`, `src/lib/auth/staff-pages.ts`, `src/lib/groups/pack-move.ts` | — | #260, #335, #339, #349, #353, #355 | 326 |
| 137 | #349 | feat(staff): scheduled messages/polls composer UI with dry-run send (task 253, on #267 + # | 2 | no: `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` | — | #267, #335, #339, #343, #353, #355 | 327 |
| 138 | #352 | a11y(chat): stable mute name, unread read as sentences, named file input + axe/keyboard te | 2 | only night-questions | — | #246, #255, #322, #331, #337, #345, #357 | 347 |

Tier: 0 = no migration, no exposure change; 1 = exposure change (the PR body has an Exposure section), no migration; 2 = ships a migration file (see the PR body Migration section).

## Held / not in the order

- #18 U21 + Valencia server: native contracts, APNs (off by default), forecast, updates by event — other session — not touched here
- #83 feat(account): complete anonymise_athlete (204) + admin deletion route — other session — not touched here
- #84 feat(api): ?as=member "how teammates see me" preview — other session — not touched here
- #87 feat(api): /api/admin/surveys/recurring — recurring survey templates CRUD — other session — not touched here
- #88 feat(academy): academy-pack server — band on /me, GET own self-reports, same-day lock — other session — not touched here
- #89 feat(plans): nutrition plans — PUT edit, members-only GET, dev allowlist — other session — not touched here
- #90 feat(auth): native Strava sign-in → madregot://auth/strava (signed state + claim-login) — other session — not touched here
- #143 b25: club email center — one template, welcome + newsletter, delivery tracking — other session; #163/#215 wait on it
- #163 review(email-center): #143 fixes: click-link privacy, suppression, resend guard, send budg — owner: after Valencia (6.12)
- #208 feat(auth): admin login by JWT + role; shared password behind ADMIN_PASSWORD_LOGIN, defaul — owner: hold until 7.12
- #215 fix(email-center): budget-cut bulk send stays unsent and resumes with only who was missed  — waits for held #163
- #222 perf(volume): per-(athlete, week) cache keyed on a trigger-bumped change stamp, behind WEE — held: after Valencia, only if profile is slow
- #245 feat(access): access groups + per-user screen sets (admin-only, migration 222 file only) — other session — not touched here

## Shared-file conflicts with main

Most open PRs conflict with `main` only on files every branch appends to. **Merge #325 first** (night questions become one file per PR under `docs/night-questions/`, with `merge=union`), then these resolve as unions; the main computer merges and the next PR in line gets `git merge origin/main`.

| File | Open PRs colliding with main on it |
|---|---|
| `docs/night-questions.md` | 86 |
| `src/lib/auth/staff-pages.ts` | 5 |
| `CLAUDE.md` | 5 |
| `src/lib/features/flags.ts` | 5 |
| `src/app/api/group-chat/messages/route.ts` | 4 |
| `src/app/api/group-chat/route.ts` | 3 |
| `src/lib/groups/pack-move.ts` | 2 |
| `src/app/api/group-chat/mute/route.ts` | 2 |
| `src/app/api/feed/route.ts` | 2 |
| `docs/route-auth-inventory.md` | 1 |
| `src/app/api/admin/champions/route.ts` | 1 |
| `src/__tests__/noAnyApiRatchet.baseline.json` | 1 |
| `messages/he.json` | 1 |
| `playwright.a11y.config.ts` | 1 |
| `src/app/page.tsx` | 1 |
| `src/lib/watch/providers/apple.ts` | 1 |
| `src/__tests__/perf-budget/budget.json` | 1 |
| `src/__tests__/perfBudget.test.ts` | 1 |
| `src/lib/group-chat/server.ts` | 1 |
| `src/app/api/athletes/me/route.ts` | 1 |
| `docs/push-targets.md` | 1 |
| `src/lib/notifications/payload.ts` | 1 |
| `src/lib/notifications/push-targets.ts` | 1 |
| `src/lib/shoes.ts` | 1 |
| `src/components/birthday/BirthdayYearCard.tsx` | 1 |
| `src/app/(app)/dashboard/page.tsx` | 1 |
| `src/lib/feed/plan-verdicts.ts` | 1 |
| `src/__tests__/featureFlagsBuild16.test.ts` | 1 |
| `.github/workflows/ci.yml` | 1 |
| `docs/contracts/README.md` | 1 |
| `docs/contracts/logging-redaction.md` | 1 |
| `docs/contracts/public-route-abuse.md` | 1 |
| `docs/contracts/remote-native-backend.md` | 1 |
| `docs/contracts/test-account-isolation.md` | 1 |
| `docs/contracts/u21-register.md` | 1 |
| `docs/contracts/valencia.md` | 1 |
| `src/__tests__/activityDetailsContract.test.ts` | 1 |
| `src/__tests__/devAllowlistE2E.test.ts` | 1 |
| `src/__tests__/devApiAllowlist.test.ts` | 1 |
| `src/__tests__/devSurfaceEmailGuard.test.ts` | 1 |
| `src/__tests__/emailCodeLogin.test.ts` | 1 |
| `src/__tests__/emailCodeVerifyRace.test.ts` | 1 |
| `src/__tests__/eventCourseGpx.test.ts` | 1 |
| `src/__tests__/eventForecast.test.ts` | 1 |
| `src/__tests__/feedContract.test.ts` | 1 |
| `src/__tests__/hidePendingAthletes.test.ts` | 1 |
| `src/__tests__/notificationsSeen.test.ts` | 1 |
| `src/__tests__/testAccountGaps.test.ts` | 1 |
| `src/__tests__/testAccountIsolation.test.ts` | 1 |
| `src/__tests__/testAccountReadPaths.test.ts` | 1 |
| `src/__tests__/testActorNotifications.test.ts` | 1 |
| `src/__tests__/trackAReadContract.test.ts` | 1 |
| `src/__tests__/u21AdminPage.test.tsx` | 1 |
| `src/__tests__/u21EnvGuard.test.ts` | 1 |
| `src/__tests__/u21JoinFlowEntry.test.tsx` | 1 |
| `src/__tests__/u21RegisterConcurrency.test.ts` | 1 |
| `src/__tests__/u21RegisterContract.test.ts` | 1 |
| `src/__tests__/u21RegisterRoute.test.ts` | 1 |
| `src/__tests__/u21RegistrationsRoute.test.ts` | 1 |
| `src/__tests__/valenciaContract.test.ts` | 1 |
| `src/app/api/academy/register/route.ts` | 1 |
| `src/app/api/academy/segments/route.ts` | 1 |
| `src/app/api/activities/analysis/route.ts` | 1 |
| `src/app/api/activities/details/route.ts` | 1 |
| `src/app/api/athletes/[id]/records/run/[activityId]/route.ts` | 1 |
| `src/app/api/athletes/[id]/stats/route.ts` | 1 |
| `src/app/api/athletes/connect/route.ts` | 1 |
| `src/app/api/athletes/route.ts` | 1 |
| `src/app/api/auth/email-code/route.ts` | 1 |
| `src/app/api/club/champions/route.ts` | 1 |
| `src/app/api/club/today/route.ts` | 1 |
| `src/app/api/dashboard/weekly/route.ts` | 1 |
| `src/app/api/events/[id]/forecast/route.ts` | 1 |
| `src/app/api/events/[id]/route.ts` | 1 |
| `src/app/api/events/route.ts` | 1 |
| `src/app/api/feed/comments/route.ts` | 1 |
| `src/app/api/feed/like/route.ts` | 1 |
| `src/app/api/feed/likes/route.ts` | 1 |
| `src/app/api/groups/leaderboard/route.ts` | 1 |
| `src/app/api/groups/standings/route.ts` | 1 |
| `src/app/api/notifications/seen/route.ts` | 1 |
| `src/app/api/public/signup/route.ts` | 1 |
| `src/app/api/search/route.ts` | 1 |
| `src/app/api/surveys/[id]/route.ts` | 1 |
| `src/app/api/u21/register/route.ts` | 1 |
| `src/app/api/u21/registrations/route.ts` | 1 |
| `src/app/register/U21RegisterEntry.tsx` | 1 |
| `src/lib/apns.ts` | 1 |
| `src/lib/athletes/test-accounts.ts` | 1 |
| `src/lib/club-updates/server.ts` | 1 |
| `src/lib/dev-api-allowlist.ts` | 1 |
| `src/lib/email/send.ts` | 1 |
| `src/lib/events.ts` | 1 |
| `src/lib/events/forecast-cache.ts` | 1 |
| `src/lib/events/forecast.ts` | 1 |
| `src/lib/feed/context.ts` | 1 |
| `src/lib/feed/notify.ts` | 1 |
| `src/lib/feed/project.ts` | 1 |
| `src/lib/feed/test-account-filter.ts` | 1 |
| `src/lib/notifications/staff.ts` | 1 |
| `src/lib/prs/club-records-store.ts` | 1 |
| `src/lib/push.ts` | 1 |
| `src/lib/signup-queue.ts` | 1 |
| `src/lib/u21/env-guard.ts` | 1 |
| `src/lib/u21/register-guard.ts` | 1 |
| `src/proxy.ts` | 1 |

| PR | Conflicts with main on |
|---|---|
| #18 | `.github/workflows/ci.yml`, `docs/contracts/README.md`, `docs/contracts/logging-redaction.md`, `docs/contracts/public-route-abuse.md`, `docs/contracts/remote-native-backend.md`, `docs/contracts/test-account-isolation.md`, `docs/contracts/u21-register.md`, `docs/contracts/valencia.md`, `src/__tests__/activityDetailsContract.test.ts`, `src/__tests__/devAllowlistE2E.test.ts`, `src/__tests__/devApiAllowlist.test.ts`, `src/__tests__/devSurfaceEmailGuard.test.ts`, `src/__tests__/emailCodeLogin.test.ts`, `src/__tests__/emailCodeVerifyRace.test.ts`, `src/__tests__/eventCourseGpx.test.ts`, `src/__tests__/eventForecast.test.ts`, `src/__tests__/feedContract.test.ts`, `src/__tests__/hidePendingAthletes.test.ts`, `src/__tests__/notificationsSeen.test.ts`, `src/__tests__/testAccountGaps.test.ts`, `src/__tests__/testAccountIsolation.test.ts`, `src/__tests__/testAccountReadPaths.test.ts`, `src/__tests__/testActorNotifications.test.ts`, `src/__tests__/trackAReadContract.test.ts`, `src/__tests__/u21AdminPage.test.tsx`, `src/__tests__/u21EnvGuard.test.ts`, `src/__tests__/u21JoinFlowEntry.test.tsx`, `src/__tests__/u21RegisterConcurrency.test.ts`, `src/__tests__/u21RegisterContract.test.ts`, `src/__tests__/u21RegisterRoute.test.ts`, `src/__tests__/u21RegistrationsRoute.test.ts`, `src/__tests__/valenciaContract.test.ts`, `src/app/api/academy/register/route.ts`, `src/app/api/academy/segments/route.ts`, `src/app/api/activities/analysis/route.ts`, `src/app/api/activities/details/route.ts`, `src/app/api/athletes/[id]/records/run/[activityId]/route.ts`, `src/app/api/athletes/[id]/stats/route.ts`, `src/app/api/athletes/connect/route.ts`, `src/app/api/athletes/route.ts`, `src/app/api/auth/email-code/route.ts`, `src/app/api/club/champions/route.ts`, `src/app/api/club/today/route.ts`, `src/app/api/dashboard/weekly/route.ts`, `src/app/api/events/[id]/forecast/route.ts`, `src/app/api/events/[id]/route.ts`, `src/app/api/events/route.ts`, `src/app/api/feed/comments/route.ts`, `src/app/api/feed/like/route.ts`, `src/app/api/feed/likes/route.ts`, `src/app/api/feed/route.ts`, `src/app/api/groups/leaderboard/route.ts`, `src/app/api/groups/standings/route.ts`, `src/app/api/notifications/seen/route.ts`, `src/app/api/public/signup/route.ts`, `src/app/api/search/route.ts`, `src/app/api/surveys/[id]/route.ts`, `src/app/api/u21/register/route.ts`, `src/app/api/u21/registrations/route.ts`, `src/app/register/U21RegisterEntry.tsx`, `src/lib/apns.ts`, `src/lib/athletes/test-accounts.ts`, `src/lib/club-updates/server.ts`, `src/lib/dev-api-allowlist.ts`, `src/lib/email/send.ts`, `src/lib/events.ts`, `src/lib/events/forecast-cache.ts`, `src/lib/events/forecast.ts`, `src/lib/feed/context.ts`, `src/lib/feed/notify.ts`, `src/lib/feed/project.ts`, `src/lib/feed/test-account-filter.ts`, `src/lib/notifications/staff.ts`, `src/lib/prs/club-records-store.ts`, `src/lib/push.ts`, `src/lib/signup-queue.ts`, `src/lib/u21/env-guard.ts`, `src/lib/u21/register-guard.ts`, `src/proxy.ts` |
| #83 | `CLAUDE.md` |
| #84 | `src/app/api/feed/route.ts` |
| #89 | `CLAUDE.md` |
| #90 | `CLAUDE.md`, `src/__tests__/featureFlagsBuild16.test.ts`, `src/lib/features/flags.ts` |
| #160 | `src/lib/feed/plan-verdicts.ts` |
| #180 | `src/lib/features/flags.ts` |
| #182 | `src/app/(app)/dashboard/page.tsx`, `src/lib/features/flags.ts` |
| #189 | `src/app/api/group-chat/messages/route.ts` |
| #190 | `src/components/birthday/BirthdayYearCard.tsx` |
| #191 | `src/lib/features/flags.ts` |
| #200 | `src/lib/features/flags.ts`, `src/lib/shoes.ts` |
| #219 | `docs/push-targets.md`, `src/lib/notifications/payload.ts`, `src/lib/notifications/push-targets.ts` |
| #225 | `docs/night-questions.md` |
| #229 | `docs/night-questions.md` |
| #230 | `src/app/api/athletes/me/route.ts` |
| #232 | `docs/night-questions.md`, `src/app/api/group-chat/route.ts`, `src/lib/group-chat/server.ts` |
| #234 | `docs/night-questions.md` |
| #235 | `src/__tests__/perf-budget/budget.json`, `src/__tests__/perfBudget.test.ts` |
| #236 | `docs/night-questions.md` |
| #237 | `docs/night-questions.md` |
| #238 | `src/lib/watch/providers/apple.ts` |
| #240 | `docs/night-questions.md` |
| #241 | `CLAUDE.md`, `docs/night-questions.md` |
| #242 | `playwright.a11y.config.ts`, `src/app/page.tsx` |
| #247 | `docs/night-questions.md` |
| #248 | `docs/night-questions.md` |
| #249 | `docs/night-questions.md` |
| #251 | `docs/night-questions.md`, `messages/he.json` |
| #252 | `docs/night-questions.md`, `src/app/api/group-chat/messages/route.ts` |
| #254 | `docs/night-questions.md` |
| #255 | `docs/night-questions.md` |
| #256 | `docs/night-questions.md` |
| #257 | `docs/night-questions.md` |
| #258 | `docs/night-questions.md` |
| #259 | `docs/night-questions.md` |
| #260 | `docs/night-questions.md`, `src/lib/groups/pack-move.ts` |
| #261 | `docs/night-questions.md` |
| #265 | `docs/night-questions.md` |
| #266 | `docs/night-questions.md` |
| #267 | `docs/night-questions.md` |
| #269 | `docs/night-questions.md` |
| #270 | `docs/night-questions.md` |
| #271 | `docs/night-questions.md` |
| #272 | `docs/night-questions.md` |
| #274 | `docs/night-questions.md` |
| #275 | `docs/night-questions.md` |
| #277 | `docs/night-questions.md` |
| #278 | `docs/night-questions.md` |
| #279 | `docs/night-questions.md` |
| #280 | `docs/night-questions.md` |
| #281 | `docs/night-questions.md` |
| #283 | `docs/night-questions.md` |
| #284 | `docs/night-questions.md` |
| #285 | `docs/night-questions.md` |
| #286 | `docs/night-questions.md` |
| #287 | `docs/night-questions.md` |
| #289 | `docs/night-questions.md` |
| #290 | `docs/night-questions.md` |
| #292 | `docs/night-questions.md` |
| #293 | `docs/night-questions.md` |
| #294 | `docs/night-questions.md` |
| #295 | `docs/night-questions.md` |
| #296 | `docs/night-questions.md` |
| #297 | `docs/night-questions.md` |
| #298 | `docs/night-questions.md` |
| #301 | `docs/night-questions.md` |
| #302 | `docs/night-questions.md` |
| #303 | `docs/night-questions.md` |
| #304 | `docs/night-questions.md` |
| #306 | `docs/night-questions.md` |
| #307 | `docs/night-questions.md`, `src/app/api/group-chat/messages/route.ts`, `src/app/api/group-chat/mute/route.ts`, `src/app/api/group-chat/route.ts` |
| #308 | `src/__tests__/noAnyApiRatchet.baseline.json` |
| #309 | `docs/night-questions.md` |
| #310 | `docs/night-questions.md` |
| #311 | `docs/night-questions.md` |
| #312 | `docs/night-questions.md` |
| #313 | `docs/night-questions.md` |
| #314 | `docs/night-questions.md` |
| #315 | `docs/night-questions.md` |
| #317 | `docs/night-questions.md`, `src/app/api/group-chat/messages/route.ts`, `src/app/api/group-chat/mute/route.ts`, `src/app/api/group-chat/route.ts` |
| #318 | `CLAUDE.md`, `docs/night-questions.md` |
| #321 | `docs/night-questions.md` |
| #322 | `docs/night-questions.md` |
| #324 | `docs/night-questions.md` |
| #325 | `docs/night-questions.md` |
| #327 | `docs/night-questions.md` |
| #328 | `docs/night-questions.md`, `src/app/api/admin/champions/route.ts` |
| #335 | `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` |
| #336 | `docs/night-questions.md` |
| #339 | `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` |
| #340 | `docs/night-questions.md` |
| #342 | `docs/night-questions.md`, `docs/route-auth-inventory.md` |
| #343 | `docs/night-questions.md`, `src/lib/auth/staff-pages.ts`, `src/lib/groups/pack-move.ts` |
| #344 | `docs/night-questions.md` |
| #347 | `docs/night-questions.md` |
| #348 | `docs/night-questions.md` |
| #349 | `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` |
| #351 | `docs/night-questions.md` |
| #352 | `docs/night-questions.md` |
| #353 | `docs/night-questions.md` |
| #355 | `docs/night-questions.md`, `src/lib/auth/staff-pages.ts` |
| #356 | `docs/night-questions.md` |
| #358 | `docs/night-questions.md` |

## Conflicting pairs (non-trivial), by file

| File | Pairs |
|---|---|
| `src/lib/features/flags.ts` | #90×#180, #180×#225, #180×#245, #180×#259, #182×#191, #182×#200, #182×#345, #182×#357, #191×#200, #191×#345, #191×#357, #200×#345, #200×#357 |
| `docs/storage-paths.md` | #246×#285, #246×#322, #246×#337, #246×#352, #255×#285, #255×#322, #255×#337, #255×#352, #285×#322, #322×#337, #322×#352 |
| `messages/en.json` | #331×#337, #331×#352, #335×#353, #337×#345, #337×#357, #339×#353, #343×#353, #345×#352, #349×#353, #352×#357, #353×#355 |
| `messages/he.json` | #331×#337, #331×#352, #335×#353, #337×#345, #337×#357, #339×#353, #343×#353, #345×#352, #349×#353, #352×#357, #353×#355 |
| `src/lib/admin/manage-groups.ts` | #236×#334, #335×#339, #335×#343, #335×#349, #335×#355, #339×#343, #339×#349, #339×#355, #343×#349, #343×#355, #349×#355 |
| `src/lib/auth/staff-pages.ts` | #236×#334, #335×#339, #335×#343, #335×#349, #335×#355, #339×#343, #339×#349, #339×#355, #343×#349, #343×#355, #349×#355 |
| `CLAUDE.md` | #83×#89, #83×#90, #89×#90, #143×#154, #143×#288, #154×#163, #154×#215, #163×#288, #215×#288, #241×#318 |
| `src/components/group-chat/GroupChatThread.tsx` | #331×#337, #331×#345, #331×#352, #331×#357, #337×#345, #337×#357, #345×#352, #352×#357 |
| `src/lib/race-live/server.ts` | #154×#288, #154×#338, #154×#348, #154×#358, #288×#338, #288×#348, #288×#358 |
| `scripts/seed-dev.mts` | #233×#263, #233×#309, #233×#336, #263×#309, #263×#336, #309×#336 |
| `src/app/(app)/chat/[groupId]/page.tsx` | #331×#337, #331×#352, #337×#345, #337×#357, #345×#352, #352×#357 |
| `src/lib/group-chat/web.ts` | #331×#345, #331×#357, #337×#345, #337×#357, #345×#352, #352×#357 |
| `src/app/api/feed/items/[id]/route.ts` | #231×#255, #231×#322, #246×#255, #246×#322, #255×#322 |
| `src/app/api/feed/media/route.ts` | #231×#255, #231×#322, #246×#255, #246×#322, #255×#322 |
| `src/app/api/group-chat/messages/route.ts` | #189×#307, #189×#317, #252×#307, #252×#317, #307×#317 |
| `src/__tests__/groupChatWebList.test.tsx` | #331×#352, #337×#352, #345×#352, #352×#357 |
| `src/app/(app)/chat/page.tsx` | #331×#352, #337×#352, #345×#352, #352×#357 |
| `src/app/api/race-live/[eventId]/position/route.ts` | #154×#320, #154×#348, #288×#320, #288×#348 |
| `src/components/group-chat/MuteToggle.tsx` | #331×#352, #337×#352, #345×#352, #352×#357 |
| `src/app/(app)/dashboard/race-live/[eventId]/page.tsx` | #253×#338, #253×#358, #338×#358 |
| `src/app/api/activities/[id]/kudos/route.ts` | #257×#311, #257×#351, #311×#351 |
| `src/app/api/admin/email-center/route.ts` | #143×#163, #143×#215, #163×#215 |
| `src/app/api/athletes/avatar/route.ts` | #246×#255, #246×#322, #255×#322 |
| `src/app/api/cron/race-live/route.ts` | #231×#236, #231×#342, #236×#342 |
| `src/app/api/feed/posts/route.ts` | #246×#255, #246×#322, #255×#322 |
| `src/app/api/group-chat/route.ts` | #232×#307, #232×#317, #307×#317 |
| `src/lib/email/tracking.ts` | #143×#163, #143×#215, #163×#215 |
| `src/lib/email/transport.ts` | #143×#272, #163×#272, #215×#272 |
| `src/__tests__/emailCenterRoute.test.ts` | #143×#163, #143×#215 |
| `src/__tests__/emailTracking.test.ts` | #143×#163, #143×#215 |
| `src/__tests__/raceLiveViewerStalePage.test.tsx` | #253×#338, #253×#358 |
| `src/lib/scheduled-composer/model.ts` | #267×#347, #267×#349 |
| `tests/race-live/race-live.spec.ts` | #264×#338, #264×#358 |
| `docs/api-errors.md` | #292×#315 |
| `docs/contracts/README.md` | #277×#327 |
| `docs/contracts/ios-routes.baseline.json` | #277×#327 |
| `docs/contracts/ios-routes.json` | #277×#327 |
| `docs/dev-seed.md` | #309×#336 |
| `docs/route-auth-inventory.md` | #307×#317 |
| `src/__tests__/errorCodeRatchet.test.ts` | #292×#315 |
| `src/__tests__/hidePendingAthletes.test.ts` | #18×#315 |
| `src/__tests__/iosRouteContracts.test.ts` | #277×#327 |
| `src/__tests__/kudosCountsConsistent.test.ts` | #257×#351 |
| `src/__tests__/nameNextToChoiceSweep.test.ts` | #311×#351 |
| `src/__tests__/raceLiveGapFill.test.ts` | #320×#348 |
| `src/__tests__/storeOrderStatusHistory.test.ts` | #195×#228 |
| `src/__tests__/valenciaContract.test.ts` | #18×#265 |
| `src/app/api/academy/register/route.ts` | #18×#308 |
| `src/app/api/academy/segments/route.ts` | #160×#231 |
| `src/app/api/activities/details/route.ts` | #18×#315 |
| `src/app/api/activities/strength/week/route.ts` | #231×#360 |
| `src/app/api/admin/content/surveys/[id]/route.ts` | #269×#303 |
| `src/app/api/admin/store/orders/[id]/history/route.ts` | #195×#228 |
| `src/app/api/admin/store/orders/[id]/route.ts` | #195×#228 |
| `src/app/api/attendance/presence/route.ts` | #231×#360 |
| `src/app/api/auth/email-code/route.ts` | #18×#315 |
| `src/app/api/coach/roster/route.ts` | #231×#360 |
| `src/app/api/cron/photos-mirror/route.ts` | #231×#236 |
| `src/app/api/cron/sync/route.ts` | #236×#274 |
| `src/app/api/day-session/late/route.ts` | #315×#360 |
| `src/app/api/day-session/route.ts` | #315×#360 |
| `src/app/api/day-session/watch/route.ts` | #315×#360 |
| `src/app/api/events/[id]/route.ts` | #18×#265 |
| `src/app/api/events/route.ts` | #265×#360 |
| `src/app/api/feed/route.ts` | #18×#84 |
| `src/app/api/group-chat/mute/route.ts` | #307×#317 |
| `src/app/api/groups/leaderboard/route.ts` | #231×#350 |
| `src/app/api/me/plan-scores/route.ts` | #231×#360 |
| `src/app/api/moderation/reports/route.ts` | #297×#310 |
| `src/app/api/packs/[id]/attendance/route.ts` | #231×#360 |
| `src/app/api/packs/[id]/week-summary/route.ts` | #231×#360 |
| `src/app/api/plans/week/route.ts` | #315×#360 |
| `src/app/api/quality-session/photos/approve/route.ts` | #231×#360 |
| `src/app/api/quality-session/route.ts` | #315×#360 |
| `src/app/api/surveys/[id]/route.ts` | #18×#303 |
| `src/components/MentionTextarea.tsx` | #345×#357 |
| `src/components/group-chat/ChatPhotos.tsx` | #337×#352 |
| `src/components/week-story/WeekSummaryCard.tsx` | #340×#356 |
| `src/lib/api-error.ts` | #292×#315 |
| `src/lib/dev-seed/full-demo.ts` | #309×#336 |
| `src/lib/feed/context.ts` | #247×#351 |
| `src/lib/groups/pack-move.ts` | #260×#343 |
| `src/lib/race-live/gap-fill.ts` | #320×#348 |
| `src/lib/store/order-history.ts` | #195×#228 |
| `src/lib/wide-pages.ts` | #236×#334 |
| `vitest.config.ts` | #241×#318 |

## How to regenerate

`git fetch origin`, list open PRs with `gh pr list --state open --json number,title,headRefName,baseRefName,state`, then for every PR `git merge-tree --write-tree origin/main <head>` (conflicts with main) and, for every pair that touches a common file, `git merge-tree --write-tree --merge-base=origin/main <main+A> <main+B>`. Read-only: no checkout, no push.
