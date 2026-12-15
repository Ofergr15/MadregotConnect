# Task 255 — attendance day view (stacked on #301)

- **Should "לאשר את כולם" also confirm check-ins the coach already marked "לא הגיע"?** Default shipped: no — a coach's explicit "didn't come" wins over the member's claim; those rows stay red ("סומן שלא הגיע") for a one-tap fix.
- **The day view and the existing "נוכחות" screen (practice-attendance) both mark presence.** Default: both kept (same PUT, same record); the day view is the check-in inbox, the old screen the per-group marking sheet. Merge them later if you prefer one.
