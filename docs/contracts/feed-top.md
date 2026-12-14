# Feed top (task 340): server contract for the native client

Test: `feedTopContract.test.ts`. Fixture (exact body, Saturday 28.11 19:00 Israel):
`fixtures/feed-top.v1.example.json`.

`GET /api/feed/top` with `Authorization: Bearer`. One call for every block the PWA feed draws
above the run cards. No session → 401 `{ error }`. No parameters: the athlete is always the
session's.

## How it is built
Each block is the body of the same route the PWA card calls, run in-process with the caller's
headers, so each route's own gate and privacy rules apply unchanged:
`/api/dashboard/weekly`, `/api/my-watch`, `/api/reminder-config`, `/api/activities?scope=self&athleteId=<me>`,
`/api/feed/highlight`, `/api/week-story`, `/api/stories/weekly`, `/api/wellness`, `/api/feed/celebrations`.
The show/hide rules the cards apply on the client run on the server (`src/lib/feed/top.ts`).
**`null` means "draw nothing"**, the same as the PWA card hiding. A source that fails nulls only
its own block.

## Response (200)
`{ generatedAt, today, goalRace, nextSession, weekWatch, highlight, weekRecap, lastWeek, celebrations }`

- `today`: Israel date `YYYY-MM-DD`.
- `goalRace` (GoalRaceBanner): `{ nameKey, date, days, week, totalWeeks }`. `nameKey` is a key
  in the `dashboard` strings. `week` 0 = the block has not started. `null` from the day after race day.
- `nextSession` (NextSessionCard): `{ weekStart, hasClubPlan, next, doneToday }` or `null` (no
  plan, nothing left and nothing done today, or an academy-only trainee).
  - `next`: `{ date, isToday, session, index, total, tomorrow?, asksRsvp, lineupWeekStart }` or
    `null`. `session` is a `/api/dashboard/weekly` session. `tomorrow` appears only on the evening
    half of a double. With `asksRsvp`, the lineup is
    `GET /api/attendance/lineup?weekStart=<lineupWeekStart>&day=<session.dayOfWeek>`.
  - `doneToday`: `{ session, km, sec, pace, runId }` or `null`. Today's session already run (✓ row).
- `weekWatch` (WeekWatchCard): `{ status, weekStartDate, expected, missing, onWatch, reason,
  fixable, latestSentAt }` or `null`. `status: 'missing'` = the red card (`reason`
  `disconnected` | `failed` | null). `'allSent'` = the small green card, sent only within 36 h of
  `latestSentAt`. The ✕ hides it until a newer `latestSentAt`, stored on the device.
  `null` for Apple, when nothing was sent, or for an academy-only trainee.
- `highlight` (FeedHighlightCard): `/api/feed/highlight`'s `highlight` (`{ week, challenge }`) or `null`.
- `weekRecap`: `true` while the caller's week story is open (`/api/week-story` has a story). The
  highlight card puts the weekly tile in its corner.
- `lastWeek` (WeekSummaryCard): only from Saturday 18:00 to Sunday 10:00 Israel, only when the
  weekly-story gate allows the caller, and only for a week with runs.
  `{ anchor, dismissKey, report, previous, access: { tester, preview } }`. `anchor` is the
  Saturday the report ends on. Key the ✕ on it (`dismissKey` is the PWA's key). `report` /
  `previous` are `Last7Report` (`days[7]`, `from`, `to`, `km`, `seconds`, `runs`,
  `elevation`, `calories`, `paceSeconds`, `sleepSeconds`, `restingHr`). `previous` is the week before.
- `celebrations` (CelebrationStories): `/api/feed/celebrations` as is, `{ today, entries, club }`,
  or `null`. See `feed.md` for `entries[].item`.

## Who gets what
- A staff account with no athlete row gets `goalRace` and `celebrations`. Every personal block
  is `null`, and the personal routes are not called.
- An academy-only trainee (academy, no club group) gets no club-plan cards (`nextSession`,
  `weekWatch`), as the PWA feed does.
- Dismissals (✕) stay on the device, as in the PWA. The server never filters on them.
