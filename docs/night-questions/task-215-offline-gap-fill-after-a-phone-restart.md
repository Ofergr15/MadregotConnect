# Task 215 — offline gap fill after a phone restart

- **Turn on `RACE_LIVE_GAP_FILL=1` for Valencia?** It estimates the distance a restarted phone missed (offline time × the runner's own pace, at least the straight line, at most 6.5 m/s, nothing past 60 min off), adds it to the track and marks it in `race_positions.gap_fill_m` (migration 365 — file only). Default shipped: off (env flag unset = today's behaviour). Needs 365 pasted to mark the estimate; without it the fill is skipped, not half-done. The viewer does not yet label the estimated part — a follow-up if you turn it on.
