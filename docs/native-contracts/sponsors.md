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

## The club's own list (item 138): GET /api/sponsors/benefits

**מה המשתמש רואה:** נותני החסות הפתוחים שיש להם משהו בשביל הקבוצה שלו, ורק את הטקסט הזה.

No screen in the app yet: it waits for a drawing. Server: `src/app/api/sponsors/benefits/route.ts`, `src/lib/sponsors/club-server.ts`, who gets
what in `src/lib/sponsors/club-audience.ts`. Needs `supabase/drafts/club_sponsors.NOT-RUN.sql` (not run) on top of 412.

- **Flag:** `club_sponsor_benefits` (default **off**, club-wide only). Off = `404 { code: "feature_off" }`.
- **Auth:** the member's bearer token. No parameters: the server decides who is asking.
- **Apart from the cards above.** The list has rows of its own (placement `club`), which `GET /api/sponsors` and `/manage` never return.

```json
{ "sponsors": [ { "id": "6a1e...", "name": "Blue Shoes", "logoUrl": "https://...", "kind": "gear", "texts": ["..."] } ] }
```

- `kind`: `gear` (free gear), `benefit` (a discount or a benefit), or `null`. An unknown value later: treat it as `null`.
- `texts`: one or more, never empty, the reader's own. Order: core group, new member, academy, packs. Plain text; line breaks are kept.
- `logoUrl`: a private link that works for **one hour**, or `null` (draw the first letter). Don't keep it on the device; read the list again.
- `[]` = draw nothing. Also for anyone under 21 or with **no birth date on file** (their age is not known), waiting to be approved, or in no audience, and before the draft is run.
- `503` = it was not read: draw nothing, never an older answer.
- Never in the answer: closed sponsors, whether one is signed, other groups' texts, who edited.
- **Not twice:** a business with a live row in the member benefits (`GET /api/perks`, same name, same tier rule) is left out here.

| audience | who |
|---|---|
| core group | `is_core_runner` (or the old role) |
| new member | joined up to 60 days ago (`NEW_MEMBER_DAYS`) |
| academy | `is_academy`, both tracks; then never `packs`, also with a pack to run with; `core` and `new member` stay |
| packs 1-3 | a group that `resolveGroup` knows |

### An admin's list: /api/admin/sponsors

Role `admin` or the super user (a coach: 403). Flag `club_sponsors` (default **off**; off = 404). Not set up = `503 { code: "not_set_up" }`.
No write in "view as" (`403 view_as_read_only`).

| route | body | answer |
|---|---|---|
| `GET /api/admin/sponsors` | | `{ sponsors: [AdminSponsor] }`, open and closed, in list order |
| `POST /api/admin/sponsors` | `{ id?, name, kind?, open?, signed?, sortOrder?, logo?, benefits? }` | `{ sponsor }`. Closed unless `open: true`. Send a uuid of your own as `id`: the same save sent again is one sponsor |
| `PATCH /api/admin/sponsors/{id}` | any of these; what is absent stays | `{ sponsor }`. One tap: `{ "open": false }`; undo: `{ "open": true }`. With `ifUpdatedAt`: see below |
| `POST /api/admin/sponsors/logo` | `{ name, size }` | `{ logo, url, contentType }`: PUT the picture to `url` with that type, then save with `logo` |

`AdminSponsor`: `id, name, kind, open, signed, sortOrder, logoUrl, benefits: { core, packs, academy, new }, updatedAt, updatedBy, inPerks`.
A text is up to 500 characters; `""` = this audience sees nothing. A logo is png, jpg or webp, up to 5 MB. A bad field: `400 { code: "bad_request", fields }`.
A logo that is not what it says: `422 bad_content` / `too_big` / `empty_file`; not sent: `409 not_uploaded`.

**Over the version that was read (PATCH only, optional):** `ifUpdatedAt` = the sponsor's `updatedAt`, the exact text of the last answer (not
parsed and written again: it has microseconds). If the sponsor was saved since, by anybody and in any field, the open switch too:
`409 { error: "changed", code: "changed", sponsor: AdminSponsor }`, the sponsor as it is saved now, and nothing was written. Every save changes `updatedAt`,
so the next one sends the `updatedAt` of the last answer. Not sent: saved over whatever is there, as before. Not a time: `400`, `fields: ["ifUpdatedAt"]`.
A `409 not_uploaded` is about the logo: tell them apart by `code`. An older server ignores the field and never answers `changed`.
The website's page and the app send it on every change. Another field that changed: they take it and save again, at most twice. The same field: both texts are shown and the person chooses.

## Native neighbour

`Features/Sponsors/SponsorModel.swift` (`Sponsor.parse`, `SponsorLoad.classify`), `SponsorCard.swift`,
demo fixture `SponsorDemo.swift`. Branch `r-sponsors` (810f957fe).
