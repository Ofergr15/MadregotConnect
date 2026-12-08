# Night 01.12 summary — second computer

Nothing merged by the second computer. Native = native-private only; nothing compiled here (no iOS SDK): every changed .swift passed `swiftc -parse` + brace count, unit/UI tests written but not run, `extract-strings --check` 100% on every branch.

## Build order (native)
1. **`n0112-base` efeca4b8** = r16-cand + accessibility heads (feed c4f8c6fe, Valencia cc247f12, mgmt home a6d245d4, settings ee08abe0) + r17-ring-rule-test, r17-first-run, r17-bug-report, r17-official-results. Build this first.
2. Round-16 screens with their accessibility pass (merge the new heads; r16-cand has the old ones):
   `polish/week-v30` 3653c4d2 · `polish/run-detail-v30` 6af5cffe · `polish/profile-v30` 57fcc4b5 · `polish/club-v30` 591796ce · `polish/inbox-v30` db666973 · `polish/mgmt-waiting-v30` eeab1d01 · `polish/mgmt-packs-v30` f11089c1 · `polish/mgmt-messages-v30` ac59e0cd (these 4 have 2 commits each: a11y + a merge-safe string fix).
3. Night branches, each off n0112-base, in this order (smallest blast radius first):
   `n0112-worst-case` c9177cab → `n0112-hebrew` 3e10002b → `n0112-app-review` 21b5cf64 → `n0112-e2e-perf` bf817eca → `n0112-push-links` c6095f7f → `n0112-offline-refresh` 088a3604 → `n0112-pwa-gaps` 8b660fd7.
   String catalog / en.json / FeatureFlags / FeatureKeyParityTests conflicts → keep both sides.

## Per item
| # | Item | Where | What changed |
|---|---|---|---|
| 1 | Contracts | #444 (CLEAN, green) | main merged in, count 33. Next after you merge: #445 → #447 → #327. |
| 2 | Strava | #421 (CLEAN, green) | main merged in; migration 386 still free. |
| 3 | data-sources contract | #455 (CLEAN, green) | `me.data-sources` contract + real-handler test (hasAny is derived on native, not a server field). |
| 4a | Account deletion | #454 + n0112-app-review | NEW self-delete route `POST /api/account/delete` (anonymise + revoke + delete auth users); native type-to-confirm screen. Flag `native_account_delete` — **must be ON for App Review**. |
| 4b | Update available | #454 + n0112-app-review | `/api/config` minAppVersion (existed) + `updateUrl`; native UpdateGate, never blocks offline. `-updateGateDemo`. |
| 4c | Crash reporting | n0112-app-review | `ios/docs/crash-reporting-proposal.md` (Organizer + MetricKit now; Sentry only if needed); MetricKit version-tag bug fixed; nothing sends (`/api/client-metrics` not on main). |
| 4d | e2e smoke | n0112-e2e-perf | `ios/scripts/e2e-smoke.sh [--live]` sign-in → feed → week. |
| 4e | Privacy strings | n0112-app-review | `InfoPlist.xcstrings` he + en for location (in use / always), camera, photos (add / picker). |
| 4f | REVIEW-NOTES | #454 | English reviewer sheet, permissions, background location, deletion path, 8.12 risk. |
| 5 | Offline | n0112-offline-refresh | One `OfflineBanner` ("אין חיבור · עודכן HH:mm"), `ActionQueue` (idempotent, retries), "לא נשלח, ננסה שוב". |
| 6 | Performance | n0112-e2e-perf | First-paint markers on all 12 screens + `ios/scripts/perf-first-paint.sh` (`ENFORCE=1` = 2 s target). Fixed by inspection: run detail chart rebuilt per render, ניהול home formatters, inbox formatters/calendars. **Measure on main.** |
| 7 | Refresh/paging | n0112-offline-refresh | `.clubRefreshable`, `PagingState`, `LoadMoreRow`, page sizes; feed's stuck spinner fixed. |
| 8 | Hebrew | n0112-hebrew | 180 strings (list in `ios/docs/hebrew-pass-01-12.md`) + `HebrewPilotScreensLintTests`. |
| 9 | Push | #453 + n0112-push-links | tap → run / comments / מחכה לך (join, pain); inbox dead rows fixed. Flag `native_push_links`. |
| 10 | Deep links | #453 + n0112-push-links | Real PWA shapes `/feed?item=`, `/feed?activity=`, `/dashboard/activities/<id>`, `/join/<token>`; AASA updated. |
| 11 | Worst case | n0112-worst-case | `-worstCase` turns on all 12 screens' worst fixtures; `WorstCaseShotsTests`. |
| 12 | PWA gaps | #456 + n0112-pwa-gaps | 9 gaps (1–6, 8–10), one commit + one flag each: week left, week ring marks, run records, profile attention, new app reports, close pain/feedback, week share, scheduled/results, profile record ranks. |
| + | A11y on 8 r16 screens | polish/*-v30 (above) | VoiceOver sentences, AX2 without cut-off, 44 pt; a test per fix. |

## Launch args to shoot
- Worst everything: `-feedDemo -worstCase -forceFlags all -b22Screen feed|week|runDetailV2|profile|clubTab|inbox|valencia3|settings`; staff: `+ -demoStaff -demoCoachShell -mgmtOpen inbox|packBoard|messages`.
- App Review: Settings → חשבון → מחיקת החשבון with `-flag.native_account_delete YES` (empty + armed) and flag off; `-updateGateDemo`.
- Offline: `-inboxCase …` / forced offline states, `-mgmtWaitingState offline`, `-mgmtPacksState offline`.
- PWA gaps: `-feedDemo` (+ `-demoStaff -demoCoachShell` for 5, 6, 8); worst: `-weekStandingWorst`, `-runRecordsWorst`, `-runRecordsPending`, `-profileAttention none|source|reauth|strava|phone|push|worst`, `-mgmtResultsCase worst|empty`.
- A11y: every screen at xxxLarge and AX2 with VoiceOver captions; run `A11y*R17Tests`.
- Scripts on main: `ios/scripts/e2e-smoke.sh`, `ENFORCE=1 ios/scripts/perf-first-paint.sh`.

## Server PRs (open, CI green, not merged)
#421 Strava · #444 contracts · #453 push/deep links (AASA) · #454 App Review (account delete route, config updateUrl, REVIEW-NOTES) · #455 data-sources contract · #456 PWA-gap contracts + 9 flags. Waiting for owner: #452, #285 (migrations).
All contract PRs edit `docs/contracts/ios-routes.json` + the count line → after each merge, merge main into the next one.

## Owner to-do
- App Review: turn ON `native_account_delete`; leave `NATIVE_MIN_APP_VERSION` unset during review; reviewer sign-in only works on dev (decide); review before 8.12.
- Associated Domains capability on App ID `V7D6R3AB64.app.madregot.ios`, `MADREGOT_ASSOCIATED_DOMAINS = YES`; bare `madregot.app` must serve the AASA without the 308 to www.
- Flags to turn on after merges: `native_push_links` (+ `mgmt_home_v3`, `native_mgmt_waiting` for staff flows), the 9 PWA-gap flags as you approve them.

## Open / not done
- Sign-out doesn't revoke the APNs device (shared phone keeps getting pushes) — needs `device.revoke` (#327).
- Garmin has no deregistration call (credential only erased on delete).
- `/push/health` only knows web-push receipts; native uses the phone's permission instead.
- "עוד 99+" spoken as drawn until `LoadMoreRow` gets a spoken label.
- Performance numbers must be measured on main.
