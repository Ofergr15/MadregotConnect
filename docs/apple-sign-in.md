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

## What the owner must do

### Env (Vercel, production + preview)

| var | value | notes |
|---|---|---|
| `APPLE_BUNDLE_ID` | `app.madregot.ios` | the token's `aud`. Comma-separated if another build id must sign in too. Unset → the route answers 503 `not-configured`. |

No Apple private key / client secret is needed: native Sign in with Apple only needs the identity token check.
(A key is needed only for the web flow or for revoking tokens — not built.)

### Database

Paste `supabase/migrations/398_athletes_apple_sub.sql` in the Supabase SQL editor (idempotent). Until then the
route answers 503 `not-ready`.

### Apple Developer

1. Certificates, Identifiers & Profiles → Identifiers → `app.madregot.ios` → enable **Sign In with Apple**
   (Enable as a primary App ID). Save.
2. Regenerate / re-download the provisioning profiles (automatic signing does it on the next build).
3. The native branch adds `com.apple.developer.applesignin = [Default]` to both entitlements files — signing
   fails until step 1 is done.
4. No Services ID, no return URL and no key are needed for the native-only flow.

### Turning it on

Settings → feature flags → `apple_signin` → club-wide on. The flag is public (read signed out by
`GET /api/features/public`), so the sign-in screen shows the button once it is on.

### App Review

The button sits on the sign-in screen beside "כניסה עם Strava". A reviewer without a club account sees
`not-linked` ("this Apple ID is not linked to a member") — give them the demo account from
`docs/app-store-privacy.md` → Review Notes.
