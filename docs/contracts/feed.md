# Feed: server contract for the native client

Tests: `feedContract.test.ts` (plus `feedProject.test.ts`, `feedPlanVerdicts.test.ts`).
Every call needs `Authorization: Bearer <supabase jwt>`.

## `GET /api/feed?limit=30&cursor=…`
- 200 `{ items: FeedItem[], nextCursor: string | null }`.
- `limit`: defaults to 20 and is clamped to 1…40, so `limit=30` is fine.
- `cursor`: send `nextCursor` back verbatim (URL-encode it). It is `"<occurredAt>,<id>"` and you should treat it
  as opaque. `nextCursor: null` means you are on the last page. A page can come back **shorter than `limit`, or
  even empty, while `nextCursor` is still set**, because unapproved runners are filtered out after the page is
  cut. Keep paging. A short page does not mean you reached the end. A page the filters emptied entirely is re-read
  on the server from its end, up to 2 extra reads (T106), so an empty page with a cursor is now rare, not impossible.
- The cursor is stable: keyset on `(occurredAt DESC, id DESC)`, so new items arriving while you scroll never repeat
  or skip a row (`feedStableCursor.test.ts`). UTC times come back as `…Z`, microseconds kept. Still dedupe by `id`
  when appending a page (`appendFeedPage` on the web): a refreshed first page swapped in under an older cursor can
  overlap. A cursor that isn't `<ISO instant>,<uuid>` (or a bare ISO instant) is a 400.
- Optional filters: `types=announcement,post` (unknown values are ignored), `squad=<groupId|academy|favorites|mine>`,
  `athlete=<uuid>` (a bad uuid gets 400 `{ error: "Invalid athlete" }`).
- Errors: 401/403 `{ error }` come from the session gate (403 means pending, inactive or no membership).
  An unparseable cursor gets 400 `{ error: "Invalid cursor" }`. Anything else is 500 `{ error: "Failed to load feed", code: "internal" }` (fixed; never DB text).

`FeedItem` = `{ id, type: "activity"|"post"|"achievement"|"announcement"|"new_plan", author: { athleteId|null, name,
avatarUrl|null, groupName|null }, body|null, media: [{ path, url, w|null, h|null }], payload|null, occurredAt,
likeCount, commentCount, likedByMe, likePreview: Liker[] (≤3), commentPreview: Comment[] (≤2), canDelete,
activity: FeedActivity|null }`. Decode an unknown `type` defensively. `Liker` = `{ athleteId, name, avatarUrl|null }`.

Social layer (#236), all three OPTIONAL and additive — decode them as optional:
- `kudos: { givers: Liker[] (≤3, newest first), count }`. Unlike `likePreview`/`likeCount`, both halves also drop the
  members the viewer blocked, so `count` is visible givers only. Absent when it could not be resolved (a fresh post,
  or a failed read of the blocked givers): fall back to `likePreview`/`likeCount`.
- `latestComment: Comment|null` — the newest comment by someone the viewer can see (blocked commenters skipped, as in
  the thread). Absent when not resolved.
- `ranTogether: [{ athleteId, name, avatarUrl|null, itemId }]` — GET /api/feed only, activity items only: the other
  runners `groupFeedItems` puts on this run's card, from the same page's cards (never a runner the page didn't
  show; names only, no stats). `[]` for a solo run. A group split across pages lists only this page's members.

`FeedActivity` = `{ id, athleteId, garminActivityId|null, activityName|null, activityType|null, startTime, distance (m),
duration (s), movingDuration|null, averagePace (s/km)|null, averageHr|null, maxHr|null, calories|null,
elevationGain|null, locationName|null, perceivedRpe|null, perceivedFeel|null, routePreview: [{lat,lng}]|null,
routeHd, hasRoute, paceBands: number[]|null, lapBands: [{ m, pace, hr? }]|null, stepBands|null,
planVerdict|null, qualityName|null }`.

- `startTime` is the athlete's **wall-clock time written as if it were UTC** (`…+00:00`). Display it in UTC. Never
  convert it to the phone's time zone.
- **Any stat other than distance and duration can be null.** The server has already applied
  `payload.hiddenFields` (`pace`, `heart_rate`, `calories`), for every viewer including the owner. Hiding pace
  nulls `averagePace`, `paceBands`, `lapBands`, `stepBands` and `planVerdict`. Hiding heart rate nulls
  `averageHr`/`maxHr` and removes `hr` from the bands. Show a null as "—". Never work it out from other fields.
- `lapBands[].hr` is a lap's average heart rate and is visible to teammates unless the athlete hid heart rate.
- `planVerdict` only appears on the viewer's own runs, or for staff. Treat it as optional. When present it is
  `{ activityId, status, score|null, direction, workoutName|null, plannedKm|null, plannedType|null,
  mainBlock|null, reps|null, blockPaceSec|null, targetPaceSec|null, partsNotReps?, matchedLane?, laneSource? }`. `plannedKm` (km, one decimal) and `plannedType` (`long_run` | `intervals` | `tempo` |
  `fartlek` | `progressive` | `easy` | `rest`, as `classifyWorkout` names it) describe the workout the run was graded
  against, so the card can cap a short run's ring even when the run isn't in the week the app has saved.
- `planVerdict.mainBlock` is `{ plannedKm: number|null, ranKm: number|null } | null`: the session's main block, the
  same stretch the run detail's `paceScope` names (warm-up and cool-down never count). `plannedKm` is the whole
  block in km, every repeat included, one decimal; null when the block was written in time or is unknown. `ranKm`
  is how much of it was run, one decimal; null when unknown. A 2 km warm-up + 10 km tempo reads `{ 10, 10 }`, not
  12; stopping 6 km into the tempo reads `ranKm: 6`. `mainBlock` is null when there is no main block (a one-step
  plan such as an easy run, where the block would be the whole run, or nothing could be located).
- `planVerdict.reps` is `{ inBand: number, total: number } | null`: the main block's repeats. `total` is how many the
  plan asked for, `inBand` how many of them were run inside the target pace band (the grading tolerance included).
  From the watch's own step when the run was a structured workout, else the order-free rep count the run detail
  and the coach table use. Null when the main block is not a repeat set (fewer than 2) or the laps cannot count it.
- `planVerdict.blockPaceSec` is the main block's actual average pace and `planVerdict.targetPaceSec` the middle of
  its planned band, both whole sec/km, each null when unknown. "4:14 מול 4:15" is `{ blockPaceSec: 254,
  targetPaceSec: 255 }`. They are pace: when the athlete hid pace the whole `planVerdict` is null, these included.
- `planVerdict.noPaceTargets` is `true` when the plan has a pace and no step of the watch's workout carried one, absent
  otherwise. There is then no score, as on the run's own page: `status` is `ungraded`, `direction` is `unknown`, and
  `score`, `reps`, `blockPaceSec` and `targetPaceSec` are null. The facts of the plan and `mainBlock` stay.
- This response never contains the raw `laps`, the `splits` or the full GPS track. For those, see `run-details.md`.

## `POST /api/feed/like { itemId, liked? }`
- **With `liked: boolean`** (since 2026-12-13, preferred): sets that state. It is idempotent: repeating the call
  never flips it, a `liked: true` replay does not notify the author again, and `liked: false` on an item you never
  liked is a no-op. Send the state the user tapped to, not "toggle".
- **Without `liked`**: the old **toggle**, unchanged for clients that send only `{ itemId }`.
- 200 `{ liked: boolean, likeCount, likePreview: Liker[] }` either way. Replace the card's like state with what
  comes back.
- 400 `{ error: "itemId required" }` · 400 `{ error: "Invalid body", details }` when `liked` is present but not a
  boolean (`null`, `"true"`, `1`) · 404 `{ error: "Feed item not found" }` · 401 with no session ·
  403 for a session with no active athlete row (for example a coach-only account) · 500 `{ error: "Failed" }`.
- Toggle mode only: if a double tap races, the result is still `liked: true`. Debounce anyway, because two taps that
  don't race turn the like back off. With `liked` there is nothing to debounce.
