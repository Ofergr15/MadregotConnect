# Youth photos and stories — what changes for a U21 youth (Y3)

**מה המשתמש רואה:** נער או נערה שמעלים תמונה לפיד: התמונה נשמרת בלי מיקום. הפוסט נראה רק להם ולצוות המאמנים. מבוגרים במועדון לא רואים אותו, והנוער לא רואה פוסטים ותמונות של מבוגרים (חוץ מהמאמנים).

Set Y3 (14.12). No new route, no flag: data-based like the rest of the closed world (`athletes.is_youth`, lib/youth/world.ts).

## POST /api/feed/media (multipart `file`, `w?`, `h?`) — unchanged shape

For a youth caller (or when the server cannot tell — a failed youth read), the file is **re-encoded on the server** before it is stored: EXIF / XMP metadata (GPS included) is dropped and the orientation is baked in. The stored file is always JPEG:

```json
{ "media": { "path": "<athleteId>/<uuid>.jpg", "url": "https://…/feed-media/<athleteId>/<uuid>.jpg", "w": 1080, "h": 1350 } }
```

- A youth file the server cannot read (HEIC today) → `415 { "code": "youth_photo_format", "error": "…" }`. App: convert to JPEG on the device first (the iOS picker can hand over JPEG), then upload. Nothing is stored on a 415.
- Everyone else: as before (the file is stored as sent).
- **S5 (14.12): flag `youth_photos`** (club scope, default **off**). Off → a youth's upload is `403 { "code": "youth_photos_off" }` and nothing is stored; the app keeps the photo button hidden with the same key. On → the rules above. A failed youth read never refuses (it only strips, as above).

## Who sees a youth's photo / story

| content | adult member | another youth | the youth | staff |
|---|---|---|---|---|
| a youth's feed post (with or without photos) — `GET /api/feed`, `GET /api/feed/items/{id}` (404) | no | no (F4) | yes | yes |
| an adult's feed post with photos | — | no | no | yes |
| a coach / staff post | yes | yes | yes | yes |
| pack stories (`GET /api/pack-stories`) | no youth in it | — | no adult in it | everyone |

"Inside the youth group" is the youth themself plus the staff since F4 (13.12): there is no youth↔youth sharing. Publishing a youth photo to the general feed after a coach approves (spec rule 4) does not exist yet.

Pinned by `src/__tests__/youthMediaY3.test.ts`.
