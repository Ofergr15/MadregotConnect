# GET /api/workouts/library — the workout library

Roi 12.12 (T122, PR #528). Server: `src/app/api/workouts/library/route.ts`, logic
`src/lib/workouts/library.ts`, table `workout_library` (migration 406, applied in prod).
Every workout saved into a weekly plan is kept once per pack; this lists them. So are the one-day
session (`PUT /api/day-session`, once it is published) and the personal race workout (`POST /api/staff/personal-workout`).
The save runs after the reply and never fails it. It happens when the switch is on for the club or
for the person who saves.

**מה המשתמש רואה:** המאמן פותח "ספריית אימונים", מסנן לפי סוג / מרחק / דבוקה, ובוחר אימון קיים במקום לכתוב מחדש.

- **Flag:** `workout_library` (default **off**): on for the club, **or** on for the caller. Neither → `404 { code: "not_found" }`.
- **Who:** staff only (`requireStaffCaller`), also with the switch on. Bearer required.
- **Native neighbour:** `Features/PlanBuilder/PlanBuilderFlow.swift` (a "מהספרייה" source when
  adding a day) and `Features/Coach/CoachTools.swift` (entry). The push of a picked item goes
  through `POST /api/coach/packs/overview` — see `coach-packs-overview.md`.

## Request

`GET /api/workouts/library?type=intervals&minKm=8&maxKm=14&group=2&limit=50` — all optional.

| param | values |
|---|---|
| `type` | `long_run`, `intervals`, `tempo`, `fartlek`, `progressive`, `easy` |
| `minKm`, `maxKm` | non-negative numbers, inclusive, `minKm ≤ maxKm` |
| `group` | `1`, `2`, `3` — that pack's workouts plus the club-wide ones (no pack, `group: null`, from a single-pack week) |
| `limit` | 1–200, default 50 |

## Response 200

```json
{
  "available": true,
  "more": false,
  "items": [
    {
      "id": "c0ffee00-0000-4a00-9000-000000000010",
      "name": "8 × 1000",
      "type": "intervals",
      "distanceKm": 12.4,
      "durationSec": 3900,
      "group": 2,
      "workout": {
        "dayOfWeek": 2,
        "name": "אינטרוולים",
        "workoutName": "8 × 1000",
        "description": "התאוששות בהליכה, לשמור על קצב אחיד",
        "steps": [
          { "order": 0, "type": "warmup", "durationType": "distance", "durationValue": 2000, "targetType": "no_target" },
          { "order": 1, "type": "interval", "durationType": "distance", "durationValue": 1000, "repeatCount": 8,
            "targetType": "pace", "targetPaceMinPerKm": 220, "targetPaceMaxPerKm": 225 },
          { "order": 2, "type": "cooldown", "durationType": "distance", "durationValue": 2000, "targetType": "no_target" }
        ]
      },
      "sourcePlanId": "9a8b7c6d-0000-4a00-9000-000000000011",
      "firstSeenAt": "2026-11-03T06:10:00Z",
      "lastSeenAt": "2026-12-08T06:10:00Z"
    }
  ]
}
```

- Newest-seen first. `workout` is the stored `ParsedWorkout` (same shape the plan builder edits);
  `distanceKm` / `durationSec` are estimates and may be `null`.
- **A workout written for one trainee** is kept as its structure only: `group: null`, `sourcePlanId: null`,
  no `description`, no step `notes`, no paces or heart rate (`targetType: "no_target"`), and a `name`
  made from the structure ("5 × 1 ק״מ"). `targetZone` may be there. A workout that cannot be told from
  its structure (work written only in words) is not kept. When a club workout with the same structure
  is in the answer, the trainee's row is left out, so a page may hold fewer than `limit` items.
- `more` (boolean): `true` when the database gave as many rows as `limit`, counted **before** a trainee's row
  is left out, so there may be older workouts. Use it instead of counting `items`. Older servers do not
  send it, and it is absent when `available` is `false`.
- `{ "available": false, "items": [] }` = the table is missing — show the empty state, not an error.

## Screen states

| state | show |
|---|---|
| loading | list skeleton (5 rows) under the filter chips; chips stay tappable |
| empty (no items, no filters) | "הספרייה תתמלא מעצמה מהתוכניות שתפרסם" |
| empty (with filters) | "אין אימונים שמתאימים לסינון" + "נקה סינון" |
| `available: false` | same as empty, no filters |
| error | "לא הצלחנו לטעון את הספרייה" + retry |
| 404 | hide the entry (flag off) |

## Errors

| status | `code` | when |
|---|---|---|
| 401 / 403 | — / `forbidden` | no session / not staff |
| 400 | `bad_request` | bad `type` / `minKm` / `maxKm` / `group` / `limit` (`error` names it) |
| 404 | `not_found` | the switch is off for the club and for the caller |
| 500 | `internal` | anything else |
