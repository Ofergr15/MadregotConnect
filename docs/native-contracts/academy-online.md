# Online academy — /api/academy/online/*

**מה המשתמש רואה:** חבר באקדמיה האונליין רואה את המאמן שלו, את הזום הבא של העונה, תוכן מקצועי, אירועים, ויעדים אישיים שהמאמן קבע — ומסמן אותם כשהשיג. המאמן מוסיף ומוחק יעדים.

Native: `r-academy-online` (`Features/Academy/Online/AcademyOnlineModel.swift`, `AOParse`, `HTTPAcademyOnlineClient`).

- **Flag:** `native_academy_online` (default off), resolved for the caller's athlete row. Off → `404 { code: "not_found" }` on every route (the app shows "עוד לא זמין"). `PUT …/track` opens with `academy_track_choice` (default on) as well as with this one.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Identity from the JWT only. Writes refused while viewing-as (`403 view_as`).
- **Which track** (`academy_track_from_form`, whole club, default off): the staff's choice, else the form's answer (`academy_intake.focus`), else not known. `GET /api/auth/me?setup=1` then leaves `academyTrack` out when it is not known (the app reads a missing field as "name no track"); off = an unmarked member is `"frontal"`. Under-21 stays `null`. `/me` below goes by the same rule; not known is `"frontal"` there.
- **No plan, on `GET /api/academy/members` and `GET /api/academy/adherence`** (`academy_no_plan_said`, whole club, default off): a trainee with no club group today and no week of their own (a race staff wrote is not one), and nothing written and waiting (`weekDraft` false), is not counted by the club's workouts. In members `plannedCount` and `completedCount` are 0, there is no `all`, and `attention` has `no_plan` and not `low_adherence`. In adherence `noPlan: true`, `workouts: []`, and every run is in `week.unmatched`. With a draft, with drafts that were not read, and on the caller's own row, as before. Everybody else as before. Nothing is sent by it.
- **Runs with no planned workout** (`coach_runs_without_plan`, per caller, default off; both tracks; only for whoever coaches the trainee). All fields are added ones. Off = none of them.
  - `GET /api/academy/coach-today`: `trainees[].today.unplanned: [{ activityId, distanceM, durationSec, pace, hr }]` (absent = none), and `runsWithoutPlan: [{ athleteId, name, date, ...the same }]`, the last seven days, newest first, 50 at most. `events` is as before.
  - `GET /api/academy/week-board`: on `unplanned[]`, `feel` (0-4), `comment`, and with `academy_monitoring_v1` `rpe` and `pain`, in the shape of a workout row, from the questionnaire of that run. Absent = nothing said. Never in the trainee's own read.
  - `GET /api/academy/queue`: in a week with nothing planned every run is one of `workouts`, with `unplanned: true` and `distanceM`. It has no sheet (`GET /api/academy/workout` answers 404): open the run, or the review form with `activityId`.
  - The app draws all of it behind its own key `native_runs_without_plan` (default off). An app without that key opens the trainee's week from the queue, where such a run has no review button: turn the server key on only for coaches whose app has the other one on.
- **A week that is written and not out: `weekDraft`** (no switch; an added field). `GET /api/academy/week-board`: only with `canPlan`; true = a draft, a version with a publish time, one whose publish began and did not finish, or a week that was taken back; false = none. `GET /api/academy/members`: the same, for trainees with no club group, never on the caller's own row. Absent = not read: say neither "no plan" nor "draft". With `native_watch_send_ready` (default off, admin-only, asked for whoever calls) it is there on every trainee, also one of a pack or on `covered`, still never on the caller's own row, and `weekDraftUnread: true` on the answer = it was not read, and nobody has the field. It is also true beside a week that is out and has an edit waiting.
- **Who has a week of their own already: `GET /api/academy/members?weekStart=YYYY-MM-DD&personalWeek=1`** (no switch; sent only when asked). `personalWeek` on a member: `[]` = nothing, `["published"]`, `["draft"]` (also a timed week, and one that was taken back) or both (an edit of a week that is out). A race written by hand is not counted. Only on trainees this caller may write a week for: never on `covered`, never on the caller's own row. Absent = not known: say so, never "none". `personalWeekUnread: true` on the answer = it was not read, for somebody or for all.
- **Track on `GET /api/academy/members`** for a coach: with `native_academy_track_marks` (default off, per caller) `academyTrack` / `academyTrackOff` come for the coach's own trainees too; one nobody chose for, and one under 21, is absent there (null and `academyTrackOff` are for the manager).
- **The injury list on `GET /api/academy/members`** (`injury_staff_only`, default off, per caller; off = the answer has none of this). `injuryListed: true` on each member whose injury and pain this caller may see: their own trainees, or everybody for whoever runs the academy, and never one under 21. With `availability: "injured"` also `injurySince` (`YYYY-MM-DD`, Israel): the day it was **marked**, absent when not known. The app's injury filter, and the open pain reports it joins, keep only members with `injuryListed`; no field = left out, and no reason is given. Never on `covered`. `injuryListUnread: true` on the answer: it was not read, so nobody is listed; say so rather than "no injuries".
- **The saved week to everybody who is ready**: `POST /api/academy/dispatch/resend { athleteId, weekStart, partOfMany? }`, one request for each trainee. With `academy_resend_apple` (default off, admin-only, asked for whoever sends) also to an Apple Watch: the answer has `queued: true` = it waits for that trainee's iPhone, say "waiting for the iPhone" and not "sent"; `GET /api/academy/members` then has `appleWatch: true` on whoever has one and no Garmin. Send `partOfMany: true` on every request of a send to more than one: while `send_approval_gate` is on their messages are one question to the owner (`messageWaits: true`, or `messageLost: true`), and the workouts go at once.
- **Only a week that is out: `publishedOnly`.** `POST /api/academy/dispatch/resend { ..., publishedOnly: true }`: a saved week that was not given to the trainee (never published, or taken back) is refused with 409 `error` and `code` `week-not-given`; not known = 409 `week-not-read`. A week that was published and then saved again over its row (the old web planner) goes as it was published; when what was published is not kept, 409 `week-published-unknown`, and in `dispatch` its counts are null. Nothing is sent or told. With the switch below on, `POST /api/watch/preview { kind: "own-week" }` shows the same week, and `missing[].reason` may be one of these three codes. No saved week at all is still `no-plan`. A week that is out with an edit waiting in the plan builder goes as it is out. `GET /api/academy/dispatch?weekStart=&publishedOnly=1` counts by the same rule and says `publishedOnly: true` (absent = a server that does not know it: do not offer the send). On `roster[]`: `sendableWorkouts > 0` = there is a given week to send; `weekNotGiven: true` with both counts 0 = a week is saved and is not out; counts null = not known. The switch `resend_published_only` (default off, admin-only, asked for whoever calls) does the same for an app that does not ask.
- **A fix to one trainee's week that is on the watch**: with `watch_changed_days_only` on for that trainee, `GET` and `PUT /api/plan-builder/weeks/:week?athleteId=` say `watchSendDays` [0-6], the days a publish to the watch would send now. `[]` = nothing new for the watch. Not there = every day still ahead. It is read from our own records: a workout the runner deleted in Garmin is found only by the send, and that day goes too.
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

`{ athleteId, track: "online" | "frontal" | null }` → `200 { athleteId, track }`. Says which academy a trainee is in (`athletes.academy_track`): `frontal` = the academy inside the packs ("אקדמיה בדבוקות"), never the club's own packs; empty reads as `frontal` everywhere; `null` = back to "not chosen yet" and has to be sent. The coaches stay the same. `academy_track_source` becomes `staff` (`null` with a `null` track); before migration 420 the track is saved without it.

- **Flag `academy_track_choice`** (default on), not `native_academy_online`: the choice can be made while the online home is closed. The route is open with either switch, so turning the choice off leaves the online pane's move button working. The trainee's academy home does not change until `native_academy_online` is on for them; their own profile can name the track at once (`auth/me?setup=1` `academyTrack`, app switch `native_own_track`).
- `GET /api/academy/members` says `academyTrack` per member: `"frontal"`, `"online"`, or `null` = nobody chose yet. Absent = not said (not for this caller, or not read). An under-21 member comes with `academyTrackOff: "u21"` and no `academyTrack`: there is nothing to choose. To the academy manager with `academy_track_choice`, and to other staff only with `native_academy_online`.

- **The academy manager only** (admin / `academy_manager` / super user; the track is the manager's decision, migration 411). No session → `401`; a runner or trainee → `403 staff_required`; a coach who isn't the manager → `403 manager_required`; viewing-as → `403 view_as`.
- **What `null` means, by route.** `members`: nobody chose yet. `PUT …/track`: back to that. `auth/me`: under 21, so no label at all; a member nobody marked is `"frontal"` there.
- **Under 21** is one rule for the route and the list (`lib/academy/u21`): `is_youth`, or the `u21` role (`role` or `extra_roles`).
- `athleteId` not a uuid, or `track` anything else → `400 bad_request`. Unknown athlete → `404 not_found`; not in the academy → `400 not_academy`; an under-21 member → `400 u21_member`.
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
