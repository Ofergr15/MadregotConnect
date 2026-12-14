# Youth coach queue — /api/youth/registrations

**מה המשתמש רואה:** מאמן הנוער רואה רשימה של הרשמות חדשות ל־U21. הרשמה עם תשובה רפואית שדורשת תשומת לב מסומנת „ממתינה לבדיקת בריאות”, ואי אפשר לאשר אותה בלי לסמן שהתשובות נקראו. אפשר לאשר הרשמה או להעביר אותה להמתנה. תשובות הבריאות מוצגות לצוות המאמנים בלבד.

Set Y4 (14.12). Native: the youth coach's queue screen.

- **Flag:** `youth_u21` (club scope only, default off, stays off — legal opinion pending). Off → `404 { code: "feature_off" }` (app: hide the screen).
- **Auth:** `Authorization: Bearer <supabase jwt>`. No session → `401`.
- **Who:** coaching staff (admin, coach, academy coach) or the super user, decided on the server. Anyone else → `403 { code: "forbidden" }`. A youth row is never staff here. A failed youth read → `403` (fails closed).
- **View-as:** GET works; approve / hold → `403 { code: "view_as" }`.
- **Never cache:** every answer is `Cache-Control: private, no-store`; the app must not keep it in its SWR / disk cache (spec rule 5: health answers).
- **No migration.** Before migration 199 (`u21_registrations`): GET → `{ "ready": false, "items": [] }`, approve / hold → `503 { code: "unavailable" }`.
- Server env refused (wrong Supabase project) → `503`.

## Item

```json
{
  "id": "uuid",
  "firstName": "נועה", "lastName": "כהן",
  "ageBand": "16-17" | "18-21",
  "track": "basic" | "advanced" | "pro",
  "status": "pending_review" | "reviewed" | "accepted" | "declined",
  "state": "pending" | "held" | "approved" | "declined",
  "holdReason": "health" | "coach" | null,
  "createdAt": "2026-12-14T08:00:00.000Z",
  "updatedAt": "2026-12-14T09:00:00.000Z" | null,
  "health": {
    "needsAttention": true,
    "redFlags": ["chest_pain" | "fainting" | "bone_pain" | "acute_injury"],
    "answers": [ { "key": "chestPain", "label": "האם חווית כאב / לחץ בחזה במהלך מאמץ?", "answer": "כן" | "לא" | "free text" | null, "redFlag": "chest_pain" | null } ]
  }
}
```

- `state` is what to show. `pending` = new; `held` = waiting: `holdReason: "health"` (a red-flag answer — approve needs `healthCleared: true`) or `"coach"` (the coach put it on hold); `approved` / `declined` = done.
- `health.answers` = the questionnaire's health section (בריאות ובטיחות), in form order: the four yes/no questions and the free-text injuries field. `answer: null` = not answered.
- **Which answers need attention:** any of the four yes/no questions answered "yes" (chest pain, fainting, bone pain, acute injury). This is the draft red-flag list (pending coach Roi and legal review); the free-text field is shown but does not hold.
- No contact details, birth date or guardian fields in this item (the guardian block is added by Y7).

## GET /api/youth/registrations

`?status=open` (default) — every registration still waiting on the coach (`pending` or `held`), oldest first. `?status=all` — every one. Anything else → `400 { code: "bad_request" }`. At most 500.

```json
{ "ready": true, "items": [Item, …] }
```

## POST /api/youth/registrations/{id}/approve

Body: `{}` or `{ "healthCleared": true }` (any other key → `400 bad_request`).

- `200 { "item": Item }` — now `state: "approved"`.
- `409 { "code": "health_review_required", "item": Item }` — a red-flag registration without `healthCleared: true`. App: show the health answers and a "I read the health answers" confirmation, then send again with `healthCleared: true`.
- `409 { "code": "not_open", "item"?: Item }` — already approved / declined (or changed meanwhile).
- `404 { "code": "not_found" }` — no such id (or not a uuid).

## POST /api/youth/registrations/{id}/hold

Body: `{}` (any key → `400 bad_request`).

- `200 { "item": Item }` — now `state: "held"`. Idempotent: holding a held one answers 200 with it unchanged.
- `409 { "code": "not_open", "item": Item }` — already approved / declined.
- `404 { "code": "not_found" }`.

## Decisions taken as the most restrictive option (14.12, can be widened later)

1. Every registration needs the coach's approve; a red-flag one also needs the explicit `healthCleared`.
2. Approving does not open an account, send a mail or a push. It changes the registration's status only.
3. Who approved is written to the server log only (there is no column for it without a migration).
4. There is no decline route yet (the status exists; say if it is wanted).

Pinned by `src/__tests__/youthCoachQueue.test.ts`.
