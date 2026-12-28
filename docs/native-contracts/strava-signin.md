# Sign in with Strava in the iPhone app (28.12)

**What the member sees:** "כניסה עם Strava" on the sign-in screen. Strava opens in the system's sign-in sheet, the sheet closes by
itself after the approval, and the member is in.

Switch: `native_strava_signin` (club-wide, public, **off** by default). Off → 404 on the first step. The app also hides the button while
Sign in with Apple is off (App Store 4.8).

## 1. `GET /api/strava?mode=login&native=2&challenge=<c>`

`c` = base64url(SHA-256(verifier)); the verifier is 43 base64url characters, kept only in the app's memory and sent to nobody before step 3.

| status | body | app does |
|---|---|---|
| 200 | `{ "authUrl": "https://www.strava.com/…" }` | open it in the sign-in sheet, callback scheme `madregot` |
| 404 | `code: "off"` | "failed"; the button goes when the switches are read again |
| 426 | `code: "update_required"` | only for `native=1`: an app that does not send the grant in step 3 |
| 400 / 500 | a bad challenge / the server is not set up (`code` may be missing) | "failed" |

## 2. The sheet ends on `madregot://auth/strava?…`

| query | meaning |
|---|---|
| `result=ok&grant=<g>` | approved; collect the login within ten minutes |
| `result=denied` | the member pressed Cancel at Strava |
| `result=error&reason=<word>` | it did not work out |

Every login that step 1 started ends here, whatever happened. The address never holds a session or anything of Strava's.

`reason` words the app has a sentence for: `verify_email` (sign in once with the email on file, then connect Strava inside the app) and
`account_inactive`. Any other word, also one the app does not know, is "failed, try again".

## 3. `POST /api/auth/claim-login` `{ "verifier": "<v>", "code": "<g>" }`

| status | meaning | app does |
|---|---|---|
| 200 `{ session: { access_token, refresh_token } }` | signed in, once | keep it; `user_metadata.athlete_id` is the member's id |
| 404 / 503 | nothing waiting / the database did not answer | ask again, a few times |
| 409 / 403 / 400 / 500 | no grant / a wrong one / a malformed one / the login is spent | start over |

Both the verifier and the grant are needed. The grant is accepted only from the sheet the app itself opened, never from a link that
opened the app.

## Before the switch goes on

1. Migration `469_login_handoff_code.sql` is in. Without it every sign-in here ends in `reason=session_failed`.
2. This server is live.
3. The members have an app that sends `native=2`. An earlier one shows the button too, and says that the sign-in failed.
4. `apple_signin` and `native_apple_signin` are on.

Pinned by `src/__tests__/stravaNativeLogin.test.ts` and `src/__tests__/stravaLoginHandoffCode.test.ts`.

Native neighbours: `Core/SignedOut/StravaLoginStart.swift`, `Core/SignedOut/LoginHandoff.swift`.
