# Reports about content: the staff's three lists

`GET /api/moderation/reports`, `GET /api/moderation/report`, `GET /api/feedback` (the reports filed there have
`context.kind = "content_report"`). Staff only. Server: `src/lib/moderation/reporter.ts`.

**מה המשתמש רואה:** הצוות רואה דיווחים על תוכן, חוץ מדיווח על עצמו. כשלא ידוע מי כתב את התוכן, במקום ההערה של המדווח יש שורה שאומרת את זה.

- **Not in the answer:** a report about the reader, whatever its kind. A page can be shorter than `limit`, or empty, and still
  have a `nextCursor`: "no reports" is an empty page **without** a cursor.
- **`note`:** what the reporter added, or null.
- **`noteHeld`** (boolean, new): `true` = nobody knows who wrote the content, so `note` holds the server's line and not the
  reporter's words. Show the line alone, without "הערה בדיווח:". Read this flag, never the text of the line.
  - `/api/moderation/reports` and `/api/moderation/report`: on every report.
  - `/api/feedback`: on the content reports only. The line is then the last line of `message`. Ordinary feedback has no such field.
  - Missing (a server from before it) = `false`.
- **`reportsOnTarget`** (`/api/moderation/reports`): how many reports there are on the same content, without the ones about the reader.

```json
{ "id": "5b1c2d3e-0000-4a00-9000-000000000001", "target_type": "photo", "target_id": "p-1", "reason": "privacy",
  "reporter_athlete_id": null, "author_athlete_id": null, "authorName": null,
  "note": "לא ידוע מי כתב את התוכן, ולכן ההערה לא מוצגת.", "noteHeld": true, "reportsOnTarget": 1, "status": "open" }
```

## The decisions, `GET /api/moderation/actions`

A decision on the reader's own content is not in the answer. Pages work as above. When whose content it was could not be
read, the answer is 500 and not a shorter list.
