# Day 01.12 summary — second computer

Nothing merged by the second computer. Native = native-private only. **Nothing type-checked here** — this Mac has only Command Line Tools (no Xcode, no iOS SDK), so `-emit-module` is impossible; every changed .swift passed brace count + `swiftc -parse`, tests are written but not run, `extract-strings --check` 100%. The Swift 6 type-check must run on main.

## Build order (native)
1. **`n0112-base` dd0a9a8f** — compile fix (ClubPodium view → `ClubPodiumView`, `InboxFixtures.worst` @MainActor; aa7cf488) + the 13 b30 design defects merged in. Also on **`r16-cand` b3ce88ac** (compile fix only).
   Design-defect heads: `polish/feed-today` 22bb1110 · `polish/valencia-mock` c6a1b63a · `polish/mgmt-home` 8b0220ec · `r12-334-settings` 551786af.
2. Round-16 a11y heads + night branches (see docs/night-01-12-summary.md), then the day branches, each off n0112-base unless noted:
   | Branch | SHA | Base | Item |
   |---|---|---|---|
   | `d0112-device-revoke` | cf542b2b | n0112-base | 2 |
   | `d0112-week-records` | 68a09035 | polish/week-v30 | 4, 7 |
   | `d0112-mask-quiet` | ab76c710 | n0112-base (aa7cf488) | 5, 6 |
   | `d0112-valencia-live` | dc2687da | n0112-base (aa7cf488) | 8 |
   | `d0112-colors-voiceover` | ac0e52a2 | n0112-base (6a9d4e74) | 9, 10 |
   | `d0112-smoke` | b7ee8b9e | n0112-e2e-perf + n0112-base | 11 |
   | `d0112-pwa-gaps-2` | b91ce079 | n0112-pwa-gaps + n0112-base | 12 + feed re-renders |
   | `d0112-notif-share` | d000336e | n0112-base + n0112-push-links | 14 |
   Expected conflicts: string catalog / en.json (append-only → keep both), FeatureFlags + FeatureKeyParityTests (keep both), ring/chart label lines between d0112-colors-voiceover and polish/week-v30, run-detail-v30, mgmt-packs-v30 (take their wording, keep the descriptors), ValenciaV3 note line vs Valencia design fixes.

## Per item
| # | What changed | Where |
|---|---|---|
| 0 | Build fix + 13 b30 design defects, one commit + one test each | n0112-base dd0a9a8f (heads above) |
| 1 | #455 main merged in, green → **merge it**; then #456 → #445 → #447 → #327 one at a time | #455 |
| 2 | Sign-out revokes this phone's push device (background, 5 s timeout, retried next launch); `device.revoke` contract moved out of #327 | #458 + d0112-device-revoke |
| 3 | Account deletion also clears Garmin token, closes pending Garmin plan pushes, sync skips deleted members; audit row in `account_deletion_requests` (no migration) | #462 (on #454 — retarget after #454) |
| 4 | Week: activity week (Mon) next to plan week (Sun) via the PWA rule; fixed missing Sunday in "שבוע השעון" and rides/walks counted as runs | d0112-week-records |
| 5 | Hidden pace → ring, bands and pace rows gone in run detail; server stops leaking bands / repTarget; `paceHidden` flag | #459 + d0112-mask-quiet |
| 6 | "שקטים 3+ ימים" from `GET /api/coach/quiet` (staff), native reads it (cached offline) | #459 + d0112-mask-quiet |
| 7 | Records: one function `recordBests` for profile, teammate, club table, run chips; tie → earlier run; stating a time marks the table stale | #460 |
| 8 | Valencia live every 30 s, no flicker, keeps the board on a drop, official times override at once; scripted fixture + UI e2e | d0112-valencia-live |
| 9 | ~690 hard-coded white/black → Theme tokens (onInk, card, scrim, inkBlack); lint + `ios/docs/hardcoded-colors-01-12.md` | d0112-colors-voiceover |
| 10 | Spoken label + audio-graph descriptor on every ring and chart of the 12 screens; tests + lint | d0112-colors-voiceover |
| 11 | Smoke: + Valencia, ניהול home, settings; `e2e-smoke.sh --all` saves all shots + index.md in one folder | d0112-smoke |
| 12 | 10 more PWA gaps (11–20), one flag each; feed re-render fix (Equatable rows, map key memo) + DEBUG RenderProbe | #464 + d0112-pwa-gaps-2 |
| 14 | Infra only, all off: one `sendNotification` (prefs, quiet hours, dedup, routing), preference groups, unread = one source; workout sharing (table, routes, flags); docs/notifications-sharing.md | #461, #463 (on #461) + d0112-notif-share |

## Launch args to shoot
- Design defects: `-feedDemo` (feed pinned card, היום), `-feedDemo -b22Screen valencia3 -valLive before|during|after`, `-feedDemo -demoStaff -demoCoachShell -flag.mgmt_home_v3 YES` (+ `-mgmtHomeCase worst|empty`), Profile → Settings (title, version, long name with `-settingsWorst`).
- Pace mask: `-RunDetailViewer teammate`. Quiet list: staff args → ניהול › דבוקות ורצים (`-mgmtPacksQuiet loading|unavailable`).
- Valencia live: `-feedDemo -forceFlags all -b22Screen valencia3 -valLiveScript`.
- Week: `-feedDemo` (dated "שבוע השעון" footer).
- VoiceOver: feed, week, run detail (ניתוח), profile, records, Valencia — listen to rings/charts.
- PWA gaps 11–20: `-mgmtWaitingCase worst`, `-weekStandingWorst`, `-runLinkedDemo cool|warm`, `-runRepsTargetDemo YES`, `-inboxCase folds`, `-profileSetupDemo done`, `-mgmtV3 packBoard|packBoardWorst`; real builds `-flag.<key> YES`.
- Feed renders: `-renderProbe` (logs RENDER FeedCard#id=n).
- Smoke: `ios/scripts/e2e-smoke.sh --all [--live]`.

## Server PRs (open, CI green, CLEAN)
#455 (merge next) · #458 device.revoke contract · #459 pace mask + quiet route (new staff route — exposure in body) · #460 records one source · #461 notifications core (migration 400 file) · #463 workout shares (migration 401 file; base #461) · #462 delete + Garmin (base #454) · #464 PWA gaps 11–20 flags + contracts.
All contract PRs touch the count line in `iosRouteContracts.test.ts` → merge main into the next after each merge.

## Owner decisions open
- Valencia: pinned post + LiveTrack moved below the tabs to keep the tabs above the fold (estimate ~705 pt of 769 on iPhone 15/16 — check on device).
- Settings version will read "גרסה 0.1.0 (23)" until MARKETING_VERSION/build are bumped.
- Quiet list counts strength sessions as activity (matches roster) — one line to change.
- Week: keep native's "move a misplaced run to the session it fits" (PWA doesn't)?
- Podium drops implausible hand-entered times; profile and table keep them — one rule?
- Valencia live at 30 s may still hit the server's 2-min viewer cache (server follow-up).
- 14 direct push senders still to move onto `sendNotification` (guarded, can only shrink).
