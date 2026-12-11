# Round 16 summary (30.11.2026) — the rest of the pilot screens, infra first

Second computer writes code; the main computer merges, builds iOS, shoots. Nothing here was merged by the second computer. Native code lives only in native-private (Ofergr15/MadregotConnect-native). None of it was compiled on the second computer (no iOS SDK): every changed `.swift` file passed `xcrun swiftc -parse` and a brace count; unit tests are written, not run; `extract-strings.py --check` is 100%.

## Base
The owner asked for `b30-cand`; it did not exist on native-private, so the round used **`r16-base` (a23b8736)** = `polish/feed-v27` + `polish/feed-today` 73a1db18 + `polish/valencia-mock` 810c42a1 + `polish/mgmt-home` e0ee1f5f + `r12-334-settings` 5e4e1afd (string catalog unioned, original format).

**`r16-cand` (8c99fd89)** = r16-base + all 8 screen branches below, merged in the build order. Only the string catalog / en.json and `FeatureKeyParityTests.pendingServer` / `FeatureFlags.swift` conflicted (all unioned); 82 changed Swift files parse. Build this one first; if it fails, build the screen branches one by one in the order below to find the culprit.

## Build order (each off r16-base)
| # | Screen | Branch | SHA | What changed | Infra |
|---|---|---|---|---|---|
| 1 | Week / plan | `polish/week-v30` | c8512292 | Ring rule on every day line and result card (quality/long only, main block); easy/progressive "בוצע ✓ · km · pace"; meetup from daySession/reminder-config/lineup (place no longer nil); r12-330 + 2 week bug branches brought in | complete (contracts #446) |
| 2 | Run detail | `polish/run-detail-v30` | 0f1dec88 | 3-column header (r12-331); reads `plannedType`; `RunDetailRing.display` everywhere; verdict card names its stretch | complete (contracts #446); details memory-only on purpose (GPS) |
| 3 | Profile | `polish/profile-v30` | 1d6cb348 | Week km from the Monday volume row (was max(row, heatmap) → could exceed the club board); GroupChip + photo in header; shoes row ink | complete once #447 merges |
| 4 | Club / records | `polish/club-v30` | ebc14f30 | Server podium (#240) with competition ranking ties, my row ink outline; flag `native_club_podium` | complete once #447 merges |
| 5 | Inbox | `polish/inbox-v30` | 2b907f48 | One InboxStore for bell + list (r12-322/329 brought in); day groups; mark-read/feel/RSVP optimistic + rollback; kudos behind `native_inbox_kudos` | complete once #445 merges; route has no cursor (newest 150, PWA same) |
| 6 | ניהול "מחכה לך" | `polish/mgmt-waiting-v30` | 2e8c9b9a | Full list oldest first (joins, open pain, feedback waiting, misses, next week's plan) with working actions; answered pain no longer listed; flag `native_mgmt_waiting` | complete once #445 merges |
| 7 | ניהול packs & runners | `polish/mgmt-packs-v30` | 24978cde | Pack cards (floor %, close only when ran==of), "שקטים 3+ ימים", runner → RunnerView; flag `native_mgmt_pack_board` | complete once #444 merges; no "message all quiet" (composer can't address that set), no watch chip (no device field) |
| 8 | ניהול messages & updates | `polish/mgmt-messages-v30` | ab939ec6 | Updates stream, pinned now (club updates + feed posts) with pin/unpin, compose; flag `native_mgmt_messages` | complete once #444 merges; feed posts can only be unpinned here (no route lists unpinned club posts) |

## Server PRs (public repo, open, not merged; CI green)
- #443 — `classifyWorkout`: date-named tempo sessions typed tempo, not easy (ring rule depends on it).
- #444 — flags `native_mgmt_pack_board`, `native_mgmt_messages` + contracts (roster, club-updates, feed pinned/pin).
- #445 — flags `native_inbox_kudos`, `native_mgmt_waiting` + contracts (notifications/seen, workout-feedback, attendance, kudos, roster, registrations, groups, pain-reports, plan-builder).
- #446 — contracts for week + run detail (20 → 27 routes). After #327 and the round-16 contract PRs merge, copy `ios-routes.json` over `ios-routes.baseline.json`.
- #447 — records competition ranking (1,1,3; also changes the PWA records page), flag `native_club_podium`, contracts for 12 profile/club routes.
- Conflicts: #327, #444, #445, #446, #447 all edit `docs/contracts/ios-routes.json` and the route-count line — each later one needs main merged in (take both sides, add counts).
- After the flag PRs merge, remove the new keys from `FeatureKeyParityTests.pendingServer` on native.

## Launch arguments to shoot
| Screen | Args |
|---|---|
| Week | `-feedDemo -weekMoment meetup`, `afterEasy`, `worst`, `afterRun`, `morning`, `rest`, `rsvpSquad2` |
| Run detail (V2, `run_detail_v2` on) | `-feedDemo -RunDetailKind dateTempo`, `easy`, `worst` |
| Profile | `-feedDemo -profileWorst`; `-feedDemo -profileWorst -profileScreen shoes` |
| Club / records | `-feedDemo` (flag on in demo); `-feedDemo -clubWorst` |
| Inbox | `-feedDemo` (runner and `-demoStaff`); `-inboxCase worst|empty`; `-inboxState loading|failed|offline` |
| מחכה לך | `-feedDemo -demoStaff -demoCoachShell` → ניהול → "עוד N"; `-mgmtWaitingCase worst|empty`; `-mgmtWaitingState loading|failed|offline` |
| Packs & runners | `-feedDemo -demoStaff -demoCoachShell` → ניהול › אנשים › "דבוקות ורצים"; `-mgmtPacksCase worst|empty`; `-mgmtPacksState …`; `-mgmtV3 packBoard|packBoardWorst|packBoardEmpty` |
| Messages & updates | same staff args → ניהול › אימונים ומועדון; `-mgmtMessagesCase worst|empty`; `-mgmtMessagesState …`; `-mgmtV3 messages|messagesWorst|messagesEmpty` |

## PWA items still not on native (listed in each commit body)
- Week: "מה נשאר השבוע", 10-week average, share week, "N מתוך M ימים", "היום עוד פתוח", per-run "תכנון מול ביצוע" link.
- Run detail: RunFeedback, RunRecords on the run, ActivitySyncEditor.
- Profile: followers/following, edit-profile button, needs-attention block, setup progress, goal-race banner, academy band.
- Inbox: prefs shortcut, row avatars, folded runs, closed-polls archive.
- מחכה לך: new app reports, unfinished profiles, money to collect (no native client for /api/admin/overview / finance).
- Packs: pack run count, pack feed link, leaderboard. Messages: scheduled content, published results, copy link.

## Known build risks
- String catalog: running `extract-strings.py` rewrites `Localizable.xcstrings` into canonical order (~950-line reorder, no translation changes). The week branch did; others appended. Harmless, but merges touch it.
- `MyWeek` (Core) now calls `FeedToday.ranKmText` / `paceText` (Features/Feed).
- Not brought in: `r12-321-weekkm` (touches Profile/History/Club).
