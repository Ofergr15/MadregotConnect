# Task 172 — OpenAPI spec

- **Serve the spec from the app (a docs page behind staff auth), or keep it a file in the repo?** Default shipped: a file in the repo (`docs/openapi.json` + `docs/openapi.md`), no route and no public page. A public copy would hand out a map of every member route. If you want it in the app, a staff-only `/dashboard/api-docs` page that reads the file is a small follow-up.
- **Include staff routes?** Default: no (142 staff + 15 cron/dev routes are left out, counted in `x-excluded`). They are all in `docs/api-routes.md`.
