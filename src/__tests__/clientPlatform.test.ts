// Q-197 (T-68): which client a request came from, stamped on client_events / feedback / Sentry, and the
// admin-only aggregate GET /api/admin/platform-usage — real handlers against an in-memory DB.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorEvent } from '@sentry/nextjs';
import { createMemoryDb } from './helpers/memory-db';
import {
  clientPlatform, headerValue, isInstalledDisplayMode, isNativeAppUserAgent, DISPLAY_MODE_HEADER,
} from '@/lib/client-platform';
import { tagPlatform } from '@/lib/sentry/options';
import { summarisePlatformUsage, type EventRow, type ReportRow } from '@/lib/admin/platform-usage';
import { TEST_RUNNER_ID } from '@/lib/auth/test-accounts';

const NATIVE_UA = 'Madregot/512 CFNetwork/1568.200.51 Darwin/24.1.0';
const SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) });

describe('clientPlatform', () => {
  it('the native app: Madregot/<build>, with or without CFNetwork after it', () => {
    expect(clientPlatform(req({ 'user-agent': NATIVE_UA }))).toBe('ios-app');
    expect(clientPlatform(req({ 'user-agent': 'Madregot/2.41.300' }))).toBe('ios-app');
    expect(clientPlatform(req({ 'user-agent': 'Madregot/512 Darwin/24.1.0' }))).toBe('ios-app');
    // The app's UA wins over any display-mode it might send.
    expect(clientPlatform(req({ 'user-agent': NATIVE_UA, [DISPLAY_MODE_HEADER]: 'browser' }))).toBe('ios-app');
  });

  it('is not fooled by Madregot elsewhere in a browser UA, or by a bare prefix', () => {
    expect(clientPlatform(req({ 'user-agent': `${SAFARI_UA} Madregot/512` }))).toBe('web');
    expect(clientPlatform(req({ 'user-agent': 'Madregot/' }))).toBe('web');
    expect(clientPlatform(req({ 'user-agent': 'MadregotConnect/1 CFNetwork/1' }))).toBe('web');
    expect(isNativeAppUserAgent('madregot/512 CFNetwork/1')).toBe(false);
  });

  it('PWA vs web from x-display-mode, else the body hint, else web', () => {
    expect(clientPlatform(req({ 'user-agent': SAFARI_UA, [DISPLAY_MODE_HEADER]: 'standalone' }))).toBe('pwa');
    expect(clientPlatform(req({ 'user-agent': SAFARI_UA, [DISPLAY_MODE_HEADER]: 'fullscreen' }))).toBe('pwa');
    expect(clientPlatform(req({ 'user-agent': SAFARI_UA, [DISPLAY_MODE_HEADER]: 'browser' }))).toBe('web');
    expect(clientPlatform(req({ 'user-agent': SAFARI_UA }))).toBe('web');
    expect(clientPlatform(req({ 'user-agent': SAFARI_UA }), 'standalone')).toBe('pwa');
    // The header wins over the body.
    expect(clientPlatform(req({ 'user-agent': SAFARI_UA, [DISPLAY_MODE_HEADER]: 'browser' }), 'standalone')).toBe('web');
    expect(clientPlatform(req({ 'user-agent': SAFARI_UA, [DISPLAY_MODE_HEADER]: 'nonsense' }))).toBe('web');
  });

  it('unknown without a User-Agent', () => {
    expect(clientPlatform(req({}))).toBe('unknown');
    expect(clientPlatform(req({ 'user-agent': '   ' }))).toBe('unknown');
    expect(clientPlatform(null)).toBe('unknown');
  });

  it('reads a plain header record too (onRequestError, Sentry event.request.headers)', () => {
    expect(clientPlatform({ headers: { 'User-Agent': NATIVE_UA } })).toBe('ios-app');
    expect(clientPlatform({ headers: { 'user-agent': [SAFARI_UA], 'x-display-mode': 'standalone' } })).toBe('pwa');
    expect(headerValue({ a: undefined }, 'a')).toBeNull();
    expect(isInstalledDisplayMode(undefined)).toBeNull();
  });
});

describe('Sentry: tagPlatform on server events', () => {
  it('tags from the request headers, and keeps a tag already set', () => {
    const e = tagPlatform({ type: undefined, request: { headers: { 'user-agent': NATIVE_UA } } } as unknown as ErrorEvent);
    expect(e.tags?.platform).toBe('ios-app');
    const kept = tagPlatform({ type: undefined, tags: { platform: 'pwa' }, request: { headers: { 'user-agent': NATIVE_UA } } } as unknown as ErrorEvent);
    expect(kept.tags?.platform).toBe('pwa');
    const bare = tagPlatform({ type: undefined } as unknown as ErrorEvent);
    expect(bare.tags?.platform).toBeUndefined();
  });
});

// ── routes ───────────────────────────────────────────────────────────────────
const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
let seq = 0;
const makeDb = (schema: Record<string, string[]>) => createMemoryDb({
  schema,
  defaults: {
    feedback: () => ({ id: `f${++seq}`, created_at: new Date().toISOString() }),
    client_events: () => ({ id: `e${++seq}`, created_at: new Date().toISOString() }),
  },
});
const EVENT_COLS = ['id', 'athlete_id', 'kind', 'route', 'message', 'app_version', 'created_at'];
const FEEDBACK_COLS = ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'group_name', 'message', 'category', 'priority', 'image_url', 'context', 'source', 'created_at'];
let db = makeDb({ client_events: [...EVENT_COLS, 'platform'], feedback: [...FEEDBACK_COLS, 'platform'] });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

type Caller = { athleteId: string | null; email: string; isStaff: boolean; isSuperUser: boolean; role: string; roles?: string[] };
let caller: Caller | null = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (caller
    ? { denied: null, caller }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: null }),
}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => undefined }));
vi.mock('@/lib/email', async (orig) => ({ ...(await orig<object>()), notifyTechProblemReport: async () => undefined }));
let flagOn = true;
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<object>()),
  isFeatureEnabled: async () => flagOn,
  enablementRows: async () => [],
}));

const runner: Caller = { athleteId: ME, email: 'me@example.test', isStaff: false, isSuperUser: false, role: 'runner' };
const admin: Caller = { athleteId: OTHER, email: 'admin@example.test', isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'] };

beforeEach(() => {
  db = makeDb({ client_events: [...EVENT_COLS, 'platform'], feedback: [...FEEDBACK_COLS, 'platform'] });
  caller = runner;
  flagOn = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const postEvents = async (headers: Record<string, string>) => {
  const { POST } = await import('@/app/api/client-events/route');
  const res = await POST(new Request('http://x/api/client-events', {
    method: 'POST', headers: { authorization: 'Bearer t', ...headers },
    body: JSON.stringify({ events: [{ kind: 'boot', route: '/feed', appVersion: '2.41.300' }] }),
  }));
  return (await res.json()) as { stored: number; storageMissing?: boolean };
};

describe('POST /api/client-events stamps platform', () => {
  it('from the PWA reporter (standalone) → pwa', async () => {
    expect(await postEvents({ 'user-agent': SAFARI_UA, [DISPLAY_MODE_HEADER]: 'standalone' })).toEqual({ stored: 1 });
    expect(db.tables.client_events[0]).toMatchObject({ athlete_id: ME, kind: 'boot', platform: 'pwa' });
  });

  it('migration 453 unapplied: retried without platform, still stored', async () => {
    db = makeDb({ client_events: EVENT_COLS, feedback: FEEDBACK_COLS });
    expect(await postEvents({ 'user-agent': SAFARI_UA })).toEqual({ stored: 1 });
    expect(db.tables.client_events).toHaveLength(1);
    expect(db.tables.client_events[0].platform).toBeUndefined();
  });
});

const postFeedback = async (body: unknown, headers: Record<string, string>) => {
  const { POST } = await import('@/app/api/feedback/route');
  const res = await POST(new Request('http://x/api/feedback', {
    method: 'POST', headers: { authorization: 'Bearer t', ...headers }, body: JSON.stringify(body),
  }));
  return res.status;
};

describe('POST /api/feedback stamps platform', () => {
  it('the native bug report → ios-app', async () => {
    expect(await postFeedback({ message: 'לא נטען', type: 'bug' }, { 'user-agent': NATIVE_UA })).toBe(200);
    expect(db.tables.feedback[0]).toMatchObject({ category: 'bug_report', platform: 'ios-app' });
  });

  it('the PWA review screen: context.standalone → pwa; a tab → web', async () => {
    await postFeedback({ message: 'a', category: 'bug_report', context: { standalone: true } }, { 'user-agent': SAFARI_UA });
    await postFeedback({ message: 'b', category: 'bug_report', context: { standalone: false } }, { 'user-agent': SAFARI_UA });
    expect(db.tables.feedback.map((r) => r.platform)).toEqual(['pwa', 'web']);
  });

  it('migration 453 unapplied: filed without platform, context kept', async () => {
    db = makeDb({ client_events: EVENT_COLS, feedback: FEEDBACK_COLS });
    expect(await postFeedback({ message: 'c', category: 'bug_report', context: { standalone: true } }, { 'user-agent': SAFARI_UA })).toBe(200);
    expect(db.tables.feedback[0]).toMatchObject({ message: 'c', context: { standalone: true } });
    expect(db.tables.feedback[0].platform).toBeUndefined();
  });
});

// ── the aggregate ────────────────────────────────────────────────────────────
const NOW = Date.parse('2026-12-18T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

describe('summarisePlatformUsage', () => {
  const events: EventRow[] = [
    { athlete_id: ME, kind: 'boot', platform: 'pwa', created_at: ago(0.5) },
    { athlete_id: ME, kind: 'api_error', platform: 'pwa', created_at: ago(0.5) },
    { athlete_id: OTHER, kind: 'api_error', platform: 'web', created_at: ago(5) },
    { athlete_id: OTHER, kind: 'boot', platform: null, created_at: ago(20) },
    { athlete_id: TEST_RUNNER_ID, kind: 'api_error', platform: 'pwa', created_at: ago(0.1) },
    { athlete_id: ME, kind: 'boot', platform: 'pwa', created_at: ago(40) },
  ];
  const reports: ReportRow[] = [
    { athlete_id: OTHER, category: 'bug_report', platform: 'ios-app', source: null, created_at: ago(2) },
    { athlete_id: OTHER, category: 'feature_request', platform: 'ios-app', source: null, created_at: ago(2) },
    { athlete_id: null, category: 'bug_report', platform: null, source: 'detector', created_at: ago(1) },
  ];
  const out = summarisePlatformUsage(events, reports, NOW);

  it('counts per platform and window', () => {
    expect(out.pwa['1d']).toEqual({ activeAthletes: 1, serverErrors5xx: 1, bugReports: 0 });
    expect(out.web['1d']).toEqual({ activeAthletes: 0, serverErrors5xx: 0, bugReports: 0 });
    expect(out.web['7d']).toEqual({ activeAthletes: 1, serverErrors5xx: 1, bugReports: 0 });
    expect(out['ios-app']['7d']).toEqual({ activeAthletes: 1, serverErrors5xx: null, bugReports: 1 });
    expect(out.untagged['30d']).toEqual({ activeAthletes: 1, serverErrors5xx: 0, bugReports: 0 });
  });

  it('leaves out test accounts, detector findings and anything older than 30 days', () => {
    expect(out.pwa['30d'].serverErrors5xx).toBe(1);
    expect(out.untagged['1d'].bugReports).toBe(0);
    expect(out.pwa['30d'].activeAthletes).toBe(1);
  });
});

describe('GET /api/admin/platform-usage', () => {
  const get = async () => {
    const { GET } = await import('@/app/api/admin/platform-usage/route');
    const res = await GET(new Request('http://x/api/admin/platform-usage', { headers: { authorization: 'Bearer t' } }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it('401 signed out, 403 for a member, 404 with the flag off', async () => {
    caller = null;
    expect((await get()).status).toBe(401);
    caller = runner;
    expect((await get()).status).toBe(403);
    caller = admin;
    flagOn = false;
    expect((await get()).body).toMatchObject({ code: 'feature_off' });
  });

  it('an admin gets counts only: no id, name or message anywhere in the answer', async () => {
    caller = admin;
    const now = new Date().toISOString();
    db.tables.client_events.push({ id: 'e1', athlete_id: ME, kind: 'api_error', route: '/api/x', message: '500', app_version: '2.41.300', platform: 'pwa', created_at: now });
    db.tables.feedback.push({ id: 'f1', athlete_id: OTHER, athlete_name: 'Dana', athlete_email: 'd@example.test', message: 'secret text', category: 'bug_report', platform: 'ios-app', source: null, created_at: now });
    const { status, body } = await get();
    expect(status).toBe(200);
    const platforms = body.platforms as Record<string, Record<string, { activeAthletes: number; serverErrors5xx: number | null; bugReports: number }>>;
    expect(platforms.pwa['1d']).toEqual({ activeAthletes: 1, serverErrors5xx: 1, bugReports: 0 });
    expect(platforms['ios-app']['1d']).toEqual({ activeAthletes: 1, serverErrors5xx: null, bugReports: 1 });
    expect(body.platformColumn).toEqual({ clientEvents: true, feedback: true });
    const text = JSON.stringify(body);
    for (const leak of [ME, OTHER, 'Dana', 'd@example.test', 'secret text', '/api/x']) expect(text).not.toContain(leak);
  });

  it('migration 453 unapplied: still answers, everything under untagged, and says so', async () => {
    caller = admin;
    db = makeDb({ client_events: EVENT_COLS, feedback: FEEDBACK_COLS });
    db.tables.client_events.push({ id: 'e1', athlete_id: ME, kind: 'boot', route: '/', message: null, app_version: null, created_at: new Date().toISOString() });
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.platformColumn).toEqual({ clientEvents: false, feedback: false });
    const platforms = body.platforms as Record<string, Record<string, { activeAthletes: number }>>;
    expect(platforms.untagged['1d'].activeAthletes).toBe(1);
    expect((body.notes as string[]).some((n) => n.includes('453'))).toBe(true);
  });
});
