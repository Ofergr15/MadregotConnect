# CI (`.github/workflows/ci.yml`)

Same checks as `npm run check`, run as parallel jobs (task 228):

| Job | What | Cache |
|---|---|---|
| `typecheck` | `npx next typegen` (route types), then `npm run typecheck` | `tsconfig.tsbuildinfo` (tsc incremental) |
| `test` ×2 | `npx vitest run --shard=N/2` — the whole suite, split by file | — |
| `lint` | `eslint . --cache` | `.eslintcache` |
| `build` | `npm run build` with placeholder env and `NEXT_BUILD_SKIP_TYPECHECK=1` | `.next/cache` |
| `check` | waits for all of the above; green only if every one is green | — |

Every job restores `node_modules` from the Actions cache, keyed on `package-lock.json` and
`.nvmrc`; `npm ci` runs only on a miss (first run after a dependency change). A newer push to
the same PR cancels the older run.

**Why `check` stays:** it is the status name the branch rules know. Keeping it as the final
job means nothing has to change in the repo settings.

**Timing.** Before: one job, ~10 min (14:57 run on 28.11: npm ci 1:08, typecheck 1:42, tests
2:24, lint 1:46, build 2:54). After (expected, not yet measured on GitHub): the slowest job
sets the wall time — the build, ~3 min plus ~20 s setup on a cache hit, so under 4 min. The
tests shard in half (~1:15 each). The first run after a lockfile change pays `npm ci` once per job.

**Why the CI build skips types (21.12):** `next build` ran its own full TypeScript pass after
compiling, 1.5–2.6 min of the build job's 3–4.5 min, repeating the `typecheck` job. In CI the
build sets `NEXT_BUILD_SKIP_TYPECHECK=1` (next.config.mjs → `typescript.ignoreBuildErrors`) and
the `typecheck` job runs `next typegen` first, so the route types the build used to check
(`.next/types/validator.ts`) are still checked, once. Vercel and local builds don't set it and
still type-check.

**Duplicate JSON keys:** `src/__tests__/jsonDuplicateKeys.test.ts` (in the test shards) fails on
a key repeated inside one object in any repo JSON file. `JSON.parse` keeps the last one silently,
and both message catalogs can lose the same key without the en/he parity tests noticing.

**Adding a step to `npm run check`:** add a job here too and add it to `check`'s `needs` and
its result test. `src/__tests__/ciWorkflow.test.ts` fails until you do.
