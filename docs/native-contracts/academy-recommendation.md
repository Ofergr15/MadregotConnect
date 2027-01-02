# Where to put an applicant, and under which coach

A suggestion on the applicant's card (Ofer, 2.1.2027). Nothing is written from it, and its button only fills in the card: accepting is as before.
No AI, no health answer, no migration. The app shows it behind `native_mgmt_applicant_decide`.

`GET /api/academy/candidates` adds `recommendation` to each candidate who still waits, **for whoever runs the academy alone** (manager, admin).
Absent = an older server, another caller, or something it rests on was not read: show nothing, never "not enough data".

`GET /api/admin/join-requests` adds the same object as `academyRecommendation`, only where `suggestion.kind` is `academy`, and only for an approver who runs the academy too.

```json
{ "kind": "pack", "code": "fits_pack", "track": "teams", "packId": "…", "packTitle": "A1", "coachId": "…", "coachName": "…",
  "certainty": "check", "check": ["estimated"], "marathonSec": 12301, "reason": "חצי מרתון ב-1:38:20 שווה בערך למרתון 3:25, בתוך היעד של הדבוקה." }
```

| `kind` | `code` | |
|---|---|---|
| `pack` | `fits_pack` | TEAMS. `coachId` null = the pack has no coach yet |
| `pack` | `slowest_pack` | slower than every pack: the slowest one, always with `check: ["slower_than_packs"]` (Ofer, 2.1.2027: above 4:00 is A6, "כדאי לבדוק") |
| `coach` | `online_coach` | ONLINE: the fixed coach, no pack |
| `none` | `no_result`, `no_pack_goals`, `no_online_coach`, `no_track`, `under_21` | everything but `track`, `reason` and maybe `marathonSec` is null |

- `check`: `estimated` (from a race shorter than a marathon), `near_limit` (between two packs' ranges; for a pack with a limit alone, within 2% of a pack's time). Empty with `certainty: "clear"`.
- `track`: what staff chose, else what they asked for.
- **A pack's time** is read from its name, then its line (`purpose`), then the goal it was created with: a range, "3:05-3:10" (A1 to A6 as Ofer gave them, 2.1.2027), or a limit, "SUB 3:20", "סאב 3:20" or "מרתון עד 3:20". Written any other
  way it is not a limit, and the pack is never suggested. `packs[].goalSec` (and `fromSec`, with a range) says what was read. The slower time is the limit: 3:12 is A2, and faster than every range is the fastest pack. The pack of the injured is never suggested.
- **The fixed coach**: `onlineCoachId` in `PUT /api/academy/settings` (the academy manager): an athlete id, or null. Somebody who no longer coaches is suggested to nobody.

Pinned by `src/__tests__/recommendPlace.test.ts`, `academyCandidatesNotRead.test.ts` and `joinRequestDecision.test.ts`.
