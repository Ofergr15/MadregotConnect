# Member lifecycle, slice 1 (server)

Flag `member_lifecycle` (default off, resolved per caller). Migration `458_member_lifecycle.sql` (paste by hand).
Staff only: nothing here reaches a member. Spec: LIFECYCLE-SPEC §7.

**Changed by the leave flow (23.12), see `docs/contracts/member-leave-sources.md`:** the academy manager records leaves of academy members; why somebody left and
every note are null for other staff; `undo` and `edit_reason`; more leave reasons; a leave dated in the past sets `removedAt` to that day.

## POST /api/admin/members/{id}/lifecycle

Request: `{ "action": "left" | "paused" | "injured" | "returned", "reason"?: Code, "note"?: string (≤280), "effectiveOn"?: "YYYY-MM-DD" }`

`Code` = `moved` · `time` · `injury` · `cost` · `other_club` · `not_a_fit` · `unknown` · `other`.

200:
```json
{ "ok": true,
  "state": { "status": "active|removed", "availability": "active|paused|injured", "availabilityReason": null, "removedAt": null, "leftReason": null },
  "event": { "id": "…", "kind": "left", "reason": "moved", "note": null, "effectiveOn": "2026-12-22", "actorName": "…", "backfilled": false, "createdAt": "…" },
  "needsWatchReconnect": true }
```
`needsWatchReconnect` only on `returned` from left (leaving drops the Garmin / Strava connection and push devices).

Who: `left` and `returned` from left = admin / super user, and the academy manager for academy members. `paused`, `injured`, `returned` from a pause = any staff.

Errors (`{ error, code }`): 400 `bad_action` / `bad_reason` / `bad_note` / `bad_effective_on` · 403 `staff_required` / `admin_required` /
`self` / `protected` / `view_as` · 404 `not_found` / `feature_off` · 409 `already_left` / `is_left` / `no_change` / `already_active` ·
503 `migration_pending` (nothing written).

## GET /api/admin/members/{id}/lifecycle

```json
{ "tenure": { "since": "2026-01-06", "months": 11, "basis": "approved_at|created_at|academy_joined_on", "endedAt": null },
  "state": { "…": "as above" },
  "events": [ { "…": "as above, newest first, at most 50" } ],
  "historyAvailable": true }
```
Any staff. Before 458: `events: []`, `historyAvailable: false`.

## Additive fields (flag on; off = the answer as before)

- `GET /api/admin/onboarding-funnel`: top level `slaHours: { warn: 24, late: 72 }`; each `journey.club.people[]` gains
  `sla: "ok" | "warn" | "late" | null` (green / amber / red; only while the request waits for a staff decision),
  `channel`, `decidedBy: { name, at } | null`, `lifecycle: { availability, leftAt, reason } | null`. `source` was already there.
- `GET /api/admin/people`: each person gains `tenureMonths`, `tenureSince`, `tenureBasis`.
