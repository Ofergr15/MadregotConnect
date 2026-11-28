# Night questions

## Task 104: "today" in plan-inputs and the run-chat AI clock tool
`/api/academy/plan-inputs` (the `weeksToRace` countdown) and the run-chat AI's "what is the date" tool used the server's UTC date. Between 00:00 and 03:00 Israel time that date is still yesterday. PR 104's second commit switches both to `israelToday()`. That changes behaviour: during that window the countdown and the AI's answer move to Israel's date. Should both follow Israel's calendar?
Safe default chosen: yes, Israel's date, as `israelToday()` already does everywhere else. The change is a separate commit, so it can be reverted alone.

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 220 — group chat mute / leave (migration 382)

- **May a runner leave their own group's chat (not just mute it)?** Default shipped: yes, like WhatsApp — leaving only removes them from the chat (list, Stream channel, pushes), never from the group, and they can rejoin any time with no approval. Staff can't see who left. If you want "mute only" for a member's own group, it is one check in `/api/group-chat/leave`.
- **Mute lengths:** shipped 8 hours / 1 week / always (WhatsApp's set). Say if you want different ones.
<<<<<<< HEAD

## Task 219 — group chat push payloads (builds on #220's mute)

- **Does an @mention reach someone who muted the chat?** Default shipped: yes (WhatsApp's rule — a tag is meant for you). A member who blocked the author gets nothing, tagged or not. Changing it is one line in `lib/group-chat/push-plan.ts`.
- Overlap: #252 also adds a chat-mention push in `POST /api/group-chat/messages`. This PR replaces that loop with the shared planner; if #252 merges first, keep this PR's loop (it does the same plus mute/blocks) and #252's feed/comment parts.
=======
## Task 146 — race-day dry run

- **A phone that restarts mid-race loses the distance run while it was off (≈ 700 m for 3 min).** Should the server fill the gap (e.g. estimate from the last pace × offline time, or snap to the next official split), or keep showing only what was measured? Default shipped: nothing changes in the server — the dry run just measures and documents it (docs/race-day-dryrun.md). The board's official splits are unaffected.

## Task 216 — race preflight

- **`GET /api/race-live/{eventId}/preflight` is staff-wide (any coach) and read-only. Should the window check also compare against the gun time (event start, venue time) instead of only "≥ 6.5 h long and on the race day"?** Default shipped: length + race day only — the gun-time rule needs #262's `race_start_at` / #265's venue time zone, both still open; once they merge it is one more check.
>>>>>>> ca64d41a
