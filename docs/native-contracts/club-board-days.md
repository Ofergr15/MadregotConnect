# Club board: `groupDayKm` + `lastWeek`

Additive fields on `GET /api/groups/leaderboard`, the club board. No server flag: the fields are always sent. Every existing field is unchanged.
Native draws them (stacked day bars + the Monday "new week" line) only when `native_club_day_bars` is on (default off, client-only switch).
Gate: same as before, any verified member (`resolveVerifiedCaller`). The board is cached ~2 min and is club-wide.
Pinned by `src/__tests__/clubBoardGroupDayKm.test.ts` and `docs/contracts/ios-routes.json` (`groups.leaderboard`).

```jsonc
{
  // …leaderboard, leaderboardByStreak, leaderboardByRuns, leaderboardMonthly, leaderboardByEvents,
  //   groupLeaderboards, weekStart, monthStart: unchanged
  "groupDayKm": {                         // pack id → 7 numbers, km (one decimal), MONDAY first
    "g1": [15, 0, 0, 0, 0, 0, 0],         // this activity week (weekStart … weekStart+6)
    "g2": [0, 0, 8, 0, 0, 0, 0]
  },
  "lastWeek": {                           // the previous activity week, for the Monday "new week" line
    "weekStart": "2026-11-30",            // Monday
    "weekEnd": "2026-12-06",              // Sunday
    "totalKm": 37.1,                      // whole club, members without a pack included
    "groupKm": { "g1": 12, "g2": 21.1 },  // pack id → km; packs with 0 are left out
    "groupDayKm": { "g1": [12, 0, 0, 0, 0, 0, 0], "g2": [0, 0, 0, 0, 0, 0, 21.1] }
  }
}
```

- **Who counts:** the same members as `groupLeaderboards`: active, approved, no test accounts, opted-out members included (aggregates only, no names). So a pack's seven bars add up to the sum of its `groupLeaderboards` rows' `distanceKm`.
- **What counts:** runs only (strength is excluded, same as `distanceKm`). A day is the run's own wall-clock day (`activityLocalDateStr`).
- A pack with no km this week is **absent** from `groupDayKm`. Draw it as seven zeros.
- **Monday line:** use `lastWeek` while this week is still empty (e.g. `lastWeek.groupKm[packId]` as the reference line).
- A test-account caller gets `groupDayKm: {}` and a `lastWeek` with zeros and empty maps, the same as the other boards for them.
