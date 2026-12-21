# White papers in the "מקצועי" tab — `/api/pro/white-papers`

**מה המשתמש רואה:** בטאב "מקצועי" יש מקום לסיכומים (PDF) ולפוסטרים (תמונה) לקריאה. הצוות מעלה ומוחק; כל חברי המועדון קוראים — ופריטים של האקדמיה רק חברי האקדמיה והצוות.

Owner item 21 (academy team meeting, 14.12): "White paper בטאב 'מקצועי': מקום לסיכומים ופוסטרים שאנשים קוראים".
Server: `src/app/api/pro/white-papers/route.ts`, `…/[id]/route.ts`, rules `src/lib/pro/white-papers.ts`,
gate `src/lib/pro/white-papers-server.ts`. Storage: `content_items` with `category = 'white_paper'` + a file
(migration **421**, not applied), private bucket `content-files`.

- **Flag:** `pro_white_papers` (per caller, default **off**). Off → `404 { code: "feature_off" }` on every route.
- **PDF switch:** `pro_white_papers_pdf` (per caller, default **off**). Off = posters (images) only: a PDF upload → `400 { code: "pdf_off" }`, PDF items are left out of the list.
- **Section position:** `app_settings.key = 'pro_white_papers_position'`, value `first` | `last` (no row / anything else = `last`). Returned as `section.position`; the app draws the section first or last in the tab's order.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Identity from the JWT only; nothing about the caller in the query.
- **Before migration 421:** GET `200 { available: false, section, items: [] }`; POST / DELETE `503 { code: "unavailable" }`.

## The item

| field | type | notes |
|---|---|---|
| `id` | uuid | |
| `title` | string, 1–200 | |
| `body` | string ≤ 5000 \| null | a short description |
| `audience` | `"club"` \| `"academy"` | |
| `kind` | `"pdf"` \| `"image"` | a summary is a PDF, a poster an image |
| `mime` | `"application/pdf"` \| `"image/webp"` | posters are always stored as WebP |
| `bytes` | int \| null | |
| `url` | https \| null | **signed, private, 10 minutes.** Null when signing failed: show "לא זמין כרגע". Re-GET the list for a fresh link; never store it. |
| `urlExpiresAt` | ISO \| null | |
| `createdAt` | ISO | |

## GET `/api/pro/white-papers[?limit=50]`

Any verified member. Newest first, `limit` 1–100 (else `400 bad_request`).

- The `club` audience for everyone; the `academy` audience too for an academy member (`is_academy`), staff and the academy manager.
- Only white papers: other content items (events, zooms, content) are never in this list.

```json
{ "available": true, "section": { "position": "last" },
  "items": [ { "id": "6a1e…", "title": "סיכום הרצאת תזונה", "body": null, "audience": "club", "kind": "pdf",
               "mime": "application/pdf", "bytes": 482113, "url": "https://…/sign/content-files/white-papers/6a1e….pdf?token=…",
               "urlExpiresAt": "2026-12-14T10:10:00.000Z", "createdAt": "2026-12-14T10:00:00Z" } ] }
```

## POST `/api/pro/white-papers` (staff, or the academy manager for the academy)

`multipart/form-data`: `file`, `title`, `body?`, `audience?` (`academy` default | `club`; changed 15.12 from `club` — send `audience=club` explicitly to reach the whole club) → **201** `{ item }`.

- **Staff** (admin / coach / academy coach / super user): any audience. **Academy manager** who isn't staff: `academy` only (`403 forbidden` for `club`). Anyone else `403 staff_required`. Viewing-as → `403 view_as`.
- `file`: a PDF (`application/pdf`, must start with `%PDF-`; needs `pro_white_papers_pdf`, else `400 pdf_off`) or an image (jpeg / png / webp / heic / heif), ≤ 15 MB. An image is re-encoded to WebP, longest side ≤ 2000 px, orientation applied, **all metadata (EXIF, GPS) stripped**. Anything else → `400 bad_request` (the `error` names the problem).

## DELETE `/api/pro/white-papers/{id}`

→ `204`. Staff; the academy manager for an academy item only (`403 forbidden` otherwise). The row goes, then the file. A content item that isn't a white paper, or an unknown id → `404 not_found`.

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 403 | `staff_required` / `forbidden` / `view_as` | see above |
| 404 | `feature_off` / `not_found` | flag off; no such white paper |
| 400 | `bad_request` | validation |
| 503 | `unavailable` | before migration 421 |
| 500 | `internal` | anything else |

## Staff list

`GET /api/content/items?category=white_paper` (flag `content_items`) lists the same rows for the content hub, with `category` on each item.

## Screen states

| state | show |
|---|---|
| loading | list skeleton |
| empty / `available: false` | "עוד אין כאן סיכומים או פוסטרים" (+ the add button for staff) |
| error | "לא הצלחנו לטעון" + retry |
| `url: null` | the row, with "לא זמין כרגע" |
| 404 | hide the section |
