// Item 99b: every failed connect leaves a time and a reason code, and nothing that was sent or answered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ sent: [] as Array<{ msg: string; tags: Record<string, string> }>, preauth: [] as unknown[], exchange: [] as unknown[], calls: [] as string[], me: '', afterStrava: null as Error | null, key: null as unknown }));
vi.mock('@sentry/nextjs', () => ({ captureMessage: (msg: string, o: { tags: Record<string, string> }) => { h.sent.push({ msg, tags: o.tags }); } }));

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const db = createMemoryDb({
  schema: {
    app_settings: ['key', 'value', 'updated_at'],
    onboarding_events: ['id', 'created_at', 'step', 'athlete_id', 'signup_request_id', 'device', 'platform', 'standalone', 'app_version', 'meta'],
    athletes: ['id', 'garmin_auth', 'garmin_auth_failed_at', 'garmin_last_sync_at', 'garmin_connected_at', 'garmin_connected_via', 'strava_auth', 'strava_auth_failed_at',
      'strava_athlete_id', 'strava_enabled', 'strava_connected_at', 'data_source', 'avatar_url'],
  },
  unique: { app_settings: [['key']] },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/garmin-connect-gate', () => ({ requireAthleteOrPending: async () => ({ ok: true, user: { athleteId: h.me || ME } }), requireAthleteOrPendingError: () => new Response() }));
vi.mock('@/lib/data-sources/after-connect', () => ({ afterGarminConnect: async () => ({ watchResent: 0 }), afterStravaConnect: () => { if (h.afterStrava) throw h.afterStrava; return { syncStarted: true }; } }));
vi.mock('@/lib/data-sources/server', async (orig) => ({ ...(await orig<object>()), loadDataSourcesStatus: async () => ({}) }));
vi.mock('axios', () => ({
  default: {
    get: async (url: string) => {
      h.calls.push(url.split('?')[0]);
      if (url.includes('oauth_consumer') && h.key) throw h.key;
      if (url.includes('oauth_consumer')) return { data: { consumer_key: 'k', consumer_secret: 's' } };
      const answer = h.preauth.shift();
      if (answer) throw answer;
      return { data: 'oauth_token=t&oauth_token_secret=ts' };
    },
    post: async (url: string) => {
      h.calls.push(url.split('?')[0]);
      const answer = h.exchange.shift();
      if (answer) throw answer;
      return { data: { access_token: 'SECRETTOKEN' } };
    },
    create: () => ({ interceptors: { response: { use: () => {} } } }),
  },
}));

import { POST } from '@/app/api/me/data-sources/garmin/ticket/route';
import { GET as stravaCallback } from '@/app/api/strava/callback/route';
import { reserveLinkState, signLinkState } from '@/lib/strava/link-state';
import { resetOauthConsumerCache } from '@/lib/garmin/auth-mfa';
import { BRAKE_MS, garminBrakeRemaining, resetGarminBrake, tripGarminBrake } from '@/lib/garmin/auth-guard';
import { ALERT_EVERY_MS, connectFailureKey, parseConnectFailure, recordConnectFailure } from '@/lib/data-sources/connect-failure';
import { noteGarminTryFailed, resetHeldTries, tryAnswer } from '@/lib/garmin/connect-tries';
import { buildDataSourcesPayload } from '@/lib/data-sources/native';
import { garminReconnect, shouldAttemptGarmin } from '@/lib/garmin/auth-backoff';

const TICKET = 'ST-12345678-secretticket';
const http = (status?: number, headers: Record<string, string> = {}, data = '') =>
  Object.assign(new Error('x'), { config: { url: `https://g/p?ticket=${TICKET}` }, ...(status ? { response: { status, headers, data } } : { code: 'ECONNABORTED' }) });
const preauths = () => h.calls.filter((u) => u.endsWith('/preauthorized')).length;
const trace = (p: 'garmin' | 'strava' = 'garmin', id = ME) => parseConnectFailure(db.tables.app_settings.find((r) => r.key === connectFailureKey(p, id))?.value);
const tries = () => db.tables.onboarding_events.map((r) => [r.athlete_id, r.step, r.meta]);
const me = () => db.tables.athletes.find((a) => a.id === ME)!;
const connect = async () => {
  const res = await POST(new Request('https://x/t', { method: 'POST', body: JSON.stringify({ ticket: TICKET }) }));
  return { status: res.status, body: await res.json() };
};

const env: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ['ENCRYPTION_KEY', 'STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET']) env[k] = process.env[k];
  process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
  process.env.STRAVA_CLIENT_ID = 'c'; process.env.STRAVA_CLIENT_SECRET = 's';
  h.sent.length = 0; h.preauth.length = 0; h.exchange.length = 0; h.calls.length = 0;
  h.me = ''; h.afterStrava = null; h.key = null;
  resetGarminBrake(); resetHeldTries(); resetOauthConsumerCache();
  db.tables.app_settings.length = 0; db.tables.athletes.length = 0; db.tables.onboarding_events.length = 0;
  for (const id of [ME, OTHER]) db.tables.athletes.push({ id, garmin_auth: null, garmin_auth_failed_at: null, garmin_last_sync_at: null, strava_auth: null, strava_auth_failed_at: null, strava_athlete_id: null, data_source: null });
  for (const m of ['error', 'info', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.unstubAllGlobals(); vi.useRealTimers();
});

describe('our own brake, and a member who goes on tapping', () => {
  const held = { code: 'rate_limited', askedGarmin: false } as const;
  it('one row a minute for each member', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T10:00:00Z') });
    for (let i = 0; i < 5; i++) await noteGarminTryFailed(ME, 'app', held);
    await noteGarminTryFailed(ME, 'website', held);
    await noteGarminTryFailed(OTHER, 'app', held);
    expect(tries().map((r) => r[0])).toEqual([ME, OTHER]);
    vi.setSystemTime(new Date('2026-12-28T10:00:59Z'));
    await noteGarminTryFailed(ME, 'app', held);
    expect(tries()).toHaveLength(2);
    vi.setSystemTime(new Date('2026-12-28T10:01:00Z'));
    await noteGarminTryFailed(ME, 'app', held);
    expect(tries()).toHaveLength(3);
  });
  it('every other failed try is written, also within that minute', async () => {
    await noteGarminTryFailed(ME, 'app', held);
    await noteGarminTryFailed(ME, 'app', { code: 'rate_limited', askedGarmin: true });
    await noteGarminTryFailed(ME, 'app', { code: 'key_file', askedGarmin: false });
    await noteGarminTryFailed(ME, 'app', { code: 'account_locked', askedGarmin: true });
    expect(tries().map((r) => (r[2] as { code: string }).code)).toEqual(['rate_limited', 'rate_limited', 'key_file', 'account_locked']);
  });
});

describe('Garmin', () => {
  it.each([
    ['a limit', [http(429)], 'rate_limited', 429],
    ['a refusal', [http(401)], 'refused', 401],
    ['a used ticket', [http(400, {}, 'Ticket ST-1 not recognized')], 'ticket_expired', 401],
    ['no answer twice', [http(), http()], 'no_answer', 502],
    ['down', [http(503), http(500)], 'no_answer', 502],
  ])('%s', async (_n, answers, code, status) => {
    h.preauth.push(...answers);
    expect((await connect()).status).toBe(status);
    expect(trace()).toMatchObject({ code, attempts: 1 });
    expect(Date.parse(trace()!.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].tags.garmin_athlete).toBe(ME);
  });

  it('keeps no ticket, token or answer, anywhere', async () => {
    h.preauth.push(http(400, {}, 'Ticket ST-1 not recognized'));
    await connect();
    expect(JSON.stringify([db.tables, h.sent])).not.toMatch(/secretticket|ST-1|recognized|SECRETTOKEN/);
    expect(Object.keys(JSON.parse(db.tables.app_settings[0].value)).sort()).toEqual(['alertedAt', 'at', 'attempts', 'code']);
  });

  it('a 429 is one request, and Retry-After reaches the app beside the field it already reads', async () => {
    h.preauth.push(http(429, { 'retry-after': '900' }));
    expect(await connect()).toEqual({ status: 429, body: { error: 'garmin_busy', code: 'garmin_busy', retryAfter: 60, askedGarmin: true, garminRetryAfterSec: 900 } });
    expect(preauths()).toBe(1);
  });
  it('without Retry-After the extra field is absent', async () => {
    h.preauth.push(http(429));
    expect((await connect()).body).toEqual({ error: 'garmin_busy', code: 'garmin_busy', retryAfter: 60, askedGarmin: true });
  });
  it('while the brake holds Garmin is not asked, and the wait is what is left', async () => {
    tripGarminBrake(Date.now() - 20_000);
    const r = await connect();
    // `error`, `code` and `retryAfter` are what app 46.25 reads: unchanged.
    expect(r).toEqual({ status: 429, body: { error: 'garmin_busy', code: 'garmin_busy', retryAfter: r.body.retryAfter, askedGarmin: false, retryAfterSec: r.body.retryAfter } });
    expect(r.body.retryAfter).toBeGreaterThan(30);
    expect(r.body.retryAfter).toBeLessThanOrEqual(40);
    expect(h.calls).toEqual([]);
    expect(trace()).toBeNull();   // ours, not a try of theirs that Garmin refused
    expect(h.sent).toEqual([]);
    expect(tries()).toEqual([[ME, 'garmin_connect_failed', { code: 'rate_limited', via: 'app', askedGarmin: false }]]);
  });
  it('two members one after the other: Garmin refused the first, and we the second', async () => {
    h.preauth.push(http(429));
    expect((await connect()).body).toMatchObject({ askedGarmin: true });
    h.me = OTHER;
    const second = (await connect()).body;
    expect(second).toMatchObject({ code: 'garmin_busy', askedGarmin: false });
    expect(second.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(second.retryAfterSec).toBeLessThanOrEqual(60);
    expect(preauths()).toBe(1);
    expect([trace()?.code, trace('garmin', OTHER)]).toEqual(['rate_limited', null]);
    expect(tries()).toEqual([
      [ME, 'garmin_connect_failed', { code: 'rate_limited', via: 'app', askedGarmin: true }],
      [OTHER, 'garmin_connect_failed', { code: 'rate_limited', via: 'app', askedGarmin: false }],
    ]);
  });
  it("the key's file is limited: Garmin was not asked, nothing is kept on the member, and it has its own code", async () => {
    h.key = http(429);
    expect(await connect()).toEqual({ status: 429, body: { error: 'garmin_busy', code: 'garmin_busy', retryAfter: 60, askedGarmin: false, retryAfterSec: 60 } });
    expect(preauths()).toBe(0);
    expect(trace()).toBeNull();
    expect(h.sent.map((s) => s.tags)).toEqual([{ garmin_step: 'oauth_consumer', garmin_status: '429', garmin_path: '/oauth_consumer.json' }]);
    expect(tries()).toEqual([[ME, 'garmin_connect_failed', { code: 'key_file_limited', via: 'app', askedGarmin: false }]]);
    // The password door says the same.
    resetGarminBrake();
    expect(tryAnswer({ code: 'key_file_limited', askedGarmin: false })).toMatchObject({ code: 'garmin_busy', askedGarmin: false });
  });
  it('a connect in the app is counted once, by its door', async () => {
    expect((await connect()).status).toBe(200);
    expect(tries()).toEqual([[ME, 'garmin_connected', { via: 'app' }]]);
  });
  it('a count that cannot be written changes no answer', async () => {
    const real = db.client.from.bind(db.client);
    const spy = vi.spyOn(db.client as never as { from: (t: string) => unknown }, 'from')
      .mockImplementation((t: string) => { if (t === 'onboarding_events') throw new Error('down'); return real(t); });
    try {
      h.preauth.push(http(401));
      expect(await connect()).toEqual({ status: 401, body: { error: 'garmin_rejected', code: 'garmin_rejected' } });
      expect((await connect()).status).toBe(200);
      expect(me().garmin_auth).toEqual(expect.any(String));
    } finally { spy.mockRestore(); }
  });

  it.each([['the store works', false], ['the store is down', true]])('people who tap while the brake holds do not extend it (%s)', async (_n, down) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.parse('2026-12-24T08:00:00Z');
    vi.setSystemTime(t0);
    const real = db.client.from.bind(db.client);
    const spy = vi.spyOn(db.client as never as { from: (t: string) => unknown }, 'from')
      .mockImplementation((t: string) => { if (down && t === 'app_settings') throw new Error('down'); return real(t); });
    try {
      h.preauth.push(http(429));
      expect((await connect()).status).toBe(429);
      expect(garminBrakeRemaining()).toBe(BRAKE_MS);
      for (const [who, sec] of [[OTHER, 20], [ME, 35], [OTHER, 50], [ME, 59]] as const) {
        h.me = who;
        vi.setSystemTime(t0 + sec * 1000);
        expect((await connect()).body.retryAfter).toBe(60 - sec);
      }
      expect(preauths()).toBe(1);
      vi.setSystemTime(t0 + BRAKE_MS);
      expect(garminBrakeRemaining()).toBe(0);
      expect((await connect()).status).toBe(200);
    } finally { spy.mockRestore(); }
  });

  it('success clears it', async () => {
    h.preauth.push(http(401));
    await connect();
    expect(trace()).not.toBeNull();
    expect((await connect()).status).toBe(200);
    expect(trace()).toBeNull();
    expect(me().garmin_auth).toEqual(expect.any(String));
  });

  it('never touches the "stored credential refused" stamp: no reconnect state, no slower sync', async () => {
    h.preauth.push(http(401));
    await connect();
    expect(me().garmin_auth_failed_at).toBeNull();
    expect(buildDataSourcesPayload(me() as never, [], { state: 'none', imported: 0, reachedMonth: null }).garmin.state).toBe('not_connected');
    // A connected member whose RE-connect fails keeps syncing on the credential that works.
    Object.assign(me(), { garmin_auth: 'enc', garmin_last_sync_at: new Date().toISOString() });
    h.preauth.push(http(401));
    await connect();
    expect(garminReconnect(me() as never, Date.now()).needed).toBe(false);
    expect(shouldAttemptGarmin(me() as never, Date.now())).toBe(true);
  });
});

describe('one Sentry event per member per hour', () => {
  it('counts every attempt, reports the first, and again an hour later', async () => {
    const t = Date.parse('2026-12-24T08:00:00Z');
    expect(await recordConnectFailure(db.client as never, 'garmin', ME, 'refused', t)).toEqual({ alert: true });
    expect(await recordConnectFailure(db.client as never, 'garmin', ME, 'rate_limited', t + 60_000)).toEqual({ alert: false });
    expect(await recordConnectFailure(db.client as never, 'strava', ME, 'refused', t + 120_000)).toEqual({ alert: false });
    expect(await recordConnectFailure(db.client as never, 'garmin', OTHER, 'refused', t + 120_000)).toEqual({ alert: true });
    expect(trace()).toMatchObject({ code: 'rate_limited', attempts: 2, at: '2026-12-24T08:01:00.000Z' });
    expect(await recordConnectFailure(db.client as never, 'garmin', ME, 'refused', t + ALERT_EVERY_MS)).toEqual({ alert: true });
  });
  it('a store that is down never breaks the connect, and is reported', async () => {
    const dead = { from: () => { throw new Error('down'); } };
    expect(await recordConnectFailure(dead as never, 'garmin', ME, 'refused')).toEqual({ alert: true });
  });
  it('a trace nobody touched for 90 days is swept; other settings stay', async () => {
    db.tables.app_settings.push({ key: connectFailureKey('garmin', OTHER), value: '{}', updated_at: '2026-01-01T00:00:00.000Z' }, { key: 'reminder_config', value: 'x', updated_at: '2026-01-01T00:00:00.000Z' });
    await recordConnectFailure(db.client as never, 'garmin', ME, 'refused');
    expect(db.tables.app_settings.map((r) => r.key).sort()).toEqual([connectFailureKey('garmin', ME), 'reminder_config']);
  });
});

describe('Strava link', () => {
  const OK = { access_token: 'SECRETTOKEN', refresh_token: 'rt', expires_at: 9999999999, athlete: { id: 777 } };
  const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
  const back = async (q: Record<string, string>, state?: string) => {
    const st = state ?? signLinkState(ME)!;
    if (!state) await reserveLinkState(db.client, st, ME, 'app');
    const u = new URL('https://www.madregot.app/api/strava/callback');
    for (const [k, v] of Object.entries({ state: st, ...q })) u.searchParams.set(k, v);
    return (await stravaCallback(new Request(u))).headers.get('location')!;
  };

  it('Cancel is recorded as a choice, and is not reported', async () => {
    expect(await back({ error: 'access_denied' })).toBe('madregot://data-sources/strava?result=denied');
    expect(trace('strava')?.code).toBe('cancelled');
    expect(h.sent).toEqual([]);
  });
  it.each([
    [429, {}, 'rate_limited'],
    [503, {}, 'no_answer'],
    [400, { errors: [{ resource: 'AuthorizationCode', field: 'code', code: 'invalid' }] }, 'ticket_expired'],
    [401, { errors: [{ resource: 'Application', field: 'client_id', code: 'invalid' }] }, 'refused'],
  ])('HTTP %s -> %s', async (status, body, code) => {
    answer(status, body);
    expect(await back({ code: 'SECRETCODE' })).toBe('madregot://data-sources/strava?result=error');
    expect(trace('strava')).toMatchObject({ code, attempts: 1 });
    expect(h.sent).toEqual([{ msg: `Strava connect ${code}`, tags: { strava_connect: code, strava_athlete: ME } }]);
    expect(JSON.stringify([db.tables, h.sent])).not.toMatch(/SECRETCODE|AuthorizationCode/);
  });
  it('success clears it', async () => {
    await back({ error: 'access_denied' });
    answer(200, OK);
    expect(await back({ code: 'c' })).toContain('result=connected');
    expect(trace('strava')).toBeNull();
    expect(me().strava_auth_failed_at).toBeNull();
  });
  it('something that throws after Strava was saved is not a failed connect', async () => {
    answer(200, OK);
    h.afterStrava = new Error('later');
    expect(await back({ code: 'c' })).toBe('madregot://data-sources/strava?result=connected&syncStarted=0');
    expect(me().strava_auth).toEqual(expect.any(String));
    expect(trace('strava')).toBeNull();
    expect(h.sent).toEqual([]);
  });
  it('an answer with no athlete in it goes back to the app too', async () => {
    answer(200, { ...OK, athlete: undefined });
    expect(await back({ code: 'c' })).toBe('madregot://data-sources/strava?result=error');
    expect(me().strava_auth).toBeNull();
  });
  it('a state we did not sign records nobody', async () => {
    await back({ error: 'access_denied' }, `link.${Buffer.from(ME).toString('base64url')}.1.x.y`);
    await back({ error: 'access_denied' }, 'login');
    expect(db.tables.app_settings).toEqual([]);
  });
});

describe('the app made the preauthorized call itself (oauth1 in the body)', () => {
  const OAUTH1 = { oauth_token: 'APPTOKEN', oauth_token_secret: 'APPSECRET', mfa_token: 'MFA1', domain: 'garmin.com' };
  const send = async (body: unknown) => {
    const res = await POST(new Request('https://x/t', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, text: await res.text() };
  };
  const exchanges = () => h.calls.filter((u) => u.endsWith('/exchange/user/2.0')).length;

  it('skips preauthorized, exchanges once, stores the credential, and returns no token', async () => {
    const r = await send({ oauth1: OAUTH1 });
    expect(r.status).toBe(200);
    expect(preauths()).toBe(0);
    expect(exchanges()).toBe(1);
    expect(me().garmin_auth).toBeTruthy();
    expect(r.text).not.toMatch(/APPTOKEN|APPSECRET|MFA1|SECRETTOKEN/);
    expect(JSON.stringify([db.tables, h.sent])).not.toMatch(/APPTOKEN|APPSECRET|MFA1|SECRETTOKEN/);
  });

  const OAUTH2 = { access_token: 'AT.PHONE.TOKEN', refresh_token: 'RT-PHONE', token_type: 'Bearer', expires_in: 3600, refresh_token_expires_in: 7776000, scope: 'CONNECT_READ CONNECT_WRITE', jti: 'abc-123' };

  it('with oauth2 too: Garmin is not asked at all, the credential is stored, no token comes back', async () => {
    const r = await send({ oauth1: OAUTH1, oauth2: OAUTH2 });
    expect(r.status).toBe(200);
    expect(preauths()).toBe(0);
    expect(exchanges()).toBe(0);
    expect(me().garmin_auth).toBeTruthy();
    expect(r.text).not.toMatch(/APPTOKEN|APPSECRET|AT\.PHONE|RT-PHONE/);
  });

  it('with oauth2 the brake does not matter: our address is not used', async () => {
    h.exchange.push({ status: 429 });
    await send({ oauth1: OAUTH1 }); // trips the brake
    expect((await send({ oauth1: OAUTH1, oauth2: OAUTH2 })).status).toBe(200);
  });

  it.each([
    ['no refresh token', { ...OAUTH2, refresh_token: undefined }],
    ['expires_in a string', { ...OAUTH2, expires_in: '3600' }],
    ['a token with a space', { ...OAUTH2, access_token: 'a b' }],
    ['an array', [OAUTH2]],
  ])('400 invalid oauth2, nothing asked: %s', async (_n, oauth2) => {
    const r = await send({ oauth1: OAUTH1, oauth2 });
    expect(r.status).toBe(400);
    expect(r.text).toContain('invalid oauth2');
    expect(exchanges()).toBe(0);
  });

  it('the old ticket path is unchanged: preauthorized, then the exchange', async () => {
    expect((await connect()).status).toBe(200);
    expect(preauths()).toBe(1);
    expect(exchanges()).toBe(1);
  });

  it.each([
    ['nothing usable', { oauth1: {} }],
    ['no secret', { oauth1: { oauth_token: 'a' } }],
    ['a string, not an object', { oauth1: 'oauth_token=a&oauth_token_secret=b' }],
    ['a value with a space', { oauth1: { oauth_token: 'a b', oauth_token_secret: 'c' } }],
    ['a malformed optional key', { oauth1: { oauth_token: 'a', oauth_token_secret: 'c', mfa_token: '<x>' } }],
    ['neither ticket nor oauth1', {}],
  ])('400, Garmin not asked: %s', async (_n, body) => {
    expect((await send(body)).status).toBe(400);
    expect(h.calls).toEqual([]);
  });

  it('only the five known keys are kept', async () => {
    const { parseAppOauth1 } = await import('@/lib/data-sources/native');
    expect(parseAppOauth1({ ...OAUTH1, extra: 'zzz', __proto__x: 'q' })).toEqual({ oauth_token: 'APPTOKEN', oauth_token_secret: 'APPSECRET', mfa_token: 'MFA1', domain: 'garmin.com' });
  });

  it('a 429 on the exchange is the same garmin_busy the app already shows, and trips the brake', async () => {
    h.exchange.push(http(429), http(429));
    const r = await send({ oauth1: OAUTH1 });
    expect(r.status).toBe(429);
    expect(JSON.parse(r.text)).toMatchObject({ error: 'garmin_busy', code: 'garmin_busy', askedGarmin: true });
    expect(garminBrakeRemaining()).toBeGreaterThan(0);
    expect(r.text).not.toMatch(/APPTOKEN|APPSECRET/);
    expect(JSON.stringify([db.tables, h.sent])).not.toMatch(/APPTOKEN|APPSECRET/);
  });

  it('a refusal is garmin_rejected 401; no answer twice is garmin_unreachable 502', async () => {
    h.exchange.push(http(401));
    expect((await send({ oauth1: OAUTH1 })).status).toBe(401);
    h.exchange.push(http(), http());
    expect((await send({ oauth1: OAUTH1 })).status).toBe(502);
  });

  it('while our brake holds, Garmin is not asked at all', async () => {
    tripGarminBrake();
    const r = await send({ oauth1: OAUTH1 });
    expect(r.status).toBe(429);
    expect(JSON.parse(r.text)).toMatchObject({ askedGarmin: false });
    expect(h.calls).toEqual([]);
  });
});
