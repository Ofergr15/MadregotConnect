# Why members leave, and where they came from

Server side of mgmt-v5 leave-flow. Flag `member_lifecycle` (default off; off = 404 `feature_off` on all of these).
Migrations: `458_member_lifecycle.sql`, then `461_member_leave_sources.sql`. **Both are files only, not run.**
Tests: `src/__tests__/memberLeaveSources.test.ts`, `memberLifecycleRoute.test.ts`.

**The flag does not cover two things.** `olderThan60Days` on `registrations` and `join-requests` appears as soon as this is deployed, also with the flag off. And once 461 is in,
every new sign-up is stamped with where it came from, also with the flag off (nothing shows it until the flag is on).

Staff only. The member is never asked for a reason and never sees one, nor the note or the source.

## Who may do what

| | admin / super user | academy manager | club coach, academy coach | pack leader, runner | signed out |
|---|---|---|---|---|---|
| Record `left`, `undo`, `edit_reason`, `returned` from left | every member | **academy members only** | 403 | 403 | 401 |
| `paused`, `injured`, `returned` from a pause | yes | yes | yes | 403 | 401 |
| See that somebody left (GET lifecycle) | yes | yes | yes | 403 | 401 |
| See **why**, and any free note | every member | academy members only | hidden (`null`) | 403 | 401 |
| `GET /api/admin/leavers`, `/api/admin/member-sources` | the club | academy members only | 403 | 403 | 401 |
| Read one member's source | every member | academy members only | 403 | 403 | 401 |
| Set one member's source | yes | 403 | 403 | 403 | 401 |

An admin viewing as somebody reads as that person and never writes (403 `view_as`, or `view_as_read_only` from the
session). Nobody records their own leave (`self`), or that of an admin or a protected address (`protected`); an academy
manager also not that of a staff member (`protected`).

## Codes

- `reason` for a leave, in the form's order: `injury` `time` `moved` `cost` `goal_change` `other_club` `unhappy` `other` `unknown`.
  `not_a_fit` is accepted from older clients; do not offer it. `goal_change` and `unhappy` need 461.
  A pause keeps the list of `docs/native-contracts/member-lifecycle.md`.
- `source`: `friend` `social` `web` `event` `org` `invite` `strava` `apple` `other` `unknown`. The approval form offers the first five, `other` and
  "without a source" (send `unknown`). `invite`, `strava` and `apple` are the door of a sign-up; draw them, do not offer them.
- The form asks for text with `other`; the server does not insist on it.

## POST /api/admin/members/{id}/lifecycle

```json
{ "action": "left", "reason": "injury", "note": "ברך, חוזרים אחרי הקיץ", "effectiveOn": "2026-12-11", "canReturn": "maybe", "returnAfter": "2027-03-23" }
```
Only `action` is required: `left` · `undo` · `edit_reason` · `returned` · `paused` · `injured`.
`effectiveOn` for a leave: today (default) or up to two years back, never the future. `returnAfter`: a future date, up to two years, only with
`canReturn` `yes` or `maybe`. No reminder is sent; the date is only stored and returned.

200:
```json
{ "ok": true,
  "state": { "status": "removed", "availability": "active", "availabilityReason": null, "removedAt": "2026-12-11T10:00:00.000Z", "leftReason": "injury" },
  "event": { "id": "6f…", "kind": "left", "reason": "injury", "note": "ברך, חוזרים אחרי הקיץ", "canReturn": "maybe", "returnAfter": "2027-03-23",
             "effectiveOn": "2026-12-11", "actorName": "דנה", "backfilled": false, "createdAt": "2026-12-23T08:10:00Z" } }
```
- `left` without a reason stores `unknown` and counts as **missing**. Sending `"reason": "unknown"` is an answer and does not.
- `undo`: within 7 days of the recording, and only while that leave is still why they are out: somebody who came back and was then removed by an admin is not undone (`nothing_to_undo`).
  The member is as before the leave, with no gap. `event.kind` is `undone`. Later use `returned`.
- `edit_reason`: for somebody who is out; send only what changes (`"note": null` clears it). `event.kind` is `reason_edited`. The earlier row stays in the history.
- `undo` and `returned` from left also send `"needsWatchReconnect": true`: the leave disconnected Garmin, Strava and the push devices.
- A `reason` sent with `undo` or `returned` is ignored.
- `event` null on a 200 (`undo`, `returned`, a pause) = the change was made and its history row was not saved.
  For `left` and `edit_reason` that is a 500 `history_not_saved`: send the same again and it completes, also when the member is already out.

Errors, `{ "error": code, "code": code }`:

| | |
|---|---|
| 400 | `bad_action` `bad_reason` `bad_note` `bad_effective_on` `bad_can_return` `bad_return_after` `nothing_to_change` |
| 403 | `staff_required` `admin_required` `academy_only` `self` `protected` `view_as` |
| 404 | `not_found` `feature_off` |
| 409 | `already_left` `not_left` `is_left` `no_change` `already_active` `nothing_to_undo` `undo_expired` `deleted_account` `changed` (somebody else changed this member meanwhile: read again) |
| 500 | `history_not_saved` |
| 503 | `migration_pending`: nothing was written |

## GET /api/admin/members/{id}/lifecycle

As in `docs/native-contracts/member-lifecycle.md`, plus:
```json
{ "leaveDetails": "visible", "undoUntil": "2026-12-30T08:10:00.000Z" }
```
`leaveDetails: "hidden"` = this caller may not read why: `state.leftReason`, and `reason` / `canReturn` / `returnAfter` of a `left` or `reason_edited` event, are null,
and so is every `note`. Draw the row locked. `undoUntil` null = no undo button.

## GET /api/admin/leavers?from=2026-01-01&to=2026-12-23

`from` / `to`: Israel dates, both included, at most five years; default the last 365 days. The same two parameters drive `member-sources`. A bad range is 400 `bad_range`.
```json
{ "range": { "from": "2026-01-01", "to": "2026-12-23" }, "scope": "club", "total": 7,
  "reasonsAvailable": true, "reasonsHidden": null,
  "reasons": { "counts": [ { "reason": "injury", "n": 2 }, { "reason": "time", "n": 1 }, { "reason": "moved", "n": 2 }, { "reason": "cost", "n": 0 } ], "missing": 2 },
  "medianTenureMonths": 8, "undated": 0,
  "people": [ { "id": "1111…", "name": "יואב שחר", "academy": false, "groupName": "דבוקה 2", "leftOn": "2026-12-02",
      "recordedAt": "2026-12-03T07:00:00Z", "recordedBy": "דנה", "backdated": true, "reason": "injury", "reasonMissing": false, "note": null,
      "canReturn": "yes", "returnAfter": "2027-03-02", "tenureMonths": 5, "undoUntil": "2026-12-10T07:00:00.000Z", "source": "friend" } ] }
```
(`counts` always lists every reason; shortened here.)
- `scope` `academy` = an academy manager's answer.
- `reasonsHidden: "small_group"`: fewer than 4 people and the caller is not an admin. `reasons` is null: say "fewer than 4, not split". The rows still carry a reason,
  because that manager may read each one; do not count them into a chart.
- A leaver is somebody who is out now. Not counted: a cancelled leave, a member who came back, a deleted account, a test account, and somebody taken out before they ever got in.
- A member an admin removed (People, the entry queue) is in the list with `reason: null`, `reasonMissing: true`. `edit_reason` completes it.
- `undated`: out, but nobody knows since when. They are in no range.

## GET /api/admin/member-sources?from=…&to=…

Members who joined in the range (the tenure date), by source. Counts only.
```json
{ "range": { "from": "2026-10-01", "to": "2026-12-23" }, "scope": "club", "joined": 14, "available": true,
  "sources": [ { "source": "friend", "joined": 6, "stillMembers": 6, "active": 5 }, { "source": "social", "joined": 3, "stillMembers": 3, "active": 2 } ],
  "notRecorded": { "joined": 5, "stillMembers": 4, "active": 2 } }
```
`active` = a run in the last 14 days; null when the runs could not be read. `notRecorded` = nobody recorded a source: every member from before the collection started. Never guessed.

## GET / PATCH /api/admin/members/{id}/acquisition

PATCH, admin only; replaces what was there: `{ "source": "friend", "note": "מהעבודה", "referredById": "2222…" }` (`referredById` only with `friend`). Both answer:
```json
{ "available": true, "canEdit": true,
  "acquisition": { "source": "friend", "via": "staff", "note": "מהעבודה", "referredBy": { "id": "2222…", "name": "נועה" }, "setBy": "דנה", "setAt": "2026-12-23T08:12:00Z" } }
```
`acquisition: null` = not recorded. `via: "signup"` = stamped at the sign-up. Errors: 400 `bad_source` `bad_note` `bad_referrer`, 403, 404, 409 `deleted_account`, 503 `migration_pending`.
After an approval, send the source here with the `athleteId` that the approval returned.

**At sign-up** nothing new is asked. A new request is stamped with the answer to "how did you hear about us" when there is one (a club member → `friend`, Instagram / Facebook → `social`,
a race → `event`, the rest → `other`), else with its door: invite link, verified Sign in with Apple, Strava sign-in, website. A request from the app with none of these is not stamped.
Academy form applicants are not stamped either.

## Old join requests

`olderThan60Days: boolean` on each request of `GET /api/admin/registrations` and `GET /api/admin/join-requests`, and on each club person of
`GET /api/admin/onboarding-funnel` (flag on). There `lifecycle` is null for an approver who is not staff, and its `reason` for a leave for one who is not an admin. True only while the request waits. Needs no migration and closes nothing.

## Before the migrations

| | neither | 458 only | 458 + 461 |
|---|---|---|---|
| `left`, `returned` | 503 | works, with 458's reasons | all |
| `undo`, `edit_reason`, `canReturn`, `returnAfter`, `goal_change`, `unhappy` | 503 | 503 | all |
| leavers | the list, `reasonsAvailable: false` | list + reasons, `source` null | all |
| member-sources | `available: false`, `joined` is right | same | all |
| one member's source | `available: false`, `canEdit: false`; PATCH 503 | same | all |
| a sign-up | exactly as today | same | stamped |
| `olderThan60Days` | works | works | works |

## Privacy

The notes are read by these routes only. They are never in a log (errors log the code alone, because a database error repeats the row), a push, analytics or an export.
Deleting an account blanks them; the reason codes and dates stay for the counts.
