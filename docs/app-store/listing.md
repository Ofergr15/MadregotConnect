# App Store listing: Hebrew + English (version 2.41.504)

Paste-ready text for App Store Connect → App Information and the 2.41.504 version page. Docs only: nothing here has been submitted.

Sources, read 2026-12-01: native-private `n0112-base` (`4bb1b56a`) and `n0112-integration` (`39f8e25e`). Both have `MARKETING_VERSION = 2.41.504`, build 29, `CFBundleDisplayName = מדרגות` and bundle id `app.madregot.ios`. Also the earlier drafts in native-private (`review-2026-11-20/appstore/listing-he.md`, `listing-en.md`, `ios/docs/app-store-draft.md`), and the Hebrew rules in `docs/he-glossary.md`.

## Rules applied

- **Neutral plural Hebrew** (glossary). Plural verbs (מתחילים, עוקבים, רואים), never a gendered singular address. `ק״מ` and `צ׳אט` use gershayim/geresh, never ASCII quotes. `דבוקה` for a pace group, not קבוצת קצב. `גרמין` / `סטרבה` inside Hebrew sentences.
- **Keywords:** comma-separated, no space after a comma. No word that's already in the app name: Apple indexes the name anyway, so ריצה / מועדון / running / club would be wasted characters. **No third-party or competitor trademarks.** `Garmin`/`גרמין` and `Strava`/`סטרבה` were in both earlier drafts and are dropped here: guideline 2.3.7 keeps other apps' names and trademarks out of keywords. The description can still name them, because it describes a real integration.
- **Claims:** only what a member can reach in this build. The name, subtitle and description say nothing tied to a date (the Valencia tab ends 8 Dec 2026). Seasonal text goes in the promotional text, which can change without a review.
- **Counts** are Python `len()` (Unicode code points). The table below has all of them, and each field's heading repeats its own.

## Character counts

| Field | Limit | Hebrew | English |
|---|---|---|---|
| App name | 30 | 20 | 21 |
| Subtitle | 30 | 27 | 26 |
| Promotional text | 170 | 109 | 134 |
| Keywords | 100 | 94 | 97 |
| Description | 4000 | 1288 | 1637 |
| What's New (2.41.504) | 4000 | 257 | 336 |
| Keywords, byte-safe Hebrew fallback | 100 | 53 chars (94 UTF-8 bytes) | n/a |

Every field is within its limit.

## Hebrew (primary localization, he)

### App name (20/30)

```
מדרגות - מועדון ריצה
```

### Subtitle (27/30)

```
תוכנית אימונים, פיד ודבוקות
```

### Promotional text (109/170)

```
התוכנית השבועית של הדבוקה, הריצות בפיד המועדון ותשובה ברורה אחרי כל אימון: עמדנו ביעד? הכל במקום אחד, בעברית.
```

### Keywords (94/100)

```
אימונים,תוכנית,מרתון,חצי,מאמן,קצב,דבוקה,רצים,ריצות,מרוץ,ק״מ,שעון,פיצולים,שיאים,כושר,10K,5K,run
```

**Byte-safe fallback (53 chars, 94 bytes).** Some developers report the keyword field enforcing 100 *bytes*, not 100 characters. Each Hebrew letter is 2 bytes in UTF-8, so the list above is 94 characters but 163 bytes. If App Store Connect refuses it, paste this one:

```
אימונים,מרתון,מאמן,קצב,דבוקה,רצים,מרוץ,תוכנית,ק״מ,run
```

### Description (1288/4000)

```
מדרגות היא האפליקציה של מועדון הריצה מדרגות. רצים, מאמנים והמועדון במקום אחד, בדיוק כמו שהמועדון מתאמן.

התוכנית השבועית
• תוכנית האימונים של הדבוקה לכל יום בשבוע, עם קצבים לפי הרמה.
• האימונים נשלחים לשעון הגרמין, כך שמתחילים אימון מובנה ישר מהיד.

פרטי ריצה ודיוק מול התוכנית
• הריצות מסתנכרנות אוטומטית מגרמין או מסטרבה.
• לכל ריצה מסך מפורט: מפה, גרף קצב, הקפות ופיצולים.
• כשריצה תואמת אימון מתוכנן, רואים איך היא עמדה ביעד: מרחק, זמן וקצב לעומת מה שהמאמן ביקש, שלב אחר שלב.

פיד המועדון
• עוקבים אחרי הריצות של חברי המועדון, נותנים כל הכבוד ומגיבים.
• עדכוני מועדון ותמונות מאימונים וממרוצים.

חיי המועדון
• אירועים ומרוצים: מרוצים קרובים, הרשמה, ומי מהמועדון רץ.
• ריצות משותפות: מוצאים ריצה קרובה או פותחים אחת ומזמינים חברים.
• לוח שנה, דבוקות, חברים וימי הולדת.
• צ׳אט עם המועדון והדבוקה, ושיחה על כל ריצה בשרשור משלה.
• שיאים אישיים, נפח שבועי בק״מ והיסטוריית אימונים.

למאמנים ולצוות
• בניית תוכניות שבועיות, סקירת השבוע של הרצים, אישור חברים חדשים ושליחת עדכונים למועדון.

פרטיות
• אין פרסומות ואין מעקב. המיקום מהטלפון משמש רק למיון ריצות משותפות לפי מרחק ולשיתוף חי ביום מרוץ, ורק כשבוחרים בכך.
• אפשר למחוק את החשבון מתוך ההגדרות.

האפליקציה מיועדת לחברי מועדון הריצה מדרגות. ההצטרפות מחייבת אישור של צוות המועדון. החיבור לגרמין ולסטרבה אופציונלי, ואפשר לנתק אותו בכל רגע.
```

### What's New (2.41.504) (257/4000)

```
• לשונית ולנסיה: לוח המרוץ החי ומפת המסלול. ביום המרוץ אפשר לשתף מיקום מהטלפון, רק למי שבוחרים בכך, ועוצרים בכל רגע.
• מחיקת החשבון ישירות מההגדרות.
• משוב ודיווח על תקלה מההגדרות, עם צילום מסך.
• VoiceOver מקריא את הטבעות והגרפים.
• תיקונים ושיפורי מהירות.
```

## English (en)

### App name (21/30)

```
Madregot Running Club
```

### Subtitle (26/30)

```
Club plans, runs and packs
```

### Promotional text (134/170)

```
Your pack's weekly plan, your runs in the club feed, and a clear answer after every session: did we hit the workout? All in one place.
```

### Keywords (97/100)

```
training plan,marathon,half,coach,pace,workout,runners,race,10k,5k,splits,pack,km,jogging,fitness
```

### Description (1637/4000)

```
Madregot is the app of the Madregot running club. Runners, coaches and the club in one place, built around the way the club actually trains.

THE WEEKLY PLAN
- Your pack's training plan for every day of the week, with paces for your level.
- Workouts are sent to your Garmin watch, so you start a structured session straight from your wrist.

RUN DETAIL AND PLAN VS. EXECUTION
- Runs sync automatically from Garmin or Strava.
- Every run opens to a detailed view: map, pace chart, laps and splits.
- When a run matches a planned workout, you see how it measured up: distance, time and pace compared with what the coach asked for, step by step.

CLUB FEED
- Follow your teammates' runs, give kudos and comment.
- Club updates and photos from training and races.

CLUB LIFE
- Events and races: upcoming races, registration, and who from the club is running.
- Run together: find a group run near you, or start one and invite teammates.
- Club calendar, packs, members and birthdays.
- Chat with the club and your pack, and talk about each run in its own thread.
- Personal records, weekly km and your training history.

FOR COACHES AND STAFF
- Build weekly plans, review the runners' week, approve new members and send club updates.

PRIVACY
- No ads and no tracking. Your phone's location is used only to sort group runs by distance and for live sharing on race day, and only when you choose to.
- You can delete your account from Settings.

Madregot is for members of the Madregot running club. Joining requires approval by club staff. Garmin and Strava connections are optional and can be disconnected at any time. The app is in Hebrew.
```

### What's New (2.41.504) (336/4000)

```
• Valencia tab: the live race board and the course map. On race day you can share your location from your phone, only if you choose to, and stop at any time.
• Delete your account straight from Settings.
• Feedback and bug reports from Settings, with a screenshot.
• VoiceOver reads the rings and charts.
• Fixes and speed improvements.
```

## What's New: notes for the owner

- **If 2.41.504 is the app's first App Store version, App Store Connect shows no "What's New" field**; it appears from the second version on. Use the text as TestFlight "What to Test" instead, or keep it for the next version.
- Each line depends on a switch or a date. Before pasting, delete any line that won't be true for members on release day:
  - **Valencia line:** the tab exists only until **8 Dec 2026, 00:00 Valencia** (`ValenciaModel.swift:17`), and phone sharing needs `race_live` and `race_live_phone` on. For a release after 8.12, delete the line.
  - **Account deletion:** the immediate in-app delete ("מחיקת החשבון לצמיתות", `SettingsViews.swift:697`) is only on `n0112-integration`. `n0112-base` still has the request-to-staff flow. It also needs server PR #454 merged (still open; `api/account/delete` isn't on `origin/main`) and `native_account_delete` on.
  - **Feedback / bug report:** Settings → "עזרה ואודות" → "משוב ודיווח תקלות" (`SettingsViews.swift:793`, flag `native_review`). The short bug-report sheet has its own flag, `native_bug_report`, default off.
  - **VoiceOver:** not behind a switch (integration commit `ios(01.12 #10)`).

## Other App Information fields

| Field | Value | Status |
|---|---|---|
| Primary / secondary category | Health & Fitness / Sports | as in the native drafts |
| Support URL | `https://www.madregot.app/support` | the page is on `origin/main` (`src/app/support/page.tsx`). The drafts' "404" note is out of date. |
| Privacy policy URL | `https://www.madregot.app/privacy` | on `origin/main` (`src/app/privacy/page.tsx`, text in `messages/*.json` → `legalPages.privacy`). It doesn't yet mention two things; see `privacy-labels.md`. |
| Marketing URL | `https://www.madregot.app` | optional |
| Price | Free, no in-app purchase | the club store sells physical goods only, with no payment in the app |
| Distribution | Unlisted (the request text is in native-private `review-2026-11-20/appstore/review-risks.md`) | owner decision |

## What changed from the native-private drafts

- Keywords: removed the trademarks (`גרמין`, `סטרבה`, `Garmin`, `Strava`) and the words already in the name (`ריצה`, `מועדון ריצה`, `running`, `run club`).
- Hebrew: `דבוקה` instead of `קבוצה` where it means the pace group (glossary), and `צ׳אט` instead of `צ'אט`. `ציון דיוק` became "רואים איך היא עמדה ביעד", because the app shows plan vs. execution with a direction, not one grade.
- Added "ריצות משותפות" / "Run together" and a short privacy paragraph (how location is used, no ads, deletion in the app). Both match what the review notes tell Apple.
- Removed the Academy bullet. The academy screens are behind their own flags, and the reviewer account can't open them.
