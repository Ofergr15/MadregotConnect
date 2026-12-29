# U21 as manual contact only

Switch `u21_contact_only`: club-wide row only, admin-only, default **off**, in `GET /api/features/public`. Off = a send and a mark answer
`404 { code: "feature_off" }` (an admin still reads and erases what was left) and `/u21` is closed (or, with `u21_entry` alone, the long form). On = the person leaves four details and the staff phone. No account, no athlete
row, no app, no watch, no payment, no mail and no push. While it is on, `/u21` and the card on the
registration page have the short form alone, and `POST /api/u21/register` takes the short body below and refuses the long one, also when
`u21_entry` is on. With both switches off `/u21` asks for nothing. A switch that was not read is
closed in both places: `/u21` asks for nothing, and a send, short or long, answers 503 `unavailable`.

Needs `supabase/drafts/u21_contact_requests.NOT-RUN.sql`. Before it a send answers 503 `unavailable`.

## POST /api/u21/contact (public)

`{ fullName, phone, birthDate: "YYYY-MM-DD", parentPhone?, website: "" }`. Any other key refuses the whole body: `400 { code: "unknown_field" }`, nothing kept.

| age on the day (Israel) | |
|---|---|
| under 16 | `400`, `errors.birthDate = "under_16"`, nothing kept |
| 16 and 17 | `parentPhone` required |
| 18 and up, also over 21 | `parentPhone` dropped when sent; the staff decide |

- `200 { ok: true, status: "received" }`: the row is there, or the same details are waiting already (one row).
- `400 { code: "validation", errors: { fullName | phone | birthDate | parentPhone: "required" | "invalid" | "under_16" } }`
- `429 too_many`: 10 a minute for an address, 5 an hour for a network and a phone number together, and 40 an hour for a network. The first is counted by each server alone, the other two in the database (`onboarding_events`, step `u21_contact_asked`, keyed hashes only, deleted after 2 days). A send that was not kept does not count toward the last two.
- `404 feature_off`, `503 unavailable` (also when the limit could not be counted, or `ENCRYPTION_KEY` is missing), `500 not_saved`: **not sent**. `504 no_answer`: not known; the same details again open no second row.

The form says so in words and keeps what was typed.

## The staff's list: an admin or the super user alone

Refused with 403 `forbidden`: a runner, a pack leader, a coach, an academy coach, an academy manager, a youth coach, an account marked as youth
whatever its role, and anybody while viewing the app as another person. `Cache-Control: private, no-store`.

- `GET /api/u21/contact/requests?status=open|contacted|not_relevant|all` → `{ items: [{ id, fullName, phone, birthDate, age, parentPhone, status, createdAt, statusAt }], more, canMark }`. Also after the switch is off, and then `canMark` is false. 503 `unavailable`: there is no table.
- `PATCH /api/u21/contact/requests/{id}` `{ status }` → `{ item }`. Changes the status and its time only. 409 `already_open`: the same details were sent anew. While the switch is on alone.
- `DELETE /api/u21/contact/requests/{id}` → `{ ok: true }`. For good, also after the switch is off.

Pinned by `src/__tests__/u21Contact.test.ts` and `src/__tests__/u21ContactPages.test.tsx`.
