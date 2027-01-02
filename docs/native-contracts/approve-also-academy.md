# Approving somebody who also waits for the academy

One person can sign up for the club and for the academy. Before an approval into the club the server looks for an open
academy card of the same person (mail, phone, or the same name in Hebrew or English letters) and asks. No switch.

Applies to `POST /api/admin/approve`, `POST /api/admin/registrations/approve` (`action: "approve"`) and
`POST /api/admin/join-requests/{id}/decision` (`action: "approve"`).

## The question: 409, nothing was written

```json
{ "code": "waits_for_academy", "error": "waits_for_academy", "message": "יש גם טופס פתוח לאקדמיה בשם הזה. ...",
  "academy": { "name": "דנה לוי", "since": "2027-01-01T16:39:00Z", "from": "form", "sure": false } }
```

- `from`: `form` = they sent the academy's form; `file` = only a line in the academy's own file.
- `sure`: the same mail or phone. `false` = by name only: say that it may be somebody else.
- `since` may be null.

Ask "למועדון / לאקדמיה / ביטול", and send the same body again with `place`.

## `place: "club"`

The approval as always, and the same answer as always.

## `place: "academy"`

`200 { "ok": true, "placed": "academy", "code": "placed_academy", "name": "..." }`. **Nobody was let in and nothing was
sent**: say "עבר לאקדמיה", never "אושר". The person leaves the club's list and waits on the academy's board for a coach
(`docs/native-contracts/` of the academy's acceptance). Refresh both lists. A refusal is 4xx with `code` and a Hebrew `message`.

A build that does not know this code shows `message` and approves nobody.
Pinned by `src/__tests__/alsoAcademy.test.ts`.
