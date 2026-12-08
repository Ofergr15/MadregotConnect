# Routes with no caller identification — 2026-12-02

Scope: every exported handler under `src/app/api/**/route.ts` on `main` @ `ccd08a689`. The
question is "does this handler, by itself, refuse an anonymous caller?", not "does
the file mention a gate". `routeAuthInventory.test.ts` works per **file**. A file whose
POST is gated passes even if its GET is open. That is how most of the rows below
went unnoticed.

How it was checked: a syntax-tree walk of each `GET/POST/PUT/PATCH/DELETE` export,
following same-file helpers. It looked for a call to `resolveVerifiedCaller` /
`requireSession` / `requireMember` / `requireStaff*` / a domain wrapper over them
(`loadPain`, `requireTraineeAccess`, `requireContentLevel`, `clubUpdatesCaller`, …), a
`CRON_SECRET` bearer check, a device or action token, or a signature. Handlers whose
gate only runs on some branches (`if (athleteId) { resolveVerifiedCaller … }`) were
listed and read by hand. 719 handlers in 498 files.

**Headline: no handler on main lets an anonymous caller write into a member's data.**
Every write handler without a verified caller is a sign-up form, a login step, a
device/OAuth/webhook/cron with its own credential, or dev-only. Those are listed
below. The real exposure was **anonymous reads of personal or club data**, in GET
handlers that sit next to a gated write in the same file. The five worst are closed
in this PR.

The two routes the owner named:
- `/api/badges`: GET only, the badge **catalog** (names, icons, rules). It writes
  nothing and holds nothing athlete-specific. Public by design (allowlisted).
- `/api/pain-reports/[id]/reply` POST: gated. `loadPain(request, id, 'staff')` in
  `../load.ts` calls `resolveVerifiedCaller` and then `callerMaySeePain`, and only that
  runner's staff get through. A grep for the gate name in `route.ts` misses it because
  the gate lives in the sibling file.

## Ranked: what an anonymous caller could do (top 10)

| # | Method · path | Anonymous caller could… | Callers | Status |
|---|---|---|---|---|
| 1 | GET `/api/academy/benchmarks` | read every approved benchmark result: runner **name, athlete id, time, notes, submitted_by** | `ProfileBest`, `AcademyResults` (two used a bare `fetch` with no session); native (`IOS_AUDIT`: member) | **Fixed: member** (`resolveVerifiedCaller` up front). The two bare fetches now send `apiHeaders()` |
| 2 | POST `/api/onboarding/event` | insert any number of `onboarding_events` rows (no rate limit). With an invite token, the rows are filed under that athlete | `lib/onboarding/track.ts`, called **before sign-in** on the join flow | **Not fixed.** The pre-login caller is legit, so a member gate would break it. Needs a per-IP limiter like `client-log` (`allowClientLog`) |
| 3 | GET `/api/surveys/[id]` | read the whole `surveys` row, including **`created_by` = the creating staff member's email** | survey page, `SurveyVote` (push deep link, may arrive with a stale session) | **Fixed: `created_by` is never returned.** The session-less survey itself stays (deliberate, see the route comment). No client read the field; staff get it from `admin/content` |
| 4 | GET `/api/plans/training` | read the coach's whole training-plan library (`select('*')`) | member route (`memberRouteLatency` bench); no anonymous caller | **Fixed: `requireMember`** |
| 5 | GET `/api/plans/nutrition` | same, nutrition plans | same | **Fixed: `requireMember`** |
| 6 | GET `/api/academy/workouts` | read the academy workout library | `AcademyPlanComposer` only, a staff screen whose POST/DELETE were already staff | **Fixed: staff** (the file's own `requireStaff`, same as its writes). The composer fetch now sends `bearerHeaders(false)` |
| 7 | GET `/api/program-weeks` | list the club program weeks and their PDF URLs | many in-app screens (`useApi`, authed), native (Bearer, `ios-routes.json`), staff `plan/new` (bare fetch) | Open. Next candidate for `requireMember`. The bare fetch in `dashboard/plan/new` must send headers first |
| 8 | POST `/api/join/phone-link` | with an invite token, make the server email that member a phone link (2-minute cooldown) | `ContinueOnPhone` | Own auth (invite token). Acceptable |
| 9 | GET/POST `/api/cron/partner-orders`, GET `/api/cron/photos-mirror` | run the job **if `CRON_SECRET` is unset**: the check is `if (cronSecret && …)`, which fails open | Vercel cron | Own auth. Safe while prod has the secret. Should be `if (!secret \|\| …)` like `cron/race-live` |
| 10 | GET `/api/admin/mobile-tab-permissions` | read the role → mobile-tab matrix | settings page (admin), bare fetch | Open, low: configuration, no personal data. Its PUT is staff |

Also open, low (club configuration, no personal data): GET `/api/reminder-config`
(practice days + hour; many `useApi` callers and native), GET `/api/practice-videos`.
Both have approver-gated PUTs in the same file.

## Every write handler without a verified caller

"Who calls it" is the web app (grep of `src/`, excluding `src/app/api`) and native
(`docs/contracts/ios-routes.json` plus `origin/u21-native` / `native-ios`, read-only).
Native sends `Authorization: Bearer <JWT>` on every club call
(`ios/Madregot/Core/Networking/AuthorizedGet.swift`).

### Public forms and beacons (no identity possible: the caller is not signed in yet)

| Method · path | Who calls it | Anonymous caller can… | Guard |
|---|---|---|---|
| POST `/api/public/signup` | `/register`, `JoinFlow` | insert a `signup_requests` row | 5/min per key + 40/min per IP |
| POST `/api/public/signup/status` | the post-signup waiting step (`lib/onboarding/signup-status.ts`) | read their own request's status, mint a member session once approved | id + per-request secret, rate-limited |
| POST `/api/academy/register` | `/academy-register` | submit an academy application | rate limit + dedupe (allowlisted `public-form`) |
| POST `/api/u21/register` | `/u21` | submit a U21 application | env guard, flag, 10/min per IP, bot trap, per-email cap |
| POST `/api/onboarding/event` | `lib/onboarding/track.ts` | insert onboarding analytics rows; with an invite token, attributed to that athlete | **none** (see #2 above) |
| POST `/api/client-log` | `lib/client-log.ts` | write one line to the server log | per-IP limit, size cap, secrets redacted; session optional |
| POST `/api/push/receipt` | `sw.ts` | stamp `last_success_at` / `shown_at` on a subscription **whose endpoint it already knows** | endpoint-as-credential, per-IP limit, size cap |
| POST `/api/join/phone-link` | `ContinueOnPhone` | trigger a phone-link email to the token's member | invite token, 2-minute cooldown |

### Own auth: login, device, OAuth, webhook

| Method · path | Who calls it | Credential |
|---|---|---|
| POST `/api/auth/email-code` | `/welcome`, `EmailCodeSheet`, native | emailed one-time code, send/attempt caps |
| POST `/api/auth/claim-login` | `/`, `/welcome` | PKCE verifier for a parked Strava login (`login_handoffs`) |
| POST `/api/auth/claim-member/confirm` | `/claim/[token]` | claim token |
| POST `/api/auth/resolve-role` | `/auth/resolve`, feed | Supabase JWT via `auth.getUser` |
| POST `/api/auth/silent-session` | `lib/auth/silent-reauth.ts` | `mc_device` HMAC cookie |
| POST `/api/auth/reviewer` | App Review login | reviewer password, attempt-capped |
| POST `/api/auth/apple` | native Sign in with Apple | Apple identity token (`verifyAppleIdentityToken`) |
| POST `/api/auth/sign-out` | `lib/auth/sign-out.ts` | none needed: only clears the caller's own cookie |
| POST `/api/auth/athlete-login` | nobody | none: answers 410 Gone |
| POST `/api/admin/login` | `/`, `/admin/login` | admin password |
| POST `/api/native/auth/refresh` | native | Supabase refresh token |
| POST `/api/device/token` | Watch | device refresh token (rotated) + `status = 'active'` |
| GET `/api/strava/callback` | Strava OAuth redirect | OAuth code + signed, reserved link state |
| GET `/api/garmin/sso-callback`, `/app` | Garmin SSO redirect | Garmin ticket + link state |
| POST `/api/strava/webhook` | Strava | `subscription_id` check, identical `{}` answer (#386) |
| POST `/api/webhooks/resend` | Resend | svix HMAC signature |
| GET/POST `/api/cron/*` (11 routes) | Vercel cron | `Bearer CRON_SECRET` (two fail open when unset, see #9) |

### Dev only (403/404 in production)

POST `/api/dev/auth-log`, POST `/api/dev/test-signin`, GET `/api/dev/strava-athletes`.

### Reads with a side effect

GET `/api/events/[id]/forecast` makes an outbound Open-Meteo call per uncached venue.
The result goes into an in-process cache, coalesced, with a 5 s timeout. Nothing is
written to the database. Public by design (allowlisted).

## Follow-ups not done here

1. Rate-limit POST `/api/onboarding/event` per IP (#2).
2. Gate GET `/api/program-weeks` with `requireMember` after the bare fetch in `dashboard/plan/new` sends headers (#7).
3. Change `cron/partner-orders` and `cron/photos-mirror` to fail closed (#9).
4. Make `routeAuthInventory.test.ts` check per **handler**, not per file, so a new open GET
   next to a gated POST fails CI. Today it flags none of them.
