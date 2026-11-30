# Task 182 — group chat photo messages

- **How long should a chat photo link live, and should we keep the camera original?** Default shipped: links are signed for 5 minutes per read (the client re-asks with `GET /api/group-chat/photos?messageIds=`), and only three re-encoded WebP sizes (320 / 1080 / 2048 long edge, EXIF and GPS dropped) are stored in the private `group-chat-media` bucket (migration 347) — the original is never kept. Open: longer TTL for flaky connections, or a full-resolution download for staff?
- Built standalone from main (does not import #255's variant helpers or #246's `/api/files` route, both still open); when those merge, the sharp step can move onto `lib/images/variants-server.ts`.
