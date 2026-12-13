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

## PUT /api/academy/online/track (academy manager)

`{ athleteId, track: "online" | "frontal" }` → `200 { athleteId, track }`. Moves a trainee between the frontal and the online academy (`athletes.academy_track`); the coaches stay the same.

- **The academy manager only** (admin / `academy_manager` / super user; the track is the manager's decision, migration 411). No session → `401`; a runner or trainee → `403 staff_required`; a coach who isn't the manager → `403 manager_required`; viewing-as → `403 view_as`.
- `athleteId` not a uuid, or `track` anything else → `400 bad_request`. Unknown athlete → `404 not_found`; not in the academy → `400 not_academy`.
- Before migration 411 → `503 unavailable`. Flag off → `404 not_found`.

## GET / PUT /api/academy/online/season (staff)

`GET` → `{ season }`: the current row in the same shape `/me` returns (`null` = nothing set yet).

`PUT { name?, zoomLink, zoomFirstDate, zoomTime?, zoomEveryDays? }` → `200 { season }` (with `zoomNextDate`). Replaces the whole row.

- **Staff** (any staff member, the academy manager, super user). No session → `401`; non-staff → `403 staff_required` (the GET too); viewing-as → `403 view_as` on PUT.
- Validation (`400 { code: "bad_request", fields: [...] }`, naming every bad field; nothing is written):
  - `zoomLink`: required: an `https://` URL, or `null` to take the link down.
  - `zoomFirstDate`: a real `YYYY-MM-DD`; required when there is a link.
  - `zoomTime`: `HH:MM` (24h), optional. `zoomEveryDays`: an integer 1–90, optional (default 14). `name`: 1–120 characters, optional.
- Flag off → `404 not_found`.

## Season settings (storage)

One row, `app_settings.key = 'academy_online_season'`, value JSON:
`{ "name": "עונת חורף 2026", "zoomLink": "https://zoom.us/j/…", "zoomFirstDate": "YYYY-MM-DD", "zoomTime": "HH:MM", "zoomEveryDays": 14 }`.
Written by `PUT /api/academy/online/season` (above). The online track itself is `athletes.academy_track = 'online'`, written by `PUT /api/academy/online/track`.
