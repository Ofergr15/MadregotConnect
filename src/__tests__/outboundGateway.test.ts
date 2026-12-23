import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  athleteKey,
  currentOutboundRun,
  outboundCall,
  safeEndpoint,
  setOutboundSink,
  statusFromError,
  withOutboundRun,
  type OutboundRecord,
  type OutboundRunSummary,
} from '@/lib/outbound/gateway';
import { garminAxios, garminCall } from '@/lib/outbound/garmin-gateway';
import { stravaApiFetch, stravaCall, stravaOAuthFetch } from '@/lib/outbound/strava-gateway';

let calls: OutboundRecord[];
let runs: OutboundRunSummary[];
let lines: string[];

beforeEach(() => {
  calls = [];
  runs = [];
  lines = [];
  setOutboundSink((kind, payload) => {
    lines.push(JSON.stringify(payload));
    if (kind === 'call') calls.push(payload as OutboundRecord);
    else runs.push(payload as OutboundRunSummary);
  });
});
afterEach(() => {
  setOutboundSink(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const response = (status: number) => new Response(status === 204 ? null : '{}', { status });

describe('outboundCall: passthrough', () => {
  it('returns exactly what fn resolves to (same reference)', async () => {
    const value = { a: 1 };
    await expect(garminCall({ op: 'x' }, async () => value)).resolves.toBe(value);
  });

  it('rethrows exactly what fn throws (same reference), and logs it once', async () => {
    const err = Object.assign(new Error('boom'), { response: { status: 503 } });
    await expect(stravaCall({ op: 'x' }, async () => { throw err; })).rejects.toBe(err);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ provider: 'strava', op: 'x', status: 503, outcome: 'http_error', is429: false });
  });

  it('calls fn once: no retry, even on 429', async () => {
    const fn = vi.fn(async () => response(429));
    const res = await stravaCall({ op: 'list' }, fn);
    expect(res.status).toBe(429);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a throwing sink never changes the outcome', async () => {
    setOutboundSink(() => { throw new Error('sink down'); });
    await expect(garminCall({ op: 'x' }, async () => 7)).resolves.toBe(7);
  });
});

describe('status, 429 and latency', () => {
  it('reads the status of a fetch Response and flags 429', async () => {
    await stravaCall({ op: 'a' }, async () => response(200));
    await stravaCall({ op: 'b' }, async () => response(429));
    await stravaCall({ op: 'c' }, async () => response(404));
    expect(calls.map((c) => [c.status, c.outcome, c.is429])).toEqual([
      [200, 'ok', false],
      [429, 'http_error', true],
      [404, 'http_error', false],
    ]);
  });

  it('reads an axios response status', async () => {
    await garminCall({ op: 'sso' }, async () => ({ status: 302, headers: {}, data: '' }));
    expect(calls[0]).toMatchObject({ status: 302, outcome: 'ok' });
  });

  it('a library value without headers has no status (not mistaken for a response)', async () => {
    await garminCall({ op: 'list' }, async () => ({ status: 200, activityId: 1 }));
    expect(calls[0]).toMatchObject({ status: null, outcome: 'ok', is429: false });
  });

  it('error statuses: axios, typed, garmin-connect message', () => {
    expect(statusFromError({ response: { status: 429 } })).toBe(429);
    expect(statusFromError({ status: 404 })).toBe(404);
    expect(statusFromError(new Error('ERROR: (429), Too Many Requests, {"x":1}'))).toBe(429);
    expect(statusFromError(new Error('socket hang up'))).toBeNull();
    expect(statusFromError(new Error('ERROR: (500), Internal Server Error, {"activityName":"Track (429)"}'))).toBe(500);
    expect(statusFromError(new Error('Could not save "Morning (429)"'))).toBeNull();
  });

  it('garmin-connect 429 error → is429, timeout → outcome timeout', async () => {
    await expect(garminCall({ op: 'list' }, async () => { throw new Error('ERROR: (429), Too Many Requests, {}'); })).rejects.toThrow();
    const t = Object.assign(new Error('timeout of 20000ms exceeded'), { code: 'ECONNABORTED' });
    await expect(garminCall({ op: 'list' }, async () => { throw t; })).rejects.toBe(t);
    expect(calls.map((c) => [c.status, c.outcome, c.is429])).toEqual([[429, 'http_error', true], [null, 'timeout', false]]);
  });

  it('measures latency in whole ms', async () => {
    await garminCall({ op: 'slow' }, () => new Promise((r) => setTimeout(() => r(1), 30)));
    expect(calls[0].ms).toBeGreaterThanOrEqual(25);
    expect(Number.isInteger(calls[0].ms)).toBe(true);
  });
});

describe('redaction: no secrets, no raw ids in the line', () => {
  it('endpoint is the pathname only, ids masked', () => {
    expect(safeEndpoint('https://www.strava.com/api/v3/push_subscriptions?client_id=1&client_secret=S3CR3T')).toBe('/api/v3/push_subscriptions');
    expect(safeEndpoint('https://connectapi.garmin.com/activity-service/activity/123456789/splits')).toBe('/activity-service/activity/:id/splits');
    expect(safeEndpoint('https://x/api/v2/user/0b7d3f2e-1111-2222-3333-444455556666/profile-sessions')).toBe('/api/v2/user/:id/profile-sessions');
    expect(safeEndpoint('/sso/x/ST-0123456789abcdefABCDEF-sso')).toBe('/sso/x/:id');
  });

  it('logs neither query secrets, tickets, tokens, emails nor the account reference', async () => {
    const email = 'runner@example.com';
    await stravaCall(
      { op: 'oauth', endpoint: 'https://www.strava.com/oauth/token?client_secret=TOPSECRET&refresh_token=RTOKEN', account: email },
      async () => response(200),
    );
    await garminCall(
      { op: 'oauth_preauthorized', endpoint: 'https://connectapi.garmin.com/oauth-service/oauth/preauthorized?ticket=ST-TICKET123', account: 'athlete-uuid-1' },
      async () => { throw Object.assign(new Error('ERROR: (401), Unauthorized, {"access_token":"ATOKEN"}'), { config: { url: '?ticket=ST-TICKET123', headers: { Authorization: 'Bearer ATOKEN' } } }); },
    ).catch(() => {});
    const out = lines.join('\n');
    for (const secret of ['TOPSECRET', 'RTOKEN', 'ST-TICKET123', 'ATOKEN', 'Bearer', email, 'athlete-uuid-1', 'Unauthorized']) {
      expect(out).not.toContain(secret);
    }
    expect(calls[0].athlete).toBe(athleteKey(email));
    expect(calls[0].athlete).toMatch(/^[0-9a-f]{10}$/);
    expect(calls[1].status).toBe(401);
  });

  it('the athlete key is stable per account and absent without one', async () => {
    expect(athleteKey('a')).toBe(athleteKey('a'));
    expect(athleteKey('a')).not.toBe(athleteKey('b'));
    expect(athleteKey(null)).toBeUndefined();
    await garminCall({ op: 'x' }, async () => 1);
    expect(calls[0]).not.toHaveProperty('athlete');
  });

  it('annotate adds only booleans/numbers and cannot overwrite fields', async () => {
    await garminCall({ op: 'x', annotate: () => ({ oauth2Refreshed: true, status: 999, token: 'nope' as unknown as number }) }, async () => 1);
    expect(calls[0]).toMatchObject({ oauth2Refreshed: true, status: null });
    expect(JSON.stringify(calls[0])).not.toContain('nope');
  });
});

describe('per-run counters', () => {
  it('counts per provider/op/status and 429s, and logs one summary at the end', async () => {
    const value = await withOutboundRun('cron-sync', async () => {
      expect(currentOutboundRun()?.name).toBe('cron-sync');
      await garminCall({ op: 'activities_list' }, async () => []);
      await garminCall({ op: 'activities_list' }, async () => { throw new Error('ERROR: (429), x, {}'); }).catch(() => {});
      await Promise.all([stravaCall({ op: 'activities_list' }, async () => response(200)), stravaCall({ op: 'activity_laps' }, async () => response(429))]);
      return 'done';
    });
    expect(value).toBe('done');
    expect(calls.every((c) => c.run === 'cron-sync')).toBe(true);
    expect(runs).toHaveLength(1);
    const s = runs[0];
    expect(s).toMatchObject({ run: 'cron-sync', calls: 4, r429: 2 });
    expect(s.providers).toEqual({ garmin: { calls: 2, r429: 1, failed: 1 }, strava: { calls: 2, r429: 1, failed: 1 } });
    expect(s.ops['garmin:activities_list']).toMatchObject({ calls: 2, r429: 1, statuses: { ok: 1, '429': 1 } });
    expect(s.ops['strava:activity_laps'].statuses).toEqual({ '429': 1 });
  });

  it('rethrows the run error and still logs the summary', async () => {
    const err = new Error('tick failed');
    await expect(withOutboundRun('cron-x', async () => {
      await garminCall({ op: 'a' }, async () => 1);
      throw err;
    })).rejects.toBe(err);
    expect(runs[0]).toMatchObject({ run: 'cron-x', calls: 1 });
  });

  it('no summary for an empty run unless asked; nested runs count into the outer one', async () => {
    await withOutboundRun('empty', async () => 1);
    expect(runs).toHaveLength(0);
    await withOutboundRun('cron-sync', async () => 1, { always: true });
    expect(runs[0]).toMatchObject({ run: 'cron-sync', calls: 0 });
    await withOutboundRun('outer', () => withOutboundRun('inner', () => garminCall({ op: 'a' }, async () => 1)));
    expect(runs.map((r) => [r.run, r.calls])).toEqual([['cron-sync', 0], ['outer', 1]]);
  });

  it('calls outside a run are logged but not attributed', async () => {
    await garminCall({ op: 'a' }, async () => 1);
    expect(calls[0]).not.toHaveProperty('run');
    expect(currentOutboundRun()).toBeUndefined();
  });
});

describe('provider helpers', () => {
  it('stravaApiFetch / stravaOAuthFetch make the same fetch the call sites used to', async () => {
    const fetchMock = vi.fn(async () => response(200));
    vi.stubGlobal('fetch', fetchMock);
    await stravaApiFetch('webhook_list', '/push_subscriptions?client_id=1&client_secret=S');
    await stravaApiFetch('athlete', '/athlete', { headers: { Authorization: 'Bearer T' } });
    await stravaOAuthFetch('oauth_deauthorize', 'deauthorize', { method: 'POST' });
    expect(fetchMock.mock.calls).toEqual([
      ['https://www.strava.com/api/v3/push_subscriptions?client_id=1&client_secret=S'],
      ['https://www.strava.com/api/v3/athlete', { headers: { Authorization: 'Bearer T' } }],
      ['https://www.strava.com/oauth/deauthorize', { method: 'POST' }],
    ]);
    expect(calls.map((c) => c.endpoint)).toEqual(['/api/v3/push_subscriptions', '/api/v3/athlete', '/oauth/deauthorize']);
  });

  it('garminAxios forwards the exact arguments and logs the step per request', async () => {
    const get = vi.fn(async () => ({ status: 200, headers: {}, data: 'x' }));
    const post = vi.fn(async () => ({ status: 302, headers: {}, data: '' }));
    const http = garminAxios({ get, post } as never, 'login_sso');
    await http.get('https://sso.garmin.com/sso/embed?service=x');
    await http.post('https://sso.garmin.com/sso/signin?a=b', 'form', { headers: { Cookie: 'c' } });
    expect(get.mock.calls).toEqual([['https://sso.garmin.com/sso/embed?service=x']]);
    expect(post.mock.calls).toEqual([['https://sso.garmin.com/sso/signin?a=b', 'form', { headers: { Cookie: 'c' } }]]);
    expect(calls.map((c) => [c.op, c.endpoint, c.status])).toEqual([['login_sso', '/sso/embed', 200], ['login_sso', '/sso/signin', 302]]);
    expect(lines.join()).not.toContain('Cookie');
  });

  it('outboundCall is the shared core under both providers', async () => {
    await outboundCall({ provider: 'garmin', op: 'x' }, async () => 1);
    expect(calls[0].provider).toBe('garmin');
  });
});

vi.mock('garmin-connect', () => ({
  GarminConnect: class {
    client: any;
    constructor() {
      const c: any = { oauth2Token: { v: 1 }, client: { defaults: {} } };
      // A details-style call that refreshes the token on the way, as garmin-connect's interceptor does.
      c.get = async () => { c.oauth2Token = { v: 2 }; return { lapDTOs: [{ n: 1 }] }; };
      this.client = c;
    }
    loadToken() {}
    async getActivities() { return [{ activityId: 5, activityType: { typeKey: 'running' } }]; }
  },
}));

describe('GarminClient through the gateway', () => {
  it('same values back; one line per request with op, masked path, athlete hash and the refresh flag', async () => {
    const { GarminClient } = await import('@/lib/garmin/client');
    const client = new GarminClient({ email: 'r@example.com', tokens: { oauth1: {}, oauth2: {} } } as never, 'ath-1');
    const list = await client.getActivities(0, 5);
    expect(list[0]).toMatchObject({ activityId: 5, activityType: 'running' });
    await expect(client.getActivitySplits(5)).resolves.toEqual([{ n: 1 }]);
    expect(calls.map((c) => [c.op, c.endpoint, c.oauth2Refreshed, c.athlete])).toEqual([
      ['activities_list', '/activitylist-service/activities/search/activities', false, athleteKey('ath-1')],
      ['activity_splits', '/activity-service/activity/:id/splits', true, athleteKey('ath-1')],
    ]);
    expect(lines.join()).not.toContain('r@example.com');
  });
});
