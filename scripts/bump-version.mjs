#!/usr/bin/env node
// The next app version, from ONE source: the highest version that ever existed —
// on origin/main, on origin/production (what is live), in the `releases` table (every
// production deploy records itself), or in main's commit subjects — plus one. Writes
// package.json and src/lib/version.ts.
//
// Why: parallel sessions each bumped from their own base, so numbers ran backwards and
// repeated (2026-10-19: 2.41.232–2.41.239 shipped twice, a day apart), which breaks
// everything keyed on the version — What's New, the releases table, the "stuck on an
// old version" detector. Run it right before committing a release:
//   npm run version:bump                 (prints the version it wrote)
//   npm run version:bump -- --if-live    (bump only if this checkout's version is already
//                                         live on production; else print "skip: …", exit 0)
//
// --if-live is for automation (Q-166): the release train ships the approved main SHA
// verbatim and never bumped, so /api/version stayed 2.41.505 across releases. Running
// this with --if-live after every push to main bumps exactly once per release.
// Pure logic: scripts/version-bump-logic.mjs (tested in src/__tests__/versionBumpLogic.test.ts).
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { decideBump, nextVersion, versionsInSubjects, withAppVersion } from './version-bump-logic.mjs';

const ifLive = process.argv.includes('--if-live');
const sh = (c) => { try { return execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const versionAt = (ref) => { const p = sh(`git show ${ref}:package.json`); try { return p ? JSON.parse(p).version : null; } catch { return null; } };

sh('git fetch -q origin main production');
const localVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const liveVersion = versionAt('origin/production');

const decision = decideBump({ ifLive, localVersion, liveVersion });
if (decision.error) { console.error(`bump-version: ${decision.error}`); process.exit(1); }
if (!decision.bump) { console.log(`skip: ${decision.reason}`); process.exit(0); }

const seen = [localVersion, versionAt('origin/main'), liveVersion];
seen.push(...versionsInSubjects(sh('git log origin/main -400 --format=%s')));

// The releases table, read with the service key from .env.local (read-only REST call).
if (existsSync('.env.local')) {
  const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split('\n')
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]));
  const url = env.NEXT_PUBLIC_SUPABASE_URL, key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && key) {
    try {
      const res = await fetch(`${url}/rest/v1/releases?select=app_version&order=id.desc&limit=500`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
      if (res.ok) for (const r of await res.json()) seen.push(r.app_version);
    } catch { /* offline: git alone */ }
  }
}

const next = nextVersion(seen);
if (!next) { console.error('bump-version: no version found'); process.exit(1); }

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
pkg.version = next;
writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
const vt2 = withAppVersion(readFileSync('src/lib/version.ts', 'utf8'), next);
if (vt2 === null) { console.error('bump-version: APP_VERSION line not found in src/lib/version.ts'); process.exit(1); }
writeFileSync('src/lib/version.ts', vt2);
console.log(next);
