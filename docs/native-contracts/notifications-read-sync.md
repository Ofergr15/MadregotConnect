# GET /api/notifications/read-state · POST /api/notifications/mark-all-read

**מה המשתמש רואה:** "סימון הכל כנקרא" בטלפון, וגם במחשב (ובכל מכשיר אחר) ההתראות מסומנות כנקראו.
מה שהגיע אחרי הסימון נשאר חדש בכל המכשירים.

Owner decision 13.12 F3. Server: `src/app/api/notifications/read-state/route.ts`,
`src/app/api/notifications/mark-all-read/route.ts`, rules `src/lib/notifications/read-sync.ts`, gate
`src/lib/notifications/read-sync-server.ts`. Table `notification_read_state` (migration **417**, not
applied yet: run after merge).

- **Flag:** `notif_read_sync` (default **off**), resolved for the caller's athlete row.
  - Off → `404 { code: "feature_off" }` on both routes.
  - Off → `GET /api/notifications/inbox` does not read the table and answers exactly as before.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Always the caller's **own** state. Identity comes from
  the session, never from a body or query id. A staff account with no athlete row gets `403 no_athlete`.
  While viewing as someone else, GET works and POST is `403 view_as`.
- **Two inboxes** are the two tabs of the inbox:
  - `you`: what is about the member.
  - `club`: what happened in the club.
  The split is `isClubItem` in `src/lib/notifications/history.ts`:
  `kudos_activity|quality_session|birthday|club_update|celebrat*|run_together|pack_stor*`, `club_post`, and a
  `custom` row sent to everyone. Everything else is `you`.

## How unread is decided (every device)

```
unread(item) = item.unread                       // the existing per-item flag (after notifications_seen_at)
               AND item.sentAt > lastSeenAt[inbox of item]
```

A mark can only turn an unread row read. It never brings a read row back, and the existing per-item
flags keep working. With the flag on, `GET /api/notifications/inbox` already applies the marks to
`items[].unread` and adds `unreadByInbox: { you, club, total }`. The inbox screen needs nothing else.

## GET /api/notifications/read-state → 200

```json
{
  "inboxes": {
    "you":  { "lastSeenAt": "2026-12-13T09:58:12.000Z", "lastSeenId": "6a1e…" },
    "club": { "lastSeenAt": null, "lastSeenId": null }
  },
  "unread": { "you": 0, "club": 3, "total": 3 }
}
```

- `lastSeenAt: null` means this inbox was never marked on any device. It is also the answer before
  migration 417.
- `unread` is counted over the very rows `GET /api/notifications/inbox` returns, after the marks. The
  dots and these numbers can't disagree. It is `null` if the inbox read failed. Keep the last number
  and don't show 0.
- `unread` counts inbox **rows**: a merged burst of five kudos counts once. The app-icon badge
  (`/api/notifications/unread`) counts notifications and still uses `notifications_seen_at`. See `all` below.

## POST /api/notifications/mark-all-read

Body (all optional):

| field | values |
|---|---|
| `inbox` | `"you"`, `"club"` or `"all"` (default `"all"`) |
| `upTo` | ISO time of the **newest row on screen**. The mark is this time, so a notification that arrived while the member was reading stays unread on the other devices. Missing, bad, or in the future → now |
| `lastSeenId` | that row's `id` (≤ 200 chars). Stored, returned, never used to decide anything |

→ `200 { "inboxes": { "you": {…}, "club": {…} } }`, the state after the mark.

- **Forward only, per inbox.** A mark older than the stored one changes nothing. A delayed request from
  a second device can't bring back rows the first device already cleared.
- `inbox: "all"` also moves `athletes.notifications_seen_at` forward to the same time (forward only, the
  same rule as `POST /api/notifications/seen`), so the bell and the app badge agree. Marking a single tab
  leaves that cutoff alone.
- After a 200, read the inbox again, or set the rows read locally. Another device sees the mark the next
  time it reads the inbox or `read-state`. There is no push for it.

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 403 | `no_athlete` | the session has no athlete row |
| 403 | `view_as` | POST while viewing as someone else |
| 404 | `feature_off` | flag off |
| 400 | `bad_inbox` | `inbox` is not `you` / `club` / `all` |
| 503 | `unavailable` | POST before migration 417 |
| 500 | `internal` | anything else (the log gets the detail) |

## Native neighbours

- The inbox screen's "סימון הכל כנקרא" and `native_inbox_swipe_actions` keep their local marks today
  (per phone). With `notif_read_sync` on:
  - "mark all" sends `POST mark-all-read { inbox, upTo: newest.sentAt, lastSeenId: newest.id }`;
  - the inbox is drawn from `items[].unread` as served;
  - the tab dots can read `unreadByInbox`, or `GET read-state` when the inbox isn't loaded.
- `POST /api/notifications/seen` (opening the inbox) is unchanged and still moves the single cutoff.
