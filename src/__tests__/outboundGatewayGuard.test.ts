import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Q-188 PR 1: every Garmin and Strava call goes through the outbound gateway (src/lib/outbound/).
 *
 * Two checks:
 *  1. Nothing outside src/lib/outbound/ names a Garmin/Strava API — the garmin-connect library,
 *     a garmin.com host, or a strava.com API / OAuth token URL — except the files in ALLOWED,
 *     each with its reason. The list may only shrink; a stale entry fails too.
 *  2. Inside the allowed call files, every raw request is on a line that also goes through the
 *     gateway (`garminCall(` / `this.call(` / `stravaCall(`), or through the gateway-wrapped SSO
 *     client (`garminAxios`).
 */

const RAW = [
  /['"]garmin-connect['"]/,
  /\bnew GarminConnect\(/,
  /\.gc\./,
  /[A-Za-z0-9-]+\.garmin\.com/,
  /strava\.com\/(api|oauth\/(token|deauthorize))/,
];

const ALLOWED = new Map<string, string>([
  ['src/lib/garmin/client.ts', 'constructs the garmin-connect client; every library call goes through this.call → garminCall (check 2)'],
  ['src/lib/garmin/auth-mfa.ts', 'SSO + OAuth login over axios; every request goes through garminAxios / garminCall (check 2)'],
  ['src/lib/race-live/livetrack.ts', 'LiveTrack host constant; every fetcher call goes through garminCall (check 2)'],
  ['src/lib/data-sources/native.ts', 'builds the Garmin sign-in URL the BROWSER opens; the server never requests it'],
  ['src/app/api/race-live/[eventId]/entries/route.ts', 'error text naming the LiveTrack host; no request'],
  ['src/components/WatchStatus.tsx', 'a Garmin Connect calendar link the member taps; no request'],
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

const ROOT = process.cwd();
const all = files(join(ROOT, 'src')).map((f) => ({ path: relative(ROOT, f).split('\\').join('/'), src: readFileSync(f, 'utf8') }));
const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);
const codeLines = (src: string) => src.split('\n').map((text, i) => ({ text, n: i + 1 })).filter((l) => !isComment(l.text));
const hits = (src: string) => codeLines(src).filter((l) => RAW.some((re) => re.test(l.text)));
const file = (path: string) => {
  const f = all.find((x) => x.path === path);
  if (!f) throw new Error(`missing ${path}`);
  return f.src;
};

describe('outbound gateway: no direct Garmin/Strava calls', () => {
  it('nothing outside src/lib/outbound names a Garmin/Strava API, except the allowlist', () => {
    const offenders = all
      .filter((f) => !f.path.startsWith('src/lib/outbound/') && !ALLOWED.has(f.path))
      .flatMap((f) => hits(f.src).map((l) => `${f.path}:${l.n}: ${l.text.trim()}`));
    expect(offenders).toEqual([]);
  });

  it('every allowlisted file still needs its entry (the list only shrinks)', () => {
    const stale = [...ALLOWED.keys()].filter((p) => hits(file(p)).length === 0);
    expect(stale).toEqual([]);
  });

  it('garmin/client.ts: every library request goes through the gateway', () => {
    const raw = codeLines(file('src/lib/garmin/client.ts')).filter((l) =>
      /this\.gc\.(?!loadToken\(|exportToken\()\w+\(|\.client\.(get|post|put|delete)\(|client\.getOauth[12]Token\(|\bgc\.login\(/.test(l.text),
    );
    expect(raw.length).toBeGreaterThan(10);
    expect(raw.filter((l) => !/this\.call(<\w+>)?\(|garminCall\(/.test(l.text)).map((l) => `${l.n}: ${l.text.trim()}`)).toEqual([]);
  });

  it('garmin/auth-mfa.ts: axios requests go through garminCall, the SSO client through garminAxios', () => {
    const src = file('src/lib/garmin/auth-mfa.ts');
    const direct = codeLines(src).filter((l) => /\baxios\.(get|post|put|delete|request)\(/.test(l.text));
    expect(direct.length).toBe(3);
    expect(direct.filter((l) => !/garminCall\(/.test(l.text)).map((l) => `${l.n}: ${l.text.trim()}`)).toEqual([]);
    // The one axios instance is the SSO client, and it is only handed out wrapped.
    expect(src.match(/axios\.create\(/g)?.length).toBe(1);
    expect(src).toContain('return garminAxios(client, step);');
  });

  it('race-live/livetrack.ts: every LiveTrack request goes through garminCall', () => {
    const calls = codeLines(file('src/lib/race-live/livetrack.ts')).filter((l) => /\bfetcher\(/.test(l.text));
    expect(calls.length).toBe(2);
    expect(calls.filter((l) => !/garminCall\(/.test(l.text)).map((l) => `${l.n}: ${l.text.trim()}`)).toEqual([]);
  });

  it("every fetchWithTimeout('strava' / 'garmin') goes through the gateway", () => {
    const raw = all.flatMap((f) =>
      codeLines(f.src)
        .filter((l) => /fetchWithTimeout\(\s*'(strava|garmin)'/.test(l.text) && !/stravaCall\(|garminCall\(/.test(l.text))
        .map((l) => `${f.path}:${l.n}: ${l.text.trim()}`),
    );
    expect(raw).toEqual([]);
  });

  it('only lib/garmin/client.ts imports garmin-connect', () => {
    const importers = all.filter((f) => /from\s+['"]garmin-connect['"]|require\(\s*['"]garmin-connect['"]\s*\)/.test(f.src)).map((f) => f.path);
    expect(importers).toEqual(['src/lib/garmin/client.ts']);
  });
});
