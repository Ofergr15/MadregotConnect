# Sign-in with a password, and one account (server part)

Everything here is off by default. Off = 404, as a path that does not exist (the join routes: 404 `off`). Read `code` in an error.
No screen exists yet, in the app or on the website.

| Route | Switch | Body → answer |
|---|---|---|
| `GET /api/me/password` | `signin_password` | → `{ state: can_set / no_address / not_available, isSet }` |
| `POST /api/me/password` | `signin_password` | `{ action: send }`, then `{ action: save, password, code }` → `{ ok }` |
| `POST /api/auth/password` | `signin_password` | `{ email, password }` → `{ ok }`, and a sign-in code is mailed. Never a session |
| `POST /api/auth/password/forgot` | `signin_password` | `{ action: send, email }`, then `{ action: save, email, password, code }` → `{ ok }`. Never a session: sign in with the new password |
| `POST /api/admin/people/password-reset` | `staff_password_reset` + `signin_password` | `{ athleteId }` → `{ ok, sent }`. Admins only. The link goes to the address on the account |
| `POST /api/auth/password/link` | the same two | `{ token, password }` → `{ ok }`. `token` is what follows `#t=` in the link |
| `POST /api/public/join/verify` | `join_account_first` | as before; `new` and `waiting` also carry `{ athleteId, email, session }` |
| `POST /api/public/join/mine` | `join_account_first` | signed in, no body → `new` with `proof`, `waiting` with `key`, `declined`, `member` or `closed` |
| `POST /api/public/join/password` | `join_account_first` + `signin_password` | `{ proof, password }` → `{ ok }`. After the form, up to ten minutes after the code |
| `POST /api/auth/apple` | `join_account_first` | `{ action: link }` also needs `code`; `{ action: link-code }` mails it. Without it: 403 `needs-code` |

- The code mailed after a right password: a member types it at `/api/auth/email-code` (`verify`), somebody who waits at
  `/api/public/join/verify`.
- A new password: 10 to 128 characters, and not on the public list of leaked ones (`known_password`). No answer from the list = 503
  `unavailable`, and nothing is saved.
- Passwords are only for members known to be 21 or more: by the date on the account and on their requests. Under 21 on either, or no
  date on both = `not_available`; they keep the mailed code and Apple.
- A code for a password or for connecting Apple is worth nothing once the address on the account changed.
- "Forgot": the network that asked for a code has its own five tries at it. From other networks: ten tries an hour for one address,
  all together (429).
- `busy` (503) = try again in a moment.
- With `join_account_first`, a request from the old form (`public/signup`) proves no address: `public/signup/status` answers `approved`
  with no `session` (sign in by code), and its Apple ID is not connected.
- With `join_account_first`, `public/join/correct` moves no request to another address (409 `address-taken`): the account is at the
  proven one.

## Before a switch goes on

| Switch | First |
|---|---|
| `signin_password` | `467_member_passwords.sql` |
| `staff_password_reset` | 467, `supabase/drafts/member_password_links.NOT-RUN.sql`, a page for the link, and its path in the setting `PASSWORD_LINK_PAGE` |
| `join_account_first` | `native_join_flow` and what it needs; `signin_ledger` with its table, or `join/mine` cannot tell when the address was proven |
| `staff_shared_password_closed` | everybody in staff seen signing in personally; together with `staff_old_browser_refused` |

## Google: what is missing

Nothing is written. It needs two clients (iPhone and website) and Google's brand check, both made by the owner; a place for Google's
fixed number of a person (`sub`), unique, and kept off a merge as in 467; and the check of the signed note, as for Apple. It may be on
only while Apple is.
