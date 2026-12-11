# Task 194 — 1000-row cap audit

- **Page the club-wide `push_subscriptions` reads too (entry-queue, admin/notifications, bugs/run)?** They are around a few hundred rows today, so they were left alone. Default shipped: not paged; if the club passes ~800 devices, they are the next to page. Shoe mileage is left to #200.
