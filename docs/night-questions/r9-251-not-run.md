# Task 251 — "מי עוד לא רץ" page (stacked on #254)

- **The composer only previews (dry run). When real sending is built, should the page send straight from the preview, or require a second "שליחה" confirm after it?** Default shipped: preview only — the API refuses `dryRun:false` (#254), so the page has no send button at all. When sending lands: preview → in-page ConfirmStrip → send.
- **Preview shows the Hebrew copy only.** Default: Hebrew (the club's locale); the API also returns the English copy, unused on the page.
