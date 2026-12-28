# Sign-in code: the device key (`device`)

`POST /api/auth/email-code` (`send`, `verify`) and the sign-up flow's `POST /api/public/join/code` and
`/api/public/join/verify` take an optional `device`: a random key the app makes once per install and keeps.

- Format: 22 to 128 characters of `A-Z a-z 0-9 _ -` (for example 24 random bytes, base64url). Anything else is
  read as no key.
- Send the same key with the request for a code and with every try of that code.
- A code asked for with a key can be used only with the same key. Tries made with another key, or with none, are not
  compared with it and use none of its tries. A code asked for without a key works as before, only without a key.
- The quarter hour's limit of three codes is counted per key (requests without a key count together).
- The key is not a secret of the account and signs nobody in. The server keeps only a keyed tag of it.

Answers:

- `429 { error: 'too-many' }`: the quarter hour's limit. The screen can say "in 15 minutes".
- `429 { error: 'too-many', code: 'day_limit' }`: the day's limit. The screen should say "tomorrow", not "in 15 minutes".
- Over a day, an address gets a ceiling of mails and tries from all networks together. A browser that has signed in to
  the address before (the `mc_device` cookie) is not held by the ceiling.

The web sign-in sheet and the welcome page send the key (`lib/auth/code-device-client`). Released iPhone builds send no
key and keep today's behaviour; a build that adopts this should keep the key in the Keychain and map `day_limit` to its
own message. Pinned by `src/__tests__/codeDevice.test.ts`.
