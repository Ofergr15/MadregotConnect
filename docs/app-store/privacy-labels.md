# App Privacy ("nutrition label") answers, derived from the code

What to click in App Store Connect → App Privacy for 2.41.504. Each row says what the app and its
server really collect, where in the code that happens, and whether `PrivacyInfo.xcprivacy` and the
earlier label draft agree. Docs only: nothing in App Store Connect has been changed.

Sources, read 2026-12-01:

- **native-private** (`Ofergr15/MadregotConnect-native`), read-only: `n0112-integration` (`39f8e25e`)
  is the main subject, and `n0112-base` (`4bb1b56a`) where it differs. Files:
  `ios/Madregot/PrivacyInfo.xcprivacy` (the same on both branches), `ios/Config/Info.plist`,
  `ios/Config/*.entitlements`, `ios/Madregot.xcodeproj/project.pbxproj`, plus every
  `URLSession` / `AuthorizedGet` caller under `ios/Madregot`. The earlier draft is
  `review-2026-11-20/appstore/privacy-label.md` ("the draft" below).
- **server**: this repo at `origin/main` `be65fa24e`, plus `docs/app-review.md` §4 as of PR #477.

Apple's rule: "collected" means the data leaves the device and is kept longer than it takes to
answer the request, whether by the app, our server or a processor working for us.

## Ground facts

- **No third-party SDKs in the app.** `project.pbxproj` has 0 `XCRemoteSwiftPackageReference`, there
  is no `Package.resolved`, no Podfile / Cartfile / `.xcframework`, and no ad, analytics or crash
  SDK. The imports are system frameworks only. `HealthKit` is imported in DEBUG code only
  (`StravaHealthViews.swift`, `#if DEBUG` at lines 70–139). `MetricKit` is Apple's (one file,
  `Core/Metrics/MetricsReporter.swift`).
- **No tracking.** No `ASIdentifierManager` / `ATTrackingManager` / `identifierForVendor`. The
  install id is a random UUID the app makes itself. `NSPrivacyTracking = false`, and
  `NSPrivacyTrackingDomains` is empty.
- **Hosts the app talks to directly:** `www.madregot.app` (`MADREGOT_API_BASE_URL[config=Release]`,
  `Base.xcconfig`); the Supabase project (token refresh); and **`chat.stream-io-api.com`**, where run
  chat goes over REST, not an SDK (`Features/RunChat/RunChatModel.swift:29`, token from
  `api/run-chat/token`). Also Google Drive in one `WKWebView` (practice videos,
  `PracticeViews.swift:300`, pinned to drive.google.com, non-persistent store), `sso.garmin.com` /
  Strava OAuth inside `ASWebAuthenticationSession` (`SourcesCommon.swift:254`), and outbound links
  (Waze, Google Maps, wa.me) that open other apps or Safari.
- **PostHog: the website and, from the in-app analytics build (02.12), the app too.** The website loads
  `posthog-js` (`src/lib/analytics/posthog.ts`, `src/instrumentation-client.ts`), as is
  `@vercel/speed-insights`. The app has **no SDK**: native-private branch `eve-posthog`
  (`ios/Madregot/Core/Analytics/Analytics.swift`) POSTs PostHog's public capture API (`{host}/batch/`) to the
  **same project** as the website (`POSTHOG_PROJECT_TOKEN` / `POSTHOG_HOST` = the site's
  `NEXT_PUBLIC_POSTHOG_*`), so one member is one person across web and app. The `distinct_id` follows
  `src/components/PostHogIdentity.tsx`: the Supabase auth user id (the app's JWT `sub`), else the athlete id;
  person properties `athlete_id` + `account_type` only (the website also sets name and email; the app does not).
  No session recording, no autocapture. Off in Settings → Privacy ("שיתוף נתוני שימוש" / "Share usage data",
  default on; off deletes the unsent queue); nothing is sent in view-as, demo, tests or Debug builds. PostHog is a
  processor working for us, not tracking. **The privacy policy still says "The website (not the iOS app) uses
  PostHog"** — see F9.
- **Every row below: Tracking = No.** Purpose = App Functionality, plus Analytics where flagged: Product
  Interaction (F1, and the in-app analytics, F9), Crash Data and User ID (F9).

## Per Apple category

### Contact Info

| Data type | Collected | Linked | Tracking | Purposes | Where (native → server) | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Name | **Yes** | Yes | No | App Functionality | registration `RegistrationClient.swift:73-74` (`fullName`) → `api/public/signup`; profile edit; academy intake; Strava sign-in (Strava name) | yes | yes |
| Email Address | **Yes** | Yes | No | App Functionality | sign-in `api/auth/email-code`; reviewer door `api/auth/reviewer`; registration; Garmin connect; **Sign in with Apple** (`AppleSignInButton.swift:37`, `requestedScopes = [.email]` → `api/auth/apple`, integration only) | yes | yes |
| Phone Number | **Yes** | Yes | No | App Functionality | registration, academy intake, store orders (`api/store/orders`), `api/join/phone-link` | yes | yes |
| Physical Address | No | – | – | – | academy asks for city only | no | no |
| Other User Contact Info | No | – | – | – | | no | no |

### Health & Fitness

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Health | **Yes** | Yes | No | App Functionality | pain/injury reports `api/pain-reports*`; academy body/intake (`api/academy/body`, birth date / weight / height / health answers); **sleep and resting heart rate**, which the server gets from Garmin and the app shows in the Week strip (`Features/Today/WellnessStrip.swift:168` → `api/wellness`). U21 health answers are sent only when `TrackALiveSubmitU21 = YES`, and it's `NO` in Release (`Base.xcconfig`). **No HealthKit in Release:** no entitlement, purpose strings are Debug-only (`#if MC_HEALTH_STUB`), and the code is `#if DEBUG`. | yes | yes (wellness not listed) |
| Fitness | **Yes** | Yes | No | App Functionality | runs (distance, pace, laps, HR, power) synced server-side from Garmin/Strava into `athlete_activities`; workout feedback, strength sessions, shoes, `api/day-session` | yes | yes |

### Location

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Precise Location | **Yes** | Yes | No | App Functionality | (1) GPS routes of runs from Garmin/Strava sync (`athlete_activities.gps_points`), shown on run detail and to club members. (2) **Race-day phone sharing:** `RacePhoneShare.swift:76` sends `lat, lon, distanceM, elapsedSec, at` to `api/race-live/{id}/position`. Accuracy is 10 m with a 50 m filter (`:136-137`). The server keeps one latest row in `race_positions` (upsert, `lib/race-live/server.ts:114`) and deletes it on Stop or 24 h after `poll_to`. (3) **Garmin LiveTrack link** the runner pastes (`RaceLiveView.swift:407`), which the server reads in the race window (`lib/race-live/livetrack.ts`) into the same table. | yes | yes ((3) not listed) |
| Coarse Location | **Yes (conservative)** | Yes | No | App Functionality | "Run together" → near me. `RunListView.swift:243` uses `kCLLocationAccuracyKilometer`, and `RunTogetherClient.swift:15` rounds lat/lng to 3 decimals as query params on `api/runs/meetups`. That route sorts with them and never stores them. "Not collected" is defensible; it stays declared because request URLs can reach platform logs and the manifest declares it. Not user location: `api/weather/at` gets the coordinates of the **practice place / Valencia city centre** (`WeekToday.swift:152`, `ValenciaModel.swift:24-25`), not the phone's. | yes | yes |

### Photos or Videos (User Content)

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Photos or Videos | **Yes** | Yes | No | App Functionality | profile picture (`ProfileEditViews.swift`, camera or `PhotosPicker`); club-update / post photos `api/feed/media`; **group-chat photos** (`GroupChatViews.swift:598` → `api/group-chat/photos`); **pack-story images** (`PackStoriesView.swift:390`); bug-report / feedback screenshot (`BugReportSheet.swift:147`, `ReviewScreen.swift:76`); staff only: event cover/logo, birthday photos, store/perk images, broadcast images, and **plan-page photos that the server sends to an AI parser** (`PlanBuilderFlow.swift:75`, `PlanBuilderParts.swift:180` → `api/plan-builder/*`, `api/parse-workout`). Only the chosen image leaves the phone. | yes | yes (chat / stories / plan photos not listed) |

### User Content (other)

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Emails or Text Messages | No | – | – | – | Apple means email/SMS. In-app chat is declared under Other User Content. | no | no |
| Audio Data | No | – | – | – | no microphone use, no `NSMicrophoneUsageDescription` | no | no |
| Gameplay Content | No | – | – | – | | no | no |
| Customer Support | No (see note) | – | – | – | Bug reports / feedback (`api/feedback`) are declared as Other User Content + Other Diagnostic Data. Declaring Customer Support as well is allowed if the owner prefers. | no | no |
| Other User Content | **Yes** | Yes | No | App Functionality | feed comments, kudos, likes; group chat and run chat (**run chat goes from the phone straight to Stream**, `chat.stream-io-api.com`); academy threads; pain-report notes; store-order notes; meetups and invites; event replies; surveys; bug-report text; moderation reports (`api/moderation/report`, `api/moderation/block`) | yes | yes |

### Identifiers

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| User ID | **Yes** | Yes | No | App Functionality, **Analytics** (F9) | `athleteId` / Supabase JWT on every call; Apple `sub` from Sign in with Apple; Strava athlete id; **PostHog `distinct_id`** = Supabase auth user id, `athlete_id` person property (in-app analytics, F9) | yes (Analytics added on `eve-posthog`) | yes |
| Device ID | **Yes** | Yes | No | App Functionality | `PushRegistration.swift:123-127` sends `installationId` (an app-made UUID) and the APNs token to `api/device/register`; `api/device/revoke` on sign-out | yes | yes |

### Usage Data

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Product Interaction | **Yes** — the in-app analytics (**F9**), and the onboarding events when `native_onboarding_setup` is on (**F1**) | Yes | No | **Analytics** (+ App Functionality) | **In-app analytics (F9):** `$screen`, `app_open` / `app_background` (durations), `login` / `logout`, `like`, `comment` (that one was posted, never the text), `run_detail_open`, `push_workout`, `mgmt_action` (approve / decline / pin), `error_shown` (screen + code), with platform / app version / build / role / group index → PostHog `{host}/batch/`. **Onboarding (F1):** `Features/Onboarding/OnboardingGate.swift:115-150` `OnbEventReporter` posts `welcome_open`, `first_run_start`, `push_prompted`, `push_granted` / `push_denied` / `push_later` with the app version to `api/onboarding/event`. The server resolves the athlete from the JWT and stores it in `onboarding_events` for the staff funnel (`api/admin/onboarding-funnel`). The same code is on `n0112-base` (`OnboardingGate.swift:136`). `api/notifications/seen` (stamps `athletes.last_seen_at`) is App Functionality, the inbox read state. | **yes** (native-private `r17-privacy-declare` 3ae63bd9, F1 declared) | **no** ("Not collected") |
| Advertising Data | No | – | – | – | | no | no |
| Other Usage Data | No | – | – | – | | no | no |

### Diagnostics

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Crash Data | **Declare: Yes** (MetricKit route with a flag on; PostHog `app_crash` with analytics on) | Yes | No | App Functionality, **Analytics** (F9) | **F9:** `app_crash` to PostHog on the next launch from MetricKit `MXCrashDiagnostic` — exception type / code / signal and the crashed build only, no stack, no reason text. MetricKit (`MetricsReporter.swift:38`, `MXMetricManager.shared.add`), stripped to an allow-list and POSTed with the JWT. Integration sends diagnostics to **`api/client-diagnostics`** under **`native_crash_reports`**, and metrics to `api/client-metrics` under `native_metrickit` (`MetricsReporter.swift:8, 30`). `n0112-base` has the `native_metrickit` path only. **Neither route is on `origin/main`** (server PR #470 is open, and no `src/app/api/client-metrics`), so today a payload gets a 404 and isn't kept. | yes | yes |
| Performance Data | **Declare: Yes** (same) | Yes | No | App Functionality | the same MetricKit payload (hangs, launch, CPU, disk writes) | yes | yes |
| Other Diagnostic Data | **Yes** | Yes | No | App Functionality | bug report / feedback `context` (`BugReportModel.swift:172-195`: app version, build, `deviceModel` hardware id, iOS version, locale); `appVersion` + `osVersion` on push registration (`PushRegistration.swift:126-127`), shown in staff push health | yes | yes |

### Purchases, Financial Info

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Purchase History | **Yes** | Yes | No | App Functionality | club store orders `api/store/orders` (physical goods; no StoreKit, no payment in the app) | yes | yes |
| Payment Info / Credit Info / Other Financial Info | No | – | – | – | no card data anywhere. `api/academy/payments` is a staff list of who has paid outside the app. | no | no |

### Other categories

| Data type | Collected | Linked | Tracking | Purposes | Where | Manifest | Draft |
|---|---|---|---|---|---|---|---|
| Contacts | No | – | – | – | no `CNContactStore`, no contacts usage string | no | no |
| Browsing History | No | – | – | – | no web browsing in the app | no | no |
| Search History | No | – | – | – | `api/search` reads the query and stores nothing (`src/app/api/search/route.ts`: reads only) | no | no |
| Sensitive Info | No | – | – | – | Pain reports are Health. **Face recognition (AWS Rekognition) is not in the app**: `PhotosFacesRules.live = false` (`Features/Photos/PhotosFaces.swift`), DEBUG demo only, and the website surface is dark too (see F6). | no | no |
| Other Data Types | No | – | – | – | The Garmin password (`api/me/data-sources/garmin/password`, stored encrypted) is a credential, not an Apple data type. The Review Notes explain it. | no | no |

**Ready-to-click summary.** Data Used to Track You: none. Data Linked to You: Name, Email,
Phone, Health, Fitness, Precise Location, Coarse Location, Photos or Videos, Other User Content,
User ID, Device ID, Purchase History, Crash Data, Performance Data, Other Diagnostic Data, and
**Product Interaction** (F1 + F9, declared in the manifest). Purposes: App Functionality everywhere, plus
**Analytics** on Product Interaction, Crash Data and User ID (F9). Data Not Linked to You: none.

## Flags: collected but undeclared, or mismatched

| # | What | Severity | Where it disagrees | What to do |
|---|---|---|---|---|
| **F1** | **Onboarding funnel events are Product Interaction and nobody declared them.** With `native_onboarding_setup` on (a public flag, default off, `src/lib/features/flags.ts:183`), the app posts first-run and push-prompt steps tied to the member and keeps them for staff analytics. | **Declared in the manifest (r17)**; App Store Connect still to click | `PrivacyInfo.xcprivacy` has no `NSPrivacyCollectedDataTypeProductInteraction`; the draft and `docs/app-review.md` §4 say "Product Interaction: No". | Either (a) declare Product Interaction · Linked · Analytics (+ App Functionality) in App Store Connect **and** add it to the manifest in native-private, or (b) keep `native_onboarding_setup` off club-wide for as long as the label says No. (a) is recommended, because over-declaring is allowed and the flag is meant to go on. **Done (a), r17:** native-private `r17-privacy-declare` @ 3ae63bd9 (off `n0112-integration`) adds `NSPrivacyCollectedDataTypeProductInteraction` (Linked: true, Tracking: false, purposes App Functionality + Analytics) to `PrivacyInfo.xcprivacy`, pinned by `PrivacyManifestTests.testDeclaresOnboardingEventsAsProductInteraction`. Left: tick Product Interaction · Linked · Analytics + App Functionality in App Store Connect. |
| **F2** | **Personal data goes to third-party AI.** Run chat `@aicoach` (`RunChatModel.swift:298` → `api/run-chat/{id}/ai`, Anthropic/OpenAI), and plan-page photos/text → `api/parse-workout` / plan builder (staff). | **Review risk** (guideline 5.1.2(i): disclose sharing with third-party AI and get explicit permission first) | The label is fine (Other User Content / Photos, App Functionality), and the privacy policy names Anthropic and OpenAI. No in-app consent screen was found before the first `@aicoach` message. | Owner/native: add a one-time "this message goes to an AI service (Anthropic/OpenAI)" consent before the first AI reply, or keep AI coach replies off in the review build. Plan parsing is staff-only and the reviewer account can't reach it. **In progress (r17):** a consent-sheet MOCKUP (no real gating) on native-private `r17-ai-consent-mockup` @ f43d4793, behind the default-off `native_ai_consent`. The full AI data-flow list and the server design (consent per athlete with version + timestamp, `api/run-chat/{id}/ai` refuses without the chat athlete's consent) are in `ios/docs/ai-consent.md` there. It waits for owner approval. |
| F3 | **Sign in with Apple exists on `n0112-integration`.** It has the `com.apple.developer.applesignin` entitlement (both `.entitlements` files) and `AppleSignInButton`, behind `apple_signin` **and** `native_apple_signin`. | Doc mismatch, no label change | `docs/app-review.md` §1.1 (#477) says "the native build has no Sign in with Apple", which was checked on `n0112-app-review`. That's true of `n0112-base`, not of integration. | No new data types (Email, User ID). If integration ships, the App ID needs the Sign in with Apple capability or signing fails. Also, `native_apple_signin` isn't defined in server `flags.ts` on `origin/main`. |
| F4 | **The crash path changed name.** Integration adds `native_crash_reports` → `api/client-diagnostics`. Neither the manifest comment nor the draft mentions it. | Text only | The manifest header and the draft say `native_metrickit` → `client_metrics` only. | Same data types, so the label stays. Update the comments when #470 merges. |
| F5 | Evidence gaps in the draft: **wellness (sleep, resting HR)**, **Garmin LiveTrack positions**, **group-chat / pack-story / plan photos**, **Sign in with Apple email**, **run chat sent directly to Stream**. | Under-documented, already declared | The draft's "Where" columns | Nothing to click. The rows above carry the evidence. The privacy policy mentions neither sleep / resting HR nor LiveTrack; worth one line each. |
| F6 | **Face recognition** (AWS Rekognition, `src/lib/rekognition/client.ts`, `api/photos/enroll-selfie`) exists on the website and is dark. The privacy policy doesn't mention faces or Rekognition. | Latent | n/a for the app (`PhotosFacesRules.live = false`) | If the website's face tagging is ever turned on, add it to the privacy policy. If the app ever reaches it, declare it here (biometric → Sensitive Info). |
| F7 | `n0112-base` gives the location prompts **no English localization**: `InfoPlist.xcstrings` on base has no `NSLocation*` keys, so an English-language phone sees the Hebrew text. The base Hebrew When-In-Use string also uses the feminine singular "אלייך". | Permission copy | `permissions.md` | Ship integration's strings (same keys, he + en, neutral wording). |
| **F8** | **A required-reason API is undeclared: file timestamps.** `Core/Networking/ResponseCache.swift:95` reads `.contentModificationDateKey` on its own files under `cachesDirectory` (`:24`). This is on both `n0112-base` and `n0112-integration`. | **Manifest gap** (upload warning ITMS-91053, "Missing API declaration") | `PrivacyInfo.xcprivacy` declares only `NSPrivacyAccessedAPICategoryUserDefaults` / `CA92.1` | Native: add `NSPrivacyAccessedAPICategoryFileTimestamp` with reason **`C617.1`** (timestamps of files inside the app container). No label change. |
| **F9** | **In-app analytics to the website's PostHog project** (owner-approved 02.12; native-private `eve-posthog`, not merged). | **Label + policy change before that build ships** | The label above now says Product Interaction · Crash Data · User ID with purpose Analytics. The privacy policy says "The website (not the iOS app) uses PostHog". | (1) Tick **Analytics** on Product Interaction, Crash Data and User ID in App Store Connect. (2) Update the privacy policy: the app sends usage events to PostHog too (same project), with the Settings → Privacy switch to turn it off. (3) The manifest on `eve-posthog` declares `NSPrivacyCollectedDataTypeProductInteraction` (Linked, Analytics + App Functionality) and adds Analytics to `CrashData` and `UserID`; `NSPrivacyTracking` stays false. It overlaps `r17-privacy-declare` (F1 adds the same Product Interaction key): whichever lands second keeps one entry. |

Checked and fine: the manifest has `NSPrivacyAccessedAPICategoryUserDefaults` / `CA92.1`, so the
draft's ITMS-91053 item for UserDefaults is fixed. A grep of `ios/Madregot` found no other
required-reason API (`systemUptime`, `mach_absolute_time`, `volumeAvailableCapacity`,
`systemFreeSize`, `creationDate`, `attributesOfItem`, `activeInputModes`). **TODO (native):** rerun
that grep before upload. System frameworks that read these APIs declare them in their own
manifests.
