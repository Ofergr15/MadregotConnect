# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 220 — group chat mute / leave (migration 370)

- **May a runner leave their own group's chat (not just mute it)?** Default shipped: yes, like WhatsApp — leaving only removes them from the chat (list, Stream channel, pushes), never from the group, and they can rejoin any time with no approval. Staff can't see who left. If you want "mute only" for a member's own group, it is one check in `/api/group-chat/leave`.
- **Mute lengths:** shipped 8 hours / 1 week / always (WhatsApp's set). Say if you want different ones.

## Task 219 — group chat push payloads (builds on #220's mute)

- **Does an @mention reach someone who muted the chat?** Default shipped: yes (WhatsApp's rule — a tag is meant for you). A member who blocked the author gets nothing, tagged or not. Changing it is one line in `lib/group-chat/push-plan.ts`.
- Overlap: #252 also adds a chat-mention push in `POST /api/group-chat/messages`. This PR replaces that loop with the shared planner; if #252 merges first, keep this PR's loop (it does the same plus mute/blocks) and #252's feed/comment parts.
