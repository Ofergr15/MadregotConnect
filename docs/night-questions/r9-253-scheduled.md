# Task 253 — scheduled messages / polls composer (stacked on #267)

- **"בדיקת שליחה" uses the read-only preview route from the 253a PR** (counts only, writes and sends nothing).
- **High importance has no effect yet** (the dry-run cron only records). Default: stored and shown; it will map to a time-sensitive push once real sending is built.
