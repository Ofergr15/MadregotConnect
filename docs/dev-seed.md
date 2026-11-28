# Demo club for screenshots (`npm run seed:demo`)

One command fills a **dev or local** Supabase project with a fake club that has something on
every main screen. It never writes to production: `assertSeedTarget` (src/lib/dev-seed/club.ts)
allows only the dev project, localhost, or a ref you name in `SEED_DEV_ALLOW_REF`, and refuses
the two production refs even then.

```bash
# 1. Dry run — prints the row counts, writes nothing
SEED_SUPABASE_URL=https://<dev-ref>.supabase.co npm run seed:demo

# 2. Write it (idempotent: fixed ids, re-running updates the same rows)
SEED_SUPABASE_URL=https://<dev-ref>.supabase.co SEED_SUPABASE_SERVICE_KEY=<dev service key> \
  npm run seed:demo -- --apply

# Options: --anchor 2026-11-28 (the "today" of the demo), --weeks 8, --runners 25,
#          --chat (needs SEED_STREAM_API_KEY / SEED_STREAM_SECRET of a DEV Stream app)
```

It deliberately does **not** read `.env.local` — that points at production on a normal checkout.

## What it seeds

| Screen | Rows | Module |
|---|---|---|
| Feed, leaderboards, weekly km, records | 25 runners + 2 staff, 3 groups, 8 weeks of runs (Garmin and Strava) | `club.ts` |
| Weekly summaries / profile | `weekly_km_snapshots` | `extras.ts` |
| Races | a finished half marathon (results) and an upcoming race | `extras.ts` |
| Race-live board, viewer, map | a marathon **in progress** (on course, finished, opted out, not started, LiveTrack error, and one runner **not updated** for 6 min) | `race-live.ts` + `screenshots.ts` |
| Academy | coach + academy coach roles, six trainees, a workout library | `extras.ts` |
| Plan / week view | group plans: last week and this week pushed, next week a draft | `demo.ts` |
| Attendance | RSVPs for this week's Tuesday session | `demo.ts` |
| Polls | one open poll with 15 answers | `demo.ts` |
| Shoes | a pair for ten runners, one retired | `demo.ts` |
| Chat | 15 group messages (only with `--chat`) | `extras.ts` |
| Chat photos | 6 photo messages, 2 per pack, placeholder images in the private `group-chat-media` bucket (`--demo --chat`; needs #285's migration 347 on the dev project) | `screenshots.ts` |
| Chat mute | one runner per pack muted the pack chat (`group_chat_mutes`, migration 370) | `screenshots.ts` |
| Weekly summary | nothing extra: computed from the runs; the test pins that every runner has runs in the anchor's activity week | `screenshots.ts` |

Feed items come from the database's own activity trigger (migration 047).

## Never seeded

`scheduled_notifications` and `push_subscriptions`: the dev cron would pick them up and send.
The race-live scenario has `push_enabled: false` and source `replay`.
