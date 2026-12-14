# Youth messages — /api/youth/messages

**מה המשתמש רואה:** בלשונית הודעות של אפליקציית הנוער (U21) יש שיחה אחת בלבד: הנער/ה מול צוות המאמנים של המועדון. אין שיחה עם נוער אחר ואין שיחה עם רצים בוגרים. טקסט בלבד. מה שנכתב נשמר ואי אפשר למחוק אותו. המאמנים רואים רשימה של שיחות הנוער ועונים בתוכן.

Set 13.12 C10. Native youth tab הודעות.

- **Flag:** `youth_u21` (club scope only, default off, stays off — legal opinion pending). Off → `404 { code: "feature_off" }` (app: hide the tab).
- **Auth:** `Authorization: Bearer <supabase jwt>`. No session → `401`.
- **Who:** decided on the server from the DB, never from the request.
  - **youth seat** — the caller's athlete row has `is_youth = true` (migration 414), status `active`, and their role's `messages` key is on in `role_mobile_tab_permissions` (migration 415 seeds `u21` / `messages` = on). A youth row is the youth seat even if it also has a staff role.
  - **staff seat** — any other staff account (admin, coach, academy coach) or the super user.
  - anyone else (an adult runner, a viewer, an academy trainee) → `403 { code: "forbidden" }` on every request.
- **View-as:** reads work (you see what the person sees); writes → `403 { code: "view_as" }`.
- **Migration 415** (`youth_messages`) — run after merge, after 414. Before it: `503 { code: "unavailable" }`.

## Message

```json
{ "id": "uuid", "athleteId": "uuid (the youth whose thread)", "text": "…", "at": "2026-12-13T10:00:00.000Z",
  "from": "youth" | "staff", "senderId": "uuid", "senderName": "first name or null" }
```

`senderName` is the first name only. In a POST answer from staff it is `null` (the app knows who it is).

## GET /api/youth/messages

**Youth:** their own thread.

```json
{ "seat": "youth", "athleteId": "uuid", "messages": [Message, …], "hasMore": false }
```

`?athleteId=` naming anybody else → `403 forbidden` (never silently ignored).

**Staff, no `athleteId`:** every youth thread that has at least one message, latest first.

```json
{ "seat": "staff", "threads": [ { "athleteId": "uuid", "name": "נועה כהן", "lastMessage": Message, "awaitingReply": true } ] }
```

`awaitingReply` = the last message is the youth's.

**Staff, `?athleteId=<uuid>`:** one thread → `{ "seat": "staff", "athleteId", "name", "messages", "hasMore" }`. Not a youth athlete (an adult, unknown id) → `404 { code: "not_found" }`.

**Paging (both seats):** messages come oldest → newest, at most 100. `hasMore: true` → ask again with `?before=<at of the oldest message you have>` (ISO; anything else → `400 bad_request`).

## POST /api/youth/messages

Body, JSON, **only** these keys:

| seat | body | answer |
|---|---|---|
| youth | `{ "text": "…" }` (an `athleteId` equal to their own is accepted; anyone else's → `403 forbidden`) | `201 { "message": Message }` |
| staff | `{ "athleteId": "<youth uuid>", "text": "…" }` | `201 { "message": Message }` |

- `text`: a string, trimmed, 1–1000 characters. Empty → `400 { code: "empty" }`; longer → `400 { code: "too_long" }`; not a string / not an object → `400 { code: "bad_request" }`.
- **Text only:** any other key (an attachment, an image, a location) → `400 { code: "text_only" }`.
- **Youth rate limit:** 5 per minute and 30 per hour → `429 { code: "rate_limited", retryAfterSec: N }` + `Retry-After: N` (app: "רגע, נסו שוב בעוד N שניות"). Staff are not limited.
- **Staff answer, they do not open:** a youth who has never written → `409 { code: "no_thread" }` (app: no compose box until the youth writes). Staff `athleteId` missing → `400`; not a youth → `404 not_found`; a staff account with no athlete row → `403 { code: "no_identity" }`.
- **No edit, no delete.** There is no PATCH or DELETE; the app shows no delete action.

## Notifications

Kind `youth_message`, never the text (it is a lock screen, and a minor's thread):

- youth wrote → every staff member (not youth, not removed / inactive): "הודעה מ־<first name> (U21) 💬" / "לחצו לקריאה", category `management`.
- staff wrote → the youth only: "הודעה חדשה מהמאמנים 💬" / "לחצו לקריאה", category `coach`.

Both pass the closed world (`sameWorldRecipients`, lib/youth/world.ts) and `suppressedForActor`: an adult runner is never a recipient, and a failed youth read notifies nobody (the message is still stored). Tag `youth-thread-<athleteId>` (one banner per thread), `objectId` = the youth's athlete id, url `/dashboard`.

## Decisions taken as the most restrictive option (13.12, can be widened later)

1. Staff cannot start a thread; they answer one the youth opened.
2. Parents / guardians see nothing (there is no guardian account).
3. Push copy carries no text, and the youth sees "the coaches", not a coach's name.
4. Messages are deleted only with the athlete row itself (account deletion, `ON DELETE CASCADE`); retention on account deletion waits for the legal opinion.
5. The youth's role must have the `messages` key on; staff can turn the tab off for `u21` in the mobile matrix and the server then answers 403.

Pinned by `src/__tests__/youthMessages.test.ts`.
