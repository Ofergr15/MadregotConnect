# Ready to merge

PRs whose GitHub `check` was green on their current head and that merged clean with main when listed (29.11, ~10:35; main keeps moving, so re-check mergeability before the button). Each also has a "ready" comment.
Tier: 0 = no migration, no exposure change; 1 = exposure change (PR body has an Exposure section); 2 = ships a migration file.
Other sessions report their ready PRs to the coordinator, who appends them here.

| PR | Tier | Migration? | Exposure? | Note |
|----|------|------------|-----------|------|
| #329 | 0 | no | no | race-live spectator snapshot; owner-approved |
| #273 | 1 | no | yes | surveys audience fix; owner-approved |
| #333 | 0 | no | no | docs only |
| #331 | 0 | no | no | web chat mute; main's GroupChatThread kept (superset) |
| #190 | 0 | no | no | dead components removed |
| #241 | 0 | no | no | test speed; TZ-setting tests forked |
| #318 | 0 | no | no | stacked on #241 — merge #241 first |
| #154 | 2 | yes: 380_race_position_sharing_stopped.sql (paste order: docs/migrations-pending.md) | yes | Valencia: merge before #288 |
| #288 | 2 | yes: 380_race_position_sharing_stopped.sql (paste order: docs/migrations-pending.md) | yes | Valencia: after #154 (same migration 380) |
| #320 | 2 | yes: 365_race_positions_gap_fill.sql (paste order: docs/migrations-pending.md) | no | Valencia: merge before #348 |
| #348 | 2 | yes: 365_race_positions_gap_fill.sql, 382_race_positions_gap_fill_sec.sql (paste order: docs/migrations-pending.md) | no | Valencia: after #320 (365 then 382) |
| #338 | 1 | no | yes | Valencia |
| #342 | 1 | no | yes | Valencia |
| #326 | 0 | no | no | Valencia (e2e test) |
| #306 | 1 | no | yes | after #193 (contains it) |
| #312 | 1 | no | yes | after #258 + #293 (contains both) |
