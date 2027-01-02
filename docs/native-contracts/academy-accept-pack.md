# Accepting to the academy: the track, then a pack and its coach, or a coach

`PATCH /api/academy/candidates { id, action: 'accept', … }`, the same route and gate as before. No switch, no migration.

| Field | |
|---|---|
| `track` | `teams` or `online`, asked first. TEAMS: a pack, and its coach follows. ONLINE: a coach (`coachIds`, needed), no pack to choose; the coach never comes from a pack. Saved on the account as `PUT /api/academy/online/track` saves it. Absent = as before |
| `bandId` | the pack they go into, from `packs` of the GET (5 to 9, or `n` from 10 on: show `name`). null = no pack for now. Absent = as before |
| `coachIds` | absent = the coach of the pack. Send it when another coach was chosen for this person |
| `keepCoach: true` | the coach chosen here is the pack's from now on. Only for a pack that has none |

The answer adds `packName`. Refusals, before anybody is let in: 400 `pack_invalid | u21_member`, 409 `online_not_injured`, 403 `pack_not_yours`.

`GET /api/academy/candidates` adds `packs: [{ id, n, name, purpose, coachId?, injured? }]` (absent = an older server; with `notRead: ['packs']` = not read), and on each candidate
`track: { asked, staff }` (`teams | online | null`; absent = an older server, which ignores `track`),
`level: { asked, staff }` (what the form asked for, and what staff chose on the card; 4 is an answer from before 2.1.2027, and no such pack is offered: say it, never mark one) and `bandId`, the pack they are **in** now. Three different things: never show `asked` as if it was set.

Moving somebody to a pack later brings the pack's coach only in TEAMS: a trainee of ONLINE keeps the coach they have.

Pinned by `src/__tests__/packCoach.test.ts`.
