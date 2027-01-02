# Storage paths vs migration 223 (no anon SELECT)

Task 80. Migration `223_storage_no_anon_listing.sql` drops the "public read" SELECT
policies on `storage.objects`. This lists **every** upload / upsert / list / download
path in the app and why each keeps working. Pinned by `src/__tests__/storageServerOnly.test.ts`:
no client (`'use client'`) file may touch `.storage`, so a new anon-key storage call can't
slip in unnoticed.

**Rule that makes 223 safe:** every storage call runs server-side on the service-role
client (`createServerClient()` in `src/lib/supabase/server.ts`, or a `SupabaseClient`
passed in from a route/cron that built one). The service role bypasses RLS, so neither
`upsert: true` (which needs SELECT+UPDATE for an RLS-bound role) nor `.list()` depends on
the dropped policies. Reads by URL use `getPublicUrl()` on **public** buckets, which are
served without any SELECT policy; private buckets use `createSignedUrl()` (service role).

| path | bucket | ops | runs as |
|---|---|---|---|
| `api/athletes/avatar` | avatars | upload (new `<athleteId>/<uuid>.<ext>` per upload, Q-190), getPublicUrl, remove (the previous upload) | service role |
| `api/plans/[planId]/clipboards` | program-plans | upload (upsert), getPublicUrl | service role |
| `lib/plans/given-plan.ts` | run-chat | list (`weekly-plans/<planId>`: were the week's boards published) | service role |
| `api/program-weeks` | program-plans | upload (upsert), getPublicUrl | service role |
| `api/run-chat` | run-chat | list, remove | service role |
| `lib/run-chat/seed-chat.ts`, `lib/run-chat/run-artifacts.ts` | run-chat | getBucket/createBucket, upload (upsert), getPublicUrl | service role (passed in) |
| `api/admin/hero-photo` | feed-media | upload (new `hero/<uuid>.jpg` per upload), getPublicUrl, remove (the previous one) | service role |
| `api/admin/birthdays/photo` | feed-media | upload, getPublicUrl | service role |
| `api/feed/media`, `api/feed/posts`, `api/feed/items/[id]` | feed-media | upload, getPublicUrl | service role |
| `api/quality-session/photos`, `lib/quality-session/album-fetch.ts` | feed-media | upload, getPublicUrl | service role |
| `api/pro/white-papers`, `api/pro/white-papers/[id]`, `api/pro/white-papers/[id]/cover`, `api/pro/white-papers/upload`, `lib/pro/white-papers-server.ts` | content-files (private, migration 421) | upload, remove, list, download, createSignedUrl(s) (10 min), createSignedUploadUrl (`white-papers-incoming/`, once); pictures of the list in `white-papers-covers/` | service role |
| `lib/health-declaration/files.ts` (behind `health_declaration`) | health-declarations (private, `drafts/health_declaration_v2`) | upload (never over a file that is there), remove (a signature that was not kept; all of a person who is deleted), list, createSignedUrl (1 min) | service role (passed in) |
| `lib/sponsors/club-server.ts` (behind `club_sponsors`, `club_sponsor_benefits`) | sponsor-logos (private, `drafts/club_sponsors.NOT-RUN.sql`) | createSignedUploadUrl (a new name every time), createSignedUrl (1 min, to look at it), createSignedUrls (1 hour) | service role |
| `api/admin/badges/icon` | badge-icons | upload, getPublicUrl | service role |
| `api/admin/notifications/image` | notification-images | upload, getPublicUrl | service role |
| `lib/account/self-delete.ts` | avatars, feed-media | list, remove (the caller's own objects, on self-delete) | service role (passed in) |
| `lib/account/self-erase/pictures.ts`, `lib/account/self-erase/steps.ts` (behind `self_delete_everything`) | run-gpx, run-chat, gallery-uploads | list (run-chat also the names of its folders), remove (`<own id>/`, `<own run id>/`, `<own photo id>@<size>.webp`) | service role (passed in) |
| `lib/account/chat-erase.ts` (behind `self_delete_everything` and `SELF_DELETE_CHATS`) | group-chat-media (private) | remove (the photos of a member's own messages that nobody else shows) | service role (passed in) |
| `lib/photos/erase-faces.ts` (behind `self_delete_everything`) | reference-faces (private), face-crops | list, remove (one member's selfie and crops) | service role (passed in) |
| `lib/account/count-view.ts` (behind `deletion_finish`) | the buckets of `lib/account/self-erase`, `self-delete.ts` and `lib/photos/erase-faces.ts` | list only: a remove is counted and never sent | service role (passed in) |
| `lib/account/stored-ids.ts` | feed-media | remove (the birthday-story photos of a person who is deleted; one that somebody else's story also names stays) | service role (passed in) |
| `api/admin/perks/image` | perk-images | upload, getPublicUrl | service role |
| `api/admin/store/products/image` | store-products | upload, getPublicUrl | service role |
| `api/events/images` | event-images | upload, getPublicUrl | service role |
| `api/photos/process` | face-crops | upload (upsert), getPublicUrl | service role |
| `api/photos/enroll-selfie`, `api/photos/selfie-url` | reference-faces (private) | upload (upsert), remove, list, createSignedUrl | service role |
| `api/activities/gpx`, `lib/strava/gpx-store.ts`, `lib/strava/enrich.ts` | run-gpx (private) | upload (upsert), download, createSignedUrl | service role (passed in) |
| `lib/youth/gps-purge.ts` (one-off `scripts/youth-gps-purge.mts`, owner-run) | run-gpx (private), run-chat (legacy public) | list, download (backup); remove only on `--execute` after backup + typed confirmation | service role (passed in) |
| `lib/photos/drive-browse.ts`, `mux.ts`, `video-time.ts`, `mirror.ts` | photo mirror buckets | upload (upsert), download, list | service role (passed in, cron/route) |
| `api/group-chat/photos`, `lib/group-chat/photos-server.ts` | group-chat-media (private, migration 347) | upload, remove, createSignedUrls (5 min) | service role (passed in) |
| `api/photos/uploads`, `lib/photos/gallery-uploads-server.ts` | gallery-uploads (private, migration 371) | upload, remove, createSignedUrls (10 min) | service role (staff write, member read) |

Browser code (`src/lib/supabase/client.ts`, anon key) never calls `.storage`: the web uploads
by POSTing the file to the routes above.

**Not covered by this audit:** the native app (`ios/`). If it ever uploads with the anon key
directly, 223 would break it — a read-only grep of `ios/` for `storage/v1` before applying 223
is on the owner checklist.
