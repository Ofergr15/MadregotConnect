# Garmin 429 on new connects (30.12) — investigation note

1. **Which call:** `GET connectapi.garmin.com/oauth-service/oauth/preauthorized` (server step `oauth_preauthorized`), NOT the consumer-key file and NOT `exchange/user/2.0`. Sentry MADREGOT-WEB-K (server, 17 events since 19.12, last 30.12 17:09 UTC, tag `garmin_step=oauth_preauthorized`, `garmin_status=429`, Vercel region fra1) is the same trace as the app's MADREGOT-IOS-3W; the app's tag "exchange" is only its own label for the whole ticket step.
2. **How it surfaces:** the route answers 429 `garmin_busy` (`retryAfter` 60, `askedGarmin: true`, `garminRetryAfterSec` when Garmin gave one) and trips the per-instance 60 s brake; the app shows `garmin_429`. A 1-per-member-per-hour Sentry event.
3. **Why:** Garmin limits by source IP (auth-guard.ts, item 99) and every connect leaves from Vercel's shared egress. Volume is small (17 events in 11 days, 2 members), so this is Garmin throttling our egress range, not our own burst. Server retries cannot cure it, and a retry of `preauthorized` was already tried and only extended the block (auth-mfa.ts, `retryOn429`).
4. **Existing members:** not affected by this. The 429s seen are on `preauthorized`, a call only a new sign-in makes; token refresh and the activity sync use the stored token and `exchange`/data calls, and no 429 for them appears in Sentry in 14 days. (If the egress range is throttled harder, those could follow: watch `garmin_status:429`.)
5. **Done here (commit on server/fields-30-12):** the OAuth consumer file is read once per instance (6 h, a held copy used if a later read fails) instead of on every connect: one outbound hop fewer, one failure mode fewer. It does not stop the 429.
6. **Not done, needs a decision:** (a) the real fix is to make the `preauthorized` call from the member's phone (a residential IP, not our shared one) and send the OAuth1 token to the server for the exchange: an app change, and it moves a Garmin credential step back through the client, which the 2026-11-21 narrowing removed — owner's call. (b) try `export const preferredRegion` for the ticket route only, to leave from another egress pool (an experiment, needs a deploy and a watch). (c) a brake shared across instances (app_settings row) instead of per-instance memory: stops the other instances from also asking during the block; small gain at this volume.
7. **For the launch event (Fri 1.1):** the members who hit 429 get the existing "try again in a bit, it is not your password" state; with many people connecting at once the throttle is likely to bite — decide (a) or (b) before then, or keep a staff-assisted path ready.

## Option (a), built (30.12): the app makes `preauthorized`, the server only exchanges

`POST /api/me/data-sources/garmin/ticket` (same gate: the member's own session, a waiting join request included) now accepts, instead of `ticket`:
```json
{ "oauth1": { "oauth_token": "…", "oauth_token_secret": "…", "mfa_token": "…", "mfa_expiration_timestamp": "…", "domain": "garmin.com" }, "timeZone": "Asia/Jerusalem" }
```
- `oauth1` = the answer of `GET https://connectapi.garmin.com/oauth-service/oauth/preauthorized?ticket=ST-…&login-url=<the return URL>&accepts-mfa-tokens=true` parsed from its query string, signed with the consumer key in https://thegarth.s3.amazonaws.com/oauth_consumer.json (User-Agent `com.garmin.android.apps.connectmobile`). Only `oauth_token` and `oauth_token_secret` are required; the other three are optional. Each value: 1-512 characters of `A-Za-z0-9._~+/=:%-`. Other keys are dropped; a malformed one is a 400.
- Send `oauth1` OR `ticket` (the old path, unchanged, for older builds and as the fallback). With both, the ticket path is used.
- Success: `200 { ok: true, status, watchResent }`, exactly as the ticket path. The server does `exchange/user/2.0`, stores the credential encrypted as before, and sends the waiting workouts.
- Errors (same bodies as the ticket path): `400 { error: "invalid oauth1" }` (nothing was asked of Garmin); `401 garmin_rejected` (Garmin refused the token: sign in again); `429 garmin_busy { retryAfter, askedGarmin, garminRetryAfterSec? }` (from the exchange: show the same "try in a bit, not your password" state; `askedGarmin: false` = our own 60 s brake, Garmin not asked); `502 garmin_unreachable`; `500 save_failed`; `403 account_not_active`.
- A 429 from the phone's own `preauthorized` call never reaches us: the app shows the same busy state and may try again later; do not send us the ticket then (it would hit the same limit from our address). The ticket is single-use: if the app's preauthorized call succeeded but our exchange failed, the `oauth1` token can be sent again (it is not a ticket).
- The token and secret are never logged, reported to Sentry, stored in a trace or returned (pinned by `connectFailureTrace.test.ts`). Exposure: none new. It is the member's own credential for their own Garmin account, sent over the same authenticated route that took the ticket; the consumer key is public.

## Option (a2): the phone makes the exchange too (30.12 evening)

Garmin also limits `exchange/user/2.0` from our address (Sentry MADREGOT-WEB-1C). `POST /api/me/data-sources/garmin/ticket` now takes
`{ oauth1: {...as before}, oauth2: { access_token, refresh_token, expires_in, refresh_token_expires_in, token_type?, scope?, jti? }, timeZone? }`.
With both, the server asks Garmin nothing (no brake either), stores `{oauth1, oauth2 + expires_at, refresh_token_expires_at}` encrypted, answers
`200 { ok, status, watchResent: null }`. Bad oauth2 shape: 400 `invalid oauth2`. `oauth1` alone (server exchange) and `ticket` stay as fallbacks.
After saving, the watch resend and the activity sync both run after the response and may fail without the connect noticing.

## The website's door (1.1.2027)

Members with Android connect on the website, which still makes every Garmin call from our server's address.

- **What was seen:** 10 refusals of `preauthorized` on `POST /api/garmin/authenticate`, 19.12 to 31.12 (Sentry), in groups: 19.12 at 15:45, 15:46, 16:37 and 18:51 UTC, 28.12 at 18:01 and 18:02. No success was seen in the sampled traces, which are partial: `supabase/ops/garmin-connect-tries.sql` has the real count. Token refresh (`exchange/user/2.0`) goes through from the same address all day.
- **Our own fault beside it:** since the deploy of 25.12 at 07:41 UTC (8eeaeddc) the save itself fails, on the website and in the app: the UPDATE filters on `status` and does not select it. Everything above stopped at Garmin, before the save, so the two are separate. But no new connection, or reconnection, could be stored since then, even when Garmin agreed. The fix is PR 1499. The website's real success rate can be measured only after it is live.
- **A browser can't do what the iPhone app does:** the ticket lands on Garmin's own address, which a page of ours cannot read.
- **Done:** `lib/garmin/site-hold.ts`. After Garmin's 429, new website sign-ins wait 5, then 10, then 15 minutes, for all server instances, and are told the time before a password or a code is spent. It saves the codes and the address. It does not make Garmin accept more.
- **The real way:** Garmin's Connect Developer Program (Training API for workouts to the watch, Activity API for runs). The member approves on Garmin's page and no password passes here. The club has to apply; the existing connections would move over one by one.
- **Not done:** the newer token door that Garmin's own app uses (`di-oauth2-service`). Not proven from a server's address, still unofficial, and it changes how every connection is refreshed.
