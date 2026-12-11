# Weekly wellness summary (Garmin-card style): steps, stress, daily calories — PLAN

Status: **plan only.** Nothing in this document is wired up. The only live change in the PR
that carries it (T94) is storing the sleep score that `getSleepData` already returns.
Migration `405_athlete_wellness_daily_scores.sql` adds `sleep_score`, `steps`,
`calories_total` and `stress_avg` to `athlete_wellness` (all nullable, `IF NOT EXISTS`).
It **needs the owner's OK and is not to be applied** as part of this PR.

## What exists today

- `athlete_wellness` (migration 123): one row per `(athlete_id, date)` with `sleep_seconds`,
  `resting_hr`, `source`, `fetched_at`. A night is filed under the morning you wake up.
- `GET /api/cron/wellness` (05:40 UTC, `maxDuration = 300`) runs `sweepWellness`
  (`src/lib/wellness/sweep.ts`):
  - every `status = 'active'` athlete with `garmin_auth`, in `rotateAfter(cursor)` order;
  - per athlete, **one Garmin call per missing night** in the last `LOOKBACK_DAYS = 7`;
  - up to `WELLNESS_BACKFILL_PER_RUN = 5` academy trainees get a 30-night deep pass
    (about 30 calls each, so up to ~150 extra calls a run);
  - stops at `SWEEP_BUDGET_MS = 270 s` (`lib/cron/budget.ts`) and saves a cursor, so whoever
    was not reached goes first tomorrow. Calls are **serial** (one in flight at a time),
    each with a 20 s timeout (`OUTBOUND_TIMEOUT_MS.garmin`).
- The sleep answer (`sleep-service/sleep/dailySleepData`) carries
  `dailySleepDTO.sleepScores.overall.value` (0-100). As of T94 it is parsed
  (`parseSleepPayload`, 0 and out-of-range → null) and upserted as `sleep_score`, with a
  retry without the column while 405 is not pasted (`upsertWellnessRows`). It also carries
  `dailySleepDTO.avgSleepStress` — stress **during sleep only**, free, not stored yet.

## Where each number comes from (garmin-connect 1.6.2, checked in `node_modules/garmin-connect`)

The library has exactly one daily-wellness method that matters here besides `getSleepData`:
`getSteps(date)`. Everything else goes through its generic `gc.get(url, { params })`, which
uses the same OAuth2 session (and the same auto-refresh) as the typed methods.

| Metric | Library method | Endpoint | Notes |
|---|---|---|---|
| Steps | `getSteps(date)` | `GET connectapi.garmin.com/usersummary-service/stats/steps/daily/{d}/{d}` | Returns `totalSteps` for one day. The URL is a **range** (`/{start}/{end}`), so through `gc.get` one call returns all 7 days. `getSteps` itself throws "Can't find daily steps" when the day is absent. |
| Daily calories (total kcal) | none | `GET connectapi.garmin.com/usersummary-service/usersummary/daily/{displayName}?calendarDate={d}` | `totalKilocalories` (= active + BMR), plus `activeKilocalories`, `bmrKilocalories`. **The same answer also has `totalSteps` and `averageStressLevel`**, so this one call covers all three metrics. Needs the account's `displayName` (`getUserProfile()` → `displayName`, one call). |
| Stress (day average) | none | `GET connectapi.garmin.com/wellness-service/wellness/dailyStress/{d}` | `avgStressLevel`, `maxStressLevel`, plus the 3-minute stress array (a heavy payload we would throw away). Only needed as a fallback: `usersummary/daily` already has `averageStressLevel`. |

Endpoints other than the steps one are not exposed by the library and are **not verified
against a live account** in this PR (no code calls them). The first implementation step is a
one-off read of each for one consenting account, recording the field names, before any
column is written.

Garmin's `-1`/`-2` "no data" stress values, `0` steps on a day the watch was not worn and a
`totalKilocalories` equal to bare BMR (watch not worn: Garmin still credits resting calories)
must all be stored as **null**, never as a number — the same rule `parseSleepPayload` applies,
because a zero averages into the week as a real day.

## Recommended fetch: one `usersummary/daily` call per missing day

**Day, not night.** Steps, calories and stress belong to a calendar day and are only complete
after it ends. At 05:40 UTC on day `T` the last complete day is `T-1`, so the window is
`T-1 … T-7` (the sleep window is `T … T-6`). A day counts as "missing" while `steps` is null;
like the nights, a day with nothing is re-asked until it leaves the window.

**Extra calls per member per night:**

| Case | Calls | Why |
|---|---|---|
| Steady state (watch syncs daily) | **+2** | 1 `getUserProfile` (displayName) + 1 `usersummary/daily` for `T-1` |
| displayName cached (see below) | **+1** | just `T-1` |
| First run / phone a day late | +2 … +8 | profile + up to 7 days |
| Member who never wears it by day | +8 every night | profile + 7 empty days, until they age out — same weakness the night sweep already has |

Caching `displayName`: it never changes for an account. Store it once (a nullable
`garmin_display_name` column, or inside the `garmin_auth` JSON at connect time — not by
rewriting the encrypted blob from a cron). Until then it is one extra call per member per run.

**Alternative (library-only, no displayName):** `stats/steps/daily/{T-7}/{T-1}` = **1 call for
the whole week's steps**, + `dailyStress/{d}` per missing day for stress, + no total kcal at all.
Cheaper for steps alone (1 call), worse once stress is wanted, and it cannot do calories.

## Load estimate

Let `N` = active athletes with `garmin_auth`, `t` = mean Garmin latency (serial). The current
sweep, steady state, costs about `N × (1 + 6·p) + 150` calls, where `p` is the share of members
whose watch records no night (they are re-asked all 7 nights, every night) and 150 is the
worst-case deep-pass allowance.

The recommended addition costs `N × (2 + 7·q)` (`q` = share with no daytime data; `N × (1 + 7·q)`
with the displayName cached).

Worked numbers, `p = q = 0.2`, `t = 0.8 s` (to be replaced by the real `N` and the latency
from one instrumented run — not measured in this PR):

| N | today (calls / s) | + daily summary (calls / s) | together | fits 270 s? |
|---|---|---|---|---|
| 50  | 260 / 208 s | 170 / 136 s | 430 / 344 s | **no** in one run |
| 100 | 370 / 296 s | 340 / 272 s | 710 / 568 s | **no** — today's sweep alone is already at the edge |
| 150 | 480 / 384 s | 510 / 408 s | 990 / 792 s | **no** |

On its own, the day pass (`3.4·N` calls) fits a 270 s run up to about **N ≈ 100** at 0.8 s a
call (≈ 80 at 1 s); with `displayName` cached (`2.4·N`) up to **N ≈ 140** (≈ 110 at 1 s).

**Conclusion: do not add these calls to the existing `/api/cron/wellness` run.** The night
sweep would lose its own budget to them, and `rotateAfter` would just push whole members to
the next night. Give the daily summary **its own cron** (e.g. `/api/cron/wellness-daily` at
06:10 UTC) with its own 270 s budget, its own cursor key in `app_settings`
(`wellness_daily_cursor`) and the same `rotateAfter` resume, so a cut-short run costs a day of
lag, never a lost member. Cache `displayName` first: it is the single biggest saving (1 of 2
steady-state calls).

**Garmin rate limits.** Garmin publishes none for `connectapi` with consumer OAuth tokens.
Per account the load is tiny (≤ 9 calls a night). The risk is per source IP: all members share
Vercel's egress. Keeping the sweep serial (about 1 call/s) is the main guard. On a 429:
count it as a day error (like `nightErrors`), and after two in a row **stop the pass for this
run** and save the cursor — hammering a throttled IP only lengthens the throttle.

## Fallbacks

- **Column not there yet** (405 not pasted): retry the upsert without the column, as
  `upsertWellnessRows` does for `sleep_score`; check with `isMissingColumn(error, '<col>')`
  per column, so the retry drops the right one.
- **Steps**: `usersummary/daily.totalSteps` → else `stats/steps/daily/{T-7}/{T-1}` (one call
  for the whole week) → else null.
- **Daily calories**: `totalKilocalories` → else `activeKilocalories + bmrKilocalories` → else
  null. Do **not** substitute the sum of activity calories from stored runs: that is exercise
  kcal only and would be labelled as the day's total.
- **Stress**: `usersummary/daily.averageStressLevel` → else `dailyStress/{d}.avgStressLevel`
  → else null. The free `dailySleepDTO.avgSleepStress` is **sleep** stress; show it only as
  such, never as the day's average.
- **Sleep score**: already in the sleep answer; null on 0 (not scored) or a device with no
  sleep score.
- Any single day failing does not cost the others (same as the night loop); a day that keeps
  failing ages out of the 7-day window.

## Who gets it, and which week

- **Strava-only members get none of this.** Strava's API has no steps, sleep, stress or
  resting HR — only activities. Their weekly card shows the activity numbers and no wellness
  block (not zeros, not dashes pretending to be data).
- **The week is Monday–Sunday**, the activity week (`activityWeekStart`, `lib/utils.ts`,
  `MONDAY_WEEK`; `lib/athletes/weekly-volume.ts` is Monday-anchored too). For the card:
  days Monday…Sunday by calendar date; nights by the wake-up date Garmin files them under, so
  "Monday's night" is the Sunday→Monday night. A Sunday-evening summary has Sunday's steps
  only partially (the day isn't over) — show it as "so far" or send it Monday morning.
- Week averages count only days with a value (a null day is "no data", not zero), and say how
  many days they cover ("5 of 7 days").

## Implementation order (when approved)

1. Owner pastes 405 (or a successor with `garmin_display_name`).
2. One-off read of the three endpoints for one account; confirm field names.
3. `GarminClient.getDailySummary(date)` + `parseDailySummary` (null rules above), unit tests.
4. Separate cron with its own budget/cursor; log calls, 429s and duration per run on
   `/dashboard/data-check` like `last-sweep.ts`.
5. Only then the weekly card.
