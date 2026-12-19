# U21 questionnaire fields: what the native form must send

Pinned by `src/__tests__/u21FieldSpecContract.test.ts`; source `src/lib/u21/intake.ts` (`U21_FIELDS`).
These go inside `answers` of `POST /api/u21/register` (see `u21-register.md`).

| key | type | required | notes |
|---|---|---|---|
| firstName, lastName | string | yes | |
| email | string | yes | valid email |
| phone | string | no (optional — App Review 5.1.1(v)) | when sent non-empty: `0` + 8–9 digits; spaces/dashes ignored; missing or empty is stored as null |
| birthDate | string `YYYY-MM-DD` | yes | age 16–21 |
| guardianName | string | **only if age < 18** | the parent's typed full name, **2–80 characters** after the trim; dropped for adults |
| guardianPhone | string | **only if age < 18** | same rule as `phone` (`0` + 8–9 digits; spaces/dashes ignored); dropped for adults |
| guardianConsent | **boolean** `true` | **only if age < 18** | the "I approve" checkbox: anything but `true` → 400 |
| framework | radio | yes | מכינה קדם־צבאית · שנת שירות · תיכון · אחר |
| frameworkOther | string | no | only when framework = אחר |
| goal | string | yes | |
| targetDate | string date | no | |
| experience | radio | yes | אין ניסיון · פחות משנה · 1–3 שנים · יותר מ־3 שנים |
| fitnessResults, otherTraining, injuries, preferences | string | no | |
| runsPerWeek | radio | yes | 0 · 1–2 · 3–4 · 5+ |
| weeklyKm | **numeric string** | no | e.g. `"15"`, ≤ 300 |
| strengthExperience | radio | yes | אין · מעט · מתאמן/ת באופן קבוע |
| availableDays | string[] | yes, ≥ 1 | ראשון · שני · שלישי · רביעי · חמישי · שישי · שבת |
| equipment | string[] | no | ללא ציוד · מתח · משקולות · חדר כושר · גומיות · מסלול / מגרש |
| sleepHours | radio | yes | פחות מ־6 · 6–7 · 7–8 · יותר מ־8 |
| recovery | radio | no | טוב · בינוני · עייף/ה רוב הזמן |
| chestPain, fainting, bonePain, acuteInjury | `"yes"` / `"no"` | yes | draft red flags; never change the response |

**Option strings are compared byte-for-byte.** `1–3` uses an en dash (U+2013), `יותר מ־3` uses
the Hebrew maqaf (U+05BE). A plain hyphen fails with 400. Copy the strings, don't retype them.

Tracks: `basic` · `advanced` · `pro` (lowercase). **Don't show prices**: the plan forbids it until
approved. Note that `U21_TRACKS[].priceIls` exists in the server lib and the web `/u21` page
currently renders it.

## Parent sign-off (F5, 13.12) — placeholder wording

Under 18 the form ends the personal block with the parent / guardian sign-off: typed full name, phone, and an
"I approve" checkbox. Validated on the server (`validateU21Intake`): name 2–80 characters, phone as above, checkbox
must be `true`; any failure is `400 { error: "validation", errors: { guardianName | guardianPhone | guardianConsent } }`.
Stored on the `u21_registrations` row (`guardian_name`, `guardian_phone`, `guardian_consent`; the table's
`u21_guardian_for_minors` CHECK requires all three for a 16–17 band). Nothing is written to `youth_guardian_consent`
yet (it is keyed by an athlete row, which does not exist at intake).

**All wording here is a PLACEHOLDER, pending the lawyer:** the field labels ("(נוסח טיוטה)") and the sentence beside
the checkbox, `GUARDIAN_APPROVAL_TEXT` in `src/lib/u21/intake.ts`:

> [נוסח זמני — ממתין לאישור עו״ד] בסימון התיבה ניתן אישור הורה או אפוטרופוס להצטרפות לתוכנית.

Native: show it under the checkbox, verbatim, until the approved text replaces it. Flags `u21_entry` / `youth_u21`
stay off.
