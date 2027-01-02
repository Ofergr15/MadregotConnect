# Packs of the academy that the staff open

Switch `academy_open_packs`, admin-only, **off**. Asked for the signed-in person. Off = every route here answers 404 and `packs-both` says nothing
of it. No migration.

An opened pack is a level beside the six of the registration form (`academy_bands`, `bandNumber` from 10 on): a trainee is in one pack or level at a
time, and what goes by a level goes by it too (the week for one level in `group-weeks.md`, the feed filter, the lists). It is never one of the club's
packs 1-3, so **nobody is sent the club's week by being in one**. Show `name`, never the number.

Who: an academy coach, a club coach, an academy manager, an admin. A coach adds their own trainees alone; whoever runs the academy, every trainee.
Nobody is notified by any of these. All are refused while viewing as somebody.

| | |
|---|---|
| `POST /api/academy/packs` | `{ name, purpose?, likeId?, people? }` → `{ pack: { id, bandNumber, name, purpose }, people }` |
| `PATCH /api/academy/packs/:id` | `{ name?, purpose? }` → `{ pack }` |
| `DELETE /api/academy/packs/:id` | closes it → `{ closed: true }` |
| `POST /api/academy/packs/:id/people` | `{ people }` → `{ people }`. Also into one of the six levels |

- `name`: one line, 1 to 40. `purpose`: one line up to 120, or null; **the trainees read both**.
- `likeId`: the level whose paces it starts with. Without it, a trainee with no test of their own gets no workout by pace from this pack.
- `people` in: `[{ athleteId, from }]`, up to 100; `from` = the id of the level they were shown in, or null.
- `people` out: `[{ athleteId, ok }]`, and for `ok: false` a `code`: `not_yours`, `not_in_academy`, `changed` (they moved since), `not_saved`. One refusal does not stop the
  others. `people: null` from the first route = the pack is open and nobody was added.
- PATCH and DELETE: whoever opened it, or runs the academy. Anybody else: 404 `no_such_pack`.
- The six levels (4 to 9): PATCH for whoever runs the academy alone, so "דבוקה 5" can be "סאב 3:20". DELETE: 404 for everybody. Their number stays, and
  "דבוקה 5" can be written back on level 5 only.
- DELETE of a pack with people: 409 `pack_not_empty` with `people`, how many.

Refusals: 400 `bad_name | bad_purpose | bad_request | no_such_level`, 403 `view_as_read_only | academy_staff_required`, 404 `not_found` (the switch) `| no_such_pack`,
409 `name_taken | busy | pack_not_empty | no_table`. "דבוקה 2" and "רמה 5" are `name_taken` too: they are read as the club's packs and the six levels.

In `GET /api/admin/packs-both`: `academy.may.open: true` = this caller may open a pack; `bands[].mayEdit: true` = may rename and close this one; `bands[].mayRename: true` = one of the six levels,
and this caller may rename it (never close it). Absent = no. A level's `name` that is not "דבוקה N" is shown as written.
