# "בלי ריצה X ימים": בטיפול

Item 150, ticket Tmy794nxh. Switch `no_run_alert_handled`, default **off**, admin-only, asked for the caller.
Server: `src/lib/coach/no-run-handled.ts`, `src/app/api/coach/alerts/handled/route.ts`.

**מה המשתמש רואה:** ליד "בלי ריצה 6 ימים" אפשר לסמן "בטיפול". ההתראה יורדת אצל כל הצוות, ונשאר כתוב מי סימן ומתי. אפשר לבטל.

- Handled = no alert about that person until they run. A run ends it, and a new gap after it is a new alert.
- With no run it comes back by itself after 14 days (`until`).
- Every field below is **absent while the switch is off**, and the answers are then exactly as before. Show the button only when `mayHandleNoRun` is `true`.
- Off for one of the staff and on for another: whoever has it off sees the alert as before.

## Read 1: `GET /api/coach/alerts?days=3` (the management home, both tracks)

Added at the top level:

```json
{
  "mayHandleNoRun": true,
  "noRunHandled": [
    { "id": "…", "name": "…", "lastRun": "2026-12-20", "daysSince": 8,
      "handled": { "at": "2026-12-28T12:40:00.000Z", "until": "2027-01-11T12:40:00.000Z", "by": { "id": "…", "name": "…" }, "mine": false } }
  ],
  "noRunAway": [
    { "id": "…", "name": "…", "lastRun": null, "daysSince": null, "availability": "injured" }
  ]
}
```

- `runners[].alerts` has no `noRun` for whoever is in `noRunHandled`, and `counts.noRun` does not count them. Their other alerts stay.
- Both lists hold only people of the caller's own scope, as `runners` does. Both are always there while the switch is on, `[]` when empty.
- `lastRun` / `daysSince` null = no run on record. `by: null` = the name is not known (the account is gone, or it was not read).
- `noRunAway`: marked injured, or on a break, and without a run for `days` days. `availability` is `injured` or `paused`; a break with dates has
  `availabilityFrom` / `availabilityUntil` too. There is nothing to handle there. Somebody who is out and whom the caller may not know about is in no list
  and has no alert: **never say "somebody is missing here"**.
- `noRunHandledUnread: true` (only then) = what was handled could not be read: all the alerts are shown, and `noRunHandled` is `[]`. Hide the button.
- `noRunAwayUnread: true` (only then) = who is out could not be read; `noRunAway` is `[]`.

## Read 2: `GET /api/academy/members` (the academy home's suggestion "לכתוב ל…", and "לא פעיל")

On a member, only while the switch is on:

- `noRunHandled: { at, until, by, mine }`: the same object as `handled` above.
- `noRunAlertOff: true`: do not alert about the days without a run, and do not suggest writing. It is there for whoever is handled, and for whoever this
  same answer says is out (`availability` is `injured` or `paused`), so it never comes without its reason.
- Somebody who is out while the caller is not told so (`injury_staff_only` off for them) **keeps today's answer**: the alert stays, and there is no
  `noRunAlertOff`. A silent removal would tell it. "בטיפול" can still be marked by hand.
- `attention` has no `inactive` and no `no_runs` for them, and no `low_adherence` when they did not run at all this week. `daysSinceActivity` stays: it is a fact, not an alert.

## Read 3: `GET /api/coach/quiet?days=3[&week=plan]` (packs screen, "שקטים 3+ ימים")

The list is club-wide and stays whole: whoever is handled is **still in `quiet`**, for the app to fold. Only while the switch is on:

- `quiet[].mayHandleNoRun: true`: this person is in the caller's scope. Show the button (or the undo) only on these rows.
- `quiet[].noRunHandled: { at, until, by, mine }`: being handled; the same object as `handled` above. Only on rows of the caller's scope.
- `noRunAway: [...]`: as in read 1, by the same rule, and only of the caller's scope. Always there, `[]` when empty.
- `noRunHandledUnread: true` / `noRunAwayUnread: true` (only then): as in read 1. No row has `mayHandleNoRun` then.

The list itself is cached for two minutes, as before; the marks are not, so a mark or an undo shows on the next read.

## Handle: `POST /api/coach/alerts/handled`

Body `{ "athleteId": "…", "lastRun": "2026-12-20" }`: both as the row carries them (`lastRun: null` when there is none; it must be sent). From a
member of read 2: the day of `lastActivityAt`, its first 10 characters.

**200** `{ "athleteId": "…", "handled": { "at", "until", "by", "mine": true } }`. The same person again gets the same answer, with the first time.

| status | `code` | when | what to say |
|---|---|---|---|
| 400 | `bad_request` | no `athleteId`, or `lastRun` is missing or not a day | |
| 403 | `staff_required` / `view_as` / `not_your_trainee` | not staff / while viewing as somebody / not in the caller's scope | |
| 404 | `not_found` | the switch is off | |
| 409 | `already_handled` | somebody else was first. The body has `athleteId` and `handled` (who and when) | "{by.name} כבר מטפל/ת בזה" is gendered: say "כבר בטיפול · {by.name}", and put the row in the handled list |
| 409 | `ran_since` | there is a newer run than `lastRun`. The body has the new `lastRun` | "יש ריצה חדשה", read the list again |
| 503 | `unavailable` | something was not read; nothing was changed | "לא נשמר, אפשר לנסות שוב" |

## Undo: `DELETE /api/coach/alerts/handled?athleteId=…&at=…`

`at` = `handled.at` of the row on the screen. Whoever may handle may undo, also what somebody else marked.

**200** `{ "athleteId": "…", "handled": null }`: the alert is back on the next read. The same when it was undone already.
**409 `changed`**: somebody marked it again since (`handled` is in the body): read again. 400 / 403 / 404 / 503 as above.

Nothing is sent to anybody by any of these.

Stored in `app_settings`, key `norunhandled:<person>` (as `askclosed:`): no migration. It goes when the person is deleted.
