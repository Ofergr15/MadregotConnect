# Permissions: every Info.plist usage key, when it's asked, which code, OK / gap

Read 2026-12-01 from native-private (read-only): `ios/Config/Info.plist` (the Hebrew source, since
`developmentRegion = he`) and `ios/Madregot/InfoPlist.xcstrings` (he + en), on two branches:

- **base** = `n0112-base` `4bb1b56a`
- **integration** = `n0112-integration` `39f8e25e`

Call sites are the same on both branches unless a row says otherwise. Line numbers are from
integration.

Build facts that decide what Release contains: `INFOPLIST_PREPROCESS = YES`, and
`INFOPLIST_PREPROCESSOR_DEFINITIONS[config=Debug] = MC_LOCAL_NETWORKING=1 MC_HEALTH_STUB=1`
(`ios/Config/Base.xcconfig:13-15`). So in Release, the Health strings and the ATS
local-networking exception don't exist.

## Usage strings

### `NSLocationWhenInUseUsageDescription`

| | base | integration |
|---|---|---|
| he (`Info.plist`) | כדי להציג ריצות משותפות קרובות אלייך, ובמרוץ: כדי לשתף את המיקום שלך עם חברי המועדון, רק אם בחרת בכך. | כדי להציג ריצות משותפות קרובות למיקום שלך. ביום מרוץ, רק אם בחרת לשתף: כדי שחברי המועדון יראו אותך על מפת המרוץ. |
| en (`InfoPlist.xcstrings`) | **missing**: the key isn't in base's xcstrings | To show group runs near you. On race day, only if you choose to share: so club members can follow you on the race map. |

- **Asked:** (a) "Run together" → near me, `Features/RunTogether/RunListView.swift:245`
  (`requestWhenInUseAuthorization`, `kCLLocationAccuracyKilometer` at `:243`). (b) The first step of
  race-day sharing, after the in-app consent sheet, `Features/Valencia/RacePhoneShare.swift:160`.
- **Verdict:** integration **OK**. Base has a **gap**: an English-language phone gets the Hebrew
  prompt, and "אלייך" is feminine singular, which breaks the neutral-wording rule in
  `docs/he-glossary.md`.

### `NSLocationAlwaysAndWhenInUseUsageDescription`

| | base | integration |
|---|---|---|
| he | במרוץ בלבד, ורק אם בחרת לשתף: המיקום שלך נשלח לחברי המועדון כל דקה עד קו הסיום, גם כשהמסך כבוי. | רק ביום מרוץ, ורק אחרי שהפעלת שיתוף: המיקום נשלח לחברי המועדון בערך פעם בדקה, גם כשהמסך כבוי, עד קו הסיום, עד 7 שעות או עד שעוצרים את השיתוף. |
| en | **missing** | Only on race day, and only after you turn on sharing: your location goes to club members about once a minute, even with the screen off, until the finish line, 7 hours, or when you tap Stop. |

- **Asked:** only after When-In-Use was granted inside race-day sharing:
  `RacePhoneShare.swift:180-184` sets `allowsBackgroundLocationUpdates = true`, then
  `requestAlwaysAuthorization()` and `startUpdatingLocation()`. `showsBackgroundLocationIndicator = true`
  (`:181`).
- **Verdict:** strings **OK** on integration. Base is missing en, and "כל דקה" is less exact than the
  code (120 s in Low Power Mode). **Reachability gap:** the only caller is the Valencia race tab,
  which exists until **8 Dec 2026, 00:00 Valencia** (`ValenciaModel.swift:17`). After that, nothing
  in the build can ask for Always; see `UIBackgroundModes` below.

### `NSCameraUsageDescription`

| | base = integration |
|---|---|
| he | כדי לצלם תמונת פרופיל, תמונה לצירוף לדיווח על תקלה, ואת דף תוכנית האימון לבניית התוכנית. |
| en | To take a profile photo, a photo to attach to a bug report, and a picture of a training plan page to build the plan. |

- **Asked**, on the first camera use, at each of these:
  - profile edit → "צילום": `Features/Settings/ProfileEditViews.swift:16, 54`;
  - Settings → "משוב ודיווח תקלות" → screenshot → "צילום תמונה": `Features/Review/ReviewScreen.swift:76, 472`;
  - staff plan builder → photograph the page: `Features/PlanBuilder/PlanBuilderParts.swift:180`.
- **Verdict:** **OK**. All three uses are named. The `docs/app-review.md` §5 TODO ("widen the string
  for the plan builder") is already done on both branches. The narrower en text quoted there ("To
  take your profile picture, only when you choose to take one.") is `n0112-app-review`'s, not
  base's or integration's.

### `NSPhotoLibraryUsageDescription`

| | base = integration |
|---|---|
| he | כדי לבחור מהגלריה תמונת פרופיל, תמונות לצ׳אט ולהודעות במועדון, צילום מסך לדיווח על תקלה ותמונה של תוכנית האימון. |
| en | To choose a profile photo, images for chat and club messages, a screenshot for a bug report, and a picture of a training plan from your library. |

- **Asked:** almost never. Every member-facing picker is `PhotosPicker`, which runs out of process
  and doesn't prompt: profile, feed / club updates, group chat `GroupChatViews.swift:598`, pack
  stories `PackStoriesView.swift:390`, bug report `BugReportSheet.swift:147` / `ReviewScreen.swift`.
  Staff pickers (event cover/logo, birthdays, store, perks, broadcasts) are `PhotosPicker` too. The
  one path that can prompt is the plan builder's `UIImagePickerController` falling back to
  `.photoLibrary` on a device without a camera (`PlanBuilderParts.swift:180`).
- **Verdict:** **OK**. The string covers every member use. Staff-only image pickers aren't named,
  but they can't trigger the prompt.

### `NSPhotoLibraryAddUsageDescription`

| | base = integration |
|---|---|
| he | כדי לשמור לגלריה תמונות מאלבומי המועדון ותמונות סטוריז לדבוקות. |
| en | To save photos from the club's albums and pack story images to your Photos. |

- **Asked** on the first save:
  - an album photo, `Features/Photos/PhotosView.swift:614` → `ClubPolish.swift:56` (`PhotoSaveCopy.save`);
  - "save all" in an album, `Features/Photos/PhotosSaveAll.swift:133`;
  - a pack-story image, `Features/PackStories/PackStoriesView.swift:267`.

  All three use `requestAuthorization(for: .addOnly)`.
- **Verdict:** **OK**. All three callers are named.

### `NSHealthShareUsageDescription` / `NSHealthUpdateUsageDescription`

| | base | integration |
|---|---|---|
| he (`Info.plist`, inside `#if MC_HEALTH_STUB`) | כדי להכניס את הריצות שלך לפיד ולשבוע של המועדון. / מדרגות לא כותבת נתונים ל-Apple Health. ההרשאה נדרשת רק כדי לקרוא את הריצות שלך. | same |
| en (`InfoPlist.xcstrings`) | missing | To bring your runs into the club feed and your week. / Madregot never writes to Apple Health. This is only needed to read your runs. |

- **Asked:** never in Release. The keys are Debug-only (`MC_HEALTH_STUB`), there is no HealthKit
  entitlement, and the only `HKHealthStore` code is `#if DEBUG`
  (`Features/DataSources/StravaHealthViews.swift:70-139`).
- **Verdict:** **OK**. Integration's unused xcstrings entries are harmless; their comment says they
  are Debug-only.

### Not declared, correctly

No microphone, contacts, calendars, reminders, Bluetooth, motion, local-network, Face ID, tracking
or speech key. A grep for `AVAudioSession`, `CNContactStore`, `EKEventStore`, `CBCentralManager`,
`CMMotionActivityManager`, `LAContext`, `ATTrackingManager` and `SFSpeechRecognizer` found nothing
in `ios/Madregot`. **TODO (native):** repeat that grep on the archive.

## Permissions without an Info.plist string

| Permission | When it's asked | Code | Verdict |
|---|---|---|---|
| **Notifications** | Never at launch. Either the onboarding explainer screen, with a "push_prompted" event first (`Features/Onboarding/SetupViews.swift:282-284`), or Settings → notifications (`Features/Settings/SettingsNotificationsView.swift:107-108`). Then `registerForRemoteNotifications`, and the token goes to `api/device/register`. | `UNUserNotificationCenter.requestAuthorization([.alert, .badge, .sound])` | **OK** |
| **Photos picker** | `PhotosPicker` needs no permission | see above | **OK** |

## Capabilities and other keys a reviewer sees

| Key | base | integration | Verdict |
|---|---|---|---|
| `UIBackgroundModes = [location]` | yes | yes | **Gap after 8.12.** It's justified only by race-day sharing, which can't be reached after 8 Dec 2026 (guidelines 2.5.4 and 5.1.1). Before 8.12 it's justified, but the reviewer account can't reach the share flow (it sees the ולנסיה tab, but has no `race_live*` and no race entry), so the review notes point to a video. See `review-notes.md` §4. |
| `aps-environment = development` (`Madregot.entitlements`, `Madregot+Links.entitlements`) | yes | yes | OK: App Store export re-signs it as production. **TODO:** confirm on the exported archive. |
| `com.apple.developer.applesignin = [Default]` | **no** | **yes** (both entitlements files) | **Gap to check:** the App ID `app.madregot.ios` needs the Sign in with Apple capability, or signing fails. The button only appears with `apple_signin` **and** `native_apple_signin` on (`Features/SignIn/SignInPolicy.swift:19-21`). |
| Associated domains (`applinks:www.madregot.app`, integration adds `applinks:madregot.app`) | in `+Links` only | in `+Links` only | OK. `MADREGOT_ASSOCIATED_DOMAINS = NO` selects the plain file, so universal links are off until the capability is on. |
| `ITSAppUsesNonExemptEncryption = false` | yes | yes | OK: HTTPS and Keychain only. |
| `NSAppTransportSecurity / NSAllowsLocalNetworking` | Debug only | Debug only | OK: `#if MC_LOCAL_NETWORKING`. |
| `CFBundleURLSchemes = [madregot]` | yes | yes | OK: invite links and the OAuth callback. |
| `UIUserInterfaceStyle = Light` | yes | yes | OK. |

## Gaps, in order

1. **Ship integration's location strings (or port them to base).** Base has no English
   `NSLocation*` text, and its Hebrew uses "אלייך". Every other key is the same on both branches.
2. **Background location after 8 Dec 2026.** For any submission after that date, ship a build
   without `UIBackgroundModes: location` and without the Always string, or give race sharing an
   entry that doesn't depend on the date. `docs/app-review.md` §7 has the options.
3. **Sign in with Apple capability on the App ID**, if integration is the build that ships.
4. Privacy manifest: add `NSPrivacyAccessedAPICategoryFileTimestamp` / `C617.1`
   (`ResponseCache.swift:95`). This isn't a permission prompt, but the upload checks it. See
   `privacy-labels.md` F8.
