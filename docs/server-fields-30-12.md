# Server fields for the approved native screens (30.12)

Branch `server/fields-30-12`, cut from production `98bb3a66b4`. Code only: nothing pushed, deployed, applied or switched on.
Every addition is additive (old clients ignore the new keys) and falls back when a migration is unapplied.

## 1. Sleep: bedtime and wake time — `GET /api/load-sleep`

**Not stored today.** `athlete_wellness` holds only `sleep_seconds`, `resting_hr`, `sleep_score`.
Garmin gives it in the same `sleep-service/sleep/dailySleepData` answer the sweep already fetches (no extra call):
`dailySleepDTO.sleepStartTimestampLocal` and `dailySleepDTO.sleepEndTimestampLocal` (ms, the athlete's wall clock read as UTC).

- **Migration `supabase/migrations/470_wellness_sleep_times.sql`** (NOT applied): `athlete_wellness.sleep_start_local`, `sleep_end_local` (`timestamp`, nullable, no backfill).
- Sweep/`fetchNight` store them once pasted; before that the upsert drops the two columns (`upsertWellnessRows`) and the read falls back to the old select.
- Only nights fetched **after** the migration carry times; older nights stay `null`. The sweep never re-asks a stored night, so history is not backfilled.

New JSON (inside the existing `nights.week[]`):
```json
{ "nights": { "week": [ { "date": "2026-12-29", "seconds": 25200, "bedtime": "23:10", "wake": "06:40" } ], "lastDate": "2026-12-29" } }
```
`bedtime`/`wake` = `"HH:MM"` on the athlete's own clock, `null` when unknown. App name: `bedtime`, `wake`.
**Exposure:** none new. Same route and gate (own numbers only, `own_load_sleep` flag, 404 under 21 and in view-as, `no-store`). New stored health data (sleep times) for the athlete's own reading.

## 2. Club summary — `GET /api/club/summary`

Gate unchanged (`resolveVerifiedCaller`, any verified member). New keys:
```json
{
  "km": { "...": "...", "academy": { "current": 120, "previous": 98, "members": 9, "active": 7 } },
  "mine": { "packId": "…", "packName": "קבוצה 2", "rank": 2, "packsRanked": 3, "ranToday": true, "packRanToday": 4, "packSize": 11 }
}
```
- `mine.rank`: rank of the viewer's own pack by this week's pack km (same numbers as `km.byPack[].current`; Monday activity week, or Sunday with `week=plan`); ties share a place. Drawing "הדבוקה שלכם במקום N".
- `mine.ranToday`: the viewer ran today (Israel date, runs only, a Strava copy of a Garmin run counted once). `mine.packRanToday`: how many of the viewer's OWN pack ran today, out of `packSize`. No other pack's today-count is sent.
- `mine` is `null` with no verified athlete, in view-as, for someone outside the club or without a pack. Identity comes from the JWT, never a query value.
- `km.academy`: km this/previous week of members flagged `athletes.is_academy` ("מהם X מתוך Y": `active` of `members`; "+N ק״מ מהאקדמיה": `current`). Without the column: zeros.
- App names: `mine.*`, `km.academy.*`.

**Exposure (for the security review):**
1. Academy aggregate (km, member count, active count) now visible to every member. Counts only, no names. Academy membership is already visible in the academy surfaces; the split is new at club level.
2. The viewer's own pack rank among packs + own-pack ran-today count. Counts only. A youth or test-account caller gets the counts of their own pack, as the summary already counts everyone.
3. No names, ids of other members or faces anywhere in the new keys (pinned by test).

**Not built (needs a decision):** faces/avatars of "who ran today" in the viewer's pack. That would name members: separate item, needs Ofer's yes and `callerVisibility` filtering.

## 3. `GET /api/wellness`

- `days` cap raised **31 → 56** (default 8 unchanged). Same session-only, own-data route.
- New `maxHr`: `{ "profileBpm": 190 | null, "observedBpm": 186 | null }`. Sources that already exist: `athletes.max_hr_bpm` (profile, migration 103) and the highest `athlete_activities.max_hr` of the caller's own activities in the last 365 days; values outside 120–230 are dropped. In view-as: `nights: []`, `maxHr: null`. Now `Cache-Control: private, no-store`.
- App name: `maxHr.profileBpm`, `maxHr.observedBpm`. No migration. **Exposure:** none new beyond the caller's own numbers (max HR is already on their profile/run details).
- Gap: per-night max HR does not exist anywhere (Garmin's daily wellness answer is not fetched for it). Only the athlete-level figure above.

## Migrations
Only `470_wellness_sleep_times.sql` (optional: everything works without it, bedtime/wake stay `null`).

## Tests
`ownLoadSleep.test.ts` (nights shape, Garmin parse), `clubSummary.test.ts` (`mine`, academy, no names), `wellnessMaxHr.test.ts`.
