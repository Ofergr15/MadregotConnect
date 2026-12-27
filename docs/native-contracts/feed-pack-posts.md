# Pack-only coach posts (`POST /api/admin/publish/message` + the feed reads)

Roi 12.12 (T121, PR #526). Server: `src/app/api/admin/publish/message/route.ts`, rule
`src/lib/feed/audience.ts`. **No new route.** A message the coach sends "to packs" becomes one
feed post per pack, visible only to that pack's members, staff and the author.

**מה המשתמש רואה:** מאמן שולח הודעה לדבוקה 2 — רק רצי דבוקה 2 (והצוות) רואים אותה בפיד; שאר המועדון לא.

- **Flag:** `pack_feed_audience` (club scope, default **off**). It decides only how a pack
  message is **written**. Off = the old behaviour (one club-wide post). The **read** filter is
  always on, so turning the flag off never exposes a pack post written while it was on.
- **Who writes:** unchanged — approvers and message publishers (`publishGate(…, 'messages')`).
- **Who reads a pack post:** members of that pack, staff, the author. Everyone else never
  receives the row — it is dropped on the server in `GET /api/feed` (incl. `?athlete=`),
  `/api/feed/items/{id}`, `/api/feed/pinned`, `/api/feed/celebrations`, `/api/feed/comments`,
  `/api/feed/likes`, and like/comment writes. No client filtering is needed or wanted.
- **A pack's own list (item 173):** `GET /api/feed?squad=<groupId>` returns the runs and posts of that pack's
  members **and** the messages sent to it. Who may see each row is decided by the same checks as in
  `GET /api/feed`: asking for another pack's list never returns its messages. The rows, ids and cursor are the
  same ones the club feed has, so a client that merges both lists by `id` never shows one twice.
- **One message to several packs (FU1):** one post per pack, all with the same
  `payload.messageId`. A staff/super caller gets it **once** in `GET /api/feed` and
  `/api/feed/pinned` (the newest copy); a member gets only their own pack's copy. No client
  dedupe is needed.
- **Native neighbour:** writing — `Features/NotificationDraft/PublishMessageView.swift`
  (`PublishMessageDraft`), the audience picker's "דבוקות" mode; reading — `Features/Feed/FeedView.swift`
  and `Features/Feed/FeedClubPosts.swift` (the club-post card).

## Request (unchanged shape)

```json
POST /api/admin/publish/message
{
  "text": "דבוקה 2 — מחר 6:00 בפארק, 3×3 ק״מ בקצב מרתון",
  "audience": { "mode": "groups", "groupIds": ["a7d0e1f2-0000-4a00-9000-000000000002"] },
  "push": true,
  "pin": "day"
}
```

`audience.mode`: `all | groups | people`. Only `groups` makes pack posts. `scheduleAt` (ISO,
more than 1 min ahead; one that has passed or is closer: 409 `schedule_passed`, nothing is sent), `imageUrl` (https), `pinDate` as before; `pin` ∈ evening, day, 3d, week, date, close.

## Response 200 (unchanged)

With `push: true`:

```json
{ "notifications": 1, "sent": 9, "scheduled": false }
```

Without push:

```json
{ "feedItemId": "f1e2d3c4-0000-4a00-9000-000000000020", "notifications": 0, "sent": 0 }
```

With several packs and the flag on, one post is written per pack; `feedItemId` is the first.

## How a pack post looks in `GET /api/feed`

An ordinary club post; its `payload` carries the pack:

```json
{
  "id": "f1e2d3c4-0000-4a00-9000-000000000020",
  "type": "announcement",
  "author": null,
  "body": "דבוקה 2 — מחר 6:00 בפארק, 3×3 ק״מ בקצב מרתון",
  "media": [],
  "payload": { "message": true, "audienceGroupId": "a7d0e1f2-0000-4a00-9000-000000000002" },
  "occurredAt": "2026-12-12T17:00:00Z",
  "likeCount": 2,
  "commentCount": 0,
  "likedByMe": false
}
```

Show a small "לדבוקה שלך" chip (staff: the pack's name and colour via `resolveGroup` / `GET /api/groups`)
when `payload.audienceGroupId` is present. No `audienceGroupId` = club-wide, as today.

## Screen states

Nothing new: the feed's own loading / empty / error states apply. In the composer, when the flag
is on and mode is "דבוקות", the summary line reads "יופיע בפיד רק לדבוקות שבחרת".

## Errors (unchanged)

| status | body | when |
|---|---|---|
| 400 | `{ error: "text required" }` / `{ error: "bad audience" }` | |
| 401 / 403 | — | not allowed to publish |
| 409 | `{ error: <migration 161 message> }` | pin before migration 161 |
| 500 | `{ error: "Failed to publish" }` | anything else |
