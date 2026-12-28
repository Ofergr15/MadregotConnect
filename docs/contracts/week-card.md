# Weekly summary card: server contract for the native client (task 222)

Test: `src/__tests__/weekCardContract.test.ts` (pins the exact shape). Needs a session (`Authorization: Bearer <Supabase JWT>`), else 401.

## `GET /api/week-story/card[?weekStart=YYYY-MM-DD][&week=plan][&athleteId=]`

- **One ACTIVITY week, Monday–Sunday** — the week the watch, the Sunday recap push and the summary count. `weekStart` must be the **Monday**; a Sunday key, junk or a future week → 400 `{ error }`.
- **`week=plan` → a Sunday–Saturday week** (owner, 23.12.2026). `weekStart` must then be the **Sunday** (a Monday → 400), `weekEnd` is the Saturday, `dayKm` starts on **Sunday**, `vsPlan.planWeek` equals `weekStart`, and the answer has `"weekStartsOn": "sunday"` beside `card`, also when `card` is null. `/api/week-story/compare` and `?mode=summary` follow the same rule; the summary then shows from Saturday 19:00 through Sunday. Tests: `src/__tests__/weekPlanRoutes.test.ts`.
- No `weekStart` → the last closed activity week, at any hour.
- Self only. `athleteId` is honoured for staff; a runner who sends one still gets their own card.
- `{ card: null }` = no qualifying run that week (or not a club member). Show nothing, not zeros.
- `Cache-Control: private, no-store`.

```jsonc
{ "card": {
  "v": 1,                                  // bumped on any breaking change
  "weekStart": "2026-11-16", "weekEnd": "2026-11-22",
  "km": 41.1, "runs": 3, "seconds": 13700, "paceSeconds": 333,   // paceSeconds: number|null
  "dayKm": [8, 12, 0, 0, 21.1, 0, 0],      // 7 entries, MONDAY first
  "lastWeekKm": 30,                        // number|null
  "vsPlan": {                              // null = no plan published
    "planWeek": "2026-11-15",              // the plan week (SUNDAY) the share is read against
    "share": 0.91,                         // capped at 1.5
    "sessionsDone": 3, "sessionsPlanned": 4,   // number|null
    "missed": [{ "dayOfWeek": 6, "plannedKm": 4 }],  // 0 = Sunday
    "plannedKm": 45, "ranKm": 41.1         // number|null, both or neither: the plan week's days (Sunday–Saturday); null = the plan has only times
  },
  "best": {
    "longestRun": { "day": "2026-11-20", "km": 21.1 },     // object|null
    "fastestKm": { "day": "2026-11-17", "seconds": 280 },   // object|null — no run had splits
    "dayStreak": 2, "weekStreak": 2        // weekStreak 9 reads "9 or more"
  },
  "group": {                               // null = no group, or the group had < 4 runners
    "groupId": "…", "name": "קבוצה 2", "runners": 4,
    "avgKm": 32.8, "medianKm": 35.6,       // over members who ran, never names or others' km
    "myKm": 41.1, "myRank": 1, "vsAvgPct": 25   // myRank/vsAvgPct: number|null
  },
  "trend": { "avg4Km": 7.5, "deltaPct": 448, "direction": "up" },   // all nullable; ±10% = "steady"
  "highlight": { "kind": "fullPlan", "text": "…", "biggestInWeeks": 0 }   // biggestInWeeks: number, N = biggest week in N weeks, 0 = not; the "bigWeek" line needs 8+. `text` unchanged (older builds parse it)
} }
```

Built only from `loadWeekSummary` (summary + best of the week, #258) and `loadWeekCompare` (#293), so it cannot disagree with `?mode=summary` or `/api/week-story/compare`. If the comparison read fails the card still ships, with `group: null` and an all-null `trend`.

**Adding** a field is safe for shipped builds; **renaming, removing or retyping** one is not — bump `v` (`WEEK_CARD_VERSION` in `src/lib/week-story/ios-card.ts`).
