# Why members leave

Switch `member_lifecycle`, off by default; off = 404 `feature_off` on all of these routes. Needs the table `member_lifecycle_events` (its SQL is handed over
apart, not in `supabase/migrations`). Tests: `src/__tests__/memberLifecycle.test.ts`. Staff only: the member is never asked, told or shown anything.

## Who

| | admin / super user | academy manager | other staff | everybody else |
|---|---|---|---|---|
| `left`, `undo`, `edit_reason`, `returned` from a leave | every member | academy members | 403 `admin_required` | 403 |
| `paused`, `injured`, `returned` from those | the rules of `PUT /api/athletes/[id]/availability` | same | same | 403 |
| why, and any note | every member | academy members | hidden (null) | 403 |
| the leavers | the club | academy members | 403 `admin_required` | 403 |

Never about yourself (`self`), an admin or a protected address (`protected`), whoever holds a staff role (`staff_role`: take the role off first),
somebody not let in yet (`not_a_member`), or an under-21 (`not_here`; a neutral word on purpose). Viewing as somebody: 403 `view_as`.

## POST /api/admin/members/{id}/lifecycle

`{ "action": "left", "reason": "injury", "note": "...", "effectiveOn": "2026-12-11", "canReturn": "maybe", "returnAfter": "2027-03-23" }`; only `action` is required.

- `reason`: `injury` `time` `moved` `cost` `goal_change` `other_club` `unhappy` `other` `unknown` (`not_a_fit` is still accepted). None = null, counted as missing.
- `effectiveOn`: today, or up to two years back. It becomes `athletes.removed_at`, so the club's numbers read the same day.
- `returnAfter`: only with `canReturn` yes or maybe. Kept and shown; nobody is reminded.
- `left` drops the watch and Strava connections and the push devices, as today's removal does.
- `undo`: 7 days from the recording, and only while that leave is still why they are out. Somebody removed again later, also while out: `nothing_to_undo`.
- `undo` and `returned` write the status and clear the date, nothing else. No connection, role or device comes back: `needsWatchReconnect: true`.
- `returned` by the academy manager: only while a recorded leave is why they are out, else 409 `not_left`. Whom an admin took out only an admin brings back.
- `edit_reason`: send what changes; null clears it. Also adds a reason for somebody an admin took out.

200: `{ ok, state: { status, availability, availabilityFrom?, availabilityUntil?, availabilityReason, removedAt, leftReason }, event, needsWatchReconnect? }`. `event` null = done, but not in the history.
`availabilityFrom` `availabilityUntil` (null = until they say): the days of a break that is on or still ahead (`availability` is then `active`). Its kind is not told. Not of an under-21.

Errors `{ error, code }`: 400 `bad_action` `bad_reason` `bad_note` `bad_effective_on` `bad_can_return` `bad_return_after` `nothing_to_change` · 403 above and `academy_only` ·
404 `not_found` · 409 `already_left` `not_left` `is_left` `no_change` `already_active` `nothing_to_undo` `undo_expired` `deleted_account` `changed` (read again) ·
500 · 503 `migration_pending` (no table yet, nothing written).

## GET /api/admin/members/{id}/lifecycle

`{ tenure: { since, months, basis, endedAt }, state, events: [{ id, kind, reason, note, canReturn, returnAfter, effectiveOn, actorName, backfilled, createdAt }], historyAvailable, leaveDetails: "visible" | "hidden", undoUntil }`.
`kind`: `left` `reason_edited` `undone` `returned` `removed` `paused` `injured`. An injury, and the return that ended it, only for whoever may see it
(`lib/athletes/injury-right`). `tenure` is null for an under-21.

## GET /api/admin/leavers?from=&to=

Israel dates, both included, at most five years; default the last 365 days.
`{ range, scope: "club" | "academy", total, reasonsAvailable, reasonsHidden: null | "small_group" | "migration_pending", reasons: { counts: [{ reason, n }], missing }, medianTenureMonths, undated,`
`people: [{ id, name, academy, groupName, leftOn, recordedAt, recordedBy, backdated, reason, reasonMissing, note, canReturn, returnAfter, tenureMonths, undoUntil, source }] }`

Not in it, and not counted: admins, test accounts, deleted accounts, under-21s. An academy manager with fewer than 4 people gets no split.
`undated`: out, and nobody knows since when.

## Where they came from

One place: the member's own newest join request (`signup_requests.intake`). `heardFrom` is their answer (the form, or `POST /api/onboarding/heard`);
an admin's word is kept beside it as `staffSource` and is the one shown. When nobody said, the door on the request is it, with `via: "signup"`: `invite` (`channel`) or `strava` (`source`). No migration. Apple is not written on a request, so it is never read.

- `GET /api/admin/members/{id}/acquisition`: admin, and the academy manager about an academy member.
  `{ available, canEdit, acquisition: { source, via: "staff" | "signup", note, referredBy: { id, name } | null, setBy, setAt } | null }`. `canEdit` false without a join request.
- `PATCH` the same, admin only: `{ source, note?, referredById? }`. `source`: `friend` `social` `web` `event` `org` `invite` `strava` `apple` `other` `unknown`. Errors: 400 `bad_source` `bad_note`
  `bad_referrer` · 403 `admin_required` `view_as` `not_here` · 409 `no_request` `deleted_account`.
- `GET /api/admin/member-sources?from=&to=`: `{ range, scope, joined, available, sources: [{ source, joined, stillMembers, active }], notRecorded }`. `active` = a run in the last 14 days.

## Added to older answers, only with the switch on for whoever reads

- `GET /api/admin/people`: `tenureMonths` `tenureSince` `tenureBasis` (not for an under-21).
- `GET /api/admin/onboarding-funnel`, each club person: `sla` (`ok` `warn` from 24 h, `late` from 72 h) `channel` `decidedBy` `olderThan60Days`; `slaHours` at the top.
- `GET /api/admin/registrations` and `/api/admin/join-requests`, each request: `olderThan60Days`. Marked only, nothing is closed.

## Privacy

Notes are read by these routes only, never logged, and blanked when the account is deleted (also with the switch off).
