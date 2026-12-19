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
| `AI_COACH_ANTHROPIC_API_KEY` | new, recommended; the chat's own Claude key (a separate Anthropic workspace with its own spend limit) |
| `ANTHROPIC_API_KEY` | existing; used when the chat has no key of its own (shared with plan parsing and the run chat) |
| `AI_COACH_TESTER_IDS` | new; comma-separated `athletes.id` values who get the chat early |
| `AI_COACH_FOR_EVERYONE` | new; `true` opens the chat to every member |

With no Anthropic key the chat answers 503 `ai_unavailable` and the page says it isn't set up.

The model is always Claude Haiku 4.5 (`claude-haiku-4-5-20251001`). The chat never uses OpenAI, even when
`OPENAI_API_KEY` is set for the run chat, because the consent notice names Anthropic (Claude) as the provider
(App Store 5.1.2(i)). Changing provider means changing the notice and bumping `AI_COACH_NOTICE_VERSION`.

## Club switch and monthly cap

`app_settings` row `ai_coach`, a JSON value, read on every question, so a change in the Supabase table editor
takes effect at once (no redeploy):

| Value | Effect |
|---|---|
| no row | on, with the default cap (`MONTHLY_CLUB_TOKEN_CAP`, 20,000,000 tokens ≈ $20 a month on Haiku) |
| `{"enabled": false}` | paused for everyone: 503 `ai_paused`, nothing is sent to the model |
| `{"monthlyTokenCap": 5000000}` | a different club-wide cap per Israel calendar month |
| anything that isn't valid JSON | paused (a typo must never remove the cap) |

The month's usage is the sum of every member's input + output tokens in `ai_coach_messages` since the 1st
(Israel). Once it reaches the cap, questions answer 429 `club_monthly_limit` with `retryAfterSec` to the next
month. The cap is checked before a question, so the last question of the month can go over it by one answer.

This is the app's own limit. It sits on top of the provider's: the recommended setup is a separate Anthropic
workspace for the chat, prepaid credits with auto-reload off and a monthly spend limit, with that workspace's
key in `AI_COACH_ANTHROPIC_API_KEY`.

## Rollout: turning it on everywhere

The chat is merged on `main` but off in production. Four steps turn it on, in this order. Steps 1-2 are
the web/API, step 3 is the iPhone app, step 4 opens it to people. Nothing is visible to members until step 4.

1. **Release the web app.** Approve a release that contains #679 and #1067 in `/dashboard/whats-new`; the
   daily release moves `production` at 20:00 Israel.
2. **Database and key.** Paste migration `423_ai_coach_chat.sql` in the Supabase SQL editor, and add
   `AI_COACH_ANTHROPIC_API_KEY` in Vercel (Production). Without the key the chat answers 503
   `ai_unavailable`. Optionally add an `app_settings` row `ai_coach` for the monthly cap (see
   "Club switch and monthly cap"); with no row the default cap applies.
3. **iPhone app.** The native screen is PR #243 in the private native repo, branched from `rel-45.3`. Merge it
   into an iPhone release branch, build it, pass the QA gate and reviewers, and get that build through App
   Store review. It needs no server change beyond steps 1-2.
4. **Turn on the `ai_personal_chat` feature switch** for testers (per athlete), a squad, or the club. The PWA
   and the iPhone app read the same switch from `/api/features/me`, so it shows on web and iPhone at once,
   with no new App Store build. Only the owner can switch the club scope.

Two things that are easy to miss:

- **`AI_COACH_TESTER_IDS` and `AI_COACH_FOR_EVERYONE` open the API and the web page, not the iPhone row.**
  The iPhone app shows its entry only when `ai_personal_chat` is on for that member. To test on iPhone, turn
  the switch on for the tester's athlete row.
- **To stop it at once**, set `app_settings.ai_coach` to `{"enabled": false}` (503 `ai_paused` everywhere,
  nothing sent to the model, no redeploy). Turning the feature switch off hides the entry instead; the
  monthly cap (`monthlyTokenCap`) limits spend while it is on.

Youth never get it, on any surface, whatever the switch says.

## API

- `GET /api/ai-coach` — `{ consented, messages, questionsLeft, … }` for the caller's own thread.
- `POST /api/ai-coach` `{ text }` — asks. The body is `text` and nothing else; identity is the session.
- `DELETE /api/ai-coach` — clears the caller's thread. Earlier months are deleted; this month's rows are
  blanked and kept as a usage record, so clearing never resets the daily limit or the club's monthly count.
- `POST /api/ai-coach/consent` — records that the member read the notice (`AI_COACH_NOTICE_VERSION`).

Errors: 400 `bad_request` / `text_only` / `empty` / `too_long`, 409 `consent_required` / `busy`,
429 `rate_limited` / `daily_limit` / `token_budget` / `club_monthly_limit` with `retryAfterSec`, 503
`ai_unavailable` / `ai_paused`. A model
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
