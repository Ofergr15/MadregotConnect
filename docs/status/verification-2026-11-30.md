# Verification pass — 2026-11-30

Read-only check of everything merged from 27.11 to 30.11 (96 PRs, merged 2026-11-27 19:04Z →
2026-11-30 07:26Z). `main` at `1bb43b886` (#389), version 2.41.504. Nothing was merged,
reverted, closed or changed. This file is the only write.

## Summary

| # | Section | Result | Notes |
|---|---|---|---|
| 1 | `npm run check` (typecheck, test, lint, build) | **PASS** | 947 files / 10,487 tests passed, 0 failed, 0 skipped, 0 todo, no timeouts. tsc clean, eslint 0 warnings, build OK (only PWA precache size warnings). |
| 2 | Race-live tests + dry run | **PASS** | 19 files / 198 tests. Dry run: 0 errors, 0 unexpected 429s, 0 rejects. POST p95 0.0 ms (n=15,865), BOARD p95 0.2 ms (n=4,800). In-process memory DB, so latency is not a real-world number. |
| 3 | Merged PRs are really on main | **FAIL** | 5 of 96 PRs were merged into an already-merged stack parent and never reached main: #219, #263, #308, #309, #336. The other 91 are on main, and every file they added still exists with ≥60% of its lines. No `.skip` in any added test. |
| 4 | Security / privacy audit | **PASS with findings** | No ungated route that exposes personal data. No secrets in tracked files. hiddenFields masking is in place and tested. Anonymous polls hide names from members. The inventory test can be fooled by comments, `/api/strava/webhook` acts as a membership oracle (fix is in open PRs), 104 500-responses return raw DB error text, and 2 routes are missing from the inventory doc. |
| 5 | Migrations | **PASS with findings** | No new number collisions (each repeated filename has identical contents across stacked PRs). 382 is in #307 and #317, identical. #348 now carries 384 (`gap_fill_sec`) plus the identical 365 from #320: confirmed. All migrations added since 27.11 and all open-PR migrations are idempotent. No new second FK or junction. 5 duplicate numbers from before 27.11 remain on main. |
| 6 | Hebrew copy | **FAIL** | en/he key parity is exact (6,333 keys each, placeholders match). The he-copy lint is **not on main** (open PR #251). Run against main it finds 140 issues in he.json (113 masculine imperatives, 27 gender slashes) and 102 in src string literals. |

## 1. `npm run check`

Steps run separately (`check` chains them with `&&`), using `NODE_OPTIONS="--max-old-space-size=8192 --no-experimental-webstorage"`.

- typecheck: exit 0
- test: exit 0. 947 files, 3,618 suites, 10,487 tests passed. 0 failed, 0 pending, 0 todo. 50 s.
- lint: exit 0, 0 warnings
- build: exit 0. Warnings only: 4 assets over the PWA precache limit (one 1.87 MB JS chunk, `pdf.worker.min.mjs`, `aicoach.png`, `podium.mp4`)
- No `describe/it/test.skip|only|todo` or `xit` anywhere in `src/__tests__`.

## 2. Race-live

`vitest run` over `raceLive*`, `raceDayDryrun`, `a11yRaceLiveViewer`, `seedRaceLive`, `raceDayStatus`: 19 files, 198 tests, all pass.

Dry-run report (`raceDayDryrun.test.ts`: 25 runners every 20±3 s for 4 h, 10 viewers every 30 s, 3 phone restarts, seed 6122026):

```
POST    n=15865  statuses={"200":15865}  p50=0.0 ms  p95=0.0 ms  max=3.2 ms
BOARD   n=4800   statuses={"200":4800}   p50=0.1 ms  p95=0.2 ms  max=2.5 ms
errors (5xx/network): 0
rate-limit hits (429): unexpected 0, intended double-sends 0/0
rejected (other 4xx): {}
max track error: 0 m (restarted phones: 703 m — the offline stretch)
RESULT: PASS
```

What this does not cover: the HTTP dry run (`scripts/race-day-dryrun.mts`) needs a local server and seeded DB tokens, so it was not run (no DB access in this pass). The Playwright race a11y config (`playwright.race.config.ts`) was not run either.

## 3. Merged PRs (96)

Per PR, I checked that every file it added (GitHub status `added`) exists on main, that added tests have no skip markers, and that each added file still keeps ≥60% of its merged lines.

**Stranded: merged, but not on main.** Each was merged into its stack parent *after* the parent had already been squash-merged to main. The merge commit is not an ancestor of `origin/main`:

| PR | merged into | parent PR (already on main) | lost from main |
|---|---|---|---|
| #219 push url → native target map | `claude/n-52-push-payloads` | #186 (11-28 17:35) | `src/app/api/push/targets/route.ts`, `pushNativeRouting.test.ts` |
| #263 dev-seed races/snapshots/academy | `claude/r4-110-seed-dev` | #233 (11-29 05:02:43, 3 s earlier) | `src/lib/dev-seed/extras.ts` + test |
| #308 remove `any` from next 10 api routes | `claude/r4-103-no-any-api` | #224 (11-28 17:37) | 12 modified files + the lower ratchet baseline |
| #309 `npm run seed:demo` | `claude/r6-173-seed-extras` (= #263) | stacked on stranded #263 | `src/lib/dev-seed/demo.ts`, `full-demo.ts`, `docs/dev-seed.md` + test |
| #336 dev-seed screenshots | `claude/r8-234-seed-demo` (= #309) | stacked on stranded #309 | `src/lib/dev-seed/screenshots.ts` + test |

Deeper sample (all present on main and wired in): #162 inventory test, #167 phone resume, #187 request-id in `proxy.ts`, #199 headers in `next.config.mjs`, #213 limits on client-log + push/receipt, #218 frozen results (`viewer.ts`), #250 dryrun lib, #262 settings route (admin-only via `resolveVerifiedCaller`), #276 load guard in position + board, #305 mute route, #316 chip time, #332 preflight (staff), #345 `MentionTextarea` (used in `GroupChatThread.tsx`), #365 `startAt` on the board, #366 mention push, #379 failed-read guard, #384 fail-loud, #389 rebalance first.

One partial: #175 ("no raw error text in 500 bodies — chat/academy/photos") still leaves `src/app/api/academy/threads/route.ts:49` returning `error.message` in a 500.

## 4. Security / privacy

- **Route gates:** 498 `route.ts` files. Every one either is on the public allowlist or calls a real gate. I checked this with a stricter, comment-stripped scan, and resolved the domain wrappers (`clubUpdatesCaller`, `staff()`, `requireContentLevel`, `requireTraineeAccess`, `requireBirthdayAdmin`, `resolveGarminTarget`, `verifyLinkState`) by hand.
- **The inventory test is weaker than it looks:** `GATED` is matched against raw source, comments included. Four routes pass only because of a comment or string:
  - `strava/webhook` ("was denied" in a comment). The route really is unauthenticated.
  - `auth/resolve-role`. It does verify the JWT via `auth.getUser`, but the test can't see that.
  - `dev/test-signin`. Guarded by `NODE_ENV`.
  - `webhooks/resend`. Matches only via the `WEBHOOK_SECRET` substring; it does verify svix.
- **`/api/strava/webhook` POST:** no subscription/verify check. Any caller can post an `owner_id`. The response (`{skipped: …}` vs `{}`) reveals whether a Strava athlete id belongs to a club member, and it can trigger syncs. The fix is in open PRs #386 (fix/strava-webhook-oracle) and #284 (verify + dedupe).
- **Inventory doc drift:** the doc says 491 routes; there are 498. Missing from the doc: `/api/group-chat/mute` and `/api/race-live/[eventId]/link` (both gated with `resolveVerifiedCaller`).
- **Raw DB error text in 500 bodies:** 104 `NextResponse.json({ error: <x>.message }, { status: 500 })` sites under `src/app/api` (e.g. `tours`, `whats-new`, `records/*`, `athletes/prs`, `athletes/notification-prefs`, `academy/threads`).
- **Personal data:** routes that select email/phone/birth_date without a self-or-staff gate are all deliberate and documented:
  - `club/upcoming`: birth_date is read but never returned.
  - `runs/meetups/[id]/wa`: phone goes only into a wa.me URL, only for the run's own people.
  - `public/signup/status`: keyed by a secret, returns first names only.
  - `admin/registrations*`: `requireSession` + staff.
- **Secrets:** gitleaks/trufflehog are not installed, so I grepped all tracked files for JWT (`eyJ…`), `sk_live/test`, `sk-ant-`, AKIA, PEM private keys, `ghp_`, `xox*`, `AIza`, and quoted `SERVICE_ROLE/SECRET/PASSWORD/API_KEY/TOKEN` literals. The only hit is the `...` placeholder in `.env.local.example`. No `NEXT_PUBLIC_*SERVICE/SECRET`, and no `'use client'` file reads the service-role key.
- **hiddenFields:** `maskHiddenStats` in `src/lib/feed/project.ts:428` and `athleteHidesPace` in `src/lib/records/pace-privacy.ts:19` are present. The covering tests (`feedProject`, `detailHiddenFields`, `recordsPaceHidden`, `statsHiddenPace`, `searchPrivacy`, `hiddenStatsDetailsStream`, …) all pass.
- **Anonymous polls:**
  - `GET /api/surveys/[id]` replaces both ids and names with `anon-N` for non-staff callers on `anonymous=true`.
  - `GET /api/admin/content/surveys/[id]` returns names, but only to staff/super-user via `requireContentLevel`. The code says this is intended ("Staff still see names").
  - Side leak: `GET /api/surveys/[id]` returns `select('*')` of the survey to callers **without a session**. That includes `created_by`, which `admin/surveys` sets to the creating staff member's email.

## 5. Migrations

- main: 219 files, highest 370. Added since 27.11: 223, 224, 232, 320, 370. All idempotent (`IF NOT EXISTS` / `CONCURRENTLY IF NOT EXISTS`).
- Duplicate numbers on main, all from before 27.11: 105, 141, 157, 165, 213 (each two different files).
- Open PRs: 43 migration files. Each filename shared by several PRs has **identical contents** in all of them:
  - 231 (#195/#228), 300 (#246/#255), 325 (#254/#339), 326 (#260/#343), 327 (#267/#347/#349), 347 (#285/#337/#352), 348 (#297/#310), 351 (#283/#353), 352 (#301/#355), 353 (#302/#353), 365 (#320/#348), 380 (#154/#288), 382 (#307/#317).
  - No number is used by two *different* filenames.
- Confirmed: 382 `group_chat_member_settings` is in #307 and #317, identical. #348 now adds `384_race_positions_gap_fill_sec.sql` (the only 384) and also carries 365 identical to #320.
- Idempotency: every open-PR migration passes (CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, policies/triggers dropped first). The non-idempotent ones on main are 001–083, from before 27.11.
- Embed ambiguity: I ran `foreignKeys`/`ambiguousJunctions` from `schemaEmbedAmbiguity.test.ts` over main plus every open PR's migrations. No new second FK between an already-related pair, no new junction, and no main pair missing from `KNOWN_AMBIGUOUS`.
- Overlap: #307/#317 (382 `group_chat_member_settings`: mute + leave) duplicate the mute that #305 already shipped on main (370 `group_chat_mutes`), and both drive `/api/group-chat/mute`.

## 6. Hebrew copy

- `src/lib/i18n/he-copy-lint.ts` is not on main; it is in open PR #251. I ran that file from the PR branch against main's copy:
  - `messages/he.json`: 140 issues (113 masculine imperatives such as `common.save` "שמור", `common.delete` "מחק", `header.selectGroup` "בחר", `planner.dropImage` "גרור"; 27 gender slashes).
  - Hebrew string literals in `src/components` + `src/app`: 102 issues (e.g. `AcademyPlanComposer.tsx` "מתאמן/ת", `AcademyRegistrations.tsx` "שמע/ה", "פעיל/ה", `AccessBlocked.tsx` "נסה שוב").
- en/he parity: 6,333 keys each, 0 keys in only one file, 0 empty Hebrew values, 0 ICU placeholder mismatches.
- 5 `en.json` values contain Hebrew (`locale.switchTo`, `notificationPrefs.languageHeader/languageActive`, `workoutBook.quickHint`, `workoutBook.assume.rest-ambiguous`). The first three are probably intentional (language names).

## Problems

| sev | where | problem | fix |
|---|---|---|---|
| high | #219 `src/app/api/push/targets/route.ts`, `pushNativeRouting.test.ts` | Merged into the already-merged #186 branch; the push native-target map is not on main | Re-open as a new PR from `claude/r4-83-push-native-routing` rebased on main |
| med | #308 (12 api routes + `noAnyApiRatchet.baseline.json`) | Merged into the already-merged #224 branch; the `any` removal and lower ratchet are not on main | Rebase `claude/r4-103-no-any-api`'s #308 commits onto main and open a new PR |
| med | #263 → #309 → #336 `src/lib/dev-seed/{extras,demo,full-demo,screenshots}.ts` | Whole dev-seed stack stranded (`seed:demo` missing from main) | One PR from `claude/r9-264-seed-screenshots` rebased onto main (it holds all three) |
| med | `src/app/api/strava/webhook/route.ts` | Unauthenticated POST works as a club-membership oracle and can trigger syncs | Land #386 / #284 (subscription_id check, identical response) |
| med | `src/__tests__/routeAuthInventory.test.ts` | `GATED` matches comments; 4 routes pass on comment/string text only | Strip comments before matching, and list `strava/webhook`, `webhooks/resend`, `auth/resolve-role`, `dev/test-signin` explicitly with a kind |
| med | `messages/he.json`, `src/components/**` | 140 + 102 gendered-slash / masculine-imperative strings; the lint isn't on main | Land #251 (lint + baseline), then burn the baseline down |
| med | #307/#317 vs #305 | Two mute tables (370 `group_chat_mutes` on main, 382 `group_chat_member_settings` open) behind one route | Before merging #307/#317, decide on one table; fold "leave" into 370 or migrate 370 → 382 |
| low | 104 sites in `src/app/api/**/route.ts` (incl. `academy/threads/route.ts:49`, left by #175) | Raw DB `error.message` in 500 bodies | Extend `routeErrorBodies.test.ts` to all of `src/app/api`, return fixed strings, log the detail |
| low | `src/app/api/surveys/[id]/route.ts` | Session-less GET returns `select('*')`, including `created_by` (staff email) | Select explicit columns; drop `created_by` |
| low | `docs/route-auth-inventory.md` | Says 491 routes (498 now); `group-chat/mute` and `race-live/[eventId]/link` missing | Regenerate; add a doc-covers-every-route assertion to the inventory test |
| low | `supabase/migrations` 105/141/157/165/213 | Duplicate numbers on main (pre-27.11) | Leave the files; record their paste order in a README next to them |
| low | build | 1.87 MB JS chunk plus 3 assets not precached | Look at the chunk; raise `maximumFileSizeToCacheInBytes` or split |
| info | race-live | HTTP dry run and Playwright race a11y not run (they need a local DB / browser) | Run `scripts/race-day-dryrun.mts` on a seeded local before 6.12 |

## What I'd fix first

1. **Re-land #219** (push native routing). It is the only stranded change that affects members.
2. **Land #386 / #284** (Strava webhook verify, no membership oracle).
3. **Harden `routeAuthInventory.test.ts`** (strip comments, explicit kinds), so the gate invariant actually holds.
4. **Re-land #308 and the dev-seed stack (#263/#309/#336)**, and add a guard so that a PR whose base branch is already merged gets retargeted to main before it is merged.
5. **Land #251 (he-copy lint)** with a baseline. Then fix `common.save/delete` and the other top-traffic imperatives, and decide on #307/#317 vs #305 before either merges.
