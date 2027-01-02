# A poll's additional notification: to whom, when, in which words

`POST /api/admin/surveys` (gate unchanged: `publishGate('surveys')`). Two optional fields inside `reminders`:

| field | values | missing |
|---|---|---|
| `who` | `unanswered`, `answered`, `all` | `unanswered` |
| `text` | the staff's own words, up to 180 characters | our sentence |

`picked` (`week` / `day` / `hour` before the close) and `custom` (ISO times, up to 5) are as before.

- The people are worked out when it goes out, not when the poll is created, and always from whoever is asked then.
- `answered` with no `text`, and a time that is still ahead: **400** `reminder_text_required`. Nothing is published.
- When `who` or `text` is sent, a poll with no close keeps its `custom` times. Without them it has no reminders, as before.
- `push: false` turns off only the notification when the poll goes up. The additional one is separate.

`GET /api/admin/content/surveys/{id}`: every row of `reminders` also has `who`.

Stored with no migration: `scheduled_notifications.kind` is `survey_reminder` (not answered), `survey_reminder_answered` or `survey_reminder_all`.

App switch: `native_polls_page` (default off). No route reads it. Pinned by `src/__tests__/surveyReminderTarget.test.ts`.

## A poll that goes up later

Through the route of the week's planned polls, sent by the 5-minute job. No migration.

- `POST /api/week-setup/polls { week, poll }`: `week` is the Sunday of the day it goes up, `poll.sendAt` the time (ISO). New, optional: `audienceType: 'academy'`,
  `push: false` (no notification when it goes up), `pinned: true` (first on the feed until it closes), `reminders { picked, custom, who, text }`.
  A field that is not sent keeps its value on an existing poll. The same `id` edits it until it is sent; 409 `poll_already_sent` / `poll_unsure` after.
- `DELETE /api/week-setup/polls { week, id }` takes it back.
- `GET /api/admin/content/surveys` has `later`: what still waits, the next one first. `null` = not read. The field missing = an older server: don't offer a later time.
- The gate of `week-setup/polls` is unchanged (the polls' owners who may also publish).
- Every poll in `surveys` of that answer also has `closesAt` (the exact time), `audience` (`all` / `group` / `academy`) and `audienceId`.
