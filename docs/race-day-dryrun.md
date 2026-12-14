# Race-day dry run (Valencia, 2026-12-06)

A rehearsal of race morning's phone-position traffic: **25 runners post their position every
20 s (±3 s) for 4 h** while **10 viewers poll the board every 30 s**. The run reports errors (5xx /
network), rate-limit hits (429), other rejections by error code, latency (p50 / p95 / max) per
endpoint, and how far each runner's stored track drifts from the distance their phone measured.

The scenario lives in `src/lib/race-live/dryrun.ts` and runs two ways:

| how | what it exercises | latency numbers |
|---|---|---|
| `npx vitest run src/__tests__/raceDayDryrun.test.ts` | the REAL `POST …/position` and `GET /api/race-live/{eventId}` handlers against the in-memory DB, a full 4 h on a fake clock in ~1 s | not meaningful (in-memory) |
| `npx tsx ./scripts/race-day-dryrun.mts …` | a LOCAL dev server over HTTP with seeded data, real time | real (local) |

The runner model mirrors the phone app: counters from the runner's own start (corrals spread over
10 min), paces 4:00–6:30 /km, GPS measuring 1 % long, a runner who crosses the line sends that point
and stops sharing, and **3 phones restart mid-race**: 180 s offline, then `resume: true` with counters
from 0, adding the server-returned base from then on. `--double-send <p>` adds retries 1 s after a
post — those SHOULD be 429 and are counted apart from unexpected 429s.

PASS = no errors, no unexpected 429, no other 4xx, every intended double send was a 429.

## In-process result (main, 2026-11-28)

```
Race-day dry run: 25 runners every 20±3s for 4.00 h, 10 viewers every 30s, 3 phone restarts, seed 6122026
POST    n=15865  statuses={"200":15865}
BOARD   n=4800  statuses={"200":4800}
errors (5xx/network): 0
rate-limit hits (429): unexpected 0, intended double-sends 0/0
rejected (other 4xx): {}
max track error: 0 m (restarted phones: 703 m — the offline stretch)
RESULT: PASS
```

What it shows:
- Every one of ~15.9K posts lands at a 20 s cadence; the 8 s limit never trips on a healthy phone.
  A cadence under 8 s does trip it (a test proves the run then FAILs).
- The board serves all 4,800 reads with all 25 runners on it.
- A continuously sharing phone's track equals its own distance (0 m error).
- **A restarted phone loses the distance it ran while off** (≈ offline time × pace, 703 m here for
  3 min): the resumed session counts from where the phone came back, and the server adds that to
  where the track stood. The track never jumps back to 0, but it reads short by the gap until the next
  official split. See the owner question below.

## Over HTTP against a local server

**Local only.** The script refuses any host other than `localhost` / `127.0.0.1`. Never point it at
production or a preview: it writes `race_positions` rows and hammers the board.

1. `npm run dev` against the LOCAL Supabase (not the prod `.env.local`).
2. Seed one event with (SQL editor of the local project, or the seed script once #233 lands):
   - a `race_live_config` row: `active = true`, `poll_from` ≤ now, `poll_to` ≥ now + the run length;
   - 25 runners: an `athletes` row + a `race_entries` row (`live_opt_out = false`) each, and
     `race_live_phone` on for each (athlete enablement);
   - 10 viewers: `race_live` on + a `race_map_viewers` row each.
3. Sign each user in against the local project and put their access tokens in a file:
   `{ "runners": ["<jwt>", …25], "viewers": ["<jwt>", …10] }` (keep it out of git, e.g. under `tmp/`).
4. Run:
   ```
   npx tsx ./scripts/race-day-dryrun.mts --event <eventId> --tokens tmp/dryrun-tokens.json \
     --minutes 240 [--runners 25 --viewers 10 --cadence 20 --restarts 3 --double-send 0.05 --json tmp/dryrun.json]
   ```
   Real time: the server stamps the window and the 8 s limit on its own clock, so 4 h takes 4 h.
   `--minutes 15` is a fair short rehearsal. Exit code 0 = PASS, 1 = FAIL, 2 = bad arguments.

Reading a FAIL: `rejected` keys are the route's error codes; the table in
`docs/live-tracking-race-day.md` ("During the race: what a 4xx means") says what each one means.
Tokens expire after an hour on default Supabase settings — for a 4 h run raise the local JWT expiry
or expect 401s in `rejected` after the first hour.

## Round 9 re-run (task 244) — race PRs NOT merged yet (2026-11-28 evening)

Task 244 asks for this run **after** all race PRs merge. At the time of writing only #218 had merged;
**#154, #276, #288, #291, #316 are still open** (and #323 preflight, #329 spectator snapshot, #320
gap fill). So this is a **trial merge**, not the final run: a scratch branch of `main` (a7db2391)
with the open race branches merged on top, in this order —
#154 (1d7bb47d) → #276 (df261674) → #288 (8e481daa) → #316 (5d1dc226, carries #291) →
#329 (bf9f853e) → #323 (fad1db32). Nothing from it is pushed.

```
Race-day dry run: 25 runners every 20±3s for 4.00 h, 10 viewers every 30s, 3 phone restarts, seed 6122026
POST    n=15865  statuses={"200":15865}  p50=0.1 ms  p95=0.4 ms  max=24.6 ms
BOARD   n=4800  statuses={"200":4800}  p50=0.2 ms  p95=1.0 ms  max=25.1 ms
errors (5xx/network): 0
rate-limit hits (429): unexpected 0, intended double-sends 0/0
rejected (other 4xx): {}
max track error: 0 m (restarted phones: 703 m — the offline stretch)
RESULT: PASS
```

All 12 race-live test files pass on the trial merge (143 tests). Same numbers as the 11-28 main
run: the load guard (#276), stop-sharing (#154), share expiry (#288) and the spectator snapshot
(#329) do not reject or slow a healthy 25-runner race.

### What merging them will hit

- **#276 × #329 — a real conflict in `src/app/api/race-live/[eventId]/route.ts`** (both rewrite the
  board GET). The resolution used for the trial, which keeps both behaviours and passes both
  PRs' tests: the load guard wraps the spectator fast path.
  ```ts
  const viewerKey = caller.athleteId ?? `ip:${clientIp(request.headers)}`;
  let spectator = false;
  const build = async () => {
    const fast = process.env.RACE_LIVE_SPECTATOR_CACHE !== '0' ? await spectatorBoard(db, eventId, caller.athleteId) : null;
    spectator = !!fast;
    return fast ?? liveBoard(db, eventId, caller.athleteId);
  };
  const g = await raceBoardGuard.board(viewerKey, eventId, build, () => liveBoard(db, eventId, null));
  if (g.kind === 'fresh') return NextResponse.json({ enabled: true, ...g.board }, spectator ? { headers: { 'Cache-Control': SPECTATOR_CACHE_CONTROL } } : undefined);
  if (g.kind === 'cached') return NextResponse.json({ enabled: true, ...g.board, degraded: g.reason, snapshotAt: g.snapshotAt });
  if (g.kind === 'limited') return NextResponse.json({ error: 'rate-limited' }, { status: 429, headers: { 'retry-after': String(g.retryAfterSec) } });
  throw g.error;
  ```
  Without the `spectator` flag a runner's own board gets the 5 s private cache header, and #329's
  test catches it.
- **#320 (gap fill) conflicts in `src/app/api/race-live/[eventId]/position/route.ts`** with #276 +
  #288 — not in the trial. It is behind `RACE_LIVE_GAP_FILL` (off) and needs migration 365; merge it
  after the others and re-run, or leave it for after Valencia.
- Everything else is `docs/night-questions.md` union-only.

### To do the real run once they merge

```
git fetch origin && git checkout origin/main
npx vitest run src/__tests__/raceDayDryrun.test.ts --reporter=verbose --silent=false
```
Paste the printed block above this section's trial block and replace "trial merge" with the merge
commit. The HTTP run against a local server (section above) is the one to do with 2–3 real phones.
