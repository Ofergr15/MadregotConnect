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
| youth: `is_youth`, the `u21` role, or a U21 registration that is theirs, see below (or the youth read failed) | 403 `youth_no_ai`, always |
| a birth date that makes them under 18 | 403 `under_18`, always |
| removed member with a live session | 403 `no_identity` |
| age data can't be read, or `athletes.is_youth` / `birth_date` is missing (migration 414) | 503 `age_check_failed` |
| the owner (`isSuperUser`, the super-user address in `lib/constants`) | yes |
| an `athletes.id` listed in `AI_COACH_TESTER_IDS` | yes |
| anyone, when `AI_COACH_FOR_EVERYONE` is exactly `true` | yes, unless an "off" row of `ai_personal_chat` applies to them (or the rows can't be read) |
| anyone the `ai_personal_chat` feature flag turns on (default off) | yes |
| everyone else | 404 `feature_off` |

The youth and age rows win over every "yes" below them (`lib/ai-coach/eligibility.ts`). Everyone else must also
confirm being 18 or over with the notice.

A U21 registration is theirs when it has one of their addresses, or when two of these three agree: phone, full name
(either word order, Hebrew or Latin letters), birth date. One alone is not enough: a parent often gives their own phone,
and names repeat. **What this can't catch:** a young member who signed up with another address and whose profile has no birth
date, when the phone is missing or the name is written differently (a nickname). For them the 18+ tick is the only gate.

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
  blanked and kept as a usage record, so clearing never resets the daily limit or the club's monthly count. The record is
  neutral: the text, the refusal reason (`safety_self_harm` and the like) and the model fields are emptied.
- `GET /api/ai-coach/consent` — `{ consent, chat }`: whether the caller still has either. Works even when the chat is closed
  to the member; the page uses it to offer withdrawal and deletion there.
- `POST /api/ai-coach/consent` `{ adult: true }` — records that the member accepted the notice and confirmed being 18
  or over. Both are the stored `notice_version` (3 or later); a row is never written without the confirmation (400
  `adult_required`). A client that posts no body, like native PR #243 today, is refused until it asks.
- `DELETE /api/ai-coach/consent` — withdraws: every later question is refused (409). `?deleteChat=1` also clears the
  chat. Works even when the chat is closed to the member. An answer on its way stops: consent is read again before every
  model call (each tool round included) and before the answer is stored.

Errors: 400 `adult_required` / `bad_request` / `text_only` / `empty` / `too_long`, 409 `consent_required` / `busy`,
429 `rate_limited` / `daily_limit` / `token_budget` / `club_monthly_limit` with `retryAfterSec`, 503
`ai_unavailable` / `ai_paused`. A model
failure answers 200 with a stored error turn and `code: 'model_error'`.

## Pain, emergency, distress

`lib/ai-coach/safety.ts` holds Hebrew and English word lists and one fixed answer for each kind. They run before every
limit and before any model call, so the question is not sent to Anthropic, and a paused chat, an empty budget or the
daily limit doesn't hold the answer back. Stored as `refused` (`safety_*`), so it never enters later history. The abuse limit
is on storage: past 4 a minute or 25 a day it is still answered, but no row is written. The page keeps its text box open at
0 questions left for the same reason; only the server decides which message is an ordinary question to refuse.

| Kind | Answer |
|---|---|
| self-harm, distress | ERAN 1201, 101 / 100 in immediate danger |
| emergency (chest pain, can't breathe, fainting, stroke, seizure, heat stroke, blood…) | stop, 101, a doctor today |
| pain, injury, illness | tell your coach and see a doctor; no cause, no treatment |

What the lists miss goes to the topic check, whose `HEALTH` and `DISTRESS` labels end in the same answers. It is a safety
net, **not a medical tool**: it misses other spellings and answers some harmless questions too. Running talk that only
borrows a word goes on to the coach: "did my pace collapse?", "how to prevent injuries", "how much did I run since my
injury?" (but "how much should I run after my injury?" gets the pain answer). Nobody at the club is
alerted, and the answers say so.

## Deletion and recordings

- Account self-deletion and an admin's deletion in the people screen, soft or full (`POST /api/admin/people/delete`), delete the
  chat and the consent at once (`lib/ai-coach/erase.ts`).
- **Removing a member from the entry queue (`POST /api/admin/entry-queue/remove`) does not.** It only sets the status to
  `removed`: the chat is closed to them, the rows stay, and a restore brings them back.
- Running `anonymise_athlete` by hand does not: also remove the member in the people
  screen, as `docs/data-retention.md` says.
- Every state of the page carries PostHog's `ph-no-capture`, so session recordings show an empty block.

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
