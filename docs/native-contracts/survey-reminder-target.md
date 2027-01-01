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
