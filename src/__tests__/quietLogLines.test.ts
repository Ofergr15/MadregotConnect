// What a log line may say about an error: its code or its name, and an HTTP status. Never a message, a body or an address.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorCode, errorWord, failedSteps, withCode } from '@/lib/errors/swallowed';

const SECRET = 'person@example.test token-abc 777';

describe('errorCode', () => {
  it.each([
    [{ code: '23505', message: SECRET, details: SECRET }, '23505'],
    [new Error(SECRET), 'Error'],
    [Object.assign(new Error(SECRET), { name: 'StravaApiError', status: 429 }), 'StravaApiError 429'],
    [Object.assign(new Error(SECRET), { code: 'ERR_BAD_REQUEST', response: { status: 401, data: SECRET }, config: { headers: SECRET } }), 'ERR_BAD_REQUEST 401'],
    [{ statusCode: 410, body: SECRET }, 'unknown 410'],
    [{ code: 404, status: 404 }, '404'],
    [SECRET, 'unknown'], [null, 'unknown'], [undefined, 'unknown'],
  ])('%# says the code or the name, and the status', (err, said) => { expect(errorCode(err)).toBe(said); });
});

describe('errorCode: nobody answered', () => {
  it.each<[string, unknown]>([
    ['the database client, no connection', { code: '', message: `TypeError: fetch failed ${SECRET}`, details: SECRET, hint: '' }],
    ['the database client, stopped', { code: '', message: 'AbortError: This operation was aborted', details: SECRET, hint: SECRET }],
    ['the database client, too slow', { code: '', message: 'TimeoutError: The operation was aborted due to timeout' }],
    ['fetch', Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(SECRET), { code: 'ECONNREFUSED' }) })],
    ['a stopped call', new DOMException(SECRET, 'AbortError')], ['a slow call', new DOMException(SECRET, 'TimeoutError')],
    ['our own limit on a read', Object.assign(new Error(SECRET), { name: 'TimeoutError', code: 'ABORT_ERR' })],
    ['the storage client', Object.assign(new Error('fetch failed'), { name: 'StorageUnknownError' })],
    ['the sign-in client', Object.assign(new Error(SECRET), { name: 'AuthRetryableFetchError', status: 0 })],
  ])('%s: network', (_who, err) => { expect(errorCode(err)).toBe('network'); });
  it.each<[string, unknown, string]>([
    ['a code of its own stays', Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }), 'ECONNREFUSED'],
    ['a slow statement is an answer', { code: '57014', message: 'canceling statement due to statement timeout' }, '57014'],
    ['a status is an answer', Object.assign(new Error('fetch failed'), { name: 'AuthRetryableFetchError', status: 503 }), 'AuthRetryableFetchError 503'],
    ['a refusal with no code is not an outage', { code: '', message: 'row says network error in its text' }, 'unknown'],
    ['another TypeError', new TypeError('row is not iterable'), 'TypeError'],
    ['a request that was too long', { code: '', message: 'TypeError: fetch failed', details: 'Caused by: HeadersOverflowError (UND_ERR_HEADERS_OVERFLOW)' }, 'unknown'],
  ])('%s', (_what, err, said) => { expect(errorCode(err)).toBe(said); });
});

it('errorWord keeps the fixed word only', () => {
  expect(errorWord(`generate_link:${SECRET}`)).toBe('generate_link');
  expect(errorWord(undefined)).toBe('unknown');
});

it('failedSteps keeps the steps only', () => {
  expect(failedSteps([`laps: ${SECRET}`, `device 7f3c: ${SECRET}`, `laps: ${SECRET}`, 'audit', SECRET])).toBe('laps, device, audit, unknown');
  expect(failedSteps([`laps: ${withCode({ code: '42501', message: SECRET })}`, `feed: ${withCode({ code: 'PGRST301', message: SECRET })}`, `faces: ${withCode(new Error(SECRET))}`])).toBe('laps 42501, feed PGRST301, faces');
  expect(withCode(null)).toBe('failed');
  expect(failedSteps(undefined)).toBe('unknown');
});

describe('the lines themselves', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it('a refused Strava renewal: the status, not the answer', async () => {
    vi.stubEnv('STRAVA_CLIENT_ID', '1'); vi.stubEnv('STRAVA_CLIENT_SECRET', 's');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(SECRET, { status: 400 })));
    const line = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { refreshStravaTokenResult } = await import('@/lib/strava/client');
    expect(await refreshStravaTokenResult('r')).toMatchObject({ ok: false, status: 400 });
    expect(line.mock.calls).toEqual([['Failed to refresh Strava token:', 400]]);
  });
  it.each(['app/api/strava/sync-activities/route.ts', 'app/api/garmin/sync-activities/route.ts', 'app/api/strava/callback/route.ts', 'lib/strava/client.ts', 'lib/strava/enrich.ts', 'lib/email/send.ts', 'lib/signup-queue.ts', 'lib/push.ts', 'lib/day-session/watch.ts', 'app/api/admin/registrations/approve/route.ts', 'app/api/account/delete/route.ts', 'app/api/admin/people/delete/route.ts', 'lib/account/self-delete.ts', 'lib/packs/leader-assign.ts', 'lib/auth/synthetic-session.ts'])('%s logs no whole error', (file) => {
    const src = readFileSync(`src/${file}`, 'utf8');
    for (const [line] of src.matchAll(/console\.(?:error|warn|log|info)\([^;]*;/g)) {
      const call = line.replace(/\b(?:errorCode|errorWord|failedSteps|reasonWord|pushWord)\([^()]*\)/g, 'said').replace(/^console\.\w+/, '');
      expect(call).not.toMatch(/, (?:e|err|error|\w+(?:Err|Error)|message)\)/);
      expect(call).not.toMatch(/\.(?:message|title)\b|, \w+\.error[,)]|apns_token|caller\.email|row\.name|to\.join|\$\{(?:a|activity)\.(?:id|activityId)\}/);
    }
  });
  it.each(['academy', 'admin/people', 'admin/approve', 'admin/entry-queue', 'admin/signup-queue', 'admin/join-requests', 'admin/joiners', 'admin/registrations', 'admin/access', 'admin/health-declaration', 'health-declaration', 'join', 'onboarding', 'pain-reports', 'feedback', 'workout-feedback', 'feedback-question', 'chat', 'group-chat', 'run-chat', 'athletes', 'photos', 'coach', 'feed', 'moderation', 'events', 'plans', 'packs', 'quality-session', 'race-live', 'activities', 'day-session', 'admin/roles', 'admin/surveys', 'admin/notifications', 'groups', 'runs', 'me', 'admin/store', 'admin/finance', 'admin/core-runners', 'admin/podium', 'attendance', '../../lib/groups', '../../lib/quality-session', '../../lib/packs', '../../lib/academy', '../../lib/run-chat', '../../lib/moderation'])('no file under api/%s logs a whole error, or what it said', (folder) => {
    const files = existsSync(`src/app/api/${folder}`) ? (readdirSync(`src/app/api/${folder}`, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__')) : [];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) for (const [line] of readFileSync(`src/app/api/${folder}/${file}`, 'utf8').matchAll(/console\.(?:error|warn|log|info)\([^;]*;/g)) {
      const call = line.replace(/\b(?:errorCode|errorWord|failedSteps|logCode)\([^()]*\)/g, 'said').replace(/^console\.\w+/, '');
      expect(call, file).not.toMatch(/, (?:e|err|error|\w+(?:Err|Error)|\w+\.error)\)|\.message\b|, \w+\.reason\)|String\((?:e|err|error)\)|JSON\.stringify\(args\)/);
    }
  });
});
