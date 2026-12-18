import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createHmac } from 'crypto';
import { postWorkoutPromptUrl } from '@/lib/post-workout';
import { promptActivityId } from '@/lib/notifications/inbox';
import { buildApnsPayload } from '@/lib/apns';
import { alertBody, isWebError, issueFromPayload, verifySentrySignature, withinWindow } from '@/lib/sentry-alert/hook';

const UUID = '4e7d7c0f-3a13-4c86-a5f8-b103f1506f81';

describe('Q-108 post_workout_prompt url', () => {
  it('carries the athlete_activities uuid as run=, keeps the Garmin id as activity=', () => {
    const url = postWorkoutPromptUrl(18234567890, UUID);
    expect(url).toBe(`/dashboard/feedback?activity=18234567890&run=${UUID}`);
    // The inbox still finds the Garmin id the PWA form keys on.
    expect(promptActivityId({ kind: 'post_workout_prompt', url })).toBe('18234567890');
  });
  it('a negative Garmin id still ships the uuid the app opens by', () => {
    expect(postWorkoutPromptUrl(-42, UUID)).toContain(`run=${UUID}`);
  });
  it('no uuid → no run param', () => {
    expect(postWorkoutPromptUrl(7, null)).toBe('/dashboard/feedback?activity=7');
  });
});

describe('Q-108 APNs payload carries nid + kind at the top level for every push', () => {
  it('kind from kind, from category, and a fallback when neither is set', () => {
    const x = { nid: 'n1', badge: 0, athleteId: 'a1' };
    expect(buildApnsPayload({ title: 'T', body: 'B', kind: 'kudos' }, x)).toMatchObject({ nid: 'n1', kind: 'kudos' });
    expect(buildApnsPayload({ title: 'T', body: 'B', category: 'workouts' }, x)).toMatchObject({ nid: 'n1', kind: 'workouts' });
    expect(buildApnsPayload({ title: 'T', body: 'B' }, x)).toMatchObject({ nid: 'n1', kind: 'general' });
  });
});

describe('Q-108 Sentry hook helpers', () => {
  const secret = 'shh';
  const sign = (b: string, s = secret) => createHmac('sha256', s).update(b).digest('hex');
  it('accepts only a matching signature, and nothing without a secret', () => {
    const b = '{"a":1}';
    expect(verifySentrySignature(b, sign(b), secret)).toBe(true);
    expect(verifySentrySignature(b + ' ', sign(b), secret)).toBe(false);
    expect(verifySentrySignature(b, sign(b, 'other'), secret)).toBe(false);
    expect(verifySentrySignature(b, null, secret)).toBe(false);
    expect(verifySentrySignature(b, 'zz', secret)).toBe(false);
    expect(verifySentrySignature(b, sign(b), undefined)).toBe(false);
  });
  it('reads only the issue id and a shape-checked short id', () => {
    expect(issueFromPayload({ data: { issue: { id: '123', shortId: 'MADREGOT-4F', title: 'secret stack' } } })).toEqual({ key: '123', shortId: 'MADREGOT-4F' });
    expect(issueFromPayload({ data: { event: { issue_id: 99, user: { email: 'x@y' } } } })).toEqual({ key: '99', shortId: null });
    expect(issueFromPayload({ data: { issue: { id: '1', shortId: 'a b <script>' } } })).toEqual({ key: '1', shortId: null });
    expect(issueFromPayload({ data: { event: { issue_id: '9', issue: { short_id: 'madregot-web-4f' } } } })).toEqual({ key: '9', shortId: 'MADREGOT-WEB-4F' });
    expect(issueFromPayload({ data: {} })).toBeNull();
    expect(issueFromPayload('nope')).toBeNull();
  });
  it('a bare number is never a short id', () => {
    for (const shortId of ['7012345678', 7012345678, '#7012345678', '70-12']) {
      expect(issueFromPayload({ data: { issue: { id: '1', shortId } } })).toEqual({ key: '1', shortId: null });
    }
  });
  it('passes only errors of the web project', () => {
    const web = { slug: 'madregot-web' };
    const issue = (i: object) => isWebError({ data: { issue: i } });
    expect(issue({ project: web, issueCategory: 'error', type: 'default' })).toBe(true);
    expect(issue({ project: web, type: 'error' })).toBe(true);
    expect(issue({ project: web, issueCategory: 'performance', type: 'error' })).toBe(false);
    expect(issue({ project: web, issueCategory: 'db_query', issueType: 'performance_n_plus_one_db_queries' })).toBe(false);
    expect(issue({ project: web, type: 'generic' })).toBe(false);
    expect(issue({ project: { slug: 'madregot-ios' }, issueCategory: 'error' })).toBe(false);
    expect(issue({ project: web })).toBe(false);
    expect(issue({ issueCategory: 'error' })).toBe(false);
    expect(isWebError(null)).toBe(false);
  });
  it('an alert-rule event names its project only in the API url', () => {
    const event = (slug: string, type: string) =>
      isWebError({ data: { event: { project: 1, type, url: `https://sentry.io/api/0/projects/madregot/${slug}/events/abc/` } } });
    expect(event('madregot-web', 'error')).toBe(true);
    expect(event('madregot-web', 'transaction')).toBe(false);
    expect(event('madregot-ios', 'error')).toBe(false);
    expect(event('madregot-web-old', 'error')).toBe(false);
  });
  it('10-minute window', () => {
    const now = Date.parse('2026-12-16T20:00:00Z');
    expect(withinWindow('2026-12-16T19:55:00Z', now)).toBe(true);
    expect(withinWindow('2026-12-16T19:49:59Z', now)).toBe(false);
    expect(withinWindow(null, now)).toBe(false);
  });
  it('the text is generic', () => {
    expect(alertBody('MADREGOT-4F', 'he').body).toBe('תקלה בשרת: MADREGOT-4F');
    expect(alertBody('MADREGOT-4F', 'en').body).toBe('Server error: MADREGOT-4F');
    expect(alertBody(null, 'he').body).toBe('תקלה בשרת');
    expect(alertBody(null, 'en').body).toBe('Server error');
  });
});

// ── the route ──
const OWNER = 'owner-1';
const settings = new Map<string, string>();
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const eq: Record<string, string> = {};
      let patch: { value: string } | null = null;
      const q = {
        select: () => q,
        eq: (c: string, v: string) => { eq[c] = v; return q; },
        maybeSingle: async () => {
          if (table === 'athletes') return { data: { id: OWNER }, error: null };
          return { data: settings.has(eq.key) ? { value: settings.get(eq.key) } : null, error: null };
        },
        insert: async (r: { key: string; value: string }) => {
          if (settings.has(r.key)) return { error: { code: '23505' } };
          settings.set(r.key, r.value);
          return { error: null };
        },
        update: (p: { value: string }) => { patch = p; return q; },
        // Awaiting the chain runs the conditional update.
        then: (resolve: (r: unknown) => void) => {
          const hit = patch !== null && settings.get(eq.key) === eq.value;
          if (hit) settings.set(eq.key, patch!.value);
          resolve({ data: hit ? [{ key: eq.key }] : [], error: null });
        },
      };
      return q;
    },
  }),
}));

// The real pushToOwner runs; only the device read and the transport are faked.
type Device = { id: string; apns_token?: string };
let devices: Device[] = [];
let refused: string[] = [];
const sends: Array<{ ids: string[]; body: string; quiet?: string }> = [];
vi.mock('@/lib/push', () => ({
  subscriptionsForAthletes: async (ids: string[]) => (ids[0] === OWNER ? devices : []),
}));
vi.mock('@/lib/notifications/send', () => ({
  sendNotification: async (_kind: string, to: { devices: Device[] }, p: { push: (l: string) => { body: string }; quietHours?: string }) => {
    const ids = to.devices.map((d) => d.id);
    sends.push({ ids, body: p.push('he').body, quiet: p.quietHours });
    return { sent: ids.filter((id) => !refused.includes(id)).length };
  },
}));

describe('Q-108 POST /api/sentry/alert-hook', () => {
  beforeEach(() => {
    settings.clear();
    sends.length = 0;
    devices = [{ id: 'pwa' }];
    refused = [];
    process.env.SENTRY_WEBHOOK_SECRET = 'shh';
  });
  const call = async (payload: unknown, sig?: string) => {
    const { POST } = await import('@/app/api/sentry/alert-hook/route');
    const b = JSON.stringify(payload);
    return POST(new Request('http://x/api/sentry/alert-hook', {
      method: 'POST', body: b,
      headers: { 'sentry-hook-signature': sig ?? createHmac('sha256', 'shh').update(b).digest('hex') },
    }));
  };
  const issue = (over: object = {}) => ({
    data: { issue: { id: '5', shortId: 'MADREGOT-1', project: { slug: 'madregot-web' }, issueCategory: 'error', ...over } },
  });
  const payload = issue();
  const expireWindow = () => settings.set('sentry_alert:5', new Date(Date.now() - 11 * 60_000).toISOString());

  it('bad signature → 401, no push', async () => {
    expect((await call(payload, 'a'.repeat(64))).status).toBe(401);
    expect(sends).toEqual([]);
  });
  it('unset secret → 401, no push', async () => {
    delete process.env.SENTRY_WEBHOOK_SECRET;
    expect((await call(payload)).status).toBe(401);
    expect(sends).toEqual([]);
  });
  it('one owner push per issue per 10 minutes', async () => {
    expect((await call(payload)).status).toBe(200);
    expect(await (await call(payload)).json()).toMatchObject({ skipped: 'rate-limited' });
    await call(issue({ id: '6', shortId: 'MADREGOT-2' }));
    expect(sends.map((p) => p.body)).toEqual(['תקלה בשרת: MADREGOT-1', 'תקלה בשרת: MADREGOT-2']);
    expect(sends.every((p) => p.quiet === 'exempt')).toBe(true);
    expireWindow();
    await call(payload);
    expect(sends).toHaveLength(3);
  });
  it('two webhooks for one issue at the same moment → one push, first time and after the window', async () => {
    await Promise.all([call(payload), call(payload)]);
    expect(sends).toHaveLength(1);
    expireWindow();
    await Promise.all([call(payload), call(payload)]);
    expect(sends).toHaveLength(2);
  });
  it('performance and iOS issues push nothing and leave no stamp', async () => {
    for (const over of [{ issueCategory: 'performance' }, { project: { slug: 'madregot-ios' } }]) {
      expect(await (await call(issue(over))).json()).toMatchObject({ skipped: 'filtered' });
    }
    expect(sends).toEqual([]);
    expect(settings.size).toBe(0);
  });
  it('no short id → the text carries no id', async () => {
    await call(issue({ shortId: undefined }));
    expect(sends.map((p) => p.body)).toEqual(['תקלה בשרת']);
  });
  it('native app and PWA → only the native devices, each once', async () => {
    devices = [{ id: 'pwa' }, { id: 'iphone', apns_token: 't1' }, { id: 'ipad', apns_token: 't2' }];
    await call(payload);
    expect(sends.map((p) => p.ids)).toEqual([['iphone', 'ipad']]);
  });
  it('no native device takes it → the web subscriptions get it', async () => {
    devices = [{ id: 'pwa' }, { id: 'iphone', apns_token: 't1' }];
    refused = ['iphone'];
    await call(payload);
    expect(sends.map((p) => p.ids)).toEqual([['iphone'], ['pwa']]);
  });
});
