# Online academy track — item 14 (`academy_online_track`)

**מה המשתמש רואה:** מי שבחר בשאלון "רק תכנית אימון און ליין ומעקב" נכנס למסלול האונליין. רק מי שבמסלול
האונליין רואה את קישור הזום ואת המפגשים הבאים (פעם בשבועיים, בשעה קבועה לפי שעון ישראל). המתאמן מוסיף,
עורך ומוחק יעדים אישיים, וגם המאמן שלו ומנהל האקדמיה. אף מתאמן אחר לא רואה אותם.

Server: `src/lib/academy/online-track.ts` (pure rules), `src/lib/academy/online-server.ts`,
`src/app/api/academy/online/{me,goals,goals/[id],track,cohorts,cohorts/[id]}`. Builds on
[`academy-online.md`](academy-online.md) (411); everything there still holds with this flag off.

- **Flags:** `native_academy_online` (every route, as before) **and** `academy_online_track` (default off, per
  caller). `academy_online_track` off = the 411 behaviour exactly; the cohort routes answer `404 not_found`.
- **Migration 420** (`athletes.academy_track_source`, `athletes.academy_online_cohort_id`,
  `academy_online_cohorts`, `academy_online_goals.updated_at/updated_by`) — **run after merge, after 411**.
  Before it: the track is still derived from the questionnaire, the cohort routes answer `503 unavailable`,
  online trainees get the season's Zoom, goal edits are saved without the stamps.
- **Auth:** `Authorization: Bearer <supabase jwt>`; identity from the JWT only. Writes refused while viewing-as.

## The track

| source | when | wins over |
|---|---|---|
| `staff` | `PUT /api/academy/online/track` (academy manager), or any track stored before 420 | everything |
| `questionnaire` | the academy form (`POST /api/academy/register`): `focus` = "רק תכנית אימון און ליין ומעקב" → `online`, "שילוב של תכנית און ליין עם מפגשים פיזיים" → `frontal`; else the club sign-up's `canAttend` (item 13): `false` → `online` | an earlier questionnaire |
| `default` | nothing stored, nothing answered | — |

The form writes `academy_track` + `academy_track_source = 'questionnaire'` (only over no track or an earlier
questionnaire). A row with no stored track reads its track from the stored intake at `/me` time. The intake
itself (it holds medical answers) never leaves the server.

## GET /api/academy/online/me — what changes with the flag on

Everything in `academy-online.md`, plus:

```json
{
  "track": "online",
  "trackSource": "questionnaire",
  "season": { "…": "as before" },
  "zoom": {
    "source": "cohort",
    "cohort": { "id": "uuid", "name": "קבוצת ערב" },
    "zoomLink": "https://zoom.us/j/123",
    "time": "20:30",
    "everyDays": 14,
    "timezone": "Asia/Jerusalem",
    "meetings": [
      { "date": "2026-12-14", "time": "20:30", "startsAt": "2026-12-14T18:30:00.000Z" },
      { "date": "2026-12-28", "time": "20:30", "startsAt": "2026-12-28T18:30:00.000Z" }
    ]
  }
}
```

- **Online track:** `zoom` = the trainee's cohort (if set and not archived), else the season row (`source:
  "season"`, `cohort: null`). `meetings` = the next 4, `[]` without a link.
- **Frontal track:** `zoom: null` and `season.zoomLink` / `season.zoomNextDate` are `null`. The link is never
  sent to a frontal trainee.
- **Meetings:** every `everyDays` **calendar** days from the first date, each at `time` Israel wall time;
  `startsAt` is the real instant, so 20:30 stays 20:30 across the clock changes (17:30Z in summer, 18:30Z in
  winter). A meeting that started under 90 minutes ago is still listed (it is on now). No time → `time` and
  `startsAt` null, and the date counts all Israel day. Use `startsAt` for countdowns; show `date` + `time`.

## Goals — who may do what (flag on)

| caller | list | create | edit (`title`, `done`) | delete |
|---|---|---|---|---|
| the trainee, own goals | ✓ (`GET` without `athleteId`) | ✓ (`POST { title }`) | ✓ | ✓ |
| the trainee's coach (any of them) | ✓ | ✓ | ✓ | ✓ |
| the academy manager / super user | ✓ | ✓ | ✓ | ✓ |
| another coach | 403 `not_your_trainee` | 403 | 404 | 403 |
| another trainee | 403 | 403 | 404 | 403 |
| a runner outside the academy, "own" | 403 `not_academy` | 403 `not_academy` | 404 | 403 |

- `PATCH /api/academy/online/goals/{id}` `{ title?, done? }` (at least one) → `{ goal }`. Title trimmed, 1–120.
- A goal you may not touch is the same `404 not_found` as a missing one on PATCH (as in 411).
- With the flag off: the trainee only ticks (`{ done }`), the coaches add / remove (411).

## PUT /api/academy/online/track — what changes with the flag on

`{ athleteId, track, cohortId? }` → `{ athleteId, track, trackSource: "staff"[, cohortId] }`. Stamps
`academy_track_source = 'staff'`. `cohortId`: a cohort uuid (unknown / archived → `404 not_found`; not a uuid →
`400`), or `null` = back to the season's Zoom. A `cohortId` before 420 → `503 unavailable`. Still the academy
manager only.

## /api/academy/online/cohorts (staff)

Staff (any staff member, the academy manager, super user); a trainee / runner → `403 staff_required`; flag off →
`404`; before 420 → `503 unavailable`.

- `GET [?archived=1]` → `{ cohorts: [Cohort & { meetings }] }`, active only unless `archived=1`, oldest first.
- `POST { name, zoomLink?, firstDate?, time?, everyDays? }` → `201 { cohort }`. `everyDays` default 14.
- `PATCH /{id}` (any subset) → `{ cohort }`. Archived → 404.
- `DELETE /{id}` → `204`: archives it; its trainees fall back to the season's Zoom.

`Cohort` = `{ id, name, zoomLink, firstDate, time, everyDays, timezone: "Asia/Jerusalem", archived }`.
Validation (`400 { code: "bad_request", fields: [...] }`): `name` 1–120; `zoomLink` https or null;
`firstDate` a real `YYYY-MM-DD` (required when there is a link); `time` `HH:MM`; `everyDays` 1–90.

## Screen states

| state | show |
|---|---|
| `zoom: null` (frontal) | no Zoom card |
| `zoom.meetings: []` | "המפגש הבא יפורסם בקרוב" |
| goal write 403 / 404 | hide the edit controls (they should not have been offered) |
| cohorts 503 | "התכונה עוד לא זמינה" |
