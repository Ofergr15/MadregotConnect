# Coach week suggestion — /api/coach/week-suggestion

**מה המשתמש רואה:** המאמן פותח "הצעה לשבוע הבא" לדבוקה, מקבל טיוטה שנבנתה מארבעת השבועות האחרונים ומהביצוע שלהם, עורך, ומאשר. רק האישור מכניס את השבוע לתוכנית — כטיוטה שהמאמן שולח כרגיל. הרצים לא רואים הצעות.

Roi 12.12 item 12, **option a**. Native `r-ai-suggest` (`PlanBuilder/WeekSuggestion.swift`, `WSParse`, `HTTPWeekSuggestionClient`).

- **Flag:** `ai_week_suggest` (new flags.ts row, default off) for the caller; club scope for a staff account with no athlete row. Off → `404 { code: "feature_off" }` (app: "עוד לא זמין").
- **Auth:** `Authorization: Bearer <supabase jwt>`, **staff only** (`requireStaffCaller`) → a runner gets `403` (app: no access). PUT / approve refused in view-as (`403 view_as`).
- **Migration 409** (`week_suggestions`) — run after merge. Before it: `503 { code: "unavailable" }`.
- **No LLM.** The draft is a deterministic function of the data (`lib/coach/week-suggestion.ts`).

## GET /api/coach/week-suggestion?group=N

`N` = 1, 2 or 3 (else 400). The target week is **next plan week** (Sunday). First ask builds and stores the draft; later asks return the stored one (with the coach's edits).

```json
{ "suggestion": {
    "id": "uuid", "group": 2, "weekStart": "2026-12-20",
    "workouts": [ { "dayOfWeek": 2, "name": "8 × 400", "workoutName": "8 × 400", "distanceMinKm": 9.5, "distanceMaxKm": 9.5, "steps": [ … ] } ],
    "basis": { "weeks": 4, "completionPct": 82.5, "sourceWeek": "2026-12-06" } } }
```

`suggestion: null` = no sent week to learn from, or this week's suggestion was already approved.

**How the draft is built:** the pack's last 4 **sent** club weeks (`weekly_plans`, `athlete_id IS NULL`, status `pushed`/`partial`; drafts and trainee weeks never count). Each week's completion = matched sessions for this pack (`activity_plan_matches.group_number = N`) ÷ (sessions × the pack's active members). The template = the most recent week at ≥ 70 %, else the best-completed one. Its workouts are copied with the per-copy fields stripped (`workoutKey`, `originalKey`, clipboard artifacts, auto-fix notes); the save re-derives keys and matcher hints. `basis.completionPct` = the average over the weeks used.

**No youth data (Y1):** a youth (`athletes.is_youth`) is neither a pack member nor a completion in the basis — their rows are dropped from the member count and from `activity_plan_matches`. A failed youth read fails closed: the GET answers `500` and stores no draft.

Workouts are the server's dictionaries (ParsedWorkout); the app edits only `name`/`workoutName`, `description`, `distanceMinKm`/`distanceMaxKm` and sends the rest back untouched.

## PUT /api/coach/week-suggestion/{id}

`{ "workouts": [ … ] }` → `{ suggestion }`. Each workout: `dayOfWeek` 0–6, a non-empty `name` (or `workoutName`) ≤ 200, `steps` an array if present; ≤ 21 workouts, ≤ 100 KB. Still a draft — **nothing reaches `weekly_plans`**. Approved → `409 not_draft`. Unknown id → 404.

## POST /api/coach/week-suggestion/{id}/approve

→ `{ "approved": true, "planId": "uuid", "weekStart": "2026-12-20", "group": 2 }`.

Copies the draft into the club's `weekly_plans` row for that week **through the coach save** (`lib/plans/save-week.ts`, the code POST /api/plans runs: normalize, update-or-insert, plan cache, plan-builder version, **workout library**). The row is written with status **`draft`**: the coach sends it from the plan builder as usual (watch push + notifications stay that step's). Placement:

| the week now | the draft's source weeks | result |
|---|---|---|
| grouped (`group1..3`) | any | only `group<N>` replaced |
| one club list | club lists | the list becomes the draft |
| one club list | grouped | split: other packs keep the list, pack N gets the draft |
| no row | club lists / grouped | the draft as the list / grouped with the other packs empty |

Errors: `409 not_draft` (already approved — app: "ההצעה כבר אושרה או הוחלפה"), `409 week_already_sent` (that week is already `pushed`/`partial`, was sent while this was approved, or was sent and is a draft again; nothing is written, the suggestion stays a draft, edit the week in the builder), `409 week_changed` (a coach edited, began or deleted that week while this was approved, and it wasn't sent; nothing is written, the suggestion stays a draft, refresh and approve again — app: any other 409, "ההצעה כבר אושרה או הוחלפה. רעננו."), `400 empty`, `404`.

## Runners never see a draft

Only `lib/coach/week-suggestion-server.ts` reads `week_suggestions`, only the three staff routes above import it, and building a draft writes nothing to `weekly_plans`. Pinned by `src/__tests__/weekSuggestionIsolation.test.ts` and `weekSuggestion.test.ts`.

Later, the owner's decision (a migration, after a check that no week has two rows): a unique index on the club's week, `weekly_plans (coach_id, week_start_date) where athlete_id is null`.
