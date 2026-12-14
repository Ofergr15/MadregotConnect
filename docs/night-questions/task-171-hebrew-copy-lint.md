# Task 171 — Hebrew copy lint

- **Neutral form for buttons and sentences: noun + plural imperative, as shipped?** Default shipped: buttons and labels take a noun ("שמירה", "בחירת קבוצה", "ביטול"), sentences take the plural imperative the app already uses most ("נסו שוב" ×78, "הזינו", "בחרו") or "אפשר ל…". The alternative is the infinitive everywhere ("לשמור", "לנסות שוב"). One answer and the lint's wording is final; the 233 hardcoded-Hebrew hits in `src/` follow the same rule in later PRs.
- **"מגיע/ה" on the RSVP button became "אגיע".** First-person future is the only one-word neutral form. Default: "אגיע". Say if you'd rather "אני בא/ה"-free wording like "מגיעים" (plural, reads like a status).
