# Migrations pending — Valencia race-live chain (round 11, task 300)

Files only; nothing here is applied. Paste each into the Supabase SQL editor **after its PR merges**,
in this order. Every file is idempotent (`ADD COLUMN IF NOT EXISTS`), so a re-paste is harmless.
All code paths work before the paste (each route falls back when the column is missing).

| # | File | From PR | Adds | Notes |
|---|------|---------|------|-------|
| 1 | `supabase/migrations/380_race_position_sharing_stopped.sql` | #154 (also carried, byte-identical, by #288) | `race_entries.sharing_stopped_at`, `race_positions.source` | Paste once, when the first of #154 / #288 merges. "Stop sharing my location" holds only after this. |
| 2 | `supabase/migrations/365_race_positions_gap_fill.sql` | #320 (also carried, byte-identical, by #348) | `race_positions.gap_fill_m` | Read/written only with `RACE_LIVE_GAP_FILL=1` (default off). |
| 3 | `supabase/migrations/382_race_positions_gap_fill_sec.sql` | #348 | `race_positions.gap_fill_sec` | **After 365.** Verify: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'race_positions' AND column_name = 'gap_fill_sec');` |
| 4 | `supabase/migrations/399_race_official_audit.sql` | claude/r17-official-results-admin | table `race_official_audit` | Audit of the staff's gun-time edits and pasted official results. Optional: until pasted the writes save and the audit is skipped. |

#338 (spectator polish), #342 (results feed) and #326 (replay e2e) carry no migration.

Merge order for the chain: #154 → #288, #320 → #348, then #338, #342, #326. 380 and 365 are
independent of each other; the numbers are not the paste order (365 was reserved earlier, 380/382
later), so follow the table, not the file names.

Already on main and needed by the board: `320_race_live_start_at.sql` (gun time, added by #262; whether it is pasted on prod is not checked here).
