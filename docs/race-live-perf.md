# Race-live spectator board: performance (task 218)

`GET /api/race-live/{eventId}` is what every fan's page polls (every 30 s) on race day.

## What changed
- **Spectators** (a viewer who is not on the board themselves) read one **shared snapshot per event**, built at most once every **5 s** per server instance (`lib/race-live/spectator.ts`). The build is single-flight: a burst of fans waits on the same build. The snapshot holds the viewer-independent board, the map positions and the map-opt-in ids. Each fan's board is then projected in memory, with zero queries.
- **A runner on the board** (opted out or not) still gets their own full `liveBoard()`: their own row, `isSelf`, their LiveTrack state.
- Board and results responses carry `Cache-Control: private, no-store` inside the race window (config active, up to `poll_to` + 30 min results grace) and `private, max-age=30` outside it (d0112, `lib/race-live/cache-headers.ts`) so the native 30 s refresh never reuses a copy; the 5 s snapshot still bounds the DB load. A degraded board is a viewer's own copy for at most 30 s (`VIEWER_CACHE_MAX_MS`, was 2 min). **Not a public CDN cache:** the board is member-gated and differs by viewer (map opt-in), so a shared edge cache would hand one member's view to another.
- Off switch: `RACE_LIVE_SPECTATOR_CACHE=0` (env) brings back the old per-viewer path for everyone.

## Privacy, unchanged
- The snapshot is `liveBoard(viewer = null)`, so opted-out runners are absent and there is no per-viewer data in it.
- Positions are attached only for a map viewer, and only while the race window is open.
- Cost: a stop-sharing, a new split or a map opt-in can take up to 5 s to show. That is less than one page poll.

## Measured (seeded race, in-process)
`src/__tests__/raceLiveSpectator.test.ts`, "measured": 25 runners (7 splits each, a position each, one opted out), 50 fans (half on the map) polling every 30 s for 10 min = 1,000 polls through the real route on the in-memory DB.

| path | queries / poll | p50 | p95 |
|---|---|---|---|
| per-viewer `liveBoard` (before) | 8.50 | 1.44 ms | 57.8 ms |
| shared 5 s snapshot (after) | 1.23 | 0.19 ms | 10.7 ms |

The in-memory times are only a relative signal, and the machine was heavily loaded (load average ~280). The number that carries over to production is **queries per poll**. Each query is a Supabase round trip, about 20–60 ms from the Vercel region. With 50 fans that is ~14 queries/s before, and ~2/s after: one snapshot build (about 10 queries) every 5 s.

To measure against a real local server with seeded data, use #250's `scripts/race-day-dryrun.mts`, which reports p50/p95 per endpoint.
