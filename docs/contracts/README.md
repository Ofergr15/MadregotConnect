# Native contract bundle

Each note is backed by tests that run the real route handlers against a fake database
(only auth and the database are faked). If a route's shape changes, its test fails.

| Surface | Note | Tests |
|---|---|---|
| U21 questionnaire submit + admin list | `u21-register.md` | `u21RegisterContract.test.ts`, `trackAReadContract.test.ts` |
| U21 field list (what `answers` must hold) | `u21-fields.md` | `u21FieldSpecContract.test.ts` |
| Academy form: submit, prefill, open/closed check | `academy-register.md` | `academyRegisterContract.test.ts`, `trackAReadContract.test.ts` |
| Valencia tab: events, forecast, course map, updates by event, surveys | `valencia.md` | `valenciaContract`, `eventForecast`, `clubUpdatesTopics`, `eventCourseGpx` |
| Week boundaries per screen (plan vs activity week) | `week-boundaries.md` | `weeklyDashboardContract` |
| JWT binding, athlete states, APNs env separation | `jwt-and-apns-audit.md` | `authErrorContract`, `apnsSender` |
| Migration review 200–202 (idempotency, rollback) | `migrations-200-202-review.md` | — |
| Schema dependencies per path (dev / prod) | `schema-dependencies.md` | — |
| Remote phone backend: options + exact route coverage | `remote-native-backend.md` | `devAllowlistE2E` |
| Sign-in, session, refresh | `auth-session.md` | `devAllowlistE2E`, `syntheticSessionFailClosed` |
| Outbound egress map (mail, push, APNs, staff, Garmin, AI) | `egress-map.md` | — |
| Proposal: default-deny outbound outside production | `outbound-policy.md` | `outboundPolicy` |
| Logging redaction audit (auth, registration) | `logging-redaction.md` | — |
| Test-account isolation by surface | `test-account-isolation.md` | `testAccountReadPaths`, `testAccountIsolation`, `testActorNotifications` |
| Cache-key privacy audit | `cache-privacy.md` | — |
| Auth errors: definitive vs transient | `auth-errors.md` | `authErrorContract` |
| Inbox and unread count | `inbox.md` | `inboxContract` |
| Today screen (weekly dashboard) | `today.md` | `weeklyDashboardContract` |
| Weekly plan (drafts never reach a runner) | `weekly-plan.md` | `weeklyPlanContract` |
| Feed, likes | `feed.md` | `feedContract` |
| Feed top blocks in one call (countdown, next session, watch, highlight, last week, celebrations) | `feed-top.md` (fixture: `fixtures/feed-top.v1.example.json`) | `feedTopContract` |
| Feed v5 pack summary (the pack card and its sheet, totals only) | `feed-v5-pack.md` (fixture: `fixtures/feed-v5-pack.v1.examples.json`) | `packFeedSummary` |
| Run details (GPS, splits, owner-only HR trace) | `run-details.md` | `activityDetailsContract` |
| Apple Watch device API (`/api/device/*`) | `watch-device.md` | `deviceApiContract` |
| Abuse controls on public routes (u21 register, email-code) | `public-route-abuse.md` | `u21RegisterConcurrency`, `emailCodeMembershipOracle`, `emailCodeVerifyRace` |
| **iOS app: JSON Schemas for every route it calls, breaking-change gate** (incl. the profile + records reads: volume-history, heatmap, prs, stats, activities, shoes, club records + podium, records weekly/progress/champions, groups) | `ios-routes.json` (baseline: `ios-routes.baseline.json`) | `iosRouteContracts` + `expectIosContract()` in the per-route tests above and `iosProfileRecordsContracts` |
| Staff write permissions by role | `staff-write-authz.md` | `staffWriteAuthz` |
| iOS app: every route it calls, with its source, has a contract or a stated reason (task 233) | `ios-called-routes.json` (+ `ios-called-routes.d/*.json`) | `iosCalledRoutes`, `iosRouteContractsWrites` |
| Why members leave, where they came from | `member-leave-sources.md` | `memberLeaveSources`, `memberLifecycleRoute` |
| Club week: pace groups 1–3 only; admin cleanup (dry run) | `club-week-pace-groups.md` | `clubWeekPaceGroups` |

## Not built on the server (no contract possible yet)

- **U21 registration status** for the applicant: nothing returns "where is my submission".
  The submit answers `pending_review` and that is all.
- **U21 profile**: no route.
- **Gateway entry**: `/u21?track=<id>` is a web link (`src/lib/u21/entry.ts`), not an API.
  The native gateway needs no server call; preselect a track with the ids above.

Each of these needs a product decision before it can be built.
