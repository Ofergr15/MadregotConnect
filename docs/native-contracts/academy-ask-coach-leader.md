# Ask-coach → pack leader (`POST /api/academy/threads/messages`, push `ask_coach_leader`)

Roi 12.12 (T119, PR #525). Server: `src/app/api/academy/threads/messages/route.ts`, recipients
`src/lib/academy/ask-coach.ts`. **No new route** — the existing send route gains one more
recipient: the leader of the trainee's own pack gets a push that names the trainee and carries
no text.

**מה המשתמש רואה:** מוביל הדבוקה מקבל התראה "💬 נועה שאלו את המאמן" — בלי תוכן השאלה — כדי לוודא שמישהו עונה.

- **Flag:** `ask_coach_leader_routing` (default **off**, resolved **per trainee** — the sender).
  Off → exactly today's recipients (the trainee's coaches + the academy manager), no leader push.
- **Who calls it:** unchanged — the trainee, any of their coaches, or the academy manager
  (`resolveVerifiedCaller` + the thread's three-way gate). Only a trainee's own message
  triggers the leader push.
- **Native neighbour:** sending is already done by `Features/Chat/AcademyThread.swift`; nothing
  changes there. The **receiving** side is the push: handle kind `ask_coach_leader` in the push
  router next to the other `coach`-category kinds, and land on the pack leader's home
  (`Features/Academy/B23/PackLeaderViews.swift`, `PackLeaderHomeView`), never in the thread
  (a leader may not read it).

## Request (unchanged)

```json
POST /api/academy/threads/messages
{ "athleteId": "5b1c2d3e-0000-4a00-9000-000000000001", "text": "כאב לי קצת בברך, לרדת בנפח?", "workoutDate": "2026-12-15" }
```

`athleteId` defaults to the caller; `workoutDate` optional (`YYYY-MM-DD`).

## Response 200 (unchanged)

```json
{ "ok": true, "id": "stream-message-id-123" }
```

## The push a leader receives

```json
{
  "kind": "ask_coach_leader",
  "category": "coach",
  "tag": "ask-coach-leader-5b1c2d3e-0000-4a00-9000-000000000001",
  "url": "/dashboard",
  "title": "💬 נועה לוי שאלו את המאמן",
  "body": "שווה לבדוק שמישהו עונה"
}
```

English locale: title `💬 Noa Levi asked their coach a question`, body `Worth checking someone answers`.
Same `tag` per trainee, so repeated questions replace one notification instead of stacking.
Still unanswered a day after the coach was reminded, on a later evening, a second push may follow (kind
`ask_coach_unhandled`, from `cron/tick`, flag `ask_coach_unhandled`): title `⏳ השאלה של נועה לוי למאמן עדיין לא טופלה`,
body `N שעות בלי תשובה…`. Same handling.

## Screen states

No screen of its own. In the sender's thread nothing changes (no "the leader was told" line —
the trainee is not told who else heard). On the leader's side the push opens the pack-leader
home; if that screen 403s (no longer a leader), show its existing "רק מוביל הקבוצה רואה את המסך הזה."

## Errors (unchanged)

| status | body | when |
|---|---|---|
| 400 | `{ error: "text required" }` | empty text |
| 403 | `{ error: "forbidden" }` / `{ error: "no athlete identity" }` | not the trainee / their coach / the manager |
| 404 | `{ error: "not found" }` | unknown trainee |
| 500 | `{ code: "internal" }` | anything else |

A failed leader push never fails the send.
