# Task 254 — coach notes + pain follow-ups on the athlete page (stacked on #302 + #283)

- **Where the staff part sits:** at the bottom of the runner's page (`/dashboard/teammate/[id]`), in a dashed "לצוות בלבד" card. Default: there, one card, so a member never sees it and a coach finds it under the profile. Want it on top for staff instead?
- **Pain follow-ups on the page show only reports routed to the viewer** (the API's `mayFollowUp`, #283). A coach in scope whom routing switched off sees "אין דיווחי כאב פתוחים שמגיעים אליך" even if the runner has one. Default: kept (the API's rule); say if the page should list every report the coach may read.
