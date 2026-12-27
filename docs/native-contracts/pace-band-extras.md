# Pace band extras — overrides, pack members, last 3 runs (G11)

Builds on `pace-band.md` (PR #583). Three **read-only, staff-only** views over the stored layers
(trainee > pack > club > default ±2). Flag **`pace_band_setting`** (club scope, default off).
**No migration** — they read `pace_band_settings` (416) and existing tables.

Server: `src/lib/pace-band/extras.ts`; routes under `src/app/api/pace-band/`. Tests:
`src/__tests__/paceBandExtras.test.ts`.

**מה המשתמש רואה:** הצוות רואה מי משנה את טווח הקצב של המועדון (דבוקות ומתאמנים), את הטווח שחל על כל חבר בדבוקה ומאיפה הוא מגיע, ולכל מתאמן את 3 הריצות האחרונות — הציון לפי הכלל הישן (±10) מול הציון לפי הטווח הנוכחי.

Common to all three:

- `Authorization: Bearer` (JWT). Error body `{ error, code }`.
- **Who:** staff (`isStaff`) or the super user. Anyone else — a pack leader included — 403 `staff_required`.
  `trainee/:id/last-runs` is narrower (ROLE-AUDIT S4, 22.12): the owner, an admin, an academy manager, or
  that trainee's own `academy_coach`; any other staff (a club coach included) 403 `not_your_trainee`.
- `secPerKm` is whole seconds per km, 0..30. `source` is `"trainee" | "pack" | "club" | "default"`.
- `available: false` = migration 416 not applied: no stored layers, everyone resolves to the default.
- Every response also carries `defaultSecPerKm: 2, maxSecPerKm: 30`.
- Nothing is written (no match, no lap cache, no setting).

| status | `code` | when |
|---|---|---|
| 401 | — | no / bad session |
| 403 | `staff_required` | not staff |
| 403 | `not_your_trainee` | last-runs only: staff, but not the manager line or this trainee's academy coach |
| 400 | `invalid_pack` / `invalid_athlete` | the `:id` is not a UUID |
| 404 | `feature_off` | flag off (checked first) |
| 404 | `not_found` | no such pack / no such athlete in the club |
| 500 | `internal` | anything else |

## a. `GET /api/pace-band/overrides`

Who overrides the club band: every pack and every trainee with a stored layer. A stored row for a
pack or athlete that no longer exists (or is not in the club) is left out — nobody is graded by it.

```json
{
  "club": { "secPerKm": 3 },
  "packs": [
    { "packId": "00000000-0000-4000-8000-000000000903", "name": "Group 3", "secPerKm": 5, "members": 4 }
  ],
  "trainees": [
    {
      "athleteId": "00000000-0000-4000-8000-000000000007",
      "name": "מאיה פרידמן",
      "packId": "00000000-0000-4000-8000-000000000902",
      "packName": "Group 2",
      "secPerKm": 4
    }
  ],
  "available": true,
  "defaultSecPerKm": 2,
  "maxSecPerKm": 30
}
```

- `club.secPerKm: null` = no club layer (everyone without a pack/trainee layer gets the default 2).
- `packs[].members` = how many club members are in that pack (the band applies to those without a
  trainee layer of their own). `packs` and `trainees` are sorted by name (Hebrew collation).
- A trainee's `secPerKm` here is **their own layer**, which always wins for them.

## b. `GET /api/pace-band/pack/:id/members`

A pack's members, each with the band that grades them now and the layer it came from.

```json
{
  "packId": "00000000-0000-4000-8000-000000000902",
  "name": "Group 2",
  "packSecPerKm": null,
  "clubSecPerKm": 3,
  "members": [
    { "athleteId": "00000000-0000-4000-8000-000000000007", "name": "מאיה פרידמן", "secPerKm": 4, "source": "trainee" },
    { "athleteId": "00000000-0000-4000-8000-000000000005", "name": "יעל ברק", "secPerKm": 3, "source": "club" }
  ],
  "available": true,
  "defaultSecPerKm": 2,
  "maxSecPerKm": 30
}
```

- `packSecPerKm` / `clubSecPerKm`: the stored layers (null = not set), for the header line.
- `members` sorted by name; `[]` for an empty pack.

## c. `GET /api/pace-band/trainee/:id/last-runs`

The trainee's **last 3 planned runs** (newest first), each scored twice through the same grader as
`GET /api/plan-execution` and `scripts/replay-pace-band.mts` (`gradeTwice`, lib/pace-band/replay.ts):

- `before` — the **old rule**: the club's `academy_settings` tolerances (`oldSecPerKm`, ±10 by default),
  i.e. what every run is graded with while the flag is off;
- `after` — the trainee's **current effective band** (`band`).

Only runs matched to a plan count (an unplanned run scores nothing under either band); the newest
40 runs are searched. Fewer than 3 planned runs → fewer rows; none → `runs: []`.

```json
{
  "athleteId": "00000000-0000-4000-8000-000000000007",
  "name": "מאיה פרידמן",
  "packId": "00000000-0000-4000-8000-000000000902",
  "band": { "secPerKm": 4, "source": "trainee" },
  "oldSecPerKm": 10,
  "runs": [
    {
      "activityId": "00000000-0000-4000-8000-000000005018",
      "date": "2026-12-06",
      "workoutName": "ריצה קלה 10 ק״מ",
      "before": { "score": 100, "direction": "on_target", "status": "graded" },
      "after": { "score": 92, "direction": "too_fast", "status": "graded" },
      "verdictChanged": true
    }
  ],
  "available": true,
  "defaultSecPerKm": 2,
  "maxSecPerKm": 30
}
```

- `date` is the run's Israel-local day (`YYYY-MM-DD`).
- `score` is 0..100 or `null` (not gradable); `direction` and `status` are the plan-execution
  verdict's (`ExecutionDirection`, `ExecutionSummary.status`).
- `verdictChanged` = `before.direction !== after.direction`.
- A tighter band never raises a score: `after.score ≤ before.score` whenever the band is ≤ the old one.

## Screen states (all three)

| state | show |
|---|---|
| loading | row skeletons |
| `available: false` | "טווח הקצב עוד לא הופעל בשרת" — lists empty, every band ±2 default |
| empty (`packs` + `trainees` empty / `runs: []`) | one quiet line: "אין חריגות מטווח המועדון" / "אין ריצות מתוכננות אחרונות" |
| 404 `feature_off` | hide the entry point |
| 403 | hide the entry point (not staff) |
| 500 / network | error line + retry |
