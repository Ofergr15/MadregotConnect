# GET /api/workouts/library — the workout library

Roi 12.12 (T122, PR #528). Server: `src/app/api/workouts/library/route.ts`, logic
`src/lib/workouts/library.ts`, table `workout_library` (migration 406, applied in prod).
Every workout saved into a weekly plan is kept once per pack; this lists them. So are the one-day
session (`PUT /api/day-session`, once it is published) and the personal race workout (`POST /api/staff/personal-workout`).
The save runs after the reply and never fails it. It happens when the switch is on for the club or
for the person who saves.

**מה המשתמש רואה:** המאמן פותח "ספריית אימונים", מסנן לפי סוג / מרחק / דבוקה, ובוחר אימון קיים במקום לכתוב מחדש.

- **Flag:** `workout_library` (default **off**): on for the club, **or** on for the caller. Neither → `404 { code: "not_found" }`.
- **Who:** staff only (`requireStaffCaller`), also with the switch on. Bearer required.
- **Native neighbour:** `Features/PlanBuilder/PlanBuilderFlow.swift` (a "מהספרייה" source when
  adding a day) and `Features/Coach/CoachTools.swift` (entry). The push of a picked item goes
  through `POST /api/coach/packs/overview` — see `coach-packs-overview.md`.

## Request

`GET /api/workouts/library?type=intervals&minKm=8&maxKm=14&group=2&limit=50` — all optional.

| param | values |
|---|---|
| `type` | `long_run`, `intervals`, `tempo`, `fartlek`, `progressive`, `easy` |
| `minKm`, `maxKm` | non-negative numbers, inclusive, `minKm ≤ maxKm` |
| `group` | `1`, `2`, `3` — that pack's workouts plus the club-wide ones (no pack, `group: null`, from a single-pack week) |
| `limit` | 1–200, default 50 |

## Response 200

```json
{
  "available": true,
  "more": false,
  "items": [
    {
      "id": "c0ffee00-0000-4a00-9000-000000000010",
      "name": "8 × 1000",
      "type": "intervals",
      "distanceKm": 12.4,
      "durationSec": 3900,
      "group": 2,
      "workout": {
        "dayOfWeek": 2,
        "name": "אינטרוולים",
        "workoutName": "8 × 1000",
        "description": "התאוששות בהליכה, לשמור על קצב אחיד",
        "steps": [
          { "order": 0, "type": "warmup", "durationType": "distance", "durationValue": 2000, "targetType": "no_target" },
          { "order": 1, "type": "interval", "durationType": "distance", "durationValue": 1000, "repeatCount": 8,
            "targetType": "pace", "targetPaceMinPerKm": 220, "targetPaceMaxPerKm": 225 },
          { "order": 2, "type": "cooldown", "durationType": "distance", "durationValue": 2000, "targetType": "no_target" }
        ]
      },
      "sourcePlanId": "9a8b7c6d-0000-4a00-9000-000000000011",
      "firstSeenAt": "2026-11-03T06:10:00Z",
      "lastSeenAt": "2026-12-08T06:10:00Z"
    }
  ]
}
```

- Newest-seen first. `workout` is the stored `ParsedWorkout` (same shape the plan builder edits);
  `distanceKm` / `durationSec` are estimates and may be `null`.
- **A workout written for one trainee** is kept as its structure only: `group: null`, `sourcePlanId: null`,
  no `description`, no step `notes`, no paces or heart rate (`targetType: "no_target"`), and a `name`
  made from the structure ("5 × 1 ק״מ"). `targetZone` may be there. A workout that cannot be told from
  its structure (work written only in words) is not kept. When a club workout with the same structure
  is in the answer, the trainee's row is left out, so a page may hold fewer than `limit` items.
- `more` (boolean): `true` when the database gave as many rows as `limit`, counted **before** a trainee's row
  is left out, so there may be older workouts. Use it instead of counting `items`. Older servers do not
  send it, and it is absent when `available` is `false`.
- `{ "available": false, "items": [] }` = the table is missing — show the empty state, not an error.

## Screen states

| state | show |
|---|---|
| loading | list skeleton (5 rows) under the filter chips; chips stay tappable |
| empty (no items, no filters) | "הספרייה תתמלא מעצמה מהתוכניות שתפרסם" |
| empty (with filters) | "אין אימונים שמתאימים לסינון" + "נקה סינון" |
| `available: false` | same as empty, no filters |
| error | "לא הצלחנו לטעון את הספרייה" + retry |
| 404 | hide the entry (flag off) |

## Errors

| status | `code` | when |
|---|---|---|
| 401 / 403 | — / `forbidden` | no session / not staff |
| 400 | `bad_request` | bad `type` / `minKm` / `maxKm` / `group` / `limit` (`error` names it) |
| 404 | `not_found` | the switch is off for the club and for the caller |
| 500 | `internal` | anything else |

# POST /api/workouts/library — "שמירה לספר"

25.12 row 44. One workout from the planner's editor into the library, by a tap, also when its week is never published.
Logic: `src/lib/workouts/library-save.ts`.

- **Flags:** `workout_library` as in GET, **and** `workout_library_save` (default **off**, club or person). Either one off →
  `404 { code: "not_found" }`. The app shows the button only when both are on.
- **Who:** staff only (`requireStaffCaller`).

## Request

`{ "workout": ParsedWorkout, "keepNotes": false, "sameName": false }`

- `workout.name` is the name in the library. Its day, its mark and every field that is not the workout itself are ignored.
- `keepNotes` (default false): `description` and the steps' `notes` are stored only when it is `true`. A note with nothing in it but
  paces ("3:30 (3:40) ((3:50))") always stays, and of a note that is left out its paces stay ("קצב 3:50 (4:00) ((4:10))" →
  "3:50 (4:00) ((4:10))").
- `sameName: true` = the person saw that the name is taken and saves this one too.

## Answers

| status | body | when |
|---|---|---|
| 201 | `{ saved: true, item: { id, name, type, distanceKm } }` | it is in the library, for the whole club (`group: null`) |
| 200 | `{ saved: false, already: true }` | the very same workout is there under this name; nothing was written |
| 409 | `{ code: "same_name", items: [{ id, name, type, distanceKm }] }` | another workout has this name (newest five); nothing was written |
| 400 | `{ code: "bad_request" }` | no name (or over 200 letters), no steps, or a step with no amount |
| 503 | `{ code: "not_ready" }` | the table is missing |
| 401 / 403 / 404 / 500 | as in GET | |

A row that is there is never changed or replaced.

# Item 144: the whole book (`workout_book_history`, off)

- `GET ?history=1` (also `q`, `minPace`, `maxPace` in seconds per km, `limit` to 1000; 200, the ordinary route's most, also means all) → the library and the published club weeks of the last
  12 months as one list, each workout once per pack. The answer has `book: { history: "ready" | "failed", copy, update }`; without `book` the
  switch is off and the answer is the ordinary one. `history: "failed"` = the library alone is here. `copy` = this person may save.
  `update` = this person may put a new version in the place of a week's workout.
- An item also has `usedOn` (up to ten days a workout with its name and structure stood in a published week, newest first), `plannedOn` (the
  newest, or `null`), `byHand: true` when somebody saved it by hand (never joined with another row) and, only when this person may write over it, `version`. An id that starts with `week-` is of a workout only a week has.
- Trainees' own weeks, drafts and one-day sessions are not read. A trainee's structure that the library already keeps is there as before.
- `POST` takes `group` (1–3, the paces are of that pack) and `replaces` (an item's id: the new workout takes its place in the book; the week
  stays). With `group` only that pack's row is replaced, and it must be the item's own pack (else 400); without it all the packs' rows are. 400 while the switch is off, 403 `not_yours` for whoever may not update, 409 `changed` when the item is no longer there.
- `PATCH { id, version, workout, keepNotes, sameName }`: a new version of a workout that was saved by hand, by whoever saved it or by an
  admin or a club coach. `200 { saved: true, item }`, `200 { already: true }`, `409 same_name`, `409 changed` (another version is there by
  now, nothing written), `403 not_yours`, `404 gone`. No week, delivery or watch changes.

# The shelf in order (`workout_book_tidy`, off, opened by an admin, 1.1.2027)

With `workout_book_history` on, `GET /api/workouts/library?history=1` answers the same shape, and its list is in order
(`src/lib/workouts/book-tidy.ts`). Nothing is written and every id is the id of a row that was there before.

- `name` and `workout.name` say the main part: `7 × 1 ק״מ`, `14 + 7 + 7 ק״מ`, `קל 45–65 דק׳`. The coach's own name stands in front:
  `ITALIAN MEDIO, 20 ק״מ`. A day of the week is never a name.
- `type` is by the main part, out of the same six. Blocks without a rest that make a long run are `long_run`; fast and slow in turns are `fartlek`.
- The same main part under other days' names, or in other paces, is one workout: the newest row of each pack stays, with `usedOn` of them all.
- Left out: a version of a published week that was replaced before it went out, and a warm-up that stands by itself.
- A workout saved by hand (`byHand`) is as it was. `POST` and `PATCH` read the book as it is, so `replaces` and `id` work as before.
- `mainKey` on every item: what it is, as one string. Compare it, do not read it.

With the same switch, every entry of `GET /api/academy/library` also has `tidy: { key, name?, type?, hidden? }`. The entry itself is as it is stored,
because an edit is checked against it. `name` and `type` (the library's six) come only for an entry whose kind nobody confirmed; `hidden: true` = the
same workout is there already, or it has no main part. `key` equal to a club item's `mainKey` = the same workout stands on both shelves.

# Item 159: no workout twice under two names (`workout_book_no_duplicates`, off, opened by an admin)

**מה המשתמש רואה:** אימון חדש חייב שם. אם יש כבר אימון עם אותם צעדים ואותם קצבים, רואים "כבר יש אימון כזה: <שם>" ובוחרים: להשתמש בקיים, או לשמור בכל זאת בשם אחר.

Asked for the caller (club or person), on the `POST` and the `PATCH` of both shelves: `/api/workouts/library` (the club's) and
`/api/academy/library` (the academy's), on the academy's import (`POST /api/academy/library/import`) and on the composer's templates
(`POST /api/academy/workouts`). Off = all of them answer as above, to the letter. The app reads the switch from `/api/features/me`. Logic:
`src/lib/workouts/book-duplicates.ts`. The table is a new workout; an edit, the import and the templates are below it.

Request: as before, and `saveAnyway: true` = the person saw which workout is there and saves this one too. `sameName` is not read while the switch is on.

| status | body | when |
|---|---|---|
| 201 club, 200 academy | as before, and `duplicatesChecked: true` | saved; nothing like it is in the book |
| the same | `duplicatesChecked: false` | saved, but the book or a part of it was not read: say "לא הצלחנו לבדוק אם יש כבר אימון כזה", never "no duplicate" |
| 400 | `{ code: "name_missing" }` | no name, or nothing in it that can be read |
| 409 | `{ code: "already_in_book", existing: { id, name } }` | the same workout is there; nothing was saved. With `saveAnyway` only when it is there under this very name |
| 409 | `{ code: "name_taken", existing: { id, name } or null }` | another workout has this name; nothing was saved, also with `saveAnyway`: ask for another name. `null` = the shelf refused the name and could not be read |
| 200 club | `{ saved: false, already: true }` | only with `replaces`: the new version is the old one as it is |

- **Use the existing one:** `existing.id` is an item's id in the same shelf's `GET` (the club's with `history=1` when that is on; it may start with `week-`).
- **The same workout** = the same steps in the same order with the repeats written out, to the metre and the second: kind, length, recoveries and
  pace. "interval" and "active" are one kind; a rest and a recovery run are two. The name, the description, the day and the words of a note
  do not count; a pace in a note does ("3:30 (3:40) ((3:50))"), and so do the words of a work step that has no length.
- **Paces:** another pace = another workout. A workout for everybody is found when all three packs have it with their own paces; one pack's
  (`group`), when that pack has it, also inside a workout for everybody. The academy's relative paces are compared as they are written.
- **A name** is the same without regard to case, spaces, quotes and ×/x/*. One pack may use the name another pack has for the same steps.
  With `replaces` and `group`, the other packs' rows of the workout that is replaced do not take its name, also when the new steps are others.
- **Only what this person may see:** the club shelf as `GET` shows it to them (published weeks only with `workout_book_history`), and on the
  academy's the academy shelf and their own. A workout on another coach's own shelf is not compared and not named. The two shelves are not compared with each other.
- **Not asked:** what a published week adds to the library.
- **Two saves at once** of one workout on one shelf: one row, the other gets `already_in_book`. Not promised: two different workouts under
  one name at the same moment on the club shelf; a workout for everybody and the same one for a pack; the academy's and one's own shelf; two saves with `saveAnyway`
  under two names; a workout whose first row was edited into another since.

## An edit or a rename (`PATCH`, both shelves)

Also `saveAnyway`, and the same 400 and 409. A saved edit is 200 as before, with `duplicatesChecked`.

- **A workout is never compared with itself**, and only what the edit changes is asked: new steps, whether that workout is there; a new name,
  whether it is free. A workout that already has a twin can get another name or other words without being asked about the twin again. An edit
  of the words, the type or nothing at all is not compared, and then there is **no** `duplicatesChecked` in the answer.
- `already_in_book` = the edit would make it the workout `existing`: nothing was written. "Save anyway" keeps both, each under its own name.
- The club's answers come in this order: `gone`, `not_yours`, `changed`, `already`, and only then the book. `sameName` is not read.
- The academy: a manager who edits an entry on another coach's own shelf is compared with the academy's shelf alone. `name_taken` with
  `existing: null` = the shelf has that name, on an entry this person does not see or that was not read.
- **Two edits into one workout, the academy's shelf** (no switch): `was: { name, kind, notes, steps }`, as `GET` gave them. When somebody changed the
  workout since, nothing is written: `409 { code: "conflict", entry }`, `entry` = the workout as it is now. A push that was counted meanwhile is no
  change. Without `was` the later edit wins, as before. (The club's shelf has `version`, and says `changed`.)
- Two saves of the very same content on the club shelf are (the table's key).

## The academy's import (`POST /api/academy/library/import`, `{ keys, kinds }` and `{ action: 'fill' }`)

200 `{ written, skipped, duplicates: [{ key, name, code, existing }], duplicatesChecked }`. One duplicate does not stop the others.

- `duplicates` = the rows that were not saved because of this rule: `already_in_book` (in the book, or the same as one before it in this
  import) or `name_taken`. `existing` is `{ id, name }`, or `null` when this manager does not see that entry. `name` = the row's name in the list.
- `skipped` = everything that was not saved, the duplicates too; `written + skipped` = what was asked for.
- `saveAnyway: true` = all of them, or `saveAnyway: [keys]` = only those: saved under the row's own name, which the list already made free.
  `name_taken` stays also then (a name that differs only by × and x, spaces or quotes): the entry that has the name is renamed first.
- Two imports at once: what the other one saved is told as a duplicate and the rest is saved, where without the switch all of it was a 409.
- `GET` does not know the rule: its `status: new` and `fill.toAdd` may count a row that `POST` will say is in the book.

## The composer's templates (`POST /api/academy/workouts`)

`{ name, workout, saveAnyway? }` → 201 `{ workout, duplicatesChecked }`, and the same 400 and 409. Compared with the other templates only,
never with the two shelves. No name and no `workout` is 400 as before. Two templates with no steps are not one workout.

## What apps 47 (bee29c120) and 28 (43523469d) do with these answers

Read in the code, not tried on a phone. Neither knows `name_missing`, `already_in_book`, `duplicatesChecked` or the switch, and neither sends
`saveAnyway`. `name_taken` is known to one other screen only (access groups). Nothing crashes, nothing is lost, and what was typed stays on the screen.

| where | app | a 409 of this rule is shown as | so the person |
|---|---|---|---|
| academy's shelf, new and edit | 47, 28 | "יש בספר כבר אימון בשם הזה." for any 409 | is told the wrong thing when the name is free and the workout is the duplicate: another name does not help, and there is no way to save |
| a day's workout to the academy's book, with the send | 47, 28 | "כבר יש בספר שלך אימון בשם הזה." The send itself is not touched | the same |
| club shelf, new | 47, 28 | "לא נשמר בספר. מה שכתבתם נשאר כאן." | does not learn why, and trying again does not help |
| club shelf, edit | 28 (47 has no such edit) | "לא נשמר. מה ששינית נשאר כאן." | the same |
| import, `keys` and `fill` | 47, 28 | the count from `written`, and `skipped` as "לא נכנסו (שם תפוס או שהשתנו)" | sees how many, not which |
| composer's templates | 47, 28 | 47: "משהו השתבש.", 28: "לא נשמר. נסו שוב." | tries again, and it never helps |

The website reads the codes at every door that saves (the book's new and edit, "save as new", the send's "save to the book", the composer,
the import and the fill): `src/lib/academy/book-refusal.ts` and `src/components/academy/book/BookDuplicate.tsx`. It goes by the answer, not
by the switch, so an answer with no code is shown as before. It says which workout is there and opens it beside what was typed, offers
"save anyway" only where it can help (not under the same name, not for steps that were changed since), and lists the rows an import left out.

**The rule for opening the switch:** only for people, never for the club, and only for those whose app reads these codes and can send
`saveAnyway` (neither 47 nor 28; the first build that has it is written here). The website needs the same first for whoever edits the book
there. A person with an older app keeps working, but cannot save a twin on purpose and is told the wrong reason on the academy's shelf.
