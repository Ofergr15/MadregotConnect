# Task 229 — full vitest run under 20 s

- **Turn on vitest's experimental `fsModuleCache`** (caches transformed modules between runs, ~50 MB in node_modules)? Default shipped: no. It's experimental in vitest 4.1, and a stale cache would show up as a confusing test failure. Revisit if the suite drifts back over 20 s on a quiet machine.
Open owner questions from the unattended night runs. Each has the safe default the PR shipped.
