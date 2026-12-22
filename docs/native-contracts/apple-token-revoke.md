# Sign in with Apple: what the app sends so deletion can revoke it (22.12)

Server: `src/lib/auth/apple-tokens.ts`. Owner steps and failure table: `docs/apple-sign-in.md`. Every field is
optional and additive: an older app keeps working, and the server ignores the code until it is configured.

`ASAuthorizationAppleIDCredential.authorizationCode` is `Data?`. Send it as a UTF-8 string, from the **same**
credential as the `identityToken`. It is single-use and lives five minutes: send it at once, never store it,
never log it, never retry with an old one.

| call | new field | when |
|---|---|---|
| `POST /api/auth/apple` (sign in) | `authorizationCode` | every Apple sign-in |
| `POST /api/auth/apple` with `action: "link"` | `authorizationCode` | every link |
| `POST /api/public/signup` | `appleAuthorizationCode` (beside `appleIdentityToken`, `appleNonce`) | when the join request carries an Apple token |

Answers do not change. After `not-linked` the code is already spent (the server exchanged it and holds the
token for the join form), so on signup send the code only if the person tapped Apple again; sending the used
one is harmless.

## Deleting an account

1. If `appleLinked` (`GET /api/auth/me`) is true, run the Apple sheet once more as part of the confirmation and
   call `action: "link"` with the new `identityToken`, `nonce` and `authorizationCode`. The same Apple ID answers
   `200`, and only after the token is stored. This is what covers members who signed in before this shipped.
   If the person cancels the sheet or the call fails, **continue to the deletion anyway**.
2. `POST /api/account/delete { "confirm": "DELETE" }` as today.
3. If the answer has `appleManualRevoke: true`, we hold no token. Say so: Settings › Apple Account › Sign in with
   Apple › מדרגות › Stop Using. The key is absent otherwise.
4. Optional, asked for by Apple: observe `credentialRevokedNotification` and sign out locally.
