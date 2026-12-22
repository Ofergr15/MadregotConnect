# Pace band as a setting — `/api/pace-band*`

Owner decision 13.12 (F1). Flag **`pace_band_setting`**, club scope, **default off**. Migration **416**
(`pace_band_settings`, run after merge).

The **pace band** is how far a run's pace may sit from the plan's target pace and still count as
on target. It is used by every plan-vs-execution and adherence scorer (run score ring, verdict
direction, rep hits, block verdicts, the coach's compliance tables).

| | flag off (today) | flag on |
|---|---|---|
| band | one club number: `academy_settings.tolerances.paceSec`, **±10 s/km** by default | per runner, most specific wins: **trainee > pack > club > default ±2 s/km** |
| who sets it | academy manager, in academy settings | trainee: their coach (or staff) · pack: that pack's leader (or staff) · club: an admin |
| routes below | 404 `feature_off` | live |

All routes: JWT identity (`Authorization: Bearer`), 401 without a session. Error body is
`{ error, code }`. Writes are refused while an admin views the app as someone (403 `view_as`).
`secPerKm` is a **whole number of seconds per km, 0..30**; `0` is a real setting ("exactly the target").
`null` in a PUT clears that layer, and the next layer down applies.

## What the app must change when the flag is on

The band is no longer one number. Anywhere the app assumes ±10 must read the band from the server:

- **Run detail (segments route)** — `GET /api/academy/segments` already returns `tolerances.paceSec`;
  with the flag on that field **is the runner's resolved band**. The app reads it today
  (`RunDetailSource.swift:239`) but falls back to `?? 10`; the fallback should be `?? 2` once the
  flag is on (or read `GET /api/pace-band`).
- `RunV3LapTargetChart.tolerance` defaults to `10` (`RunDetailV3Charts.swift:200`) — pass the
  server's value always.
- `ScoreExplain.swift` wording ("±10 שנ׳ לק״מ", comment at line 12) — print the value and its source
  (`source` below): "±2 שנ׳ לק״מ · הגדרת הדבוקה".
- Academy settings editor (`AMRules.swift:52/207/228`) edits `academy_settings.tolerances.paceSec`.
  With the flag on that number no longer grades pace (distance / duration / HR still do). The club
  band is `PUT /api/pace-band/club`.
- Local fallbacks that use `d.tolerance` (`RunDetailV3Logic.swift:636-657`, `RunIntervals.swift:106`,
  `RunOverviewTab.swift:180/241`, `RunAnalysisTab.swift:171`) are fine as long as `d.tolerance` is
  the server's value.

## GET /api/pace-band[?athleteId=\<uuid\>]

The band that applies to one runner and where it came from. No `athleteId` = the caller.
Your own band, or staff (admin / coach / academy coach); anyone else 403 `forbidden`.

```json
{
  "athleteId": "…",
  "secPerKm": 4,
  "source": "pack",
  "packId": "…",
  "layers": { "trainee": null, "pack": 4, "club": 3 },
  "available": true,
  "defaultSecPerKm": 2,
  "maxSecPerKm": 30
}
```

- `source`: `"trainee" | "pack" | "club" | "default"`. Show it to the runner: "הטווח שלך ±4 שנ׳ לק״מ ·
  נקבע ע״י מוביל/ת הדבוקה".
- `available: false` = migration 416 not pasted yet; everyone resolves to the default.
- 400 `athlete_required` (staff account with no athlete row and no id) / `invalid_athlete`, 404 `not_found`.

## GET · PUT /api/pace-band/club

- GET (staff): `{ "scope": "club", "secPerKm": 3 | null, "available": true, "defaultSecPerKm": 2, "maxSecPerKm": 30 }`
- PUT (admin / owner only; a coach gets 403 `admin_required`): body `{ "secPerKm": 3 }` or `{ "secPerKm": null }`
  → `{ "scope": "club", "secPerKm": 3, "defaultSecPerKm": 2, "maxSecPerKm": 30 }`

## GET · PUT /api/pace-band/pack/:id

A leader of **that** pack (`pack_leaders`) or staff; anyone else 403 `forbidden`. 404 `not_found`
for an unknown pack, 400 `invalid_pack` for a non-uuid.

- GET: `{ "scope": "pack", "id": "…", "name": "Group 2", "secPerKm": 4 | null, "clubSecPerKm": 3 | null, "available": true, … }`
  (`clubSecPerKm` is what applies when the pack's own value is cleared; null there means the default 2.)
- PUT: `{ "secPerKm": 4 }` / `{ "secPerKm": null }` → `{ "scope": "pack", "id": "…", "secPerKm": 4, … }`

A pack leader is a runner: setting the band tells them nothing about how a teammate ran.

## PUT /api/pace-band/trainee/:id

The owner, an admin (primary or extra role), an academy manager, or one of that trainee's own
paired coaches who holds the `academy_coach` role (ROLE-AUDIT S4, 22.12). A club `coach` and an
academy coach of other trainees 403 `not_your_trainee`; a runner, a pack leader or the trainee
themself 403 `staff_required`. Read the result back with `GET /api/pace-band?athleteId=`.

- body `{ "secPerKm": 1 }` / `{ "secPerKm": null }` → `{ "scope": "trainee", "id": "…", "secPerKm": 1, … }`

## Errors

| status | code | when |
|---|---|---|
| 400 | `invalid_band` | `secPerKm` not a whole number 0..30 and not null |
| 401 | — | no session |
| 403 | `view_as` / `admin_required` / `forbidden` / `staff_required` / `not_your_trainee` | see each route |
| 404 | `feature_off` | flag off — hide the feature |
| 503 | `unavailable` | migration 416 not pasted (PUT only) |

## Before switching it on

`npx tsx ./scripts/replay-pace-band.mts` (read-only, SELECTs only) grades last week's planned runs
under today's band and under each runner's resolved band and prints / writes the difference per
runner, per pack and in total. `--club N` simulates a club value.

Server: `src/lib/pace-band/` (resolve.ts pure, server.ts reads, routes.ts bodies, replay.ts).
Tests: `src/__tests__/paceBand.test.ts`.
