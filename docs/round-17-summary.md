# Round 17 (01.12 night) summary — second computer

Nothing merged by the second computer. Native = native-private only. **No type-check here** (no Xcode/iOS SDK): brace count + `swiftc -parse` on every changed file; tests written, not run; strings 100%. The Swift 6 build + tests run on main.

## First: compile + defects from main (item 13 / URGENT)
**`n0112-base` → ce2d927c** (contains everything below; build this first)
- Tests compile: `OfficialResultsTests.outcomeJSON`, `DataSourcesConnectTests.status`, `DataSourcesPrimaryTests.status` → computed `static var` (824a1fe7). `FeatureFlagsTests.keysMatchTheServer` no longer a stale hand-kept list (ce2d927c).
- `-demoStaff -demoCoachShell -mgmtOpen waiting|inbox|packs|packBoard|messages` opens ניהול on that screen with no account (3670992c, unit + UI test). **When merging n0112-e2e-perf / n0112-worst-case, drop their own `-mgmtOpen` push in MgmtV3Live.load.**
- Management home: "מהישן לחדש" is a real sort Menu; exact count (201), once (5c2017ae).
- Settings: MARKETING_VERSION 2.41.504 (production APP_VERSION), build 29 (0f339a7a); "חזרה" in ink (1ae34c8a).
- Week avatar stack (39942d73) · Run detail HR unit / stray 100 / lone chevron (488f7618) · Profile RTL chevron + app-style record tiles + tinted-fill lint (91cef7ba) · Club podium "1" in ink (51c87a0a) · Valencia finisher bar full + duplicate "תוצאות" removed (f459bf16).
- Check on device: the stray 100, the lone chevron, the 0% dot (picked from code — no screenshots).

**dd0a9a8f merged into the d0112 branches (conflicts by hand):** `d0112-week-records` e8402f40 · `d0112-valencia-live` ef5685c1 · `d0112-colors-voiceover` 4487bffa · `d0112-smoke` 7a122474 · `d0112-pwa-gaps-2` 55d3c62e (+ the 3 compile errors fixed). Merge ce2d927c on top (clean).

## Per item
| # | Where | What changed |
|---|---|---|
| 0 | #456 187f7563, #445 ecc01225, #447 dc4ee553, #327 27188570 | All main-in and green; only the count line conflicts after each merge. #456 now ships its called-routes fragment. |
| 1 | #471 (on #461) | The last 14 senders (22 sites) through `sendNotification` behind `notif_unified_senders` (off = old path); per-sender equivalence tests; guard list empty. |
| 2 | #459 52be8a49 | Quiet list counts runs only. |
| 3 | #467 | Live route `no-store` during the race window (+30 min), else max-age=30; viewer copy 30 s; DB builds unchanged. |
| 4 | #469 (depends on #460) | One plausible-time rule (WR floor, 1.1 m/s ceiling) for entry form, profile, club table, podium, 2000 m. **Check the WR floors.** |
| 5 | `r17n-native-small` 12e1e830 | Misplaced-run behaviour pinned by tests; `ios/docs/week-rules.md`. |
| 6 | `r17n-native-small` 04e98c42 | `ios/scripts/bump-build.sh` (build 20 = 22.11, .1/.2 same day, `--dry-run`). |
| 7 | n0112-base 3670992c | see above. |
| 8 | #468 + `r17n-gate-crash-apple` ade8bbe8 | Min/soft version in `app_settings.native_min_version` (admin route), blocking screen + soft banner behind `native_update_gate`. Conflicts with #454 (`config.get`, async GET). |
| 9 | #470 + same branch | `POST /api/client-diagnostics` (migration 402 file), staff-only read, flag `native_crash_reports`; MetricKit diagnostics go there. |
| 10 | #472 + same branch | `native_apple_signin` flag (native gate) next to the existing `apple_signin` route flag (#433); r13-apple-signin ported. Security notes in the PR. |
| 11 | #466 | docs/app-review.md (prod demo account procedure, review notes, privacy answers, permission strings). Blockers: no prod reviewer sign-in path; migration 201 maybe not on prod; camera string incomplete. |
| 12 | `r17n-native-small` b33cca3b | 60+ char names on the 3 ניהול screens; buttons never squeezed; "תמונה אחת". |

## Launch args
- ניהול screens: `-demoStaff -demoCoachShell -mgmtOpen waiting|packs|messages` (+ `-mgmtWaitingCase|-mgmtPacksCase|-mgmtMessagesCase worst|empty`).
- Update gate: `-updateGateDemo`, `-updateGateSoftDemo`.
- Everything from round 16 / night / day: docs/round-16-summary.md, docs/night-01-12-summary.md, docs/day-01-12-summary.md.

## Open for the owner
- Version 2.41.504 vs 2.7.5 (tags) — one line.
- WR floors in #469; records table rank 1 still gold.
- App Review: prod reviewer sign-in path, migration 201/193 on prod, camera permission text, review before 8.12.
- Diagnostics rows not yet purged on account deletion (one line after #454).
