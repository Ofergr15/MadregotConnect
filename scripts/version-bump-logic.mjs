// Pure logic for scripts/bump-version.mjs (Q-166). No I/O here, so it is unit tested
// (src/__tests__/versionBumpLogic.test.ts) without git, the network or the file system.

export const parseVersion = (v) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(v || '') || []).slice(1).map(Number);

export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (x[i] ?? -1) - (y[i] ?? -1);
  return 0;
}

/** Every x.y.z mentioned in a block of commit subjects. */
export const versionsInSubjects = (text) => [...String(text ?? '').matchAll(/\b(\d+\.\d+\.\d+)\b/g)].map((m) => m[1]);

/** The patch after the highest real version seen, or null when none is real. */
export function nextVersion(seen) {
  const top = seen.filter((v) => parseVersion(v).length === 3).sort(compareVersions).at(-1);
  if (!top) return null;
  const [a, b, c] = parseVersion(top);
  return `${a}.${b}.${c + 1}`;
}

/**
 * `--if-live` mode: bump only when the version on this checkout is already live on
 * production (or older). Production ships the owner's approved main SHA verbatim
 * (.github/workflows/daily-release.yml), so a version is bumped once per release:
 * the first time main moves after a release, never again until the next one ships.
 * Without a readable production version this refuses (exit 1) rather than skipping
 * silently — a silent skip is exactly how /api/version sat at 2.41.505 (Q-166).
 */
export function decideBump({ ifLive, localVersion, liveVersion }) {
  if (!ifLive) return { bump: true, reason: 'unconditional' };
  if (parseVersion(liveVersion).length !== 3) return { bump: false, error: 'production version unknown (git fetch origin production failed?)' };
  if (parseVersion(localVersion).length !== 3) return { bump: true, reason: `local version "${localVersion}" is not x.y.z` };
  if (compareVersions(localVersion, liveVersion) > 0) return { bump: false, reason: `${localVersion} is not live yet (production is ${liveVersion})` };
  return { bump: true, reason: `${localVersion} is already live` };
}

/** src/lib/version.ts with APP_VERSION set to `next`, or null when the line is missing. */
export function withAppVersion(src, next) {
  const out = src.replace(/^export const APP_VERSION = '[0-9.]+';/m, `export const APP_VERSION = '${next}';`);
  return out === src ? null : out;
}
