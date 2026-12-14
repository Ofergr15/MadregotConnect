# Academy payments: "may pay?" (`mode=eligible`)

A cheap check the hub makes before showing the payments entry. It does no database read.
The existing `GET /api/academy/payments?period=…` (the full board) and the `POST` are unchanged.

## `GET /api/academy/payments?mode=eligible`

- Needs a verified session (`Authorization: Bearer <Supabase JWT>`), the same `resolveVerifiedCaller` gate as the board. Without one you get the board's denial (401).
- The rule is the board's own (`mayManagePayments`): **super user or `role = 'admin'`**. Coaches, academy coaches and trainees get `false`.
- Always 200 for a verified caller. `Cache-Control: private, no-store`.
- No flag: the answer is only about the caller and reveals no money, roster or billing.

```jsonc
{ "mayPay": true }
{ "mayPay": false, "reason": "not_manager" }   // reason: present only when false
```

Native: `AMScreens.swift` currently calls the full board and reads `paymentsAllowed` (2xx). It can switch to this call and read `mayPay`. A build that keeps the old call still works.

Pinned by `src/__tests__/academyPaymentsEligible.test.ts`.
