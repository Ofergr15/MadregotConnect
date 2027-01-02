# A request for the club, straight into the academy

Somebody asked for packs 1-3 and staff put them in the academy instead. No switch, no migration. For whoever may approve requests **and**
manages the academy (super user, admin, or an approver who is the academy manager). Anybody else: 403. Refused while viewing as somebody.

| | |
|---|---|
| `GET /api/admin/registrations/to-academy` | `{ coaches: [{ id, name }], packs: [{ id, n, name, purpose, coachId?, injured? }], mayOpen }` |
| `POST /api/admin/registrations/to-academy` | `{ id, track?, coachIds, bandId?, shownEmail? }` → `{ ok, status: 'approved', athleteId, coachName, packName, paired, emailed }` |

- `track`: `teams` or `online`, asked first: the same rule as in academy-accept-pack.md. ONLINE always needs `coachIds`.
- `id`: the request, as in `registrations/approve`. `coachIds`: one or more; none = the coach of the pack (`coachId`), and a pack with none is 400 `coach_required`. `bandId`: an academy pack from the GET, or none for now.
- `packs`: the levels 5 to 9 (`n`), and packs that staff opened (`n` from 10 on: show `name`, never the number). `purpose`: the line trainees read, or null. `mayOpen`: this caller may open one
  with `POST /api/academy/packs` (academy-packs.md).
- They get no club pack, so the club's week never reaches them. The academy's own mail goes, and the coaches are told.
- Somebody decided first: 200 `{ ok, alreadyHandled }`. Anything that fails puts everything back, and the request waits again.

Refusals, by `code`, with a Hebrew `message` to show: 400 `coach_required | coach_invalid | pack_invalid | u21_member | bad_request`, 403 `protected`,
404 `not_found`, 409 `request-changed | has_account | removed`. An acceptance that refuses answers as `PATCH /api/academy/candidates` `accept` does.

`GET /api/admin/entry-queue` says `managesAcademy: true` to whoever may do this.

Same change: the level staff chose on an applicant's card (`place`) is now the trainee's pack when the card is accepted.
