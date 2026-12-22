# Sign in with Apple — owner notes

Why: App Store guideline **4.8** — an app that offers a third-party sign-in (we have "כניסה עם Strava")
must also offer Sign in with Apple. Shipped default **OFF** behind the club-wide flag `apple_signin`.

## How it works

1. The native app makes a random raw nonce, asks Apple for an ID token with `nonce = sha256(raw)`.
2. It posts `{ identityToken, nonce: raw }` to `POST /api/auth/apple`.
3. The server (`src/lib/auth/apple-identity.ts`) verifies the token against Apple's JWKS
   (`https://appleid.apple.com/auth/keys`, cached 1 h): RS256 signature, `iss = https://appleid.apple.com`,
   `aud ∈ APPLE_BUNDLE_ID`, `exp`, and `nonce == sha256(raw)`.
4. Matching (`src/lib/auth/apple-signin.ts`):
   - an athlete row with this `apple_sub` → sign in;
   - else, if Apple says the email is **verified** and it is **not** a Hide-My-Email relay address, the **one**
     approved athlete row with exactly that email → `apple_sub` is stored on it, sign in;
   - else `403 { error: 'not-linked' }`. No account is ever created here; joining stays /register → approval.
   - A removed / disconnected / unapproved member → `403 { error: 'account-closed' }`.
5. The session is minted by `mintMemberSession` — the same path as the 6-digit email code — so the app stores
   it exactly as it stores an email-code session.

A signed-in member can tie their Apple ID to their own row with `{ action: 'link', identityToken, nonce }` plus
their Bearer token (the only way in for someone who chose Hide My Email). The native "link" UI is not built yet.
The link answers (contract: `docs/native-contracts/apple-link.md`):

| answer | when |
|---|---|
| `200 { ok: true, linked: true }` | linked now, **or** this same Apple ID was already on the caller's row (idempotent) |
| `409 { error: 'already-linked-self' }` | the caller's row already holds a **different** Apple ID — it is never re-pointed from here |
| `409 { error: 'apple-taken' }` | this Apple ID is already linked to **another** account |
| `403 { error: 'no-athlete' }` / `401` | no athlete row behind the session / no verified session |
| `503 { error: 'not-ready' }` | migration 398 not pasted |

Neither 409 names the other account, and no answer echoes an Apple `sub` or an Apple email.

`GET /api/auth/me` carries `appleLinked: boolean` — whether the **caller's own** row holds an Apple ID, so the app
can show "linked" or offer the link button. Only the boolean: the `sub` and the Apple email never leave the server.
It is `false` for a coaches-only account, a viewer, while viewing as someone, and when the read fails (e.g. 398
not pasted). It is not behind `apple_signin` (it only describes the caller's own row).

## What the owner must do

### Env (Vercel, production + preview)

| var | value | notes |
|---|---|---|
| `APPLE_BUNDLE_ID` | `app.madregot.ios` | the token's `aud`. Comma-separated if another build id must sign in too. Unset → the route answers 503 `not-configured`. |

Signing in needs no Apple private key. Revoking on deletion does: see "Revoking when an account is deleted".

### Database

Paste `supabase/migrations/398_athletes_apple_sub.sql` in the Supabase SQL editor (idempotent). Until then the
route answers 503 `not-ready`.

### Apple Developer

1. Certificates, Identifiers & Profiles → Identifiers → `app.madregot.ios` → enable **Sign In with Apple**
   (Enable as a primary App ID). Save.
2. Regenerate / re-download the provisioning profiles (automatic signing does it on the next build).
3. The native branch adds `com.apple.developer.applesignin = [Default]` to both entitlements files — signing
   fails until step 1 is done.
4. No Services ID and no return URL are needed for the native-only flow. A key is needed only for revoking (below).

### Turning it on

Settings → feature flags → `apple_signin` → club-wide on. The flag is public (read signed out by
`GET /api/features/public`), so the sign-in screen shows the button once it is on.

### App Review

The button sits on the sign-in screen beside "כניסה עם Strava". A reviewer without a club account sees
`not-linked` ("this Apple ID is not linked to a member") — give them the demo account from
`docs/app-store-privacy.md` → Review Notes.

## Revoking when an account is deleted

Why: Apple asks an app with Sign in with Apple to revoke the user's tokens (`POST /auth/revoke`) when the account is
deleted (guideline 5.1.1(v), Apple's "Offering account deletion" page, TN3194). Revoking needs a refresh token, which
comes only from the one-time `authorizationCode` the app gets at sign-in. Code: `src/lib/auth/apple-tokens.ts`;
what the app sends: `docs/native-contracts/apple-token-revoke.md`. **Off until every step below is done.**

### Owner steps

1. developer.apple.com → Certificates, Identifiers & Profiles → **Keys** → **+**. Name it, tick **Sign in with Apple**,
   Configure → primary App ID `app.madregot.ios` → Save → Continue → Register.
2. **Download** the `.p8` (possible once only) and keep it in the password manager. Note the 10-character **Key ID**.
   The **Team ID** is under Membership details.
3. Supabase SQL editor → paste `supabase/migrations/460_apple_auth_tokens.sql`, whole, at a quiet hour. It waits at most
   5 s for a lock; on "lock timeout" nothing was applied. If the editor says the transaction is aborted, run `ROLLBACK;`
   on its own, then paste the whole file again. Rollback order is in the file's header.
   This step alone also unlocks people who deleted their account before it (rows proven deleted; the file's
   VERIFY query counts any left).
4. Vercel → Settings → Environment Variables (production; mark the key Sensitive), then redeploy:

| var | value |
|---|---|
| `APPLE_TEAM_ID` | the Team ID |
| `APPLE_SIGNIN_KEY_ID` | the Key ID of that key |
| `APPLE_SIGNIN_PRIVATE_KEY` | the whole `.p8` file text (as is, with `\n`, or base64 of the file) |
| `APPLE_BUNDLE_ID` | already set |

The key goes only into Vercel and the password manager: never the repo, a chat, or the app.
**Never change `ENCRYPTION_KEY` without a plan.** The stored Apple tokens (and every Garmin and Strava credential) are
encrypted with it: after a change they can't be read, so they can't be revoked, and there is no re-encryption tool here.

**Before going live**, with a test account and a test Apple ID: sign in once and check that one `live` row appears (query
below); then delete that account in the app and check that the row is gone and that the app left Settings › Apple Account ›
Sign in with Apple on the phone.

To replace a key: create the new one, change both key vars, redeploy, then revoke the old one at Apple. Stored
tokens keep working (they belong to the team and app, not to the key).

### What happens to whom

| event | Apple token | `apple_sub` |
|---|---|---|
| member deletes their account; admin runs `anonymise_athlete`; admin full delete; `DELETE /api/admin/users`, `DELETE /api/athletes` | revoked | erased, the person can join again. A join request still waiting, or approved for another living account, keeps it, and the token is held for that request |
| admin removes a member (soft) | kept | kept: it is reversible, and a revoked token cannot be brought back. Sign-in answers `account-closed` meanwhile |
| tapped Apple, never asked to join | revoked after 2 days | never stored |
| asked to join, rejected | revoked after 90 days. Still waiting then: held another 90 | stays on the request |

Members who signed in with Apple before this shipped have no stored token, and Apple gives none without a new Apple
sheet. The app can show the sheet when they delete (contract step 1). Otherwise we delete the account, answer
`appleManualRevoke: true`, and the app points to Apple Account settings, which is what TN3194 prescribes.

### When something fails

Nothing here can fail a sign-in, a signup or a deletion.

| failure | what happens |
|---|---|
| env missing, or not a P-256 key | feature off: Apple never called; deletion still frees `apple_sub` |
| migration 460 missing | same; no token is requested that could not be kept |
| Apple down, timeout, 429, 5xx at the exchange | tried twice, then no token this time; an older one is kept |
| `invalid_grant` at the exchange (used / older than 5 minutes) | no token this time; an older one is kept |
| the code belongs to another Apple ID | dropped, never stored under this one |
| `ENCRYPTION_KEY` broken | nothing stored; at revocation: retried |
| Apple down at the revocation | retried by `cron/tick` (its last job, 5 s at most) after 5, 10, 20 min … daily |
| already revoked (`200`) or dead token (`invalid_grant`) | done, row deleted |
| `invalid_client` at the revocation (wrong key / team / bundle) | kept and retried; the run stops at the first one |
| still failing 30 days after the deletion, after at least 5 tries | token dropped, `gave up` in the error log |
| deleted twice, or two runs at once | revoked once |
| the person came back before the retry | request cancelled, the token serves the new account |
| deleted while the sign-in exchange was running | the late token is queued for revocation |
| nobody can say whether an account uses the Apple ID (read failed, value undecryptable) | **not** revoked, asked again later. A revocation needs proof that nobody uses it |
| approval did not manage to mark the token `live` | the day-90 look finds the account and marks it; nothing is revoked |
| `anonymise_athlete` cannot write the token table (dropped, no rights) | a warning; the member is anonymised all the same |
| erasing `apple_sub` or queueing fails | tried twice, then logged (`NOT erased` / `NOT queued`), never a failed deletion. A queued revocation also clears a leftover `apple_sub` |
| reading the Apple ID before a deletion fails | tried twice, then logged; that token may stay unrevoked |
| a deletion that failed half-way is retried | the retry still answers `appleManualRevoke` (noted in the deletion ledger) |

Queue at a glance (no personal data):
`SELECT state, count(*), max(attempts), max(last_error) FROM apple_auth_tokens GROUP BY state;`
