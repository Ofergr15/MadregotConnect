# API route auth inventory

Generated 2026-11-27 from `src/app/api/**/route.ts`, updated 2027-01-02 (757 routes). Pinned by
`src/__tests__/routeAuthInventory.test.ts`: a new route must either gate on a verified
session (or CRON_SECRET / a device token / a signed URL) or be added to the public allowlist
there with a reason — so this file and the code cannot silently drift apart. The test reads the
gate off the TypeScript syntax tree (`src/__tests__/helpers/routeGates.ts`): a gate named only in
a comment or a string does not count. It also checks that every route has a row below and that
the counts in this file are current.

## Summary

- **No route still takes identity from a caller-supplied email / `coach_id` / `approverEmail`.**
  Every member, staff and admin route resolves the caller from the Supabase JWT, directly
  through `src/lib/auth/self-or-staff.ts` (`resolveVerifiedCaller`, `mayActFor`,
  `requireMember`, `requireStaff`, `requireCallerForAthlete`, `requirePackLeader`) or through a
  domain wrapper that funnels into them (`requireAcademyManager`, `requireStoryAdmin`,
  `requireContentStaff`, `requireApprover`, `plan-builder gate()`, `recordsGate`, `loadPain`, …).
- `coach_id` still appears in many routes, but as the club constant `COACH_ID` used to scope
  queries, not as caller identity.
- Cron routes authenticate with `Bearer CRON_SECRET`; the Watch/device routes with a device token
  (`requireDevice`); photo routes with `verifyRequest` (same JWT check).
- 56 routes are intentionally reachable without a session; each is listed below with why.

Who should be allowed, by prefix: `/api/admin/**`, `/api/plan-builder/**` → staff/admin;
`/api/academy/**` → academy manager / paired coach / the trainee (self-or-staff);
`/api/athletes/**`, `/api/activities/**` → self-or-staff, or member where CLAUDE.md records it;
`/api/feed/**`, `/api/packs/**`, `/api/club-updates/**` → member (pack leader for pack writes);
`/api/cron/**` → cron; `/api/device/**` → paired device; `/api/public/**`, `/api/join/**` → public / token.

## Routes reachable without a session (allowlisted)

| route | kind | why it is safe |
|---|---|---|
| `/api/version` | public | build/version probe, no data |
| `/api/[[...unknown]]` | public | every /api path no other route answers: 404 `{ error: 'not_found' }`, any method. Reads nothing, looks nothing up |
| `/api/ping` | public | liveness probe |
| `/api/health` | public | uptime probe: DB reachable + ages of last cron tick / Garmin / Strava sync; ages only, no ids or error text |
| `/api/config` | public | public client config (no secrets) |
| `/api/client-log` | public | client error sink, write-only log line |
| `/api/push/receipt` | endpoint-as-credential | service worker has no session; the push endpoint URL is the credential; moves one timestamp, returns 204 always |
| `/api/garmin/sso-callback` | oauth-callback | Garmin SSO redirect target; identity comes from the OAuth state/ticket |
| `/api/garmin/sso-callback/app` | oauth-callback | same, native-app variant |
| `/api/public/signup` | public-form | registration form; creates a pending row only, approval is staff-gated elsewhere |
| `/api/public/signup/status` | public-form | status lookup for the submitter |
| `/api/public/join/code` | public-form | flag `native_join_flow`; the same answer for every address, limits in the database (`lib/join-flow/limits`) |
| `/api/public/join/verify` | login | flag `native_join_flow`; the mailed code is the credential; a session only for an approved member, as in `auth/email-code` |
| `/api/public/join/request` | public-form | flag `native_join_flow`; needs a signed proof of the address, or Apple's token; creates a pending row only |
| `/api/public/join/status` | public-form | flag `native_join_flow`; needs the signed key of that one request |
| `/api/public/join/correct` | public-form | flag `native_join_flow`; needs the signed key; another address needs its own proof |
| `/api/public/join/password` | public-form | flags `join_account_first`, `signin_password`; needs the signed proof of an address typed in the last ten minutes, and a form that was sent |
| `/api/public/manifest` | public | PWA manifest |
| `/api/public/groups` | public | group names for the signup form |
| `/api/public/qr` | public | QR image for a public URL |
| `/api/public/current-plan` | public | public current-plan summary |
| `/api/public/stats` | public | aggregate club stats, no per-person data |
| `/api/academy/register` | public-form | academy application form, rate-limited (allowFromIp/allowSubmit) |
| `/api/auth/password` | login | flag `signin_password`; a right password only mails the sign-in code, never a session; one answer for a wrong password and an unknown address; limits in the database (`lib/auth/member-password`) |
| `/api/auth/password/forgot` | login | flag `signin_password`; a code from the member's own mailbox is the credential; the same answer for every address; never a session |
| `/api/auth/password/link` | login | flags `staff_password_reset`, `signin_password`; the one-time link an admin mailed is the credential (an hour, one use); never a session |
| `/api/auth/claim-login` | login | login flow step, establishes the session |
| `/api/auth/athlete-login` | login | login flow step |
| `/api/auth/sign-out` | login | ends the caller's own session |
| `/api/auth/claim-member/confirm` | login | confirms a claim code sent to the member |
| `/api/features/public` | public | public feature flags |
| `/api/join/groups` | token-scoped | invite token is the credential until the member's first sign-in, then an empty answer (see CLAUDE.md 2026-12-23) |
| `/api/join/phone-link` | token-scoped | invite token; mails only the address on that invite row, 2-min cooldown |
| `/api/release/approved` | public | approved release id for the deploy train |
| `/api/store/products` | public | store catalogue |
| `/api/dev/auth-log` | dev-only | 403 in production |
| `/api/dev/strava-athletes` | dev-only | 403 in production |
| `/api/device/token` | device-pairing | exchanges a pairing code for a device token |
| `/api/native/auth/refresh` | login | refresh-token exchange for the native app |
| `/api/native/storage/program-plans/[folder]/[file]` | public | 302 to a public bucket object (same objects /api/program-weeks already hands out) |
| `/api/events/[id]/forecast` | public | weather forecast for a public event |
| `/api/photos/browse/img` | signed-url | serves only URLs carrying a valid server signature (verifyImageUrl) |
| `/api/photos/browse/video` | signed-url | same, verifyVideoUrl |
| `/api/auth/email-code` | login | send/verify a 6-digit sign-in code; only to an address on an approved athlete row |
| `/api/auth/apple` | login | Sign in with Apple, default OFF (`apple_signin`, 404 off). Identity comes only from an Apple identity token verified against Apple's JWKS (RS256, iss, aud = `APPLE_BUNDLE_ID`, exp, sha256 nonce); signs in only an approved member already holding that `apple_sub`, or the one approved row whose email equals Apple's *verified, non-relay* email. Never creates an account. `action: 'link'` requires `resolveVerifiedCaller` and writes only the caller's own row. Per-IP rate limit |
| `/api/auth/reviewer` | login | App Review sign-in (owner decision 01.12). **404 unless `REVIEWER_LOGIN_EMAIL` names exactly one address** (and before `REVIEWER_LOGIN_UNTIL`, if set); never a privileged `lib/constants` address. Signs in only that address, compared in constant time; any other address gets the same 401 as a wrong password. Password = the Supabase Auth password the owner set on that auth user, checked with the password grant (throwaway session revoked). Row must be approved, active, `is_test_account = true`, role `runner`, no extra roles, not super user — else 403. Lockout persisted in `login_codes` (5 fails / IP / 15 min, 20 / hour overall; wrong-address tries don't count) + per-instance IP limit. Never creates an account; session via `mintMemberSession`; no `mc_device` cookie; one `[auth/reviewer]` audit line per try (no password, no address). `GET` → `{ available: true }` / 404 |
| `/api/auth/silent-session` | login | re-mints a session for a browser holding the mc_device HMAC from a real login |
| `/api/admin/login` | login | shared admin password + best-effort throttle (see owner question in the PR) |
| `/api/u21/register` | public-form | U21 application, default OFF behind a feature switch, honeypot + rate limit, stores pending_review only. While `u21_contact_only` is on it is the same as `/api/u21/contact` and takes no other body |
| `/api/u21/contact` | public-form | U21 as manual contact, default OFF (`u21_contact_only`, 404), honeypot + rate limit; keeps one row to be phoned and creates nothing else. Says it was received only when the row is there |
| `/api/strava/webhook` | webhook | Strava push target; Strava signs nothing, so there is no session or signature. GET echoes the challenge only for our `STRAVA_WEBHOOK_VERIFY_TOKEN`. **POST is open today**: it answers differently for a member's `owner_id` (a membership oracle) and can start a sync. Fix in open PRs #386 (identical response) and #284 (subscription_id check + dedupe) |
| `/api/webhooks/resend` | webhook-signed | Resend delivery events; svix HMAC signature checked against `RESEND_WEBHOOK_SECRET` (401 on mismatch, 503 when unset) |
| `/api/sentry/alert-hook` | webhook-signed | Sentry alert webhook (Q-108); `Sentry-Hook-Signature` HMAC-SHA256 of the raw body checked against `SENTRY_WEBHOOK_SECRET` in constant time (401 on mismatch or when unset). Pushes ONLY to the owner (recipient fixed server-side via `pushToOwner`), generic text with the issue short id, max 1 per issue per 10 min |
| `/api/strava/callback` | oauth-callback | Strava OAuth redirect target; link mode accepts only a server-signed, one-use link state (`verifyLinkState` + reservation) before the code exchange; login/join mode identity comes from Strava's token exchange; a join link is refused once its member has signed in |
| `/api/auth/resolve-role` | login | verifies the bearer JWT itself (`auth.getUser`), not via requireSession, because it creates the athletes row a new session lacks; the body's email is ignored |
| `/api/dev/test-signin` | dev-only | 403 when `NODE_ENV === 'production'` |

## Every route

`gate` is the gating call(s) found in the route source; `-` means it is gated by a
non-exported helper in the same folder (e.g. `loadPain`), by CRON_SECRET, or is allowlisted above.

| route | methods | gate | kind |
|---|---|---|---|
| `/api/[[...unknown]]` | DELETE,GET,HEAD,OPTIONS,PATCH,POST,PUT | - | allowlisted |
| `/api/academy/activity-load` | GET | requireCallerForAthlete | verified |
| `/api/academy/adherence` | GET | requireCallerForAthlete | verified |
| `/api/academy/bands` | PATCH,PUT | requireAcademyManager, requireTraineeAccess | verified |
| `/api/academy/benchmark-zones` | GET | resolveVerifiedCaller | verified |
| `/api/academy/benchmarks` | DELETE,GET,PATCH,POST | resolveVerifiedCaller | verified |
| `/api/academy/body` | GET | requireCallerForAthlete | verified |
| `/api/academy/candidates` | GET,PATCH,POST | acceptAction, resolveVerifiedCaller | verified |
| `/api/academy/characterization/self` | GET,PUT | notifyAthlete, resolveVerifiedCaller | verified |
| `/api/academy/characterization` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/academy/coach-cover` | GET,POST,DELETE | requireStaffCaller | verified |
| `/api/academy/coach-dashboard` | GET | resolveVerifiedCaller | verified |
| `/api/academy/coach` | PUT | requireAcademyManager | verified |
| `/api/academy/coach-today` | GET | resolveVerifiedCaller | verified |
| `/api/academy/coach-tools` | GET | buildCoachTools, resolveVerifiedCaller | verified |
| `/api/academy/coach` | PUT | requireAcademyManager | verified |
| `/api/academy/coaches` | GET,PUT | notifyAthlete, requireAcademyManager | verified |
| `/api/academy/completion/request` | POST | notifyAthlete, requireStaffCaller | verified |
| `/api/academy/completion` | GET | requireStaffCaller | verified |
| `/api/academy/copy-week` | GET,POST | notifyPlanSaved, requireTraineeAccess, writeWeek | verified |
| `/api/academy/day-plan` | GET,POST | notifyPlanSaved, pushWeekToAthlete, requireTraineeAccess | verified |
| `/api/academy/day-plan/club-fit` | POST | requireTraineeAccess | verified |
| `/api/academy/dispatch/resend` | POST | notifyAthlete, pushWeekToAthlete, requireTraineeAccess | verified |
| `/api/academy/dispatch` | GET | resolveVerifiedCaller | verified |
| `/api/academy/feedback` | GET,POST | notifyAthlete, requireSession, resolveVerifiedCaller | verified |
| `/api/academy/goal/result` | POST | resolveVerifiedCaller | verified |
| `/api/academy/goal` | GET,PUT | notifyAthlete, resolveVerifiedCaller | verified |
| `/api/academy/home` | GET | requireStaffCaller | verified |
| `/api/academy/hub` | GET | resolveVerifiedCaller | verified |
| `/api/academy/import` | GET,PATCH,POST | inviteImported, requireAcademyManager, setCardEmail | verified |
| `/api/academy/library/classify` | POST | resolveVerifiedCaller | verified |
| `/api/academy/library/import` | GET,POST | gate, resolveVerifiedCaller | verified |
| `/api/academy/library` | GET,PATCH,POST | resolveVerifiedCaller | verified |
| `/api/academy/load` | GET | requireCallerForAthlete | verified |
| `/api/academy/me` | GET | requireCallerForAthlete | verified |
| `/api/academy/me/pace-alerts` | GET,POST | requireSelfOrTraineeAccess, resolveVerifiedCaller | verified |
| `/api/academy/members/application` | DELETE | requireAcademyManager | verified |
| `/api/academy/members/bulk` | POST | requireAcademyManager, runBulk | verified |
| `/api/academy/members/invite/resend` | POST | requireAcademyManager | verified |
| `/api/academy/members/invite` | POST | requireAcademyManager | verified |
| `/api/academy/members/people` | GET | requireAcademyManager | verified |
| `/api/academy/members` | GET | resolveVerifiedCaller, staff | verified |
| `/api/academy/migration/remind` | POST | notifyAthlete, requireAcademyManager | verified |
| `/api/academy/migration` | GET | requireAcademyManager | verified |
| `/api/academy/missed-streak` | GET | requireTraineeAccess | verified |
| `/api/academy/missed-week` | POST | notifyMissedWeek, requireTraineeAccess, writeWeek | verified |
| `/api/academy/monitor-only` | GET, PUT | requireTraineeAccess | verified |
| `/api/academy/month` | GET | requireCallerForAthlete | verified |
| `/api/academy/my-races` | DELETE,GET,PATCH,POST | gate, resolveVerifiedCaller | verified |
| `/api/academy/programme/publish` | POST | programmeGate | verified |
| `/api/academy/programme` | DELETE,GET,POST,PUT | programmeGate | verified |
| `/api/academy/online/goals/[id]` | DELETE,PATCH | onlineGate, mayManageGoals | verified |
| `/api/academy/online/goals` | GET,POST | onlineGate, mayManageGoals | verified |
| `/api/academy/online/me` | GET | onlineGate | verified |
| `/api/academy/online/season` | GET,PUT | onlineStaffGate | verified |
| `/api/academy/online/track` | PUT | onlineStaffGate | verified |
| `/api/academy/pace-update` | POST | buildCoachTools, notifyPaceUpdate, requireTraineeAccess, reresolveFuturePlans | verified |
| `/api/academy/paces-in-force` | GET | requireSession | verified |
| `/api/academy/packs/[id]/coach` | PUT | packGate (requireStaffCaller) | verified |
| `/api/academy/packs/[id]/people` | POST | packGate (requireStaffCaller) | verified |
| `/api/academy/packs/[id]` | DELETE,PATCH | packGate (requireStaffCaller) | verified |
| `/api/academy/packs` | POST | packGate (requireStaffCaller) | verified |
| `/api/academy/payments` | GET,POST | resolveVerifiedCaller | verified |
| `/api/academy/plan-inputs` | GET | resolveVerifiedCaller | verified |
| `/api/academy/queue` | GET | requireStaffCaller | verified |
| `/api/academy/race-plan` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/academy/read-nudge` | POST | notifyAthlete, requirePackLeader, resolveVerifiedCaller, staff | verified |
| `/api/academy/readiness` | GET | buildCoachTools, requireCallerForAthlete, resolveVerifiedCaller | verified |
| `/api/academy/run-match` | DELETE,GET,PUT | requireTraineeAccess | verified |
| `/api/academy/register` | GET,POST | acceptImported, notifyStaff | allowlisted |
| `/api/academy/registration` | GET,PUT | requireAcademyManager | verified |
| `/api/academy/registrations` | GET | requireAcademyManager | verified |
| `/api/academy/report-preview` | GET | requireAcademyManager | verified |
| `/api/academy/segments` | GET | resolveVerifiedCaller | verified |
| `/api/academy/self-report` | POST | resolveVerifiedCaller | verified |
| `/api/academy/settings` | GET,PUT | requireAcademyManager, requireStaffCaller | verified |
| `/api/academy/stats` | GET | requireStaffCaller | verified |
| `/api/academy/summary` | GET | requireAcademyManager | verified |
| `/api/academy/test-analysis/send` | POST | notifyTestAnalysis, resolveVerifiedCaller | verified |
| `/api/academy/test-analysis` | GET,POST | resolveVerifiedCaller | verified |
| `/api/academy/test-invitation/board` | GET | resolveVerifiedCaller | verified |
| `/api/academy/test-invitation` | GET,PATCH,POST | notifyTestConfirmed, notifyTestInvited, notifyTestOtherTime, resolveVerifiedCaller | verified |
| `/api/academy/test-round` | POST | notifyTestInvited, resolveVerifiedCaller | verified |
| `/api/academy/tests/entry` | GET | resolveVerifiedCaller | verified |
| `/api/academy/tests/watch` | GET | resolveVerifiedCaller | verified |
| `/api/academy/tests` | GET,PATCH,POST | notifyTestApproved, notifyTestSubmitted, resolveVerifiedCaller | verified |
| `/api/academy/threads/inbox` | GET | resolveVerifiedCaller | verified |
| `/api/academy/threads/messages` | GET,POST | notifyAthlete, resolveVerifiedCaller | verified |
| `/api/academy/threads/read` | POST | resolveVerifiedCaller | verified |
| `/api/academy/threads/unhandled/close` | POST | requireStaffCaller | verified |
| `/api/academy/threads/unhandled/settings` | GET,PUT | requireStaffCaller | verified |
| `/api/academy/threads/unhandled` | GET | requireStaffCaller | verified |
| `/api/academy/threads` | POST | resolveVerifiedCaller | verified |
| `/api/academy/today` | GET | requireCallerForAthlete | verified |
| `/api/academy/track-audience` | GET | requireAcademyManager | verified |
| `/api/academy/track-packs` | GET | resolveVerifiedCaller, isAcademyManager | verified |
| `/api/academy/trainee-setup` | GET,PUT | gate, resolveVerifiedCaller | verified |
| `/api/academy/trends` | GET | requireStaffCaller | verified |
| `/api/academy/viewer` | GET | requireSession | verified |
| `/api/academy/week-board` | GET | resolveVerifiedCaller | verified |
| `/api/academy/week-boards` | GET | resolveVerifiedCaller | verified |
| `/api/academy/week-moments/board` | GET | requireAcademyManager | verified |
| `/api/academy/week-moments/mine` | GET | resolveVerifiedCaller | verified |
| `/api/academy/week-moments/read` | POST | resolveVerifiedCaller | verified |
| `/api/academy/week-moments/receipts` | GET | resolveVerifiedCaller | verified |
| `/api/academy/week-moments/send` | DELETE,POST | requireStaffCaller, sendMoment | verified |
| `/api/academy/week-moments` | GET,PUT | requireStaffCaller | verified |
| `/api/academy/week-view` | GET | requireSelfOrTraineeAccess | verified |
| `/api/academy/week-vs-plan` | GET | requireCallerForAthlete | verified |
| `/api/academy/weekly-report/preview` | GET | resolveVerifiedCaller | verified |
| `/api/academy/workout` | GET | resolveVerifiedCaller | verified |
| `/api/academy/workouts` | DELETE,GET,POST | requireSession, requireStaff | verified |
| `/api/academy/zones` | GET,PUT | requireTraineeAccess | verified |
| `/api/account/delete-request` | DELETE,GET,POST | notifyStaff, resolveVerifiedCaller | verified |
| `/api/account/delete` | POST | resolveVerifiedCaller, isFeatureEnabled, notifyStaff | verified |
| `/api/activities/[id]/kudos` | DELETE,GET,POST | notifyFeedInteraction, resolveVerifiedCaller | verified |
| `/api/activities/[id]/pack-result` | PUT | resolveVerifiedCaller, own run only | verified |
| `/api/activities/[id]/lane` | POST | resolveVerifiedCaller | verified |
| `/api/activities/[id]/plan-match` | GET | resolveVerifiedCaller, staff | verified |
| `/api/activities/[id]/share` | GET | resolveVerifiedCaller, admin | verified |
| `/api/activities/analysis` | GET | resolveVerifiedCaller, staff | verified |
| `/api/activities/details` | GET | resolveVerifiedCaller, staff | verified |
| `/api/activities/gpx` | GET | resolveVerifiedCaller | verified |
| `/api/activities/similar` | GET | resolveVerifiedCaller | verified |
| `/api/activities/stream` | GET | resolveVerifiedCaller | verified |
| `/api/activities/strength/week` | GET | resolveVerifiedCaller | verified |
| `/api/activities/strength` | GET | resolveVerifiedCaller | verified |
| `/api/activities` | GET | requireCallerForAthlete | verified |
| `/api/admin/account-join` | DELETE,GET,POST | resolveVerifiedCaller | verified |
| `/api/admin/access/map` | GET | resolveVerifiedCaller | verified |
| `/api/admin/access` | GET,PUT | gate, resolveVerifiedCaller | verified |
| `/api/admin/approve` | POST | notifyAthlete, requireSession | verified |
| `/api/admin/athlete-source` | GET,PATCH | requireSession, requireStaffCaller | verified |
| `/api/admin/badges/[id]` | DELETE,PATCH | requireSession | verified |
| `/api/admin/badges/icon` | POST | requireSession | verified |
| `/api/admin/badges` | POST | requireSession | verified |
| `/api/admin/birthdays/photo` | POST | requireBirthdayAdmin | verified |
| `/api/admin/birthdays` | GET,PUT | requireBirthdayAdmin | verified |
| `/api/admin/celebrations` | GET,PATCH | requireContentStaff | verified |
| `/api/admin/challenges/[id]` | DELETE,PATCH | requireSession | verified |
| `/api/admin/challenges` | GET,POST | requireSession | verified |
| `/api/admin/champions` | DELETE,GET,PATCH,POST | requireContentStaff | verified |
| `/api/admin/cheers/suggestions` | GET | requireApprover | verified |
| `/api/admin/cheers` | POST | publishGate, sendPushLocalized | verified |
| `/api/admin/client-diagnostics` | GET | requireStaffCaller | verified |
| `/api/admin/club-management/people` | GET | resolveVerifiedCaller | verified |
| `/api/admin/club-management` | GET | resolveVerifiedCaller | verified |
| `/api/admin/club-numbers` | GET | resolveVerifiedCaller | verified |
| `/api/admin/club-stories` | DELETE,POST | publishGate, requireContentStaff, sendPushLocalized | verified |
| `/api/admin/club-updates` | GET,PUT | clubUpdatesCaller | verified |
| `/api/admin/club-week/cleanup` | POST | requireStaffCaller (+ admin role) | verified |
| `/api/admin/content/drafts/mine` | GET,POST | requireSession | verified |
| `/api/admin/content/drafts` | GET,POST | gate, notifyAthlete, requireSession | verified |
| `/api/admin/content/post` | GET | requireContentLevel | verified |
| `/api/admin/content/surveys/[id]` | GET,POST | notifySurveyNonResponders, requireApprover, requireContentLevel, staff | verified |
| `/api/admin/content/surveys` | GET | requireContentLevel | verified |
| `/api/admin/content` | GET | requireContentLevel | verified |
| `/api/admin/core-runners/preview` | GET | requireStaffCaller | verified |
| `/api/admin/core-runners` | GET,PUT | notifyAthlete, requireStaff, resolveVerifiedCaller | verified |
| `/api/admin/data-check` | GET | requireStaff | verified |
| `/api/admin/email-health` | GET | requireStaff | verified |
| `/api/admin/entry-queue/nudge` | POST | nudgeOne, requireStaffCaller | verified |
| `/api/admin/entry-queue/remove` | POST | requireStaffCaller | verified |
| `/api/admin/entry-queue` | GET | requireStaffCaller | verified |
| `/api/admin/errors` | GET | resolveVerifiedCaller | verified |
| `/api/admin/files/[id]/confirm` | POST | filesGate | verified |
| `/api/admin/files/[id]/link` | GET | filesGate | verified |
| `/api/admin/files/[id]` | PATCH | filesGate | verified |
| `/api/admin/files/folders` | GET,POST | filesGate | verified |
| `/api/admin/files` | GET | filesGate | verified |
| `/api/admin/files/upload` | POST | filesGate | verified |
| `/api/admin/finance` | GET | resolveVerifiedCaller | verified |
| `/api/admin/finance/remind` | POST | notifyAthlete, resolveVerifiedCaller | verified |
| `/api/admin/finance/unpaid` | GET | resolveVerifiedCaller | verified |
| `/api/admin/finance` | GET | resolveVerifiedCaller | verified |
| `/api/admin/garmin-health` | GET | requireStaff | verified |
| `/api/admin/group-change-requests` | GET,POST | requireStaffCaller | verified |
| `/api/admin/health-declaration` | GET | resolveVerifiedCaller | verified |
| `/api/admin/health-declaration/[athleteId]` | GET | resolveVerifiedCaller | verified |
| `/api/admin/health-declaration/[athleteId]/file` | GET | resolveVerifiedCaller | verified |
| `/api/admin/health-declaration/[athleteId]/review` | POST | resolveVerifiedCaller | verified |
| `/api/admin/hero-photo` | DELETE,POST | resolveVerifiedCaller | verified |
| `/api/admin/join-requests/[id]/decision` | POST | requireSession | verified |
| `/api/admin/join-requests` | GET | requireSession | verified |
| `/api/admin/joiners/in-progress` | GET | joinersGate, requireStaffCaller | verified |
| `/api/admin/joiners/remind` | POST | joinersGate, requireStaffCaller | verified |
| `/api/admin/leads/contact` | GET | resolveVerifiedCaller | verified |
| `/api/admin/leads/touch` | POST | resolveVerifiedCaller | verified |
| `/api/admin/leads` | GET | resolveVerifiedCaller | verified |
| `/api/admin/leavers` | GET | requireStaffCaller | verified |
| `/api/admin/login` | POST | - | allowlisted |
| `/api/admin/manager-home` | GET | resolveVerifiedCaller | verified |
| `/api/admin/member-sources` | GET | requireStaffCaller | verified |
| `/api/admin/members/[id]/acquisition` | GET,PATCH | requireStaffCaller | verified |
| `/api/admin/members/[id]/lifecycle` | GET,POST | requireStaffCaller | verified |
| `/api/admin/mobile-tab-permissions` | GET,PUT | requireSession, requireStaff | verified |
| `/api/admin/move/checks` | POST | requireSession | verified |
| `/api/admin/move` | GET,POST | gate, requireSession, sendPushDetailed | verified |
| `/api/admin/native-min-version` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/admin/needs-you` | GET | requireStaffCaller | verified |
| `/api/admin/no-source` | GET | requireStaffCaller | verified |
| `/api/admin/not-run/message` | POST | requireStaffCaller | verified |
| `/api/admin/not-run` | GET | requireStaffCaller | verified |
| `/api/admin/notifications` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/admin/notifications/image` | POST | requireApprover | verified |
| `/api/admin/notifications` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/admin/onboarding-funnel` | GET | requireSession | verified |
| `/api/admin/overview` | GET | requireStaff | verified |
| `/api/admin/pack-move` | POST | requireStaffCaller | verified |
| `/api/admin/pack-people` | GET | requireStaffCaller | verified |
| `/api/admin/packs-both/goal` | PUT | requireStaffCaller | verified |
| `/api/admin/packs-both` | GET | requireStaffCaller | verified |
| `/api/admin/packs-both/watch` | GET,POST | requireStaffCaller | verified |
| `/api/admin/partner-orders` | GET | resolveVerifiedCaller | verified |
| `/api/admin/people/delete` | POST | requireStaffCaller | verified |
| `/api/admin/people/finish-deletion` | GET,POST | requireStaffCaller | verified |
| `/api/admin/people/password-reset` | POST | requireStaffCaller | verified |
| `/api/admin/people` | GET | requireStaff | verified |
| `/api/admin/perks/[id]` | DELETE,PATCH | requireSession | verified |
| `/api/admin/perks/image` | POST | requireSession | verified |
| `/api/admin/perks` | GET,POST | requireSession, sendPushLocalized | verified |
| `/api/admin/photos-status` | GET | resolveVerifiedCaller | verified |
| `/api/admin/podium/csv` | GET | requireStaffCaller | verified |
| `/api/admin/podium/orders/[id]` | DELETE,PATCH | requireStaffCaller, tellDelivered, tellRunner | verified |
| `/api/admin/podium/products` | POST | requireStaffCaller | verified |
| `/api/admin/podium/receive` | GET,POST | requireStaffCaller | verified |
| `/api/admin/podium` | GET,POST | requireStaffCaller, sendOpenPush | verified |
| `/api/admin/pro/week` | PUT | requireStaffCaller | verified |
| `/api/admin/publish/message` | POST | publishGate, sendPushLocalized | verified |
| `/api/admin/race-live/pull` | POST | requireStaffCaller | verified |
| `/api/admin/push-health` | GET | resolveVerifiedCaller | verified |
| `/api/admin/registrations/approve` | POST | notifyAthlete, requireSession | verified |
| `/api/admin/registrations/to-academy` | GET, POST | requireAcademyManager, requireApprover | verified |
| `/api/admin/registrations/link` | POST | notifyAthlete, requireSession | verified |
| `/api/admin/registrations/resend` | POST | requireSession | verified |
| `/api/admin/registrations` | GET | requireSession | verified |
| `/api/admin/result-approvals/[id]` | GET | approvalGate | verified |
| `/api/admin/result-approvals/decide` | POST | approvalGate | verified |
| `/api/admin/result-approvals` | GET | approvalGate | verified |
| `/api/admin/roles` | GET,POST,PUT | notifyAthlete, resolveVerifiedCaller | verified |
| `/api/admin/scheduled-composer/[id]` | DELETE,PATCH | composerGate | verified |
| `/api/admin/scheduled-composer/preview` | POST | composerGate | verified |
| `/api/admin/scheduled-composer` | GET,POST | composerGate | verified |
| `/api/admin/season/next/open` | POST | requireStaffCaller | verified |
| `/api/admin/season/next` | GET,PUT | requireStaffCaller | verified |
| `/api/admin/send-approvals` | GET | ownerOnly, requireSession | verified |
| `/api/admin/send-approvals/[id]` | POST | ownerOnly, requireSession | verified |
| `/api/admin/signup-queue` | GET,POST | gate, requireSession | verified |
| `/api/admin/signup-search` | POST | resolveVerifiedCaller | verified |
| `/api/admin/signup-twins` | DELETE,GET,POST | resolveVerifiedCaller | verified |
| `/api/admin/sponsors/[id]` | PATCH | clubSponsorsGate | verified |
| `/api/admin/sponsors/logo` | POST | clubSponsorsGate | verified |
| `/api/admin/sponsors` | GET,POST | clubSponsorsGate | verified |
| `/api/admin/status` | GET | requireStaff | verified |
| `/api/admin/super/roles` | POST | resolveVerifiedCaller | verified |
| `/api/admin/store/orders` | GET | resolveVerifiedCaller | verified |
| `/api/admin/store/orders/[id]` | PATCH | resolveVerifiedCaller | verified |
| `/api/admin/store/orders/[id]/email-preview` | GET | resolveVerifiedCaller | verified |
| `/api/admin/store/orders` | GET | resolveVerifiedCaller | verified |
| `/api/admin/store/orders/[id]/history` | GET | resolveVerifiedCaller | verified |
| `/api/admin/store/products` | GET,POST | requireSession | verified |
| `/api/admin/store/products/[id]` | PATCH | requireSession | verified |
| `/api/admin/store/products/image` | POST | requireSession | verified |
| `/api/admin/store/products` | GET,POST | requireSession | verified |
| `/api/admin/stories/person` | DELETE,GET,PATCH | - | verified |
| `/api/admin/stories/testers` | DELETE,POST | requireBirthdayAdmin | verified |
| `/api/admin/stories/upcoming` | GET | - | verified |
| `/api/admin/stories` | GET,PUT | - | verified |
| `/api/admin/strava/webhook-subscribe` | DELETE,GET,POST | resolveVerifiedCaller | verified |
| `/api/admin/surveys` | GET,POST | createAndSendSurvey, publishGate, requireApprover | verified |
| `/api/admin/tab-permissions` | GET,PUT | requireMember, requireSession | verified |
| `/api/admin/tests` | GET,POST | gate, resolveVerifiedCaller | verified |
| `/api/admin/trainee-data-coverage` | GET | resolveVerifiedCaller | verified |
| `/api/admin/usage` | GET | resolveVerifiedCaller | verified |
| `/api/admin/users` | DELETE,GET,PUT | requireStaff, resolveVerifiedCaller | verified |
| `/api/admin/view-as` | GET | requireSession | verified |
| `/api/admin/web-admin/access` | GET | requireStaffCaller | verified |
| `/api/admin/week-summary-default` | GET,PUT | requireStaffCaller | verified |
| `/api/ai-coach/consent` | POST | aiCoachGate | verified |
| `/api/ai-coach` | DELETE,GET,POST | aiCoachGate | verified |
| `/api/athletes` | DELETE,GET,POST,PUT | afterPackMove, notifyPackScheduled, requireSession, requireStaff | verified |
| `/api/athletes/[id]/attendance-weeks` | GET | requireCallerForAthlete, staff | verified |
| `/api/athletes/[id]/availability` | GET,PUT | notifyStaff, resolveVerifiedCaller, staff | verified |
| `/api/athletes/[id]/connections` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/[id]/near-prs` | GET | requireCallerForAthlete, staff | verified |
| `/api/athletes/[id]/pace-at-hr` | GET | requireCallerForAthlete, staff | verified |
| `/api/athletes/[id]/pack-rank` | GET | requireCallerForAthlete, staff | verified |
| `/api/athletes/[id]/pr-trend` | GET | requireCallerForAthlete, staff | verified |
| `/api/athletes/[id]/public` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/[id]/race-forecast` | GET | requireCallerForAthlete, staff | verified |
| `/api/athletes/[id]/quality-pace` | GET | requireCallerForAthlete, staff | verified |
| `/api/athletes/[id]/records/run/[activityId]` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/[id]/runs` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/[id]/stats` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/activities/manual` | POST | checkShoeAlert, requireCallerForAthlete | verified |
| `/api/athletes/avatar` | POST | requireCallerForAthlete | verified |
| `/api/athletes/badges` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/connect` | POST | resolveVerifiedCaller | verified |
| `/api/athletes/discover` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/favorites` | DELETE,GET,POST | requireAthlete | verified |
| `/api/athletes/follow` | DELETE,POST | notifyAthlete, requireCallerForAthlete | verified |
| `/api/athletes/heatmap` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/me/new-record` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/me` | GET,PUT | requireCallerForAthlete | verified |
| `/api/athletes/notification-prefs` | GET,PATCH,PUT | gate, resolveVerifiedCaller | verified |
| `/api/athletes/prs/exclusions` | DELETE,POST | requireCallerForAthlete | verified |
| `/api/athletes/prs` | DELETE,GET,PUT | requireCallerForAthlete, resolveVerifiedCaller, staff | verified |
| `/api/athletes/races` | GET,PATCH | checkAndAwardBadges, resolveVerifiedCaller, staff | verified |
| `/api/athletes/summary` | GET | resolveVerifiedCaller | verified |
| `/api/athletes/update-group` | POST | resolveVerifiedCaller | verified |
| `/api/athletes/volume-history` | GET | resolveVerifiedCaller | verified |
| `/api/athletes` | DELETE,GET,POST,PUT | afterPackMove, notifyPackScheduled, requireSession, requireStaff | verified |
| `/api/athletes/[id]/headline` | GET | resolveVerifiedCaller | verified |
| `/api/attendance` | GET,POST | resolveVerifiedCaller | verified |
| `/api/attendance/checkin` | DELETE,GET,POST | resolveVerifiedCaller | verified |
| `/api/attendance/checkins` | GET | requireStaffCaller | verified |
| `/api/attendance/lineup` | GET | resolveVerifiedCaller | verified |
| `/api/attendance/presence` | PUT | requireStaffCaller | verified |
| `/api/attendance/real` | GET | resolveVerifiedCaller | verified |
| `/api/attendance` | GET,POST | resolveVerifiedCaller | verified |
| `/api/auth/apple` | POST | resolveVerifiedCaller (link only) | allowlisted |
| `/api/auth/athlete-login` | POST | - | allowlisted |
| `/api/auth/claim-login` | POST | - | allowlisted |
| `/api/auth/claim-member/confirm` | POST | - | allowlisted |
| `/api/auth/claim-member` | POST | requireSession | verified |
| `/api/auth/device-token` | POST | requireSession | verified |
| `/api/auth/email-code` | POST | - | allowlisted |
| `/api/auth/install-key` | POST | requireSession | verified |
| `/api/auth/me` | GET | notifyTraineeJoined, requireSession | verified |
| `/api/auth/password` | POST | - | allowlisted |
| `/api/auth/password/forgot` | POST | - | allowlisted |
| `/api/auth/password/link` | POST | - | allowlisted |
| `/api/auth/phone` | GET,POST | requireSession | verified |
| `/api/auth/resolve-role` | POST | - | allowlisted |
| `/api/auth/reviewer` | GET,POST | - | allowlisted |
| `/api/auth/sign-out` | POST | - | allowlisted |
| `/api/auth/silent-session` | POST | - | allowlisted |
| `/api/badges` | GET | requireStaff | verified |
| `/api/birthday-year` | GET | resolveVerifiedCaller, storyAccess | verified |
| `/api/challenges` | GET | resolveVerifiedCaller | verified |
| `/api/chat/group` | PATCH | requireStaffCaller | verified |
| `/api/client-diagnostics` | POST | resolveVerifiedCaller, isFeatureEnabled | verified |
| `/api/client-events` | POST | resolveVerifiedCaller | verified |
| `/api/client-log` | POST | - | allowlisted |
| `/api/club-updates/[id]/react` | POST | clubUpdatesCaller | verified |
| `/api/club-updates/[id]` | DELETE,PATCH | clubUpdatesCaller, mayEdit | verified |
| `/api/club-updates/topics` | GET | clubUpdatesCaller | verified |
| `/api/club-updates` | GET,POST | clubUpdatesCaller, sendUpdatePush | verified |
| `/api/club/champions` | GET | resolveVerifiedCaller | verified |
| `/api/club/records/podium` | GET | resolveVerifiedCaller | verified |
| `/api/club/records` | GET | resolveVerifiedCaller | verified |
| `/api/club/numbers` | GET | resolveVerifiedCaller | verified |
| `/api/club/summary` | GET | resolveVerifiedCaller | verified |
| `/api/club/today` | GET | resolveVerifiedCaller | verified |
| `/api/club/upcoming` | GET | requireMember | verified |
| `/api/coach-space/switch` | GET,PUT | requireSession | verified |
| `/api/coach/athlete/[id]/month` | GET | requireStaffCaller | verified |
| `/api/coach/athlete/[id]/notes/[noteId]` | DELETE,PATCH | requireStaffCaller | verified |
| `/api/coach/athlete/[id]/notes` | GET,POST | requireStaffCaller | verified |
| `/api/coach/compliance-grid` | GET | requireStaffCaller | verified |
| `/api/coach/alerts` | GET | requireStaffCaller | verified |
| `/api/coach/alerts/handled` | POST, DELETE | requireStaffCaller | verified |
| `/api/coach/athlete/[id]` | GET | requireStaffCaller | verified |
| `/api/coach/athlete/[id]/notes/[noteId]` | DELETE,PATCH | requireStaffCaller | verified |
| `/api/coach/athlete/[id]/notes` | GET,POST | requireStaffCaller | verified |
| `/api/coach/health-declaration` | GET | resolveVerifiedCaller | verified |
| `/api/coach/lists` | GET,POST | requireStaff, requireStaffCaller | verified |
| `/api/coach/lists/[id]` | DELETE,PUT | requireStaffCaller | verified |
| `/api/coach/lists` | GET,POST | requireStaff, requireStaffCaller | verified |
| `/api/coach/message` | POST | notifyAthlete, requireStaffCaller | verified |
| `/api/coach/month-summary` | GET | requireStaffCaller | verified |
| `/api/coach/pack-runs` | GET | requireStaffCaller | verified |
| `/api/coach/packs/overview` | GET,POST | requireStaff, requireStaffCaller | verified |
| `/api/coach/pulse` | GET | requireStaffCaller | verified |
| `/api/coach/quiet` | GET | requireStaffCaller | verified |
| `/api/coach/roster` | GET | requireStaffCaller | verified |
| `/api/coach/send-preview` | GET | requireStaffCaller | verified |
| `/api/coach/volume` | GET | requireStaff | verified |
| `/api/coach/workouts` | GET | requireStaffCaller | verified |
| `/api/coach/week-suggestion/[id]/approve` | POST | suggestGate | verified |
| `/api/coach/week-suggestion/[id]` | PUT | suggestGate | verified |
| `/api/coach/week-suggestion` | GET | suggestGate | verified |
| `/api/coach/week-km` | GET | requireStaffCaller | verified |
| `/api/config` | GET | - | allowlisted |
| `/api/content/items` | GET,POST | resolveVerifiedCaller | verified |
| `/api/cron/academy-report` | GET,POST | - | cron |
| `/api/cron/badges` | GET,POST | checkAndAwardBadges | cron |
| `/api/cron/detect` | GET,POST | - | cron |
| `/api/cron/notifications` | GET,POST | notifySurveyNonResponders, sendPushDetailed, sendPushLocalized | cron |
| `/api/cron/partner-orders` | GET,POST | - | cron |
| `/api/cron/photos-mirror` | GET | sendConfirmedAlert | cron |
| `/api/cron/race-live` | GET,POST | - | cron |
| `/api/cron/retention` | GET,POST | - | cron |
| `/api/cron/scheduled-composer` | GET,POST | - | cron |
| `/api/cron/sync` | GET,POST | runScheduledHistoryBackfill | cron |
| `/api/cron/tick` | GET,POST | afterPackMove, dispatchDueTestReminders, dispatchMorningReminders, dispatchScheduledMoments, gateState, notifyAthlete, notifyStaff, reconcileResolvedReports, runPainFollowups, runPendingReminders, runPodiumPushes, runScheduledPlanPublishes, runSessionPhotoFolders, sendDuePolls, sendEveningWatchReminders, sendMeetupReminders, sendPushLocalized, sendSoonReminders | cron |
| `/api/cron/wellness` | GET,POST | - | cron |
| `/api/cron/wellness-west` | GET,POST | - | cron |
| `/api/cron/week-summary-push` | GET | - | cron (fails closed without CRON_SECRET; dry run, sends nothing) |
| `/api/cron/workout-watch` | GET,POST | sendPushLocalized | cron |
| `/api/cron/your-week` | GET | - | cron |
| `/api/dashboard/stats` | GET | requireStaff | verified |
| `/api/dashboard/weekly` | GET | resolveVerifiedCaller | verified |
| `/api/day-report` | GET,POST,DELETE | requireAthlete | verified |
| `/api/day-session/late` | DELETE,POST | requireStaffCaller, sendLatePush | verified |
| `/api/day-session/remove` | GET,POST | requireSession | verified |
| `/api/day-session/second` | GET,PUT,DELETE | requireSession | verified |
| `/api/day-session/watch` | GET,POST | requireSession, startDaySessionSend, watchStatus | verified |
| `/api/day-session/watch/try` | GET,POST,DELETE | requireSession | verified |
| `/api/day-session` | DELETE,GET,PUT | requireSession, sendDaySessionPush | verified |
| `/api/dev/auth-log` | POST | - | allowlisted |
| `/api/dev/run-chat-participants` | GET | requireSession | verified |
| `/api/dev/strava-athletes` | GET | - | allowlisted |
| `/api/dev/test-signin` | POST | - | allowlisted |
| `/api/device/activities` | POST | checkAndAwardBadges, checkAndAwardChallenges, checkShoeAlert, notifyNewRecords, requireDevice | verified |
| `/api/device/deliveries/ack` | POST | notifyAthlete, requireDevice | verified |
| `/api/device/pending-workouts` | GET | requireDevice | verified |
| `/api/device/register` | POST | requireAthlete | verified |
| `/api/device/revoke` | POST | requireAthlete, requireDevice | verified |
| `/api/device/token` | POST | - | allowlisted |
| `/api/easy-week` | GET | requireAthlete | verified |
| `/api/events/[id]/answers` | GET,PUT | resolveVerifiedCaller, staff | verified |
| `/api/events/[id]/cancel` | GET,POST | requireStaffCaller | verified |
| `/api/events/[id]/forecast` | GET | - | allowlisted |
| `/api/events/[id]/pace-groups` | GET,POST,PUT | requireStaff | verified |
| `/api/events/[id]/publish` | POST | requireStaff, sendPushLocalized | verified |
| `/api/events/[id]/register` | DELETE,POST | requireAthlete | verified |
| `/api/events/[id]/registrations` | GET | requireSession | verified |
| `/api/events/[id]` | DELETE,GET,PATCH | optionalCaller, requireSession | verified |
| `/api/events/images` | POST | requireStaff | verified |
| `/api/events/resolve-map-link` | POST | requireSession | verified |
| `/api/events` | GET,POST | optionalCaller, requireSession, sendPushLocalized | verified |
| `/api/events/[id]/rsvp-reminder` | GET | requireStaffCaller | verified |
| `/api/features/[feature]/athletes/[id]` | GET | requireStaffCaller | verified |
| `/api/features/[feature]/enablements` | GET,PUT | requireStaffCaller | verified |
| `/api/features/me` | GET | resolveVerifiedCaller | verified |
| `/api/features/owner` | GET | resolveVerifiedCaller + isSuperUser (not view-as) | owner |
| `/api/features/public` | GET | - | allowlisted |
| `/api/feed/celebrations` | GET | requireSession | verified |
| `/api/feed/comments` | DELETE,GET,POST | notifyFeedInteraction, notifyMentions, requireAthlete, requireSession | verified |
| `/api/feed/highlight` | GET | requireSession | verified |
| `/api/feed/items/[id]/pin` | PATCH | requireStaffCaller | verified |
| `/api/feed/items/[id]` | GET,PATCH | requireAthlete, requireSession | verified |
| `/api/feed/like` | POST | notifyFeedInteraction, requireAthlete | verified |
| `/api/feed/likes` | GET | requireSession | verified |
| `/api/feed/media` | POST | requireAthlete | verified |
| `/api/feed/my-week` | GET | resolveVerifiedCaller | verified |
| `/api/feed/pinned` | GET | requireSession | verified |
| `/api/feed/posts` | DELETE,POST | notifyMentions, requireAthlete, requireSession, sendPushLocalized | verified |
| `/api/feed/session-photos` | GET | requireSession | verified |
| `/api/feed/top` | GET | requireSession (+ each composed route's own gate, run in-process with the caller's headers) | verified |
| `/api/feed` | GET | requireSession | verified |
| `/api/feedback-prompts` | GET | resolveVerifiedCaller | verified |
| `/api/feedback` | DELETE,GET,PATCH,POST,PUT | notifyReportResolved, notifyStaff, requireStaff, resolveVerifiedCaller | verified |
| `/api/feedback-prompts/[activityId]/dismiss` | POST | resolveVerifiedCaller | verified |
| `/api/feedback-prompts` | GET | resolveVerifiedCaller | verified |
| `/api/feedback-question` | GET,PUT | resolveVerifiedCaller (PUT: + mayWriteClubPlan) | verified |
| `/api/feedback` | DELETE,GET,PATCH,POST,PUT | notifyReportResolved, notifyStaff, requireStaff, resolveVerifiedCaller | verified |
| `/api/garmin/activity-details` | GET | resolveVerifiedCaller | verified |
| `/api/garmin/authenticate` | POST | resolveGarminTarget, storeGarminAuth | verified |
| `/api/garmin/push-workouts` | POST | appleCandidates, notifyStaff, pushWeekToAthlete, requireSession | verified |
| `/api/garmin/sso-callback/app` | GET | - | allowlisted |
| `/api/garmin/sso-callback` | GET | - | allowlisted |
| `/api/garmin/sync-activities` | GET,PATCH,POST,PUT | backfillGarminHistory, checkAndAwardBadges, checkAndAwardChallenges, checkShoeAlert, notifyAthlete, notifyMainWorkoutFeedback, notifyNewRecords, notifyTeammatesOfActivity, requireCallerForAthlete, resolveVerifiedCaller | verified |
| `/api/garmin/ticket-auth` | POST | resolveGarminTarget, storeGarminAuth | verified |
| `/api/group-chat/leave` | DELETE,POST | gate, mayEnter, resolveVerifiedCaller | verified |
| `/api/group-chat/messages` | DELETE,PATCH,POST | cleanClientId, gate, mayDelete, mayEdit, notifyAthlete, resolveVerifiedCaller | verified |
| `/api/group-chat/mute` | DELETE,POST,PUT | gate, mayEnter, resolveVerifiedCaller | verified |
| `/api/group-chat/mute` | PUT | resolveVerifiedCaller | verified |
| `/api/group-chat/photos` | GET,POST | resolveVerifiedCaller | verified |
| `/api/group-chat/push-preview` | POST | requireStaffCaller | verified |
| `/api/group-chat/reactions` | DELETE,POST | gate, resolveVerifiedCaller | verified |
| `/api/group-chat` | GET,POST | resolveVerifiedCaller | verified |
| `/api/group-chat/read` | POST | resolveVerifiedCaller | verified |
| `/api/group-chat/search` | GET | resolveVerifiedCaller | verified |
| `/api/group-chat/unread` | GET | resolveVerifiedCaller | verified |
| `/api/groups` | DELETE,GET,POST,PUT | requireSession, requireStaff | verified |
| `/api/groups/leaderboard` | GET | requireMember | verified |
| `/api/groups/standings` | GET | requireMember | verified |
| `/api/groups` | DELETE,GET,POST,PUT | requireSession, requireStaff | verified |
| `/api/health` | GET | - | allowlisted |
| `/api/hero-photo` | GET | requireMember | verified |
| `/api/health-declaration` | GET,POST | memberGate, resolveVerifiedCaller | verified |
| `/api/health-declaration/file` | GET | memberGate, resolveVerifiedCaller | verified |
| `/api/join/groups` | GET | - | allowlisted |
| `/api/join/phone-link` | POST | - | allowlisted |
| `/api/load-sleep` | GET | resolveVerifiedCaller | verified |
| `/api/maintenance` | GET,PUT | requireSession | verified |
| `/api/me/capabilities` | GET | publishGate, requireSession | verified |
| `/api/me/data-source` | PUT | requireAthlete | verified |
| `/api/me/data-sources/disconnect` | GET,POST | requireAthlete | verified |
| `/api/me/data-sources/garmin/password` | POST | afterGarminConnect, requireAthlete | verified |
| `/api/me/data-sources/garmin/sso` | GET | requireAthleteOrPending | verified |
| `/api/me/data-sources/garmin/ticket` | POST | afterGarminConnect, requireAthleteOrPending | verified |
| `/api/me/data-sources/strava` | GET | requireAthlete | verified |
| `/api/me/data-sources/sync` | POST | requireAthlete | verified |
| `/api/me/data-sources` | GET | requireAthlete | verified |
| `/api/me/email` | GET,POST | requireAthlete | verified |
| `/api/me/my-data` | GET,PATCH | resolveVerifiedCaller, mayActFor | verified |
| `/api/me/password` | GET,POST | requireAthlete | verified |
| `/api/me/plan-history` | GET | requireAthlete | verified |
| `/api/me/plan-scores` | GET | resolveVerifiedCaller | verified |
| `/api/me/progress-summary` | GET | resolveVerifiedCaller | verified |
| `/api/me/read-receipts` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/me/story-prefs` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/me/watch/resend` | POST | requireAthlete, resendOwnDay | verified |
| `/api/member-chat/messages` | GET,POST | memberChatGate | verified |
| `/api/member-chat/people` | GET | memberChatGate | verified |
| `/api/member-chat/read` | POST | memberChatGate | verified |
| `/api/member-chat` | GET | memberChatGate | verified |
| `/api/members/search` | GET | resolveVerifiedCaller (+ approved member, 30/min) | verified |
| `/api/moderation/actions` | GET | requireStaffCaller | verified |
| `/api/moderation/block` | DELETE,GET,POST | resolveVerifiedCaller | verified |
| `/api/moderation/report` | GET,PATCH,POST | notifyStaff, requireStaffCaller, resolveVerifiedCaller | verified |
| `/api/moderation/reports` | GET,POST | requireStaffCaller | verified |
| `/api/month-story` | GET | resolveVerifiedCaller | verified |
| `/api/my-watch` | GET,POST | providerFor, pushOwnWeek, requireAthlete | verified |
| `/api/native/auth/refresh` | POST | - | allowlisted |
| `/api/native/storage/program-plans/[folder]/[file]` | GET | - | allowlisted |
| `/api/notifications/approvals` | GET,POST,PUT | gate, gateState, requireSession | verified |
| `/api/notifications/inbox` | GET | resolveVerifiedCaller | verified |
| `/api/notifications/mark-all-read` | POST | readSyncGate, requireSession | verified |
| `/api/notifications/read-state` | GET | readSyncGate, requireSession | verified |
| `/api/notifications/seen` | POST | requireSession | verified |
| `/api/notifications/unread` | GET | resolveVerifiedCaller | verified |
| `/api/notifications` | DELETE,GET,POST,PUT | requireApprover, resolveVerifiedCaller, sendPushLocalized | verified |
| `/api/onboarding/event` | POST | requireSession | verified |
| `/api/onboarding/group-change` | POST | notifyStaff, resolveVerifiedCaller | verified |
| `/api/onboarding/heard` | POST | requireSession | verified |
| `/api/org/overview` | GET | requireAcademyManager | verified |
| `/api/onboarding/notify-email` | GET,POST | announceSignupRequest, gate, requireSession | verified |
| `/api/onboarding/phone-open` | POST | requireSession | verified |
| `/api/onboarding/setup` | POST | resolveVerifiedCaller | verified |
| `/api/onboarding` | GET,POST | requireSession | verified |
| `/api/pace-band/club` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/pace-band/overrides` | GET | resolveVerifiedCaller | verified |
| `/api/pace-band/pack/[id]/members` | GET | resolveVerifiedCaller | verified |
| `/api/pace-band/pack/[id]` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/pace-band/trainee/[id]/last-runs` | GET | resolveVerifiedCaller | verified |
| `/api/pace-band/trainee/[id]` | PUT | resolveVerifiedCaller | verified |
| `/api/pace-band` | GET | resolveVerifiedCaller | verified |
| `/api/pack-page` | GET | resolveVerifiedCaller | verified |
| `/api/pack-stories` | GET | requireSession | verified |
| `/api/packs/[id]/attendance/history` | GET | requirePackLeader | verified |
| `/api/packs/[id]/attendance` | GET,POST | requirePackLeader | verified |
| `/api/packs/[id]/home` | GET | requirePackLeader | verified |
| `/api/packs/[id]/leader-status` | GET | requirePackLeader | verified |
| `/api/packs/[id]/newcomers` | GET,PATCH,POST | resolveVerifiedCaller + the current leader of this pack | verified |
| `/api/packs/[id]/evening-map` | GET | resolveVerifiedCaller | verified |
| `/api/packs/[id]/leaders` | GET,POST | requireStaffCaller | verified |
| `/api/packs/[id]/moments/[mid]/send` | POST | requirePackLeader | verified |
| `/api/packs/[id]/cheer` | DELETE,POST | resolveVerifiedCaller | verified |
| `/api/packs/[id]/pace-range` | GET,PUT | resolveVerifiedCaller + a leader of this pack, or staff | verified |
| `/api/packs/[id]/pace-view` | GET | resolveVerifiedCaller | verified |
| `/api/packs/[id]/pain-answers` | GET | resolveVerifiedCaller | verified |
| `/api/packs/[id]/week-aggregate` | GET | resolveVerifiedCaller | verified |
| `/api/packs/[id]/week-summary` | GET | requireStaffCaller | verified |
| `/api/packs/mine` | GET | resolveVerifiedCaller | verified |
| `/api/pain-reports/[id]/checkin` | POST | - | verified |
| `/api/pain-reports/[id]/close` | POST | - | verified |
| `/api/pain-reports/[id]/followup` | GET,POST | - | verified |
| `/api/pain-reports/[id]/reply` | POST | notifyAthlete | verified |
| `/api/pain-reports/[id]` | GET,PATCH | - | verified |
| `/api/pain-reports/followups` | GET | resolveVerifiedCaller | verified |
| `/api/pain-reports/recipients` | GET | resolveVerifiedCaller | verified |
| `/api/pain-reports` | GET,POST | notifyStaff, resolveVerifiedCaller, sendPainAlert | verified |
| `/api/parse-workout` | POST | requireSession | verified |
| `/api/patrick/answer` | POST | requirePatrickOwner (resolveVerifiedCaller, super user only) | verified |
| `/api/patrick/inbox` | POST | requirePatrickOwner (resolveVerifiedCaller, super user only) | verified |
| `/api/patrick/messages` | GET | requirePatrickOwner (resolveVerifiedCaller, super user only) | verified |
| `/api/patrick/state` | GET | requirePatrickOwner (resolveVerifiedCaller, super user only) | verified |
| `/api/patrick/worker/claim` | GET,POST | patrickWorkerGate (patrick_worker_keys SHA-256) | worker-key |
| `/api/patrick/worker/say` | POST | patrickWorkerGate (patrick_worker_keys SHA-256) | worker-key |
| `/api/patrick/worker/snapshot` | POST | patrickWorkerGate (patrick_worker_keys SHA-256) | worker-key |
| `/api/perks/core` | GET | resolveVerifiedCaller | verified |
| `/api/perks` | GET | resolveVerifiedCaller | verified |
| `/api/photos/albums/photos` | GET | requireMember | verified |
| `/api/photos/albums` | GET | requireMember | verified |
| `/api/photos` | GET | verifyRequest | verified |
| `/api/photos/browse` | GET | resolveVerifiedCaller | verified |
| `/api/photos` | GET | verifyRequest | verified |
| `/api/photos/browse/folder` | GET | requireMember | verified |
| `/api/photos/browse/img` | GET | - | allowlisted |
| `/api/photos/browse/video` | GET | - | allowlisted |
| `/api/photos/browse` | GET | resolveVerifiedCaller | verified |
| `/api/photos/clusters` | POST | verifyRequest | verified |
| `/api/photos/drive-dates` | GET | verifyRequest | verified |
| `/api/photos/enroll-selfie` | POST | sendPushToSubscriptions, verifyRequest | verified |
| `/api/photos/folder-meta` | PATCH | requireSession | verified |
| `/api/photos/import` | POST | verifyRequest | verified |
| `/api/photos/label` | DELETE,POST | verifyRequest | verified |
| `/api/photos/likes/mine` | GET | tagsGate | verified |
| `/api/photos/likes` | DELETE,GET,POST | tagsGate | verified |
| `/api/photos/notify-import` | POST | sendPushToSubscriptions, verifyRequest | verified |
| `/api/photos/process` | POST | verifyRequest | verified |
| `/api/photos/selfie-url` | GET | verifyRequest | verified |
| `/api/photos/session` | GET | resolveVerifiedCaller | verified |
| `/api/photos/tags/approve` | POST | tagsGate | verified |
| `/api/photos/tags/mine` | GET | tagsGate | verified |
| `/api/photos/tags` | DELETE,GET,POST | tagsGate | verified |
| `/api/photos/uploads` | DELETE,GET,PATCH,POST | requireMember, requireStaffCaller | verified |
| `/api/photos/video-timing` | POST | requireMember | verified |
| `/api/photos` | GET | verifyRequest | verified |
| `/api/ping` | GET | - | allowlisted |
| `/api/plan-builder/config` | GET,PUT | staff | verified |
| `/api/plan-builder/deadline` | GET,PUT | staff | verified |
| `/api/plan-builder/group-week` | DELETE,GET,POST,PUT | gate (group-week-gate: staff, switch, own trainees) | verified |
| `/api/plan-builder/parse-jobs/[id]` | DELETE,GET | staff | verified |
| `/api/plan-builder/parse-jobs` | GET,POST | runParseJob, staff | verified |
| `/api/plan-builder/weeks/[week]/begin` | POST | gate | verified |
| `/api/plan-builder/weeks/[week]/copy-last` | POST | gate | verified |
| `/api/plan-builder/weeks/[week]/draft` | DELETE | gate | verified |
| `/api/plan-builder/weeks/[week]/lock` | DELETE,POST | gate | verified |
| `/api/plan-builder/weeks/[week]/publish` | POST | gate, publishVersion | verified |
| `/api/plan-builder/weeks/[week]/push` | GET,POST | gate, retryPush | verified |
| `/api/plan-builder/weeks/[week]/release-request` | POST | gate, requestRelease | verified |
| `/api/plan-builder/weeks/[week]/unpublish` | POST | gate | verified |
| `/api/plan-builder/weeks/[week]` | GET,PUT | gate | verified |
| `/api/plan-execution` | GET | resolveVerifiedCaller, staff | verified |
| `/api/plans/[planId]/clipboards` | POST | requireSession | verified |
| `/api/plans/[planId]/matches` | GET,PUT | requireSession | verified |
| `/api/plans/[planId]/sent-days` | GET | requireSession | verified |
| `/api/plans/history` | GET | requireStaff | verified |
| `/api/plans/import-program` | POST | requireSession + isSuperUser | owner |
| `/api/plans/nutrition` | DELETE,GET,POST | requireSession, requireStaff | verified |
| `/api/plans/reimport` | POST | requireSession + isSuperUser | owner |
| `/api/plans/story` | GET | resolveVerifiedCaller | verified |
| `/api/plans/sync-from-program` | POST | requireSession | verified |
| `/api/plans/training` | DELETE,GET,POST | requireSession, requireStaff | verified |
| `/api/plans/verify` | GET | requireSession | verified |
| `/api/plans/watch-status` | GET | planWatchStatus, requireSession | verified |
| `/api/plans/week` | GET | requireTraineeAccess, resolveVerifiedCaller | verified |
| `/api/plans/weeks` | GET | requireMember | verified |
| `/api/plans` | DELETE,GET,POST,PUT | requireSession, tellWeekAdmins | verified |
| `/api/podium` | GET,PUT | gate, resolveVerifiedCaller, tellRunner | verified |
| `/api/practice-videos` | GET,PUT | requireApprover, requireMember | verified |
| `/api/pro/week` | GET | resolveVerifiedCaller | verified |
| `/api/pro/white-papers/[id]` | DELETE | whitePapersGate | verified |
| `/api/pro/white-papers` | GET,POST | whitePapersGate | verified |
| `/api/program-weeks` | GET,POST | requireSession | verified |
| `/api/public/current-plan` | GET | - | allowlisted |
| `/api/public/groups` | GET | - | allowlisted |
| `/api/public/manifest` | GET | - | allowlisted |
| `/api/public/qr` | GET | - | allowlisted |
| `/api/public/join/code` | POST | - | allowlisted |
| `/api/public/join/correct` | POST | - | allowlisted |
| `/api/public/join/mine` | POST | requireSession | verified |
| `/api/public/join/password` | POST | - | allowlisted |
| `/api/public/join/request` | POST | notifyStaff | allowlisted |
| `/api/public/join/status` | POST | - | allowlisted |
| `/api/public/join/verify` | POST | - | allowlisted |
| `/api/public/signup/status` | POST | - | allowlisted |
| `/api/public/signup` | POST | notifyStaff | allowlisted |
| `/api/public/stats` | GET | - | allowlisted |
| `/api/push/health` | GET | requireCallerForAthlete | verified |
| `/api/push/receipt` | POST | - | allowlisted |
| `/api/push/subscribe` | POST | requireCallerForAthlete | verified |
| `/api/push/targets` | GET | requireMember | verified |
| `/api/push/test` | POST | requireCallerForAthlete, sendPushLocalized | verified |
| `/api/push/unsubscribe` | POST | resolveVerifiedCaller | verified |
| `/api/quality-session/days` | GET | requireSession | verified |
| `/api/quality-session/photos/approve` | POST | approveSessionPhotos, requireContentLevel | verified |
| `/api/quality-session/photos/import` | POST | requireSession | verified |
| `/api/quality-session/photos/status` | GET,PATCH | requireContentLevel | verified |
| `/api/quality-session/photos` | DELETE,GET,POST | gate, publishSessionPhotos, requireSession | verified |
| `/api/quality-session/plan-days` | GET,PUT | requireSession | verified |
| `/api/quality-session` | GET,POST,PUT | notifyAthlete, requireSession | verified |
| `/api/quality-summary` | GET | resolveVerifiedCaller, mayWriteClubPlan | verified |
| `/api/race-live/[eventId]/config` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/entries` | PUT | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/link` | GET | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/livetrack-test` | POST | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/manual` | POST | requireStaffCaller | verified |
| `/api/race-live/[eventId]/map` | PUT | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/official-backfill` | POST | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/official-results` | POST | requireStaffCaller | verified |
| `/api/race-live/[eventId]/position` | DELETE,POST | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/preflight` | GET | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/results-v2` | GET | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/results` | GET | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/settings` | GET,PUT | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/start` | GET,PUT | requireStaffCaller | verified |
| `/api/race-live/[eventId]/status` | GET | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]/watch-link` | PUT | resolveVerifiedCaller | verified |
| `/api/race-live/[eventId]` | GET | resolveVerifiedCaller | verified |
| `/api/records/champions` | GET | recordsGate | verified |
| `/api/records/privacy` | PATCH | resolveVerifiedCaller | verified |
| `/api/records/progress` | GET | recordsGate | verified |
| `/api/records/weekly` | GET | recordsGate | verified |
| `/api/release/approved` | GET | - | allowlisted |
| `/api/reminder-config` | GET,PUT | requireApprover, resolveVerifiedCaller | verified |
| `/api/run-chat/[chatId]/ai` | POST | requireSession | verified |
| `/api/run-chat/[chatId]/plan` | POST | requireSession | verified |
| `/api/run-chat/laps` | GET | requireSession | verified |
| `/api/run-chat/token` | POST | requireSession | verified |
| `/api/run-chat` | DELETE,POST | requireSession | verified |
| `/api/runs/meetups/[id]/wa` | GET | requireAthlete | verified |
| `/api/runs/meetups/[id]` | GET,PATCH,POST | cancelRun, notifyAthlete, requireAthlete, requireMember | verified |
| `/api/runs/meetups/group-runs` | GET | requireAthlete, requireMember | verified |
| `/api/runs/meetups/hide` | POST | requireAthlete | verified |
| `/api/runs/meetups/pin-check` | POST | requireAthlete | verified |
| `/api/runs/meetups/requests` | DELETE,PATCH,POST | notifyAthlete, requireAthlete | verified |
| `/api/runs/meetups` | DELETE,GET,POST | cancelRun, notifyAthlete, requireAthlete, requireMember | verified |
| `/api/search` | GET | resolveVerifiedCaller | verified |
| `/api/season/next/answer` | POST | resolveVerifiedCaller | verified |
| `/api/season/next` | GET | resolveVerifiedCaller | verified |
| `/api/sentry/alert-hook` | POST | - | allowlisted |
| `/api/setup` | GET,PATCH | resolveVerifiedCaller | verified |
| `/api/shelters` | GET | requireMember | verified |
| `/api/shoes` | DELETE,GET,PATCH,POST | checkShoeAlert, requireCallerForAthlete | verified |
| `/api/social/folders` | GET,PATCH,POST | createFolderNow, gate, requireSession | verified |
| `/api/sponsors/benefits` | GET | resolveVerifiedCaller | verified |
| `/api/sponsors/manage/[id]` | DELETE,PATCH | sponsorStaffGate, requireStaffCaller | verified |
| `/api/sponsors/manage` | GET,POST | sponsorStaffGate, requireStaffCaller | verified |
| `/api/sponsors` | GET | resolveVerifiedCaller | verified |
| `/api/staff/attention` | GET | resolveVerifiedCaller | verified |
| `/api/staff/easy-week` | GET,POST | resolveVerifiedCaller | verified |
| `/api/staff/injured-pack` | GET,POST | resolveVerifiedCaller | verified |
| `/api/staff/personal-workout` | POST | requireSession | verified |
| `/api/store/orders` | GET,POST | notifyStaff, requireCallerForAthlete | verified |
| `/api/store/products` | GET | - | allowlisted |
| `/api/stories/annual` | GET | resolveVerifiedCaller, storyAccess | verified |
| `/api/stories/birthday` | GET | resolveVerifiedCaller | verified |
| `/api/stories/mark` | POST | resolveVerifiedCaller | verified |
| `/api/stories/weekly` | GET | resolveVerifiedCaller | verified |
| `/api/strava/account-check` | GET | requireCallerForAthlete | verified |
| `/api/strava/callback` | GET | - | allowlisted |
| `/api/strava/disconnect` | POST | requireCallerForAthlete | verified |
| `/api/strava/sync-activities` | PATCH,POST | checkAndAwardBadges, checkAndAwardChallenges, checkShoeAlert, notifyMainWorkoutFeedback, notifyNewRecords, notifyTeammatesOfActivity, requireCallerForAthlete, resolveVerifiedCaller | verified |
| `/api/strava/webhook` | GET,POST | - | allowlisted |
| `/api/strava` | GET | requireCallerForAthlete | verified |
| `/api/surveys/[id]/by-pack` | GET | requireStaff | verified |
| `/api/surveys/[id]/respond` | POST | resolveVerifiedCaller | verified |
| `/api/surveys/[id]` | GET | resolveVerifiedCaller | verified |
| `/api/surveys/open` | GET | resolveVerifiedCaller | verified |
| `/api/tours/switch` | GET,PUT | requireSession | verified |
| `/api/tours` | GET,POST | requireAthlete | verified |
| `/api/u21/contact` | POST | - | allowlisted |
| `/api/u21/contact/requests` | GET | u21ContactGate, resolveVerifiedCaller | verified |
| `/api/u21/contact/requests/[id]` | DELETE,PATCH | u21ContactGate, resolveVerifiedCaller | verified |
| `/api/u21/move` | DELETE,POST | resolveVerifiedCaller, isAcademyManager | verified |
| `/api/u21/register` | POST | - | allowlisted |
| `/api/u21/registrations` | GET | resolveVerifiedCaller | verified |
| `/api/version` | GET | - | allowlisted |
| `/api/watch/changes` | GET, POST | requireContentStaff | verified |
| `/api/watch/preview` | POST | requireSession, requireTraineeAccess | verified |
| `/api/weather/at` | GET | requireMember | verified |
| `/api/webhooks/resend` | POST | - | allowlisted |
| `/api/week-setup/done` | POST | requireStaffCaller, tellWeekAdmins | verified |
| `/api/week-setup/override` | PUT | requireStaffCaller | verified |
| `/api/week-setup/owners` | PUT | requireStaffCaller | verified |
| `/api/week-setup/polls` | DELETE,POST | gate, publishPoll, requireStaffCaller | verified |
| `/api/week-setup/skip` | POST | requireStaffCaller | verified |
| `/api/week-setup/watches` | GET | requireStaffCaller | verified |
| `/api/week-setup` | GET | loadWeek, requireStaffCaller | verified |
| `/api/week-story` | GET,PATCH | resolveVerifiedCaller | verified |
| `/api/week-summary/settings` | DELETE,GET,PUT | resolveVerifiedCaller | verified |
| `/api/week-summary` | GET | resolveVerifiedCaller | verified |
| `/api/week-story/card` | GET | resolveVerifiedCaller | verified |
| `/api/week-story/compare` | GET | resolveVerifiedCaller | verified |
| `/api/week-story` | GET,PATCH | resolveVerifiedCaller | verified |
| `/api/wellness` | GET | requireSession | verified |
| `/api/whats-new` | DELETE,GET,PATCH,POST | requireStaffCaller, resolveVerifiedCaller | verified |
| `/api/workout-feedback/[id]/messages` | GET,POST | notifyAthlete, resolveVerifiedCaller | verified |
| `/api/workout-feedback/[id]` | DELETE | resolveVerifiedCaller | verified |
| `/api/workout-feedback/handled` | POST | resolveVerifiedCaller | verified |
| `/api/workout-feedback/reply` | PATCH,POST | notifyAthlete, resolveVerifiedCaller | verified |
| `/api/workout-feedback` | GET,POST | notifyAthlete, notifyStaff, requireCallerForAthlete, requireStaffCaller | verified |
| `/api/workout-shares/[id]/respond` | POST | shareGate | verified |
| `/api/workout-shares` | GET,POST | shareGate | verified |
| `/api/workouts/library` | GET,POST | requireStaff | verified |
| `/api/youth/messages` | GET,POST | youthMessagesGate, resolveVerifiedCaller | verified |
| `/api/youth/registrations/[id]/approve` | POST | coachQueueGate, resolveVerifiedCaller | verified |
| `/api/youth/registrations/[id]/hold` | POST | coachQueueGate, resolveVerifiedCaller | verified |
| `/api/youth/registrations` | GET | coachQueueGate, resolveVerifiedCaller | verified |
