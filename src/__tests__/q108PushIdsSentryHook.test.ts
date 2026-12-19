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

// #309: what the owner actually reads, end to end through issueFromPayload → alertBody.
describe('Q-108 alert text never leaks payload text, and how it falls back without a short id', () => {
  const text = (payload: unknown, locale = 'en') => {
    const issue = issueFromPayload(payload);
    return issue ? alertBody(issue.shortId, locale).body : null;
  };
  const LONG = 'TypeError: '.padEnd(5000, 'x');
  const HE = 'שגיאה: לא נמצא מתאמן';

  it('a short id present is what is shown, in both locales', () => {
    const p = { data: { issue: { id: '123456789', shortId: 'MADREGOT-IOS-1E', title: 'Boom' } } };
    expect(text(p, 'en')).toBe('Server error: MADREGOT-IOS-1E');
    expect(text(p, 'he')).toBe('תקלה בשרת: MADREGOT-IOS-1E');
    expect(text(p)).not.toContain('123456789');
  });
  it('a lower-case short id is upper-cased; snake_case and alert-rule spellings are read too', () => {
    expect(text({ data: { issue: { id: '1', shortId: 'madregot-ios-1e' } } })).toBe('Server error: MADREGOT-IOS-1E');
    expect(text({ data: { issue: { id: '1', short_id: 'MADREGOT-9' } } })).toBe('Server error: MADREGOT-9');
    expect(text({ data: { event: { issue_id: 1, issue: { shortId: 'MADREGOT-A' } } } })).toBe('Server error: MADREGOT-A');
    expect(text({ data: { event: { issue_id: 1, issue_short_id: 'MADREGOT-B' } } })).toBe('Server error: MADREGOT-B');
  });
  it('a short id without any numeric id still shows the short id', () => {
    expect(issueFromPayload({ data: { issue: { shortId: 'MADREGOT-4F' } } })).toEqual({ key: 'MADREGOT-4F', shortId: 'MADREGOT-4F' });
    expect(text({ data: { issue: { shortId: 'MADREGOT-4F' } } })).toBe('Server error: MADREGOT-4F');
  });

  // Fixed (O-31, was PINNED in #309): with no usable short id the text used to fall back to a
  // bare `#<numeric id>`. Now it says in words that there is no short id; the numeric id stays
  // only as the rate-limit key / tag. title and culprit are still never read.
  const NO_ID_EN = 'Server error (no Sentry short id)';
  const NO_ID_HE = 'תקלה בשרת (אין מזהה Sentry)';
  it.each([
    ['missing', {}],
    ['empty', { shortId: '' }],
    ['blank', { shortId: '   ' }],
    ['null', { shortId: null }],
    ['not a string', { shortId: { v: 'MADREGOT-1' } }],
    ['bad shape', { shortId: 'MADREGOT 1E' }],
    ['too long', { shortId: 'M'.repeat(42) }],
  ])('short id %s → words, never a bare "#<id>"', (_label, extra) => {
    const p = { data: { issue: { id: '123456789', title: 'Boom', culprit: 'app/api/x', ...extra } } };
    expect(text(p, 'en')).toBe(NO_ID_EN);
    expect(text(p, 'he')).toBe(NO_ID_HE);
    expect(text(p, 'en')).not.toContain('123456789');
    expect(text(p, 'he')).not.toContain('123456789');
    // The numeric id is still the rate-limit key.
    expect(issueFromPayload(p)).toEqual({ key: '123456789', shortId: null });
  });
  it('a numeric event issue_id with no short id → words, not "#<id>"', () => {
    expect(text({ data: { event: { issue_id: 987654321, title: 'Boom' } } })).toBe(NO_ID_EN);
  });
  it('a numeric-looking short id is not a short id (must start with a letter)', () => {
    expect(text({ data: { issue: { id: '5', shortId: '123456789' } } })).toBe(NO_ID_EN);
    expect(text({ data: { issue: { id: '5', shortId: 123456789 } } })).toBe(NO_ID_EN);
    expect(text({ data: { issue: { id: '5', shortId: '1MADREGOT' } } })).toBe(NO_ID_EN);
  });
  it('alertBody with no short id never prints "#", "null" or "undefined"', () => {
    for (const loc of ['en', 'he']) {
      const { body } = alertBody(null, loc);
      expect(body).not.toMatch(/#|null|undefined/);
    }
  });
  it('41 characters is the longest short id accepted', () => {
    const s = 'M'.repeat(41);
    expect(text({ data: { issue: { id: '5', shortId: s } } })).toBe(`Server error: ${s}`);
  });

  it('very long and Hebrew titles / culprits never reach the text', () => {
    for (const title of [LONG, HE]) {
      const withShort = text({ data: { issue: { id: '7', shortId: 'MADREGOT-7', title, culprit: title } } }, 'he');
      const without = text({ data: { issue: { id: '7', title, culprit: title } } }, 'he');
      expect(withShort).toBe('תקלה בשרת: MADREGOT-7');
      expect(without).toBe(NO_ID_HE);
      expect(withShort).not.toContain(title.slice(0, 12));
      expect(without).not.toContain(title.slice(0, 12));
    }
  });
  it('a Hebrew short id fails the shape check and falls back', () => {
    expect(text({ data: { issue: { id: '7', shortId: 'מדרגות-1' } } })).toBe(NO_ID_EN);
  });
  it('a Hebrew or over-long numeric id with no short id → no push at all', () => {
    expect(text({ data: { issue: { id: 'מזהה', title: HE } } })).toBeNull();
    expect(text({ data: { issue: { id: '1'.repeat(41) } } })).toBeNull();
  });
  it('missing fields → no push, never "#undefined" / "#null"', () => {
    for (const p of [undefined, null, {}, { data: null }, { data: [] }, { data: { issue: null } }, { data: { issue: { title: 'Boom' } } }, { data: { issue: { id: null, shortId: null } } }, { data: { event: {} } }]) {
      expect(text(p)).toBeNull();
    }
  });
  it('any locale other than en gets the Hebrew text', () => {
    expect(alertBody('MADREGOT-1', 'fr').body).toBe('תקלה בשרת: MADREGOT-1');
    expect(alertBody('MADREGOT-1', '').title).toBe('מדרגות');
    expect(alertBody('MADREGOT-1', 'en').title).toBe('Madregot');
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
