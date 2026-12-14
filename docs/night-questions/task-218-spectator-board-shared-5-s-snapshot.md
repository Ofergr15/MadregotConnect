# Task 218 — spectator board: shared 5 s snapshot

- **Is up to 5 s of staleness OK for fans (a new split, a stop-sharing, a map opt-in can take that long to show)?** Default shipped: yes, on by default; `RACE_LIVE_SPECTATOR_CACHE=0` turns it off. Responses are `private, max-age=5`, not a public CDN cache (the board is member-gated and per-viewer).
