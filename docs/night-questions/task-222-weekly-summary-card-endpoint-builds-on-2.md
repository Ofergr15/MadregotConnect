# Task 222 — weekly summary card endpoint (builds on #258 + #293)

- **Should the card show a zero-run week (e.g. "no runs this week") instead of `card: null`?** Default shipped: `null`, the same as `?mode=summary`, so the app shows nothing rather than zeros. Saying yes is one branch in `/api/week-story/card`.
