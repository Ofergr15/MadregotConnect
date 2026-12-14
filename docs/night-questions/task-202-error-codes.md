# Task 202 — stable error codes

- **Convert the remaining ~2,158 inline route error literals to `errorBody()` in one codemod after #231 merges, or route by route as they are touched?** Default shipped: the shared gates (`authError`, the self-or-staff denials, `internalErrorBody`) carry `code` now, which covers most 401/403/500s; a ratchet stops the inline count growing; clients use `errorCodeOf()`, which falls back to the status. A one-shot codemod would touch ~450 route files and collide with most open PRs.
