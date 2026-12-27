# GET /api/admin/joiners/in-progress · POST /api/admin/joiners/remind

**מה הצוות רואה:** במסך מצטרפים, המספר למעלה ("בדרך פנימה") נפתח לרשימה של כל מי שנספר בו, לפי שלב.
ליד כל אחד: באיזה שלב, כמה זמן, ותזכורת אחת ביום — אותה תזכורת שהשלב שולח תמיד.

Owner decision 13.12 F2. Server: `src/app/api/admin/joiners/in-progress/route.ts`,
`src/app/api/admin/joiners/remind/route.ts`, rules `src/lib/onboarding/in-progress.ts`, gate and sends
`src/lib/onboarding/in-progress-server.ts`. The people come from the same read as
`GET /api/admin/onboarding-funnel` (`src/lib/onboarding/journey-load.ts`), so the list and the funnel
always agree on who is where. No migration.

**The screen:** native `JoinersScreen` (`Features/Joiners/`, the hero `onTheWay` number). Before this, the
hero counted everyone on the way in and the lists under it held only "נתקעו" and "לאשר", so the number
was bigger than the lists (T117 patched it on the client behind `native_joiners_in_progress`). This
route is the server list behind the number, and the reminder for every row on it. On the web it is
the "בדרך פנימה" tile on `/dashboard/onboarding-funnel`.

- **Flag:** `joiners_in_progress` (default **off**). It is resolved for the caller's athlete row. A staff
  account with no athlete row uses the club scope. Off → `404 { code: "feature_off" }` on both routes.
  The funnel route does not read the flag and answers as before.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Staff (`403 staff_required`) **and** approver or super
  user (`403 approver_required`). This is the same gate as the funnel and the entry queue's reminder:
  the list has names and journeys, and the reminder goes to a named person.
- **Youth (U21 closed world):** youth and adults are **never on the same list**. Each world has its own
  list, and a reminder always goes to one person, never to a list. If the youth read fails, both routes
  answer `503 youth_unknown` instead of a mixed list.

## GET /api/admin/joiners/in-progress → 200

```json
{
  "total": 8,
  "lists": [
    {
      "world": "adult",
      "total": 7,
      "steps": [
        { "step": "approve", "count": 2, "stuck": 0, "people": [ … ] },
        { "step": "app", "count": 2, "stuck": 0, "people": [
          { "key": "3f1c…", "name": "דנה כהן", "athleteId": "3f1c…", "stage": "logged_in", "step": "app",
            "stuck": false, "waitingSince": "2026-12-12T06:00:00Z", "waitingHours": 28.0,
            "startedAt": "2026-12-08T09:10:00Z", "reminder": "entry_nudge", "remindedToday": false }
        ] },
        { "step": "watch", "count": 2, "stuck": 2, "people": [ … ] },
        { "step": "firstRun", "count": 1, "stuck": 0, "people": [ … ] }
      ]
    },
    { "world": "youth", "total": 1, "steps": [ … ] }
  ],
  "at": "2026-12-13T10:00:00.000Z"
}
```

- **`total` is exactly the people listed.** Each list's `total` is the sum of its `steps[].count`, and
  each `count` is its `people.length`. Nobody is listed twice. The hero shows `total`.
- `lists[0]` is always `adult`. A `youth` list is there only when someone youth is on the way in.
- `steps` always has all four, in this order. The mapping is the same as native `JoinStep.of`:
  `approve` ← `requested`/`approved` · `app` ← `link`/`installed`/`logged_in`/`push` · `watch` ← `watch` ·
  `firstRun` ← `active`. People who are done, or on a stage nobody knows, are not listed.
- Only the **club lane** is listed. The academy lane has its own board (`/dashboard/academy?tab=funnel`).
- `people` are sorted by the longest wait first, then by name.
- `key` is the funnel's person key: the athlete id, or `req:<signup request id>` when there is no athlete
  row yet. Send it back as is to `remind`.
- `stage` is the funnel's club stage key. It uses the same labels as `onbFunnel.j.club.*`.
- `stuck` is the server's (`CLUB_STUCK_AFTER_H` in `lib/onboarding/journey.ts`). Don't judge it again
  on the client.
- `reminder`: `"entry_nudge"` (a push, or email when there is no device), `"join_link"` (the approval
  mail with the link, again), or `null`. `null` means waiting for approval is the staff's step, so
  there is no reminder. Show "השלב אצל הצוות" and no button.
- `remindedToday`: someone already reminded this person today, from here **or** from the entry queue
  (Israel day, from 00:00 Israel). Show "נשלחה תזכורת היום" and no button. A mail that certainly did not go
  (`email_log`: `skipped`, or `refused` with an error code that says the mail service turned it down) is not
  counted, so the link can be sent again the same day. After a time-out, a fault of the mail service or no
  code the mail may have gone, so it is counted. An entry reminder that certainly reached no device and whose
  mail certainly did not go (or there is no address) is not counted either, so the button stays. Any doubt is
  counted as sent.

## POST /api/admin/joiners/remind

Body: `{ "key": "<person key>" }`. That is all. The server reads the person's current stage, picks that
stage's reminder and checks the daily limit. Nothing about the message comes from the client.

→ `200 { "ok": true, "reminder": "entry_nudge" | "join_link", "world": "adult" | "youth", "reachable"?: bool, "emailed": bool }`

- `reachable` (only for `entry_nudge`) means the person had a device to push to. `emailed` means the
  email fallback (or the link mail) went out. Use them for the result line: push / email / neither.
- After a 200, read the GET again (or set `remindedToday` locally) so the button turns into the "today" state.

## Errors (both routes)

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 403 | `staff_required` | not staff |
| 403 | `approver_required` | staff, but not an approver or super user |
| 403 | `view_as` | POST while viewing as someone else |
| 404 | `feature_off` | flag off |
| 400 | `key_required` | POST with no `key` (or a key that is not a string) |
| 404 | `not_in_progress` | POST: the key is not on the way in (unknown, or already done) |
| 409 | `nothing_to_send` | POST: waiting for approval, so there is no one to remind |
| 429 | `rate_limited` | POST: already reminded today (Israel day). Nothing was sent |
| 503 | `youth_unknown` | the youth read failed, so the lists can't be split safely |
| 500 | `internal` | anything else (the log gets the detail) |

## Native neighbours

- `Features/Joiners/JoinersModel.swift`: `JoinersBoard.from(_:)` can read this list in place of the funnel
  when `joiners_in_progress` is on. `inProgress` becomes the `app`/`watch`/`firstRun` rows that are not
  stuck, and `onTheWay` becomes `total`.
- `JoinersStore.remind` today calls `POST api/admin/entry-queue/nudge`. With the flag on, call
  `POST api/admin/joiners/remind { key }` instead. It sends the same push, adds the link resend for
  `link`, and enforces the daily limit.
