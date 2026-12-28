# `/api/pack-page` — one pack's page (Sub 3 · דבוקה 4)

**מה המשתמש רואה:** עמוד פשוט לדבוקה אחת — השם, המאמן, האימונים של השבוע, והחברים עם השיא של כל אחד.

Roi 12.12, item 17. Server: `src/app/api/pack-page/route.ts`, rules `src/lib/packs/pack-page.ts`.
No migration: it reads `groups`, `coaches`, `weekly_plans`, `day_sessions`, the active roster and
the club records snapshot (`app_settings`).

- **Flag:** `native_pack_page` (default **off**), resolved for the caller's athlete row (a staff
  caller with no athlete row reads the club scope). Off → `404 { code: "feature_off" }`.
- **Who:** any verified club member (Bearer). No session → 401. Not a public read.

## GET `/api/pack-page?slug=sub3`

`slug` = the pack's `groups.id`, or its name lowercased with only letters and digits kept
(`"SUB 3"` → `sub3`, `"SUB 2:30"` → `sub230`). Two packs that slug the same → `not_found` (use the id).

```json
{
  "pack": { "slug": "sub3", "name": "SUB 3", "subtitle": null },
  "coach": { "name": "דן", "avatarUrl": null },
  "weekState": "known",
  "week": {
    "weekStart": "2026-12-13",
    "days": [
      { "date": "2026-12-13", "title": "12 ק״מ קל" },
      { "date": "2026-12-14", "title": null },
      { "date": "2026-12-15", "title": "3×3 ק״מ בקצב מרתון" },
      { "date": "2026-12-16", "title": "10 ק״מ קל" },
      { "date": "2026-12-17", "title": null },
      { "date": "2026-12-18", "title": "ארוך 30 ק״מ" },
      { "date": "2026-12-19", "title": "8 ק״מ שחרור" }
    ]
  },
  "members": [
    { "athleteId": "uuid", "name": "יואב שחר", "avatarUrl": null, "pb": { "distance": "fm", "label": "מרתון · ולנסיה 2026", "time": "2:57:12" } },
    { "athleteId": "uuid", "name": "גיא לנדאו", "avatarUrl": null, "pb": null }
  ]
}
```

| field | source / rule |
|---|---|
| `pack.name` | `groups.name` as stored. `subtitle` is always `null` today (no column; the app hides it). |
| `coach` | the club's coach row (`coaches.name` for `COACH_ID`); `avatarUrl` null. `null` when there is no name. |
| `week` | this **plan week** (Sunday, `planWeekStartOf(israelToday())`), always 7 days. A published one-day session (`day_sessions`) wins its date; otherwise **this pack's** workout for that day in the club group plan (`workoutName` or `name`). No session = `title: null` (the app says "מנוחה"). Which of the week's three lists is this pack's: by the packs' marathon goals, as on the watch (`lib/groups/pack-lane.ts`). **`week: null`** comes with `weekState`: `"none"` = nothing is published this week; `"unknown"` = nobody can say which week is this pack's, so never write "no plan". The app leaves the card out. Never another pack's week. A plan or one-day session that could not be read is a 500, never `null` and never empty days. |
| `members` | active members of the pack from the boards' roster (`readRoster`: no test accounts, no unapproved runners), sorted by name (he). |
| `pb` | from the club records snapshot's per-athlete breaks: the best time at the **longest** distance the member has (מרתון > חצי מרתון > 10 ק״מ > 5 ק״מ). `distance` = `"fm"` | `"hm"` | `"10k"` | `"5k"`, the key the app reads. `label` = distance, plus ` · <run name>` when the run has one (≤ 60 chars). `time` = `h:mm:ss`, or `m:ss` under an hour. **`null`** when the member opts out of the boards or hides pace (same rule as the record tables), or has no record. |

With the switch `only_me_everywhere` on (default off): a runner's `pb` leaves out runs they marked "רק אני", for everybody but
themselves and staff. When those marks could not be read the answer also has `"missing": ["marks"]`: other members' `pb` is
`null` because it was not read, not because there is no record.

Never pace zones, HR, verdicts or pain.

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 400 | `bad_request` | `slug` missing or longer than 100 |
| 404 | `feature_off` | flag off for the caller |
| 404 | `not_found` | no pack with that slug (or two packs share it) |
| 500 | `internal` | anything else (fixed message; the detail is logged) |

## Native neighbour

`ios/Madregot/Features/PackPage/PackPageModel.swift` (+ `PackPageDemo.swift`) on native-private
`r-sub3-page` (973b1ada7). The app treats any 404 as "not available yet".
