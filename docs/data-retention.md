# Data retention

What the daily retention pass (`/api/cron/retention`, 02:50 UTC, `vercel.json`) removes, and why
each window is what it is. Source of truth: `src/lib/retention/policy.ts`;
`src/__tests__/retention.test.ts` fails if this table and the code disagree.

**It is a dry run until someone turns it on.** By default the job only *counts* what each rule would
delete and logs one line (`[retention] dry-run: notifications=… push_deliveries=…`). It deletes only
when the Vercel env var `RETENTION_PURGE` is exactly `on`. Recommended: leave it dry for a week, read
the counts in the logs (or call the route with the cron bearer), then switch it on.

| table | measured on | window | also required to delete | kept regardless |
|---|---|---|---|---|
| `scheduled_notifications` | `updated_at` | 400 days | status `sent` or `cancelled`, not `recurring` | idempotency ledger rows (`url` like `#ledger:%`), drafts, scheduled, recurring |
| `push_deliveries` | `sent_at` | 90 days | — | — |
| `client_events` | `created_at` | 90 days | — | — |
| `ai_coach_messages` | `created_at` | 90 days | — | owner decision 17.12 (may hold health details) |
| `email_log` | `created_at` | 365 days | status not `bounced` / `complained` | bounces and complaints |
| `race_positions` | `at` | 2 days | — | — |
| `login_codes` | `expires_at` | 7 days | — | — |
| `login_handoffs` | `expires_at` | 7 days | — | — |

## Why these windows

- **Notifications, 400 days.** The inbox reads the newest 150 sent rows; anything deduplicated per
  year (birthdays) must still see last year's row, hence a bit over a year. Ledger rows are *how* a
  reminder knows it already went out (RSVP, post-workout prompts); deleting one could re-send, so
  they are never purged.
- **Push deliveries, 90 days.** The push-health screen drills into one notification's deliveries.
  Three months after a send, that detail is no longer actionable.
- **Client events, 90 days.** The bug detector reads 7 days and the people screen 30. Three months
  is a margin for investigations.
- **Email log, 1 year.** Delivery history for support. Bounces and complaints are kept as the record
  of an address that must not be mailed again.
- **Race positions, 2 days.** Race-live already deletes positions and LiveTrack links 24 h after
  `poll_to`, but only for races whose config is still `active`. This is the backstop: location
  data never outlives two days, whatever happened to the race config.
- **Login codes and handoffs, 7 days after expiry.** One-time secrets; a week of history for support.

## What is not purged (on purpose)

- **Group chat (`run_meetup_messages`).** No chat retention was approved (see `cron/tick`:
  "No automatic chat purge"). `purgeExpiredChats` exists and stays unscheduled.
- **Activities, plans, feed items, attendance, PRs.** That is the club's history, not logs.
- **`onboarding_events`, `academy_candidate_events`.** Funnel analytics, small, owner-read.
- **`cron_runs`** (open PR #236): not on main yet. When it lands, add a rule (suggested 30 days).
- `cron_tick_locks` already cleans itself (2 days, in `cron/tick`).

## Changing a window

Edit `RETENTION_RULES`, then this table. The test pins both. A shorter window takes effect on the
next run. There is no undo, so run it dry first.

## After an account is deleted

A row keeps its numbers; the person comes out of it. `src/lib/account/leftovers.ts` blanks the copies of the
name, email and phone, found only by `athlete_id` (join requests also by the member's own address), never by a
phone or a name. A member who deletes in the app gets this at once.

Rows kept under a person's id in tables with no `athlete_id` (`src/lib/account/stored-ids.ts`: the pack welcome and
"joined your pack" keys, the birthday story's preparation, the reminders to connect a watch, "told of the week's plan",
what was opened or closed for them alone) are deleted, when a
member deletes the account, by the nightly job, and by every admin delete that removes the person's row. A welcome they sent to somebody else stays without
their id. `feature_enablement_audit` and `set_by` on other people's switches keep the id: that is the record of who changed what.
A failure here after an admin delete is only in that delete's log line or answer: nothing tries again by itself.

**`anonymise_athlete` run by hand knows only the athletes row.** The nightly job then finds the rest, but it only
counts (`[retention] deleted-member copies dry-run: accounts=… skipped=… rows=…`) until `DELETED_LEFTOVERS_PURGE` is exactly
`on` in Vercel. The same switch cleans up people deleted before this existed.

It acts only on **proof** that a row is a deleted person (`src/lib/account/deleted-proof.ts`): the `deleted+<id>`
address, status `removed`, the placeholder name, no Strava or Garmin token, and no login left. The address alone is
not proof: a Strava sign-in adopts the old row and leaves the address. Rows that fail any of it are counted as
`skipped` and never changed. (Since 22.12 a self-delete also clears the unique
Strava id, and the Strava callback frees it from an older deleted row when its owner signs in again:
`src/lib/account/release-strava.ts`. They come back as a new sign-up, waiting for approval.) So after running the function by hand, also remove the person from the club (soft
remove) and delete their login, or the job will keep skipping them. A deleted account cannot be restored: the
restore button and `PUT /api/athletes` refuse it.

The nightly job does not touch the answers of the characterization call either. For somebody who asked to be deleted:

```sql
DELETE FROM academy_characterizations WHERE candidate_id IN (SELECT id FROM academy_candidates WHERE athlete_id = '<id>');
```

A join request that never got an
`athlete_id` can be found only by the address, so run this just before the function:

```sql
UPDATE signup_requests s SET athlete_id = a.id FROM athletes a
 WHERE a.id = '<id>' AND s.athlete_id IS NULL AND lower(s.email) = lower(a.email);
```

| where the name, email or phone is | self-delete | `anonymise_athlete` by hand | full purge | `DELETE /api/admin/users`, `/api/athletes` | soft remove |
|---|---|---|---|---|---|
| `athletes` name, email, phone | blanked | blanked | row deleted | row deleted | kept (reversible) |
| `athletes.academy_intake`, `academy_candidates` (name, email, phone, form answers) | blanked | nightly | deleted | **card kept**, archived by `/api/athletes` | kept |
| `academy_characterizations` (injuries in free text, weekly km, best time, race) | deleted | **kept: delete it by hand** | deleted (cascade) | **kept with the card** | kept |
| `u21_registrations` (the under-21 form: health answers, a parent's name and phone), found by the address | deleted | **kept: delete it by hand** | deleted, before the person | deleted, before the login | kept |
| `youth_health`, `youth_guardian_consent`, `youth_messages` | deleted | **kept: delete them by hand** | deleted | deleted (cascade) | kept |
| `signup_requests` (email, name, phone, notify_email, `intake`: the answers) | blanked, a waiting one closed | nightly | deleted if it has the `athlete_id` | **kept** | kept |
| `feedback`, `store_orders.contact_phone` | blanked | nightly | deleted | deleted (cascade) | kept |
| `benchmark_results.athlete_name` | blanked | nightly | deleted | **kept** | kept |
| `athlete_claims` | deleted | nightly | deleted (cascade) | deleted (cascade) | kept |
| `athlete_merge_log.duplicate_name` | blanked | nightly | kept | kept | kept |
| `login_codes`, `login_handoffs` | deleted | expire, 7-day rule | same | same | same |
| Supabase login | deleted | **stays: delete it by hand** | deleted | deleted | kept |
| `email_log.recipients` | **kept up to 365 days, bounces and complaints for good** | same | deleted if it has the `athlete_id` | same as self-delete | kept |

`view_as_log` (migration 465: which admin viewed whose account, and when) holds ids and times only. The rows about a member go with their
`athletes` row (cascade); after a self-delete they point at the blanked row. The viewer's id stays when the viewer is deleted. An admin
with no `athletes` row leaves a log line and no row. No window yet.

An under-21 form carries an address and no id, and a parent may have used one address for their children. Every deletion compares
the whole address and erases only the forms that are surely this person's (`src/lib/account/youth-data.ts`): forms of one child, unless
the birth date on the account is another one; of several children, the same full name and birth date while the others differ in both;
and never when another account has the same address in other capitals. When it cannot be told, an admin delete stops with 409 and deletes
nothing, and a self-delete goes on, leaves the form and tells the staff (its id is in the log line). A form that arrives after the check
stays. "Reject and remove" of an academy applicant is `DELETE /api/athletes`, so it erases their form too, also one waiting for review.

A login another row still signs in with is never deleted (`src/lib/admin/logins.ts`).

A hard delete is refused before anything is touched (`src/lib/admin/delete-guard.ts`): 403 for an admin (only a super
user may, and `/api/admin/users` never deletes a primary-role admin) or for yourself; 409 with the reason when the
database would refuse (somebody whose attendance marks on others exist: `practice_presence.marked_by`), or when a
legacy coach row still owns athletes or run photos. Use the soft remove for them.

**Kept everywhere, on purpose or for lack of a decision:** `email_log` (owner decision); `athlete_merge_discarded`
and `migration_080_*` (whole old rows, kept so a merge can be undone); free text somebody else wrote that may
name the person (coach notes, `lead_touches.note`, `academy_candidate_events.note`, club posts, sent notifications,
`feedback.message`).
