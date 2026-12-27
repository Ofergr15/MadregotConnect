# Notifications module + workout sharing (d0112)

Infrastructure round: everything here is default-off or behaviour-neutral. Nothing a member sees changes until the UI round
switches it on. Server: PR "notif-core" (one sender, dedup, preference groups) and PR "workout-share" on top of it.
Native: branch `d0112-notif-share` in native-private.

## 1. One sender

```
sendNotification(kind, recipients, payload)      src/lib/notifications/send.ts
```

| recipients | delivers through | writes |
|---|---|---|
| `string[]` (athlete ids) | `notifyAthlete` (lib/push.ts) per recipient | inbox row + push |
| `string[]` + `pushOnly: true` | `sendPushLocalized` | push only |
| `{ routed: true, extraRecipientIds? }` | `notifyStaff` (lib/notifications/staff.ts) | inbox rows + push to `notification_routing` |
| `{ audience: 'all' \| 'group' \| 'academy', id? }` | `resolveAudience` + `sendPushLocalized` | push only (broadcast) |

The rules, in order (each has its own test block in `src/__tests__/sendNotification.test.ts`):

1. **Category from the kind** — `KIND_CATEGORY[kind]` (lib/notifications/prefs.ts), never from the caller. A kind with no
   category is always sent (approval, review_resolved — unchanged).
2. **Per-member preferences** — the transport's `filterByCategory` drops a member whose category is off (staff start
   social-quiet; the club account hears management only). `pushDecision()` exposes the same rule.
3. **Quiet hours** — the transport's `quietDecision`: dropped inside the window, `coach_message` breaks through,
   `pain_report` / `pain_no_checkin` deferred to the end of the window. The inbox row is written either way.
4. **No double push** — with `objectId`, one `(kind, objectId, recipient)` per window: `dedup_key =
   kind:objectId:recipient` on the inbox row (migration 400), looked up before sending. 15 min by default, 24 h for
   `workout_share` / `workout_share_response` (lib/notifications/dedup.ts). Without `objectId` nothing is deduplicated
   (every existing sender). Push-only and broadcast sends write no row, so they report `dedupUnrecorded: true`.
5. **Routing** — a kind on the routing list (routing.ts `ROUTED_KINDS`) sent to an explicit list is **narrowed** to
   the routed people, never widened; `{ routed: true }` uses `notification_routing` (admin fallback when it has no rows).

Fails soft: never throws.

### Who still calls the transport directly

`src/__tests__/notificationSendersGuard.test.ts` freezes the list (it may only shrink; a new direct caller fails CI).
Moved onto `sendNotification` in d0112: cheers, club stories, perks, photos import, selfie backfill (each keeps the
category it had). Still direct, with the reason in the test: admin move check, push test, the Notification Center
composer + its scanner, staff publish, cron tick (8 jobs with `#ledger:` idempotency), workout-watch, events (2),
feed posts, academy test reminders, day-session, race-live, surveys. The 60 `notifyAthlete` callers already go through
the transport `sendNotification` wraps; moving them to `sendNotification` is mechanical and can follow per area.

## 2. The notifications table

`scheduled_notifications` (027). Under the names the code uses:

| concept | column |
|---|---|
| kind | `kind` |
| actor | `actor_athlete_id` (071) |
| target | `audience_type` + `audience_id` (`athlete` + id per member; `all` / `group` / `academy` broadcast) |
| created_at | `created_at` |
| object_id | `object_id` — **new, migration 400** |
| dedup key | `dedup_key` — **new, migration 400** (partial index with `created_at`) |
| read_at | `read_at` — **new, migration 400**, per-member rows; nothing writes it yet |

Read state today: one cutoff per member, `athletes.notifications_seen_at` (213), stamped by `POST /api/notifications/seen`;
the phone also keeps the ids it opened (PWA localStorage, native `InboxReadStore`).

## 3. Unread — one source

Confirmed, not a new route: the bell and the inbox both count from `GET /api/notifications/inbox` — the PWA with
`visibleUnread` (Header.tsx and the inbox page share one SWR key), native with `InboxStore.unread` (the bell never makes
a second request). `GET /api/notifications/unread` is the OS app-icon badge (raw rows + chat), on purpose a different
number. Pinned by `notificationUnreadSource.test.ts`.

## 4. Preferences — five groups

`src/lib/notifications/categories.ts`, a view over the existing per-category booleans (no new storage):

| group | categories |
|---|---|
| club | news, events, program, plan_ready, workouts |
| coach | coach |
| social | teammates, achievements |
| sharing | sharing (**new category**, default on) |
| management | management |

Two switches came out of a wider one (S21, `SPLIT_FROM` in `prefs.ts`): `photos` out of `news`, `week_summary` out of
`achievements`. While a member never set one it follows the category it came out of; it goes with that category's group.
`GET` / `PUT` / `PATCH` answer both as they really act, so a server without them simply has no such key.

A group is `on` when all its categories are on, `off` when all are off, `mixed` otherwise — so a single switched-off
category is never rounded away. `GET /api/athletes/notification-prefs` adds `groups`; `PUT { athleteId, group, enabled }`
writes only that group's categories (every other key kept); switching a group ON never turns on an opt-in category
(`OPT_IN_CATEGORIES` in `prefs.ts`: `plan_ready` in `club`), switching it OFF does. `notificationCategoriesContract.test.ts` walks all 1024 saved
combinations. Native mirror: `NotificationCategoryGroups.swift`, pinned by its test against the same table.

## 5. Workout sharing

### Data (migration 401, file only)

- `workout_shares`: `id, from_athlete (FK), to_athlete | group_id (bare uuids), plan_week_start + plan_day | activity_id,
  message (≤ 280), status sent/seen/joined/declined, created_at, updated_at`. Exactly one target, exactly one workout
  (CHECKs). One FK to athletes and none to groups, so PostgREST embeds stay unambiguous.
- `workout_share_responses`: `(share_id, athlete_id) → status seen/joined/declined, updated_at` — pack shares and direct
  shares alike. A direct share also mirrors its recipient's answer on `workout_shares.status`.
- RLS on, no policy: server-only through the routes.

### Routes (flag `native_workout_share`, default off → `404 feature_off`)

| route | does |
|---|---|
| `POST /api/workout-shares` | `{ toAthleteId \| groupId, planDay {weekStart, day} \| activityId, message? }` → `201 { share, notified }` |
| `GET /api/workout-shares?box=incoming\|outgoing&limit&before` | `{ box, shares, nextBefore }` — incoming carries `myStatus`, outgoing `counts` |
| `POST /api/workout-shares/:id/respond` | `{ action: seen \| join \| decline }` → `{ share }` |

- **Identity from the JWT only** (`shareGate` → `resolveVerifiedCaller`); body identity fields are ignored. Not while
  viewing as someone else.
- **Club members only**: caller and recipient `status = 'active'` in this club; a pack share only to your own pack (staff:
  any pack); an activity only your own; blocked either way → `invalid_target`; a non-recipient answering → `404 not_found`
  (same as a missing share).
- **No GPS**: a share is a reference. `shapeShare` names every field; tests walk every response for
  polyline/stream/latlng/route/map/position keys.
- **Rate limits**: 20 shares/hour and 50/day per sender; 120 answers/hour per member → `429 rate_limited`.
- **Stable codes**: `feature_off, not_member, invalid_body, invalid_target, invalid_workout, self_share, not_found,
  rate_limited, not_ready (401 unapplied), internal` — body `{ error, code }`.
- **Notifications** (flag `notif_workout_share`, default off): a share → `sendNotification('workout_share', …)` to the
  recipient / the active pack members except those who blocked the sender (`objectId` = share id); a join/decline that
  changed something → `workout_share_response` to the sender (`objectId` = `share:responder:answer`). `seen` notifies
  nobody. Category `sharing`. Tap url `/dashboard/shares?share=<id>` (no page yet — native lands it in the inbox).
- iOS contract: `workout-shares.create / .list / .respond` + `$defs.WorkoutShare` (count 33 → 36).

### Who can see a share (exposure)

The sender; the one recipient of a direct share; the active members of the pack of a pack share (not the sender's
blockers, who also get no notification). Nobody else — not other packs, not staff through these routes (staff see their
own shares only). With `native_workout_share` off, nobody (404). The workout itself is only an id: opening it goes through
the screens that already gate activities and plans.

## 6. What the PWA has today

- Inbox + bell on one read (`/api/notifications/inbox`, `visibleUnread`), mark-all-read via `/api/notifications/seen`.
- Per-category toggles (NotificationPrefs.tsx lists 8 rows by hand; `plan_ready` from the week card), language, quiet
  hours, morning reminder. No group switches, no `sharing` row.
- No workout sharing at all (the closest is the run share card image, a picture, not a share).

## 7. Left for the UI round

- PWA + native: a "share this workout" action on the week day / run detail; an incoming-shares list with join/decline;
  the outgoing list with counts. Flip `native_workout_share` (+ `notif_workout_share`) per pilot.
- A share page for `/dashboard/shares?share=` (PWA) and a native route for it (today → inbox).
- Settings: the five group switches (`groups` from GET, `PUT { group }`) and/or a `sharing` row in NotificationPrefs.tsx
  (labels exist in messages/*.json).
- Apply migrations 400 + 401 (by hand, as always).
- Optional: per-row `read_at` writes + a route, if per-item read sync across devices is wanted.
- Move the remaining 14 direct senders onto `sendNotification` (guard list shrinks).
