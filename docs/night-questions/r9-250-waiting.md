# Task 250 — "מחכה לך" staff page (stacked on #248)

- **Should plain club coaches open "מחכה לך" too, or only admins / academy managers / the super user?** Default shipped: the API's existing gate (`mayReadManagerHome`, #248) — a coach who taps the row sees "העמוד הזה למנהלי המועדון בלבד" and no names. Widening it means changing that gate, not the page.
- **Hub placement:** the round-9 coaching screens live under one new ניהול row, "כלי צוות" (`/dashboard/manage/staff`, first in the admin's list and in the coach's "רשימת רצים וקבוצות" section). Default: one drill-in for all of them, per "one hub, not many windows".
