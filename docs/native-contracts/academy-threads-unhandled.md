# GET /api/academy/threads/unhandled — "לא טופל"

Roi 12.12 (T120, PR #527). Server: `src/app/api/academy/threads/unhandled/route.ts`, rules
`src/lib/academy/ask-coach-unhandled.ts`.

**מה המשתמש רואה:** המאמן רואה רשימת "לא טופל" — מתאמנים ששאלו אותו שאלה ועוד מחכים לתשובה, הכי ותיקים קודם.

- **Flag:** `ask_coach_unhandled` (club scope, default **off**). Off → `404 { code: "not_found" }`.
- **Who:** staff only (`requireStaffCaller`). The academy manager gets the whole academy
  (`scope: "academy"`); any other coach only their own trainees (`scope: "coach"`). A runner —
  pack leaders included — is refused: the rows carry the message text.
- **Native neighbour:** `Features/Chat/AcademyInbox.swift` (`AcademyInboxSnapshot`) — a
  section/filter at the top of the coach's academy inbox; tapping a row opens the thread in
  `Features/Chat/AcademyThread.swift`.

## Request

`GET /api/academy/threads/unhandled` — no params. Bearer required.

## Response 200

```json
{
  "rows": [
    {
      "athleteId": "5b1c2d3e-0000-4a00-9000-000000000001",
      "name": "נועה לוי",
      "askedAt": "2026-12-11T19:42:00Z",
      "waitingHours": 21,
      "lastText": "כאב לי קצת בברך אחרי האינטרוולים, לרדת בנפח השבוע?",
      "groupId": "a7d0e1f2-0000-4a00-9000-000000000002",
      "reminderDue": true
    },
    {
      "athleteId": "5b1c2d3e-0000-4a00-9000-000000000003",
      "name": "עומר כהן",
      "askedAt": "2026-12-12T13:05:00Z",
      "waitingHours": 3,
      "lastText": "אפשר להזיז את הארוכה לשישי?",
      "groupId": null,
      "reminderDue": false
    }
  ],
  "count": 2,
  "reminderHours": 12,
  "scope": "coach"
}
```

- Rows are longest-waiting first. `waitingHours` is whole hours.
- `reminderDue: true` = waited ≥ `reminderHours`; the trainee's pack leader has been (or is
  about to be) nudged by the cron — show a small "נשלחה תזכורת למוביל" marker.
- `degraded: true` (key present only then) = the chat service could not be read; `rows` is
  empty and must NOT be shown as "הכול טופל".

## Screen states

| state | show |
|---|---|
| loading | the inbox's own row skeletons (2–3) under the "לא טופל" header |
| empty (`count: 0`, no `degraded`) | "אין שאלות שמחכות לתשובה" — one quiet line, no illustration |
| degraded | "לא הצלחנו לבדוק את השיחות כרגע" + retry; hide the count badge |
| error (500 / network) | same as degraded, with retry |
| 404 | hide the section entirely (flag off) |

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no / bad session |
| 403 | `forbidden` | not staff |
| 404 | `not_found` | flag off |
| 500 | `internal` | anything else |
