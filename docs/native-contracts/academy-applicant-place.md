# The applicant's card: track, level, and the move to the club

`PATCH /api/academy/candidates`, the same route and gate as the other actions of the card: **admin, super user or
academy manager**. Everybody else gets 403. `GET` says it beforehand: `canPlace: true` (absent on an older server: do not
offer the change). App switch: `native_mgmt_applicant_card` (off). No migration, no mail, no notification.

| Body (with `id`) | Answer |
|---|---|
| `{ action: 'place', track?, level? }` | `{ ok, intake }`. `track`: `teams`, `online` or null. `level`: 5 to 9 or null. A missing key stays as it is, null clears. |
| `{ action: 'to_club' }` | `{ ok, requestId }`. The card goes to the archive ("עבר למועדון") and one pending club request is open in their name. The club approves them, with a pack, as always. |
| `{ action: 'from_club' }` | `{ ok }`. The way back, while the club has not decided. `restore` does the same for such a card. |

The choice is written in the form's own words (`intake.focus`, `intake.group`), so every list reads it. `intake.staffPlace`
keeps `{ at, by, focus?: { form }, group?: { form } }`: what staff chose, and what the person had answered. A form sent again
does not undo it. The account the form opened gets the same, and `academy_track`. An existing member's row is never written.

Refusals, by `code`: `accepted` (after the acceptance the trainee's own page is the place), `archived`, `changed`, `no_schema`,
`has_account`, `decided`, `not_moved` (409); `bad_request`, `no_email`, `u21_member` (400).

## Seven stages

`form`, `characterization`, `signup`, `test`, `analysis`, `first_plan`, `whatsapp` (parked: never waited on).
An old `intro_call` event counts as `characterization`; `standing_order` is ignored. Both keys are still accepted from
older builds. `unstep` of `characterization` removes the old mark too.

Pinned by `src/__tests__/academyPlace.test.ts` and `academyFunnel.test.ts`.
