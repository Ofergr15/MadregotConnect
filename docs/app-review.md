# App Review pack (iOS, round 17)

One place for everything App Store Connect asks for: the demo account, the Review Notes text, the
App Privacy answers, the permission strings, the account deletion path and the background-location
risk. Docs only. Nothing here changes code, and nothing here has been run against production.

Sources, read on 2026-12-01:

- server: this repo, `origin/main` at `644f41b95`, plus open PR #454 (`claude/n0112-app-review`:
  self-service deletion, `updateUrl`, reviewer quick sheet in `docs/REVIEW-NOTES.md`);
- native: native-private (`Ofergr15/MadregotConnect-native`), branch `n0112-app-review`
  (`21b5cf64`, on top of `n0112-base`). Files: `ios/Madregot/PrivacyInfo.xcprivacy`,
  `ios/Config/Info.plist`, `ios/Madregot/InfoPlist.xcstrings`, `ios/Config/Base.xcconfig`,
  `ios/Config/*.entitlements`, `ios/docs/crash-reporting-proposal.md`,
  `review-2026-11-20/appstore/privacy-label.md`, `review-2026-11-20/appstore/review-risks.md`.

Anything not checked is marked **TODO**.

Path corrections to other docs:

- `docs/REVIEW-NOTES.md` points to `docs/app-store-privacy.md` in native-private. Neither branch
  has that file. The privacy answers live in `review-2026-11-20/appstore/privacy-label.md`. The
  task brief's `ios/docs/app-store-privacy.md` doesn't exist either.
- The diagnostics flag is `native_metrickit` (`src/lib/features/flags.ts:246`, default off).
  There is no `native_crash_reports` flag on the server or in native.

---

## 1. Sign-in: the blocker

### 1.1 Facts

- The Release build is wired to production. `ios/Config/Base.xcconfig:33` sets
  `MADREGOT_API_BASE_URL[config=Release] = https://www.madregot.app`. **The build Apple reviews
  talks to production.** The option "submit a build that points at dev" (REVIEW-NOTES §1 option 1)
  would need a separate build configuration, and then Apple would be reviewing a different binary
  from the one we ship. That rules it out for App Store review. It only works for TestFlight
  external testing, and even there only with a dev-pointed archive.
- Production sign-in has three doors:
  - email plus a 6-digit code (`POST /api/auth/email-code`; 10-minute expiry, 3 requests per
    15 minutes, 5 wrong tries);
  - Strava;
  - Apple. On the server this is behind `apple_signin`, and an unlinked Apple ID is refused with
    `not-linked`. The native build has **no Sign in with Apple** at all: there is no
    `com.apple.developer.applesignin` entitlement and no `ASAuthorizationAppleIDProvider`
    (checked on `n0112-app-review`). The reviewer sheet in #454 says "do not use Sign in with
    Apple". That sentence is harmless but refers to a button the build doesn't show.
- The fixed review code (`src/lib/auth/dev-login.ts`, PR #451) returns null when
  `VERCEL_ENV=production` **or** when the Supabase ref isn't the dev project. It cannot be used on
  production, and this pack does not change that.
- `scripts/seed-review-demo.mts` / `src/lib/dev-seed/review-demo.ts` refuse both production refs.
  **Leave that guard alone.** Production demo data is created by hand (§2).

### 1.2 Options for the reviewer to sign in on production (owner decides)

| # | Option | What it costs | Risk |
|---|---|---|---|
| A | **A real inbox plus a person on call.** The demo address is on a domain the owner controls. During the review window someone reads the code and gives it to Apple through App Store Connect → Resolution Center. | A person on call. The code expires in 10 minutes, and Apple reviews at unpredictable hours (often US time). | Most likely outcome is a 2.1 rejection: "unable to sign in". Usable only as a stopgap. |
| B | **A production reviewer path**: a fixed code for **one** allow-listed address. It needs a time box (`valid_until`), an audit line on every use, a production-only kill switch, and it must refuse any address that isn't `is_test_account = true`. | Its own server PR plus a security review. It is a standing password for a production account. | Low for review. The exposure is that account's data, which is synthetic only if §2 holds. **Not implemented.** Needs an explicit owner decision. |
| C | **A demo mode in the binary** (guideline 2.1 allows a "fully featured demo mode" with Apple's agreement). | The `DEMO` compilation condition is Debug-only by design (b22, `Base.xcconfig:46-50`, `Core/ReleaseGuards.swift`). Shipping it reverses that decision. | 2.1 / 2.3 if the demo hides real features. Not recommended. |

**Recommendation:** B, built as its own PR, if the owner accepts a time-boxed production
credential. Otherwise A for the first submission, with the on-call window written in the notes.
**TODO (owner):** pick A, B or C.

---

## 2. Production demo account: manual, owner-run

The dev seed refuses production on purpose, so this is a hand procedure. The owner runs it in the
production Supabase dashboard (SQL editor / Table editor). Use `src/lib/dev-seed/review-demo.ts`
as the template for row shapes, but **do not run it against production and do not loosen its
guard.**

### 2.1 Preconditions: check before creating anything

1. **Migration 201 (`athletes.is_test_account`) is applied on production.**
   `src/lib/athletes/test-accounts.ts` **fails open**: if the column is missing, every reader
   returns an empty set and the demo account is visible to everyone. The migration file still says
   "NOT APPLIED — paste manually when approved". **TODO (owner): verify** with a REST read
   (`athletes?select=is_test_account&limit=1` must not return 42703 / PGRST204).
2. **Migration 193 (`account_deletion_requests` + `anonymise_athlete`) is applied on production.**
   The deletion route returns 503 without it (#454). **TODO (owner): verify.**
3. #454 merged and deployed. `native_account_delete` must be on for the demo account at least
   (§6).

### 2.2 What to create

**Only a runner. No demo coach on production.** A staff account sees every real member: runs,
names, pain reports, the management tab. Handing it to Apple would expose real member data. The
staff view can be shown with screenshots or a screen recording in the notes if needed. The dev
seed's coach account is for dev only.

| Row | Value |
|---|---|
| `groups` | A new group, **"Demo Group (App Review)"**, with no real members. The demo runner is its only member. |
| `athletes` | Name **"Demo Runner (App Review)"**. Email on the owner's domain (e.g. `review-runner@<owner domain>`, the inbox for option A). `status = 'active'`, approved, `is_test_account = true`, joined before the setup gate (copy how the dev seed sets these fields), group = the demo group. No phone, no avatar, no Strava/Garmin connection. |
| `feature_enablements` | Per-athlete rows, `set_by = 'app-review-manual'`, for the same keys the dev seed writes for the runner: `valencia_v3`, `events`, `run_together`, `native_club_updates`, `native_surveys`, `notif_prefs`, plus **`native_account_delete`**. Plus every key that is `club_on` on production (query in `docs/flags-audit.md`), so the reviewer sees what members see. `race_live*`: see §2.3. |
| `weekly_plans` | The demo runner's own plan for this week and next, copied in shape from the dev seed (tempo 3 × 2 km, easy days, long run Friday). |
| `athlete_activities` | 3–5 **synthetic** runs in the last 8 days. Invented numbers, **no `gps_points` copied from a real member** (a GPS trace reveals a home), and no `source_id` that is a real Garmin/Strava id. The tempo run with laps (WARMUP → 3 × INTERVAL/RECOVERY → COOLDOWN) shows run detail and plan-vs-execution. |
| `scheduled_notifications` | At most one row **addressed to the demo runner only**, status `sent` (the cron only claims `scheduled`, so it never fans out). |

### 2.3 What must never be visible to real members

`is_test_account` hides the account in the feed, leaderboards and standings, search, the athlete
directory/discover, athlete stats/runs/records/connections, club today and champions (the routes
that import `lib/athletes/test-accounts.ts`). It does **not** cover these areas, which have no
test-account filter on `origin/main`:

| Area (route dir) | Rule on production |
|---|---|
| `race-live` (board, positions) | **Never** put the demo runner in `race_entries` of a real event. Never open or move a real event's `race_live_config` window for the review. The native race tab binds to the event in `/api/events` named Valencia/marathon closest to 6 Dec (`RaceLive.swift:163`), which on production is the club's real Valencia event. A demo position there would appear on the real board for every member watching the map. |
| `runs/meetups` | Create no meetup and no invite. Meetups are club-visible. |
| `club-updates`, pinned feed posts | Create none. Club-wide. |
| `events` | Create no demo event. The events list is club-wide. `events.status = 'draft'` exists, but whether every reader honours it is **TODO (unverified)**. |
| `group-chat`, `chat` | Only inside the demo group. Never add the demo runner to a real group. |
| `photos` / albums | Upload nothing. |
| `notifications` (broadcast) | Never send a broadcast while the demo account exists without checking it targets real members only. Direct rows only, as above. |

So on production the race-live / background-location path **cannot be shown live** without
exposure. Show it with a screen recording made on the dev backend (§3, "Race tab"). Apple accepts a
demo video link in App Review Information.

### 2.4 Removal after review

1. If the reviewer deleted the account from the app (§6), `anonymise_athlete` and `softRemove`
   already ran and the auth user is gone. Continue at step 3.
2. Otherwise, sign in as the demo runner and delete it from the app, which also tests the path.
   An alternative is the admin purge (`lib/admin/purge-athlete.ts`).
3. Delete the leftovers by id: the demo runner's `athlete_activities`, `weekly_plans`,
   `feature_enablements` (`set_by = 'app-review-manual'`), `scheduled_notifications`,
   `login_codes`, any `athlete_devices` / `device_tokens`, the `athletes` row itself if you want
   a hard delete (anonymised rows stay otherwise), and the demo group.
4. Supabase → Authentication → Users: remove the demo address if it's still there.
5. If option B was built: turn the kill switch off and remove the address from the allow-list.

---

## 3. Review Notes (English, paste-ready)

Built from `docs/REVIEW-NOTES.md` on main and the §0 sheet in #454, then corrected for production.
The changes: runner only, no Sign in with Apple button, and the race tab shown by video. Fill in
the `<…>` fields.

```
Madregot is the private app of a single running club (Madregot, Israel). Only members approved by
the club's staff can sign in; there is no public sign-up inside the app.

SIGN IN
On the sign-in screen choose "Sign in with email", enter the demo address below, tap send, and
type the 6-digit code <how the code is provided: "given here" (option B) / "we will send it via
Resolution Center within N minutes, on call <hours, timezone>" (option A)>.
Demo account: <review-runner@domain>. It is a test account with invented data in its own group;
it is not visible to real club members.

WHAT TO LOOK AT
- Feed (first tab): the demo runner's runs; tap the tempo run for laps and plan vs execution.
- Week (השבוע): this week's training plan written by the coach.
- Profile: personal records, settings, data sources.
The app's interface is in Hebrew (right-to-left).

PERMISSIONS (each is asked only when the feature is used, never at launch)
- Location, While Using: the "run together" list sorts group runs by distance from you. The
  location is used for sorting only and is not stored. Race-day live sharing (below) also starts
  from this permission.
- Location, Always (background): ONLY for race-day live sharing. The runner opens the race tab →
  live card → turns on "share my location", accepts an in-app consent screen, and only then iOS
  asks. While sharing, the phone sends about one point a minute to club members on the race
  board, with a visible Stop button. It stops by itself at the finish distance, after 7 hours, or
  on Stop (which deletes the stored position at once). The server keeps only the latest point (no
  trail) and deletes it 24 hours after the race window closes. No location is collected at any
  other time.
  The race tab belongs to the Valencia Marathon (6 Dec 2026) and is only shown in the race window,
  so it may not be reachable on the review date. A screen recording of the full flow is here:
  <video link>.
- Photos: picking a profile picture, a photo for a post, or a screenshot for a bug report uses the
  system picker; only the chosen photo is sent. "Save" on club album photos asks for add-only
  access.
- Camera: only when the member chooses to take a profile picture<, or a coach photographs a
  training-plan page>.
- Notifications: asked after an in-app screen that explains the alerts (tomorrow's workout, a
  coach reply, a change or cancellation).

ACCOUNT DELETION (5.1.1(v))
Profile tab → Settings (the sliders button at the top) → Account (חשבון) → "מחיקת החשבון"
(Delete account) → a screen lists what is deleted and what stays without a name → confirm → the
account is deleted immediately and the app signs out. Feel free to delete the demo account.

THIRD-PARTY CONNECTIONS
Garmin and Strava are optional data sources for the member's own workouts. Strava uses OAuth.
Garmin has no public partner API for us, so the member's Garmin credentials are used only to sync
their own workouts and are stored encrypted on our server; the member can disconnect at any time.

USER CONTENT
Members are approved by club staff. Posts, comments and photos can be reported and members can be
blocked from the feed, comments and photos; staff moderate reports.

No third-party SDKs, no advertising, no tracking.
```

Lines that depend on the owner:

- the code-delivery sentence (option A or B, §1.2);
- the `<video link>`;
- the camera clause: keep the coach clause only if the reviewer can reach it (they can't with a
  runner account), but see §5 about the purpose string.

Report/block (1.2): native has `Core/Moderation/Moderation.swift` and report/block entry points in
Feed, Comments and Photos, and the server has `api/moderation/report` and `api/moderation/block`.
Whether every UGC surface (group chat, run chat, academy chat) has them is **TODO (unverified)**.
Drop the "USER CONTENT" paragraph's claims to what is actually there.

---

## 4. App Privacy answers (App Store Connect → App Privacy)

"Collected" in Apple's sense means it leaves the device and is kept longer than needed to answer
the request, by the app **or by our server**. **Tracking: No for every type** (no IDFA, no
data brokers, no third-party SDKs: `project.pbxproj` has 0 Swift packages). **Purpose: App
Functionality only** for every type. Nothing is used for analytics, advertising or
personalisation by third parties.

| Apple data type | Collected | Linked | Where it comes from (code) | In `PrivacyInfo.xcprivacy` |
|---|---|---|---|---|
| **Name** | Yes | Yes | registration (`RegistrationClient.swift`), profile, academy intake | yes |
| **Email Address** | Yes | Yes | sign-in `api/auth/email-code`, registration, Garmin connect | yes |
| **Phone Number** | Yes | Yes | registration, academy intake, store orders | yes |
| Physical Address | No | – | academy asks for city only | no |
| Other Contact Info | No | – | | no |
| **Health** | Yes | Yes | pain/injury reports (`api/pain-reports`), academy intake answers (birth date, weight, height, health questions). **Not HealthKit**: the Health purpose strings are Debug-only (`MC_HEALTH_STUB`, `Base.xcconfig:14-15`) and there is no HealthKit entitlement. | yes |
| **Fitness** | Yes | Yes | runs (distance, pace, laps, HR) pulled server-side from Garmin/Strava, plus workout feedback from the app | yes |
| **Precise Location** | Yes | Yes | (1) run GPS traces from Garmin/Strava sync (`athlete_activities.gps_points`), shown on run detail; (2) **race-live phone sharing**: one latest point in `race_positions`, only while the member shares in the race window, deleted on Stop or **24 h after `poll_to`** (`PURGE_AFTER_MS`, `lib/race-live/server.ts:36`) | yes |
| **Coarse Location** | Yes (conservative) | Yes | "run together near me" sends lat/lng (rounded to ~100 m) as query params. `api/runs/meetups` uses them to sort and never stores or echoes them (route comment, line 29), so "not collected" is defensible. It stays declared because the manifest declares it and request URLs can land in platform logs. | yes |
| **Photos or Videos** | Yes | Yes | profile picture, club-update / post photos (`api/feed/media`), bug-report screenshot | yes |
| **Other User Content** | Yes | Yes | feed comments, chats, pain-report notes, store-order notes, bug-report text, meetups | yes |
| Emails or Text Messages | No | – | in-app chat is "Other User Content" | no |
| Audio Data / Gameplay / Customer Support | No | – | (bug reports are user content + diagnostics, see below) | no |
| Contacts | No | – | no `CNContactStore` | no |
| **User ID** | Yes | Yes | `athleteId` on requests | yes |
| **Device ID** | Yes | Yes | push registration: `installationId` + APNs token (`api/device/register`) | yes |
| **Purchase History** | Yes | Yes | club store orders (physical goods, no IAP, no payment in app) | yes |
| Financial Info | No | – | | no |
| Sensitive Info | No | – | pain reports are Health, not Apple's "Sensitive Info" | no |
| Browsing History / Search History | No | – | | no |
| Product Interaction / Advertising Data / Other Usage Data | No | – | no analytics in the app, see "PostHog" below | no |
| **Crash Data** | Declared (see note) | Yes | MetricKit forward (`Core/Metrics/MetricsReporter.swift` → `POST /api/client-metrics`), flag `native_metrickit`, **default off** | yes |
| **Performance Data** | Declared (see note) | Yes | same MetricKit payload (hangs, launch, CPU, disk) | yes |
| **Other Diagnostic Data** | **Yes** | Yes | the in-app bug report sends app version, build, device model id and iOS version with the report (`BugReportModel.swift:172-192`, `POST api/feedback`). This is collected whether or not MetricKit is on. | yes |

**Data used to track you: none. Data not linked to you: none (everything above is linked).**

### Notes on the diagnostics rows

- The native manifest already declares Crash Data and Performance Data (linked, b26, owner Q18).
  The App Store label must match the manifest, so declare them now. Over-declaring is allowed.
  That keeps the label valid on the day `native_metrickit` is turned on, with no label change.
- This contradicts the #454 quick-sheet row ("if turned on, the privacy label gains Diagnostics").
  Per the manifest, they are already declared. **TODO (owner):** keep them declared (recommended),
  or remove them from the manifest and the label together.
- `/api/client-metrics` and migration 261 are **not on `origin/main`** (crash-reporting proposal,
  checked 01.12; confirmed here: no `src/app/api/client-metrics`). Turning the flag on today sends
  to a 404.

### PostHog (analytics): website only, not the app

- PostHog is loaded by the **Next.js website** (`src/lib/analytics/posthog.ts`,
  `src/components/PostHogIdentity.tsx`, `src/instrumentation-client.ts`). It identifies the
  visitor by `athlete_id`. `src/lib/analytics/posthog-server.ts` only *reads* pageview counts for
  the admin home.
- The native app has no PostHog SDK and no web view of madregot.app. Its only `WKWebView` is the
  Google Drive video player for practice videos (`PracticeViews.swift:300`). That view is pinned to
  drive.google.com with a non-persistent data store, so no madregot.app page and no PostHog script
  is involved. `ASWebAuthenticationSession` is used only for the Strava/Garmin connection
  (`SourcesCommon.swift:254`). Push taps that carry a web URL open it in Safari, outside the app
  (`PushTap.swift:101`).
- So the **app's** label has no Product Interaction / Usage Data. The website's PostHog belongs in
  the website privacy policy, not in the App Store label. **TODO (owner):** check that the privacy
  policy URL given to App Store Connect mentions PostHog for the website.

### Other server-stored data worth knowing for the questionnaire

- `client_events` (migration 118) is the **browser's** error log (website), with the query string
  stripped and no form values. Native doesn't call `api/client-events` / `api/client-log` (grep of
  `n0112-app-review`).
- The Garmin password is a credential, stored encrypted. It is not an Apple data type, but it is
  explained in the Review Notes (§3).

---

## 5. Permission strings

Keys from `ios/Config/Info.plist`. The English text comes from `ios/Madregot/InfoPlist.xcstrings`
(`n0112-app-review`). Call sites were checked in native source.

| Key | Hebrew (he, source) | English (en) | When it's asked |
|---|---|---|---|
| `NSLocationWhenInUseUsageDescription` | כדי להציג ריצות משותפות קרובות למיקום שלך. ביום מרוץ, רק אם בחרת לשתף: כדי שחברי המועדון יראו אותך על מפת המרוץ. | To show group runs near you. On race day, only if you choose to share: so club members can follow you on the race map. | (a) When the member opens "run together" → near me (`RunListView.swift:245`). (b) As the first step of race-day sharing, after the in-app consent screen (`RacePhoneShare.swift:160`). |
| `NSLocationAlwaysAndWhenInUseUsageDescription` | רק ביום מרוץ, ורק אחרי שהפעלת שיתוף: המיקום נשלח לחברי המועדון בערך פעם בדקה, גם כשהמסך כבוי, עד קו הסיום, עד 7 שעות או עד שעוצרים את השיתוף. | Only on race day, and only after you turn on sharing: your location goes to club members about once a minute, even with the screen off, until the finish line, 7 hours, or when you tap Stop. | Only after race-day sharing is switched on and While Using was granted (`RacePhoneShare.swift:183`). Only reachable inside the race tab. |
| `NSCameraUsageDescription` | כדי לצלם תמונת פרופיל, רק כשבוחרים לצלם. | To take your profile picture, only when you choose to take one. | Profile edit → "צילום" (`ProfileEditViews.swift:16-54`). **Also** the staff plan builder's "צילום הדף" (`PlanBuilderParts.swift:175-180`), which the string doesn't mention. **TODO (native):** widen the string, e.g. "…or, for coaches, to photograph a training-plan page". Apple asks that the purpose string cover every use. |
| `NSPhotoLibraryUsageDescription` | כדי לבחור תמונה מהגלריה: תמונת פרופיל, תמונה לפוסט או צילום מסך לדיווח על תקלה. רק התמונה שבחרת נשלחת. | To pick a photo from your library: a profile picture, a photo for a post, or a screenshot for a bug report. Only the photo you pick is sent. | When choosing a photo. Most pickers are `PhotosPicker` (out-of-process, usually no prompt). The plan builder falls back to `UIImagePickerController(.photoLibrary)` on devices without a camera. |
| `NSPhotoLibraryAddUsageDescription` | כדי לשמור לגלריה תמונות מאלבומי המועדון ומהעדכונים, רק כשלוחצים על שמירה. | To save club album and update photos to your library, only when you tap Save. | On the first "save" / "save all" in Photos or club updates (`PhotosSaveAll.swift`, `ClubPolish.swift`, `PackStoriesView.swift`). |
| Notifications (no Info.plist key) | – | – | After the onboarding explainer screen (`SetupViews.swift:283`) or from Settings → notifications (`SettingsNotificationsView.swift:107`). Never at launch. |
| `NSHealthShareUsageDescription` / `NSHealthUpdateUsageDescription` | (in xcstrings) | (in xcstrings) | **Not in Release.** The `Info.plist` entries sit inside `#if MC_HEALTH_STUB`, which is only defined for Debug. Release has no HealthKit prompt and no entitlement. The xcstrings entries are unused in Release, which is harmless. |

Other Info.plist facts a reviewer can see:

- `UIBackgroundModes = [location]` (§7);
- `ITSAppUsesNonExemptEncryption = false`;
- the `madregot://` URL scheme;
- `aps-environment = development` in the entitlements. Export re-signs it as production.
  **TODO:** confirm on the archive.

---

## 6. Account deletion (5.1.1(v))

- **Path:** Profile tab → Settings (the sliders button) → חשבון → **מחיקת החשבון** → a screen
  listing "מה יימחק" and "מה נשאר, בלי שם" → confirm → **מחיקת החשבון לצמיתות** → deleted at
  once, then sign-out (`SettingsViews.swift:624-700`, `SettingsProfileModel.swift:436`).
- **Server:** `POST /api/account/delete { confirm: "DELETE" }` (PR #454, `lib/account/self-delete.ts`)
  runs these steps:
  1. Strava deauthorize (best effort);
  2. `anonymise_athlete()` (migration 193), which removes name, contact, avatar, provider tokens,
     GPS traces, feed presence and web-push subscriptions;
  3. `softRemove` (status `removed`);
  4. face rows deleted;
  5. native devices and device tokens revoked;
  6. Supabase auth user(s) deleted.

  Run numbers stay in club and coach stats under an anonymous name. Garmin has no deregistration
  call, so only its credential is erased.
- **Refused** for staff, super users, protected addresses and view-as. Staff are deleted by the
  club admin. That's fine for review because the demo account is a runner.
- **Gate:** flag `native_account_delete`, **default off**. Off, the app shows the older
  "request to admin" flow (`api/account/delete-request`), which Apple can reject as "initiated in
  app, completed by a person". **The owner must turn it on, at least for the demo runner, and
  ideally club-wide, because the reviewer may create no account of their own.** It also needs
  #454 merged and deployed, and migration 193 on production (§2.1). Without 193 the route returns
  503.
- If the reviewer deletes the demo account mid-review and a re-review follows, recreate it (§2.2).

---

## 7. Background location: justification and the 8 December risk

**Justification (also in §3):** `UIBackgroundModes: location` exists for one feature only:
race-day live sharing (`race_live_phone`, server rules in `docs/race-live.md` "Phone location").

- It is user-initiated: the race tab → live card → "share my location" → in-app consent → While
  Using → Always.
- It only runs in the race window. The server refuses positions outside
  `race_live_config.poll_from … poll_to`, without `race_live_phone`, or without a `race_entries`
  row that isn't opted out.
- About one point a minute (120 s in Low Power Mode). A visible Stop button. Automatic stop at the
  finish distance or after 7 h.
- One latest point stored, no trail, deleted on Stop or 24 h after the window.

**The 8.12 (8 Dec 2026) risk:**

- The native race tab is tied to the Valencia Marathon (6 Dec 2026). It stays only until
  **8 Dec 2026, 00:00 Valencia** (`ValenciaModel.swift:17`). The runbook also turns `race_live` /
  `race_live_phone` off club-wide that day.
- After that, the only screen that requests Always location is unreachable. A review, or a
  re-review of any later update, sees a background-location mode with no reachable feature behind
  it: guideline **2.5.4** (background modes only for their intended purpose) plus **5.1.1**
  (purpose string for a permission the reviewer can't trigger).
- **On production it can't be demonstrated live even before 8 Dec without exposure** (§2.3). The
  real Valencia board isn't test-account-filtered, and the real window opens only on race day.

Options (owner):

1. **Screen recording.** Record the full share flow on the dev backend (dev seed with
   `--race-window`). Link it in App Review Information, and say in the notes that the tab is
   race-bound. Cheapest. Some reviewers still reject a background mode they can't trigger.
2. **Next build without `UIBackgroundModes: location`** (and without the Always string) until a
   date-independent race entry exists. The safest choice for any submission after 8 Dec.
3. **A date-independent race entry** in a later build (a generic "race" event card), so a
   reviewer can reach the share flow on a demo event. That event must be test-account-filtered on
   the race-live board first (§2.3). Today it isn't.

**Recommendation:** if the submission is after 8 Dec, take option 2 and bring background location
back with option 3. If it's before, take option 1.

---

## 8. Owner checklist

- [ ] Sign-in: choose option A, B or C (§1.2). B needs its own PR.
- [ ] Verify migrations 201 and 193 on production (§2.1).
- [ ] Merge and deploy #454, then turn on `native_account_delete` (§6).
- [ ] Create the demo runner by hand (§2.2). No coach. Nothing from the §2.3 table.
- [ ] Record the race-share video on dev (§7, option 1), or decide on option 2.
- [ ] Paste §3 into Review Notes and fill the `<…>` fields.
- [ ] Fill App Privacy from §4. Decide whether the crash/performance rows stay.
- [ ] Native: widen `NSCameraUsageDescription` (§5).
- [ ] Check that the privacy policy covers PostHog on the website (§4).
- [ ] Leave `NATIVE_MIN_APP_VERSION` unset during review (#454).
- [ ] After approval: remove the demo account (§2.4).

## TODO: not verified from here

- Whether migrations 201 and 193 are applied on production. Nothing was read from production.
- Whether `events.status = 'draft'` hides an event from every reader, including `/api/events`
  used by the native race tab.
- Whether every chat surface has report/block (group chat, run chat, academy chat).
- `aps-environment` resolving to production on the exported archive.
- That the production privacy-policy page mentions PostHog.
- Exact column values for the hand-created demo rows. Copy from `src/lib/dev-seed/review-demo.ts`
  at creation time; this doc doesn't repeat them so it can't drift.
