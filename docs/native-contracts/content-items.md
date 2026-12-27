# `/api/content/items` — content tools for Dan and the academy manager

**מה המשתמש רואה:** דן ומנהלת האקדמיה מוסיפים אירוע, זום או תוכן — למועדון, לאקדמיה או לדבוקה אחת — ורואים את הרשימה שפרסמו.

Roi 12.12, item 12. Server: `src/app/api/content/items/route.ts`, rules `src/lib/content/items.ts`,
table `content_items` (migration **407**, applied in prod 12.12).

- **Flag:** `content_items` (club scope, default **off**). Off → `404 { code: "not_found" }`.
- **Who:** staff (admin / coach / academy coach / owner) — any audience; the **academy manager**
  who isn't staff — audience `academy` only (writes and reads). Everyone else 403. Bearer required.

## The item

| field | type | notes |
|---|---|---|
| `kind` | `"event" \| "zoom" \| "content"` | |
| `title` | string, 1–200 | |
| `body` | string ≤ 5000 \| null | |
| `date` | `YYYY-MM-DD` \| null | required for `event` and `zoom` |
| `startTime` | `HH:MM` \| null | |
| `link` | https URL \| null | required for `zoom` |
| `audience` | `"club" \| "academy" \| "pack"` | default `club` |
| `packId` | uuid \| null | required when `audience = "pack"` (a `groups` id, e.g. from `/api/coach/packs/overview`) |
| `id`, `eventId`, `createdBy`, `createdAt` | response only | `eventId` set when the item is also on the club calendar |

A **club-wide event or zoom** is also written to `events` (kind `social` / `zoom`, link in
`website`) so the existing calendar shows it — no push is sent for it. The calendar row is saved first: if it
fails, the answer is a 500 and no item is saved. Academy- and pack-only
items stay out of the public calendar.

## GET `/api/content/items?audience=&kind=&limit=50`

All params optional. `limit` 1–200, newest first. A manager who isn't staff always gets the academy audience.

```json
{
  "available": true,
  "items": [
    {
      "id": "6a1e…",
      "kind": "zoom",
      "title": "זום מקצועי — תזונה לפני מרתון",
      "body": "עם דן, 45 דקות + שאלות",
      "date": "2026-12-20",
      "startTime": "20:30",
      "link": "https://zoom.us/j/123456",
      "audience": "academy",
      "packId": null,
      "eventId": null,
      "createdBy": "athlete-uuid",
      "createdAt": "2026-12-12T16:40:00Z"
    }
  ]
}
```

Before migration 407: `200 { "available": false, "items": [] }`.

## POST `/api/content/items`

```json
{ "kind": "event", "title": "ריצה משותפת לדבוקה 2", "date": "2026-12-19", "startTime": "07:00",
  "body": "יוצאים מהפארק", "audience": "pack", "packId": "g-uuid-2" }
```

**201** `{ "item": { …the item, as above… } }`

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 403 | `forbidden` | not staff / manager; a manager aiming at `club` or `pack` |
| 404 | `not_found` | flag off; `packId` is not a club pack |
| 400 | `bad_request` | validation (the `error` string names the field) |
| 503 | `unavailable` | POST before migration 407 |
| 500 | `internal` | anything else |

## Native neighbour

`Features/ContentHub/ContentHubView.swift` + `ContentHubClient.swift` (a "זום / אירוע / תוכן"
section and an add sheet). A club-wide event or zoom also appears in `Features/Calendar/ClubCalendarView.swift`
and `Features/Events/EventsListView.swift` through `events` with no extra work.

## Screen states

| state | show |
|---|---|
| loading | list skeleton |
| empty / `available: false` | "עוד לא פורסם כאן כלום" + the add button |
| error | "לא הצלחנו לטעון" + retry |
| POST 400 | inline under the named field (`error` says which) |
| POST 403 (manager → club/pack) | the audience picker offers only "אקדמיה" for a non-staff manager, so this should not happen |
| 503 | "התכונה עוד לא זמינה" |
| 404 | hide the entry |
