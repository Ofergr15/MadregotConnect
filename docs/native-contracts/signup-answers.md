# What an applicant asked for and wrote

Switch `native_mgmt_signup_answers` (off; admin-only). Off or an older server: the fields below are absent and both routes answer as before.
No migration. Nothing is written.

**`GET /api/admin/leads?card=1`** (also needs `native_inquiries_card`): each `card` may carry

```json
"asked":   { "pack": { "state": "chosen", "id": "…", "name": "Group 2" }, "level": null, "result": { "distance": "marathon", "seconds": 9200 }, "noRace": false },
"answers": { "race": "Tel Aviv", "year": 2026, "age": 36, "heardFrom": "club-member", "heardWho": "…", "academyInterest": true, "canAttend": null }
```

**`POST /api/admin/signup-search`**: each hit may carry the same `asked`. Never `answers`.

| Field | Meaning |
|---|---|
| absent | Not this reader's to see, or not read (`notRead` has `form`). Say nothing |
| `asked: null` | No form was filled |
| `pack.state` | `chosen`, `unsure` (they chose none), `unknown` (an approval writes the final pack over the one they chose: do not call the current pack "asked") |
| `level` | The academy's form, 4 to 9, as the person wrote it even when staff chose another since. `pack` is null then |
| `distance` | `marathon`, `half`, `10k`, `5k` |
| `noRace` | They wrote that they have no race yet |
| `heardFrom` | `club-member`, `saw-us`, `race`, `instagram`, `facebook`, `other` |
| `answers` | The club's form alone; the academy's own answers come from `GET /api/academy/candidates` as before |

Who gets it: the club's form, whoever approves (`canApprove`); the academy's form, the academy manager and admins. Nobody while viewing as
somebody. Never the birth date and never a parent's phone: those stay on `GET /api/admin/join-requests`, for a request that waits.
Keep neither answer on the device.
