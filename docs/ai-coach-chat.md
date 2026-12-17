# Personal AI coach chat

A member opens `/dashboard/coach-chat` (no nav entry yet) and asks an AI coach about **their own**
runs, paces and training. The answer is built from their own synced activities only. Code lives in
`src/lib/ai-coach/`, the routes in `src/app/api/ai-coach/`, the page in
`src/app/(app)/dashboard/coach-chat/page.tsx`, the tables in migration `423_ai_coach_chat.sql`.

## Who gets it

Checked on the server, in `aiCoachGate` (`lib/ai-coach/service.ts`), on every request. The page
itself holds no data: everything it shows comes from the API.

| Caller | Access |
|---|---|
| signed out | 401 |
| view-as (staff previewing a member) | 403 `view_as` |
| youth (`is_youth`, or the youth read failed) | 403 `youth_no_ai`, always |
| the owner (`isSuperUser`, the super-user address in `lib/constants`) | yes |
| an `athletes.id` listed in `AI_COACH_TESTER_IDS` | yes |
| anyone, when `AI_COACH_FOR_EVERYONE` is exactly `true` | yes |
| anyone the `ai_personal_chat` feature flag turns on (default off) | yes |
| everyone else | 404 `feature_off` |

`AI_COACH_FOR_EVERYONE` unset, blank or `false` keeps the chat to the owner and the testers. No
email or id is written in the code: testers are configured in the deployment's environment.

## Environment

All server-only (none is `NEXT_PUBLIC_`), all optional. The app builds and runs with none set.

| Variable | Meaning |
|---|---|
| `OPENAI_API_KEY` | existing; when set the chat uses OpenAI first |
| `OPENAI_MODEL` | existing; default `gpt-5.6-sol` |
| `ANTHROPIC_API_KEY` | existing; used when there is no OpenAI key (`claude-haiku-4-5-20251001`) |
| `AI_COACH_TESTER_IDS` | new; comma-separated `athletes.id` values who get the chat early |
| `AI_COACH_FOR_EVERYONE` | new; `true` opens the chat to every member |

With no model key the chat answers 503 `ai_unavailable` and the page says it isn't set up.

## API

- `GET /api/ai-coach` — `{ consented, messages, questionsLeft, … }` for the caller's own thread.
- `POST /api/ai-coach` `{ text }` — asks. The body is `text` and nothing else; identity is the session.
- `DELETE /api/ai-coach` — clears the caller's thread. Today's rows are blanked and kept as a usage
  record, so clearing never resets the daily limit.
- `POST /api/ai-coach/consent` — records that the member read the notice (`AI_COACH_NOTICE_VERSION`).

Errors: 400 `bad_request` / `text_only` / `empty` / `too_long`, 409 `consent_required` / `busy`,
429 `rate_limited` / `daily_limit` / `token_budget` with `retryAfterSec`, 503 `ai_unavailable`. A model
failure answers 200 with a stored error turn and `code: 'model_error'`.

## Guardrails

1. **Own data only.** The model gets five read-only tools (recent runs, search, laps, compare, weekly
   volume). Each is bound to the caller's `athlete_id` from the session; the model cannot pass an
   athlete id, and a run id that isn't the caller's returns "not found". No tool writes anything,
   sends anything or reaches outside the database.
2. **No text from anyone else reaches the model.** Tool results carry numbers and dates only, never a
   run's name or any other written field, so text planted in a run can't steer the model.
3. **Topic check before the model.** A quick pattern screen refuses obvious rule-changing attempts and
   requests for another member by id. A small separate model call labels the question
   TRAINING / GREETING / OFF_TOPIC / MANIPULATION; only the first two go on.
4. **Answer check after the model.** A per-request canary in the hidden prompt: an answer that quotes it
   is replaced by the refusal. The model's own "out of scope" marker is a refusal too.
5. **Limits.** 500 characters per question, 4 per minute, 25 per Israel day (refused ones count), a
   daily token budget, at most 4 model rounds of 700 output tokens, 10 earlier messages of history.
   One question at a time per member.
6. **Records.** Every turn stores the provider, model, input/output tokens, tools used and, for a
   refusal, its reason. Logs carry ids and reasons, never the text.

The numbers are in `lib/ai-coach/limits.ts`. Tests: `src/__tests__/aiCoachGuard.test.ts`,
`aiCoachRoute.test.ts` (attacks in `fixtures/aiCoachAttacks.ts`, run against a fake model).
