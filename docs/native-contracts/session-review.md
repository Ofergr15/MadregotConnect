# /api/session-review, /api/session-review/summary, /api/session-review/questions

**מה המשתמש רואה:** אחרי אימון האיכות או הארוכה של שלישי ושישי, מי שהשתתף באימון הקבוצתי מקבל פוש "איך היה האימון
הבוקר?" ועונה: RPE (מאמץ 1–10, מתחיל ממה שסימן בשעון, ואפשר לשנות) והערה חופשית. בשבת בערב כל מי שרץ באותו שבוע מקבל "איך היה
השבוע?" ועונה RPE 1–10 והערה. אדמין יכול להוסיף לסקרים עד 3 שאלות משלו (בחירה או טקסט). הצוות רואה את
התשובות לכל אימון ולכל שבוע.

- **Flag:** `session_review` (default off), resolved per caller (club / squad / athlete rows as usual).
  Off → `404 { code: "not_found" }`.
- **Migration:** `453_session_reviews.sql` (paste by hand). Both tables are service role only.
- **Two kinds:** `session` keyed by the session date; `week` keyed by the plan week's Sunday (Sun–Sat).
- **Which mornings:** a Tuesday or Friday (`TEAM_DAYS`) whose plan is a quality session or a long
  run (`loadQualityWorkout`). An easy morning is not reviewed.
- **Who answers a session:** the coach's presence mark when there is one (it wins both ways); otherwise ran with
  the group (GPS) or checked in. **A week:** at least one run in that plan week. Active, approved members only;
  coaches are not asked. Someone who already answered may still change it.
- **Window:** session: the day and the next day. Week: Saturday to Monday (Israel dates).
- **Pushes:** session 10:00–14:00 on the day; week 18:00–21:00 Saturday. Once per runner (ledger).

## GET /api/session-review[?kind=session|week][&date=YYYY-MM-DD]

Self only (no athlete id is read). Without `date`: the newest open one (session: today, else yesterday; week: the
week that ended on the last Saturday, until Monday).

```json
{
  "kind": "session",
  "target": { "date": "2026-12-15", "endDate": null, "workout": "6×1000" },
  "eligible": true,
  "open": true,
  "questions": [{ "id": "uuid", "kind": "session", "reviewDate": null, "question": "…", "options": ["…", "…"] }],
  "garminRpe": 8,
  "review": { "rpe": 7, "comment": null, "answers": { "uuid": 0 }, "anonymous": false, "at": "…" }
}
```

For a week `endDate` is the Saturday and `workout` is null. `garminRpe` is the caller's own RPE from the watch
(Garmin Self Evaluation, `athlete_activities.perceived_rpe`), 1–10 or null: for a session the longest run that
morning (before 14:00) they rated; for a week the week's rated runs weighted by duration. The form starts from
it when there is no answer yet, and the runner can change it. `target: null` = nothing to review. `options: null`
= free-text question.

## POST /api/session-review

```json
{ "kind": "session", "date": "2026-12-15", "rpe": 7, "comment": "optional, ≤500",
  "anonymous": false, "answers": { "<questionId>": 0, "<textQuestionId>": "≤300 chars" } }
```

`rpe` 1–10 is required (there are no stars). A choice answer is the
option's index. Any other key, or an answer to an id that is no question, is `400`. An answer to a question
taken down since is dropped, and a stored answer to it stays as it was. `comment` and `anonymous` left out
of an update keep what was stored (a new review is named, with no note); send `"comment": ""` to clear the note.
The same for `answers`: a stored answer stays unless the body names that question; send `""` to clear a text answer.
An answer saved with a name stays named: sending it again with `anonymous: true` is `409 { reason: "named_already" }`
(staff have already read it as that runner's). A form should turn the switch off for a named answer and say so.
An anonymous answer may be changed to named.
Errors: `403 { reason: "not_participant" }`, `409 { reason: "closed" }`, `409 { reason: "named_already" }`, `404 { reason: "no_session" }`,
`403 { code: "view_as_read_only" }`, `400`.

## GET /api/session-review/summary[?from&to] — staff only

Default: the last 4 weeks. At most 56 days. Newest first; one with no answers is listed with `answered: 0`.

```json
{ "sessions": [{ "kind": "session", "date": "2026-12-15", "endDate": null, "workout": "6×1000",
  "participants": 14, "answered": 9, "averageRpe": 6.8,
  "rpeCounts": [0, 0, 0, 1, 2, 3, 2, 1, 0, 0],
  "questions": [{ "id": "…", "question": "…", "options": ["…"], "counts": [5, 4], "texts": [] }],
  "reviews": [{ "name": "…", "athleteId": "…", "rpe": 7, "comment": "…", "answers": {}, "at": "…" }]
}], "weeks": [ "…same shape, kind week, endDate the Saturday…" ] }
```

An answer sent with `anonymous: true` has `name`, `athleteId` and `at` null for every caller, the owner included.
Staff see anonymous answers only once a review has at least 4 of them (`ANONYMOUS_MIN`). Below that they are left out
of everything about that review: `reviews`, `answered`, `averageRpe`, `rpeCounts` and the questions' `counts` / `texts`.
From 4 on they come after the named answers, ordered by what they say, never by time. Show the rule to staff and to
the runner who picks "without my name".

## /api/session-review/questions — the admin's own questions

`GET` (staff): `{ questions: [active], mayWrite }`. `POST` / `DELETE ?id=` write: owner, admin, or a club survey
sender (the same people who send surveys today); other staff `403`, view-as `403`.

```json
{ "kind": "session | week", "reviewDate": "YYYY-MM-DD or omitted for every review", "question": "≤200",
  "options": ["2–6 options, ≤60 each"] }
```

Omit `options` for free text. A week question's `reviewDate` is its Sunday. At most 3 on one review
(`409 { reason: "too_many" }`). Deleting takes the question off new reviews; answers already given stay on the summary.

## Pushes

Kinds `session_review_prompt` / `week_review_prompt`, category `workouts`, url
`/dashboard/session-review?[kind=week&]date=…`, fixed text, no answer text.
