# Coach stats: "nothing sent yet" is `deliverySuccessRate: null` + `deliveryCount: 0` (14.12)

**מה רואים במסך:** במועדון שעוד לא שלח אף אימון לשעון, שורת הסטטיסטיקה לא מציגה "0% הגיעו לשעון".

**Same route, no flag, backwards compatible.** `GET /api/dashboard/stats` (`requireStaff`).

## What changed

| field | before | now |
|---|---|---|
| `deliverySuccessRate` | `0` when nothing was ever delivered (looked like "every workout failed") | `null` when nothing was delivered; otherwise 0–100, rounded |
| `deliveryCount` | absent | **new**, number: the deliveries the rate is taken over (all time, the club's athletes). `0` = nothing sent yet |

Every other key is unchanged (`athleteCount`, `totalAthletes`, `groupCount`, `planCount`, `recentPlans`, `recentActivity`).

## Response

```json
{ "athleteCount": 31, "totalAthletes": 36, "groupCount": 3, "planCount": 48,
  "deliverySuccessRate": null, "deliveryCount": 0, "recentPlans": [], "recentActivity": [] }
```

## For the app

- `deliverySuccessRate == null` → leave the delivery part out of the line (no "0%"). `MgmtV3StatsParse` already reads
  `null` as `nil` through `int(...)`, so `MgmtV3ClubStats.deliveryPct` is nil and `line` drops it: no app change needed.
- A real `0` (deliveries sent, none succeeded) is still `0` with `deliveryCount > 0`, and should still show.
- Treat `deliveryCount` as optional: an older server does not send it.

## A number that was not read is `null` (25.12)

`athleteCount`, `totalAthletes`, `groupCount`, `planCount` and `deliveryCount` are `null` when their own read failed (they
were `0`). `deliveryCount: null` also means `deliverySuccessRate: null` is "not read", not "nothing sent yet". The app's
`MgmtV3StatsParse` needs all four counts, so for a missing one it leaves the whole line out, as for a failed request.

Pinned by `src/__tests__/dashboardStatsMonth.test.ts` and `src/__tests__/dashboardStatsUnread.test.ts`.
