# GET + POST /api/packs/{id}/leaders

**מה המשתמש רואה:** איש צוות משבץ מוביל לדבוקה (או מסיר אותו) ישירות מהאפליקציה, במקום לשלוח את השם לעופר או לרועי.

The staff path of native `r-pack-leader-empty` (`PackLeaderNoLeaderView.assignCard`). Today that card says
"עוד אי אפשר לשבץ מוביל מהאפליקציה" and the branch calls nothing; this is the route it can wire later.

- **Flag:** `pack_leader_status` (default off), resolved for the caller's athlete row (club scope for a staff
  account without one). Off → `404 { code: "feature_off" }`.
- **Auth:** `Authorization: Bearer <supabase jwt>`. GET: any **staff** member; a runner, a pack leader included, gets
  `403 { code: "staff_required" }`. POST: an **admin** or the super user only, for every pack (25.12) → any other staff
  account gets `403 { code: "admin_only" }`. View-as → POST `403 { code: "view_as" }`.
- A pack may have several leaders (`pack_leaders` key = pack + athlete), so the write is per person.

## GET — who leads the pack now

`GET /api/packs/{id}/leaders`, no body. The same flag as the POST (`pack_leader_status`), open to any staff member,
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

**Saved, list not read (POST only).** The change was saved and the read after it failed: still 200, with
`"leadersRead": false`. `leaders` is then not the pack's list: it holds only the person who was just added, and is empty
after a removal. Say "saved" and read the list again with GET. The field is absent when the list was read. (It used to be
a 500, though the change was saved.) `leaders` is always an array: 46.25 and later take an answer without one for a failure.

## POST errors

| status | code | when |
|---|---|---|
| 400 | `bad_request` | body is not `{ athleteId: uuid, leader: boolean }` |
| 400 | `invalid_athlete` | `leader: true` for someone who is not an active member of this club |
| 403 | `admin_only` | staff, but not an admin |
| 404 | `not_found` | no such pack |
| 404 | `feature_off` | flag off |
| 500 | `not_logged` | the log line could not be written; the change was put back |
| 503 | `unavailable` | `pack_leaders` missing (migration 215 not pasted) |

Every real change is one line in the permissions log (`GET /api/admin/access`, admins only): who, when, whom, which pack,
before and after. A repeated add or remove changes nothing and logs nothing.

## After a write

The leader's own `GET /api/packs/mine` lists the pack with `role: "leader"`, and `GET /api/packs/{id}/leader-status`
opens for them (no more 403 → "no leaders yet" empty state). The pack chat picks the leader up on its next open
(`lib/packs/thread-server.ts` syncs membership from `pack_leaders`).

## Youth groups (Y8, 14.12)

A youth group = any group a live U21 youth athlete (`athletes.is_youth`) is in. Its leader is the **youth coach** (lib/youth/coach-role.ts), so on a youth group:

- only a **staff** account can lead it (a failed youth read counts as a youth group) → an adult runner is `400 { "code": "youth_group_staff_only" }`.

Every other pack: any active club member can lead it.
