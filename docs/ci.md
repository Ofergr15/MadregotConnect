# CI (`.github/workflows/ci.yml`)

Same checks as `npm run check`. R17 (21.12, design/rel-45.4/ACTIONS-COST.md on ops-plan) cut the
billed Linux minutes: CI ran ~220 times a day (every PR push + every merge to main), and each of
six jobs was billed rounded up to a whole minute, so one run cost ~10 minutes for ~6.7 minutes of work.

| Job | When | What |
|---|---|---|
| `verify` | every PR push, every merge to main, manual | `scripts/ci-plan.mjs`, `next typegen` + `npm run typecheck`, `eslint --cache`; on a PR the selected tests; the build when the plan says so (always on main) |
| `gate` | hourly (`7 * * * *`) | finds whether main's head already had a finished scheduled/manual full run; if not, `test` runs |
| `test` ×2 | hourly when main moved, manual runs, every merge with `CI_MAIN=push` | `npx vitest run --shard=N/2`, the whole suite split by file |
| `check` | only when a job failed or was cancelled | fails. Skipped = green (also for a required check). |

**The plan (`scripts/ci-plan.mjs`, tested by `ciPlan.test.ts`).** Outside a PR: build + full suite,
always. On a PR it diffs the merge commit against its base (`HEAD^1`):
- **build** only when the PR touches something `next build` sees and tsc doesn't: `src/app/`,
  `src/middleware.*`, `src/i18n/`, `messages/`, `public/`, `next.config.*`, `package*.json`,
  `tsconfig*.json`, `vercel.json`, `.nvmrc`, ci.yml or the plan script. Vercel builds every PR anyway
  (the `Vercel` status), so a lib- or test-only PR loses nothing.
- **tests**: the tests the changed files reach through imports (`vitest list --changed`), plus every
  test that reads the repo itself (fs, child_process, `import.meta.glob`, dynamic `import(x)`;
  ~330 files: they see files outside the import graph), plus the changed test files. A PR touching
  the toolchain (`package*.json`, `vitest.*`, `tsconfig*`, `.nvmrc`, ci.yml, the plan script) runs
  the full suite. Set the repo variable **`CI_PR_TESTS=full`** to turn the selection off.
- Anything the plan can't work out falls back to build + full suite.

**Main.** Every merge gets typecheck + lint + build. The full suite runs on main once an hour,
only when main moved since the last full run, so anything a PR's selection missed shows up within
the hour (the release is once a day, after the owner's approval). Set the repo variable
**`CI_MAIN=push`** to run the full suite on every merge again (and the hourly run stops).

**Cancel + docs.** A newer push to a PR cancels its older run. On main the running run finishes
and only the newest waiting one is kept (it covers every merge before it); the hourly run has its
own concurrency group, so merges never cancel it. Changes only to `docs/`, `design/`, `ops/` or
`*.md` don't start CI.

`node_modules` is restored from the Actions cache keyed on `package-lock.json` + `.nvmrc`;
`npm ci` runs only on a miss. tsc (`tsconfig.tsbuildinfo`), eslint and `.next/cache` have their
own caches.

**Why the CI build skips types (21.12, #1303):** `next build` ran its own full TypeScript pass,
repeating `typecheck`. In CI the build sets `NEXT_BUILD_SKIP_TYPECHECK=1` (next.config.mjs →
`typescript.ignoreBuildErrors`) and `verify` runs `next typegen` first, so the route types the
build used to check (`.next/types/validator.ts`) are still checked, once. Vercel and local builds
don't set it and still type-check.

**Duplicate JSON keys:** `src/__tests__/jsonDuplicateKeys.test.ts` fails on a key repeated inside
one object in any repo JSON file (it reads the repo, so it is in every PR's selection).

**Adding a step to `npm run check`:** add it to `verify` (or a job in `check`'s `needs`).
`src/__tests__/ciWorkflow.test.ts` fails until every `npm run check` step runs in CI.
