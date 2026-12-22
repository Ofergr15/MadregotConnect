# Mark a registrant as a U21 youth (S5, admin only)

**מה המשתמש רואה:** אדמין פותח הרשמה שמאמן הנוער אישר, בוחר את החשבון של הנער או הנערה ומסמן "נוער". מאותו רגע החשבון נמצא בעולם הנוער הסגור: רק הוא והצוות רואים את הריצות שלו, והאפליקציה פותחת את מעטפת הנוער.

Flag `youth_admin_mark` (club scope, default **off**; off → 404 `feature_off`).

## POST /api/youth/registrations/{id}/mark

Body: `{ "athleteId": "<uuid>" }` (any other key → 400). Admin or super user only. Writes are refused in view-as.

| answer | when |
|---|---|
| `200 { ok: true, athleteId, already: false, consentRecorded }` | marked |
| `200 { ok: true, athleteId, already: true }` | the athlete is already youth (nothing written) |
| `400 bad_request` | body is not `{ athleteId: uuid }` |
| `403 admin_only` / `403 view_as` | not an admin (the youth coach included) / viewing as someone |
| `404 feature_off` / `not_found` / `athlete_not_found` | flag off / no such registration / no such athlete |
| `409 not_approved` | the registration is not `accepted` (the youth coach approves first, Y4) |
| `409 guardian_approval_missing` | under 18 without a complete stored parent sign-off (Y7, re-checked) |
| `409 age_out_of_range` | not 16–21 today (birth date on the registration, Israel calendar day) |
| `409 athlete_inactive` / `staff_account` / `extra_roles` | removed / a staff role / any extra role on the athlete |
| `409 email_mismatch` | the athlete's email is not the registration's (case-insensitive) |
| `503 unavailable` | migration 414 (or 199) not applied |

`Cache-Control: private, no-store` on every answer.

## What it writes

1. `youth_health` (upsert): `red_flags` from the questionnaire; `cleared_at` = the approve time when any flag is set.
2. `youth_guardian_consent` (under 18 only): parent name + phone, `method: in_app`, `consent_version: u21-register-placeholder` (the wording is pending the lawyer), `consented_at` = the submit time, `recorded_by` = the admin.
3. `athletes`: `is_youth = true`, `role = 'u21'` — last, so an earlier failure leaves the athlete unchanged. The youth list cache (60 s) is cleared on this instance.

No un-mark route. No mail or push. Pinned by `src/__tests__/youthAdminMark.test.ts`.
