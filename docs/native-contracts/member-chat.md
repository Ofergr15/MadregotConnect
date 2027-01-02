# Private messages between members — /api/member-chat

**מה המשתמש רואה:** ב"הודעות" אפשר לפתוח שיחה פרטית עם כל חבר במועדון, לכתוב ולקבל תשובה. אפשר לחסום מישהו ואפשר לדווח על הודעה. מי שנחסם לא מקבל על כך הודעה.

- **Switch:** `native_member_chat` (default off), resolved for each person. Off for the caller → `404 feature_off`. Off for the other one → they are not listed, and `404 not_found`.
- **Migration 471.** Before it → `503 unavailable`.
- **Auth:** `Authorization: Bearer <supabase jwt>`; none → `401`. Viewing as somebody → `403 view_as`, for reading too.
- **Who:** both people are active, approved, and known to be 21 or more. For the caller: `403 under_21`, `403 birth_date_needed` (say that a birth date is missing), `403 not_member`.
- Every answer is `private, no-store`: do not keep it on the disk. Every refusal is `{ error, code }`.

`Person` = `{ "athleteId", "name", "avatarUrl": string|null, "pack": string|null }`
`Message` = `{ "id", "mine": bool, "text", "at": ISO, "receipt"?: "sent" | "delivered" | "read" }`

`receipt` is on the caller's **own** messages only; missing = draw one tick.
- `sent`: saved. `delivered`: the other person's app fetched it (the list or the conversation), so it says the app was opened, not that
  the push landed. `read`: they had the conversation on the screen.
- Whoever turned read receipts off (`/api/me/read-receipts`) neither shows nor sees `read`; a reading is then not told as `delivered`.
- A message to somebody who blocked the caller stays `sent` and says nothing else.
- Migration 473 (`delivered_at`). Before it: `sent`, then `read`.

| call | answer |
|---|---|
| `GET /api/member-chat` | `{ chats: [Person + { lastText, lastMine, lastAt, unread }] }`, newest first, without whoever the caller blocked |
| `GET /api/member-chat/people` | `{ people: [Person] }` by name: whom a new conversation can be opened with |
| `GET /api/member-chat/messages?athleteId=[&before=<at>]` | Person + `{ blocked, messages, hasMore }`, oldest first, 50 a page. A conversation nobody wrote in yet is an empty list, not a 404 |
| `POST /api/member-chat/messages { athleteId, text, id? }` | `201 { message }`. `id`: a uuid of the phone, the same on every retry: saved once |
| `POST /api/member-chat/read { athleteId, upTo }` | `{ ok: true }`. `upTo` = `at` of the newest message on the screen. The other person sees `read`, see above |

Refusals of a send: `400 empty` / `too_long` (2000) / `bad_request`, `404 not_found`, `409 blocked` (the caller blocked them), `429 rate_limited` + `retryAfterSec` (20 a minute, 200 an hour).

- **Block / unblock:** `POST` / `DELETE /api/moderation/block { athleteId }`, as everywhere. `blocked: true` on a conversation = offer to undo it, and no box to write in.
  Whoever was blocked is never told: their send answers 201 as always.
- **Report:** `POST /api/moderation/report { targetType: "member_message", targetId: <message id>, reason, note?, excerpt? }`. 400 or 503 → `/api/feedback`, as for a pack chat message.
- **Push:** kind `member_message`, `url` `/dashboard?memberChat=<sender id>`.
- There is no edit, no delete and no photo.
