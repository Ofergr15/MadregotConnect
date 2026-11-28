# Task 253 — scheduled messages / polls composer (stacked on #267)

- **"בדיקת שליחה" is a new read-only route, `POST /api/admin/scheduled-composer/preview`** (same gate as saving: approver / admin / super user). It returns counts only (audience size, push devices) and the next 3 times; writes nothing, sends nothing. Default: counts, no names. Want the names of who would get it, like the not-run preview?
- **High importance has no effect yet** (the dry-run cron only records). Default: stored and shown; it will map to a time-sensitive push once real sending is built.
