# Task 147 — race-live viewer stale fallbacks

- **Stale after 2 min (the task) or 3 min (the 28.11 decision in viewer.ts)?** Default shipped: 3 min, the existing `STALE_MS` — LiveTrack posts every 2 min, so a 2 min threshold would flicker healthy runners to "not updated" between posts. The new last-split line and "עודכן לפני X דק׳" (row and board-wide) follow `STALE_MS`, so switching to 2 min is a one-constant change. Finish detection (≥ 42.3 km) and the results freeze are PR #218 and are not repeated here.
