# One person who signed up twice

Switch `native_mgmt_signup_twins` (off; admin-only). Needs `native_inquiries_card`. Off or an older server: no `twins` or `joined`, and the route is a 404.
SQL: `supabase/drafts/signup_twins.NOT-RUN.sql` (not run). Before it the marks are shown and every decision answers 503 `unavailable`.

One mail or one account is one row already. This is about the same person under another mail. **It only marks; a person decides.** Nothing is sent to anybody,
nothing is deleted, and an account somebody was let in with is not touched.

## The mark: `GET /api/admin/leads?card=1`
For whoever approves (`canApprove` in the answer), on a sign-up that waits:

```json
"card": {
  "twins": [{ "kind": "signup", "ref": "academy:…", "athleteId": null, "name": "…", "track": "academy", "since": "…", "reasons": ["phone", "name"], "otherName": false }],
  "joined": [{ "id": "…", "ref": "signup:…", "at": "…", "undoUntil": "…" }]
}
```

| Field | Meaning |
|---|---|
| `twins` absent | Nobody looks like the same person. `notRead` holds `twins` when it could not be checked: say so, do not show "nobody" |
| `kind` | `signup`: another sign-up that waits, can be compared. `member`: somebody who is in already (`athleteId`, no `ref`); joining with an account is not built yet |
| `reasons` | `phone` the same number, `name` the same full name (also Hebrew and English), `mail` a similar name and a mail one slip apart, `left_mail` the address left after a Strava sign-in |
| `otherName` | Only the phone is the same, and the names are not alike: maybe a family |
| `joined` | Sign-ups that were joined into this one. `undoUntil: null`: more than 30 days ago |

Never a phone or a mail in the mark, and never anybody under 21, not even for an admin.

## The two side by side: `/api/admin/signup-twins`
An approver on the list of 'פניות'; never while viewing as somebody (403). `no-store`: keep nothing on the device.

**`GET ?a=<ref>&b=<ref>`** → `{ a, b, mark, keep, blocked, decision }`
- `a`, `b`: `ref`, `track` (`club`/`academy`), `from` (`form`, `strava`, `file`: only a line in the academy's own list), `name`, `email` (null for Strava), `leftEmail`, `phone`, `pack`, `createdAt`,
  `state` (`waiting`, `aside`, `decided`), and `asked` / `answers` as in signup-answers.md, each only for whoever reads that form.
- `keep`: which ref may stay, and what it may take from the other: `{ "signup:…": ["name", "email", "phone", "pack"] }`. Only details that differ. A Strava sign-in is always the one that stays.
- `blocked`: `null`, `by_hand` (one of them has an account, or came through more than one form), `academy_manager` (one is the academy's, and this caller does not run it).
- `decision`: `{ id, verdict: "merged"|"different", keptRef, at, undoUntil }` or null. Open it after a join too: the two forms, and the way back.

**`POST { keep, other, verdict: "merged", mark, take: ["email"] }`** → `{ ok, id, ref }`. `mark` is the one from GET. The other is set aside (a request: `moved`; a card: the archive), and each detail in
`take` changes places between the two forms.
**`POST { keep, other, verdict: "different" }`** → `{ ok, id }`. The mark goes away for this pair.
**`DELETE { id }`** → `{ ok }`. Both as they were.

| Answer | Meaning |
|---|---|
| 404 `off`, `not_found` | The switch is off; or one of them is not in this caller's list |
| 403 `academy_manager` | As above |
| 409 `changed` | A detail changed, or somebody decided. Read the two again |
| 409 `by_hand` | Cannot be joined here |
| 409 `too_late`, `decided` | The way back: after 30 days; or the one that stayed was let in or declined |
| 503 `unavailable`, `not_read` | The SQL was not run; or the lists were not read. Nothing changed |

The phone that sent the form which was set aside gets the status of the one that stayed from `POST /api/public/signup/status`: the status alone, and never a session.
