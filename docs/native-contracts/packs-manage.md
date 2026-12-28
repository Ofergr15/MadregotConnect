# Managing the club's packs (item 160)

Two switches, both off, both for admins only to turn. No migration. With both off every answer is what it was.

| Switch | What it does |
|---|---|
| `pack_manage_right` | The older pack writes ask one right, `packs.manage`, instead of "is staff". The club's row alone counts. |
| `academy_manages_club_packs` | Adds packs 1-3 to an academy manager's right. Works only with `pack_manage_right` on. May be turned on for one person. **It widens a role: it waits for the owner's own yes.** |

## The right

`GET /api/me/capabilities` → `packs.manage`, for staff, only while `pack_manage_right` is on. Absent = the switch is off: show what you showed before.

| Value | Who | May |
|---|---|---|
| `all` | admin, club coach | everything, as today |
| `academy` | academy manager, academy coach | the pack and the status of academy people. Never a pack itself |
| `academy_and_packs` | academy manager with the second switch | also: see, move, add and take out club people in packs 1-3; write those packs' goal line |
| `none` | anybody while viewing as someone | nothing |

An academy person is somebody in the academy now, or an applicant whose academy form waits.

`packs.move` (POST /api/admin/pack-move) did not change its values. With `academy_and_packs` that route, and approving a request to move, also accept club people in packs 1-3.

## Where it is asked

| Route | `academy` | `academy_and_packs` |
|---|---|---|
| `POST /api/groups`, `DELETE /api/groups` | 403 | 403 |
| `PUT /api/groups` | 403 | `description` alone, packs 1-3 |
| `POST /api/athletes` (an invitation, the public link) | 403 | 403 |
| `PUT /api/athletes` `groupId`, `pendingGroupId` | academy people | also club people, from and to packs 1-3 or no pack |
| `PUT /api/athletes` `status` | academy people | academy people |
| `PUT /api/athletes` `isAcademy` | academy people (so: out of it) | academy people |
| One's own pack | not asked, as today | not asked, as today |
| `POST /api/athletes/update-group` for somebody else | as `PUT /api/athletes` | as `PUT /api/athletes` |

A club person is put into the academy by an admin or a club coach on this route. No screen of the website or the app sends `isAcademy` here. The academy's own way in, `POST /api/academy/members/bulk` `add`, is not part of this right and did not change: whoever is brought in there is an academy person from then on.

When an academy manager moves a **club** person:
- the answers of `PUT /api/athletes` and `update-group` have no `email` key (no answer had a phone). For an academy person, and for an admin or a club coach, the answer is as before.
- `update-group` writes the pack alone: a pause stays, and `weekStartDay` is not read. For everybody else it may make the person active, as before.

Refusals are 403 with a `code`: `packs_manage_required`, `not_in_academy` (a club person), `not_found` (nobody by that id in the club). Nothing is written.
If the switch cannot be read, a write by the academy's staff answers 500 and writes nothing. Admins and club coaches are not asked.

Never by the second switch: a new or deleted pack, a pack's name, paces or marathon goal, leaders, the club's week, pain or health of club people, a club person's status, and club people who are not surely 21 or more.

**Surely 21** (`surelyNotU21`, lib/academy/surely-adult.ts): there is a birth date and it says 21 or more, the youth mark is set to no, and no role is u21. No birth date = not surely, the same as under 21. If the ages cannot be read, the same for every club person. They are not shown, moved, added or taken out by an academy manager, and a request of theirs is not approved by one: 403 with the code any other refusal of that route has. Academy people are not asked about their age, and neither are the actions of an admin or a club coach.

## GET /api/admin/pack-people

For `all` and `academy_and_packs`. 404 `not_found` while `pack_manage_right` is off, 403 `packs_manage_required` for the rest.

```json
{
  "right": "academy_and_packs",
  "packs": [{ "id": "…", "n": 1, "name": "…", "goalLine": "…", "people": [{ "id": "…", "name": "…", "isAcademy": false }], "notShown": 2 }],
  "noPack": [{ "id": "…", "name": "…", "isAcademy": false }],
  "noPackNotShown": 1
}
```

`goalLine` is null when none was written. Names alone: no address, phone or birth date. Not in it: test accounts, people who were not let in yet, and people who left. 

`notShown` and `noPackNotShown`: how many club people an academy manager is not shown there ("לא מוצגים כאן"). A number alone: no names and no reason. For `all` both are absent, and everybody is shown.

## The goal line

`groups.pace_profile.description`, up to 120 characters, as an academy pack's.

- Write: `PUT /api/groups { "id": "…", "description": "…" }`. Longer is cut, null or empty removes it, anything but text is 400 `bad_request`. While `pack_manage_right` is off the field is not read.
- Read: `goalLine` above, and `description` on a pack in `GET /api/groups`, for staff alone and only while the switch is on. Members never get it: whether they should is the owner's choice.
- An edit of the paces keeps the line, with the switch on or off.
