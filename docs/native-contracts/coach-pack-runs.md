# GET /api/coach/pack-runs

The day's workout of a whole pack, for the coach's "the pack against the plan" page. Staff only; `native_pack_vs_plan` (off by default): 404.

`?pack=<groups.id>&date=YYYY-MM-DD` (both required; anything else 400)

```json
{ "date": "2026-12-29", "pack": "<groups.id>",
  "runs": [{
    "athleteId": "…", "activityId": "…", "startTime": "2026-12-29T06:10:00Z",
    "distanceM": 14200, "durationSec": 3900,
    "workoutName": "…", "ownPlan": false, "paceSec": 10,
    "steps": [{ "index": 1, "type": "interval", "graded": true, "plannedPaceMin": 233, "plannedPaceMax": 233,
                "plannedDistanceM": 3000, "plannedDurationSec": null, "plannedRepeats": 3, "actualPace": 234 }],
    "laps": [{ "distance": 1003, "duration": 235, "wktStepIndex": 1 }] }] }
```

- `steps` and `laps` have the shape of `watchSteps.steps` (`/api/academy/segments`) and of the stream's laps, so the app reads them with the same parser.
- Empty `steps` = the watch did not mark which part each lap was. The run is named, and nothing is concluded from it.
- One run per runner: the one with marks, else the longest. Who has no run, or no workout that day, is not in the list.
- `ownPlan`: graded against the runner's own week. Not compared with the pack.
- `startTime` is the runner's wall clock: read as written.
- An error is an error (500), never an empty list. `Cache-Control: private, no-store`.
