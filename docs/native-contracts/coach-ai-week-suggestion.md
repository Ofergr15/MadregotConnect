# Coach AI week suggestion — /api/coach/week-suggestion/ai

**מה המשתמש רואה:** המאמן מבקש "הצעת AI לשבוע הבא" לדבוקה. כל אימון מוצע מגיע כפריט נפרד, עם שורה קצרה שמסבירה למה. המאמן מאשר, עורך או דוחה כל פריט. רק פריטים מאושרים נכנסים לשבוע — כטיוטה שהמאמן שולח כרגיל מבונה התוכניות. הרצים לא רואים הצעות.

Owner item 15 ("הצעות אימון ב-AI, המאמן מאשר", roi-agreement 14.12). **No native client yet** — this contract is for the app to build against.
Not to be confused with `coach-week-suggestion.md` (item 12 option a, deterministic, flag `ai_week_suggest`): both can be on; they share the basis loader and the coach save, not their tables or flags.

- **Flag:** `ai_week_suggest_llm` (new, default off) for the caller; club scope for a staff account with no athlete row. Off → `404 { code: "feature_off" }`. `ai_week_suggest` does NOT open these routes.
- **Auth:** `Authorization: Bearer <supabase jwt>`, **staff only** (`requireStaffCaller`) → runner `403`, no session `401`. POST / PATCH / approve refused in view-as (`403 view_as`).
- **Migration 419** (`week_suggestion_items`) — run after merge. Before it every route answers `503 { code: "unavailable" }` and **no model call is made**.
- **Model:** `claude-haiku-4-5`, structured JSON output (`output_config.format`, zod schema in `lib/coach/ai-week-suggestion.ts`), re-validated on the server.

## GET ?group=N

`N` = 1–3. Next plan week's items for the pack (draft, approved, rejected — superseded ones are hidden). Never calls the model.

```json
{ "group": 2, "weekStart": "2026-12-20",
  "items": [ { "id": "uuid", "batchId": "uuid", "group": 2, "weekStart": "2026-12-20", "dayOfWeek": 2,
               "workout": { "dayOfWeek": 2, "name": "6 × 1000", "workoutName": "6 × 1000", "steps": [ … ] },
               "workoutType": "intervals", "reason": "…", "status": "draft", "edited": false, "planId": null } ] }
```

`workout` is the club's ParsedWorkout dictionary, with **this pack's** paces in `targetPaceMinPerKm`/`targetPaceMaxPerKm` and the pace text in the step's `notes` (as the graders read it). `workoutType` ∈ `long_run, intervals, tempo, fartlek, progressive, easy`.

## POST { group }

One model call. Answers the same shape as GET. Open drafts of an earlier generation for the same pack-week become `superseded`; approved and rejected items stay.

| status | code | when |
|---|---|---|
| 400 | `bad_request` | group not 1–3 |
| 409 | `week_already_sent` | next week is already `pushed`/`partial` |
| 422 | `no_history` | no sent week and no library workout to learn from |
| 429 | `generation_limit` | 5 generations for this pack-week already |
| 502 | `ai_invalid_output` | the model's JSON did not validate (shape, bounds, pace order, repeats) — **nothing stored**, try again |
| 502 | `ai_failed` | the model call failed — nothing stored |
| 503 | `ai_unavailable` / `unavailable` | no API key / migration 419 not applied |

**What the model is sent:** the pack's last 4 sent club weeks (`loadBasis`, shared with item 12: youth excluded from members and completions, fails closed), each with the pack's completion %, plus up to 30 workouts from the coach's workout library (this pack's + club-wide rows, **only those whose source is a club week**, never a trainee's personal week). Per workout: day, name, steps (type, distance/time, this pack's pace). **No athlete id or name, no description or step notes (free text can name people), no heart rate, no health data.**

## PATCH /items/:id

`{ "action": "edit", "workout": { dayOfWeek 0–6, name, steps[≥1], … } }` or `{ "action": "reject" }` → `{ item }`. A draft only: `409 not_draft` once approved/rejected/superseded, `404` unknown. Nothing reaches `weekly_plans`.

## POST /approve { itemIds }

Exactly the listed **draft** items (one pack and week: else `400 mixed_items`) are appended to that pack's workouts in the week, sorted by day, through the coach save (`lib/plans/save-week.ts`: normalize, write, cache, version, library) as a **draft** week. Other drafts stay drafts. A flat club week becomes grouped (the other packs keep the shared list). `409 not_draft` if any item is decided (nothing claimed), `409 week_already_sent`, `404` unknown id.

```json
{ "approved": 2, "planId": "uuid", "weekStart": "2026-12-20", "group": 2, "status": "draft" }
```

**No push, feed post, notification or watch sync** happens on any of these routes; sending the week stays the plan builder's step.
