# Sign-in code: the device key (`device`)

`POST /api/auth/email-code` (`send`, `verify`) and the sign-up flow's `POST /api/public/join/code` and
`/api/public/join/verify` take an optional `device`: a random key the app makes once per install and keeps.

- Format: 22 to 128 characters of `A-Z a-z 0-9 _ -` (for example 24 random bytes, base64url). Anything else is
  read as no key.
- Send the same key with the request for a code and with every try of that code.
- A try is made only while the device's newest code is live and has tries left, and it uses one of the device's own
  tries. After five wrong tries the device asks for a new code, even if an older one is still live. It is compared
  with the device's own codes and with the address's newest code, so the newest mail works on any device that asked
  for a code too (the app and the browser each asking, say). Tries from another device never use up this device's
  codes. Requests without a key are one device among themselves, as before.
- The quarter hour's limit of three codes is counted per key (requests without a key count together) on the sign-in
  route; the sign-up flow's `join/code` still counts its quarter hour per address.
- The key is not a secret of the account and signs nobody in. The server keeps only a keyed tag of it.

Answers:

- `429 { error: 'too-many' }`: the quarter hour's limit. The screen can say "in 15 minutes".
- `429 { error: 'too-many', code: 'day_limit' }`: the day's limit, on `/api/auth/email-code` and on `join/code` (its
  per-network and per-address day). The screen should say "tomorrow", not "in 15 minutes". `error` stays
  `'too-many'`, which released apps read.
- `join/code` answers every address alike: when only the ceiling over every route holds an address, it answers its
  usual 200 and mails nothing.
- Over a day (a rolling 24 hours), an address gets a ceiling of mails and of tries from all networks and routes
  together. A browser that has signed in to the address before (the `mc_device` cookie) is not held by the ceiling.
- `/api/public/join/verify` answers every refusal, the day's included, with its one `bad-code` answer.
- With the neutral answer on (`signin_neutral_answer`), refusals of `verify` read as `expired`, as before.

The web sign-in sheet and the welcome page send the key (`lib/auth/code-device-client`). Released iPhone builds send no
key and keep today's behaviour; a build that adopts this should keep the key in the Keychain and map `day_limit` to its
own message. Pinned by `src/__tests__/codeDevice.test.ts`.
