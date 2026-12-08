// App Review demo accounts — one runner + one coach with synthetic data. DEV project ONLY.
// What the reviewer does with them: docs/REVIEW-NOTES.md.
//
//   SEED_SUPABASE_URL=https://<dev-ref>.supabase.co npx tsx ./scripts/seed-review-demo.mts
//       dry run: prints the target, the two addresses and the row counts; no client, no network
//   ... SEED_SUPABASE_SERVICE_KEY=<dev service key> npx tsx ./scripts/seed-review-demo.mts --apply
//       upsert (idempotent: fixed ids — re-run the day before the review to move the dates)
//   ... --apply --anchor 2026-12-01        the demo's "today" (default: today, UTC)
//   ... --apply --race-window 2026-12-01T08:00:00Z,2026-12-01T20:00:00Z
//       open the race-live window so the board is live and phone location sharing is accepted
//   ... --apply --valencia-event <uuid>    enter the runner in an EXISTING dev Valencia event
//                                          instead of the seed's own event
//   ... --apply --flags native_mentions,feed_banner   extra feature keys for both accounts
//   ... --reset            dry run of the reset (lists the deletes)
//   ... --reset --apply    delete exactly the demo rows (fixed ids / the two demo athletes)
//
// DEMO_EMAIL_DOMAIN=<domain> sets the sign-in addresses (review-runner@ / review-coach@);
// default example.test (undeliverable — the dev fixed code is how they sign in).
//
// Deliberately does NOT read .env.local or the app's own Supabase env: on a normal checkout those
// point at production. lib/dev-seed/review-demo.ts assertReviewDemoTarget refuses anything but the
// dev project / localhost, and the two production refs always.
import { createClient } from '@supabase/supabase-js';
import { runReviewDemo, type DemoDb } from '@/lib/dev-seed/review-demo';

await runReviewDemo(process.argv.slice(2), process.env, {
  createClient: (url, key, opts) => createClient(url, key, opts) as unknown as DemoDb,
});
