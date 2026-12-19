# Q-208 / Q-220: one plan week, one target, no drafts for members

**What the member sees:** השבוע and the profile print the same plan km for the same week, and neither shows a
plan the coach has only saved as a draft. Findings: `design/findings/q208-q220-km-mismatch.md` (ops-plan), section 3.

**No new route, no flag, no migration.** Additive fields only; every gate is unchanged.

## `GET /api/dashboard/weekly`: `weekTarget`

```json
{ "…": "every existing field, unchanged", "weekTarget": { "min": 24, "max": 32 } }
```

`weekTarget` is `{ min, max } | null`: `weekTargetRange` over the displayed week's plan cut to the CALLER's lane
(their own academy row as written), one-day sessions merged in (`lib/plans/lane-breakdown.ts`). `min` = prescribed
sessions at the short end, `max` = every session (offered ones included) at the long end. `null` with no plan, or
when the lane read failed: keep using `weekTotalMax`, which stays the whole plan's ceiling for older builds.

## `GET /api/athletes/[id]/stats`: `planKm`, `planKmMax`, `planKmWeek`

`planKm` / `planKmMax` are the same band's `min` / `max` (same computation), so for the same week and lane
`weekTarget.min == planKm` and `weekTarget.max == planKmMax`.

## One week rule

`/api/athletes/[id]/stats` (`planKmWeek.planWeekStart`) and `/api/feed/my-week` (`weekStart`) now follow
`getDisplayWeekStart`, like `/api/dashboard/weekly`: from Saturday 20:00 Israel all three are next week's.

## Drafts

The profile's plan km drops draft rows for a non-staff reader (and in the owner's `?as=member` preview), exactly as
`/api/dashboard/weekly` does. The week story, weekly summary and week card are the runner's and never read a draft.
