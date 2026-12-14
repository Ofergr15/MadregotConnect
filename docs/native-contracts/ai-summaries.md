# AI summaries — /api/ai-summaries, /api/admin/ai-summaries

**מה המשתמש רואה:** סיכום שבועי (וחודשי) אישי ולדבוקה: כותרת, משפט טון, נקודות בולטות ומספרים אמיתיים, בתצוגה רגילה או כסטורי. מאמן מייצר טיוטה, עורך את הטקסט ומפרסם. רצים רואים סיכום רק אחרי פרסום, ולא עורכים אותו.

Item 20 (Roi, academy team meeting 14.12). Server lib `src/lib/ai-summaries/{model,ai,server}.ts`. Stacked on #516 (T94b).

- **Flags** (flags.ts, all default off):
  - `ai_week_summaries` — the feature. Off → `404 { code: "feature_off" }` on every route below.
  - `ai_summaries_story` — the story format. Off → every `summary.story` is `null` (the regular view is always there).
  - `ai_summaries_monthly` — the monthly kinds. Off → `personal_month` / `pack_month` answer `404 feature_off`.
  - Resolved per caller; club scope for a staff account with no athlete row.
- **Auth:** `Authorization: Bearer <supabase jwt>`. Member routes: any verified member (`summariesGate`). Admin routes: staff / super user only (`403 staff_required`), and refused in view-as (`403 view_as`).
- **Migration 418** (`ai_summaries`) — run after merge. Before it: `503 { code: "unavailable" }`.

## Kinds and periods

| kind | subject | period | readable once published by |
|---|---|---|---|
| `personal_week` | one athlete | activity week, **Monday–Sunday** | that athlete, staff |
| `pack_week` | one pack (`groups.id`) | Monday–Sunday | members of that pack (`athletes.group_id`), staff — **never a youth caller** |
| `personal_month` | one athlete | calendar month | that athlete, staff |
| `pack_month` | one pack | calendar month | that pack's members, staff |

A **draft is staff only.** For anyone else a draft, someone else's summary and an unknown id all answer the same `404 not_found`.

## The record (`summary`)

```json
{ "id": "uuid", "kind": "personal_week", "athleteId": "uuid", "packId": null,
  "period": { "start": "2026-12-07", "end": "2026-12-13" },
  "status": "published", "publishedAt": "2026-12-13T18:02:00Z", "edited": true,
  "content": { "headline": "…", "tone": "…", "highlights": [ { "text": "…", "statKey": "km" } ],
               "slides": [ { "title": "…", "body": "…", "statKey": null } ],
               "blocks": [ { "title": "…", "body": "…", "statKey": "longestKm" } ] },
  "story": { "slides": [ { "index": 0, "title": "…", "body": "…", "stat": null },
                         { "index": 1, "title": "…", "body": "…", "stat": { "key": "longestKm", "label": "הריצה הארוכה", "unit": "ק״מ", "value": 22, "display": "22" } } ] },
  "regular": { "headline": "…", "tone": "…",
               "highlights": [ { "text": "…", "stat": { "key": "km", "label": "קילומטרים", "unit": "ק״מ", "value": 32, "display": "32" } } ],
               "blocks": [ { "title": "…", "body": "…", "stat": { … } } ],
               "stats": [ { "key": "km", … }, { "key": "runs", … } ] } }
```

- `story` and `regular` are two views of **one** record; `story` is `null` while `ai_summaries_story` is off.
- **Numbers:** print `stat.display` (and `unit`). Every number is computed by the server from the activities. The text has no digits from the model; a `stat` is `null` when that row has no number.
- `content` is the text shown (the coach's edit if there is one, else the generated text).
- Stat keys: `km, runs, activeDays, longestKm, runMinutes, avgPaceSec (display m:ss), prevKm, kmDelta (display +/-), members, runners, avgKmPerRunner, sessions, avgAttendance`. A pack carries aggregates only, adults only; `sessions` / `avgAttendance` come from `pack_week_summaries.attendance` (migration 218).
- Staff responses also carry `staff: { source: "ai"|"template", fallbackReason, model, aiContent, editedContent, generatedBy, generatedAt, generationCount, editedBy, editedAt, publishedBy }`. Members never get it.

## Member routes

- **`GET /api/ai-summaries/latest?scope=me|pack&period=week|month`** → `{ summary | null }`. Returns the caller's OWN latest published personal summary, or their OWN pack's. It takes no athlete or pack id. `null` means nothing is published yet (or the caller is youth and `scope=pack`). A bad scope or period → 400.
- **`GET /api/ai-summaries/{id}`** → `{ summary }`. This is the push or deep-link target. 404 when not readable (see the table above).

## Staff routes

- **`POST /api/admin/ai-summaries/generate`** `{ kind, athleteId | packId, start?, force? }` → `{ summary, generated }`. The default `start` is this week (Monday) or last month (the 1st). A week must start on a Monday and a month on the 1st, else 400.
  - **Cost guard:** one generation per subject and period. A second call returns the stored draft (`generated: false`) with no model call.
  - `force: true` regenerates a **draft**. It also clears the coach's edit. It is capped at 5 generations in all (`429 generation_cap`), and a published summary answers `409 already_published`.
  - `409 no_runs` when the period has no run.
  - The model is `claude-haiku-4-5` with structured JSON. It is sent only the kind and labelled numbers: no name, id, email, pack name or health data.
  - The answer is validated. A schema violation, any digit, an unknown `statKey`, slash-gendered Hebrew or a failed call each fall back to the deterministic template (`staff.source = "template"`, `fallbackReason`).
  - **A youth athlete never reaches the model** (`fallbackReason: "youth"`).
- **`PUT /api/admin/ai-summaries/{id}`** `{ content }` → `{ summary }`. Edits a draft's text. The content has the same shape as `content` above, with caps: headline ≤ 80, tone ≤ 160, 1–4 highlights, 2–6 slides, 1–6 blocks, and `statKey` limited to the numbers this summary has. The original AI text stays in `staff.aiContent`. The edit is stored with who and when. Answers `409 not_draft` once published.
- **`POST /api/admin/ai-summaries/{id}/publish`** → `{ summary }`. After this the owner or the pack can read it. It **sends no push** and writes no feed item. Answers `409 not_draft` if it is already published.
- **`GET /api/admin/ai-summaries[?status=draft|published&kind=…&start=…]`** → `{ summaries }`. Up to 200, newest period first.

## Cron (dry run)

`GET /api/cron/ai-summaries[?at=ISO]` uses `Bearer CRON_SECRET` and fails closed when the secret is unset.
- Sunday 19:00–19:59 Israel time (#395's slot) covers the week that closes that night. The 1st of the month, in the same hour, covers the month that just closed.
- It reports `{ plans: [{ kind, period, wouldGenerate, templateOnly, alreadyThere }] }`. It makes **no model call and no write**, and it is not scheduled.

## What the client needs beyond T94b

T94b (`GET /api/week-summary`) reads only the runner's own numbers and their settings. This contract adds:
- the text (`content`);
- the two views (`story`, `regular`);
- the `latest` lookup for `me` and `pack`;
- the published / draft state;
- for staff: a drafts list, the editor (`PUT` with the same `content` shape) and publish.

The app should show the regular view when `story` is `null`, and hide this whole surface on `404 feature_off`. Runners get no edit control.
