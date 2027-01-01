# One programme for the academy, level after level (drawing 156)

Switch: `academy_one_programme`, admin-only, **off**. Asked for the signed-in coach. Off = every route here answers
`404 { code: "feature_off" }` and nothing else in the server changes. An app that meets a 404 (also without a code: an older
server) shows today's screen.

One coach uploads one plan. It is read for each level apart, checked level after level, and published **once**.
Every trainee gets the paces **as they were written for their level**: nothing is re-priced by a test or by a pace update.

**Whose trainees.** `scope: "all"` for whoever manages the academy (admin, academy manager), `"mine"` for a coach: only their own trainees
are listed, counted and published to. The draft is the signed-in person's own, one for each week. Two coaches with trainees on the same level
each have a draft of their own, and neither can write the other's trainees. A shared trainee gets the first one that is published; for the second coach
that trainee "has a week of their own". (Not decided by the owner: this is the safest reading.)

All routes: JSON, staff session, `Cache-Control: no-store`. `week` is the plan week's Sunday, `YYYY-MM-DD`: this week or one of the next four.
`dayOfWeek`: 0 = Sunday. Unknown fields may be added; ignore them.

| Route | Body | Answer |
|---|---|---|
| `GET /api/academy/programme?week=` | | `200` State |
| `POST /api/academy/programme` | `{ week, text? , image? (base64), replace? }` | `202` State, `state: "reading"`. Ask GET every 3 s |
| `PUT /api/academy/programme` | `{ week, rev, action, … }` | `200` State |
| `DELETE /api/academy/programme?week=&rev=` | | `200` State, `state: "none"`. Only a draft nobody got anything from |
| `POST /api/academy/programme/publish` | `{ week, rev, send, notify, levels? }` | `200` State with `publication`; allow 60 s |

## State

```jsonc
{
  "week": "2027-01-03",
  "id": "uuid" ,                  // null with state "none"
  "rev": 7,                       // send it back with PUT, DELETE and publish. 0 with state "none"
  "state": "draft",               // none | reading | failed | draft | publishing | partly_published | published
  "scope": "all",                 // all | mine
  "trainees": 37,                 // everybody in scope
  "source": { "kind": "text", "text": "…" },   // text | image | pdf. For a photo: what was read from it, in words. null with "none"
  "error": null,                  // with "failed": { "code": "empty_parse" } (codes below)
  "levels": [ Level ],            // EVERY active level of the academy, by number, also one that was not in the plan
  "unknownLevels": [ { "id": "u1", "name": "10", "text": "ראשון 4 קל", "placedIn": null, "leftOut": false } ],
  "notGetting": {
    "ownWeek":          [ { "id", "name", "level": 5 } ],     // has a week of their own, or a coach is preparing one. Not touched
    "levelWithoutPlan": [ { "id", "name", "level": 9 } ],     // level null never appears here
    "noLevel":          [ { "id", "name" } ],
    "online":           [ { "id", "name", "hasWeek": true } ],
    "away":             [ { "id", "name", "level": 5 } ]      // NEW 28.12. Not training on some day of this week. Never says why. Absent = []
  },
  "counts": { "gets": 22, "notGetting": 15, "approved": 2, "toApprove": 5 },
  "canPublish": false,
  "blocked": [ { "code": "not_approved", "levels": [6, 7] } ],   // empty when canPublish
  "messageApproval": "needed",    // needed | unread | absent. As in plan-builder: the message waits for the owner
  "publication": null
}
```

`counts.toApprove` = levels that have a plan (approved or not). `approved` = those of them that are approved. A level that was not in the plan is in neither.
`gets` and `notGetting` are counted for whoever has not got it yet **and** whoever did, so 22 + 15 = 37 before and after.

**`notGetting.away`** (added 28.12, optional for an app): injured, or on a break on any day of this week that is still ahead (a break that ends before the week starts is none). They get no week, no watch and no
message, and are not in a level's `gets`. Somebody who also has a week of their own, no level or is Online is in that list, as before. They are counted in
`counts.notGetting`. When they are back, the next GET has them in `gets` and `canPublish` is true again. Somebody who got the week and was away afterwards
stays in `got`; what was not sent to them yet waits, and does not make the state `partly_published`.

What an app adds to show it: a list `away`, read from `notGetting.away` with the same person shape (`id`, `name`, `level`), an absent key read as empty; and one more
row in the "not getting" list, with neutral words and no reason. Without it the app decodes as before, and its count is higher than the names under it.

### Level

```jsonc
{
  "level": 5, "bandId": "uuid", "name": "רמה 5",
  "state": "to_check",            // none (not in the plan) | to_check | approved | left_out ("leave without a plan")
  "workouts": [ ParsedWorkout ],  // with the answers in it. A rest nobody wrote is NOT in it until it is answered
  "sessions": 4,
  "km": 38.3,                     // null while a distance is not known
  "kmPartial": true,              // only when some of it is by time or open: the km are of the rest
  "sameAs": [7],                  // levels that hold the same plan now
  "takenFrom": null,              // 6 = "take from another level"
  "questions": [ Question ],
  "marks": [ { "kind": "warmup", "dayOfWeek": 2, "partIndex": 1 } ],  // warmup | cooldown: not written. Said, stops nothing
  "notRead": [ "בכל שבת: מתיחות" ],   // lines for all levels that were not put in a workout. Show them
  "gets": [ { "id", "name", "watch": true } ], "ownWeek": [ { "id", "name" } ]
}
```

`watch` of a person in `gets`: a watch is connected now, so the send reaches it. Without one the week is in the app alone.
A level with nobody in `gets` can be kept as a draft; it needs no approval and is never published.

### Question

```jsonc
{ "id": "rest.2.1.1-1", "kind": "rest",       // rest | distance
  "dayOfWeek": 2, "partIndex": 1, "stepPath": [1,1],   // where it is in the plan as read, for a label only
  "written": "no",                            // no | unknown (a rest that was read, and nobody knows if it was written)
  "said": null,                               // distance: what is written, "1?"
  "read": { "seconds": 90 },                  // only with "unknown": what was read. NEVER show it as chosen
  "reps": 6,                                  // of the set, when it is in one
  "answer": null }
```

`answer: null` = not answered: the level can not be approved. Nothing is ever chosen beforehand.

Answers: `rest`: `{ "seconds": 90 }` (5–1800) · `{ "metres": 200 }` (50–5000) · `{ "none": true }`.
`distance`: `{ "metres": 16000 }` (100–100000) · `{ "open": true }` ("no distance, leave it so").

## PUT actions

| action | fields | |
|---|---|---|
| `answer` | `level` (or `levels: [6, 7]`, both with the same plan), `answers: { [questionId]: answer \| null }` | null takes an answer back |
| `approve` | `levels: [6, 7]` | all of them or none |
| `edit` | `level`, `workouts: ParsedWorkout[]` | the level's whole week from the editor ("write it now" too). A day that did not change keeps its questions; a day that did is the coach's own and has none, except a set still without a rest, which is asked |
| `mark` | `level`, `dayOfWeek`, `partIndex`, `on: boolean` | one switch "אימון קבוצתי". The approval stays |
| `take_from` | `level`, `from` | copies the plan **with its paces**; it has to be approved for this level too |
| `leave_out` | `level` | "leave without a plan" / "do not keep". Its plan goes from the draft |
| `place` | `id` (of `unknownLevels`), `level` or `null` ("do not put in"), `replace?` | |

Every change of a level takes its approval off, except `mark`.

**`mark`, "אימון קבוצתי"** (added 31.12.2026, Ofer: the group workouts are the quality workouts, set on Saturday before the send). Every workout in `workouts`
carries `important: true | false`, the same field as "אימון חשוב" in the plan entry. It starts true for the first workout that is not optional on each of the
club's group days (`reminder_config.teamDays`; Tuesday and Friday when they are not set or not read) and false for the rest. It goes out with the
week, and nothing a trainee runs changes by it. What it starts elsewhere (the question after the run, the staff's summary) waits for `important_workout_mark`.
A workout without the field = a server that does not have this: show no switch. A level that is out can not be marked here (`409 already_published`). `edit`
takes the marks as they are sent. Two levels with the same runs and other marks are not `sameAs`.

## Publish

`send`: to the watches too. `notify`: tell the trainees (what the switch in the drawing says). Both are required booleans.

**One pack at a time** (added 31.12.2026, Ofer: "the send is by pack for now, not together"). `levels: [5]` publishes level 5 alone: only it has to be
approved, nobody on another level is written, sent to or told, and a watch that failed there is not tried again. The other levels stay open: they can still be
answered, changed, approved and published after it. Without `levels` everything is published together, as before. An empty list, something that is not a
number, or a level that is not active is `400 bad_level`, never "all".

For it every Level carries two more fields: `out` (somebody on it got the week) and `canPublish` (a press for this level alone has something to do).
An app that sends by level goes by these two and not by the top `state`, which is `published` as soon as the first level is out, and not by the top
`canPublish`, which is about all of them. While the owner approves group messages, each level is a question of its own.

Order: every trainee's week is saved first, then watches, then messages. No step is started after 40 s.
**Pressing again** goes on from there: whoever has it is not written, not sent and not told again. Send the same `send` and `notify`.

```jsonc
"publication": {
  "of": 22,
  "got":     [ { "id", "name", "level": 5, "watch": "sent", "message": "sent" } ],
  "missing": [ { "id", "name", "level": 6, "reason": "being_edited" } ],
  "watches": { "sent": 18, "failed": 2, "notYet": 0, "noWatch": 2, "notAsked": 0 },
  "messages": { "sent": 0, "waits": 22, "lost": 0, "notYet": 0, "unknown": 0, "notAsked": 0 }
}
```

`got.length + missing.length === of`, always. `state` is `partly_published` while `missing` is not empty, or a watch or a message was not reached in time.

- `missing.reason`: `being_edited` (somebody has this week open now) · `week_changed` (a week appeared meanwhile; it is not written over) ·
  `save_failed` · `not_read` · `no_time` · `no_days_left`.
- `watch`: `sent` · `failed` (the plan is in the app; pressing again tries once more) · `not_yet` (no time; press again) · `no_watch` (no Garmin
  account: this includes an Apple Watch, which is sent to from the personal page as today) · `not_asked`.
- `message`: `sent` · `waits` (for the owner's yes) · `lost` (it could not be sent or put to the owner; not tried again) · `unknown` (the server stopped in the middle
  of sending: it may have gone, so it is never sent twice) · `not_yet` · `not_asked`.

- Two people who publish the same file at one moment: whoever writes a trainee's week first tells them; for the other it is `week_changed`, also with the very same days.
- `week_changed`: they have a week of their own now, so they are in `notGetting.ownWeek` too, and the next press leaves them.
- `watch: "no_watch"` is also said of a trainee marked "monitoring only". `not_asked` also: nothing of the week is left to send, or their coach changed it since.
- After a publish `canPublish` is true only while there is something to finish: somebody missing, a step not reached, or a watch that failed. Use it for the button.
- `send: false` is final for whoever got it: their watch is sent to from "send to everybody ready", as today.
- `recorded: false` (rare) = the weeks are out and the draft could not be written afterwards. Show the lists as always; ask GET before another press.
- 404, 409 and 503 `not_read` from here = nothing was published by this press. No answer at all = ask GET: `publishing` until it ends, then the lists.

After somebody on a level got it, that level can not be changed here (`409 already_published`); a change is made in the trainee's own week.

## Errors

`{ error, code, … }`. Text in `error` is for logs.

| status | code | |
|---|---|---|
| 400 | `bad_week` · `bad_body` · `bad_answer` · `bad_level` | nothing was changed |
| 402 / 502 / 503 / 504 | never from here: the reading's failure is `state: "failed"` | |
| 403 | `no_trainees` | a coach with no academy trainees |
| 404 | `feature_off` · `no_draft` | |
| 409 | `rev_changed` | the draft changed since. Body has `state` (a State): show it |
| 409 | `draft_exists` | POST without `replace: true` over a draft. Body has `state` |
| 409 | `answers_missing` | approve. `levels: [{ level, questions: [id] }]` |
| 409 | `not_ready` | publish. `blocked`, as in State |
| 409 | `level_has_plan` | place over a level that has a plan, without `replace` |
| 409 | `already_published` | |
| 409 | `publishing` | a publish of this draft is running. GET until it ends |
| 415 | `unsupported_file` | |
| 503 | `not_read` | people or weeks could not be read. Nothing was published, and no list is shown as empty |

`blocked` codes: `not_approved` (`levels`), `nobody`, `reading`.
`error.code` with `failed`: `empty_parse` · `no_levels` (a plan was read and no level is named in it) · `parse_timeout` · `insufficient_credits` · `rate_limited` · `unsupported_file` · `file_too_large` · `parse_failed`.

Known gap: the photo itself is not kept on the server. The app has it while the screen is open; afterwards "the source" is `source.text`.
