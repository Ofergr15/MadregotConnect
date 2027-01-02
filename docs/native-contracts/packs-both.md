# The packs and the levels on one page (item 160)

Staff only. Every switch is off by default and only an admin turns it.

| Switch | What it opens |
|---|---|
| `packs_both` | the routes below, and `tellRunner` on `POST /api/admin/pack-move`. Off = 404 |
| `native_packs_both` | the app's page. Without `packs_both` it has nothing to show |
| `academy_sees_club_injured` | whoever runs the academy also gets the names of the club's injured runners. Not named in `/api/features/me` to anybody but an admin |

None of them gives a right. Who manages packs 1-3 is `packs.manage` (`packs-manage.md`), who runs the levels is the academy manager, and a coach has their own trainees.

## GET /api/admin/packs-both

```json
{
  "goals": "ready",
  "club": {
    "names": true, "total": 54,
    "packs": [{ "id": "…", "n": 1, "name": "…", "marathonGoal": "SUB 2:30", "goal": "…", "goalVersion": 3, "count": 14, "people": [{ "id": "…", "name": "…", "isAcademy": false }], "notShown": 0 }],
    "noPack": { "count": 2, "people": [], "notShown": 0 },
    "injured": { "people": [{ "name": "…" }] },
    "may": { "move": true, "outAndIn": true, "goal": true }
  },
  "academy": {
    "scope": "academy",
    "bands": [{ "id": "…", "bandNumber": 4, "name": "…", "meaning": "…", "goal": null, "goalVersion": 0 }],
    "members": [{ "athleteId": "…", "name": "…", "status": "active", "band": { "id": "…", "bandNumber": 4, "name": "…" }, "groupId": null, "groupName": null, "hasTest": true }],
    "injured": { "people": [] },
    "may": { "move": true, "goal": true }
  }
}
```

- `club` or `academy` null = this account has no part in it. `{ "unread": true }` = not read, and the other one stands. Neither read = 500. No part in either = 403 `packs_manage_required`.
- `academy.members` is the whole academy, for whoever runs it and, since 2.1.2027, for its coaches too (the owner: they check where everybody is before a week goes out). For a coach each
  row has `mine`: false = another coach's trainee, to read and not to move (the move is refused, `not_yours`). `injured` stays of their own trainees alone. `scope` is always `academy` now.
- `goals`: `none` = there is no table yet (`supabase/drafts/pack_staff_goals.NOT-RUN.sql`): no goal row on the screen. `unread` = say so. In both, `goal` and `goalVersion` are absent.
- `club.names` false = numbers alone, for an academy manager without `academy_manages_club_packs`: no `people`, `noPack` or `goal`.
- `notShown` = club people an academy manager is not shown there: a number, with no names and no reason.
- `may.outAndIn` false = no move out of every pack, and none for somebody who is in none (`between_packs_only`). Say it before the press.
- `marathonGoal` and `meaning` are what the runners see. This page does not change them.
- `inactiveBand` instead of `band` = a level that was closed while they were in it.
- `injured`: absent = this caller is not told of it. Names alone, and only of those surely 21. Of the academy: by the rule of `injury_staff_only`, so absent while it is off.
- No address, phone, birth date, pain or health.

## PUT /api/admin/packs-both/goal

`{ "kind": "pack" | "level", "id": "…", "goal": "…" | null, "version": 3 }` → `{ "ok": true, "goal": "…", "version": 4 }`

One line, up to 120 characters. `version` is the one that was shown, 0 for none. 409 `goal_changed` with `goal` and `version`: somebody wrote another since, nothing was saved. 409 `goal_no_table`. 403 `packs_manage_required`: a pack takes `packs.manage` `all` or `academy_and_packs`, a level takes the academy manager. Each save is a row with who and when. **No runner gets the goal in any answer.**

## The moves

- Between packs: `POST /api/admin/pack-move`, as before. `tellRunner: false` = no message to the runner; `notifiesRunner` is then false in the answer. With `packs_both` off it is 409 `tell_choice_off` and nothing moves. Absent = as before.
- Between levels: `PUT /api/academy/trainee-setup` with `fromBandId`, as before. Nobody is told.

## /api/admin/packs-both/watch

After a move from pack to pack: the days of this week that the watch doesn't have as the pack the runner is in.

- `GET ?athleteId=` → `{ "behind": [3, 5], "notUpdated": [6], "known": true }`, 0 = Sunday. Nothing is sent. Ask some seconds after the move: the move's own send runs after its answer.
- `POST { "athleteId" }` → `{ "sent": [3], "behind": [5], "notUpdated": [6], "known": true }`: the days of `behind` alone, to this person alone, by the same send as the move. Again when nothing is behind = nothing goes.
- `behind`: another pack's workout is there, and sending again replaces it. `notUpdated`: another pack's workout on a day this pack doesn't run, or a day only this pack runs; sending again changes nothing.
- `known: false`: of a day it is not known what the watch has (a send that has not ended, a workout of the week that never arrived, two copies of one session on Garmin, a workout that is of no pack's copy with no move that explains it). Empty lists then do NOT mean that the watch is right. Absent = read it as false.
- 503 `unread` = nothing is known. Who may: whoever could move this person.
