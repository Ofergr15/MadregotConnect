# Task 184 — weekly summary: group comparison + 4-week trend

- **Group averages: over everyone in the group, or only those who ran that week?** Default shipped (`GET /api/week-story/compare`): only those who ran (a teammate's rest week doesn't lift you up the table), and a group with fewer than 3 runners is left out so "the average" is never one person's km. Only aggregates are returned — no teammate's name or km. The trend compares this activity week (Mon–Sun) with the mean of the previous four, zero weeks counted as zero, ±10% = steady. Open: should academy trainees be compared with their pack, or left out?
- New route + new files only; it doesn't touch `week-story/server.ts` / `summary.ts`, which #258 changes.
