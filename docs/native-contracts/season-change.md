# `/api/season/next` + `/api/admin/season/next` — season change

**What the user sees:** the runner gets "Season 2027 starts on 4.1 · continuing in pack 2?" on השבוע, answers continue / want to move, and sees the season that ends in numbers. The manager sees "18 of 25 confirmed", the checklist, and "open the season".

Set 12.12 B item 5. Server: `src/app/api/season/next/route.ts`, `…/answer/route.ts`,
`src/app/api/admin/season/next/route.ts`, `…/open/route.ts`, rules `src/lib/season/change.ts`,
tables `seasons` + `season_answers` (migration **413**, run after merge).

- **Flag:** `native_season_change` (per athlete, default **off**). Off → `404 { code: "feature_off" }` on every route.
- **Who:** member routes need a session (identity from the JWT only; the body carries only `answer`).
  Admin routes are staff (`requireStaffCaller`): a runner gets 403 `staff_required`.
- **Never** changes a pack: "move" is a request the staff handle in מעברי דבוקות. Opening a season only
  changes `seasons.status`; runs, records and plans are untouched.

## The season (`SCSeason`)

| field | type | notes |
|---|---|---|
| `id` | uuid | |
| `name` | string | "עונת 2027" |
| `startDate` | `YYYY-MM-DD` | |
| `endDate` | `YYYY-MM-DD` \| null | |
| `weeks` | int \| null | `round((endDate − startDate) / 7)`; null without an end |
| `openedAt` | ISO time \| null | set once open; then the runner card is gone |

"Next" = the draft season; with no draft, the season that is open (so the manager sees it opened).

## GET `/api/season/next` (member)

```json
{ "season": { "id": "s27", "name": "עונת 2027", "startDate": "2027-01-04", "endDate": "2027-06-28", "weeks": 25, "openedAt": null },
  "me": { "pack": { "id": "g2", "name": "SUB 2:35", "groupIndex": 2 }, "answer": null },
  "ending": { "name": "2026", "km": 1840.4, "runs": 164, "prs": 3 } }
```

- `me.pack` = `athletes.group_id → groups`; `groupIndex` 1–3 from `resolveGroup`, null for a pack outside the three. `null` without a pack.
- `me.answer` = `"continue" | "move" | null`.
- `ending` = the caller's own numbers in the season that ends: the open season (or the latest archived one), from its start to
  the day before the new one, never past today. With no season on record: the calendar year before the one the new season
  starts in (`name` "2026"). `km` = runs only (strength excluded), one decimal; `runs` = run count; `prs` = the caller's
  record breaks in that window (the club records snapshot). When the snapshot was not read, `prs` is `null` and the answer also
  has `"missing": ["records"]` (absent when all was read): show no number, never 0. `ending` is `null` for a staff caller with no athlete row.
- No season: `{ "season": null, "me": { "pack": …, "answer": null }, "ending": null }`, which is also the answer before migration 413.

## POST `/api/season/next/answer` (member)

Body `{ "answer": "continue" | "move" }` → **200** `{ "me": { "pack": {…}, "answer": "move" } }`. Re-answering overwrites.

## GET `/api/admin/season/next` (staff)

```json
{ "season": { …SCSeason… },
  "checklist": { "planWeeks": 2, "planBy": "דן", "archiveOnOpen": true },
  "runners": [ { "athleteId": "uuid", "name": "נועה ל.", "pack": "SUB 2:35", "answer": "continue" } ] }
```

- `checklist.planWeeks` 0–2 = how many of the season's first two plan weeks (Sunday) have a published group plan;
  `planBy` = the coach's name on the newest of them (null if none).
- `runners` = every active member with a pack, test accounts excluded, by name; `answer` null = not answered.
- 404 `not_found` when no season is prepared (and before migration 413).

## PUT `/api/admin/season/next` (staff)

Body `{ "name": "עונת 2027", "startDate": "2027-01-04", "endDate": "2027-06-28" }` (`endDate` optional) creates the draft
(**201**) or edits it (**200**) → `{ "season": {…} }`. Not called by the app yet; the staff's way to prepare a season.

## POST `/api/admin/season/next/open` (staff)

No body → **200** `{ "season": { …, "openedAt": "2026-12-20T…" } }`. Archives the open season, then opens the draft.
Same rule as the app's `SCRules.mayOpen`: every runner answered, or today ≥ `startDate`, else 409 `not_ready` (`notAnswered` count).

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 403 | `staff_required` | a non-staff caller on an admin route |
| 404 | `feature_off` | flag off |
| 404 | `not_found` | no season to answer / show / open |
| 400 | `bad_request` | `answer` not `continue`/`move`; bad PUT body |
| 409 | `closed` / `no_pack` / `not_ready` | answering an opened season / answering without a pack / opening too early |
| 503 | `unavailable` | a write before migration 413 |
| 500 | `internal` | anything else (fixed text; detail in the log) |

## Native neighbour

`Features/SeasonChange/SeasonChangeModel.swift` (`SCParse`, `HTTPSeasonChangeClient`) + `SeasonChangeViews.swift` on `r-season`.
