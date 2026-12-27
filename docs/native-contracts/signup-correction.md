# Correcting a waiting join request

`POST /api/public/signup` with the usual body plus the key the first submission was answered with
(`request.id` and `request.secret`, the pair `/api/public/signup/status` takes):

```json
{ "email": "new@example.com", "fullName": "Noa Barak", "phone": "", "groupId": "…", "request": { "id": "…", "secret": "…" } }
```
`email` is always required. A field that is not sent stays as it was; `phone: ""` and `groupId: ""` or `null` clear it.

| Answer | Meaning |
|---|---|
| 200 `{ ok, state: "pending", updated: true }` | Corrected. Keep the same key. Staff get no second alert |
| 200 `{ ok, state: "member", updated: false }` | The new address belongs to a member. Nothing changed |
| 409 `already-decided` | Staff already answered. Read `signup/status` |
| 409 `email-in-queue` | The new address has its own waiting request. Nothing changed |
| 404 `not-found` | The key does not fit. Nothing changed, and no new request was opened |
| 429 `too-many-corrections` + `message` | Five tries an hour for one request, whatever their answer. Nothing changed |
| 400 `invalid-email`, 429, 500 | As without `request` |

An older server ignores `request`: the answer then has no `updated`, and the same address is `pending` unchanged.
**With a changed address an older server opens a second request.** Send a new address only after a server that
knows this is live; `updated: true` is the only proof of a correction. No migration.
