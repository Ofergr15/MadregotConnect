# Task 302 — spectator page: opted-out runners hidden everywhere

Audit: the live board (fresh and the shared no-viewer board), results, staff status, milestone
pushes and the finisher feed card already left opted-out runners out. The gap was cached boards
(load guard, task 176): a board built before an opt-out kept the runner's name for up to 2 min
(viewer limit) or 10 min (DB failing). Fixed in this PR: opting out clears the instance's caches,
and every cached board is rechecked against `race_entries.live_opt_out` before it is served.

- **Opting out after a milestone already went out — delete what was already published?** Default shipped: kept. The start/half/finish pushes already sent (and their `notifications` rows) and the finisher feed card ("מרתון ולנסיה · 3:01:22") keep the name; opt-out means "from now on". (If you say delete: the entries PUT also removes the runner's `race_result` feed card and `race_live` notifications for that event.)
- **DB fully down and the opt-out written on another instance?** Default shipped: the recheck needs one read; if it fails too, a cached board (at most 10 min old) is served as built. (If you say stricter: a failed recheck serves the board with every other runner's name blanked.)
