# `/api/coach/packs/overview` — coach pack switcher + push from the library

**מה המשתמש רואה:** המאמן עובר בין הדבוקות, רואה את השבוע של כל אחת בכתיב הקצבים של המועדון, ודוחף אימון מהספרייה לדבוקה אחת לשעון.

Roi 12.12, item 10 (ממשק מאמן). Server: `src/app/api/coach/packs/overview/route.ts`,
logic `src/lib/coach/packs-overview.ts`. Depends on the workout library (T122, PR #528,
migration 406) for the POST.

- **Flag:** `coach_packs_overview` (club scope, default **off**). Off → `404 { code: "not_found" }`.
- **Who:** staff only (`requireStaff`: admin / coach / academy staff). Send the bearer (`Authorization: Bearer <jwt>`).

## GET `/api/coach/packs/overview`

No params. The week is the display week (`getDisplayWeekStart`: rolls to next Sunday after
Saturday 20:00 Israel). Always check `hasPlan` before drawing days.

```json
{
  "weekStart": "2026-12-13",
  "planId": "8c1f…",
  "hasPlan": true,
  "days": [
    {
      "dayOfWeek": 2,
      "date": "2026-12-15",
      "name": "טמפו",
      "workoutKey": "w-2-0",
      "paceText": "4:40–5:15 · 3:30 (3:40) ((3:50))",
      "packPaces": ["4:40–5:15 · 3:30", "4:40–5:15 · 3:40", "4:40–5:15 · 3:50"],
      "steps": [
        { "name": "חימום", "paceText": "4:40–5:15", "packPaces": ["4:40–5:15", "4:40–5:15", "4:40–5:15"] },
        { "name": "טמפו", "paceText": "3:30 (3:40) ((3:50))", "packPaces": ["3:30", "3:40", "3:50"] },
        { "name": "שחרור", "paceText": null, "packPaces": [null, null, null] }
      ]
    }
  ],
  "packs": [
    {
      "id": "g-uuid-1",
      "name": "SUB 2:30",
      "index": 1,
      "displayName": "Group 1",
      "hex": "#22C55E",
      "memberCount": 9,
      "days": [ { "dayOfWeek": 2, "date": "2026-12-15", "name": "טמפו", "workoutKey": "w-2-0", "paceText": "4:40–5:15 · 3:30",
                  "packPaces": ["4:40–5:15 · 3:30", "4:40–5:15 · 3:40", "4:40–5:15 · 3:50"] } ],
      "push": { "packId": "g-uuid-1", "athleteCount": 9 }
    }
  ]
}
```

- `days` is the club view: every pace in club notation — plain = pack 1, `( )` = pack 2,
  `(( ))` = pack 3; a pace all packs share is written once. `paceText` on a day is the
  distinct step paces joined with ` · `.
- `packPaces` is beside every `paceText`: always three, pack 1, pack 2, pack 3, each pack's own pace with no brackets.
  **Use it to say who runs what:** `paceText` "3:50" is written both when all three run 3:50 (`["3:50","3:50","3:50"]`) and
  when only pack 1 has a pace (`["3:50",null,null]`). null = that pack has no pace there, never "as pack 1". On a day: the
  pack's different paces, joined with ` · `. It can have paces while `paceText` is null (pack 1 has none, pack 2 has).
  Missing (an older server, or a pack whose steps or sessions that day are built differently, so its own can't be told): show `paceText`.
- `fourthPace` is beside `packPaces`, on a day and on a step, only when the coach wrote a pace for the one fourth pack (`(((4:00)))` in the
  note). On a day: its different paces, as above. Missing = nobody wrote one, and the fourth pack runs pack 3's. `packPaces` stays three, because
  the installed apps read exactly three. The fourth pack's own `days` say its pace in `paceText` alone.
- `packs[].days` is that pack's own copy (its pace only). `index` 1–3 comes from
  `resolveGroup()`; `0` = a group whose name maps to no pack (sorted last). Use `hex` for colour.
- `messageApproval` (switch `send_approval_gate`): `'needed'` = the message about a workout sent to more than one runner goes
  out only after an approval; `'unread'` = the switch could not be read, so promise no message. Not there = off: they are
  notified at once. To one runner alone it goes at once in every case. The numbers-only answer does not have it.
- No plan this week: `hasPlan: false`, `planId: null`, `days: []`, packs still listed with `days: []`.

## GET for an academy manager (RR-24, 24.12)

An account that holds `academy_manager` and is not an admin, a club coach or the super user gets
another answer, `view: "numbers"`: every pack as totals and its planned week, and nobody in it.
Built field by field in `src/lib/coach/packs-numbers.ts`. All other staff get the answer above, unchanged.

**When to offer the screen:** `GET /api/me/capabilities` has `"packs": { "view": "numbers" }`. The view is there only for
such a manager and only while `coach_packs_overview` is on. No `packs.view` = the packs entry stays as it is today.

```json
{
  "view": "numbers",
  "weekStart": "2026-12-20",
  "hasPlan": true,
  "days": [
    { "dayOfWeek": 2, "date": "2026-12-22", "name": "טמפו", "paceText": "3:30 (3:40) ((3:50))", "packPaces": ["3:30", "3:40", "3:50"],
      "steps": [ { "name": "טמפו", "paceText": "3:30 (3:40) ((3:50))", "packPaces": ["3:30", "3:40", "3:50"] } ] }
  ],
  "packs": [
    {
      "id": "pack-1", "index": 1, "displayName": "Group 1", "hex": "#22C55E",
      "hidden": false, "memberCount": 9,
      "numbers": {
        "sessionsPlanned": 27, "sessionsDone": 20, "sessionsDonePct": 74,
        "kmPlanned": 410.5, "kmDone": 288.1, "kmDonePct": 70,
        "ranThisWeek": 8, "ranToday": 3,
        "trend": [ { "weekStart": "2026-11-15", "kmPlanned": 400, "kmDone": 350.2, "donePct": 88 } ]
      },
      "days": [ { "dayOfWeek": 2, "date": "2026-12-22", "name": "טמפו", "paceText": "3:30", "packPaces": ["3:30", "3:40", "3:50"],
                  "steps": [ { "name": "טמפו", "paceText": "3:30", "packPaces": ["3:30", "3:40", "3:50"] } ] } ]
    },
    { "id": "pack-3", "index": 3, "displayName": "Group 3", "hex": "#EF4444", "hidden": true, "memberCount": null, "numbers": null, "days": [] }
  ]
}
```

- `packPaces` on days and steps: as in the answer above.
- `id` is a list key ("pack-1"), not a database id: nothing else can be asked with it.
- Under 4 members: `hidden: true`, `memberCount` and `numbers` are null, the planned week stays.
- **null means "do not show", never 0.** From Saturday 20:00 the next week is shown, and until it begins (Sunday 00:00
  in Israel) `sessionsPlanned`, `sessionsDone`, `sessionsDonePct`, `kmDone`, `kmDonePct`, `ranThisWeek` and `ranToday`
  are null, and so are `kmDone` and `donePct` of the last `trend` week. `kmPlanned` is there. A 0 is a real zero.
- `sessionsPlanned` counts the sessions due so far, not the whole week. A percent is null also when nothing is planned
  or due yet.
- Not fully anonymous: the totals and the trend are counted over the pack's members of today. When one person joins
  or leaves, the change in the totals is that person's km and sessions. Don't promise more than "no names".
- `trend`: six plan weeks, oldest first, the shown week last.
- No `push`, no `planId`, no `workoutKey`: there is nothing to send from this view.

## POST `/api/coach/packs/overview`

Push one library workout (`GET /api/workouts/library` → `items[].id`) to every active member of one pack.

```json
{ "libraryItemId": "lib-uuid", "packId": "g-uuid-1", "date": "2026-12-17" }
```

The workout is placed on `date` (its weekday replaces the stored one) and sent through
`POST /api/garmin/push-workouts` with the caller's own auth — same delivery as the planner
(Garmin or Apple per athlete, athletes notified). It goes beside whatever the day already has: the club's
workout, a one-day session, another library workout.

A workout saved for the whole club (`group: null` in the library: a one-day session, a week kept as one list) goes out with the
chosen pack's own paces, notes included: the pack whose number is `index` in the GET answer. A workout saved for one pack goes out as it is, also to another pack. A client knows that
the server does this by `splitsClubWorkouts: true` in the GET answer (staff who coach; the numbers-only answer does not have it).

The same library workout sent again to the same date replaces its first copy: on an Apple Watch always, on Garmin
only with the switch `pack_send_record` (club scope, default off), which also leaves a delivery record there. With it
off, a second send to a Garmin watch goes beside the first. A pack send never counts as that day's own workout having
arrived (`src/lib/watch/pack-row.ts`).

**200** — push-workouts' answer plus the echo:

```json
{
  "results": [
    { "athleteId": "a1", "athleteName": "דנה", "status": "success", "workoutIds": ["123"] },
    { "athleteId": "a2", "athleteName": "יואב", "status": "failed", "error": "No Garmin auth token" }
  ],
  "packId": "g-uuid-1",
  "date": "2026-12-17",
  "libraryItemId": "lib-uuid"
}
```

With `send_approval_gate` on, a result may carry `messageWaits: true` (the message waits for the approval) or `messageLost: true`
(the workout went, and the message could not be put to approval: it is not sent).

An empty pack answers `{ "results": [], "pushed": 0, "packId": …, "date": …, "acceptsAthleteIds": true }`.

`athleteIds` (optional): only these of the pack, to send again to whoever the first send failed for. An id outside the pack is
passed over; an empty or unreadable list is a 400. Who may send is still decided for the whole pack. The answer carries
`acceptsAthleteIds: true`: a client sends `athleteIds` only after it saw this, because an older server sends to everybody.

## Errors

| status | `code` | when |
|---|---|---|
| 401 / 403 | — | no session / not staff |
| 403 | `club_plan_role` | academy-only staff, and the pack holds a trainee of another coach (or somebody under 21, unless they are the youth coach). Nobody got it; `refused` says how many, never who |
| 404 | `not_found` | flag off; library item or pack not found (`error` says which) |
| 400 | `bad_request` | missing `libraryItemId` / `packId`; `date` not `YYYY-MM-DD` or in the past (Israel date) |
| 503 | `unavailable` | migration 406 (workout library) not applied yet |
| 409 | `pack_unknown` | the workout was saved for the whole club with a different pace for each pack, and this pack has no number (`index` 0). Nobody got it; `error` is a sentence to show |
| 500 | `internal` | anything else |

## Native neighbour

`Features/Coach/CoachTools.swift` / `Features/Coach/CoachManagement.swift` (entry) and
`Features/Coach/CoachShell.swift` (`CoachPlanView`) for the week view; the library picker is
`workouts-library.md`.

## Screen states

| state | show |
|---|---|
| loading | pack switcher chips + day list skeleton |
| `hasPlan: false` | packs listed, "אין תוכנית לשבוע הזה" under each |
| pack with `memberCount: 0` | the pack greyed; the push button disabled |
| push in flight | button spinner; keep the sheet open |
| push 200 | "נשלח ל-N מתוך M" from `results[].status`; list the failed names with `error` |
| error | "לא הצלחנו לטעון" + retry; a failed push keeps the selection |
| 503 | "ספריית האימונים עוד לא זמינה" |
| 404 | hide the entry |
