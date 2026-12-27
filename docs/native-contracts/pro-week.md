# `/api/pro/week` — the "מקצועי" tab's coach sections

**מה המשתמש רואה:** בטאב "מקצועי" — דגשי השבוע של המאמן, אימוני הכוח (עם "בוצע" לפי האימונים של הרץ עצמו) והמלצת התזונה.

Roi 12.12, item 4. Server: `src/app/api/pro/week/route.ts` (read), `src/app/api/admin/pro/week/route.ts`
(write), rules `src/lib/pro/week.ts`, table `pro_weeks` (migration **410**, **not applied** — run after merge).

- **Flag:** `native_pro_tab` (per athlete, default **off**). Off → `404 { code: "feature_off" }` — the app keeps השבוע.
- **Who:** GET — any verified member (Bearer). PUT — staff only (`requireStaffCaller`). No public read.
- **Week:** a plan week, Sunday–Saturday (`weekStart` is always a Sunday).

## GET `/api/pro/week[?weekStart=YYYY-MM-DD]`

`weekStart` optional (must be a Sunday; default = this plan week in Israel). Every section is optional:
absent = nothing for that section this week.

```json
{
  "weekStart": "2026-12-13",
  "weekEnd": "2026-12-19",
  "author": { "name": "דן" },
  "focus": {
    "why": "שבוע בנייה לקראת ולנסיה…",
    "items": [{ "date": "2026-12-15", "title": "אינטרוולים", "note": "לרוץ בקצב של הדבוקה…" }]
  },
  "strength": {
    "target": 2,
    "durationMin": 20,
    "sessions": [
      { "date": "2026-12-14", "title": "יציבות ליבה", "exercises": 6, "note": "אחרי הריצה הקלה", "done": true },
      { "date": "2026-12-17", "title": "רגליים ומנוף", "exercises": 5, "note": null, "done": false }
    ]
  },
  "nutrition": { "title": "לקראת הארוך המשותף, ו׳ 18.12", "body": "ארוחת ערב עשירה בפחמימות…" }
}
```

- `author.name` — first name only.
- `strength.sessions[].done` is the **caller's own** strength activity (`activity_type = strength_training`)
  on the planned day or the day after; one activity closes one session. Never stored.
- No row for the week, or before migration 410 → `200 { "weekStart", "weekEnd" }` only.

## PUT `/api/admin/pro/week` (staff)

Body: the same shape without `done`/`author`/`weekEnd`, plus `weekStart`. A section sent as `null` or left out is
hidden. Dates must be inside the week; titles ≤ 200 chars, notes/bodies ≤ 2000, ≤ 14 items per list;
`strength.target` defaults to the number of sessions.

**200** `{ "saved": true, "weekStart": "2026-12-13" }`

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 403 | `staff_required` | PUT by a non-staff caller |
| 404 | `feature_off` | flag off for the caller |
| 400 | `bad_request` | `weekStart` not a Sunday; PUT validation (`error` names the field) |
| 503 | `unavailable` | PUT before migration 410 |
| 500 | `internal` | anything else, also when the caller's strength runs were not read: never `done: false` for that |

## Native neighbour

`Features/ProTab/ProTabModel.swift` (`ProWeek.parse`, `ProWeekLoad.classify`) and `ProTabDemo.swift` (the fixture
this contract matches) on `native-private/r-pro-tab`.
