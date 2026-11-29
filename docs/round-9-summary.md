# Round 9 — summary (tasks 236–265)

Several sessions ran the round in parallel on the second computer. Every PR below was opened from a
`claude/r9-*` branch; only the main computer merges. Nothing was pushed to `main`/`production`, no
migration was run, no email or push was sent, `ios/` was not touched, and #245 was left alone.

List taken from `gh pr list --state all` at 28.11 ~22:20 (Israel). States change while the main
computer merges — re-run `gh pr list --search "head:claude/r9-"` for the live picture.

## PRs (every `claude/r9-*` branch)

| Task | PR | State | One line | Merge after |
|---|---|---|---|---|
| 241 | #332 | **merged** | Staff race-day status page: preflight, runners, stale/finished, last-10-min errors | — |
| 242 | #338 | open | Spectator viewer: Hebrew + English, "updated X ago" per runner, offline banner, phone smoke | — |
| 243 | #342 | open | Post-race results card per finisher, chip time when typed, dry run by default | #291/#316 (merged) |
| 244 | #333 | open | Race dry run vs the not-yet-merged race PRs: trial-merge PASS + #276×#329 resolution | — |
| 245 | #331 | open | Web group chat with a per-member mute bell and quiet unread badge | — |
| 246 | #337 | open | Web chat photos: send, signed links per read, in-page viewer | #331, #285 |
| 247 | #340 | open | Web weekly summary card at `/dashboard/my-week` | — |
| 248 | #344 | open | Web gallery albums page, in-page viewer, over #289 | #289 |
| 249 | #345 | open | @-autocomplete in web chat + keyboard combobox for comments | #317 for pushes |
| 250 | #335 | open | "מחכה לך" in a new כלי צוות hub: join, pain, unpaid with their actions | #248 |
| 251 | #339 | open | "מי עוד לא רץ" with a dry-run bulk message + preview | #254 |
| 252 | #343 | open | Pack move screen, watch-effect summary before confirm | #260 |
| 253a | #347 | open | Read-only dry-run send for a scheduled message/poll draft | #267 |
| 253 | #349 | open | Scheduled messages/polls composer UI with dry-run send | #267, #347 |
| 254 | #353 | open | Coach notes + pain follow-ups on the athlete page, staff-only | #302, #283 |
| 255 | #355 | open | Attendance day view: self check-ins beside coach marks | #301 |
| 256 | #350 | open | One year/month km + run-count helper (profile, tiles, monthly board, champions) | — |
| 257 | #351 | open | One source for kudos/comment counts and "liked by me" | #311 |
| 258 | #354 | open | Strava-only interval copies graded on the right laps (6×2 km: 3/6 → 6/6) | — |
| 259 | #348 | open | Estimated offline segment flagged and left out of the ETA; native contract; migration 382 | #320 |
| 260 | #341 | open | ConfirmStrip strings into messages/, off the Hebrew-literal allowlist | — |
| 260 | #346 | open | CI measured (7:00 sequential → ~2:30 once #304's workflow lands) + slow tests trimmed | — |
| 261 | #334 | open | Sentry-style server error groups + staff page "שגיאות השרת", migration 397 | — |
| 262 | #352 | open | a11y: chat — stable mute name, unread read as sentences, named file input | #337 |
| 262 | #356 | open | a11y: week card — day bars say their km | #340 |
| 262 | #357 | open | a11y: @mention box named when no label points at it | #345 |
| 262 | #358 | open | a11y: spectator viewer — predicted finish read with its label | #338 |
| 262 | #359 | open | a11y: photo viewer takes focus on open / gives it back (main's `MediaViewer`) | — |
| 264 | #336 | open | Demo seed: chat photos, mutes, stale live runner, weekly coverage | #309 (stacked) |
| 265 | this PR | open | This summary | — |
| 265 | #360 | open | Bug hunt: impossible calendar dates → 400 instead of 500 / wrong day, 44 api routes | — |

Tasks 236–240 (queue upkeep: merging main into conflicting PRs, Migration/Exposure sections on PR
bodies, closing duplicates, the merge-order refresh) updated existing PRs and opened none of their own.

**263 (Hebrew copy pass)** — no PR needed: #251's copy lint (`lib/i18n/he-copy-lint.ts`) was run
over every he.json key and Hebrew literal each r9 UI branch adds (#331 #335 #337 #338 #339 #340 #343
#344 #345 #349 #353 #355, #334, and #332 on main): **0 gender slashes, 0 masculine imperatives**.
A second pass for gendered forms the lint does not know (תוכל, תקבל, מוזמן, רוצה, צריך, …) found only
impersonal "צריך להריץ מיגרציה" and "רק צוות המועדון יכול" — neutral. #251 lints the whole file once
it merges, so these keys are covered from then on.

**262 pages checked with no finding (no PR):** #335, #339, #343, #349, #353, #355, #334 and #344
(whose only finding is the shared photo viewer). #332 (merged) was read, not run through axe.

## Migrations — files only, NOT applied. Paste order

New numbers this round: **382** (#348) and **397** (#334). The others below ride on r9 PRs but
belong to their earlier parent PR — paste them with the parent.

| Order | File | Comes with | When |
|---|---|---|---|
| 1 | `325_staff_bulk_message_log.sql` | #254 (→ #339) | with #254 |
| 2 | `326_athlete_group_moves.sql` | #260 (→ #343) | with #260 |
| 3 | `327_scheduled_composer.sql` | #267 (→ #347, #349 — same file) | with #267 |
| 4 | `347_group_chat_media_bucket.sql` | #285 (→ #337) | with #285 |
| 5 | `365_race_positions_gap_fill.sql` | #320 (→ #348) | with #320 |
| 6 | **`382_race_positions_gap_fill_sec.sql`** | **#348** | **after 365**, before `RACE_LIVE_GAP_FILL` goes on; deploy order doesn't matter |
| 7 | **`397_server_error_groups.sql`** | **#334** | any time; before it the grouper switches itself off and the page says "waiting for 397" |

Verify (each returns true):

```sql
-- 382
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'race_positions' AND column_name = 'gap_fill_sec');
-- 397
SELECT to_regclass('public.server_error_groups') IS NOT NULL
   AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'record_server_errors');
```

370 (`group_chat_mutes`) is in main already (#305) — #331 and #336 only read/seed it.

## Exposure changes (who can read what)

| PR | Before → after | Pinned by |
|---|---|---|
| #332 (merged) | staff now see names, bibs and distance + age (never lat/lon) of every **sharing** runner on race day; opted-out = a count only; members 403 | `raceDayStatus.test.ts` |
| #334 | new: error **shapes** (ids/numbers/emails/quoted text/Hebrew replaced) → admins + super user only; table service-role only | `adminErrorsRoute.test.ts` (role table, exact keys) |
| #342 | a finisher's race time in the club feed now also for watch-only finishers and with the chip time; opted-out: still nothing; dry run by default | `raceLiveResultsFeed.test.ts` |
| #347 | new dry-run route: approvers / admins / super user (never while viewing as); counts only, writes nothing | `scheduledComposerPreview.test.ts` (real gate) |
| #331 #335 #337 #338 #339 #340 #343 #344 #345 #349 #351 #353 #355 | **none new** — same routes, same gates (each PR body says which test pins it) | per PR |

## Open questions (safe default shipped; one file per PR under `docs/night-questions/`)

- **#334** server errors page: admins only, or coaches too? *Default: admins.* Retention (never purged, ~18K rows/yr)? *Default: keep, add to the 90-day purge later.*
- **#342** turn the automatic results cards on for Valencia (`RACE_RESULTS_FEED=on`)? *Default: off, staff post by hand.*
- **#348** 382 + 365 before `RACE_LIVE_GAP_FILL`. *Default: flag off for Valencia.*
- **#346** keep the 4 h race dry run at full size in CI? *Default: yes until after Valencia.* CI < 4 min needs #304's workflow commit pushed (`gh auth refresh -h github.com -u Ofergr15 -s workflow`, then push `~/work/mc-r8-228`).
- **#331 / #340 / #344** no nav entry yet for `/chat`, `/dashboard/my-week`, `/dashboard/photos/albums` — where to link them? *Default: URL / push only.*
- **#337** with `native_chat_photos` off a received photo is a grey placeholder — gate only sending instead? *Default: placeholder.*
- **#345** `chat_mentions` on only after #317 is deployed? *Default: yes.*
- **#335** plain coaches open "מחכה לך"? *Default: no.* **#339** send straight from the preview later? *Default: preview only.* **#343** pack-move button on the athlete page? *Default: not added.* **#347** counts or names in the preview? *Default: counts.* **#353** card position for staff? *Default: bottom.* **#355** "confirm all" overrides a coach's "didn't come"? *Default: no.*
- **#350** tiles/leaderboard now skip zero-duration rows and count street/indoor running — *default: aligned to the profile.* **#351** one extra small query per feed page for exact "liked by me" — *default: yes.* **#354** ship the inner-lap grading — *default: shipped.*
- **#336** chat photos in the seed need #285's bucket on the dev project — *default: stop with a clear error.*

## Bugs found this round

- **Main was red** on `noHebrewLiterals` after #218/#183 merged (every PR's CI failed on it). #332 allowlisted the two files; #338 moves the live viewer's strings, #341 ConfirmStrip's, and both drop their allowlist line.
- **Impossible calendar dates** ("2026-02-30") passed the bare `YYYY-MM-DD` regex in 44 api routes → Postgres `22008` → 500 (one route echoed the DB message), or JS rolled the day into the next month and the route answered about the wrong day. Fixed in #360 (`lib/calendar-date.ts` + a ratchet test; `academy/tests` already checked the day itself and is left alone). #328 fixed 5 more the same way in round 8.
- **a11y** (task 262): the photo viewer left focus on the page behind its modal; the mute bell's name said its opposite when pressed; unread counts, day-bar km and the predicted finish were invisible to screen readers (`aria-label` on a span / `title` only); the @mention box had no name in three composers.
- **Load flakes** seen on this machine (load 150–220): `nativeSupabaseProxy` (#319), `academyAreasPolish`, `academyCoachToolsServer`, `stravaCallbackLinkState`, `hiddenPaceRunPageCompat`, `emptyApiBodyPages` — all green when rerun alone with `--testTimeout=120000`.

🤖 Written by Claude Code (task 265).
