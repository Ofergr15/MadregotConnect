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
      "paceText": "4:40-5:15 · 3:30 (3:40) ((3:50))",
      "steps": [
        { "name": "חימום", "paceText": "4:40-5:15" },
        { "name": "טמפו", "paceText": "3:30 (3:40) ((3:50))" },
        { "name": "שחרור", "paceText": null }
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
      "days": [ { "dayOfWeek": 2, "date": "2026-12-15", "name": "טמפו", "workoutKey": "w-2-0", "paceText": "4:40-5:15 · 3:30" } ],
      "push": { "packId": "g-uuid-1", "athleteCount": 9 }
    }
  ]
}
```

- `days` is the club view: every pace in club notation — plain = pack 1, `( )` = pack 2,
  `(( ))` = pack 3; a pace all packs share is written once. `paceText` on a day is the
  distinct step paces joined with ` · `.
- `packs[].days` is that pack's own copy (its pace only). `index` 1–3 comes from
  `resolveGroup()`; `0` = a group whose name maps to no pack (sorted last). Use `hex` for colour.
- No plan this week: `hasPlan: false`, `planId: null`, `days: []`, packs still listed with `days: []`.

## POST `/api/coach/packs/overview`

Push one library workout (`GET /api/workouts/library` → `items[].id`) to every active member of one pack.

```json
{ "libraryItemId": "lib-uuid", "packId": "g-uuid-1", "date": "2026-12-17" }
```

The workout is placed on `date` (its weekday replaces the stored one) and sent through
`POST /api/garmin/push-workouts` with the caller's own auth — same delivery as the planner
(Garmin or Apple per athlete, that day's earlier copy replaced, athletes notified).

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

An empty pack answers `{ "results": [], "pushed": 0, "packId": …, "date": … }`.

## Errors

| status | `code` | when |
|---|---|---|
| 401 / 403 | — | no session / not staff |
| 404 | `not_found` | flag off; library item or pack not found (`error` says which) |
| 400 | `bad_request` | missing `libraryItemId` / `packId`; `date` not `YYYY-MM-DD` or in the past (Israel date) |
| 503 | `unavailable` | migration 406 (workout library) not applied yet |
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
