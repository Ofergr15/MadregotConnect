# Sign-up questionnaire → assignment (`POST /api/public/signup/status`)

**מה המשתמש רואה:** בסוף השאלון המצטרף רואה לאן הוא מתאים — דבוקה מסוימת, אקדמיה פרונטלית או אקדמיה אונליין — בזמן שהוא מחכה לאישור.

Roi 12.12, item 13: the questionnaire ends with a pack, the frontal academy or the online academy.
Rule: `src/lib/join/assignment.ts` (`assignmentFor`, pure). Route: `src/app/api/public/signup/status/route.ts`.

- **Flag:** `signup_assignment` (club scope, default **off**). Off → the field is absent; nothing else changes.
- **Who:** public, keyed by the applicant's own `{ id, secret }` (unchanged). Only their own answers are read.

## What the sign-up form sends (POST `/api/public/signup`, existing)

`intake` gains one optional answer: **`canAttend: boolean`** — "can you come to the club's
practices?". Send it only when the form asked it; leave it out otherwise.

```json
{ "intake": { "bestDistance": "half", "bestSeconds": 4500, "race": "תל אביב", "year": 2026,
              "noRace": false, "academyInterest": true, "canAttend": true } }
```

## The rule (in order)

1. `canAttend === false` → `academy_online` (`reason: "cannot_attend"`).
2. A best time → marathon equivalent (Riegel, `t·(d2/d1)^1.06`) → the fastest pack whose `SUB H:MM`
   goal it is within → `pack` + `packId` (`reason: "fits_pack"`). The same `recommend()` the join flow shows.
3. Slower than every pack → `academy_frontal` (`"slower_than_packs"`); no race / no usable time →
   `academy_frontal` (`"no_time"`).

`academyInterest` alone does not override a pack fit — the approver sees it and decides. The
assignment is a **suggestion shown to the applicant**; approval still places them (`group` in the
answer once approved is the real one).

## Response (POST `/api/public/signup/status` `{ id, secret }`)

Existing fields unchanged, plus `assignment` (any status, while the flag is on):

```json
{
  "status": "pending",
  "createdAt": "2026-12-12T15:00:00Z",
  "notify": null,
  "approvers": ["רועי"],
  "assignment": { "kind": "pack", "packId": "g-uuid-2", "reason": "fits_pack", "marathonEqSec": 9312 }
}
```

```json
{ "assignment": { "kind": "academy_online", "reason": "cannot_attend", "marathonEqSec": null } }
```

- `kind`: `"pack" | "academy_frontal" | "academy_online"`; `packId` only for `pack` (match it to
  `GET /api/public/groups` for the name and colour).
- `assignment` absent = flag off, no questionnaire on the request, or it couldn't be read. Render the
  screen without it — never as an error.

## Errors

Unchanged: `404 { error: "not-found" }` (wrong id/secret), `429 { error: "too-many" }`, `500 { error: "failed" }`.
The assignment itself never produces an error.

## Native neighbour

`Features/Onboarding/PendingMemberView.swift`, fed by `Core/Onboarding/OnboardingClient.swift`
(`signup/status`) and `OnboardingModels.swift` — add an optional `assignment` to the status model.
The `canAttend` question goes in the sign-up questionnaire next to the existing `academyInterest`.

## Screen states

| state | show |
|---|---|
| loading | the pending screen as today |
| `assignment` absent | the pending screen as today — no placeholder |
| `kind: "pack"` | "נראה שתתאים לדבוקה <name>" with the pack colour (`GET /api/public/groups`) |
| `academy_frontal` | "נראה שתתאים לאקדמיה (אימונים במועדון)" |
| `academy_online` | "נראה שתתאים לאקדמיה אונליין" |
| error | as today (the assignment never errors on its own) |

Always add "ההחלטה הסופית אחרי אישור המאמן".
