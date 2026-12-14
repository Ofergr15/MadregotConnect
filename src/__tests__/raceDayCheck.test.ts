import { describe, expect, it, vi } from 'vitest';
import {
  collectAnswers, formatVerdict, judgeHealth, judgePreflight, judgeStatus, judgeVersion, raceDayVerdict,
  type Answers, type HttpAnswer,
} from '../../scripts/race-day-check';

// Task 301: scripts/race-day-check.ts — READY / NOT READY from prod's read-only routes.

const ok = (body: unknown): HttpAnswer => ({ status: 200, body });
const healthy = { status: 'ok', checks: { db: { state: 'ok' }, cron_tick: { state: 'ok' }, garmin_sync: { state: 'ok' }, strava_sync: { state: 'ok' } } };
const readyPreflight = {
  ready: true,
  checks: [
    { key: 'config', level: 'ok', reason: 'active' },
    { key: 'runners', level: 'ok', reason: '20 sharing' },
  ],
  numbers: { sharing: 20, optedOut: 2 },
};
const allGood = (): Answers => ({
  version: ok({ version: '2.41.400' }),
  health: ok(healthy),
  preflight: ok(readyPreflight),
  status: ok({ counts: { running: 0, stale: 0, finished: 0 }, runners: [{ name: 'secret runner' }], errors: [] }),
  board: ok({ runners: [] }),
});

describe('race-day check verdict', () => {
  it('READY when every route answers and the preflight is ready', () => {
    const v = raceDayVerdict(allGood(), '2.41.400');
    expect(v.ready).toBe(true);
    expect(v.results.every((r) => r.level === 'ok')).toBe(true);
    expect(formatVerdict(v, 'ev1', 'https://x').split('\n').pop()).toBe('READY');
  });

  it('NOT READY when the preflight fails, listing each failing check', () => {
    const a = allGood();
    a.preflight = ok({
      ready: false,
      checks: [
        { key: 'config', level: 'fail', reason: 'config is not active' },
        { key: 'window', level: 'fail', reason: 'poll_from / poll_to not set' },
        { key: 'positions', level: 'warn', reason: 'no position yet' },
      ],
      numbers: {},
    });
    const v = raceDayVerdict(a);
    expect(v.ready).toBe(false);
    const text = formatVerdict(v, 'ev1', 'https://x');
    expect(text).toContain('config: config is not active');
    expect(text).toContain('window: poll_from / poll_to not set');
    expect(text).toContain('WARN');
    expect(text.split('\n').pop()).toBe('NOT READY');
  });

  it('a ready:false with no failing check is still NOT READY', () => {
    expect(judgePreflight(ok({ ready: false, checks: [{ key: 'x', level: 'ok', reason: '' }] })).some((r) => r.level === 'fail')).toBe(true);
  });

  it('missing / non-staff token fails the staff checks with a readable reason', () => {
    expect(judgePreflight({ status: 401, body: { error: 'x' } })[0]).toMatchObject({ level: 'fail', reason: expect.stringMatching(/RACE_CHECK_TOKEN/) });
    expect(judgeStatus({ status: 403, body: {} })).toMatchObject({ level: 'fail', reason: expect.stringMatching(/staff/) });
  });

  it('a missing route (HTML 404) reads differently from an unknown event (JSON 404)', () => {
    expect(judgeHealth({ status: 404, body: '<html>' }).reason).toMatch(/not deployed/);
    expect(judgePreflight({ status: 404, body: { error: 'Not found' } })[0].reason).toMatch(/no such event/);
  });

  it('health: down fails, a late cron tick fails, a late Garmin sync only warns', () => {
    expect(judgeHealth({ status: 503, body: { status: 'down' } }).level).toBe('fail');
    expect(judgeHealth(ok({ status: 'degraded', checks: { cron_tick: { state: 'stale' }, db: { state: 'ok' } } })).level).toBe('fail');
    expect(judgeHealth(ok({ status: 'degraded', checks: { garmin_sync: { state: 'stale' }, cron_tick: { state: 'ok' } } })).level).toBe('warn');
  });

  it('version: a different live version fails; network errors fail', () => {
    expect(judgeVersion(ok({ version: '1' }), '2').level).toBe('fail');
    expect(judgeVersion(ok({ version: '1' })).level).toBe('ok');
    expect(judgeVersion({ status: 0, body: 'ECONNREFUSED' })).toMatchObject({ level: 'fail', reason: expect.stringMatching(/ECONNREFUSED/) });
  });

  it('recent race errors warn but do not block', () => {
    const a = allGood();
    a.status = ok({ counts: {}, errors: [{ message: 'feed timeout' }] });
    const v = raceDayVerdict(a);
    expect(v.ready).toBe(true);
    expect(v.results.find((r) => r.key === 'status')?.level).toBe('warn');
  });

  it('never prints runner names, error text from status, or the token', () => {
    const a = allGood();
    a.status = ok({ counts: {}, runners: [{ name: 'secret runner' }], errors: [{ name: 'secret runner', message: 'secret error' }] });
    const text = formatVerdict(raceDayVerdict(a), 'ev1', 'https://x');
    expect(text).not.toMatch(/secret/);
  });
});

describe('race-day check transport', () => {
  it('only ever sends GETs, the token only to the race routes', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    await collectAnswers('https://prod.example/', 'ev 1', 'tok', fetcher);
    expect(calls).toHaveLength(5);
    for (const c of calls) {
      expect(c.init.method).toBe('GET');
      expect(c.init.body).toBeUndefined();
    }
    const withToken = calls.filter((c) => JSON.stringify(c.init.headers ?? {}).includes('Bearer tok')).map((c) => c.url).sort();
    expect(withToken).toEqual([
      'https://prod.example/api/race-live/ev%201',
      'https://prod.example/api/race-live/ev%201/preflight',
      'https://prod.example/api/race-live/ev%201/status',
    ]);
  });
});
