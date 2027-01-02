# Academy payments: paid, free month, not paid

Switch `native_mgmt_payment_month` (off, admin-only key). Migration `474_academy_free_month.sql` (not applied automatically).
Same route and same gate as before: `/api/academy/payments`, **super user or `role = 'admin'`** only. Academy trainees only.
Nothing is charged and nobody is messaged.

## `GET /api/academy/payments?period=YYYY-MM-01`

`state` in `board.rows` can now also be `free`. The other states are unchanged. The app offers three answers and reads them from `state`:
`paid` is שולם, `free` is חודש חינם, and every other state (`unpaid`, `link_pending`, `link_overdue`, `awaiting_link`, `failed`, `cancelled`) is לא שולם.

A free month is not collected, not expected, not "coached for free", and gets no payment reminder.

## `POST /api/academy/payments { athleteId, action, period }`

- `mark_paid`: as before. Also turns a free month into a paid one.
- `mark_free`: new. One month, replaces a paid mark and its amount. 404 `feature_off` while the switch is off for the caller, 503 `table_missing` before migration 474.
- `unmark_paid`: as before, deletes the month's row, paid or free. This is "not paid".

Pinned by `src/__tests__/academyFreeMonth.test.ts`.
