# Task 217 — end-to-end race replay test

- **The replay is inline, not #250's `dryrun.ts` fixture (same seed, gun, corral spread and paces), so it runs on main without #250. Switch it to the fixture once #250 merges?** Default shipped: inline. It asserts the live board, not #291's `/results` route, because that route is not on main yet. The final assertion is the board's finish times = the typed chip times, in order.
