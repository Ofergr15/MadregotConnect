# GET /api/sponsors

**מה המשתמש רואה:** כרטיס "בחסות" בבית המועדון ובעמוד של אירוע: מי נותן חסות, משפט אחד, לוגו וקישור לאתר.

Roi 12.12 item 18. Server: `src/app/api/sponsors/route.ts`, rules `src/lib/sponsors/sponsors.ts`,
table `sponsors` (migration **412**, not applied yet: run after merge).

- **Flag:** `native_sponsors` (default **off**). Resolved for the caller's athlete row. A staff account
  with no athlete row uses the club scope. Off → `404 { code: "feature_off" }`.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Any verified club member. It is not a public read.
- **Not the perks:** `api/perks` is member discounts. A sponsor card names who backs the club or the event.

## Request

| query | values |
|---|---|
| `placement` | `home` (the club home, מועדון tab) or `event` (an event page) |
| `eventId` | uuid of the event. Required when `placement=event` |

## Response 200

```json
{
  "sponsors": [
    { "id": "6a1e…", "name": "מים חיים", "tagline": "עמדת שתייה בקילומטר 10 ובקו הסיום", "logoUrl": null, "link": null },
    { "id": "9b2c…", "name": "ריצה פלוס", "tagline": "הנחה של 15 אחוז לחברי המועדון לפני המרוץ", "logoUrl": "https://…/logo.png", "link": "https://example.com" }
  ]
}
```

- Every key is always present. `tagline`, `logoUrl` and `link` are `null` when unset.
- `logoUrl` and `link` are **https only**. The table checks this, and the route nulls anything else.
- Order is the table's `sort_order`, then `created_at`. Only rows inside their window are served:
  `active_from` / `active_until` are Israel dates, inclusive, and either may be open.
- `[]` = no card. Before migration 412 the table is missing and the answer is the same `{ "sponsors": [] }`.

## Errors

| status | `code` | when |
|---|---|---|
| 401 | — | no session |
| 404 | `feature_off` | flag off |
| 400 | `bad_request` | `placement` not `home` / `event`, or `event` without a uuid `eventId` |
| 503 | `maintenance` | maintenance window |
| 500 | `internal` | anything else (the log gets the detail) |

## Staff writes: /api/sponsors/manage (set 13.12 B6)

Staff add, edit and remove sponsors here, and the member card above serves what they write. Server:
`src/app/api/sponsors/manage/route.ts`, `src/app/api/sponsors/manage/[id]/route.ts`, gate
`src/lib/sponsors/manage-server.ts`, rules `validSponsorWrite` in `src/lib/sponsors/sponsors.ts`.

- **Auth:** `requireStaff`. No session → `401`; a member → `403 { code: "staff_required" }` on every verb.
  **There is no member or public write.** Writes are refused while viewing-as (`403 view_as`).
- **Flag:** `native_sponsors`, resolved like the member read. Off → `404 feature_off`.
- Before migration 412 → `503 { code: "unavailable" }`.

| route | body | answer |
|---|---|---|
| `GET /api/sponsors/manage` | — | `{ sponsors: [StaffSponsor] }`: every row, out-of-window too, by placement, `sort_order`, `created_at` |
| `POST /api/sponsors/manage` | `{ name, placement, eventId?, tagline?, logoUrl?, link?, activeFrom?, activeUntil?, sortOrder? }` | `201 { sponsor }` |
| `PATCH /api/sponsors/manage/{id}` | any POST field; absent = unchanged, `null` clears an optional one | `{ sponsor }` |
| `DELETE /api/sponsors/manage/{id}` | — | `204` |

`StaffSponsor` = the card item plus `{ placement, eventId, activeFrom, activeUntil, sortOrder, live }`, where `live` means
the member card serves it today.

Validation (`400 { code: "bad_request", fields: [...] }`, naming every bad field; nothing is written):
- `name` 1–120 characters (trimmed). `tagline` ≤ 200 or null. `logoUrl` / `link`: `https://` or null.
- `placement` `home` | `event`. An `event` row needs `eventId` (a uuid of an existing event, else
  `400 unknown_event`). A `home` row must not have one; PATCHing a row to `home` drops its event.
- `activeFrom` / `activeUntil`: real `YYYY-MM-DD` or null, and from ≤ until. `sortOrder`: an integer.
- Unknown or malformed `{id}` → `404 not_found`.

## Native neighbour

`Features/Sponsors/SponsorModel.swift` (`Sponsor.parse`, `SponsorLoad.classify`), `SponsorCard.swift`,
demo fixture `SponsorDemo.swift`. Branch `r-sponsors` (810f957fe).
