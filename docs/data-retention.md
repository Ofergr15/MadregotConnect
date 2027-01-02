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
| `sign_in_sessions` | `created_at` | 90 days | not an approved phone still in use | those phones; and everything, until `SIGN_IN_RECORDS_PURGE` is `on` too |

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
- **Recorded sign-ins, 90 days: a proposal, OFF until the owner decides.** Which way and when somebody signed in, and on what
  kind of device; no address, only a keyed hash of it. It has its own switch: it deletes only when `RETENTION_PURGE` **and**
  `SIGN_IN_RECORDS_PURGE` are exactly `on` in Vercel, and until then it only counts (`sign_in_sessions=…(counted)`). The table
  is empty while the flag `signin_ledger` is off. Its requests for approval (`sign_in_phone_requests`) go with the row, so those of an approved phone still in use stay as long as it does; no job deletes them. Decide again before anything asks these rows whether a session is known.

## The new sign-up's private answers

`src/lib/join-flow/erase.ts`, numbers in `JOIN_RETENTION` (`policy.ts`). It runs with the nightly pass and **always writes**:
these answers exist only since the flag `native_join_flow`, and this is the promise they were given under. The numbers are
a proposal until the owner decides. `src/__tests__/joinFlow.test.ts` pins it.

- The birth date and the parent's phone leave a declined request 30 days after the "no", and a request nobody answered 90
  days after it was sent. The request itself stays, as before.
- A member who deletes their account takes them along at once (the table below); after a deletion by staff they leave at the next nightly pass.
- After an approval they stay with the request until then: **how long is an open owner decision.** They are never copied to `athletes`.
- Rows of `onboarding_events` that only count (`join_code_*`; `u21_contact_asked`, one for each send of the U21 contact form; keyed hashes) are deleted after 2 days.
- `member_password_tries` (after migration 467) holds keyed hashes of an address and a network and a time; rows older than two days go
  with the next password typed.
- A code that proves a new address of a member (`/api/me/email`) is in `login_codes` with the member's id and a keyed hash of the
  address, and in `email_log` without either. The address itself is kept only once it is proven.
  When it is saved, one row of `onboarding_events` (`email_added`) keeps who and when, without the address. The codes go with
  the account when it is deleted.
- A code mailed to an address the club does not know is in `email_log` without the address. `login_codes` keeps such an
  address until 7 days after the code expires (the rule above, once `RETENTION_PURGE` is on).

## The pack's evening map

`src/lib/evening-map/store.ts` (switch `native_pack_evening_map`, migration 469). It runs with the nightly pass and **always deletes**: the
rows are worked out from runs that stay where they are, and this is the promise they are kept under. `src/__tests__/eveningMap.test.ts` pins it.

- `evening_map_lines`: what is left of a run after its hidden areas were cut out. Deleted the night after its map closes (16:00 the next day), so within two days.
- `evening_map_people`: that somebody was on an evening's map, with no place in it. It stays when they delete a run, so that they cannot enter a second map that evening; deleted the same night as the lines. Someone who leaves the club keeps it until that night too; a full purge of the account deletes it at once.
- `evening_map_squares`: 90 days after the last evening it was used.
- At once: a run marked "only me" (its line), a member who leaves or deletes the account (both), a deleted run or athletes row (CASCADE).

## What is not purged (on purpose)

- **Group chat (`run_meetup_messages`).** No chat retention was approved (see `cron/tick`:
  "No automatic chat purge"). `purgeExpiredChats` exists and stays unscheduled.
- **Activities, plans, feed items, attendance, PRs.** That is the club's history, not logs.
- **`onboarding_events`, `academy_candidate_events`.** Funnel analytics, small, owner-read. (All but the rows that only count, above.)
  One row per try to connect Garmin (`garmin_connected`, `garmin_connect_failed`) is here too: the member, a reason code and the door.
  It goes with the account.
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

Nor what they signed about their health (after migration 466). First the files, in Storage: the folder `<id>` in the private bucket
`health-declarations`. Then the rows: `DELETE FROM health_declarations WHERE athlete_id = '<id>';`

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
| `u21_contact_requests` (after its draft is run: name, phone, birth date and, under 18, a parent's phone; it holds no address and no account; somebody staff moved there from a club or academy form keeps that form, marked as moved) | **kept** | **kept** | **kept** | **kept** | kept: only an admin erases one, `DELETE /api/u21/contact/requests/{id}` |
| `youth_health`, `youth_guardian_consent`, `youth_messages` | deleted | **kept: delete them by hand** | deleted | deleted (cascade) | kept |
| `apple_sub` (Sign in with Apple) on `athletes` and `signup_requests` | blanked, so the person can join again (not when staff had removed them before). Apple is not told | **kept** | deleted with the row | same, a request's **kept** | kept: a removed member stays "account closed" |
| face template at Amazon, selfie (`reference-faces`), crops (`face-crops`) | with `self_delete_everything` on: deleted, before their rows; otherwise **kept** and only the rows go | **kept** | **kept** | **kept** | kept |
| chat messages, and the name and picture at Stream | with `self_delete_everything` on **and** `SELF_DELETE_CHATS=on`: the words become "הודעה נמחקה" and the person leaves every chat, and their chat tokens stop; otherwise **kept** | **kept** | **kept** | **kept** | kept |
| the person at PostHog (profile, events, session recordings) | with `self_delete_everything` on **and** `POSTHOG_ERASE_API_KEY` set (a personal API key with `person:write`): PostHog is asked to delete them, and does it in the background (events can take days); a request that fails is only logged and is not repeated. Otherwise **kept** | **kept** | **kept** | **kept** | kept |
| `athlete_activities.laps` (Garmin's rows hold a place), `athlete_wellness` (sleep, resting heart rate) | blanked; deleted | **kept** | deleted with the row | deleted (cascade) | kept |
| `pack_leaders` | with `self_delete_everything` on: their own rows deleted; otherwise **kept** | **kept** | deleted (cascade) | deleted (cascade) | kept |
| `signup_requests` (email, name, phone, notify_email, `intake`: the answers) | blanked, a waiting one closed | nightly | deleted if it has the `athlete_id` | **kept** | kept |
| a sign-up that staff joined with another one of the same person (`signup_twins`, after its draft is run): the form that was set aside, and the unapproved account the academy's form opened for it | **kept: delete it by hand**, found in `signup_twins` by the form that stayed | **kept** | **kept** | **kept** | kept |
| a second account that staff joined into this one (`account_joins`, after its draft is run): it sleeps with their name and address on it | **deleted with its login** (last step; not done = the request stays open) | **kept: delete it by hand** | **deleted first, with its login** | **kept: delete it by hand before this one**, it can't be found afterwards | kept |
| `feedback`, `store_orders.contact_phone` | blanked | nightly | deleted | deleted (cascade) | kept |
| `benchmark_results.athlete_name` | blanked | nightly | deleted | **kept** | kept |
| `athlete_claims` | deleted | nightly | deleted (cascade) | deleted (cascade) | kept |
| `athlete_merge_log.duplicate_name` | blanked | nightly | kept | kept | kept |
| `sign_in_sessions` (times, a kind of device, a hash of the address) | deleted | nightly | deleted | deleted (cascade; with no member row, by the hash) | kept |
| `member_passwords` (after migration 467: a scrambled password) | deleted | nightly | deleted | deleted (trigger; a merge too: the account that stays keeps its own) | kept |
| `member_password_links` (after its draft is run: who sent a link for a password, when, used or not; keyed hashes) | deleted | nightly | deleted | deleted (trigger; a merge too) | kept |
| `login_codes`, `login_handoffs` | deleted | expire, 7-day rule | same | same | same |
| Supabase login | deleted | **stays: delete it by hand** | deleted | deleted | kept |
| `email_log.recipients` | **kept up to 365 days, bounces and complaints for good** | same | deleted if it has the `athlete_id` | same as self-delete | kept |

A self-delete that was cut off after the login went (the server stopped, a step failed) leaves its request open with the server's own
reason. With `deletion_finish` on (off today) a super user finishes it: `GET`, then `POST /api/admin/people/finish-deletion`
(`src/lib/account/deletion-finish.ts`), one account at a time, first the numbers of what is left. Phones are taken off right after the
row is anonymised, not before: until then the account is alive, and the app would not register again by itself. Somebody who stopped
at the face step and tries again with `self_delete_everything` off keeps everything, and the request stays open.
The request is open with that switch on or off, from right after the row is anonymised until every step has ended well. When the login
went and `anonymise_athlete` failed, a request is open too, but it is not finished there, because the row still has its name: the
person signs in again and asks again, or an admin does the full delete on the people screen. Not `anonymise_athlete` by hand: it closes
the request and leaves the rest.

With `self_delete_everything` on (off today), a self-delete also takes the rest, before the login goes (`src/lib/account/self-erase/`).
A step that fails, or 30 seconds that are over, stops the deletion with the login alive, and asking again carries on.
Chats (`run_meetup_messages`, `ai_coach_messages`, `member_messages`, the words on `workout_shares`) are not in this list: they go only with `SELF_DELETE_CHATS=on`, see above.

| what | after a self-delete with the switch on |
|---|---|
| where a run was: the points, its start and end, the place, its title, the GPX file (`run-gpx`, `run-chat`), `race_positions`, the live link | erased; the numbers of the run stay, with no name |
| pain reports, workout feedback and trainee reports with their conversations, wellness, coach notes, goals, planned races, answers to surveys, events and the season | deleted |
| the goal on the academy card and why it was archived, the note after each call, why a coach decided something or moved them, the note on a test (`academy_tests.notes`), why their coach changed (`academy_coach_history.reason`), the watch note on attendance, the note on a report they sent, why they asked to be deleted, the names and tokens of their phones | blanked |
| why a test does not count (`academy_tests.excluded_reason`) | becomes "חשבון שנמחק". Not empty: an empty reason means that the test counts |
| free text on rows that stay: `feedback` (and its picture, and the staff's notes on it; the line about the deletion request itself stays, without the name), store orders, group changes, test requests, stories, their posts | blanked |
| messages: the ones they got; the ones others got of them or about them | text blanked; name replaced, text blanked. One that waits to be sent is cancelled, also a pain notice held for a coach's morning; one to a whole group loses only the name, where it stands as whole words |
| `email_log` rows tied to them by id, `push_deliveries.title`, `race_results.runner_name` | blanked. A mail known only by its address keeps the rule above |
| `app_settings`: `content_drafts`, `content_drafts_returned`, `access_log`, `week_log` | the name next to their id becomes "חשבון שנמחק"; the entry stays. A list that is not readable stays as it is, and the log says so |
| `app_settings`: `chats_closed:<person>` (the ids of the chats they were taken out of when they were removed, so that a return puts them back) and `report_said:<person>:…` (what they wrote in a chat, kept with a report of it) | deleted. The second goes also when the report itself is gone |
| photos they uploaded to the gallery, the boards of their run chats, their tags on club photos | deleted |

Stays also then: personal plans, tests and race results as numbers, run meetups they hosted, what they wrote in somebody else's
conversation, club posts about them, and a name inside free text that somebody else wrote.

Free text about them that also stays, **not decided yet**: the coach's summary of a test (`academy_test_analyses.summary`, `sent_summary`; a sent one
cannot be empty), the notes on payments (`academy_billing.note`, `academy_payments.note`), the note on a personal record
(`athlete_pr_overrides.note`), `benchmark_results.notes`, why a join request was declined (`signup_requests.decision_note`, `join_request_audit.reason`),
and the note on a report about a post of theirs (`content_reports.note`, `moderation_actions.note`).

`view_as_log` (migration 465: which admin viewed whose account, and when) holds ids and times only. The rows about a member go with their
`athletes` row (cascade); after a self-delete they point at the blanked row. The viewer's id stays when the viewer is deleted. An admin
with no `athletes` row leaves a log line and no row. No window yet.

An under-21 form carries an address and no id, and a parent may have used one address for their children. Every deletion compares
the whole address and erases only the forms that are surely this person's (`src/lib/account/youth-data.ts`): forms of one child, unless
the birth date on the account is another one, or it is the same one but the first name on the form is not in the name on the account (a name in other letters counts as not known); of several children, the same full name and birth date while the others differ in both;
and never when another account has the same address in other capitals. When it cannot be told, an admin delete stops with 409 and deletes
nothing, and a self-delete goes on, leaves the form and tells the staff (its id is in the log line). A form that arrives after the check
stays. While `self_delete_proven_address` is on (off by default), a self-delete looks for a form only at an address of theirs that was
proven by a mailed code (`src/lib/account/proven-address.ts`); with none, or when that is not known, it looks for no form and tells
nobody about one. "Reject and remove" of an academy applicant is `DELETE /api/athletes`, so it erases their form too, also one waiting for review.

A login another row still signs in with is never deleted (`src/lib/admin/logins.ts`).

A hard delete is refused before anything is touched (`src/lib/admin/delete-guard.ts`): 403 for an admin (only a super
user may, and `/api/admin/users` never deletes a primary-role admin) or for yourself; 409 with the reason when the
database would refuse (somebody whose attendance marks on others exist: `practice_presence.marked_by`), or when a
legacy coach row still owns athletes or run photos. Use the soft remove for them.

**Kept everywhere, on purpose or for lack of a decision:** `email_log` (owner decision); `athlete_merge_discarded`
and `migration_080_*` (whole old rows, kept so a merge can be undone); free text somebody else wrote that may
name the person (coach notes, `lead_touches.note`, `academy_candidate_events.note`, club posts, sent notifications,
`feedback.message`).
