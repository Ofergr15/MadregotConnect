# Round 7 — summary (tasks 176–205)

Two agents ran the round in parallel: one did 176–196, the other 197–205. Every PR below is open
and unmerged, branched from `origin/main`. Nothing was pushed to `main`/`production`, no migration
was run, no email or push was sent, `ios/` was not touched (`native-ios` was only read), and PR #245
was left alone.

## PRs (`gh pr list`, every `claude/r7-*` branch at the time of writing)

| Task | PR | One line |
|---|---|---|
| 176 | #276 | Race-live load guard: per-runner/per-viewer limits, cached snapshot under load |
| 177 | #281 | `docs/race-day-runbook.md`: T-24h/T-1h/start/finish checks, health API, rollback |
| 178 | #288 | Live share expiry: no position after stop-sharing or finish + 2 h |
| 179 | #291 | Post-race results data: reconciled finish times, Garmin wins |
| 180 | #275 | Group chat read receipts + per-member unread, migration 345 |
| 181 | #280 | Chat 15-min edit/delete window, staff delete, audit row, migration 346 |
| 182 | #285 | Chat photo messages: private bucket, 3 sizes, 5-min signed links, migration 347 |
| 183 | #289 | Gallery albums per club week / event, paged, signed thumbnails |
| 184 | #293 | Weekly summary: group comparison + 4-week trend on the activity week |
| 185 | #297 | Moderation: staff queue, dismiss/resolve/hide, audit trail, migration 348 |
| 186 | #278 | Join-request decision: reason, pace-based group suggestion, audit, migration 350 |
| 187 | #283 | Pain reports: staff follow-up status + private notes, migration 351 |
| 188 | #287 | Who-hasn't-paid list + CSV export, manager-only |
| 191 | #279 | Garmin credential health for staff, reconnect prompt |
| 192 | #284 | Strava webhook verification + cross-instance dedupe |
| 193 | #274 | Cron overlap lock |
| 194 | #290 | Five more reads paged past the 1000-row cap |
| 195 | #294 | Activity dates through the utils helpers + ratchet |
| 196 | #296 | Push dry-run transport + per-device delivery log |
| 197 | #277 | JSON Schemas for the 20 routes the iOS app calls + a breaking-change gate; 13 validated against real handlers |
| 198 | #282 | Snapshot of the four verdict engines on 10 anonymised real-shape runs |
| 199 | #286 | ICU parse / argument-kind / rich-tag parity for he+en; fixed en `practice.editVideosHint` (unclosed `<ID>` tag rendered the key path) |
| 200 | #298 | Removed 4 unreferenced components (AcademyStats, MomentumCard, StatTiles, SplitsTable) |
| 202 | #292 | Stable `code` on every shared error path (authError, self-or-staff gates, internalErrorBody) + catalogue `docs/api-errors.md` + client `errorCodeOf()` + ratchet |
| 203 | #295 | `docs/release-checklist-web.md`: migrations, flags, What's New approval, verify, rollback |
| 204 | #299 | Dev-seed builder: a marathon in progress with every runner state (replay, push off) |
| 205 | this PR | This summary + bug hunt (below) |

## Skipped or partial, and what covers them

| Task | Status | Covered by / why |
|---|---|---|
| 189 | #301 | member self check-in + staff day view, migration 352 |
| 190 | #302 | private coach notes per athlete (staff only, never in member responses), migration 353 |
| 201 | **skipped** | already done on main by #172 (merged). `npm run lint` reports **0 warnings** on main |
| 199 | partial by design | key and placeholder-name parity already on main (`messagesLocaleParity`); #286 adds what was missing |
| 200 | partial | lib exports → #188, components → #190 (both open); #298 removes the 4 neither had. Routes: 82 have no web caller, but they are native/cron/webhook surfaces, so none are provably unused |
| 202 | partial | the ~2,158 inline route literals stay as they are (a codemod would collide with #231 and most open PRs). A ratchet stops the count growing |
| 204 | partial | race-live: builder done, wiring waits for #233/#263 (`scripts/seed-dev.mts` lives there). Access groups: skipped, the tables come from unmerged #245 |

## Bug hunt (src/lib, with tests)

1. **`formatTime` dropped the rounding carry.** `lib/academy/benchmark.ts` rounded only the fraction, so 59.996 s printed `0:59` and 359.999 printed `5:59`. It now rounds to the centisecond first.
2. **`parseTime` read prefixes.** `"5x:30"` was 330 s, `"-0:30"` was 30, `"5:75"` was 6:15, and `"5:46,96"` silently lost its fraction. Now each part must be whole digits, minutes/seconds below the leading unit must be under 60, and a decimal comma is accepted.
3. **A scheduled notification's time showed in the viewer's zone.** `describeNotificationRow` (`lib/notifications/scheduling.ts`) used `toLocaleString` with no zone, though the module models Israel wall time, so staff abroad (Valencia) saw times an hour off. It is now pinned to `Asia/Jerusalem`.

Checked and left alone (already fixed in an open PR): `challenges/engine.ts` UTC "today" (#238), `academy/plan-inputs` UTC "today" (#226).

## Owner questions (details + safe defaults in each PR and in `docs/night-questions.md`)

- #277: should a new enum value count as breaking for iOS? Shipped: yes.
- #286: `nav.social` reads "Social" in Hebrew. Shipped: unchanged.
- #298: delete `Last7DaysCard`/`WeekStartSetting` and their source-pin tests? Shipped: kept.
- #292: convert the inline error literals with one codemod after #231, or route by route? Shipped: route by route plus the ratchet.
- #295: rollback is two manual steps or a workflow input? Shipped: two manual steps, documented.
- #299: wire the race-live scenario into `seed-dev.mts` after #233/#263? Shipped: builder only.

Migrations: tasks 197–205 used none of 360–364.
