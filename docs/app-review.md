# App Review pack (iOS, round 17)

One place for everything App Store Connect asks for: the demo account, the Review Notes text, the
App Privacy answers, the permission strings, the account deletion path and the background-location
risk. The reviewer sign-in (§1.3) and the account scripts (§2) were added 01.12; nothing here has
been run against production.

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
**Decided 01.12:** B (§1.3).

### 1.3 Chosen 01.12: option B, built as `POST /api/auth/reviewer`

The owner approved a production reviewer account. The door is a **password for one allow-listed
address**, not a fixed code: Supabase already stores and checks passwords, so nothing secret goes
into code, env or this repo.

- **Off by default.** `GET`/`POST /api/auth/reviewer` answer 404 unless the production env has
  `REVIEWER_LOGIN_EMAIL` set to exactly one address. Optional `REVIEWER_LOGIN_UNTIL` (ISO instant)
  shuts it by itself, with no redeploy. An address that `lib/constants.ts` treats as privileged
  (super user, approver, admin granter, protected) is refused even if the env names it.
- **The password** is the Supabase Auth password on that one auth user. The owner sets it in the
  dashboard (Authentication → Users → Add user, auto-confirm). The route checks it with
  Supabase's password grant, revokes that throwaway session, and then mints the app's session
  through `mintMemberSession`, the same path as the 6-digit code and Apple.
- **Only the reviewer row.** The athletes row for that address must be approved, active,
  `is_test_account = true`, role `runner`, no extra roles and not a super user. Anything else is
  403, even with the right password. No account is ever created.
- **Brute force.** Any other address gets the same 401 as a wrong password (constant-time compare).
  Failures with the right address are written to `login_codes` as unusable rows, so the lockout
  holds across serverless instances: 5 per IP per 15 minutes, 20 per hour from anywhere. Then
  429 `locked`, and the password isn't even tried. Guesses at other addresses don't count toward
  the lockout, so nobody who doesn't know the address can lock the reviewer out. There is also a
  per-instance limit of 10 tries per IP per 15 minutes.
- **Timing.** A wrong address and a wrong password take the same time: both run the same lockout
  reads and one password step (the Supabase grant for the right address, a fixed-cost scrypt
  against a dummy hash for any other; the reviewer address is never sent to Supabase for a
  stranger's guess), and every answer is held to at least 1.5 s (`reviewerTiming.minResponseMs`).
- **Audit.** Every try logs one `[auth/reviewer]` line: outcome, hashed IP, athlete id. The
  password and the address are never logged.
- **The real off switch is deleting the Supabase auth user** (Authentication → Users → delete the
  reviewer address). That ends every session and the password itself. Nothing else does:
  `REVIEWER_LOGIN_UNTIL` passing, or unsetting `REVIEWER_LOGIN_EMAIL`, closes **only this route**.
  The password grant on Supabase (`/auth/v1/token?grant_type=password` with the public anon key)
  keeps accepting that password until the auth user is deleted (or its password changed), and the
  session it hands out is a session for the reviewer row. Treat `UNTIL` as a belt, not the switch.
  Order at the end of the review: delete the auth user, then the remove script, then unset the
  env. The route sets no `mc_device` cookie, so a deleted user can't come back through silent
  re-auth.
- **Residual risk.** The same password also works directly against Supabase's own
  `/auth/v1/token?grant_type=password` with the public anon key. That path skips our lockout and
  is limited only by Supabase's per-IP rate limits. Mitigations: a long random password
  (≥ 24 characters), an address that's only in App Store Connect and Vercel (it isn't in this
  public repo), and a short `REVIEWER_LOGIN_UNTIL`. Either way, the result is a session for the
  synthetic runner and nothing more.

**Native change (done separately, native-private).** The email sign-in screen gets one hidden
option:

1. When the screen appears, `GET /api/auth/reviewer`. If it returns **200** `{ "available": true }`,
   show a secondary text button under the email field: **"כניסה עם סיסמה"** ("Sign in with
   password"). If it returns 404 or the request fails, show nothing. Once the env is unset, the
   button disappears with no new build.
2. Tapping it shows a `SecureField` (content type password, no autocorrect, no capitalisation)
   below the email field, plus a "כניסה" button.
3. Submit `POST /api/auth/reviewer` with `{ "email": <the typed address>, "password": <the
   password> }` as JSON.
4. **200:** the body is the same shape as `email-code` verify (`ok, email, name, athleteId,
   groupId, role, isAcademy, session{access_token, refresh_token, expires_in, token_type}`). Hand
   it to the existing code-verify success path unchanged.
5. **Errors** (show the message, keep the fields):
   - 401 `invalid-credentials`: "האימייל או הסיסמה לא נכונים";
   - 429 `locked` / `too-many`: "יותר מדי ניסיונות. נסו שוב בעוד 15 דקות";
   - 403 `not-allowed`: "החשבון הזה לא יכול להיכנס כך";
   - 404: hide the option;
   - 503 / 500: "משהו השתבש, נסו שוב".
6. Never store the password. iOS password autofill may offer to save it, which is harmless.
   Nothing else changes: the 6-digit flow stays the default.

---

## 2. Production demo account: `supabase/ops/reviewer-account.sql`, owner-run

The dev seed refuses production on purpose, so production gets its own script, run by hand. The owner runs it in the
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

### 2.2 What to create: `supabase/ops/reviewer-account.sql`

The account is now a script, not a hand procedure. The owner replaces one placeholder (the
address) and runs it in the production SQL editor. It's one transaction with fixed ids, and every
insert is `ON CONFLICT DO NOTHING`. Its header says what it creates, how to run it, how to verify
it and how to remove it. In short:

| Row | Value |
|---|---|
| `groups` | `a99e0000-…-0002` **"Review Demo"**. The account is its only member. |
| `athletes` | `a99e0000-…-0001` **"Apple Reviewer"**, `role = 'runner'`, approved, `status = 'active'`, **`is_test_account = true`**, joined 2026-09-01 (before the setup gate). No phone, avatar, Garmin or Strava. The address comes from the owner, not from this repo. |
| `weekly_plans` | This week and next (Sunday weeks): tempo 3 × 2 km (quality), easy days, a Friday long run (16 / 18 km), manual plans. |
| `athlete_activities` | 10 synthetic runs over the 14 days before the run date. Two tempos have laps (WARMUP → 3 × INTERVAL/RECOVERY → COOLDOWN). GPS is a computed 300 m circle in Park HaYarkon, not a recorded route. `garmin_activity_id` 99000000001–010, above any id Garmin has issued. |
| `feature_enablements` | Per athlete: `valencia_v3`, `events`, `run_together`, `native_club_updates`, `native_surveys`, `notif_prefs`, `native_account_delete`. **Not** `race_live*`. |

No coach, meetup, event, race entry, club update, photo or notification. The guards refuse to run
when: the placeholder is still in; the address is privileged; migration 201 is missing; or the
address belongs to another row.

### 2.3 What real members see of it: nothing

`is_test_account` is the only marker, and no new column is needed. The code never has to tell
"the reviewer" apart from any other test account. Where each member-facing surface stands on this
branch (pinned by `src/__tests__/reviewerVisibility.test.ts` and the tests named in
`docs/contracts/test-account-isolation.md`):

| Surface | Filters test accounts | Since |
|---|---|---|
| Feed (items, likes, comments, counts), single feed item, kudos | yes | before |
| Run detail, stream, analysis, segments, profile header/runs/stats/badges/records, connections | yes | before |
| Discover, athletes roster, search (people, pack, runs) | yes | before |
| Group standings / leaderboard, club today, champions boards (`club/champions`), club records snapshot, surveys | yes | before |
| Push/notifications caused by a test account | suppressed (`notifyAthlete`) | before |
| **Weekly/monthly km board, squad standings, monthly champions** (`readRoster`) | **yes** | this PR |
| **`/api/groups`** (the group list with rosters) | **yes**: the reviewer and its test-only group are left out for members | this PR |
| **Group pickers**: `/register` (`public/groups`), join form, group change, public signup | **yes**: a test-only group is neither listed nor accepted | this PR |
| **Meetups**: board, detail + its chat, group-run cards | **yes**: its runs don't exist for others; its joins, requests, invites and messages are dropped | this PR |
| **Event participant list** | **yes** | this PR |
| **Practice lineup** ("who's coming") | **yes** | this PR |
| **Birthdays**: the club post and the upcoming lane | **yes** | this PR |
| **Photo tags, face names in photo browse** | **yes** | this PR |
| **Race board and race results** | **yes** (the board memoises the ids for 60 s) | this PR |
| Group chat | membership-scoped: its own demo group only | n/a |
| Run chat | owner, assigned coach, staff | n/a |
| Club updates | staff-authored; the account can only react | counts only |
| Counts only, never a name | club-update reactions, photo like counts, week-story club km, a capacity spot it takes in a real event | not filtered |

### 2.3b What the account itself sees: only itself and its demo group

Security review (HIGH, 01.12): a test-account caller gets only its own rows and those of its demo
group — no real member's name, photo, GPS or birthday on any route a runner can call. One gate,
`callerVisibility` (`src/lib/athletes/test-caller-scope.ts`); for real members nothing changes.
The full per-route table and its tests are in `docs/contracts/test-account-isolation.md`
("The other direction"); `src/__tests__/reviewerCallerScope.test.ts` checks each route's whole
response body. What the reviewer will see in practice: its own runs, plan and profile, its demo
group, empty boards/club lists where only real members are, no club photos, no birthdays.

Rules that still apply on production:

- Never put the account in `race_entries` of a real event, and never move a real
  `race_live_config` window for the review. The board would hide it, but the window is real.
- Don't add it to a real group or a staff role. The sign-in door refuses a non-runner anyway.
- A broadcast notification while the account exists would reach it. That's harmless, but it
  isn't a review tool.

### 2.4 Removal after review

In this order:

1. Supabase → Authentication → Users: delete the reviewer address. **This is the real off switch**:
   until it's gone, the password still works against Supabase's own password grant, even with the
   route closed (§1.3); deleting it also ends every session it has.
2. Run `supabase/ops/reviewer-account-remove.sql` (the same address at the top). It deletes
   exactly the fixed ids, the lockout rows (`login_codes`, by the address), the athletes row
   (whatever the reviewer did in the app goes with its foreign keys) and the group, if it's empty.
   One transaction; it refuses a row that isn't a test account; running it twice deletes nothing.
3. Vercel: unset `REVIEWER_LOGIN_EMAIL` / `REVIEWER_LOGIN_UNTIL` and redeploy. `GET /api/auth/reviewer`
   should return 404. This closes only the route.
4. Remove the password from App Store Connect.

If the reviewer deleted the account from the app (§6), the row is anonymised and `removed`. The
script still deletes it by id.

---

## 3. Review Notes (paste-ready, English + Hebrew)

Paste the English text into App Store Connect → App Review Information → Notes. The Hebrew copy
is for the owner and for a Hebrew-speaking reviewer. The password goes in App Review Information
→ Sign-in information (password field), **never** in these notes and never in this repo. Fill in
`<address>` and `<video link>`.

### 3.1 English

```
Madregot is the private app of a single running club (Madregot, Israel). Only members approved by
the club's staff can sign in; there is no public sign-up inside the app.

SIGN IN
On the sign-in screen choose "Sign in with email", then tap "Sign in with password"
(כניסה עם סיסמה) under the email field. Enter:
  Email: <address>
  Password: provided in App Store Connect (Sign-in information).
This is a review account with invented data, in its own private group. Real club members never
see it.

WHAT TO LOOK AT
- Feed (first tab): club activity and the review account's runs. Tap a "Tempo 3 × 2 km" run for
  laps and plan vs. execution.
- Week (השבוע): this week's and next week's training plan (quality session, easy runs, long run).
- Profile: personal records, weekly km, settings, data sources (Garmin/Strava are optional and not
  connected on this account).
- Events and "Run together" (ריצות משותפות): browse; you may create or join a run (it is only
  visible to this account).
The interface is in Hebrew (right-to-left).

PERMISSIONS (each is asked only when the feature is used, never at launch)
- Location, While Using: "Run together" → near me sorts group runs by distance. Used for sorting
  only, never stored.
- Location, Always (background): ONLY for race-day live sharing. Race tab → live card → "share my
  location" → in-app consent → iOS asks While Using, then Always. While sharing, about one point a
  minute goes to club members on the race board, with a visible Stop button; it stops by itself at
  the finish, after 7 hours, or on Stop (which deletes the stored point). The server keeps only the
  latest point and deletes it 24 hours after the race window. No location at any other time.
  The race tab belongs to the Valencia Marathon (6 Dec 2026) and is only shown in its race window
  (until 8 Dec 2026), so it is not reachable on this account. A screen recording of the full flow:
  <video link>.
- Photos: the system picker for a profile picture, a post photo or a bug-report screenshot; only
  the chosen photo is sent. "Save" on club photos asks for add-only access.
- Camera: only when you choose to take a profile picture.
- Notifications: asked after an in-app screen that explains the alerts.

ACCOUNT DELETION (5.1.1(v))
Profile tab → Settings (the sliders button at the top) → Account (חשבון) → "מחיקת החשבון"
(Delete account) → a screen lists what is deleted → confirm "מחיקת החשבון לצמיתות". The account is
deleted immediately and the app signs out. You are welcome to delete the review account.

THIRD-PARTY CONNECTIONS
Garmin and Strava are optional sources for the member's own workouts. Strava uses OAuth. Garmin
credentials are used only to sync the member's own workouts and are stored encrypted; the member
can disconnect at any time.

USER CONTENT
Members are approved by club staff. Posts, comments and photos can be reported and members can be
blocked; staff moderate reports.

No third-party SDKs, no advertising, no tracking.
```

### 3.2 Hebrew

```
מדרגות היא האפליקציה הפרטית של מועדון ריצה אחד (מדרגות, ישראל). רק חברים שאושרו על ידי צוות
המועדון יכולים להיכנס; אין הרשמה פתוחה בתוך האפליקציה.

כניסה
במסך הכניסה בוחרים "כניסה עם אימייל", ואז "כניסה עם סיסמה" מתחת לשדה האימייל. מזינים:
  אימייל: <address>
  סיסמה: נמסרה ב-App Store Connect (Sign-in information).
זה חשבון בדיקה עם נתונים מומצאים, בקבוצה פרטית משלו. חברי המועדון האמיתיים לא רואים אותו.

מה לבדוק
- פיד (הלשונית הראשונה): פעילות המועדון והריצות של חשבון הבדיקה. לחיצה על ריצת "Tempo 3 × 2 km"
  מציגה הקפות ותוכנית מול ביצוע.
- השבוע: תוכנית האימונים לשבוע הזה ולשבוע הבא (אימון איכות, ריצות קלות, ריצה ארוכה).
- פרופיל: שיאים אישיים, ק"מ שבועי, הגדרות, מקורות נתונים (Garmin/Strava אופציונליים ולא מחוברים
  בחשבון הזה).
- אירועים ו"ריצות משותפות": אפשר לעיין, ליצור ריצה או להצטרף (רק חשבון הבדיקה רואה אותה).
הממשק בעברית (מימין לשמאל).

הרשאות (כל אחת נשאלת רק כשמשתמשים ביכולת, אף פעם לא בפתיחה)
- מיקום בזמן שימוש: "ריצות משותפות" ← קרוב אליי ממיין ריצות לפי מרחק. לצורך מיון בלבד, לא נשמר.
- מיקום תמיד (ברקע): רק לשיתוף חי ביום מרוץ. לשונית המרוץ ← כרטיס חי ← "שיתוף המיקום שלי" ←
  מסך הסכמה באפליקציה ← iOS מבקש "בזמן שימוש" ואז "תמיד". בזמן השיתוף נשלחת נקודה בערך פעם בדקה
  לחברי המועדון על מפת המרוץ, עם כפתור עצירה גלוי; השיתוף נעצר לבד בקו הסיום, אחרי 7 שעות או
  בעצירה (שמוחקת את הנקודה השמורה). השרת שומר רק את הנקודה האחרונה ומוחק אותה 24 שעות אחרי חלון
  המרוץ. אין איסוף מיקום בשום זמן אחר.
  לשונית המרוץ שייכת למרתון ולנסיה (6.12.2026) ומוצגת רק בחלון המרוץ (עד 8.12.2026), ולכן אינה
  זמינה בחשבון הזה. הקלטת מסך של כל התהליך: <video link>.
- תמונות: בורר המערכת לתמונת פרופיל, תמונה לפוסט או צילום מסך לדיווח תקלה; רק התמונה שנבחרה
  נשלחת. "שמירה" בתמונות המועדון מבקשת הרשאת הוספה בלבד.
- מצלמה: רק כשבוחרים לצלם תמונת פרופיל.
- התראות: נשאלות אחרי מסך באפליקציה שמסביר אותן.

מחיקת חשבון (5.1.1(v))
לשונית פרופיל ← הגדרות (כפתור המחוונים למעלה) ← חשבון ← "מחיקת החשבון" ← מסך שמפרט מה יימחק ←
אישור "מחיקת החשבון לצמיתות". החשבון נמחק מיד והאפליקציה מתנתקת. מותר למחוק את חשבון הבדיקה.

חיבורים חיצוניים
Garmin ו-Strava הם מקורות אופציונליים לאימונים של החבר עצמו. Strava דרך OAuth. פרטי Garmin
משמשים רק לסנכרון האימונים של החבר ונשמרים מוצפנים; אפשר להתנתק בכל רגע.

תוכן משתמשים
החברים מאושרים על ידי הצוות. אפשר לדווח על פוסטים, תגובות ותמונות ולחסום חברים; הצוות מטפל
בדיווחים.

אין SDK של צד שלישי, אין פרסומות, אין מעקב.
```

### 3.3 The 8.12 note

After **8 Dec 2026, 00:00 Valencia** the race tab is gone (`ValenciaModel.swift:17`) and nothing in
the build can request Always location (§7). For a submission or re-review after that date, either
ship a build without `UIBackgroundModes: location` (§7 option 2), or keep the video link and the
"not reachable on this account" sentence above, accepting the 2.5.4 risk. Before 8 Dec, the text
above stands as written.

Lines that depend on the owner: `<address>`, `<video link>`, and the native "כניסה עם סיסמה"
button (§1.3), which must be in the submitted build. Without it, the reviewer has no way to enter
the password.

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

- [x] Sign-in: option B chosen 01.12, built as `POST /api/auth/reviewer` (§1.3).
- [ ] Native: the "כניסה עם סיסמה" option on the email screen (§1.3) is in the build you submit.
- [ ] Verify migrations 201 and 193 on production (§2.1). The account script refuses to run
      without 201.
- [ ] Merge and deploy this PR and #454, then confirm `native_account_delete` is on for the
      account (the script sets it per athlete).
- [ ] Run `supabase/ops/reviewer-account.sql` after replacing the address (§2.2).
- [ ] Supabase → Authentication → Users → Add user: same address, password ≥ 24 random characters,
      auto-confirm.
- [ ] Vercel production: `REVIEWER_LOGIN_EMAIL` (+ `REVIEWER_LOGIN_UNTIL`), redeploy, then
      `GET /api/auth/reviewer` → 200.
- [ ] As a real runner, check the account is absent from the feed, boards, group list and search.
- [ ] Record the race-share video on dev (§7, option 1), or decide on option 2.
- [ ] Paste §3.1 into Review Notes and the password into Sign-in information.
- [ ] Fill App Privacy from §4. Decide whether the crash/performance rows stay.
- [ ] Native: widen `NSCameraUsageDescription` (§5).
- [ ] Check that the privacy policy covers PostHog on the website (§4).
- [ ] Leave `NATIVE_MIN_APP_VERSION` unset during review (#454).
- [ ] After approval: delete the auth user (the real off switch), then `reviewer-account-remove.sql`, then unset the env (§2.4).

## TODO: not verified from here

- Whether migrations 201 and 193 are applied on production. Nothing was read from production.
- Whether `events.status = 'draft'` hides an event from every reader, including `/api/events`
  used by the native race tab.
- Whether every chat surface has report/block (group chat, run chat, academy chat).
- `aps-environment` resolving to production on the exported archive.
- That the production privacy-policy page mentions PostHog.
- Exact column values for the hand-created demo rows. Copy from `src/lib/dev-seed/review-demo.ts`
  at creation time; this doc doesn't repeat them so it can't drift.
