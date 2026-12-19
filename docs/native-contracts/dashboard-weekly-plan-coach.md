# GET /api/dashboard/weekly: `planCoach` (X4, 13.12)

**מה המשתמש רואה:** על כרטיס תוכנית השבוע מופיע שם המאמן שכתב אותה ("התוכנית של קובי").

**No new route, no flag.** It is an additive field on the existing Today payload (`dashboard.weekly` in
`docs/contracts/ios-routes.json`). Auth is unchanged: any verified member.

## Shape

```json
{
  "…": "every existing field, unchanged",
  "planCoach": { "id": "uuid", "name": "קובי" }
}
```

`planCoach` is `{ id, name } | null`. `id` is the coach's athlete id.

- **Source:** the plan-builder version that is live for the displayed week's plan (`weekly_plan_versions`, `plan_id` =
  this week's `weekly_plans.id`, `state = 'published'`, newest `published_at`). The author is `published_by`, else
  `created_by`. The legacy coach save (`POST /api/plans`) records a version too, so both ways of saving are covered.
- **Only a staff author is named** (admin / coach / academy coach / academy manager, primary or extra role). A non-staff
  author gives `null`.
- **`null`** also when:
  - the week has no plan (`hasPlan: false`), or has one-day sessions only;
  - no published version is recorded;
  - the author row is gone;
  - the versions table is not there (migration 187);
  - any read fails.

  The rest of the payload is never affected.
- The route is cached for 300 s like the rest of the plan reads, so a change of author shows up within 5 minutes.

## Native neighbour

The Today / week plan card. Decode `planCoach` as optional; `null` means hide the line.
