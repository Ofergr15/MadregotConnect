# Task 150 — Manager home counts

- **Should "unpaid" in "מחכה לך עכשיו" also count academy GO payment links, not only store orders waiting for payment?** Default shipped: store orders in `pending_payment` only; the academy payment board stays on the finance screen (`/api/admin/finance`), which already owns that rule. An academy manager gets `unpaid: null` (no money screen for that role).
