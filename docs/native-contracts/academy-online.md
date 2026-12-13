# Online academy — /api/academy/online/*

**מה המשתמש רואה:** חבר באקדמיה האונליין רואה את המאמן שלו, את הזום הבא של העונה, תוכן מקצועי, אירועים, ויעדים אישיים שהמאמן קבע — ומסמן אותם כשהשיג. המאמן מוסיף ומוחק יעדים.

Native: `r-academy-online` (`Features/Academy/Online/AcademyOnlineModel.swift`, `AOParse`, `HTTPAcademyOnlineClient`).

- **Flag:** `native_academy_online` (default off), resolved for the caller's athlete row. Off → `404 { code: "not_found" }` on every route (the app shows "עוד לא זמין").
- **Auth:** `Authorization: Bearer <supabase jwt>`. Identity from the JWT only. Writes refused while viewing-as (`403 view_as`).
- **Migration 411** (`academy_online_goals`, `athletes.academy_track`) — run after merge. Before it: `/me` answers `track: "frontal"`, `goals: []`; goal routes `503 { code: "unavailable" }`.
- **Defaults:** the online track has the **same coaches** as the academy (`academy_trainee_coaches`); **one Zoom link per season** (app_settings key `academy_online_season`, below).

## GET /api/academy/online/me

The caller's own data only. Not in the academy (`is_academy` false) → `403 { code: "not_academy" }`.

```json
{
  "track": "online",
  "coach": { "name": "דן" },
  "season": { "name": "עונת חורף 2026", "zoomLink": "https://zoom.us/j/123456", "zoomFirstDate": "2026-11-02",
              "zoomTime": "20:30", "zoomEveryDays": 14, "zoomNextDate": "2026-12-14" },
  "content": [ { "id": "uuid", "title": "תזונה לפני מרתון", "body": "…", "link": "https://…", "date": "2026-12-08" } ],
  "events":  [ { "id": "uuid", "title": "מרוץ חנוכה", "date": "2026-12-20", "startTime": "07:00", "location": null } ],
  "goals":   [ { "id": "uuid", "title": "שלוש ריצות בשבוע", "done": true, "doneAt": "2026-12-10T10:00:00.000Z" } ]
}
```

- `track`: `"online"` | `"frontal"` (null column = frontal). Only `"online"` switches the academy home.
- `coach`: the trainee's first academy coach, or `null`.
- `season`: `null` when no row. `zoomLink` is https-only (else null); `zoomNextDate` = next session on/after today (Israel), every `zoomEveryDays` (default 14) from `zoomFirstDate`; null without a link. The app's `AORules.nextZoom` uses it as is.
- `content`: `content_items` kind `content`, audience academy or club, newest first, ≤20. `link` https-only. `date` = the item's date, else its creation day.
- `events`: kind `event` / `zoom`, audience academy or club, dated today or later, soonest first, ≤10. `location`: `"זום"` for a zoom item, else null (content_items has no place column).
- `goals`: the caller's own, oldest first (the coach's order).
- Pack-only content items are never included.

## GET /api/academy/online/goals?athleteId=<trainee>

The trainee's coaches (any of them) or the academy manager. Another coach → `403 not_your_trainee`; a runner → `403 staff_required`; unknown id → 404. `→ { goals: [Goal] }`.

## POST /api/academy/online/goals

`{ athleteId, title }` → `201 { goal }`. Same gate. Title trimmed, 1–120 characters (`400 bad_request`). Not an academy member → `400 not_academy`. More than 50 goals → `409 too_many`.

## PATCH /api/academy/online/goals/{id}

`{ done: true|false }` → `{ goal }`. **The member's own goal only**; anyone else's (staff too) is the same `404 not_found` as a missing goal. `doneAt` is set on the first tick and cleared on untick.

## DELETE /api/academy/online/goals/{id}

`204`, no body. The trainee's coaches or the academy manager.

## Season settings (staff)

One row, `app_settings.key = 'academy_online_season'`, value JSON:
`{ "name": "עונת חורף 2026", "zoomLink": "https://zoom.us/j/…", "zoomFirstDate": "YYYY-MM-DD", "zoomTime": "HH:MM", "zoomEveryDays": 14 }`.
No edit route in this PR; set it in the SQL editor until a staff screen exists. The online track itself is `athletes.academy_track = 'online'` (manager decision; no route yet either).
