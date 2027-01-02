# CLAUDE.md — MadregotConnect

Guidance for Claude Code working in this repo.

> The `CLAUDE.md` in the home directory is about **Kibana** and is irrelevant here.
> This file wins for anything under `MadregotConnect/`.

## What this is

A Next.js 16 app for the Madregot running club. A coach pastes or uploads a weekly
training plan (usually a **Hebrew RTL PDF/image table**); Claude parses it into
structured workouts; the coach reviews/edits; the app pushes them to athletes'
**Garmin** watches. It also syncs completed activities back from Garmin/Strava to
drive dashboards, leaderboards, and academy compliance reporting.

Single-club, single-coach app. Hebrew is the default locale.

## Setup — read this first

**Node 22 is required.** Not a preference:

```bash
nvm use            # reads .nvmrc → Node 22
npm install
npm run check      # typecheck + tests + lint
```

On Node 20.18 the install *appears* to succeed but the test suite dies with
`Cannot find module './rolldown-binding.darwin-arm64.node'`. Cause: vitest 4's
native rolldown binding declares `engines: ^20.19.0 || >=22.12.0`, and npm
**silently skips** optional deps whose engines don't match. If tests suddenly
can't start, check `node -v` before anything else.

| Command | What it does |
|---|---|
| `npm run dev` | Dev server on :3000 |
| `npm run check` | **Run before every commit** — typecheck + test + lint |
| `npm test` | vitest (~9,800 tests / 880 files, ~16 s on an M-series Mac; see `vitest.config.ts` for the two pools) |
| `npm run test:profile` | the suite once, then the slowest files and tests — start here when `npm test` drags |
| `npm run typecheck` | `tsc --noEmit` on an 8 GB heap (the default ~2 GB OOMs since the native server code landed) |
| `npm run lint` | next lint (4 pre-existing warnings, 0 errors) |
| `npm run build` | Production build (~40s) |

`npm run lint` warnings are pre-existing — don't treat them as your regression,
but don't add new ones.

## Architecture map

```
src/
  app/
    api/**/route.ts     491 route files — map in docs/api-routes.md (see "API conventions")
    (app)/              Signed-in shell (layout.tsx: auth gate, Header, tab bar)
      dashboard/**      Coach + athlete UI, all client components
      feed/             The feed — the app's landing page, served at /feed
    (auth pages)        page.tsx, login, join/[token], academy-register, …
  components/           Shared UI (WorkoutEditor, ActivityFeed, Academy*, …)
  lib/
    ai/                 Claude parser + prompt + types  ← accuracy-critical
    garmin/             Garmin client, workout converter, pace math
    academy/            Adherence, benchmarks, segments, weekly report
    supabase/           Clients + hand-written DB types
    utils.ts            cn(), week-start + activity-time helpers, group identity
  i18n/                 next-intl cookie-based locale
messages/{en,he}.json   6212 keys each, currently at parity
supabase/
  schema.sql            ⚠️ ORIGINAL schema only — stale
  migrations/0NN_*.sql  ⚠️ The real schema. Applied MANUALLY in the Supabase SQL editor.
```

### Data model (the parts that matter)

- **`athletes`** is the real user table. `coaches` exists but is mostly legacy — role
  resolution reads `athletes.role` first and only falls back to `coaches`.
  Roles: `admin`, `coach`, `academy_coach`, `core_runner`, `runner`, `viewer`.
- **`role_tab_permissions`** / **`role_mobile_tab_permissions`** drive nav visibility.
  Adding a dashboard tab means seeding both (see `025_academy_coach_role.sql` for the
  `ON CONFLICT (role, tab) DO NOTHING` pattern).
- **`weekly_plans`** — `athlete_id IS NULL` means a group-wide plan; set means an
  individual academy plan.
- **`athlete_activities`** — synced actuals. `weekly_km_snapshots` is a durable rollup.

### Week starts — TWO anchors, and the club is moving to ONE

**Owner's decision, 23.12.2026: km and plan are always counted Sunday to Saturday.** The app
asks for it per request with `week=plan` (`src/lib/week-choice.ts`), and an answer that honours
it carries `weekStartsOn: "sunday"`. **Without the parameter every route still answers the
Monday week**, for the builds already installed and for the website, whose pages don't send it
yet. So both anchors below are live. Don't "fix" either default, and don't put Monday back
under `week=plan`.

- A km route takes the choice from `weekChoiceOf(request)` and passes `startDay` to EVERY
  step: the current week, `fetchWeeklyVolume` (`currentWeekStart` and `startDay` together),
  `activityWeekStart`, `computeWeekStreak`. One step left on Monday reads zero, silently.
- A shared cache needs the choice in its key (`groups/leaderboard`, `coach/roster`).
- `coach/roster` uses `week` for a date, so there the choice is `weekKind=plan`.
- Runs only, and only when asked: `kmWeekPlan` and `strip[].runKm` (`coach/roster`), `weeks[].runKm`
  (`coach/week-km?week=plan`), `cells[].runKm` (`coach/compliance-grid?week=plan`), `lastRunDay`
  (`coach/roster`, `coach/quiet?week=plan`). The fields beside them (`planKm`, `strip[].km`, `done`,
  `doneKm`, the roster's `lastRun`) also count rides.
- Still Monday, waiting for a decision: the streak badges (`lib/badges/award-engine.ts`) and
  the automatic academy mail (`cron/academy-report`). Neither has a request to ask.
- Still Monday, with or without `week=plan`: `athletes/[id]/headline` (`lib/athletes/profile-headline.ts`),
  `me/progress-summary`, the AI coach's tools (`lib/ai-coach/tools.ts`) and the event runner data
  (`lib/events/runner-data.ts`: the 8-week average in `events/[id]/answers` and `/pace-groups`).
- `athletes/[id]/stats` with `week=plan` takes the plan from `planWeekStartOf()`, not
  `getDisplayWeekStart`: the plan must not roll at Saturday 20:00 while the km stay.
- The app's switch is `native_week_sun_sat` (default off). No route reads it.

This has caused real bugs in both directions. `src/lib/utils.ts` is the authority:

- **Plan week = Sunday.** `getPlanWeekStart()` / `planWeekStartOf()` —
  `weekly_plans.week_start_date`, workout dates (`week_start + dayOfWeek`, 0 = Sunday),
  adherence, academy reports, the feed card's weekly *target*.
- **Activity week = Monday** by default, since **2026-09-09**. `getActivityWeekStart()` (for a real
  calendar `Date`) and `activityWeekStart()` (for an `athlete_activities.start_time`
  string) — leaderboards, weekly km, volume charts, streaks, the weekly recap push.

They were merged onto Sunday on 2026-08-21 and **re-split on 2026-09-09**. Why the
re-split: a runner's watch said 180 km for the week and the app said 174.5 for the same
rows, and they reported it as a bug. Both figures were arithmetically correct — that is
precisely the problem. A weekly total nobody can reconcile against the device that
recorded it gets treated as broken, and the club plans in Sun–Sat while every watch
counts Mon–Sun, so the app then said both instead of picking one. On 23.12.2026 the owner
picked Sunday, knowing the total can differ from a watch set to Monday.

**The failure mode this creates is silent, not loud.** Comparing an activity-week key
against a plan-week value type-checks fine and simply never matches — the km read `0`.
A route that shows Monday km next to plan content needs both keys:
`activityWeekOfPlanWeek()` picks the Monday *inside* the plan week — six days of overlap, not
one — and with `week=plan` the plan week is used as it is. `api/academy/me`,
`api/academy/members` and `api/feed/highlight` need neither: they count their km on the plan's
Sunday week for every caller.

Two more things the anchor moves that a grep for the helper won't show: any
`getDay() + 1`-style "how far into the week are we" arithmetic (see `daysElapsed` in
`computeLikeForLikeTrend`), and any cron gated on a weekday. The Sunday 19:00 weekly
recap in `cron/tick` now recaps the week *closing that evening*, not the previous one.

The other trap: a plan day carries only a `dayOfWeek`, and the week
`/api/dashboard/weekly` returns is **not always the week the browser is standing in**
(`getDisplayWeekStart` rolls forward after Saturday 20:00 Israel so athletes can
preview). Turn it into a date with `planDayKey(weekStart, dayOfWeek)` from
`src/lib/plans/workout-parsing.ts` and compare dates — never `d.dayOfWeek ===
new Date().getDay()`. That route also reports `hasPlan: false` for a week with no
plan rather than substituting another week's; check it before rendering anything. It also names the plan's author
as `planCoach: { id, name } | null` (X4), read from the live `weekly_plan_versions` row (`published_by`, else
`created_by`), and only a staff author is named (`src/lib/plans/plan-coach.ts`).

### Activity timestamps are UTC-shaped, not UTC

`athlete_activities.start_time` holds Garmin's `startTimeLocal` (the athlete's wall
clock) in a `TIMESTAMPTZ` column, so Postgres reads it as UTC. Reading it in the
viewer's timezone double-shifts it. **Always** use the helpers in `src/lib/utils.ts`
(`formatActivityTime`, `activityLocalHour`, `activityLocalDateStr`, …) rather than
`new Date(...).toLocaleString()`.

### Group identity has one source of truth

`resolveGroup()` in `src/lib/utils.ts` maps a raw group name to index, display name,
level, and color. Two color schemes previously drifted apart by re-deriving this
inline — don't. Group 1 = green/fast, 2 = yellow/medium, 3 = orange/slow, 4 = teal/slowest.

Coach pace notation: `3:30 (3:40) ((3:50))` — plain = Group 1, single brackets =
Group 2, double = Group 3.

**The fourth pack (2027-01-02, one only).** A plan still has three lists. With four packs whose goals are all readable and different, the
slowest runs pack 3's list (`clubPaceGroupOf`), and its own pace is the triple bracket the reader leaves in the step's text,
`3:40 (3:50) ((4:00)) (((4:10)))`, which every watch prints. In the app its target, and its score, are pack 3's. A fifth pack, or a fourth with no
goal, makes the packs unclear again. It is pack 4 by name and colour (teal) everywhere
(`resolveGroup()` index 3), in a list, a board or a count only when somebody is in it. Where a pack's number chooses a list of the plan or a pace, go
through `listOfIndex()`, never `index + 1`: a fourth list does not exist. What is sent to pack 3 alone reaches pack 4 too. The academy manager may
move people to it like to the other packs. The plan's own editor and tables keep three columns. Pinned by `src/__tests__/fourthPackEverywhere.test.ts`.

**Where a club workout waits for the lap button (owner, 2027-01-02).** The 2 km to the stairs that open a workout, and the last stride before a set, end
when the runner presses, on Garmin and Apple. The stored plan keeps "2 ק״מ" and "3 × 20 שנ׳": `markWaits` (`lib/plans/lap-waits.ts`) says it inside
`withGroupPaces`, and the converters build it. Anything that compares a workout with what was sent must start from `withGroupPaces` / `packWeekForWatch`,
or from `markWaits`. A trainee's own week and the scores are not touched. Pinned by `lapWaits.test.ts`.

### "Did they do the workout" — four engines, not one

A plan day is rarely one thing ("2 km easy, 20 km at 4:25, 8×15 s strides"), so several
separate questions get asked of it and none of them subsumes the others:

| Question | Engine | Evidence |
|---|---|---|
| Did they cover the distance / time? | `assessWorkout` (`academy/adherence.ts`) | the run's totals |
| Did they hit the pace they were asked to run? | `gradePlanBlocks` (`academy/execution.ts`) | a distance/time trace |
| Did they do the reps? | `findPlannedEfforts` (`academy/segments.ts`) | the watch's laps |
| All of it, when a workout drove the watch | `gradeWatchSteps` (`academy/watch-steps.ts`) | the device's own step list + stamped laps |

**The fourth one is evidence where the others are inference, so it goes first** — the
feed badge and the segments route both prefer it and fall back automatically. It only
answers for a run the athlete started as a structured workout (~15% of runs, but that's
the club's quality sessions), and it needs *both* halves to come from the device:

- `athlete_activities.laps[].wktStepIndex` — the step Garmin says each lap was
  (`garmin/laps.ts`).
- `athlete_activities.executed_workout` — the step list that index points into,
  from `GET /activity/{id}/workouts` (`garmin/executed-workout.ts`, migration 095).
  Fetched on the sync when a lap is stamped; `?mode=stream` backfills history; the
  segments route fetches on demand for a run that has neither.

**Never read `wktStepIndex` against our own parsed plan.** It cost a real wrong verdict
twice: a repeat is a flat *marker* step that occupies an index and never runs, so
everything after the first set is numbered one too low (one athlete's Tuesday has three
markers mid-list); and athletes run workouts nobody pushed — one Sunday came off a
single open 22 km step where the club plan has a 2 km warm-up plus a 20 km block, every
index landed in range, and the verdict read "warm-up: 22 km".

**The pace target is usually prose.** 1 workout in 8 carries a machine `SPEED` target;
in the rest the coach writes it in the step's `notes`, in the same bracket notation as
the plan — so `stepPaceBand(step, lane)` runs it through `lanePaceFromNotes`
(`ai/splitGroups.ts`). Strip the notes and most steps stop being gradeable.

`dominantWatchStep()` mirrors `dominantBlock()` and both feed the same one-verdict rule,
so a run cannot pick up two answers. `report.complete` is the separate signal that a
step was never run — the athlete who abandoned a ladder at rep 5 still has an on-target
rep 4, and only the distance row says the session didn't happen.

**A run cut short still gets an answer, from the watch only.** Both functions above skip
a step or block the athlete didn't finish, which on a run that stopped mid-session skips
everything — and that left the club's most obvious defect: a dashed accuracy ring with
the run's 4:45 average printed beside the 4:35 that was asked for and "no comparison" in
the next cell, on a run whose own watch had already marked the 10 km of block it did get
through as on target. So `partialWatchStep()` is consulted **after** both come back empty
(in `resolveDominantPace`), and only from the device's step list — never from the block
search, whose truncated window is "everything from the cursor to wherever the run ended"
rather than a stretch anything named. It answers only for a step that was at least a
third of what it asked for and at least half of what the athlete ran (a stride set is
neither), and it always travels with `paceScope.truncated`, which the card turns into
"that pace is for Run 20km — the 10 km of 20 km you got through". Grading a fragment is
safe *because* distance and duration are two of the three metrics and both collapse on a
short run: the pace can lift the score, never carry it.

**Pace is never the whole-run average.** `assessWorkout`'s pace row only means
anything when one band covers ≥90% of the plan (`computeGradedPaceBand`), and even
then it's wrong for the shape above — the average of a warm-up plus a block is neither
number. `gradePlanBlocks` lays the plan's blocks out on the distance axis and *searches*
for the window of each block's planned length that best fits its band, forward of the
previous block and within a bounded drift (a longer warm-up is a real story; starting
the session 8 km in is not). Three constraints in there each exist because production
data broke without them — an unbounded search located a 2 km warm-up in the jog home,
reps merged across their recoveries into one long "block", and a warm-up written at
session pace became the headline verdict. Don't relax them without re-running a replay.

**A stream's clock is not the watch's clock.** `activity_streams.series.t` runs from
the first sample to the last including every pause, while Garmin's `duration` and
`average_pace` exclude them — measured across one day's 16 streamed runs the gap was
0 to 882 s. `traceFromStream` therefore compresses any sample gap of ≥5 s that covered
≤2 m out of the time axis, which reproduced Garmin's own duration to within a few
seconds on 14 of those 16. This is not cosmetic: three athletes stopped for 97-228 s at
22 km, between the block and the strides, and that pause falls *inside* the 20 km
block's window — so before the fix two of them were told they missed a 4:25 target that
their own lap press puts at 4:23. If a block's pace ever disagrees with the laps for the
same stretch, suspect the time axis first.

- `dominantBlock()` picks the one block a single verdict is about: longest, excluding
  warm-ups, cool-downs, ungraded and truncated blocks. **Both** the feed badge and the
  segments route go through it — the same run must not get two verdicts.
- The trace must start at metre 0. Garmin's first sample sits at 1-3 m, and
  `timeArriving`/`timeLeaving` return null below `d[0]` — which silently killed every
  block verdict on a run that fell far short of the plan, because those are the runs
  where the search has no slack and every window is pinned to the start.
- Reps are not blocks. A 5-minute rep is the rep finder's business, matched by
  *duration* for a timed step (`matchBy`), because a 15 s stride converted to metres
  through its target pace mis-measures anyone who ran it off pace.
- Read stored laps through `normalizeStoredLaps` (`garmin/laps.ts`), never straight off
  the jsonb. Three writers have filled that column (`duration` / `movingDuration` /
  Strava's `moving_time`), and a reader that knows only Garmin's key returns
  zero-duration laps — indistinguishable from a run with no markers.

### When both providers have the same run, Garmin's copy wins — by upgrade

Garmin auto-exports to Strava, so one run arrives twice, and the two copies are not
equivalent: Garmin's carries per-lap `wktStepIndex`, `executed_workout` and a 1 Hz
trace, Strava's carries none of the three. `activity-dedup.ts` is source-blind and
symmetric, so whichever sync ran first used to win permanently — and when Strava won,
the run was stuck with the copy no engine above can read properly. Measured: one
athlete's Tuesday double scored **74** with all six 2 km blocks marked `slower`
(248 s/km, 247, 248, 242, 246, 268) while his own laps put them at 3:34, 3:35, 3:30,
3:30, 3:25, 3:37 — five of six exactly on target — because a 45-point lap trace makes
`bestWindow` land on lap boundaries and swallow a 522 m recovery jog. The teammate who
ran the same session off Garmin scored 100. The segments route's self-repair can't heal
it either: `wantsStamps` needs `garmin_workout_id != null`, which a Strava row never has.

So `garmin/sync-activities` **upgrades the Strava row in place** (`findCrossSourceDuplicate`
returns the row, not a boolean; `twinVerdict` decides insert/upgrade/skip and
`upgradePatch` narrows what an upgrade may write — all three in `lib/activity-dedup.ts`,
so neither rule can drift into the route). Four rules are load-bearing, and
`garminStravaUpgrade.test.ts` pins them:

- **It is an UPDATE, never delete-and-reinsert.** The row id is referenced by kudos,
  comments, feedback, plan matches and `activity_streams`.
- **Upgrade-only: nulls are dropped from the patch.** Garmin's row shape uses null for
  "not reported", so writing it would erase what Strava had — `calories` is the live
  case (Garmin's list row never has it, Strava's detail endpoint does). Empty
  `gps_points` is the same claim and travels with `has_polyline`, or a failed detail
  fetch blanks a map the feed is drawing.
- **`activity_name` and `shoe_id` are never touched.** The name is user-editable
  (`PATCH /api/feed/items/[id]`), and `active_shoe_id` is the shoe they're wearing
  *now*, not for a run from last week.
- **`strava_activity_id` stays.** It is what keeps the Strava sync recognising the run
  so it doesn't insert a second copy — which is also why `needsStravaEnrich`
  (`lib/strava/enrich.ts`) refuses a row whose `source` is no longer `strava`:
  enrichment writes `laps: <Strava laps>` and would undo the upgrade silently.

Nothing about an upgrade notifies (the athlete already heard about this run) and it
doesn't count in `synced`; it's reported as `upgradedFromStrava` and capped at
`UPGRADES_PER_SYNC` (5) per athlete per sync, newest first, since each is 2-4 serial
Garmin calls under the 300 s ceiling and the build loop runs before any write — an
uncapped first sync over a Strava-only history would cost the batch its new runs too.
Strava-only runs still exist and are still kept — this only ever fires when Garmin has
the same run.

### Weekly km comes from the activities, not from `weekly_km_snapshots`

**Nothing displays that table, and nothing should start.** Only the current and previous
week are ever re-snapshotted, so every anchor change leaves the older rows behind. The
Monday→Sunday move on 2026-08-21 left 255 of 359 production rows Monday-keyed and 95
carrying `runs: 0`; the 2026-09-09 re-split back to Monday adds a **third** regime, so
the table now holds a Monday history, three Sunday-keyed weeks in the middle, and
Monday again after — with no column saying which. An axis built from the distinct
`week_start` values present therefore mixes anchors — eight columns for six weeks, three
overlapping their neighbour by six days — and one athlete's steady 175-185 km/week
rendered as
`179.3  72.3  52.2  177.8  0  182.7  174.5  93.3`, two collapses and a rest week they
never took, on the screen a coach uses to judge who is overtrained.

`lib/athletes/weekly-volume.ts` (`fetchWeeklyVolume`) is the one source now, used by
`/api/coach/volume` and `/api/athletes/volume-history`; `profile-stats.ts`'s
`buildKmTable` already did the same thing for the same reason. Two things there are not
optional: the axis is **generated** from the current week backwards (a collected axis
turns a rest week into a missing column), and it **pages** — Supabase caps a select at
1000 rows and reports the truncation as success, while the 25-athlete roster is 2772
activities over 26 weeks and 807 over the 8-week default.

## API conventions

Routes are thin handlers in `src/app/api/**/route.ts`. The established shape:

```ts
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';   // any route reading live DB state
// export const maxDuration = 300;        // only for slow routes (AI parse, cron sync)

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    // ... validate required params → 400
    const supabase = createServerClient();
    const { data, error } = await supabase.from('x').select('*');
    if (error) return NextResponse.json({ error: '...', details: error.message }, { status: 500 });
    return NextResponse.json({ data });
  } catch (error: any) {
    console.error('...', error);
    return NextResponse.json({ error: error.message || '...' }, { status: 500 });
  }
}
```

Notes:
- `createServerClient()` uses the **service-role key and bypasses RLS**. Nearly every
  route uses it. `createServerClientWithAuth()` (anon key + cookies, respects RLS) exists
  but is essentially unused.
- Add `export const dynamic = 'force-dynamic'` to routes that read live data, or Next
  will statically cache them.
- Routes that touch a column added by an unapplied migration often **fall back** to an
  unscoped query so the app keeps working pre-migration (see `GET /api/plans`). Follow
  that pattern when adding columns.

### ⚠️ Security posture — know this before touching auth

**API routes derive identity from the verified Supabase JWT** (updated 2026-11-28 from
`docs/route-auth-inventory.md`, pinned by `src/__tests__/routeAuthInventory.test.ts`). No route
still takes caller identity from a body/query `email`, `coach_id` or `approverEmail`; `coach_id`
survives only as the club constant `COACH_ID` that scopes queries. Every member/staff/admin route
goes through `src/lib/auth/self-or-staff.ts` (`resolveVerifiedCaller` and the gates over it) or a
domain wrapper that funnels into it. Crons use `Bearer CRON_SECRET`, Watch routes a device token,
photo media a server-signed URL. A new route must gate the same way or be added to the test's
public allowlist with a reason — do not add one that trusts a body field for identity or role.

The dashboard layout's `localStorage` check is still UI only; the server gate is the boundary.

**Routes still reachable without a JWT that carry real risk** (the rest of the allowlist is
public catalogue/form/login steps — see the inventory doc):

| route | today | proposed fix |
|---|---|---|
| `POST /api/admin/login` | one shared `ADMIN_PASSWORD` for every staff email + in-memory throttle (resets on cold start) | staff sign in like members (email code / Strava) and the route checks the JWT + `role ∈ {admin, coach}`; keep the password path only behind an env flag, default off |
| `POST /api/push/receipt` | endpoint URL is the credential; moves `last_success_at`/`shown_at` forward; always 204 | body size cap + per-IP rate limit; require a well-formed push-service URL; accept the signed `nid` only for its own subscription (already) |
| `POST /api/client-log` | zero-auth log sink; logs any JSON body | size cap (e.g. 4 KB) + per-IP rate limit; attach the verified caller id when a bearer is present, never trust a body identity; strip keys that look like tokens |

**The personal-data read routes are the exception, and they're already fixed.** The
ten routes listed in `src/__tests__/verifiedRouteIdentity.test.ts` (athlete PRs,
badges, heatmap, volume, summary, challenges, activities, activity details, Garmin
details, `auth/me`) resolve identity from the Supabase JWT via the gates in
`src/lib/auth/self-or-staff.ts` — all of which funnel through `resolveVerifiedCaller`.
`x-user-email` is gone and that test fails if any route under `app/api/` reads it
back. Client callers send the JWT with `apiHeaders()` / `bearerHeaders()`
(`src/lib/api.ts`). Pick the narrowest gate that fits: `mayActFor` (self-or-staff),
`requireMember` (any verified club member), `requireStaff`.

Recorded exposure change, **2026-09-03**: `GET /api/activities/details` moved from
self-or-staff to `requireMember`, so tapping a teammate's run in the feed opens the
same detail the runner sees. The response is a full GPS trace — where someone lives
and when they were out — and that is now club-visible by product decision. It must
never become public.

Recorded exposure change, **2026-09-05**: `GET /api/join/groups?token=…` now also
returns that invite's own athlete (`name`, `email`, `groupId`, `garminConnected`) so
`/join/{token}` can stop asking an already-connected member for their Garmin password.
The invite token is the credential — unguessable, one row, delivered to that person's
inbox, and the same route already let its holder overwrite those fields. No new caller
gains anything, but it is the first read of athlete PII on that endpoint: keep it
token-scoped, and `garminConnected` stays a boolean (the credential is encrypted at
rest and must never be serialised).

Recorded exposure change, **2026-12-23** — a narrowing: `athletes.invite_token` is a credential only
**until its member has signed in once** (`inviteTokenSpent`, `src/lib/auth/invite-token.ts`; the marks and
why `status = 'active'` is not one are written there). The link never expires, and with it alone, no
session and no code, anybody could change a long-time member's email or take a session through the
Strava step of the join. After the first sign-in: `connect` writes nothing (another email → 409
`email-locked`), `join/groups` answers an empty athlete with `alreadyJoined: true`, the Strava callback's
`join:` branch and the Garmin exchange refuse, `onboarding/event` drops the name, and only "send a code to
the address already on the row" stays open (`auth/email-code`, `join/phone-link`). A new route that accepts
the token must call `inviteTokenSpent`. The approval grant (`POST /api/public/signup/status`) follows the
same rule and ends 3 days after the approval (`GRANT_DAYS`); it is given only to an address the request proved (a mailed code or Apple), else they sign in by code; Apple and the grant stamp `last_seen_at` as they
hand out a session. Pinned by `src/__tests__/joinLinkFollowUp.test.ts` and `src/__tests__/inviteTokenAfterSignIn.test.ts`.

Recorded exposure change, **2026-12-23** — a narrowing: `staffMaySeePain` (`lib/feedback/pain.ts`) now also
decides the pain in `coach/roster`, `coach/athlete/[id]` (the post-run feedback), `coach/pulse`,
`club/summary` (reporter names), `packs/[id]/week-summary` and `workout-feedback` (list, one answer, thread);
they asked `requireStaff` alone. A list route uses `painEyes` (`lib/feedback/pain-server.ts`), never a read per
runner, and applies it after any shared cache. A runner out of reach is marked `painHidden: true` whether
they reported or not, and a reader must not draw that as "no pain". Not knowing whether a runner is an
academy trainee (a failed read, no such row) is a **no** for everybody but admins, for reading and for alerts.
The academy routes a manager may open for a club runner (`mayCoach`) leave the pain out the same way. Pinned by `src/__tests__/painScopeStaffRoutes.test.ts`.

**That related gap is now closed (2026-09-05):** `feed_items.payload.hiddenFields` (set
in the share sheet) is enforced in `maskHiddenStats` inside `src/lib/feed/project.ts` —
`calories` / `heart_rate` (both avg and max) / `pace` are blanked before the item leaves
the server, for every viewer including the athlete themselves. `power` is in the key
list but has no column yet, so it's a no-op until one lands. The masking lives in the
projection, not in `FeedCard`, so the share sheet's story image and
`/api/feed/items/[id]` get it too and no client can read the value out of the network
response. Covered by `src/__tests__/feedProject.test.ts`.

The feed now also ships `paceBands` — the per-km average paces from the cached
`splits` jsonb, as bare numbers — so a card's thumbnail can draw the pace heat map.
It is masked by the same `pace` key: hiding pace nulls the bands too, because per-km
paces are pace at a finer grain and would hand back the average the athlete just hid,
visibly in the colours and exactly in the JSON. If you add anything else derived from
`splits` to the feed, mask it the same way.

Feed items also carry `author.isStaff` (X3, 2026-12-13): a boolean saying the author holds a staff role
(primary or extra), plus `true` for an authorless announcement. Only the boolean ships, never the role names.
Contract `docs/native-contracts/feed-author-is-staff.md`, pinned by `src/__tests__/feedAuthorIsStaff.test.ts`.

Recorded exposure change, **2026-09-06**: the plan verdict now reaches every athlete
for their OWN runs, on the feed card and the run detail — the academy compliance table
only ever answered "did this match the plan" for the one athlete flagged `is_academy`
while the other 25 got a plan pushed to their watch and no feedback.

It carries an accuracy **percentage**, and that is what sets its exposure: a score on a
named person, legible at a glance and comparable between teammates. So it is
**self-or-staff**, not member-visible — the spec was "the ring appears only on that
person's own workouts; staff see everything".

- `GET /api/academy/segments?verdict=1` is self-or-staff, **enforced by omission**:
  a caller who may not read it gets `verdict: null`, not a 403. That matters because the
  activity detail asks for `bands=1&verdict=1` in one request, so refusing would take
  the chart overlay — planned band + actual pace line, club training content any member
  may see — down with the score. `verdict: null` is a state the caller already renders;
  it's what a day with no plan returns. The omission short-circuits before the activity
  read and the lap match, so it costs nothing either. The per-segment default mode (a
  rep-by-rep pace readout) stays a hard 403. Pinned by
  `src/__tests__/academySegmentsVerdictRoute.test.ts`.
- The feed's rings are resolved server-side in `src/lib/feed/plan-verdicts.ts`, which
  grades **for the viewer**: rows that are neither the viewer's own nor readable as
  staff are skipped before scoring, so a teammate's number never enters the response to
  leak from. That is also the cheap path — a member's 20-card page grades the ~2 rows
  that are theirs. Pinned by `src/__tests__/feedPlanVerdicts.test.ts`.
- Then masked again under the existing `pace` hidden-field key
  (`project.ts:323`): hiding pace drops the ring outright rather than shipping a version
  computed from distance alone, since "off the target band" is a pace disclosure at a
  coarser grain.

If you add a new plan-derived label to the feed, mask it under `pace` too.

Same date, the verdict's pace stopped being the whole-run average and became a **block
average over a named stretch of the run**: `verdict.paceScope` (`label`, `fromM`/`toM`,
`plannedLengthM`, `ranLengthM`, `truncated`, `resolutionM`, `source: 'watch' | 'stream' |
'laps'`), with the run's own average kept beside it as `verdict.wholeRunPace` — a bare
number, and only set when it differs from the pace row, so nothing has to compare two
figures to find out whether it is the same one. Both are rendered: the pace row of the
accuracy card carries a line saying which stretch it is about, because an unlabelled 4:35
on a run the athlete's watch says averaged 4:45 reads as a broken app. See "four engines"
above for how the stretch is chosen.
`FEED_SELECT` in `src/lib/feed/project.ts` reads `laps` for the same reason the verdict
does; it is consumed server-side to build the trace and **never reaches the client**, so
keep it out of the projected item.

Still the same date, `?verdict=1` gained **`blocks`**, **`efforts`** and **`watchSteps`** —
the plan's blocks laid on the distance axis, the reps found in the laps, and the device's
own step list graded step by step (`gradeWatchSteps`). None of the three is trimmed for
the viewer, and none needs to be: they are only reachable inside the same `emitVerdict`
gate as the score, which is self-or-staff. **The gate is the enforcement point, not a
per-field trim** — an earlier draft trimmed `actualPace`/`averageHR` out of `watchSteps`
for a teammate, which was dead code behind a gate no teammate passes, and reading it as
live protection is how a future change ends up shipping the whole thing member-visible
by loosening the gate instead. If you ever do make a verdict field member-visible, note
that a step can be a 45-second stride, so its pace is finer than the per-km splits
members already see, and per-step HR is a new class outright (the feed masks HR under its
own key).

Because the watch path now runs first, the feed badge's `paceStatus` may be the verdict
on **a step shorter than a kilometre**. It is still a status and never a number, and
still masked under the existing `pace` key, so nothing new leaves the server — but do
not "improve" the badge by shipping the step's pace alongside it.

Recorded exposure change, **2026-09-07** — the first one that is about the *device*
rather than the API. `src/lib/swr-persist.ts` persists the SWR cache to
**localStorage** (`mc_swr_cache_v1`), so club data now **rests on the phone between
sessions**: whatever GETs the app made through `useApi` — this member's runs and paces,
the feed they can see, teammate names. Nothing new is disclosed to anyone (it is the
same data that session had already fetched and rendered), but "already on screen" and
"still on disk tomorrow" are different risks, so three rules in that file are
load-bearing rather than tidy, and are pinned by `src/__tests__/swrPersist.test.ts`:

- **Scoped to one identity** (`athlete_id`/`coach_email`) and refused *and deleted* when
  it doesn't match — the club shares phones and one iPad, and painting the previous
  person's kilometres is the failure this prevents. The live in-memory map checks the
  identity on **reads as well as writes** (2026-12-19): SWR paints from `cache.get`
  before it fetches, so a write-only check showed the previous person's answers after an
  account switch on a live page. Pinned by `src/__tests__/crossUserCacheLeak.test.ts`.
- **Wiped on sign-out**, from `clearIdentityKeys()` rather than `signOutEverywhere()`,
  because `clearLocalIdentity()` before a new Strava/Google sign-in is the path that
  actually happens.
- **Scoped to `APP_VERSION`**, so a changed response shape can't be restored into a
  screen that no longer understands it — that failure has no failing request to explain
  the blank card.

Only `data` is restored, never a persisted `error` or `isValidating`. It is a cache, not
a store: don't put anything in it the API doesn't already hand this session. If you add
a route whose response should never touch disk, it needs an explicit skip in `save()` —
there is no allowlist today.

Recorded exposure change, **2026-09-10**: `/api/admin/notifications` is the first route
that reads **every member's notification preferences and registered-device count** in one
response, and its PUT decides who receives a private pain report. So it is gated
**admin-only** (`caller.isSuperUser || caller.role === 'admin'`), deliberately stricter
than the `requireStaff` most admin routes use — the club has two coach accounts and one
of them is a `Test Coach` fixture row, and staff-gating the write would let either
silence a channel for everybody. The device *endpoints* are counted, never listed: the
endpoint is itself a credential. If you add a field here, ask whether an admin needs it
to answer "why didn't he get the alert" — that is the whole remit of the screen
(Settings → התראות ניהול).

Who receives each management alert is **data**, not code, since the same date:
`notification_routing` (migration 099) holds one row per (kind, role), and
`recipientsForKind()` in `src/lib/notifications/routing.ts` is the single read every
management sender goes through. Two properties are load-bearing and pinned by
`src/__tests__/notificationRouting.test.ts` — `null` (no rows / table missing / read
threw) means "use the caller's hardcoded fallback", because migrations here are pasted in
by hand and an unapplied one must never silence a bug report, while `[]` means "routed to
nobody" and is honoured. Only staff-ish roles resolve: a `runner` row would fan a named
pain report out to the whole club, so the screen won't offer it and the module won't
resolve it. Routing is the club's decision; the recipient's own `management` category
preference still applies on top.

Recorded exposure change, **2026-12-24** (Profile v5 דבוקה tab; flag `pack_standing`, club scope, **default off**; answered
25.12: the member's own place only): `GET /api/athletes/[id]/pack-rank` gives a member numbers about their **own pack** that
the club board does not (`lib/profile/pack-standing.ts`, `pack-standing-server.ts`). **Nobody is named**, and the member
table's names are not read.
- Own pack only: `requireCallerForAthlete`, and the pack is always `[id]`'s `group_id`. Staff may read any member's.
- The member's own place and value, how many are counted, the leader's value and the median as numbers, the gaps to the places
  above and below. Periods of 1, 4, 13 and 52 weeks. Never a pace, never a row list. Under 4 counted members: 404.
- Anyone hiding pace, or off the boards (`leaderboard_opt_out`), is out of it for everyone but themself; so is a teammate's
  "רק אני" run, with its second stored copy. A failed read gives no numbers (500). Run rows are kept for a minute per pack in
  the process; all of the above is read on every request.
- Switch off or unreadable: 404. Pinned by `src/__tests__/profileV5PackStanding.test.ts`.

Recorded exposure change, **2026-12-27** (R140; flag `native_white_papers`, **default off**, admin-only to switch; member read answered
yes 15.12): `GET /api/pro/white-papers` is the first member read of `content_items`. Only rows with `category = 'white_paper'`
(migration 421, NULL on every older row), which that route's POST alone writes and only an admin may call unless `app_settings`
`pro_white_papers_publishers` = `staff`. Zooms, events, one-pagers and protocols are never returned. Academy items go only to academy
members, staff and the academy manager. A member under 21 gets the same 404 as off. Files are signed links of 10 minutes to a
private bucket. Pinned by `src/__tests__/proWhitePapers.test.ts`.

Recorded exposure change, **2026-12-17** (personal AI coach chat, migration 423, owner
approved 17.12): `/api/ai-coach` is the first route that sends a member's **own** run numbers
(date, distance, duration, pace, avg/max HR, elevation, cadence, RPE, per-lap pace and HR) and
their free-text questions to a third-party model provider: **Anthropic (Claude Haiku 4.5) only**,
named in the consent notice (`defaultCoachModel`; key `AI_COACH_ANTHROPIC_API_KEY`, else the shared
`ANTHROPIC_API_KEY`). Never add a fallback to another provider without changing the notice and bumping
`AI_COACH_NOTICE_VERSION`. Load-bearing rules:
- **Consent first:** no model call before a stored, versioned consent row (409 otherwise).
- **Tools are bound to the caller:** the athlete id lives in a closure, every query is
  `.eq('athlete_id', …)`, the schemas are `.strict()`, and **no tool may ever take an athlete id**.
- **`RUN_COLUMNS` carries no GPS/route and no free text** (run and lap names are dropped). Keep it that way.
- **Private to the member:** no staff reader and no view-as. The thread is never put in the SWR disk cache.
- **Retention:** `ai_coach_messages` is purged after 90 days (`retention/policy.ts`, owner
  decision); the member can clear it sooner.
- **Rollout is server env only:** `AI_COACH_TESTER_IDS`; `AI_COACH_FOR_EVERYONE=true` opens it to
  the whole club. It is also per-athlete/squad via the `ai_personal_chat` flag (default off).
  Youth are always refused. The steps that turn it on in production (release, migration 423 + key, the
  iPhone build, the switch) are in `docs/ai-coach-chat.md`, "Rollout: turning it on everywhere".
- **Club budget:** `app_settings.ai_coach` (JSON, editable in the Supabase table editor, no redeploy)
  holds the off switch (`{"enabled": false}` → 503 `ai_paused`) and a club-wide monthly token cap
  (`monthlyTokenCap`, default 20M ≈ $20 on Haiku → 429 `club_monthly_limit`). An unparsable value pauses the
  chat. Clearing the chat blanks this month's rows rather than deleting them, so it can't reset the count
  (`lib/ai-coach/club-budget.ts`).

Recorded exposure change, **2026-11-21** — a narrowing: the Garmin credential no
longer reaches the browser. `/api/garmin/authenticate` and `/api/garmin/ticket-auth`
used to return the encrypted `athletes.garmin_auth` blob (OAuth tokens for the
athlete's Garmin account once decrypted) and the client posted it back to
`/api/athletes/connect` — so any caller could also write arbitrary bytes into any
non-active row's credential. Now both routes resolve the target row **before**
calling Garmin (`resolveGarminTarget` in `src/lib/garmin/store-auth.ts`: invite token,
or a verified JWT — self, or staff via `mayActFor` — or, with no session,
`signupEmail` for a not-yet-active row only, which is the door `/join/onboard` and
connect's token-less path already had), write the credential server-side
(`storeGarminAuth`), and answer `{ connected, watchResent }` / `{ mfaRequired,
sessionId }` / `{ error }`. `connect` ignores any `garminAuth` in the body. Garmin
errors are logged as name + HTTP status only — an axios error carries the password
or ticket in its request config. `garmin-callback` posts the ticket to its own origin
instead of `'*'`. Pinned by `src/__tests__/garminCredentialServerSide.test.ts`.

Recorded exposure change, **2026-11-23** (native run detail v2):
`GET /api/activities/similar?id=…&scope=same|type|all` is a new read of a runner's **pace
history** — up to 8 past sessions like this one (rep paces, average pace, HR, pace at
HR 130–140, reps on target) plus the run itself. That is a comparable figure on a named
person, the same class as the verdict, so it is **self-or-staff** (`mayActFor`) and a
hard 403 otherwise — no member-visible version. Masked off the run's own feed item via
`readHiddenStats` (fails closed): `pace` hidden → `{ sessions: [], masked: true }`;
`heart_rate` hidden → every `avgHr` / `paceAtHr` null. Unlike the analysis route the mask
applies to the runner and staff too, as the feed's does. Same date, the verdict gained
`parts` (the score's ingredients and weights) and the duration metric `planned: {min,max}`
— both inside the existing `emitVerdict` gate, nothing new leaves it.

Recorded exposure change, **2026-11-23** (owner decision, Ofer): **record times follow
hidden pace.** A record is a time over a fixed distance — pace at a coarser grain — so a
runner whose `athletes.default_hidden_fields` holds `pace` has their record times withheld
from teammates; the runner and staff (`mayActFor`) keep everything, and the owner's own
`?as=member` preview is masked like a teammate. The read is `athleteHidesPace()` in
`src/lib/records/pace-privacy.ts` and it **fails closed** (error, throw or no row = hidden;
only a missing column — 193 unpasted — reads as "not hiding", as `readRoster` does).
Masked = `seconds: null` plus `paceHidden: true`; the distance/label stay, but the date and
source run go too, because they lead straight back to the time. Where it applies:
`GET /api/athletes/[id]/stats` (`prs`, `prHistory` → `[]`, `prYearBests` → null,
`prExcluded` → `{}`, top-level `prsPaceHidden`), `GET /api/athletes/[id]/records/run/[activityId]`,
and the "records before this run" in `GET /api/activities/analysis` (`prs: {}`,
`prsPaceHidden`). Already compliant, unchanged: `/api/records/*` and `/api/club/records`
(pace-hiders are dropped from every time table via `isOnTimeTable`, `progress` is self-only),
`/api/athletes/prs` (self-or-staff), and club-record feed cards (`maskClubRecordPayload`).
Pinned by `src/__tests__/recordsPaceHidden.test.ts` and `hiddenStatsAnalysis.test.ts`. A new
surface that shows someone's record time needs the same check.

Recorded exposure change, **2026-11-24** (b23 academy, migrations 215-218, all five flags
default off). Three new readers of member data:
- **Pack leaders** (`pack_leaders`) are runners who may read their own pack's roster, who
  read the plan (inferred from `last_seen_at`), days since each member's last run, and the
  attendance register — and mark it until 12:00 Israel the next day. Gated by
  `requirePackLeader` (leader of THAT pack, or staff). A leader never receives a verdict,
  heart rate or pain: every leader response passes `forLeader` (`lib/packs/leader-safe.ts`),
  pinned by `packLeaderGate.test.ts`. Don't add a field to those loaders that the strip
  would have to catch.
- **Pack chat summaries** (`pack_week_summaries`, written Sunday 07:00 by `cron/tick`,
  deterministic, no LLM) carry pain reports on named members, so
  `GET /api/packs/:id/week-summary` is **staff-only** — leaders are refused.
- **Own races** (`athlete_races`, `race_plans`) are `mayActFor` *narrowed*: self, a coach of
  that athlete, or the academy manager seat; any other coach is refused. Only a coach or the
  manager writes a race plan.

Recorded exposure change, **2026-11-23** (App Store guideline 1.2, migration 203):
`POST /api/moderation/report` and `/api/moderation/block` (GET/POST/DELETE). Both take
identity from the JWT only (`resolveVerifiedCaller`); a body can name a *target*, never a
reporter or blocker. A report stores **who reported whom**, so `content_reports` is
service-role only, its staff read (`GET`/`PATCH` on the same route) is
`requireStaffCaller`, and the reported author is **never** notified or shown anything: the
push goes to `recipientsForKind('content_report')` (admin + coach by default; `notifyStaff`
falls back to the staff list) and its copy names neither party. A block list is private
to its owner and the blocked member is never told. Blocks are enforced server-side in
`GET /api/feed` and `GET /api/feed/comments` (`blockedAuthorIds`, fails open while 203 is
unapplied); the comment previews inside feed cards and the Stream run chat are NOT
filtered server-side yet (the native client hides those locally). Every moderation route
answers **503** while 203 is unapplied, which the client reads as "fall back to
/api/feedback"; there a body with `context.kind = 'content_report'` keeps the same rules
(`lib/feedback/content-report.ts`: the alert and the mail name nobody; the reported member is
left out of the alert unless nobody else is on its list, and gets no mail at their own address). If you add a field to a report response, it must never reach a non-staff
caller. Pinned by `src/__tests__/moderationRoutes.test.ts` and `src/__tests__/feedbackContentReport.test.ts`.

Recorded exposure change, **2026-11-26** (race live, migration 380): the race map's
`race_positions` row now has **two writers** — the runner's own phone
(`POST /api/race-live/{eventId}/position`, JWT identity only, `race_live_phone` flag) and
the LiveTrack poller (`pollLiveTrack`) — and one row per runner, with `source`
(`phone` | `livetrack`) saying which wrote it. Same visibility as before: only members in
`race_map_viewers`, never for a `live_opt_out` runner, purged 24 h after the window.
"Stop sharing" is now **durable**: `DELETE` stamps `race_entries.sharing_stopped_at`
before deleting the row, every writer checks it through `positionSharingOn()`
(`lib/race-live/phone.ts`) and `liveBoard` returns `position: null` while it is set —
before, the next poll wrote the row straight back and the runner was on the map after
being told they weren't (Q26-5). Only `POST { resume: true }` lifts the stop. Splits
(the board's times) still flow after a stop; it is the location that stops. Pre-225 the
route answers `durable: false` and behaves as before. If you add a third writer, go
through `writePosition()` and check `positionSharingOn()` first.

Recorded exposure change, **2026-12-01** (App Store 5.1.1(v)): `POST /api/account/delete` is
the **first self-service destructive route**. A member deletes their own account at once:
Supabase auth users deleted **first** (while the real address is still on the row), Strava
deauthorize, `anonymise_athlete(self)` (migration 193), `softRemove`, face rows,
`activity_streams` traces, comment text cleared, avatar + `feed-media` uploads removed, native
devices revoked (`lib/account/self-delete.ts`). Any failed step answers 500, never "deleted";
a retry on an anonymised row resumes after the anonymise step. Identity
is the session only (no id in the body is read); refused in view-as, for staff / super users
/ protected addresses (403 `staff_account`, they go through the admin), and without
`{ confirm: "DELETE" }`. Behind `native_account_delete` (default off → 404, the app keeps the
request flow). Pinned by `src/__tests__/accountDeleteRoute.test.ts`. Never widen it to act on
another member — that is `api/admin/people/delete`.

**What a deletion leaves** (22.12): copies of the name, email and phone live in other tables. A new table that stores
one for a member goes into `COPIES` (`lib/account/leftovers.ts`) and the table in `docs/data-retention.md`. A login is
deleted only through `lib/admin/logins.ts`, which never removes one another row still signs in with.
`deleted+<id>@invalid` alone does not prove a row is deleted (a Strava sign-in adopts it): use `isProvenDeleted`.
A new foreign key to `athletes` or `coaches` needs an ON DELETE rule, or a line in `lib/admin/delete-guard.ts`.

Recorded exposure change, **2026-12-01** (owner decision 01.12, App Review): a **production
password door for exactly one account**. `POST /api/auth/reviewer` (`lib/auth/reviewer-login.ts`)
is 404 unless `REVIEWER_LOGIN_EMAIL` names one address (and, if set, before
`REVIEWER_LOGIN_UNTIL`); it signs in only that address, only onto an approved, active
`is_test_account = true` **runner** row with no extra roles, with the Supabase Auth password the
owner set in the dashboard (never in code, env or the repo). Persistent lockout in `login_codes`,
audit line per try, no account creation, no `mc_device` cookie, session via `mintMemberSession`.
The account is created by hand with `supabase/ops/reviewer-account.sql` ("Apple Reviewer", its own
"Review Demo" group, 2 plan weeks, 10 synthetic runs) and removed with
`supabase/ops/reviewer-account-remove.sql`.
**What it can see:** only itself and its demo group (security review 01.12, HIGH): every
member-facing route filters a test-account CALLER down to itself + the members of test-only groups
through `callerVisibility` (`lib/athletes/test-caller-scope.ts`) / `hiddenFromCaller` — no real
member's name, photo, GPS or birthday (feed, likes/comments/kudos, profiles, boards, records,
search, groups, chat, meetups, events, lineup, birthdays, photos, race board, inbox). Table +
tests: `docs/contracts/test-account-isolation.md` "The other direction",
`src/__tests__/reviewerCallerScope.test.ts`. Still visible: staff-authored club updates and
counts with no names. **What it can't:** any staff area (management tab, approvals,
plan builder, pain reports of others, admin, view-as): the door refuses any row that isn't a plain
runner. **What members see of it:** nothing — besides the surfaces in
`docs/contracts/test-account-isolation.md`, this change added the test-account filter to the
km boards + champions (`readRoster`), `/api/groups`, the group pickers (`/api/public/groups`,
`/api/join/groups`, group-change, public signup: a group whose only members are test accounts is
not listed or accepted), meetups (board, detail, group runs), event participants, the practice
lineup, birthdays (post + upcoming lane), photo tags and face names, and the race board/results.
Still counted, never named: club-update reactions, photo like counts, a capacity spot it takes in a
real event, the week-story club totals. **It must be removed after the review** (delete the auth
user, then the remove script, then unset `REVIEWER_LOGIN_EMAIL`). **The off switch is deleting the Supabase
auth user**: `REVIEWER_LOGIN_UNTIL` / unsetting `REVIEWER_LOGIN_EMAIL` close only this route, and
Supabase's own password grant (`/auth/v1/token?grant_type=password`, public anon key) accepts the
password until that auth user is deleted. If you add a member-facing list of people,
filter it with `callerVisibility(db, caller).hidden` (both directions: test accounts out for
members, real members out for a test caller) or one of them shows up in it.

Recorded exposure change, **2026-12-03** (owner decision 03.12, a narrowing): four GETs that
never asked for a session now do. **`requireMember`**: `GET /api/practice-videos`,
`GET /api/reminder-config` (the gate runs before the memo and outside the `try`, so neither a
warm memo nor the catch's 200 + default answers an anonymous caller). **`requireStaff`**:
`GET /api/badges` (it returns inactive badges and their rules; its only readers are the admin
Badge Manager and native ניהול › rewards — `/api/badges` is no longer on the public allowlist)
and `GET /api/admin/mobile-tab-permissions` (no tab bar reads it; staff settings + native
Access only). Every web caller sends the bearer (`apiHeaders()` / `useApi`); the native
callers already did. `GET /api/program-weeks` was approved for `requireMember` too but is
**held**: the native `HTTPProgramWeeksClient` sends no `Authorization` header, so gating it
would break the PDF links and the season program in shipped builds. Its web callers already
send the bearer; gate it once a native build does. Source: native-private
`docs/unguarded-routes-2026-12-03.md`; pinned by `src/__tests__/g7RouteGuards.test.ts` and
the shrunken `OPEN_GAPS` in `pendingNativeRoutes.test.ts`.

Recorded change, **2026-11-26** (migration 221): a run is graded on **the pack it was run
with**, not only the assigned one. `resolveRanLane` (`lib/plan-execution/ran-lane.ts`)
picks manual → pace (the dominant block fits one pack's band with a 4 s/km margin) →
watch (the steps carry one pack's paces) → assigned. Pace outranks the watch because the
device holds the copy pushed for the pack at push time; `retargetToLane` then keeps the
watch's steps and swaps in the graded lane's paces, and the verdict/feed summary carry
`matchedLane` + `laneSource`. `POST /api/activities/{id}/lane` stores the runner's own
"I ran with pack N" in `activity_plan_matches.ran_lane` — self-or-staff (`mayActFor`),
athlete taken from the run row, 404 for a stranger, 503 while 221 is unapplied;
`matchAthleteActivities` carries it across re-matching. The segments route and the feed
also grade the plan slot the run was **matched** to (`pickPlanned`), so a session run a
day or two early is graded on its own day; the matcher allows early-by-2 (late stays ≤1).
Matches are made at a sync. With `match_at_publish` on (off by default) also right after a week is
published or sent, for whoever already has a run in it (`lib/plans/match-at-publish.ts`): after the answer,
capped, and it sends nothing. A new route that stores a published week calls `matchAtPublish`.
With `own_week_takes_run` on (off by default; weeks from 2026-12-27, until 7 days after they end) an automatic tie to
the club's week moves to the trainee's own week of the same dates. One update per row, never a delete and an insert.
Not before the day of the club's workout is over: until then the tie keeps a workout that was run early out of the watch
clean-ups. A run the own week has no workout for loses its tie, unless the runner said which pack they ran with.
With no run since, no sync matches: once a day the badge sweep does (`lib/plans/own-week-daily.ts`), and it sends nothing.

Recorded change, **2026-12-01** (owner rule): **only runners in pace group 1, 2 or 3 receive
the club week.** `clubPaceGroupOf` (`lib/plans/pace-group.ts`) has no `group2` default — no
group or an unknown one is `null`, but ONLY while the club has exactly 3 groups with readable,
distinct goals (`clubPaceGroupsClear`); otherwise it answers the old mapping and nobody is
dropped — and every club-week sender reads it: the
planner's `pushToAthletes`, `watch-batches`, and `POST /api/garmin/push-workouts`, which drops
them from a club plan and answers `skipped: 'not-in-pace-group'` (fails closed if the groups
can't be read). A trainee's personal week is untouched. Exposure: one new read,
`POST /api/admin/club-week/cleanup` (contract `docs/contracts/club-week-pace-groups.md`), lists
members by name with their scheduled club sessions and, with `dryRun: false`, deletes those
Garmin workouts — so it is **admin-only** (`requireStaffCaller`, then `isSuperUser || admin`),
like `/api/admin/notifications`; a coach gets 403. `dryRun` must be explicit. Audit in
`app_settings.club_week_cleanup_audit`. **The send never deletes**: after a club send it only
dry-runs the cleanup for the athletes that send left out (`cleanup.wouldClean` in the response);
`source: 'push'` with `dryRun: false` throws. Strays = strictly future (Israel date), never-run
deliveries; with unclear groups the cleanup answers `status: 'not-applied'`.

**One send at a time per runner and day** (`lib/watch/send-lock.ts`, 2026-12-23): `pushWeekToAthlete`, the Apple provider
and the day session hold the days they write; a second send gets `busy: true` / 409 `send-running` with nothing written.
A new door to a watch goes through one of them, never straight to `GarminClient`. Work of your own around a send (a
clean-up first) goes inside `withSendLock`, with `lockHeld: true` on the send. It uses migration 355's lease and works
without it, guarded only inside one process then. Pinned by `src/__tests__/watchSendLock.test.ts`.

Recorded exposure changes, **2026-12-03** (owner approved both):
- **Narrowing** (#484): `GET /api/academy/benchmarks` and `/api/plans/{training,nutrition}`
  now need a member session, `GET /api/academy/workouts` needs staff, and
  `/api/surveys/[id]` no longer returns `created_by` (a staff email). The approved
  benchmark board (names and times) is members-only, no longer public.
- **Widening for pending accounts only** (`approval-gate.ts`): `/api/device/register`,
  `/token`, `/revoke` and `/api/me/data-sources/garmin/*` are exempt from the approval
  gate — the native twin of `/api/push/subscribe` and `/api/garmin/*`. Without them the
  "you're in" push can never reach an iPhone. They act only on the caller's own device
  and watch; `/api/device/activities`, `/pending-workouts` and `/deliveries` stay gated.

Recorded staff read, **2026-12-31** (owner decision 31.12): a member's own answer "אין לי Garmin" (`athletes.setup_progress.garmin = 'none'`)
reaches staff as `garmin: connected | none | missing` on `GET /api/admin/entry-queue`, whose staff gate is unchanged. A full connection is Garmin,
unless the person said they have none: `garminStanding()` is the one rule. Beside it `connection` (full, or partial and what is left). Contract `docs/native-contracts/garmin-standing.md`.

Recorded staff read, **2026-12-22** (gap 7, flag `survey_by_pack`, club scope, default off; no migration):
`GET /api/surveys/:id/by-pack` (`requireStaff`; members 403, flag off 404) gives a poll's results per pack:
members asked, answered and the count per option — **counts only**, no name and no athlete id. Not a widening:
staff already get the same numbers (and names) from `/api/admin/content/surveys/[id]` `byGroup`. Narrower on
purpose: a pack with fewer than 4 members in the audience is folded with "no pack" into one `other` bucket, and
that bucket's answered/counts are null when it is itself under 4 (`lib/survey-by-pack.ts`). `totals.seen` is
null: there is no per-survey read signal. Pinned by `src/__tests__/surveyByPack.test.ts`.

Recorded exposure change, **2026-12-22** (owner's yes, relayed by Patrick 22.12 22:40; flag `academy_monitoring_v1`, on by
default): the staff of an **academy trainee** read what the trainee reported about effort (RPE) and pain — the daily
self-report (`academy_trainee_reports`, self-only until now), the run questionnaire and `pain_reports` — on
`GET /api/academy/week-board` (`rpe`, `pain`) and as the `rpeHigh` / `newPain` reasons of `GET /api/academy/coach-today`.
An academy coach: their **own** trainees; the academy manager and admins: every academy trainee (`monitoredTrainees`,
`lib/academy/monitoring-server.ts`, inside `staffMaySeePain`). A club-only coach, a pack leader, a runner and the trainee's
own read get none of it, and a club runner's board carries nothing. Read only: no push, nothing stamped as seen. The
free-text note is not sent. Pinned by `src/__tests__/academyMonitoringRoles.test.ts`. Sleep and resting HR stay off the
staff alerts for every role (`HEALTH_ALERTS_ON`, `lib/coach/alerts.ts`).

Recorded exposure change, **2026-12-31** (owner's yes): `GET /api/coach/roster` answers `effortToday`, how hard each runner said
today's run was (1 to 10, `lib/coach/effort-today.ts`), to **every staff member for every pack**, also where the pain is hidden from them
(`painHidden`). Not the free text, not the pain, and no runner reads another's: the route is staff only. Absent = not read, null = no answer.
Pinned by `src/__tests__/coachEffortToday.test.ts`.

Recorded exposure change, **2026-12-22** (owner's yes, relayed by Patrick 22.12 22:40, #1385): these switches are on by
default, for **staff only**, each still refused by its own role check on the server. Rows about people they may already open:
`coach_compliance_grid`, `coach_workouts_table`, `coach_alerts` (no run in N days, workout not on the watch; never sleep or
resting HR), `coach_week_km` — scoped by `staffAthleteScope`: club staff (coach, approver, admin) the whole club, an academy
manager every academy member, an academy coach their **own** trainees.
Screens in the app: `native_mgmt_v4_parity`, `native_mgmt_registrations`, `native_mgmt_onboarding_funnel`,
`native_mgmt_numbers`, `native_mgmt_control_room`. A runner, a pack leader and a signed-out caller get none of them.

Recorded staff read, **2026-12-31** (flag `native_pack_vs_plan`, **default off**, admin-only to switch): `GET /api/coach/pack-runs` gives
staff one pack's runs of one day, each with the watch's steps and laps (pace per part), so the app can draw the whole pack against the
workout. Scoped by `staffAthleteScope`; the same staff already read each of these runs on its own page. Ids only: no name, heart rate or
notes. Members 403, switch off 404. Pinned by `src/__tests__/coachPackRuns.test.ts`.

Recorded exposure change, **2026-12-12** (T122, flag `workout_library`, off; migration 406
unapplied): a new staff-only route `GET /api/workouts/library` (requireStaff) lists every
workout saved into `weekly_plans` — including academy trainees' personal weeks — once per pack
(`workout_library`, `src/lib/workouts/library.ts`). The table keeps the workout and its source
plan id, never the athlete it was for. Members cannot read it (route 403, RLS on, no policies).
Flag off: nothing is written and the route answers 404.
Recorded exposure change, **2026-12-12** (T120, `ask_coach_unhandled`, club scope, default off):
"לא טופל" = an academy thread where the trainee wrote last and no staff message came after
(computed from Stream, `awaitingReply`; no column, no migration). New staff read
`GET /api/academy/threads/unhandled` (`requireStaffCaller`; a manager sees the academy, a coach
only their own trainees; 404 while off) — it returns trainee names, the wait and the newest
message's text. The evening reminder (`cron/tick`, owner decision 26.12) reaches only the trainee's **own
coaches**, after the staff-set hours (12 by default, `lib/academy/ask-coach-unhandled.ts`), and a day later, on a later
evening, the **leaders of that trainee's own pack**; with no coach, the leaders first. Never a manager or an admin. Once per
person and question (ledger tag `askCoachUnhandled:<person>:<trainee>:<askedAt>`): a leader, who is a runner, gets the name and
the hours only, **never the text**. Pinned by `src/__tests__/askCoachUnhandledSteps.test.ts` and `askCoachUnhandled.test.ts`.

Recorded exposure change, **2026-12-12** (T119, `ask_coach_leader_routing`, default off, per
trainee): a trainee's message in their own academy thread ("שאל את המאמן") now also pushes the
**leader of that trainee's own pack** (`pack_leaders` for their `group_id`, no other pack's).
The leader is a runner, so the push (`ask_coach_leader`, `askCoachLeaderCopy`) names the trainee
and carries **none of the text**, and links to `/dashboard`, not the thread — the thread GET/POST
gate is unchanged (trainee / coach / manager). The staff side is routed (`notification_routing`
kind `ask_coach`); a null answer keeps today's coaches + managers, and the trainee's own coaches
are always on it. Pinned by `src/__tests__/askCoachRouting.test.ts`.

Recorded exposure change, **2026-12-12** (owner decision, a narrowing): **only the owner switches a
feature on for the whole club or for himself.** `mayToggle` (`lib/features/flags.ts`) now answers the
`club` scope and the caller's own `athlete` row with `isSuperUser` alone — before, every admin could write
both. Admins keep athlete (others) / squad / academy / role, coaches and the academy manager are unchanged,
and the admin GET still shows every row (`fullView`). New read: `GET /api/features/owner` — every flag with
its club row, the owner's own row and what he sees — super user only, 403 for everyone else and in view-as.
Native ניהול › "הפיצ'רים שלי" behind `native_owner_flags` (default off). Pinned by
`src/__tests__/ownerFlagsGate.test.ts` and `featureFlags.test.ts`. Don't widen the club scope back to
`isAdminCaller` — the owner asked that nobody else can do it.

Recorded exposure change, **2026-12-10** (owner approved Sentry): error events, stack
traces, performance traces and logs now go to **Sentry EU** (ingest.de). PII is scrubbed
before send in `scrubEvent` (`src/lib/sentry/options.ts`): emails anywhere, name/email/
token-like keys, auth headers, cookies and client IP headers; auth route bodies
(`/api/auth`, admin login, Garmin auth, connect, join, account) are never sent. Only the
user id may travel. If you add a route that takes a password, token or other secret in
its body, add it to `AUTH_PATH` there.

Recorded exposure change, **2026-12-23**: `POST /api/public/signup` with `request: { id, secret }` corrects that
one waiting request (name, email, phone, pack, answers) in place, with no second row, mail or push. The secret is
the one `signup/status` already takes. Decided → 409 `already-decided`; an address with its own waiting request →
409 `email-in-queue`; a member's → `state: 'member'`; a key that does not fit → 404, and never a new request.
Without `request` the route is as before. Contract `docs/native-contracts/signup-correction.md`, pinned by
`src/__tests__/publicSignupCorrection.test.ts`.

Recorded exposure change, **2026-12-31** (flag `web_signup_v3`, club scope, on by default by the owner's decision of 31.12; an off club row brings the old form back): the
website's new sign-up (`components/join/SignupFlow.tsx`, rules in `lib/join/signup-flow.ts`) also asks a birth date, a parent's phone under
18 and an optional gender. `POST /api/public/signup` takes them as `personal` and keeps them only in `intake.joiner` (`webJoiner`, `proven: ''`:
never a proof of the address), so the nightly erase covers them. Whoever approves reads the age and the parent's phone (`webJoinerLines`);
only the gender is copied, onto an account that approval opened. Under 16 is refused. Pinned by `src/__tests__/signupFlow.test.tsx`.

Recorded exposure change, **2026-12-31** (the new mail pack): the approvers' mail on a new club request
(`notifyAdminNewSignupRequest`, recipients unchanged) also carries the applicant's phone, best time and how they heard of
the club; the applicant's own receipt repeats their name, pack and phone. Never the birth date, gender or a parent's phone.
Owner's rule, same day: **no mail to somebody who is already in** about what is left to set up (a notification only), and none after a declined request (`signup_rejection_mail` stays off).
Ofer, 01.01.2027: a mail to a person opens with "היי" and their name (`hi`), speaks to one person, and welcomes by the gender they wrote, never guessed (`mailPerson`). Same day: **rare cases are mailed to the owner alone, never to the person** (`ownerCase` in `lib/email/index.ts`): a closed account that asks for a code or fills the form,
and "I already have an account" from Strava, whose one-use link (a week) joins two accounts, so it goes to nobody else. The academy's form is never mailed: staff copy its personal link (`lib/academy/form-mail-off.ts`). The academy's weekly mail goes out only while `report.on` is true in the academy's settings (off by default).
Same day: whoever asks for a sign-in code and cannot sign in yet is mailed why (`lib/auth/why-no-code.ts`): the request still waits (3 a day), or nobody joined with this address and here is the form (the small totals of `lib/join-flow/limits.ts`, logged without the address). The answer and the screen stay the same for every address; a declined person gets nothing.
Every mail renders through `renderEmail` (`lib/email/template.ts`); a new one never hand-rolls its HTML.

Recorded exposure change, **2026-12-12** (Roi item 13, flag `signup_assignment`, default off):
`POST /api/public/signup/status` — public, keyed by the applicant's own secret — now also answers
`assignment` (`pack` + `packId` / `academy_frontal` / `academy_online`, a reason and the marathon
equivalent), computed by `assignmentFor` (`lib/join/assignment.ts`) from **that request's own
`intake`** and the club's pack names (already public via `/api/public/groups`). Nothing about anyone
else leaves; the secret gate is unchanged and the read fails soft (no field). Contract:
`docs/native-contracts/signup-assignment.md`. Pinned by `src/__tests__/signupAssignment.test.ts`.

Recorded exposure change, **2026-12-12** (T123, Roi 12.12 item 8, flag `pack_leader_status`
default off): `GET /api/packs/{id}/leader-status` is the first read of **member adherence by a
non-staff pack leader** — per member, per plan day, whether they ran the workout, and whether
they wrote to the coach and still wait. Gate `requirePackLeader` (leader of THAT pack or staff),
response through `forLeader`. It is deliberately coarse: a status (`done`/`partial`/`missed`/
`pending`/`upcoming`/`rest`) from `assessWorkout`'s distance row only — no score, pace, HR or
verdict — and the ask-coach wait is `since` + hours, never the message text (T120's `lastText`
stays staff-only). If you add a field, it must not tell a leader *how well* a teammate ran.
Pinned by `src/__tests__/packLeaderStatus.test.ts`; contract `docs/native-contracts/packs-leader-status.md`.

Recorded exposure change, **2026-12-12** (T121, a narrowing, flag `pack_feed_audience`, off):
a staff message to one pack (דבוקה) can be a **pack-only feed post** (`payload.audienceGroupId`
+ `group_id` + `visibility='group'`). Only that pack, staff/super users and the author read it;
every feed read drops it on the server (`src/lib/feed/audience.ts`): `GET /api/feed` (incl.
`?athlete=` and `?types=`), `GET /api/feed/items/[id]`, `/api/feed/pinned`,
`/api/feed/celebrations`, `GET /api/feed/comments`, `GET /api/feed/likes`, and the like/comment
writes answer 404. The read rule is not behind the flag, so turning it off never exposes a pack
post. If you add a route that reads `feed_items` for members, filter it with `visibleToViewer`.

Recorded exposure change, **2026-12-13** (set 13.12, flag `native_academy_online`, default off; migration 411
unapplied): the online academy. `GET /api/academy/online/me` gives an academy member **their own** track, first
coach's name, the season Zoom link (app_settings `academy_online_season`), academy + club `content_items` (never
pack-only ones) and their own goals — identity from the JWT, 403 outside the academy. Goals
(`academy_online_goals`) are listed / added / removed by **that trainee's coaches or the academy manager only**
(`mayManageGoals`, the `requireTraineeAccess` line); the member ticks only their own (anyone else's is 404).
Pinned by `src/__tests__/academyOnline.test.ts`; contract `docs/native-contracts/academy-online.md`.
Recorded exposure change, **2026-12-13** (set 13.12, flag `pack_leader_status`): the first write of `pack_leaders`
outside the SQL editor — `POST /api/packs/{id}/leaders { athleteId, leader }`, **staff only** (`requireStaffCaller`;
a leader cannot appoint another), active club members only. Making someone a leader is what gives them T123's
leader-status read and the b23 leader reads of that pack, so it stays a staff decision. `GET` on the same path
(B9) reads the leaders back, under the same staff gate and flag, as names only. Pinned by
`src/__tests__/packLeaderAssign.test.ts`; contract `docs/native-contracts/packs-leader-assign.md`.
Recorded change, **2027-01-01** (Ofer, flag `academy_open_packs`, default off): every coach and academy manager may **open a pack of the academy** and
put trainees in it (`/api/academy/packs`, `lib/academy/open-packs.ts`): a coach only their own trainees, a manager all. It is a row of `academy_bands` from number
10 on, **never of `groups`**: a fourth club pack makes `clubPaceGroupsClear` false, and a trainee with a `group_id` is sent the club's week. Code that reads meaning
into a band's number must leave those out (`isOpenedPack`). Since 02.01.2027 whoever runs the academy may rename levels 4 to 9 too ("סאב 3:20"): find a level by `band_number`, never by its name. Pinned by `src/__tests__/academyOpenPacks.test.ts`.

Recorded exposure change, **2026-12-13** (Roi 12.12 item 12 option a, flag `ai_week_suggest`, default off;
migration 409 unapplied): `week_suggestions` holds a coach's **draft** of next week per pack, built deterministically
from the last 4 sent club weeks + `activity_plan_matches` completion (no LLM). Read and written only by
`/api/coach/week-suggestion*` (`requireStaffCaller`); **runners never read a draft** — no other module touches the
table (`weekSuggestionIsolation.test.ts`). The approve writes `weekly_plans` through the coach save
(`lib/plans/save-week.ts`, now shared with POST /api/plans) as a `draft` week, so runners see it only once the coach
sends it. **No youth data enters a pack's basis** (Y1): `loadBasis` drops youth members and youth
`activity_plan_matches` rows, and throws on a failed youth read (no draft stored). Contract `docs/native-contracts/coach-week-suggestion.md`.

Recorded exposure change, **2026-12-13** (F1, owner decision 13.12, flag `pace_band_setting` club scope, default off;
migration 416 unapplied): the **pace band** (how far from the target pace still counts as on target) becomes a
setting — trainee > pack > club > default **±2** s/km (`lib/pace-band/resolve.ts`), stored in `pace_band_settings`
(service role only). With the flag **off every scorer grades exactly as before** (academy_settings `paceSec`, ±10)
and the routes answer 404. New read `GET /api/pace-band[?athleteId=]` — a runner's band and its source, **own or
staff** (the same line as the score). New writes: `PUT /api/pace-band/club` (**admin / owner only**),
`PUT /api/pace-band/pack/{id}` (**that pack's leader** or staff — the first band a non-staff runner can set; it says
nothing about how a teammate ran), `PUT /api/pace-band/trainee/{id}` (that trainee's coach or staff above a single
coach). View-as refused on writes. Scorers take tolerances per run's athlete (`paceBandTolerancesFor`). Pinned by
`src/__tests__/paceBand.test.ts`; contract `docs/native-contracts/pace-band.md`; replay
`scripts/replay-pace-band.mts` (read-only).

Recorded exposure change, **2026-12-13** (set 13.12 C10, owner decision 13.12, a narrowing; migration 414
unapplied; flags `youth_u21` / `u21_entry` stay **off**, legal opinion pending): **U21 youth is a closed world.**
`athletes.is_youth` is the one switch, and it is **data-based, not flag-based**: the filter holds with every flag
off. **An adult** (any non-staff caller who is not youth) never sees a youth athlete — not their runs, posts,
likes, comments, name, photo, birthday, board row or record. **A youth caller** sees only **themselves and the
staff** (coaches): never an adult member and, since F4 (owner decision 13.12, stricter than #570), never another
youth either: no youth group chat or pack list shared with another athlete, and no youth-to-youth push, inbox row or
mention. Coach and staff posts still reach them. Every club-wide list (leaderboard, pinned posts, celebrations,
birthdays, photo albums) answers empty for them. **Staff** see everyone, as before. **No GPS for youth**: no
route trace, preview, start point or live location of a youth's run, to anyone (staff included), and a youth
caller gets no map of anyone; a youth's race-live position is never stored (phone POST 403
`youth_no_live_location`, `writePosition` refuses LiveTrack too) and a youth cannot host a run-together (POST 403
`youth_no_location`). Notifications pass between two athletes only when neither is youth (staff excepted). It all lives in `src/lib/youth/world.ts`
and rides the existing gates: `callerVisibility` (both directions), `hiddenFromCaller` (per-athlete reads),
`isTestCaller` (now "closed-world caller": a test account OR a youth), `suppressedForActor` (every
member-to-member notification), `clubHiddenIds` (the cached, viewer-independent lists: leaderboard, standings,
club records, club stories, birthday posts, the birthdays lane), plus `forYouthWorld` (`/api/groups`),
`withoutYouthRecords` (a stored records snapshot), `gpsWithheld` / `stripGps` / `routeForViewer(…, youth)` and
`ProjectContext.youth` (the feed projection). The youth list is **cached 60 s per process**
(`youthAthleteIds`; `clearYouthCache()` for tests), and a failed read **reuses the last good list**. **Fails
closed** only when no list was ever read on that instance: a failed youth read then leaves a non-staff
caller with only themselves, withholds GPS, stores no position, and makes a shared list answer its usual error
rather than cache a minor in it; a *missing* column (414 not pasted) is not an error — there are no youth.
**What changes for adults today: nothing** — no row has `is_youth`, so every function hands back its input after
one small indexed read (`idx_athletes_is_youth`, at most once a minute); the only difference is on a failed youth read (above). The
health card (`youth_health`) and guardian consent (`youth_guardian_consent`) are service-role only (RLS on, anon
and authenticated revoked) and **no route reads them yet**: a future one must be `requireStaff`. The `u21` role
can only sit on a youth row (CHECK). Pinned by `src/__tests__/youthClosedWorld.test.ts` (one test per route, both
directions, youth↔youth hidden, youth↔staff visible, + GPS + fast path). Y6 (14.12) closed the boards that read `readRoster(…, { viewer })` (pack page, champions, weekly,
podium, progress — it used to read only a test caller's `scope`, so an adult's roster kept every youth), the pack-leader
screens (`packMembers(db, id, viewer)`), the academy benchmark board and `/api/public/stats`; pinned by
`src/__tests__/youthAdultRoutesY6.test.ts`. Since 28.12 (PR 1417) the public podium names **nobody** (`name` stays, empty, for the
apps) and gives only times of runners who may stand on it (`podiumHidden`: no youth, test account, pace-hider, board opt-out, closed or
unapproved account, or result with no account); any failed read = no podium, not cached. Pinned by `src/__tests__/publicStatsPodium.test.ts`. Y6b (14.12): workout shares (list, respond, create, pack-share push), the notification-prefs
picked runners, `academy/segments` bands, `plans/week?lane=`, follow and the quality session (no youth at all: it feeds a
public post) — pinned by `src/__tests__/youthAdultRoutesY6b.test.ts`. Y5 (14.12) closed the rest of the location surface: no LiveTrack link stored for a youth (race-live
`entries`), no live-map opt-in, no GPX (`activities/gpx`, the youth included), no trace / start point / place from
`garmin/activity-details`, no route in the week story's long run or the academy workout sheet, and nothing to the run-chat
model or its run cards — pinned by `src/__tests__/youthNoLocationY5.test.ts`. Y3 (14.12): a youth's `POST /api/feed/media` is re-encoded by sharp (EXIF/GPS dropped,
always JPEG; an unreadable file such as HEIC is 415 `youth_photo_format`); photo posts and pack stories are pinned
both ways in `src/__tests__/youthMediaY3.test.ts`. If you add a member-facing list of people, a feed read, a map or a push, filter it
through `callerVisibility(db, caller)` / `hiddenFromCaller` / `gpsWithheld` / `sameWorldRecipients`, or a minor
shows up in it.
**A youth's week is only their own** (Y2): `youthPlanReader` (`src/lib/plans/scope-server.ts`) makes a youth read
like an academy-only trainee — their own `weekly_plans` rows (academy or not) or nothing, never the club week or its
day sessions — on the home (`/api/dashboard/weekly`), `/api/me/plan-history`, `/api/plans/week`, the feed week
target and the watch (`loadOwnWeek`, `resendOwnDay`). A failed youth read keeps the club week (not youth data).
Pinned by `src/__tests__/youthOwnWeekY2.test.ts`.
**The run chat's assistant** (flag `run_chat_ai`, **default off**, resolved per caller; a failed read counts as off): `POST /api/run-chat/[chatId]/ai` answers 403
`run_chat_ai_off` right after `canAccessChat`, and the web shows no AI button or "@" suggestion. Pinned by `src/__tests__/runChatAssistantSwitch.test.ts`.
**No AI for youth** (owner rule 14.12, a narrowing; flag `youth_no_ai`, club scope, **default off**; a failed flag read counts as on): `POST /api/run-chat/[chatId]/ai` refuses a model turn (403
`youth_no_ai`) when the chat's runner is a youth or the caller is a youth — staff included — before the turn is
claimed, Stream is read or the model is called; a failed youth read refuses too (`aiWithheld`, `lib/youth/no-ai.ts`; switch `youthGuardOn`, `lib/youth/flag-guard.ts`).
Pinned by `src/__tests__/youthNoAiRunChat.test.ts`.
**No youth GPS stored** (S5 14.12, a narrowing; flag `youth_no_gps_store`, club scope, **default off**): with it on, the
Strava sync / enrich / route backfill, the Garmin sync / detail + history backfills / `activity-details` cache and the Apple
Watch ingest leave a youth run's place and route columns (`STORED_GPS_COLUMNS`) out of the write and upload no GPX file.
Write-time only: nothing already stored is deleted. A failed youth read stores no GPS for that write (route repair
refills adults later). `lib/youth/no-gps-store.ts`; pinned by `src/__tests__/youthNoGpsStore.test.ts`.

**No youth start point to a third party** (S5 14.12, a narrowing; flag `youth_no_weather_point`, club scope, **default off**):
with it on, `GET /api/activities/analysis` sends no Open-Meteo request for a youth's run (no conditions card, for anyone);
a failed youth or flag read withholds (`lib/youth/no-weather-point.ts`). Pinned by `src/__tests__/youthNoWeatherPoint.test.ts`.

Recorded exposure change, **2026-12-13** (set 13.12 C10, a new read + write for minors; migration 415 unapplied;
flag `youth_u21` stays **off**, club scope): **the U21 youth ↔ staff thread**, GET/POST `/api/youth/messages`
(`src/lib/youth/messages-server.ts`). A thread is **one youth and the club's staff** — there is no youth↔youth and no
youth↔adult-runner thread, and no route can make one. **A youth** (own row `is_youth`, status `active`, their role's
`messages` key on in `role_mobile_tab_permissions`) reads and writes **only their own thread** (naming any other id is
403); **staff** (or the super user) list every youth thread and read one by `athleteId`, and may **answer, not open**
(409 `no_thread` until the youth wrote). **Everyone else — every adult runner — is 403** on both verbs. Text only
(1–1000 chars; any other body key 400 `text_only`), append-only (no PATCH/DELETE, the lib never updates or deletes a
row), youth sends rate-limited (5/min, 30/h, from the stored rows, 429 `rate_limited`), writes refused in view-as.
Pushes (`youth_message`) carry **no text**, go youth → staff / staff → that youth only, through
`sameWorldRecipients` + `suppressedForActor`, and a failed youth read notifies nobody. The new `messages` permission
key is seeded for `u21` **only** (both matrices, `DO NOTHING`): a missing row reads as off everywhere and no nav item
or settings row uses the key, so **nothing changes for any other role**. `youth_messages` is service role only (RLS
on, anon/authenticated revoked). Contract `docs/native-contracts/youth-messages.md`; pinned by
`src/__tests__/youthMessages.test.ts`.

Recorded exposure change, **2026-12-14** (Y4, a new read of minors' health answers; no migration; flag `youth_u21`
stays **off**, club scope): **the youth coach's registration queue**, GET `/api/youth/registrations` + POST
`/[id]/approve` / `/[id]/hold` (`src/lib/youth/coach-queue.ts`, `-server.ts`). **Coaching staff only** (a youth row is
never staff here; a failed youth read is 403), `Cache-Control: private, no-store`, writes refused in view-as. The item
carries the questionnaire's health section (בריאות ובטיחות) and the four red flags, **no** contact details, birth
date or intake beyond that. States ride the existing `u21_registrations.status` CHECK (`reviewed` = held by the coach);
a red-flag registration is approved only with `healthCleared: true` (409 `health_review_required`). Approving changes
the status only — no account, mail or push. Contract `docs/native-contracts/youth-coach-queue.md`; pinned by
`src/__tests__/youthCoachQueue.test.ts`. Y7: under 18 the item also carries the stored parent sign-off (typed name,
phone, the "I approve" text + placeholder flag), and approve is refused (409 `guardian_approval_missing`, checked
before health, `healthCleared` does not override it) unless that sign-off is complete on the row. Y8: the queue is gated to the **youth coach**
(`lib/youth/coach-role.ts`: a staff account that leads a youth group in `pack_leaders` — no new role value, no
migration) or an admin; another coach is 403. Only an admin changes a youth group's leaders (403 `admin_only`) and only
a staff account can lead one (400 `youth_group_staff_only`).

Recorded change, **2026-12-11** (T94b, draft — `native_week_summary`, default off): the native
weekly summary. `GET /api/week-summary` returns the CALLER's own runs, km, run time, Garmin run
calories, average sleep and resting HR for one week of their chosen range — self only, no
athleteId parameter even for staff, `Cache-Control: private, no-store` (sleep/HR are health
data). The range (Sun–Sat or Mon–Sun) is the feature's own and lives only in
`lib/week-summary`; it does **not** move the activity-week rule above. Settings: the runner's in
`notification_prefs.weekSummary`, the club default in `app_settings.week_summary_default`
(staff, `/api/admin/week-summary-default`); the runner wins field by field. The push
(`cron/tick` → `lib/week-summary/sender.ts`) goes on the range's last day at the runner's time
and is a dry run until `app_settings.week_summary_push = 'on'`. No migration.

Recorded exposure change, **2026-12-16** (Patrick console, migration 450): `/api/patrick/*`
is the **first route whose input reaches an agent session that can execute on a dev
machine** — the owner's chat to the Patrick agent, which a worker on the owner's Mac hands
to `claude -p --resume`. So the four owner routes (`state`, `messages`, `inbox`, `answer`)
are **owner-only**: `caller.isSuperUser` from the verified JWT (`requirePatrickOwner` in
`src/lib/patrick/core.ts`) — not the `admin` role, not staff. The three
`/api/patrick/worker/*` routes are a **new public bearer surface**: no session, a bearer
whose SHA-256 must match a non-revoked row in `patrick_worker_keys` (hashed, revocable via
`revoked_at`; the raw secret lives only in `~/.patrick/worker-secret` on the Mac, never in
an env var). `worker/say` is capped at 10 rows/minute (429) and snapshots are pruned to 50
per kind. Everything stored is **data**: nothing on the server executes, and the worker's
standing rule is that upload / deploy / git push / exposure changes need a **second
confirmation outside the app** — a chat line is never enough. Push bodies are **fixed
text** ("פטריק שואל — פתח את הקונסולה"), never message content. Snapshots carry queue
ids/titles, agent heartbeats and reports — no member PII. Pinned by
`src/__tests__/patrickConsole.test.ts`.

Recorded exposure change, **2026-12-18** (Q-190 / Q-162, a narrowing; no migration, bucket
policies unchanged): **a replaced profile photo stops being reachable.** Each upload to
`/api/athletes/avatar` is a new object `${athleteId}/${uuid}.${ext}` (`src/lib/images/avatar-paths.ts`),
and after the new URL is saved the previous upload and its variants are deleted (best effort,
only that athlete's own object in our bucket). Before, the path was a stable `${athleteId}.${ext}`
upsert, so every old link served the newest photo and a replaced one was never gone. The image
optimizer only fetches our two Supabase projects (`src/lib/images/supabase-hosts.mjs`, was
`**.supabase.co`) and keeps a resized copy 5 minutes (`minimumCacheTTL: 300`, was 31 days).
Account self-delete also removes both avatar layouts and the `sized/` variants of avatars and
feed photos. Pinned by `src/__tests__/avatarUniquePath.test.ts`, `avatarPathsReaders.test.tsx`,
`sizedImages.test.tsx`, `accountDeleteRoute.test.ts`. Never build an avatar URL from the athlete
id: read `athletes.avatar_url`.

Recorded exposure change, **2026-12-18** (Club v2, Q-210, owner decision; no migration, no server flag):
`GET /api/club/summary` gives **any verified club member** the club's week pack by pack: adherence %, km, attendance
counts, pain-report counts (per pack, per body area, 8 weeks of history, recurring) and member counts. **Names are
staff only** (`isStaff || isSuperUser`, the `requireStaff` predicate): `painReports.reporters` (name, photo, pack,
area, time) and each attendance `missed` list are built only for a staff caller and are `null` for everyone else, so a
runner's payload carries no teammate name or id. The enforcement point is `loadClubSummary` (`src/lib/club/summary.ts`),
not the client: never ship the names and hide them on the screen. The counts cover the whole active, approved roster
and are **not** filtered through `callerVisibility` (youth and test accounts are counted, never named to a runner), so
a new per-person field must be staff-only or filtered first. Pinned by `src/__tests__/clubSummaryRoute.test.ts` and
`clubSummary.test.ts`.

Recorded exposure change, **2026-12-28** (owner decision 28.12; flag `health_declaration`, **default off**, admin-only to switch):
`GET /api/admin/health-declaration` lists **names and statuses only** (status, signed on, valid until, version): never an answer, nor why
a form waits. The owner and admins see the club, the academy manager the academy's members, an academy coach their own trainees now.
Everyone else, a club coach too: 403. Admins and academy coaches get only members known to be 21 or more, and members of the under-21 club
are in no list at all; `notShown` counts, with no name, whoever is left out for age or a missing birth date. **Answers are opened one
person at a time** (`GET /api/admin/health-declaration/[athleteId]`, its PDF and signature), always through `mayReadAnswers`
(`src/lib/health-declaration/rules.ts`), and each opening is recorded before anything is shown. Switch off, or no approved text: 404.
A new reader goes into `mayReadAnswers`, never into a route. Pinned by `src/__tests__/healthAnswersRoles.test.ts`.

Recorded exposure change, **2026-12-28** (R52; flag `native_pack_evening_map`, club scope, **default off**, also needs `route_area_cut`):
`GET /api/packs/[id]/evening-map` gives **a member of that pack, or staff**, one map of where the pack ran this evening, and who ran:
name, photo, whole km. Staff get the same answer as a member. The lines are one mixed list: none says whose it is, and there is no hour,
pace or id. The areas around starts and ends are left out for everyone. Only viewers and runners known to be 21 or more; runs marked
"רק אני" are out; under 4 runners there is nothing. Made once, at 21:30, and shown until the next day at 16:00. Switch off: 404; not
of the pack: 403. Contract `docs/native-contracts/pack-evening-map.md`.

Recorded exposure change, **2026-12-28** (flag `signin_password`, **default off**, admin-only to switch; migration 467): a member known
to be 21 or more may choose a password. `POST /api/auth/password` and `/api/auth/password/forgot` are public and give **no
session**: a right password mails the sign-in code, and `/api/auth/email-code` opens the session as before.
`GET /api/me/password` tells only the signed-in member whether they chose one. With `staff_password_reset` too (default off), an admin
may mail a member a one-time link, and sees neither the link nor the address. Nobody, staff included, can read a password.
Switch off: 404. Contract `docs/native-contracts/signin-v2.md`.

Recorded exposure change, **2026-12-28** (R179; flag `join_account_first`, club scope, **default off**, counts only with
`native_join_flow`): after the mailed code, `POST /api/public/join/verify` also gives a new person a session of **an account that
waits** (`invited`, `approved = false`). With it they read their **own** request, on any phone (`POST /api/public/join/mine`);
`requireSession` answers 403 to everything outside `src/lib/auth/approval-gate.ts` until the club approves, pinned by
`src/__tests__/invitedReachesNoClubContent.test.ts`. No such account is made at the address of a member, of staff, of the academy or of
somebody who was removed. Switch off: as before. Contract `docs/native-contracts/signin-v2.md`.

Recorded exposure change, **2026-12-28** (item 167; flag `usage_view`, **default off**, admin-only to switch): `GET /api/admin/usage`
gives **the super user alone**, from the verified session and never while viewing as somebody, who opened the app and the website: totals
by pack, role and version, and one line per member with only what an admin's people screen shows already (name, pack, role, last opening,
last opening of the website in 30 days, notifications on or off); a person's version is in the totals alone. An admin gets 403. It reads only what is stored already and collects nothing: no screens, minutes,
place, IP, device name, phone number or e-mail address. **Named only when known to be 21 or more** (`surelyNotU21`); the rest are in the
numbers, and so is whoever has admin as their main role (the people screen leaves them out); the answer says how many of each. The page
carries `ph-no-capture`. A list past 500 says how many are missing. The answer never rests on the device
(`src/lib/swr-persist.ts`). Switch off: 404. A new field here is a new exposure. Pinned by `src/__tests__/adminUsage.test.ts`.

Recorded exposure change, **2026-12-30** (native screens that needed fields the app never got; all additive, own data unless said): (1) `GET /api/load-sleep` nights carry `bedtime`/`wake` ("HH:MM", null when unknown) — new stored health data (migration 470, `athlete_wellness.sleep_start_local/sleep_end_local`, nullable, no backfill), same gate as before (flag `own_load_sleep`, 404 under 21 and in view-as). (2) `GET /api/club/summary` (any verified member) gains `km.academy` — bare aggregate numbers, **null while 2 or fewer members are academy** — and `mine`, the viewer's OWN pack only (id, name, rank, packsRanked, ranToday, packRanToday, packSize); `packRanToday` is **null for a pack of 2 or fewer**, because with the viewer's own `ranToday` it would say whether the one other member ran. No names, ids or faces of others. (3) `GET /api/wellness` days cap 31→56 and `maxHr {profileBpm, observedBpm}`, own data, no-store. (4) Academy trainee day cards carry `watchDelivery` (pending/received/failed + a retry hint enum, never the raw error), derived from `workout_deliveries` rows that already drove `onWatch`/`sentAt`. (5) `GET/PATCH /api/me/my-data` — max HR, zones, VO2 series, pace ranges; self-or-staff via `mayActFor`, 404 in view-as; the PATCH writes only `athletes.max_hr_bpm` (integer 120..230 or null) and changes only how that athlete's own %-HR plan steps are graded. Security-reviewed before merge; migration 470 is pasted by hand like all others.

Recorded exposure change, **2026-12-31** (owner's choice 31.12; flag `native_member_chat`, **default off**; migration 471): `/api/member-chat*` are
private conversations between **any two members**, the first adult-to-adult private text in the app. The server holds the switch for both people.
- Only two people, and never through view-as (403, reading too). No route gives a conversation to staff; what staff read is one message its
  recipient reported (`member_message`), and only an admin reads its words.
- Both must be known to be 21 or more (`standingOf`): under 21, and a missing birth date, are refused and not listed. Staff are not an exception.
- Block: whoever blocked cannot write (409) and does not see the conversation in the list. Whoever **was** blocked is never told: their message is
  saved as `held` and never delivered. A failed read of blocks sends nothing. A new reader of the table must leave out `held`.
- Since 2.1.2027 (Ofer) the sender sees `receipt` on their own messages: sent, delivered (migration 473), read. A `held` one always says `sent`.
  Whoever turned read receipts off neither shows nor sees `read` (`receiptOf`, `lib/member-chat/rules.ts`).
- Contract `docs/native-contracts/member-chat.md`, pinned by `src/__tests__/memberChat.test.ts`.

Recorded exposure change, **2026-12-31** (owner's ask 31.12: alerts in the app and by mail, a monitoring screen outside the app):
(1) `POST /api/sentry/alert-hook` sends the owner a push **and a mail** (`notifyOwnerAlert`, address fixed to `SUPER_USER_EMAIL`), with
the level, what broke, app or server and the version. The words come from fixed lists (`lib/sentry-alert/describe.ts`); nothing from the
payload is copied. With the database down the mail still goes. The level is read from the Sentry rule's name, so a rule is named
"P0 · …" / "P1 · …". (2) `cron/tick` leaves one Sentry log line, `club_counts` (`lib/monitor/club-counts.ts`), every 5 minutes: **counts only**
(members, joined and active today, Garmin, notifications, sign-ups, iPhone versions), no name, id or address. A field added there goes to an
outside service: it must stay a number. Pinned by `src/__tests__/clubCounts.test.ts` and `q108PushIdsSentryHook.test.ts`.

Recorded change, **2027-01-01** (owner): a U21 request (`u21_contact_requests`) is a regular request with no way into the app. Admins get a
push and a mail that name nobody (`lib/u21/contact-notify.ts`), and the rows are in 'פניות' and on the entry queue, **for admins alone**. Staff mark
`joined` (shown as approved, handled by hand for now: no account, Ofer 2.1). `/api/u21/move` takes a waiting club or academy applicant there and back, **the academy manager and admins**, person
by person and never by age; `signup_requests.status = 'moved'` is then on no waiting list and cannot be approved. Needs
`supabase/drafts/u21_joined_and_moves.NOT-RUN.sql`. Contract `docs/native-contracts/u21-contact.md`, pinned by `src/__tests__/u21Moves.test.ts`.

Recorded exposure change, **2027-01-01** (owner's yes 1.1, 08:48; the screen waits behind `native_club_numbers`, **default off**): `GET /api/club/numbers`
gives any verified member the club's km of a week or a month by pack, academy track and day, and the km of the members of **their own** pack or track as a
sorted list of bare numbers: no name, no id, which one is theirs. Whoever left the boards (`leaderboard_opt_out`) has no bar for anybody else. A test account
and a U21 youth get an empty answer. Since 2027-01-02 it also names the **podium** (Ofer's design of 2.1): the three with the most km of that week or month,
id, name, photo, pack or track and km, with the same people left out as on `groups/leaderboard` (`podiumOf`), now for the 12 months back too. Contract `docs/native-contracts/club-numbers.md`, pinned by `src/__tests__/clubNumbersBoard.test.ts`.

Recorded change, **2026-12-31** (flag `group_weeks`, admin-only, **default off**; no migration): one week for one pack, for a level of the academy or
for one coach's trainees, and another trainee's week as a draft (`/api/plan-builder/group-week`, `docs/contracts/group-weeks.md`). A pack's own week is
`body.packWeeks[n]` on the club's version, and `weekly_plans` then holds three lists plus `builder`: read a club week by lane, never `workouts` alone, and
write the row only through `rowOf` (`lib/plan-builder/pack-weeks.ts`). A coach reads and writes only their own trainees; no new personal data is read.

Recorded change, **2027-01-01** (Ofer's ask; no migration, no new reader): the academy manager and admins choose an applicant's track and level on
the card, and may move them to the club and back (`place`, `to_club`, `from_club` in `PATCH /api/academy/candidates`, `lib/academy/place-server.ts`).
Written in the form's own answers, kept apart in `intake.staffPlace`; only the account the academy's form opened is written, never a member's. The
intake has **seven** stages: read events through `lib/academy/funnel.ts`, where an old `intro_call` is the call. Pinned by `src/__tests__/academyPlace.test.ts`.

Recorded exposure change, **2027-01-01** (Ofer asked for a search over everybody who signed up): `POST /api/admin/signup-search`
`{ q }` (writes nothing; a POST so that a typed phone or mail stays out of request logs) finds one person by name, mail or phone over every form and every state (`lib/admin/signup-search-server.ts`). It is not behind the
personal `inquiries_access` list, so its rule is its own, and no track is open to anybody who does not already handle it
(`signupSearchScope`): club = whoever lets people in, academy = the academy manager and admins, **UNDER 21 = an admin or the super
user, never in view-as**. Anybody else gets nobody under 21 by any mark (the form, `is_youth`, or the same mail), and a failed read of
that is a 503. Phones: an admin, or the academy manager for an academy person. Never the answers of a form, a birth date or a parent's
phone. `no-store`, and kept in no cache on the device. Pinned by `src/__tests__/signupSearch.test.ts`.

Recorded exposure change, **2027-01-02** (flag `native_mgmt_signup_answers`, **default off**, admin-only): `GET /api/admin/leads?card=1` and the search above also say
what a person asked for (pack or level, best result), and the first also their answers in the club's form with the age, **after the decision too** (until now only
while the request waited). Each form only to whoever reads it already (`formReads`, `lib/admin/signup-answers.ts`): the club's to approvers, the academy's to the
academy manager and admins, nobody in view-as. Never the birth date or a parent's phone. Contract `docs/native-contracts/signup-answers.md`, pinned by `src/__tests__/signupAnswers.test.ts`.

Recorded change, **2027-01-02** (Ofer's yes; flag `native_mgmt_signup_twins`, **default off**, admin-only; needs `supabase/drafts/signup_twins.NOT-RUN.sql`): one person who signed
up twice under two mails. `GET /api/admin/leads?card=1` marks them for approvers, with names and the reason, never a phone or a mail, and **never anybody under 21, not even for an
admin**. `/api/admin/signup-twins` shows two waiting sign-ups side by side and joins them: always a person's decision, nothing is sent, nothing is deleted. One is set aside (`moved`,
or the archive with `TWIN_ASIDE_REASON`), and chosen details **change places** between the two rows, so the way back (30 days) is the same change again and no copy is kept. An academy
form needs the academy manager. An account somebody was let in with is never joined here. Contract `docs/native-contracts/signup-twins.md`, pinned by `src/__tests__/signupTwins.test.ts`.

Recorded change, **2027-01-02** (the second stage of the same; flag `native_mgmt_account_join`, **default off**, needs the one above and `supabase/drafts/account_joins.NOT-RUN.sql`): one person with two
**accounts**. `/api/admin/account-join`, **admins only**. The account with the history stays as it is; the other goes to sleep (`removed`, no leaving date) and **nothing is deleted**, unlike `merge_athlete_rows`.
All of it is one database function, and the way back (30 days) is exact. An address moves only when it was **proven** (a mailed code or a sign-in): whoever holds it opens the account that stays.
An account with any right never sleeps. A deletion of the account takes the sleeping one along (`purgeSleeping`). A new table that holds what a person did goes into the list in `join_accounts`.
Contract `docs/native-contracts/account-join.md`, pinned by `src/__tests__/accountJoin.test.ts`.

Recorded change, **2027-01-01** (Ofer: one sign-up form; nothing new is read by anybody): while `web_signup_v3` is on, `SignupFlow` is the site's only
sign-up. `/academy-register` keeps its address (sent links, the iPhone app's list) and draws it through `AcademySwitch`; a personal `?i=` link gets the two
academy tracks and sends its `inviteToken`, and only a card that is `existing` or `imported` still gets the academy's own page. `/academy` and `/join/onboard`
redirect to it. A Strava sign-in nobody in the club matches writes **no row and opens no session** any more: it goes to the form. `/welcome` without a link the
club knows goes to `/?signin=1`. The logo has one place: centred, 44px, under the photo (`door.tsx`). Pinned by `src/__tests__/oneSignupForm.test.tsx`.

Recorded change, **2027-01-02** (Ofer's ask): `/api/admin/registrations/to-academy` lets a request for the club straight into the academy, with a coach and an
academy pack and **no club pack** (`lib/academy/from-request.ts`). For an approver who also manages the academy; the GET gives them the coaches' names and the packs. The screen is the iPhone app's only (Ofer, same day: the website gets no new screens).
The card goes through `acceptAction`, the one acceptance. Contract `docs/native-contracts/request-to-academy.md`, pinned by `src/__tests__/requestToAcademy.test.ts`.

Recorded exposure change, **2027-01-02**: `GET /api/setup` gives the caller alone, from the session, what their own sign-up form said:
`young` (yes/no, under 21) and, while the account has no birth date, `birthDateAsked` from their approved club request or their academy form (`askedBirthDate`), never while viewing as somebody. The server
never copies the date to the account: they see it filled in on the details step and save it. Pinned by `src/__tests__/approvedAppLink.test.ts`.

Recorded change, **2027-01-02** (Ofer's ask; flag `shelter_button`, admin-only, **default off**): a small red button in the header; a tap opens the
nearest public shelters in Tel Aviv-Yafo and the way there in Google Maps (`components/shelter/`). **The location stays on the phone**: `GET /api/shelters`
takes no parameter and must never take one, and nothing about where somebody stands is stored or sent. The city's layer also holds staff names and phones:
only `parseLayer` (`lib/shelters/city.ts`) reads it. A place that may be shut is left out, never ranked lower. The website cannot know about an alert; our app sends none.
Contract `docs/native-contracts/shelters.md`, pinned by `src/__tests__/shelterNearest.test.ts`.

Recorded change, **2027-01-02** (Ofer): **a trainee of ONLINE is in no academy pack**: a coach and a plan of their own; they move to TEAMS first. `keptOutOf` (`lib/academy/injured-band.ts`) is the one rule, every route that
puts a trainee in a level asks it, and moving to ONLINE takes the pack off. The injured pack is known by a mark in `pace_profile.kind`, which a new name does not take away. Pinned by `academyOpenPacks.test.ts` and `packCoach.test.ts`.

Recorded change, **2027-01-02** (Ofer; no switch of its own, no migration): **an academy pack has a coach, and the coach follows from the pack.** Kept in `academy_bands.pace_profile.coachId`
(`lib/academy/pack-coach.ts`), set by whoever runs the academy (`PUT /api/academy/packs/[id]/coach`, behind `academy_open_packs`). Who coaches a **person** is still the pairing alone. Accepting (`bandId` in `accept`),
and every manager's move to a pack (`followPack`), bring the pack's coach, whoever coached them before: **one coach takes the whole pack, with no limit of trainees anywhere** (`coachCapacity` only travels for older apps). A new route that puts somebody in a pack calls `followPack`. Only in TEAMS: staff choose the track first (`track` in `accept`), and a trainee of ONLINE has a coach of their own, never the pack's. Pinned by `packCoach.test.ts`.

Recorded staff read, **2027-01-02** (Ofer: coaches check everybody's pack before a week goes out; behind `packs_both`, per person, off by default): `GET /api/admin/packs-both` gives an academy coach
**the whole academy** by pack: names, pack, track, coach, and whether there is a test. `mine` marks their own; moving and the injured stay their own alone. No address, age, pain or health. Pinned by `packsBoth.test.ts`.

Recorded staff read, **2027-01-02** (Ofer: place those who wait, then accept them with the placement in front of me): **an applicant of the academy may be put in a pack, with its coach, before the acceptance**
(`waitsForAnswer`). It lets nobody in and tells nobody; the coach hears of them at the acceptance. `packs-both` names them beside the trainees, marked as waiting: to an academy coach only once they have a pack. Nothing else of an applicant reaches a coach. Contract `docs/native-contracts/academy-accept-pack.md`.

Recorded change, **2027-01-02** (Ofer): **packs 1 to 4 are the club's and the academy starts at 5** (`isClubNumber`, `lib/academy/bands.ts`). The academy's old level 4 is offered nowhere; "דבוקה 4 …" in an old form is still read.

Recorded staff read, **2027-01-02**: `GET /api/admin/entry-queue` (gate unchanged) gives `phoneKind`: `iphone | android | unknown`, beside a partial connection of somebody who was let in. Only the kind: no
device name, version or address. Contract `docs/native-contracts/garmin-standing.md`, pinned by `src/__tests__/phoneKind.test.ts`.

Recorded change, **2027-01-02** (Ofer's yes; no switch): every approval into the club first asks whether the same person also waits for the academy
(`askWhereFirst`, `lib/academy/also-academy.ts`): 409 `waits_for_academy`, nothing written, and the approver answers `place: 'club' | 'academy'`. A new way to let somebody into the club calls it too.
"academy" lets nobody in and sends nothing. The approver reads only the name, the date and form or file. On the site every approval goes through `approvalFetch`, which opens the one sheet (`WherePlace`).
Linking a card (`linkCard`) archives an untouched line of the academy's file that holds the account. Contract `docs/native-contracts/approve-also-academy.md`, pinned by `src/__tests__/alsoAcademy.test.ts`.

Recorded staff read, **2027-01-02** (Ofer's ask; no switch on the server, no migration): `GET /api/academy/candidates` and, for an applicant slower than every club pack, `GET /api/admin/join-requests`
say where to put somebody and under which coach (`recommendPlace`, `lib/academy/recommend-place.ts`): a calculation from the result they gave, **for whoever runs the academy alone**, and a suggestion only.
No AI and no health answer. Contract `docs/native-contracts/academy-recommendation.md`, pinned by `src/__tests__/recommendPlace.test.ts`.

## The AI parser — the accuracy-critical path

`src/lib/ai/parser.ts` + `prompt.ts`. Two tiers:

| Input | Path | Model |
|---|---|---|
| Image / PDF | Claude vision | `claude-opus-4-8`, adaptive thinking, `effort: 'low'` |
| Text | Regex first (free), Claude on failure | `claude-haiku-4-5-20251001` |

Both model IDs are current and valid. The API shape is correct for Opus 4.8:
`thinking: { type: 'adaptive' }` + `output_config: { effort }`. On this model family
`budget_tokens` and `temperature`/`top_p`/`top_k` return **400** — don't add them.

**`effort: 'low'` is a deliberate latency choice, not a quality oversight.** Default
`high` pushed dense 3-column Hebrew plans past Vercel's 300s ceiling (hard 504).
Low keeps adaptive thinking on so pace ladders still read correctly. If a ladder is
ever misread, bump to `'medium'` before anything else.

Guardrails worth knowing before you touch this:
- The coach's **notes are the source of truth for pace**. `paceFromNotes()` re-derives
  the Group 1 pace from the notes and overwrites the model's number when they disagree.
- `validateAndFixStep()` repairs distance-vs-time misclassification using Hebrew and
  English unit regexes. The unit guards exist because an earlier version turned every
  "50 דקות" long run into 3000 m.
- `extractJson()` is a brace-counting, string-aware extractor — the model occasionally
  wraps JSON in fences or adds a stray sentence.
- One automatic retry on parse failure with a "return only JSON" nudge.

These behaviors are covered by tests (`src/__tests__/`). **If you change the parser or
prompt, run `npm test` — that suite is the regression net for plan-parsing accuracy.**

Known latent issue: the vision call is non-streaming at `max_tokens: 24000`. The
Anthropic SDK guidance is to stream above ~16K to avoid HTTP timeouts. Streaming would
also give better failure behavior against the 300s ceiling.

**A warm-up, a race or a test, and a cool-down of one day are ONE workout** (Ofer, 2027-01-02). The prompt used to ask for three parts, and the
watch got three workouts. `onePractice` (`lib/plans/one-practice.ts`) joins a reading that still comes cut, and a club draft saved before. A day
that already went out in parts is left alone: deliveries and matched runs point at its keys. Morning and evening stay two.

## Garmin integration

Unofficial API via the `garmin-connect` package — no official partner API, so it can
break when Garmin changes things. Tokens live encrypted in `athletes.garmin_auth`.

`src/lib/garmin/converter.ts` maps parsed workouts to Garmin's step DTOs. One flag
matters: `ConvertOptions.paceTarget`.

- **Off (default, club athletes):** pace is info-only text — no watch alerts.
- **On (academy athletes):** emits a Garmin `pace.zone` target — the watch beeps when
  the runner drifts off pace.

Set per-athlete from `is_academy` in `POST /api/garmin/push-workouts`.

## Monitoring

**Sentry** (org `madregot`, project `madregot-web`, EU region) handles errors and
performance for web and server; **PostHog** handles usage. Init is in
`src/instrumentation-client.ts`, `sentry.server.config.ts`, `sentry.edge.config.ts`
and `src/instrumentation.ts`; shared options and PII scrubbing in
`src/lib/sentry/options.ts`. Traces 10% in production, 100% elsewhere; logs on;
Session Replay off; `sendDefaultPii: false`. Every `/api/cron/*` route is wrapped in
`monitorCron()` (`src/lib/sentry/cron.ts`), whose schedule comes from `vercel.json`.
A new cron route should be wrapped too. Source maps upload in the build only when
`SENTRY_AUTH_TOKEN` is set (Vercel Preview + Production).

Every API 5xx reaches Sentry tagged `route` + `status` (Q-052). `src/lib/sentry/capture-5xx.ts`,
installed in `src/instrumentation.ts`, hooks `Response.json` (so `NextResponse.json` too) and
attaches the last error that request passed to `console.error`; keep logging the error in the
catch, or the event has no stack. 501/503 go as `warning`. A 5xx built with `new Response(...)`
is invisible to it: call `reportRouteError`. `sentryCapture5xx.test.ts` fails otherwise.

## Scheduled work

| Job | Trigger | Notes |
|---|---|---|
| Activity sync | GitHub Actions hourly → `POST /api/cron/sync` | Vercel Hobby crons cap at once/day, hence Actions |
| Activity sync | Vercel cron 03:00 UTC → same route | |
| Academy report | Vercel cron Mon 05:00 UTC → `/api/cron/academy-report` | |

All gated by `Authorization: Bearer $CRON_SECRET`. `cron/sync` runs Garmin and Strava
via `Promise.allSettled` so one provider failing doesn't block the other, then writes
`weekly_km_snapshots`.

## i18n

`next-intl`, cookie-based (`NEXT_LOCALE`), **Hebrew default**, no locale in the URL.
`messages/en.json` and `messages/he.json` are at 6212 keys each — keep them in sync;
adding a key to one and not the other is the common mistake.

Adoption is partial: 217 of 422 `.tsx` files under `src/components` use `useTranslations` (plus 52 under `src/app`), counted 2026-11-27. Several (notably the
Academy components and `WorkoutEditor`) have hardcoded Hebrew. New user-facing strings
should go through `useTranslations`.

## Working in this repo

**Before committing:** `npm run check`.

**Bumping the version: `npm run version:bump`, never by hand.** It writes the next
patch after the highest version that ever existed (origin/main, the `releases` table,
main's commit subjects) into `package.json` and `src/lib/version.ts`. Several sessions
ship in parallel; bumping from your own branch's base made numbers run backwards and
repeat (2.41.232–2.41.239 shipped twice, 2026-10-18/19), which breaks What's New, the
releases table and the "stuck on an old version" detector. Run it last, right before
the release commit, after rebasing on origin/main.
`npm run version:bump -- --if-live` bumps only when main's version is already live on
`production` (prints `skip: …` otherwise) — the mode for automation, since the release
train ships the approved SHA verbatim and never bumps by itself (Q-166).

**Adding a dashboard tab:** nav item in `src/components/Header.tsx` → `allTabs` in
`src/app/dashboard/settings/page.tsx` → `nav.*` key in both message files → seed
`role_tab_permissions` + `role_mobile_tab_permissions` in a new migration.

**Adding a DB column:** new numbered migration in `supabase/migrations/`. It must be
run **manually in the Supabase SQL editor** — there's no migration runner, and nothing
in CI or deploy applies them. Use `IF NOT EXISTS` / `ON CONFLICT DO NOTHING`, and
consider a graceful fallback in any route that reads the new column.
**A new `REFERENCES` to a table this one already references breaks prod on paste:** every
unhinted embed between the two (`athletes.select('groups(name)')`) starts failing with
"more than one relationship was found" — that is how 125 took the feed down. Hint the
embeds (`groups!group_id(name)`) first; `schemaEmbedAmbiguity.test.ts` fails until you do.

**Hotspots** (by churn — expect these to be messy and change often):
`dashboard/page.tsx` (1352 lines), `dashboard/settings/page.tsx` (1398),
`dashboard/plan/new/page.tsx` (1642), `components/Header.tsx`, `components/ActivityFeed.tsx`.

**Performance note:** `/dashboard` ships 117 kB of page JS (233 kB first load) as a
single client component — the heaviest route by far. Worth splitting if you're
already working in there.

**Docs:** `docs/academy-feature.md` is a genuinely useful design doc with a
file-by-file seam map. `GROUPS_REDESIGN_SUMMARY.md` covers the pace-offset group model.
**Face recognition:** read `docs/face-recognition-legal-requirements.md` (legal and App Store checklist,
not legal advice) and the design `docs/reviews/face-recognition-2026-12-15.md` before any face work.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
