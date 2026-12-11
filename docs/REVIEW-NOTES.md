# App Review notes (round 17, updated n0112 01.12)

Covers how an Apple reviewer signs in, what each demo account sees, how to reach each feature
(race-live background location included), the flags the demo accounts need, and what the owner
still has to decide. The privacy answers and the Review Notes text pasted into App Store Connect
are in **`docs/app-store-privacy.md` in native-private** (Ofergr15/MadregotConnect-native). That
file is not in this public repo. Keep the two in sync.

Seed: `scripts/seed-review-demo.mts` (`npm run seed:review-demo`). Logic and guard:
`src/lib/dev-seed/review-demo.ts`. Tests: `src/__tests__/seedReviewDemo.test.ts`.

## 0. Reviewer quick sheet (n0112, paste-ready English for App Store Connect → Review Notes)

> **Sign in:** on the sign-in screen choose *Sign in with email*, enter the demo address below and
> tap send, then type the 6-digit code given here. No email arrives; that is expected. Two demo
> accounts: a runner and a coach (staff view). Do not use Sign in with Apple: an Apple ID that is
> not linked to a club member is refused by design (this is a private running club).
>
> **Demo accounts:** `review-runner@<domain>` / `review-coach@<domain>`, code `<6 digits>` (§2-3).
>
> **Permissions, each asked only when the feature is opened:**
> - *Location, While Using:* the "run together" list shows group runs near you, and race-day
>   live sharing (below) starts from it.
> - *Location, Always (background):* **only** for race-day live sharing. The runner opens the
>   race tab → live card → turns on "share my location", accepts the in-app consent screen, and
>   iOS then asks. While sharing, the phone sends one point a minute to club members on the race
>   board, with a visible Stop button. It stops by itself at the finish distance, after 7 hours,
>   when the race board marks the runner finished, or on Stop (which deletes the stored position
>   at once). No location is collected at any other time.
> - *Photos:* choosing a profile picture or an image for a post/bug report goes through the system
>   photo picker; "save to Photos" on club albums asks for add-only access.
> - *Camera:* only when the member chooses "take a photo" for their profile picture.
> - *Notifications:* asked after an in-app screen that lists the three default alerts (tomorrow's
>   workout, a coach reply, a cancellation or change). Never at launch.
>
> **Account deletion (5.1.1(v)):** Profile tab → Settings (the sliders button at the top) → Account (חשבון) → **מחיקת החשבון**
> ("Delete account") → a screen listing what is deleted and what stays (anonymised) → type the
> confirmation → the account is deleted at once and the app signs out. Staff accounts are
> deleted through the club admin.
>
> **Race tab timing:** the race tab belongs to the Valencia marathon (6 Dec 2026) and is hidden
> after 8 Dec 2026. Please review the race-day sharing before then (see §4).

What makes each line above true, and what the owner has to switch on:

| claim | where | owner action |
|---|---|---|
| deletion is immediate | `POST /api/account/delete` (`lib/account/self-delete.ts`), native Settings → מחיקת החשבון | **turn on `native_account_delete`** (club scope, or at least both demo accounts). Off = the app shows the older "request to admin" flow, which Apple may reject (initiated in app but completed by a person) |
| update screen | `GET /api/config` → `minAppVersion` (`NATIVE_MIN_APP_VERSION`) + `updateUrl` (`NATIVE_UPDATE_URL`, https apps.apple.com / testflight.apple.com only) | optional; leave `NATIVE_MIN_APP_VERSION` unset during review so the reviewer's build is never blocked |
| purpose strings | native `ios/Madregot/InfoPlist.xcstrings` (he + en) | none |
| crash reporting | MetricKit, flag `native_metrickit` (off); proposal in native `ios/docs/crash-reporting-proposal.md` | if turned on, the privacy label gains "Diagnostics — Crash Data / Performance Data, linked" |

### Guideline 2.5.4 / 8 Dec risk in one line

Background location is declared for one feature that exists only inside the Valencia race window.
After **8 Dec 2026** the path is gone, so a review (or re-review of an update) after that date sees
`UIBackgroundModes: location` with nothing behind it. Either review before 8 Dec with `--race-window`
open, or ship the next build without the background mode until there is a date-independent race
entry (§4).

## 1. Which backend does the review build use? (owner decides first)

Everything below depends on this.

| Review build points at | Sign-in for the reviewer | Status |
|---|---|---|
| **DEV** (Supabase `rtcgklespcwvxashhamh`, a non-production Vercel deployment) | fixed 6-digit code, built in (§2) | works today once the env vars are set |
| **PRODUCTION** (`www.madregot.app`, Supabase `zrrklhonqtzycayjdbor`) | **none that a reviewer can complete** | **blocker. Owner decision, nothing implemented** |

Why production is blocked: sign-in is email + 6-digit code (`POST /api/auth/email-code`), plus
Strava, plus Apple (once `apple_signin` is on, but an Apple ID that isn't linked to a member gets
`not-linked`, docs/apple-sign-in.md). The fixed-code path (`src/lib/auth/dev-login.ts`) returns
null when `VERCEL_ENV=production` **or** when the database isn't the dev ref. That is deliberate.
No production bypass was added in this PR, and none should be added without an explicit decision.
Options for the owner:

1. **Submit a build that points at dev.** This only works if the server URL is a build setting and
   the build you submit is the one you ship. Usually it isn't, so this mostly suits TestFlight
   external review.
2. **A real inbox on production.** Create the two demo members on production by hand (this seed
   refuses production), on a domain the owner controls (`DEMO_EMAIL_DOMAIN`). During the review
   window, someone watches that inbox and gives Apple the code. Codes expire after 10 minutes,
   which makes this impractical without a person on call.
3. **A production reviewer path**, for example a fixed code for one allow-listed address,
   time-boxed and audited. This is a security decision (it is a standing password for a real
   production account), so it is not implemented here. If chosen, it needs its own PR and review,
   plus a production-only kill switch.

## 2. How the reviewer signs in (dev backend)

### One-time setup (owner, on the dev deployment's Vercel env)

- `NEXT_PUBLIC_SUPABASE_URL` = `https://rtcgklespcwvxashhamh.supabase.co` (the dev project). The
  code is only fixed when the ref matches.
- `VERCEL_ENV` must not be `production` (a preview deployment, or the dev branch).
- `DEV_FIXED_LOGIN_CODE` = six digits of your choice. Put it in the App Store Connect Review Notes
  only.
- `DEV_FIXED_LOGIN_EMAILS` = `review-runner@<domain>,review-coach@<domain>`. The script prints
  these exact addresses.
- `MC_DEV_API_ALLOWLIST=1`, otherwise every `/api` route on the dev surface returns 404.
  `POST /api/auth/email-code` is already on the allowlist.
- `ENCRYPTION_KEY` set (the code is hashed with it, and a missing key returns `not-configured`), plus
  the usual `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` of the dev project.
- Migrations on dev: `132` (login_codes), `201` (is_test_account), `154` (club updates), `161`
  (pinned posts), `196` and `380` (race live), `191` (feature_enablements), `190` (meetup invites).
  If one is missing, the seed's upsert for that table fails and names it.
- Club updates are switched on by an `app_settings` row (`club_updates`, `enabled: true`). The seed
  does not write that shared row. Turn it on in Settings, or the update stream reads empty.

### Seed the accounts (owner, from a checkout, dev key only)

```bash
# dry run: prints the two addresses and row counts, writes nothing, no network
SEED_SUPABASE_URL=https://rtcgklespcwvxashhamh.supabase.co DEMO_EMAIL_DOMAIN=<domain> \
  npm run seed:review-demo

# write (idempotent; re-run the day before the review so "this week" and the runs are current)
SEED_SUPABASE_URL=https://rtcgklespcwvxashhamh.supabase.co SEED_SUPABASE_SERVICE_KEY=<DEV service key> \
  DEMO_EMAIL_DOMAIN=<domain> npm run seed:review-demo -- --apply --anchor <review day>

# open the race window for the review day (required for background location, §4)
  ... -- --apply --race-window 2026-12-03T06:00:00Z,2026-12-04T06:00:00Z

# remove everything it created
  ... -- --reset --apply
```

Guard: it refuses anything but the dev ref or localhost, refuses the two production refs always,
ignores `SEED_DEV_ALLOW_REF` (unlike seed-dev), and never reads `.env.local`. Without `--apply` it
doesn't even create a client.

### Steps for the reviewer (paste into Review Notes, adapted)

1. Open the app. On the sign-in screen, choose sign-in by email.
2. Enter `review-runner@<domain>` (or `review-coach@<domain>` for the staff view) and tap send.
3. Enter the 6-digit code from the Review Notes. No email arrives, and that is expected.
4. You're in. To switch accounts: Profile → sign out, then repeat with the other address.
5. Account deletion: Profile → Settings → חשבון → מחיקת החשבון (see §0). **Don't let the reviewer delete the
   only seeded runner right before a re-review** — after a deletion, re-run the seed with `--apply`
   (it upserts the demo rows by their fixed ids, so name, address and `status: 'active'` come back;
   the next sign-in recreates the auth user).

Limits the reviewer may run into: at most **3 code requests per 15 minutes** per address (429
"too many"), 5 wrong tries burn a code, and a code expires after 10 minutes. Each new "send"
request issues the same fixed code again.

## 3. Which account sees what

Both accounts are `approved`, `active`, `is_test_account = true` (their own content is visible to
themselves and to staff, never to other members), and joined before the setup gate (no first-run
checklist). Names are invented: **Demo Runner** and **Demo Coach**.

| | Runner (`review-runner@`) | Coach (`review-coach@`, role `coach` = staff) |
|---|---|---|
| Group | `Demo Group` | none (staff) |
| Week (השבוע) | own pushed plan, this week and next: Sun quality (tempo 3 × 2 km with warm-up/cool-down), Mon/Wed/Sat easy, Fri long run | the club's week + staff tools (management tab) |
| Meetup | invited to Friday's long-run meetup (06:30, linked to the plan day) | hosts that meetup |
| Runs / feed | 5 runs in the 8 days before the anchor; the tempo has Garmin laps WARMUP → 3 × INTERVAL/RECOVERY → COOLDOWN (run detail → laps, plan vs execution) | sees the runner's runs (staff) |
| Club update | one pinned update in the Valencia topic | the author; may edit/pin (needs writer rights or admin, see §5) |
| Pinned post | club post pinned at the top of the feed for 60 days | same, plus unpin (`native_staff_pin`) |
| Notifications | one inbox row ("האימון של השבוע עלה") | one inbox row |
| Valencia / race live | entered in the race (bib 4242, goal 3:30), can share phone location while the window is open | sees the board, the map, and staff manual entry |

The coach is a club coach (`coach`), not `admin`. Admin-only screens (users, role matrix, finance)
stay closed. That's intended: Apple doesn't need them, and an admin reviewer account would be a
wider credential than necessary.

## 4. What to tap for each feature

Native paths come from the server docs (docs/race-live.md, docs/contracts/valencia.md). The
native source is in native-private and was not checked from here, so confirm the labels on the
review build.

- **Feed:** the first tab. The pinned club post is above the list, and the runner's runs are cards.
  Tap the tempo card for run detail and laps.
- **Week plan:** השבוע. Today's session, the quality day, the easy days, and the meetup chip on Friday.
- **Meetup:** השבוע → Friday → the meetup row, or the feed's "ריצות משותפות" strip.
- **Club updates:** ולנסיה → updates (event topic), or the club updates stream.
- **Notifications:** the bell → inbox.
- **Race live + background location (runner):** ולנסיה → the live card → the opt-in sheet for
  sharing location from the phone → accept the consent copy → iOS asks for location (While Using,
  then Always) → the board shows the runner on the map. Sharing stops at the finish distance,
  after 7 h, or when the runner taps stop. Server conditions, all of which the seed satisfies when
  run with `--race-window`: `race_live` and `race_live_phone` on for the caller, the race window
  open (`race_live_config.active` with now between `poll_from` and `poll_to`), and a `race_entries`
  row that isn't opted out (docs/race-live.md, "Phone location").
- **Race live (coach):** ולנסיה → live card → board → tap a runner → הזנת זמן (צוות).

### Timing risk (December 8): the Valencia tab goes away

The native Valencia tab is tied to the real race (6 Dec 2026) and **disappears after
2026-12-08**. The runbook also turns `race_live` / `race_live_phone` off club-wide that day. If
review happens after 8 Dec, **the only screen that requests background location is unreachable**,
and Apple will see a background-location entitlement with no feature behind it (Guideline 2.5.4 /
5.1.1). Options:

- Get the build reviewed **before 8 Dec**, with `--race-window` covering the review days. Positions
  are purged 24 h after `poll_to`, and the seed caps the window at 3 days, so re-run it if review
  slips.
- Or, in the next native build, keep a reviewer-reachable entry to race live that doesn't depend on
  the date (for example a generic "race" event card), or drop the background-location mode from
  that build until the next race.

Per-athlete enablements are "most specific wins", so the demo accounts keep `race_live*` even
after the club-wide switch is turned off. The date gate in the native tab is what removes the path.

## 5. Flags the demo accounts need

The seed writes per-athlete `feature_enablements` rows (`set_by = review-demo-seed`) for both
accounts:

`race_live`, `race_live_phone`, `valencia_v3`, `events`, `run_together`, `native_club_updates`,
`native_surveys`, `notif_prefs`, plus `native_staff_pin` for the coach.

Add others with `--flags a,b,c` (checked against `FEATURES`). **The review should see what members
see on production**, so before the review run the read-only query in docs/flags-audit.md on
production and pass every key that is `club_on` there with `--flags`. Club-scope switches that
aren't per-athlete:

- `apple_signin` (public, club scope). If it's on, Apple will try Sign in with Apple. An unlinked
  Apple ID gets `not-linked`, so the Review Notes must say "use the email code".
- `app_settings.club_updates`: `enabled: true`. To let the coach post, add the coach's id to
  `writerIds` or make it `admin`, which is not recommended.

## 6. Owner TODOs

- [ ] Decide §1: dev-pointed review build, or a production path (and which one).
- [ ] Pick `DEMO_EMAIL_DOMAIN` (default `example.test`, undeliverable, which is fine for dev).
- [ ] Set the dev deployment env (§2): `DEV_FIXED_LOGIN_CODE`, `DEV_FIXED_LOGIN_EMAILS`,
      `MC_DEV_API_ALLOWLIST=1`, dev Supabase URL and keys, `ENCRYPTION_KEY`.
- [ ] Run the seed with `--apply --anchor <review day> --race-window …` the day before submitting.
- [ ] Add the production `club_on` flags with `--flags`.
- [ ] Turn on `app_settings.club_updates` on dev.
- [ ] Put the two addresses and the code in App Store Connect → App Review Information, and update
      Review Notes in native-private `docs/app-store-privacy.md` (sign-in steps, the race-live path,
      why background location is requested).
- [ ] Watch the 8 Dec date (§4).
- [ ] Turn on `native_account_delete` for the review (§0). Without it the app only files a deletion request.
- [ ] Leave `NATIVE_MIN_APP_VERSION` unset (or at/below the review build) while the review is open; set `NATIVE_UPDATE_URL` to the TestFlight or App Store link once it exists.
- [ ] After approval: `--reset --apply`, then remove the two addresses from `DEV_FIXED_LOGIN_EMAILS`.
      The Supabase auth users that sign-in created for the two addresses are not removed by the
      reset. Delete them in Authentication → Users if wanted.

## What the seed never does

It never writes `push_subscriptions`, never writes a `scheduled` notification (the rows are `sent`,
and the cron only claims `scheduled`), stamps the meetup `soon_notified_at` and the club update
`notified_at`, and writes race-live config with `push_enabled: false`. It never touches the shared
dev coach row (insert-only), never changes another event's race-live config unless `--race-window`
is passed, and never deletes anything outside its fixed ids and the two demo athletes.
