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
- **Small groups (security review 30.12):** `mine.packRanToday` is `null` when the viewer's pack has 2 or fewer members, and `km.academy` is `null` while 2 or fewer members are academy (with the viewer's own run known, the count/total would name the other person). `mine.ranToday` is the viewer's own and always given.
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

## 5. Watch delivery state per workout — the academy trainee's week (`lib/academy/today-server.ts`, the trainee home payload)

Every day card (and each `sameDay` card) may now carry `watchDelivery`, beside the existing `onWatch` / `sentAt`:
```json
{ "watchDelivery": { "state": "pending" | "received" | "failed", "at": "2026-12-30T10:41:00.000Z",
                     "confirmed": true,            // received only: a run came in stamped with this workout
                     "retry": "resend" | "reconnect_garmin" | "try_later",   // failed only
                     "earlierReceived": true } }   // failed only: an earlier send did arrive and is still on the account
```
- Source: the rows `workout_deliveries` already keeps (`status` pending/success/failed, `error_message`, `created_at`, `device_confirmed_at`, `workout_key`). **No migration, nothing new stored.** The newest row of the day (or of the day's workout key) decides.
- `pending` = send started, not back yet ("ממתין לשליחה, עדיין לא התקבל"). A send pending over 1 hour reads `failed` + `retry: "resend"`.
- `received` = Garmin Connect holds it (a `success` row). It is not proof the watch synced; `confirmed` is.
- `failed.retry` is derived from the error text (401/403/token → `reconnect_garmin`; 429/timeout/5xx → `try_later`; else `resend`). **The raw error text never leaves the server.**
- Absent when no send was recorded. **Opt-in: `GET /api/academy/today?delivery=1`.** It reads the deliveries the home already reads (two more columns, no extra query); without the parameter the payload and the query count are byte-identical to before.
- Exposure: none new. Own data on the route's existing gate; the same rows already drive `onWatch`/`sentAt`. App name: `watchDelivery`.
- Not stored today: a failure of the Garmin schedule call alone (after the workout was created) when no row is written for it; if the coach wants that visible, a `schedule_error` column on `workout_deliveries` would be needed (not written: no evidence yet that the push path skips the row).

## 6. "הנתונים שלי" — `GET` / `PATCH /api/me/my-data`

Gate: `resolveVerifiedCaller` + `mayActFor` (self, or staff with `?athleteId=` / body `athleteId`). 404 in view-as. `Cache-Control: private, no-store`. Pinned by `myDataRoute.test.ts`.
```json
GET → {
  "maxHr": { "profileBpm": 190|null, "observedBpm": 186|null, "effectiveBpm": 190|null, "source": "profile"|"observed"|null },
  "zones": [ { "zone": 1, "fromPct": 50, "toPct": 60, "fromBpm": 95, "toBpm": 114 }, … 5 zones ] | null,
  "vo2max": { "latest": 52.0|null, "series": [ { "date": "2026-12-01", "value": 51.0 } ] },
  "paceRanges": { "runs": 24, "fast": {"fromSecPerKm":240,"toSecPerKm":270}, "steady": {…}, "easy": {…} } | null
}
PATCH { "maxHrBpm": 120..230 | null [, "athleteId"] } → { "maxHr": {…as above} }   // 400 bad_max_hr, 503 unavailable
```
- Max HR: `profileBpm` = `athletes.max_hr_bpm` (migration 103, already applied, CHECK 120–230); PATCH writes it (null clears it back to the observed figure). `effectiveBpm` = profile, else observed (highest own run max_hr, 365 days).
- Zones: five zones, 50-60-70-80-90-100 % of `effectiveBpm` (Garmin-style % of max). Null without a max HR. Computed, not stored.
- VO2max: Garmin's `vO2MaxValue`, **already stored** per run in `athlete_activities.vo2max` (migration 005); the series is one point a day (latest reading), 365 days, a Garmin/Strava twin counted once. Only runs where Garmin gave a value; no new Garmin call, no migration.
- Pace ranges: derived from stored runs (own runs of 3 km or more in the last 90 days, twins once): thirds of their average paces — fast = quickest third, steady = middle, easy = slowest. Null with fewer than 10 runs. Average pace of whole runs, so a run with strides pulls toward the middle: a range of what they run, not a prescribed zone.
- Exposure: all own numbers; staff may read/write another athlete's (same as the profile and the run details). The one WRITE is `max_hr_bpm`, which also changes how the athlete's %-HR plan steps are graded (`academy/segments`): that is the reason it is self-or-staff, range-checked and refused in view-as. Youth: not special-cased (own data only).
- Resting HR for 8 weeks is item 3 (`/api/wellness?days=56`).

## 7. Event cover photo — nothing to add (verified read-only, 30.12)
Already there since migration 184: `events.cover_image_url`. `GET /api/events` and `GET /api/events/[id]` return the whole row (`select('*')`), so the key is `cover_image_url` (snake_case: the app maps it to `coverURL`); `POST /api/events` accepts it and `PATCH /api/events/[id]` allows it; the upload is `POST /api/events/images` (multipart `file`, `slot=cover`, staff only, re-encoded to a 1600×900 WebP with EXIF stripped, public `event-images` bucket) and returns `{ url }` to store. No migration 471, no code change. The cover URL is club-visible, as the event itself is.

## Migrations
Only `470_wellness_sleep_times.sql` (optional: everything works without it, bedtime/wake stay `null`). Items 5 and 6 need none.

## Tests
`ownLoadSleep.test.ts` (nights shape, Garmin parse), `clubSummary.test.ts` (`mine`, academy, no names), `wellnessMaxHr.test.ts`, `watchDeliveryState.test.ts`, `myData.test.ts`, `myDataRoute.test.ts`.
