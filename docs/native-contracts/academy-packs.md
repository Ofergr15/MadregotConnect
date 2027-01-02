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
| `POST /api/academy/packs` | `{ name, purpose?, likeId?, injured?, coachId?, people? }` → `{ pack: { id, bandNumber, name, purpose }, people }` |
| `PATCH /api/academy/packs/:id` | `{ name?, purpose? }` → `{ pack }` |
| `DELETE /api/academy/packs/:id` | closes it → `{ closed: true }` |
| `PUT /api/academy/packs/:id/coach` | `{ coachId \| null, from?, people? }` → `{ coach: { id, name } \| null, people: [{ athleteId, ok }] }`. Whoever runs the academy alone |
| `POST /api/academy/packs/:id/people` | `{ people }` → `{ people }`. Also into one of the six levels |

- `name`: one line, 1 to 40. `purpose`: one line up to 120, or null; **the trainees read both**.
- `likeId`: the level whose paces it starts with. Without it, a trainee with no test of their own gets no workout by pace from this pack.
- `people` in: `[{ athleteId, from }]`, up to 100; `from` = the id of the level they were shown in, or null.
- `people` out: `[{ athleteId, ok }]`, and for `ok: false` a `code`: `not_yours`, `not_in_academy`, `changed` (they moved since), `not_saved`, `online_no_pack`, `pack_not_yours`. One refusal does not stop the
  others. `people: null` from the first route = the pack is open and nobody was added.
- PATCH and DELETE: whoever opened it, or runs the academy. Anybody else: 404 `no_such_pack`.
- **Packs 1 to 4 are the club's** (Ofer, 2.1.2027). The academy starts at 5; its old level 4 is not offered when accepting, and whoever runs the academy closes it once it is empty (DELETE, `mayEdit: true`).
- The levels 5 to 9: PATCH for whoever runs the academy alone, so "דבוקה 5" can be "סאב 3:20". DELETE: whoever runs the academy, once it is empty (2.1.2027: the packs A1 to A6 take their place). Their number stays, and
  "דבוקה 5" can be written back on level 5 only.
- DELETE of a pack with people: 409 `pack_not_empty` with `people`, how many.

## The coach of a pack

Ofer, 2.1.2027: staff choose a pack and the coach follows. Each pack and level has one coach or none, and that coach is the
coach of everybody in it, with no limit of trainees.

- In `packs-both`: `academy.coaches: [{ id, name }]`, `bands[].coachId` (null = none yet), `members[].coachIds`, for whoever runs the academy and its coaches. Absent = an older server, or the switch is off. `academy.may.coach: true` = they may set it: whoever runs the academy alone.
- `PUT …/coach`: `from` = the coach that was shown; 409 `coach_changed` with `coachId` = somebody set another since. `people` = who of the pack moves to the new coach with it,
  **as the screen listed them before the press**; nobody else is touched. The coaches are told, the trainees are not. 400 `coach_invalid`, 403 `academy_manager_required`.
  Send everybody in the pack: the coach takes all of it.
- `POST …/packs` with `coachId`: the pack is opened with its coach (whoever runs the academy; 400 `coach_invalid`), and `people` get them. A coach who opens a pack is its coach.
- A move to a pack by whoever runs the academy (`…/people`, `trainee-setup`, `bands`, `members/bulk`) brings the pack's coach, whoever coached them before. The answer of the first two
  says `coach: { id, name }` of whoever is now the pack's coach's. A coach puts nobody in another coach's pack: `pack_not_yours`.

## ONLINE, and the pack of the injured

Ofer, 2.1.2027: **a trainee of ONLINE is in no pack**; they move to TEAMS first. Every route that puts somebody in a pack or level holds to it: here and in `members/bulk` the
person gets `online_no_pack`; `trainee-setup`, `bands` and the acceptance answer 409 with that `code`; `test-analysis` saves without a pack. Moving somebody to ONLINE
(`online/track`, the card's `place`) takes their pack off; the coach stays. Somebody who was in a pack before this rule stays there until they are moved.

`POST … { injured: true }` opens the pack of the injured, and the mark stays under any later name; "פצועים" in the name counts without it. In `packs-both`: `bands[].injured: true`,
and `members[].academyTrack: "online"` (absent = not in ONLINE, or not read): what the staff chose, and with `academy_track_from_form` also what the form asked for.

Refusals: 400 `bad_name | bad_purpose | bad_request | no_such_level`, 403 `view_as_read_only | academy_staff_required`, 404 `not_found` (the switch) `| no_such_pack`,
409 `name_taken | busy | pack_not_empty | no_table`. "דבוקה 2" and "רמה 5" are `name_taken` too: they are read as the club's packs and the six levels.

In `GET /api/admin/packs-both`: `academy.may.open: true` = this caller may open a pack; `bands[].mayEdit: true` = may rename and close this one; `bands[].mayRename: true` = one of the six levels,
and this caller may rename it. Absent = no. A level's `name` that is not "דבוקה N" is shown as written.
