# GET /api/workouts/library — the workout library

Roi 12.12 (T122, PR #528). Server: `src/app/api/workouts/library/route.ts`, logic
`src/lib/workouts/library.ts`, table `workout_library` (migration 406, applied in prod).
Every workout saved into a weekly plan is kept once per pack; this lists them.

**מה המשתמש רואה:** המאמן פותח "ספריית אימונים", מסנן לפי סוג / מרחק / דבוקה, ובוחר אימון קיים במקום לכתוב מחדש.

- **Flag:** `workout_library` (club scope, default **off**). Off → `404 { code: "not_found" }`.
- **Who:** staff only (`requireStaff`). Bearer required.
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
| 404 | `not_found` | flag off |
| 500 | `internal` | anything else |
