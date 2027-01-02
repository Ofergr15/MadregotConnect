# White papers in the "מקצועי" tab — `/api/pro/white-papers`

**מה המשתמש רואה:** בטאב "מקצועי" יש מקום לסיכומים (PDF) ולפוסטרים (תמונה) לקריאה. מנהל המערכת מעלה ומוחק; חברי המועדון קוראים, ופריטים של האקדמיה רק חברי האקדמיה והצוות.

Owner item 21 (academy team meeting, 14.12): "White paper בטאב 'מקצועי': מקום לסיכומים ופוסטרים שאנשים קוראים".
Server: `src/app/api/pro/white-papers/route.ts`, `…/[id]/route.ts`, rules `src/lib/pro/white-papers.ts`,
gate `src/lib/pro/white-papers-server.ts`. Storage: `content_items` with `category = 'white_paper'` + a file
(migration **421**, not applied), private bucket `content-files`.

- **What is shown:** only what was published through POST here (`category = 'white_paper'`). Every other `content_items` row (zoom, event, one-pager, protocol) has no category and is never returned, whatever its audience.
- **Under 21:** the same 404 as off, until the owner decides otherwise. Not known counts as under 21.
- **Who publishes:** an admin. `app_settings.key = 'pro_white_papers_publishers'`, value `staff`, opens it to all staff and to the academy manager (academy only). No row, anything else or a failed read = admin.
- **Flag:** `native_white_papers`, the app's own key (per caller, default **off**). Off → `404 { code: "feature_off" }` on every route.
- **PDF switch:** `pro_white_papers_pdf` (per caller, default **off**). Off = posters (images) only: a PDF upload → `400 { code: "pdf_off" }`, PDF items are left out of the list.
- **Section position:** `app_settings.key = 'pro_white_papers_position'`, value `first` | `last` (no row / anything else = `last`). Returned as `section.position`; the app draws the section first or last in the tab's order.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Identity from the JWT only; nothing about the caller in the query.
- **Before migration 421:** GET `200 { available: false, section, publishTo, items: [] }`; POST / DELETE `503 { code: "unavailable" }`.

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
| `cover` | `{ kind, url }` \| null | the picture in the list. `kind`: `photo` (chosen by whoever published) or `page` (the first page of a PDF). `url` is signed like the item's own and lives as long. Null: show the poster itself, or draw the PDF's first page. |

## GET `/api/pro/white-papers[?limit=50]`

Any verified member who is not under 21. Newest first, `limit` 1–100 (else `400 bad_request`).

- The `club` audience for everyone; the `academy` audience too for an academy member (`is_academy`), staff and the academy manager.
- `publishTo`: the audiences this caller may publish to and delete from, `[]` for a reader. The add button belongs to a list that isn't empty.

```json
{ "available": true, "section": { "position": "last" }, "publishTo": [],
  "items": [ { "id": "6a1e…", "title": "סיכום הרצאת תזונה", "body": null, "audience": "club", "kind": "pdf",
               "mime": "application/pdf", "bytes": 482113, "url": "https://…/sign/content-files/white-papers/6a1e….pdf?token=…",
               "urlExpiresAt": "2026-12-14T10:10:00.000Z", "createdAt": "2026-12-14T10:00:00Z" } ] }
```

## POST `/api/pro/white-papers` (an admin)

`multipart/form-data`: `file`, `title`, `body?`, `audience?` (`academy` default | `club`; changed 15.12 from `club` — send `audience=club` explicitly to reach the whole club) → **201** `{ item }`.

- An **admin**: any audience. With the setting on `staff`: staff any audience, the **academy manager** who isn't staff `academy` only (`403 forbidden` for `club`). Anyone else `403 staff_required`. Viewing-as → `403 view_as`.
- `file`: a PDF (`application/pdf`, must start with `%PDF-`; needs `pro_white_papers_pdf`, else `400 pdf_off`) or an image (jpeg / png / webp / heic / heif), ≤ 15 MB (`413 too_large`; the host itself refuses a request body over about 4.5 MB, also with 413: a bigger file goes the way below). An image is re-encoded to WebP, longest side ≤ 2000 px, orientation applied, **all metadata (EXIF, GPS) stripped**. Anything else → `400 bad_request` (the `error` names the problem).

### A file over about 4.4 MB: straight to storage

Same callers, same rules, same **201** `{ item }`. Three steps:

1. POST `/api/pro/white-papers/upload` (JSON `{ type, size }`, size in bytes) → **200** `{ uploadId, url, contentType }`. Refused already here: `413 too_large`, `400 bad_request`, `400 pdf_off`.
2. `PUT url` with the file as the body and `Content-Type: contentType`. No `Authorization`: the address is the permission, once, for 2 hours.
3. POST `/api/pro/white-papers` with `Content-Type: application/json`: `{ uploadId, type, title, body?, audience? }`. The server reads the file from storage, checks its real size and content, and publishes it. Nothing arrived → `409 not_uploaded`.

Until step 3 nobody can read the file. A file that was never published is removed after a day, when the next upload starts.

## PUT `/api/pro/white-papers/{id}/cover`

`multipart/form-data`: `file` (an image, ≤ 4.4 MB), `kind?` (`photo` default | `page`, a PDF only) → **200** `{ cover }`. Sets or replaces the picture in the list; nobody is notified.

- Whoever may publish to the item's audience, as for DELETE. Re-encoded to WebP, longest side ≤ 1200 px, all metadata stripped.
- `photo` wins over `page`. The server can't draw a PDF: the app draws the first page when it uploads one and sends it as `page`.
- No column and no migration: a cover is the file `white-papers-covers/{id}.{kind}.webp` in `content-files`. Deleting the item removes it.

## DELETE `/api/pro/white-papers/{id}`

→ `204`. Whoever may publish to the item's audience (`403` otherwise). The row goes, then the file. A content item that isn't a white paper, or an unknown id → `404 not_found`.

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 403 | `staff_required` / `forbidden` / `view_as` | see above |
| 404 | `feature_off` / `not_found` | flag off; no such white paper |
| 400 | `bad_request` / `pdf_off` | validation; a PDF while PDFs are off |
| 409 | `not_uploaded` | step 3 before the file is in storage |
| 413 | `too_large` | over 15 MB |
| 503 | `unavailable` | before migration 421 |
| 500 | `internal` | anything else |

## Screen states

| state | show |
|---|---|
| loading | list skeleton |
| empty / `available: false` | "עוד אין כאן סיכומים או פוסטרים" (+ the add button when `publishTo` isn't empty) |
| error | "לא הצלחנו לטעון" + retry |
| `url: null` | the row, with "לא זמין כרגע" |
| 404 | hide the section |
