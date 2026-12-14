# Youth coach queue — /api/youth/registrations

**מה המשתמש רואה:** מאמן הנוער רואה רשימה של הרשמות חדשות ל־U21. הרשמה עם תשובה רפואית שדורשת תשומת לב מסומנת „ממתינה לבדיקת בריאות”, ואי אפשר לאשר אותה בלי לסמן שהתשובות נקראו. אפשר לאשר הרשמה או להעביר אותה להמתנה. תשובות הבריאות מוצגות לצוות המאמנים בלבד.

Set Y4 (14.12). Native: the youth coach's queue screen.

- **Flag:** `youth_u21` (club scope only, default off, stays off — legal opinion pending). Off → `404 { code: "feature_off" }` (app: hide the screen).
- **Auth:** `Authorization: Bearer <supabase jwt>`. No session → `401`.
- **Who (Y8):** the **youth coach** or an **admin** (or the super user), decided on the server. The youth coach = a staff account (coach / academy coach) that leads a youth group in `pack_leaders` — a youth group is any group a live youth athlete is in. Only an admin sets it (`POST /api/packs/{youthGroupId}/leaders { athleteId, leader: true }`, see `packs-leader-assign.md`). Anyone else — another coach included — → `403 { code: "forbidden" }`. A youth row never passes. A failed read → `403` (fails closed; an admin still passes).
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
  "holdReason": "guardian" | "health" | "coach" | null,
  "createdAt": "2026-12-14T08:00:00.000Z",
  "updatedAt": "2026-12-14T09:00:00.000Z" | null,
  "guardian": {
    "required": true,
    "approved": true,
    "name": "דנה כהן" | null,
    "phone": "0521234567" | null,
    "approvalText": "[נוסח זמני — ממתין לאישור עו״ד] …" | null,
    "wordingPlaceholder": true
  },
  "health": {
    "needsAttention": true,
    "redFlags": ["chest_pain" | "fainting" | "bone_pain" | "acute_injury"],
    "answers": [ { "key": "chestPain", "label": "האם חווית כאב / לחץ בחזה במהלך מאמץ?", "answer": "כן" | "לא" | "free text" | null, "redFlag": "chest_pain" | null } ]
  }
}
```

- `state` is what to show. `pending` = new; `held` = waiting: `holdReason: "guardian"` (under 18 and no complete stored parent sign-off — cannot be approved), `"health"` (a red-flag answer — approve needs `healthCleared: true`) or `"coach"` (the coach put it on hold); `approved` / `declined` = done.
- `health.answers` = the questionnaire's health section (בריאות ובטיחות), in form order: the four yes/no questions and the free-text injuries field. `answer: null` = not answered.
- **Which answers need attention:** any of the four yes/no questions answered "yes" (chest pain, fainting, bone pain, acute injury). This is the draft red-flag list (pending coach Roi and legal review); the free-text field is shown but does not hold.
- No contact details or birth date of the applicant in this item.
- **`guardian` (Y7, parent sign-off option A):** `required` = under 18 (`ageBand: "16-17"`). `approved` = the row holds a complete stored approval: the parent's typed name (2–80 characters), their phone and the "I approve" checkbox exactly `true`. `approvalText` = the sentence they agreed to; `wordingPlaceholder: true` while it is the placeholder pending the lawyer (show it as such). 18+: `required: false` and `name` / `phone` / `approvalText` are `null`. Staff only, like the rest of the item.

## GET /api/youth/registrations

`?status=open` (default) — every registration still waiting on the coach (`pending` or `held`), oldest first. `?status=all` — every one. Anything else → `400 { code: "bad_request" }`. At most 500.

```json
{ "ready": true, "seat": "youth_coach" | "admin", "items": [Item, …] }
```

## POST /api/youth/registrations/{id}/approve

Body: `{}` or `{ "healthCleared": true }` (any other key → `400 bad_request`).

- `200 { "item": Item }` — now `state: "approved"`.
- `409 { "code": "guardian_approval_missing", "item": Item }` — under 18 without a complete stored parent sign-off. Checked first, and `healthCleared` does not override it. The app has no way to add it: the registration stays held (the parent signs in the form; a new submit is a new registration).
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
