# App Review notes: final text (English + Hebrew)

The text for App Store Connect → App Review Information → **Notes**. It merges
`docs/app-review.md` §3 (PR #477's version) with corrections from reading the native code on
2026-12-01: native-private `n0112-integration` `39f8e25e` and `n0112-base` `4bb1b56a`. Docs only:
nothing has been pasted or submitted.

**Paste the English text.** The Hebrew copy is for the owner and for a Hebrew-speaking reviewer.
**The password goes in App Review Information → Sign-in information (password field)**, never in
these notes and never in this public repo. The reviewer address isn't in this repo either. Fill
in `<address>` and `<video link>` in App Store Connect only.

## 1. What changed from #477 §3

| # | #477 text | Code says | Change |
|---|---|---|---|
| 1 | "choose **Sign in with email**, then tap **Sign in with password**" | The app opens on the gateway. "כניסה" (next to "כבר במועדון?" / "כבר רשומים?", `GatewayV4.swift:154-158`, `GatewayView.swift:122-126`) opens a sign-in screen that **already is** the email screen (`SignInView.swift`). "כניסה עם סיסמה" sits under the email field and appears only while `GET /api/auth/reviewer` answers 200. | The steps now follow the real screens. |
| 2 | Camera: "only when you choose to take a profile picture" | The camera string and code cover a profile picture, a bug-report screenshot and (staff) a plan page (`permissions.md`) | The notes name the first two; the reviewer is a runner. |
| 3 | Photos: "a profile picture, a post photo or a bug-report screenshot" | Also group chat and pack stories (`PhotosPicker`, no prompt) | Widened. |
| 4 | Account deletion path | Matches **integration** (`SettingsViews.swift:670-697`, "מחיקת החשבון לצמיתות"). **Base has only the request-to-staff flow.** | The path stays, but it holds only if integration's build (or a base with #454's native side) is the one submitted. |
| 5 | (not mentioned) | Integration has a Sign in with Apple button, behind `apple_signin` + `native_apple_signin` | One line added: use the email + password door; Apple sign-in only works for members who have already linked an Apple ID. Leave the line out if both flags are off during review (recommended). |
| 6 | "The race tab … is only shown in its race window (until 8 Dec 2026), so it is not reachable on this account" | The "ולנסיה" tab is shown to **every** signed-in member until `tabEnds` (`RootView.swift:283-288`), the reviewer included. What can't be reached is the live card (race-day phase only) and the share flow (`race_live_phone` and a race entry). | Reworded, so the reviewer doesn't open the tab and decide the note is wrong. |
| 7 | "No third-party SDKs, no advertising, no tracking." | True: 0 Swift packages, no ad or analytics SDK, `NSPrivacyTracking = false` | Kept. |

## 2. English (paste this)

```
Madregot is the private app of a single running club (Madregot, Israel). Only members approved by
the club's staff can sign in; there is no open sign-up inside the app.

SIGN IN
1. Open the app and tap "כניסה" (Sign in) at the bottom of the first screen.
2. Type the email below in the email field. Do not tap "שליחת קוד" (Send code).
3. Tap "כניסה עם סיסמה" (Sign in with password) under the email field, enter the password, and
   tap "כניסה".
  Email: <address>
  Password: provided in App Store Connect (Sign-in information).
This is a review account with invented data, in its own private group. Real club members never
see it, and it sees no real member's data.

WHAT TO LOOK AT
- Feed (first tab): the review account's runs. Tap a "Tempo 3 × 2 km" run for laps and plan vs.
  execution.
- Week (השבוע): this week's and next week's training plan (quality session, easy runs, long run).
- Profile: personal records, weekly km, settings, data sources (Garmin/Strava are optional and not
  connected on this account).
- Events and "Run together" (ריצות משותפות): browse; you may create or join a run (only this
  account can see it).
- Settings → "עזרה ואודות" (Help & About) → "משוב ודיווח תקלות" (Feedback and bug reports):
  report a problem, with an optional screenshot.
The interface is in Hebrew (right-to-left).

PERMISSIONS (each is asked only when the feature is used, never at launch)
- Location, While Using: "Run together" → near me sorts group runs by distance. It is used for
  sorting only and never stored.
- Location, Always (background): ONLY for race-day live sharing. Race tab → live card → "share my
  location" → in-app consent → iOS asks for While Using, then Always. While sharing, about one point
  a minute (every two minutes in Low Power Mode) goes to club members on the race map, with the
  blue location indicator and a visible Stop button. Sharing stops by itself at the finish, after
  7 hours, or on Stop, which deletes the stored point. The server keeps only the latest point and
  deletes it 24 hours after the race window. There is no location use at any other time.
  This flow belongs to the Valencia Marathon (6 Dec 2026). The "ולנסיה" tab is visible until
  8 Dec 2026, but its live card appears only on race day, and sharing needs an entry in the race,
  so it is not reachable on this account. A screen recording of the full flow: <video link>.
- Photos: the system photo picker, for a profile picture, a photo in a post or chat, or a
  bug-report screenshot. Only the chosen photo is sent. "Save" on club album photos asks for
  add-only access.
- Camera: only when you choose to take a profile picture or a bug-report screenshot.
- Notifications: asked after an in-app screen that explains the alerts, or from Settings.

ACCOUNT DELETION (5.1.1(v))
Profile tab → Settings (the sliders button at the top) → Account (חשבון) → "מחיקת החשבון"
(Delete account) → a screen lists what is deleted → confirm "מחיקת החשבון לצמיתות". The account is
deleted immediately and the app signs out. You are welcome to delete the review account.

THIRD-PARTY CONNECTIONS
Garmin and Strava are optional sources for the member's own workouts. Strava uses OAuth. Garmin
credentials are used only to sync the member's own workouts and are stored encrypted; the member
can disconnect at any time.

USER CONTENT
Members are approved by club staff. Posts, comments, chat messages and photos can be reported,
and members can be blocked; staff moderate reports.

No third-party SDKs, no advertising, no tracking.
```

If Sign in with Apple is switched on during review, add this line under SIGN IN:

```
"Sign in with Apple" works only for members who have already linked their Apple ID; please use the
email and password above.
```

## 3. Hebrew (for the owner, or a Hebrew-speaking reviewer)

```
מדרגות היא האפליקציה הפרטית של מועדון ריצה אחד (מדרגות, ישראל). רק חברים שצוות המועדון אישר
יכולים להיכנס; אין הרשמה פתוחה בתוך האפליקציה.

כניסה
1. פותחים את האפליקציה ולוחצים על "כניסה" בתחתית המסך הראשון.
2. כותבים את האימייל שלמטה בשדה האימייל. לא לוחצים על "שליחת קוד".
3. לוחצים על "כניסה עם סיסמה" מתחת לשדה האימייל, מזינים את הסיסמה ולוחצים על "כניסה".
  אימייל: <address>
  סיסמה: נמסרה ב-App Store Connect (Sign-in information).
זה חשבון בדיקה עם נתונים מומצאים, בקבוצה פרטית משלו. חברי המועדון האמיתיים לא רואים אותו, והוא
לא רואה נתונים של אף חבר אמיתי.

מה לבדוק
- פיד (הלשונית הראשונה): הריצות של חשבון הבדיקה. לחיצה על ריצת "Tempo 3 × 2 km" מציגה הקפות
  ותוכנית מול ביצוע.
- השבוע: תוכנית האימונים לשבוע הזה ולשבוע הבא (אימון איכות, ריצות קלות, ריצה ארוכה).
- פרופיל: שיאים אישיים, ק״מ שבועי, הגדרות, מקורות נתונים (גרמין וסטרבה אופציונליים ולא מחוברים
  בחשבון הזה).
- אירועים ו"ריצות משותפות": אפשר לעיין, ליצור ריצה או להצטרף (רק חשבון הבדיקה רואה אותה).
- הגדרות ← "עזרה ואודות" ← "משוב ודיווח תקלות": דיווח על תקלה, עם צילום מסך אם רוצים.
הממשק בעברית (מימין לשמאל).

הרשאות (כל אחת נשאלת רק כשמשתמשים ביכולת, אף פעם לא בפתיחה)
- מיקום בזמן שימוש: "ריצות משותפות" ← קרוב אליי ממיין ריצות לפי מרחק. לצורך מיון בלבד, לא נשמר.
- מיקום תמיד (ברקע): רק לשיתוף חי ביום מרוץ. לשונית המרוץ ← כרטיס חי ← "שיתוף המיקום שלי" ←
  מסך הסכמה באפליקציה ← iOS מבקש "בזמן שימוש" ואז "תמיד". בזמן השיתוף נשלחת נקודה בערך פעם בדקה
  (פעם בשתי דקות במצב חיסכון בסוללה) לחברי המועדון על מפת המרוץ, עם סימן המיקום הכחול וכפתור
  עצירה גלוי. השיתוף נעצר לבד בקו הסיום, אחרי 7 שעות או בעצירה, שמוחקת את הנקודה השמורה. השרת
  שומר רק את הנקודה האחרונה ומוחק אותה 24 שעות אחרי חלון המרוץ. אין שימוש במיקום בשום זמן אחר.
  התהליך הזה שייך למרתון ולנסיה (6.12.2026). לשונית "ולנסיה" מוצגת עד 8.12.2026, אבל הכרטיס החי
  מופיע רק ביום המרוץ והשיתוף דורש רישום למרוץ, ולכן הוא אינו זמין בחשבון הזה. הקלטת מסך של כל
  התהליך: <video link>.
- תמונות: בורר התמונות של המערכת, לתמונת פרופיל, לתמונה בפוסט או בצ׳אט, או לצילום מסך לדיווח
  תקלה. רק התמונה שנבחרה נשלחת. "שמירה" של תמונות מאלבומי המועדון מבקשת הרשאת הוספה בלבד.
- מצלמה: רק כשבוחרים לצלם תמונת פרופיל או צילום לדיווח תקלה.
- התראות: נשאלות אחרי מסך באפליקציה שמסביר אותן, או מההגדרות.

מחיקת חשבון (5.1.1(v))
לשונית פרופיל ← הגדרות (כפתור המחוונים למעלה) ← חשבון ← "מחיקת החשבון" ← מסך שמפרט מה יימחק ←
אישור "מחיקת החשבון לצמיתות". החשבון נמחק מיד והאפליקציה מתנתקת. מותר למחוק את חשבון הבדיקה.

חיבורים חיצוניים
גרמין וסטרבה הם מקורות אופציונליים לאימונים של החבר עצמו. סטרבה דרך OAuth. פרטי הכניסה לגרמין
משמשים רק לסנכרון האימונים של החבר ונשמרים מוצפנים; אפשר להתנתק בכל רגע.

תוכן משתמשים
החברים מאושרים על ידי הצוות. אפשר לדווח על פוסטים, תגובות, הודעות צ׳אט ותמונות ולחסום חברים;
הצוות מטפל בדיווחים.

אין SDK של צד שלישי, אין פרסומות, אין מעקב.
```

Optional Sign in with Apple line (Hebrew):

```
"כניסה עם Apple" עובדת רק לחברים שכבר קישרו את ה-Apple ID שלהם; נא להשתמש באימייל ובסיסמה שלמעלה.
```

## 4. The 8.12 Valencia note: which location paragraph to send

The race tab disappears at **8 Dec 2026, 00:00 Valencia** (`ValenciaModel.swift:17`). After that,
nothing in the build can ask for Always location, and a reviewer would see
`UIBackgroundModes: location` with no reachable feature behind it (guidelines 2.5.4 and 5.1.1).

| Submission (or re-review) date | Build | "Location, Always" paragraph |
|---|---|---|
| **Before 8 Dec 2026** | as is, with `UIBackgroundModes: location` | Send the paragraph above, video link included. The reviewer sees the "ולנסיה" tab (`RootView.swift:283-288`, shown until `tabEnds`), but the live card appears only in the race-day phase with a live board (`ValenciaV3.swift:552-554`), and sharing needs `race_live_phone` and a race entry. By design, the account has neither `race_live*` nor an entry (`docs/app-review.md` §2.2), so **the video is required**. Record it on the dev backend with the dev seed's `--race-window` (`docs/REVIEW-NOTES.md` §2). |
| **On or after 8 Dec 2026** | **a build without `UIBackgroundModes: location` and without the Always string** (`docs/app-review.md` §7, option 2) | Replace the Always paragraph with the line below, and remove "Location, Always" from the list. |
| After 8 Dec, keeping the background mode | not recommended | Keep the paragraph and the video, and accept a real 2.5.4 rejection risk. |

Replacement line for a build without background location:

```
- Location is never used in the background. The only location use is "Run together" → near me
  (While Using), described above.
```

```
- האפליקציה לא משתמשת במיקום ברקע. השימוש היחיד במיקום הוא "ריצות משותפות" ← קרוב אליי (בזמן
  שימוש), כמתואר למעלה.
```

## 5. Preconditions: the notes are true only if all of these hold

- [ ] Server #477 is merged and deployed: `POST /api/auth/reviewer` (not on `origin/main` yet).
      Production env has `REVIEWER_LOGIN_EMAIL` (+ `REVIEWER_LOGIN_UNTIL`), and
      `GET /api/auth/reviewer` returns 200.
- [ ] The Supabase auth user exists with a random password of 24+ characters.
      `supabase/ops/reviewer-account.sql` has been run (`docs/app-review.md` §2).
- [ ] Server #454 is merged and deployed (`api/account/delete`, not on `origin/main` yet),
      migration 193 is on production, and `native_account_delete` is on for the account.
- [ ] The submitted build has the in-app immediate delete (integration's `SettingsViews.swift`) and
      the "כניסה עם סיסמה" door (`ReviewerSignIn.swift`, on both branches).
- [ ] `native_review` is on for the account, or remove the "משוב ודיווח תקלות" bullet.
- [ ] `apple_signin` / `native_apple_signin`: either off during review (recommended), or add the
      optional line.
- [ ] `<video link>` recorded (before 8.12), or the build has no background mode (after 8.12).
- [ ] Not a notes item, but a review risk: personal data reaches third-party AI through run chat's
      `@aicoach` (guideline 5.1.2(i)). See `privacy-labels.md` F2.
