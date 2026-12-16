import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createHmac } from 'crypto';
import { postWorkoutPromptUrl } from '@/lib/post-workout';
import { promptActivityId } from '@/lib/notifications/inbox';
import { buildApnsPayload } from '@/lib/apns';
import { alertBody, issueFromPayload, verifySentrySignature, withinWindow } from '@/lib/sentry-alert/hook';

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
    expect(issueFromPayload({ data: { event: { issue_id: 99, user: { email: 'x@y' } } } })).toEqual({ key: '99', shortId: '#99' });
    expect(issueFromPayload({ data: { issue: { id: '1', shortId: 'a b <script>' } } })).toEqual({ key: '1', shortId: '#1' });
    expect(issueFromPayload({ data: {} })).toBeNull();
    expect(issueFromPayload('nope')).toBeNull();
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
  });
});

// ── the route ──
const settings = new Map<string, string>();
const pushes: Array<{ where: string; body: string; quiet: string }> = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let k = '';
      const q = {
        select: () => q,
        eq: (_c: string, v: string) => { k = v; return q; },
        maybeSingle: async () => ({ data: settings.has(k) ? { value: settings.get(k) } : null, error: null }),
        upsert: async (r: { key: string; value: string }) => { settings.set(r.key, r.value); return { error: null }; },
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/patrick/watchdog', () => ({
  pushToOwner: async (_db: unknown, where: string, push: (l: string) => { body: string }, quiet: string) => {
    pushes.push({ where, body: push('he').body, quiet }); return true;
  },
}));

describe('Q-108 POST /api/sentry/alert-hook', () => {
  beforeEach(() => { settings.clear(); pushes.length = 0; process.env.SENTRY_WEBHOOK_SECRET = 'shh'; });
  const call = async (payload: unknown, sig?: string) => {
    const { POST } = await import('@/app/api/sentry/alert-hook/route');
    const b = JSON.stringify(payload);
    return POST(new Request('http://x/api/sentry/alert-hook', {
      method: 'POST', body: b,
      headers: { 'sentry-hook-signature': sig ?? createHmac('sha256', 'shh').update(b).digest('hex') },
    }));
  };
  const payload = { data: { issue: { id: '5', shortId: 'MADREGOT-1' } } };

  it('bad signature → 401, no push', async () => {
    expect((await call(payload, 'a'.repeat(64))).status).toBe(401);
    expect(pushes).toEqual([]);
  });
  it('unset secret → 401, no push', async () => {
    delete process.env.SENTRY_WEBHOOK_SECRET;
    expect((await call(payload)).status).toBe(401);
    expect(pushes).toEqual([]);
  });
  it('one owner push per issue per 10 minutes', async () => {
    expect((await call(payload)).status).toBe(200);
    expect(await (await call(payload)).json()).toMatchObject({ skipped: 'rate-limited' });
    await call({ data: { issue: { id: '6', shortId: 'MADREGOT-2' } } });
    expect(pushes.map((p) => p.body)).toEqual(['תקלה בשרת: MADREGOT-1', 'תקלה בשרת: MADREGOT-2']);
    expect(pushes.every((p) => p.where === 'sentry.alert-hook' && p.quiet === 'exempt')).toBe(true);
  });
});
