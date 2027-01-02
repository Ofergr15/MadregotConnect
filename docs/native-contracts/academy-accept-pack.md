# Accepting to the academy: the track, then a pack and its coach, or a coach

`PATCH /api/academy/candidates { id, action: 'accept', … }`, the same route and gate as before. No switch, no migration.

| Field | |
|---|---|
| `track` | `teams` or `online`, asked first. TEAMS: a pack, and its coach follows. ONLINE: a coach (`coachIds`, needed) and no pack: one they were in is taken off. Saved on the account as `PUT /api/academy/online/track` saves it. Absent = as before |
| `bandId` | the pack they go into, from `packs` of the GET (5 to 9, or `n` from 10 on: show `name`). null = no pack for now. Absent = as before |
| `coachIds` | TEAMS and a pack that has a coach: not needed, and the pack's coach is theirs whoever is named here. Otherwise the coach that was chosen |
| `keepCoach: true` | the coach chosen here is the pack's from now on. Only for a pack that has none |

The answer adds `packName`. Refusals, before anybody is let in: 400 `pack_invalid | u21_member`, 409 `online_no_pack` (ONLINE and a `bandId`), 403 `pack_not_yours`.

`GET /api/academy/candidates` adds `packs: [{ id, n, name, purpose, coachId?, injured? }]` (absent = an older server; with `notRead: ['packs']` = not read), and on each candidate
`track: { asked, staff }` (`teams | online | null`; absent = an older server, which ignores `track`),
`level: { asked, staff }` (what the form asked for, and what staff chose on the card; 4 is an answer from before 2.1.2027, and no such pack is offered: say it, never mark one) and `bandId`, the pack they are **in** now. Three different things: never show `asked` as if it was set.

Ofer, 2.1.2027: a pack is opened, gets its coach, and then receives runners. One coach takes the whole pack, and a coach has **no limit of trainees**: show how
many they have, never "5 of 8". ONLINE is in no pack: a coach and a plan of their own.

**Placed ahead (2.1.2027).** Whoever runs the academy may put an applicant who still waits in a pack (`POST /api/academy/packs/:id/people`, or `PUT /api/academy/trainee-setup`): the pack's
coach is theirs, nobody is let in and nobody is told. `GET /api/admin/packs-both` lists them with `waiting: true` and "(מחכה לאישור)" in `name`: to the manager always, to a coach once they have
a pack. An accept with no `bandId` (an app up to 64) goes into that pack with its coach, whoever it names; `bandId: null` still says no pack. Their coach is told at the acceptance.
While they wait, `coachName` of the candidate is "coach · pack".

Pinned by `src/__tests__/packCoach.test.ts`.
