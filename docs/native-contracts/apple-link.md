# Sign in with Apple: "is my Apple ID linked" + link answers (M-1, 15.12)

**What the member sees:** in their profile, "Apple ID linked" or a "Link Apple ID" button. Tapping it runs the
native Apple sheet and links; a refusal shows one of two distinct messages.

Flag: the link route sits behind the club-wide `apple_signin` switch (off → 404, hide the button). The
`appleLinked` field is always sent and is not behind the flag.

## `GET /api/auth/me` → `appleLinked`

```json
{ "role": "runner", "membership": "active", "...": "...", "appleLinked": true }
```

- `true` when the **caller's own** athlete row holds an Apple ID (`athletes.apple_sub`, migration 398).
- `false` otherwise, including: a coaches-only account, a viewer (`membership: "none"`), while staff view as
  someone, and when the server can't read it (398 not pasted). Always a boolean, never missing. An older server
  build has no key: decode a missing key as `false`.
- Only the boolean ships. The Apple `sub` and any Apple email are never in this (or any) answer, and there is no
  way to ask about another member.

## `POST /api/auth/apple` with `action: "link"`

Request (Bearer required, identity comes from the JWT, never the body):

```json
{ "action": "link", "identityToken": "<Apple ID token>", "nonce": "<raw nonce>" }
```

| status | body | meaning | app does |
|---|---|---|---|
| 200 | `{ "ok": true, "linked": true }` | linked, or this same Apple ID was already linked to this account (idempotent) | set `appleLinked = true` |
| 409 | `{ "error": "already-linked-self" }` | this account already has a **different** Apple ID; nothing changed | "Your account is already linked to another Apple ID" |
| 409 | `{ "error": "apple-taken" }` | this Apple ID is linked to **another** account; nothing changed | "This Apple ID is linked to a different member" |
| 401 | `{ "error": "invalid-token" }` / unauthorized | bad Apple token, or no verified session | retry / sign in again |
| 403 | `{ "error": "no-athlete" }` | the session has no athlete row (coaches-only) | hide the button |
| 404 | | `apple_signin` off | hide the button |
| 429 / 503 | `too-many` / `not-configured` / `not-ready` / `apple-unavailable` | transient / server not set up | "try later" |

Neither 409 names the other account or echoes a `sub` / email. Switch on `error`, never on the message text.

Pinned by `src/__tests__/appleSignIn.test.ts` (both 409 codes, same-id 200, no leak) and
`src/__tests__/authMeAppleLinked.test.ts` (`appleLinked` true/false, no `sub`/email in the body).

## Native neighbour

The profile / settings screen of the native app (link UI not built yet). Owner notes: `docs/apple-sign-in.md`.
