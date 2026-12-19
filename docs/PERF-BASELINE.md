# PERF-BASELINE — web / server (native#325)

The baseline the efficiency reviewer compares against. Taken **2026-12-19** at `main` = `da338ee0a`.

Rule for this file: a number is either **measured** (with its source) or **TBD — needs &lt;source&gt;**.
Nothing is estimated. The numbers here were taken on computer 2, which has no prod access, no Vercel or
Sentry dashboards and no device, so every production timing is still TBD (§2). The script that fills
those in is here, ready to run.

The native app's own baseline (request counts and round trips per screen) is a separate document,
`ios/docs/PERF-BASELINE.md`, in the native repo. The code comments `PERF-BASELINE §8 layer 2`
(`src/lib/cache/shared.ts`) and `PERF-BASELINE fix B` (`src/lib/auth/local-jwt.ts`) refer to that earlier
server note. This file is the web/server baseline.

## 1. Setup facts (measured, from the repo)

| | Value | Source |
|---|---|---|
| Function region | `fra1` (crons pinned to `fra1` too) | `vercel.json` |
| Routes in the build | **806**: 803 dynamic (`ƒ`), 2 static (`○`: `/.well-known/apple-app-site-association`, `/preview/academy`), 1 `/serwist/[path]` | `next build` route table, CI run 50461368584 |
| API route handlers | **622** (`src/app/api/**/route.ts`), of which 15 are `/api/cron/*` | build table + `find` |
| Page routes | **184** pages in the build (`page.tsx` files: 180). 101 are under `/dashboard`, 52 under `/preview` | build table |
| Middleware | one `Proxy (Middleware)` on every matched request | build table |
| Static prerender | 174 static pages generated in 1.42 s | CI build log |

Next 16's build output no longer prints per-route JS sizes ("First Load JS"), so **bundle size per route is
TBD — needs a local `next build` + `@next/bundle-analyzer` (or `.next/` chunk sizes) on the main Mac.** It was
not run here: a full build doesn't fit in computer 2's memory alongside the other lanes.

## 2. TTFB per main route — TBD (needs a run against prod)

**TBD — needs:** the owner (or the `prod-smoke` workflow, if one day it runs this script) to run
`scripts/perf-ttfb.mjs` against production and paste the table here. Computer 2 runs nothing against
prod. Vercel Speed Insights (TTFB p75 per route, real users) is the other source. It needs the Vercel
dashboard and is also TBD.

```bash
# unauthenticated (public pages measured for real; API rows measure the 401 path)
PERF_BASE_URL=https://www.madregot.app node scripts/perf-ttfb.mjs
# signed-in API reads: a Supabase access token for a TEST account (sent on stdin, never printed)
PERF_BASE_URL=https://www.madregot.app PERF_BEARER="$TOKEN" node scripts/perf-ttfb.mjs
```

The script makes GET requests only, one at a time, with 6 runs per route by default (`PERF_RUNS`). Run 1 is
shown on its own as **first**, the nearest thing to a cold function. p50 and p95 are over the warm runs.
**server** is TTFB minus DNS, TCP and TLS, so it is the time spent in Vercel and the function. `edge→fn` is
read from `x-vercel-id`. The script prints a markdown table in this layout:

| Route | HTTP | TTFB first (ms) | TTFB p50 (ms) | TTFB p95 (ms) | server p50 (ms) | bytes | x-vercel-cache | edge→fn |
|---|---|---|---|---|---|---|---|---|
| `/` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/login` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/welcome` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/privacy` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/support` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/offline.html` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/dashboard` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/dashboard/week` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/feed` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/ping` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/version` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/health` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/features/me` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/feed?limit=30` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/dashboard/weekly` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/notifications/unread` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/athletes/me` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |
| `/api/activities?scope=self&limit=200` | TBD | TBD | TBD | TBD | TBD | TBD | TBD | TBD |

Why these routes:
- The public pages and `/offline.html` are the first paint for a new visitor and for the PWA.
- `/dashboard`, `/dashboard/week` and `/feed` are the signed-in pages. Without a session cookie they redirect,
  so without a cookie they measure only the middleware and the redirect.
- `/api/ping` touches no database, so it is the floor: Vercel plus the function, without Supabase.
  `/api/health` makes three DB reads, and the gap between the two is roughly the cost of the DB round trips.
- The last six are the reads the native app makes most often at launch and on tab switches. Their
  signed-in numbers need `PERF_BEARER`.

How to read a run: with no token, the `/api/*` rows show how fast a request is rejected (a 401), not how fast
the read is. Compare `server p50` across runs, not `TTFB`, because the network to the client changes from
place to place.

## 3. Other production numbers — TBD

| Number | Source that has it | Who / what fills it in |
|---|---|---|
| TTFB p75 per route, real users | Vercel Speed Insights | owner, Vercel dashboard |
| Function duration p50 / p95 per route, cold-start rate | Vercel → Observability / Functions | owner, Vercel dashboard |
| Error rate and slow transactions per route | Sentry Performance | owner, Sentry |
| Supabase query time for the hot reads (feed, activities, notifications) | Supabase → Query performance / `EXPLAIN ANALYZE` | owner, Supabase SQL editor |
| `cron_tick_locks.duration_ms` trend | prod DB | owner, read-only SQL |
| Bundle size per route | local `next build` + analyzer | main Mac |
| Device timings (cold launch → feed painted, etc.) | Instruments on a device | main Mac (native baseline §10) |

## 4. CI timings (measured, `gh run list` / `gh run view`)

Last 10 green `CI` runs on `main` (2026-12-19 05:13–07:44 UTC), measured from the run being created to its last update:

| | Value |
|---|---|
| Wall clock | min **122 s**, median **155.5 s**, max **301 s** |
| Run 50461368584 (`da338ee0a`), per job | typecheck 50 s · lint 17 s · test shard 1 145 s · test shard 2 133 s · build 111 s · check 2 s |
| Critical path | the test shards (they run in parallel with typecheck, lint and build) |

## 5. Test suite (measured, same run)

| | Shard 1/2 | Shard 2/2 |
|---|---|---|
| Test files | 811 passed, 1 skipped | 811 passed |
| Tests | 9,636 passed, 5 expected fail, 1 skipped | 10,316 passed, 13 expected fail |
| Vitest duration | 126.6 s (import 155.8 s, tests 90.8 s, transform 35.4 s, environment 27.3 s) | 114.2 s (import 141.4 s, tests 82.2 s, transform 32.9 s, environment 21.8 s) |

Total: **1,623 test files (1 skipped), 19,952 passing tests**. Both shards spend more time importing modules than
running the tests. That is the first thing to look at if CI gets slower.

Slowest test files in that run:

| ms | file | tests |
|---|---|---|
| 5,650 | `youthClosedWorld.test.ts` | 50 |
| 4,575 | `raceDayDryrun.test.ts` | 7 |
| 4,064 | `reviewerCallerScope.test.ts` | 54 |
| 3,257 | `raceLiveSpectator.test.ts` | 6 |
| 2,932 | `i18nSweep9.test.tsx` | 39 |
| 2,770 | `cronTickNoChatPurge.test.ts` | 1 |
| 2,768 | `i18nSweep5.test.tsx` | 35 |
| 2,443 | `storiesClubNumbersI18n.test.tsx` | 17 |

## 6. Already measured elsewhere

- Race-live spectator board: queries per poll fell from 8.50 to 1.23. The in-process p50 / p95 are in
  `docs/race-live-perf.md`.
- Build: compiled in 15.0 s, TypeScript inside `next build` took 43 s (CI run 50461368584).

## 7. Re-taking the baseline

1. Run `scripts/perf-ttfb.mjs` (§2) at the same time of day. The Garmin and Strava syncs run every 5 minutes
   from 02:00 to 21:59 UTC and load the DB.
2. For §4 and §5: `gh run list --workflow ci.yml --branch main --status success -L 10`, then
   `gh run view <id> --json jobs` and `gh run view <id> --log` (look for the `Test Files`, `Tests` and
   `Duration` lines).
3. Update the date and SHA at the top of this file.
