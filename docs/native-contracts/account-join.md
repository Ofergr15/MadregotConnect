# One person with two accounts

Switch `native_mgmt_account_join` (off; admin-only). Needs `native_mgmt_signup_twins` too. Off: the mark leads to the member's profile, and the route is a 404.
SQL: `supabase/drafts/account_joins.NOT-RUN.sql` (not run), after `signup_twins`. Before it the two are shown, and joining answers 503 `unavailable`.

The account with the history **stays as it is**: pack, coach, permissions, runs, ways to sign in. The other **goes to sleep**: in no list, nothing is read for it any more, nobody signs in to it.
**Nothing is deleted and nothing is sent.** An admin decides, never while viewing as somebody, and never about somebody under 21.

## On the list: `GET /api/admin/leads?card=1`
- `may.accountJoin: true`: this caller may join accounts. Then a twin of `kind: "member"` (signup-twins.md) opens the comparison instead of the profile.
- With it, somebody who was let in is marked too, when another member looks like the same person. Two members with one phone and other names are not marked.
- `card.joinedAccounts: [{ id, kind: "account"|"form", at, undoUntil }]` on the one that stayed. `undoUntil: null`: more than 30 days ago.

## `GET /api/admin/account-join?ref=<the sign-up>&member=<the twin's athleteId>`
```json
{ "kept":  { "athleteId": "…", "name": "…", "since": "2025-03-01T…", "runs": 312, "connections": ["strava"] },
  "other": { "kind": "account", "athleteId": "…", "name": "…", "since": "…", "runs": 0, "connections": [] },
  "stays": { "pack": { "id": "…", "name": "…" }, "coach": "…", "role": "runner", "academy": false },
  "runs":  { "moves": 0, "inBoth": 0 },
  "mail":  { "kept": null, "other": "…", "may": true, "unproven": false, "start": "other" },
  "follows": ["phone"], "blocked": null, "mark": "…" }
```
| Field | Meaning |
|---|---|
| `kept` | The server chooses: somebody who is in, then who has rights, then more runs, then the older account. It can be the sign-up's own account |
| `other.kind` | `form`: a request with no account behind it. It is answered, and no account sleeps |
| `runs` | `moves` go to the one that stays. `inBoth`: the same run twice; the copy stays with the sleeping account |
| `mail` | The address they sign in with. `null` = only Strava or Apple. `may`: the other one may be chosen. `unproven`: it may not, because nobody typed a code for it or signed in with it. `start`: what is chosen first |
| `follows` | What goes along by itself, because the one that stays has none: `phone`, `garmin`, `strava`, `apple` |
| `blocked` | `null`, or why it is not done here: `rights` (the second account has permissions), `academy` (it trains in the academy), `two_connections` (each has its own Garmin or Strava), `changed` |

## Writing
**`POST { ref, member, verdict: "joined", mark, mail: "kept"|"other" }`** → `{ ok, id, athleteId, runs }`.
**`POST { ref, member, verdict: "different" }`** → `{ ok, id }`: the mark goes away.
**`DELETE { id }`** → `{ ok }`: the way back. Both as they were; what happened since on the account that stayed is left with it.

| Answer | Meaning |
|---|---|
| 403 `forbidden` | Not an admin, or the account gives rights this caller does not have |
| 404 `off`, `not_found` | The switch is off; or one of them is not in this caller's list |
| 409 `changed` | Something changed. Read the two again. On the way back: the address or a connection changed since, so it is for a person to look at |
| 409 `by_hand` (+ `why`) | Not done here |
| 409 `too_late` | After 30 days |
| 503 `unavailable`, `not_read` | The SQL was not run; or the lists were not read. Nothing changed |

## What moves, and what does not
Moves: runs, shoes, posts, comments, likes, feedback, pain reports, records of races, badges, answers, registrations to events, and the phones that get notifications. What the first account has already stays behind.
Stays with the sleeping account: consents, health declarations, passwords, coaches, payments, plans, sleep and heart rate at rest. A waiting request for the club is answered (`member`); an academy card
still waits, on the account that stays. A badge can be given later, on the usual night, for runs that moved: that is the only notice that can follow.
Only undoing wakes a sleeping account: "bring back" on any other screen fails.
