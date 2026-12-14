# GET + POST /api/packs/{id}/leaders

**מה המשתמש רואה:** איש צוות משבץ מוביל לדבוקה (או מסיר אותו) ישירות מהאפליקציה, במקום לשלוח את השם לעופר או לרועי.

The staff path of native `r-pack-leader-empty` (`PackLeaderNoLeaderView.assignCard`). Today that card says
"עוד אי אפשר לשבץ מוביל מהאפליקציה" and the branch calls nothing; this is the route it can wire later.

- **Flag:** `pack_leader_status` (default off), resolved for the caller's athlete row (club scope for a staff
  account without one). Off → `404 { code: "feature_off" }`.
- **Auth:** `Authorization: Bearer <supabase jwt>`. **Staff only** (`requireStaffCaller`) → a runner, a pack
  leader included, gets `403 { code: "staff_required" }`. View-as → `403 { code: "view_as" }`.
- A pack may have several leaders (`pack_leaders` key = pack + athlete), so the write is per person.

## GET — who leads the pack now

`GET /api/packs/{id}/leaders`, no body. The same gate and flag as the POST (staff only, `pack_leader_status`),
and the same 200 body as below, so the staff screen can show the current leaders before changing them.
View-as may read (it is not a write). A pack with no leaders answers `leaders: []`.

Errors: `403 staff_required`, `404 not_found` (no such pack, or not a uuid), `404 feature_off`, `503 unavailable`
(migration 215 not pasted). No `400`: there is no body.

## POST request

```json
{ "athleteId": "uuid", "leader": true }
```

`leader: true` adds them (idempotent); `leader: false` removes them (removing a non-leader is a no-op, 200).

## Response 200 — the pack's leaders (GET), or after the write (POST)

```json
{
  "pack": { "id": "uuid", "name": "דבוקה 2", "groupIndex": 2 },
  "leaders": [ { "athleteId": "uuid", "name": "אלה", "inPack": true } ]
}
```

`inPack: false` = the leader runs in another pack (allowed; show it so staff notice). Sorted by name.

## POST errors

| status | code | when |
|---|---|---|
| 400 | `bad_request` | body is not `{ athleteId: uuid, leader: boolean }` |
| 400 | `invalid_athlete` | `leader: true` for someone who is not an active member of this club |
| 404 | `not_found` | no such pack |
| 404 | `feature_off` | flag off |
| 503 | `unavailable` | `pack_leaders` missing (migration 215 not pasted) |

## After a write

The leader's own `GET /api/packs/mine` lists the pack with `role: "leader"`, and `GET /api/packs/{id}/leader-status`
opens for them (no more 403 → "no leaders yet" empty state). The pack chat picks the leader up on its next open
(`lib/packs/thread-server.ts` syncs membership from `pack_leaders`).

## Youth groups (Y8, 14.12)

A youth group = any group a live U21 youth athlete (`athletes.is_youth`) is in. Its leader is the **youth coach** (lib/youth/coach-role.ts), so on a youth group:

- only an **admin** (or the super user) may add or remove a leader → otherwise `403 { "code": "admin_only" }` (a failed youth read counts as a youth group);
- only a **staff** account can lead it → an adult runner is `400 { "code": "youth_group_staff_only" }`.

Every other pack: unchanged.
