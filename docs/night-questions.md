# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 164 — Sized image variants

- **Backfill variants for avatars and feed photos uploaded before this?** Default shipped: no backfill. Only new uploads get `sized/…@128/512.webp` (avatars) and `@640/1080.webp` (feed photos); an old URL has no `sz=` marker and is drawn as before. A one-off script could re-render the existing ~club-size set; not written, it would write to prod storage.
- **Supabase's own image transformations (`/render/image/…?width=`) instead?** Default: not used — it needs the Pro plan's transformation add-on and bills per origin image; the upload-time copies cost one sharp pass and a few KB of storage each.

## Task 183 — photo gallery albums

- **Which week should the gallery group by?** Default shipped: the *plan* week (Sunday–Saturday), because a photo folder is a club session and sessions are planned Sun–Sat. Not the activity week. Event albums take every folder dated inside the event's `[date, end_date]`. `GET /api/photos/albums?by=week|event` (keyset `cursor`) and `GET /api/photos/albums/photos?key=` (offset paging) use the existing signing (mirrored copy, else a signed Drive link), member-only. Open: Monday weeks instead, and should videos be in albums too (photos only for now)?

## Task 221 — gallery: staff web upload (builds on #255 + #289, migration 371)

- **Should uploaded photos also appear inside the Drive album view (`/api/photos/albums/photos`)?** Default shipped: no, they are read from their own `GET /api/photos/uploads?album=<same key>` so #289's Drive listing is untouched; merging the two lists into one album page is a small follow-up once both are in. Only 640/1080 WebP copies are kept (EXIF/GPS stripped, no original) — say if you want the camera originals kept for staff download.
