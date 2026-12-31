import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createHmac } from 'crypto';
import { postWorkoutPromptUrl } from '@/lib/post-workout';
import { promptActivityId } from '@/lib/notifications/inbox';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { buildApnsPayload } from '@/lib/apns';
import { alertFacts, alertText } from '@/lib/sentry-alert/describe';
import { issueFromPayload, stampOf, verifySentrySignature, withinWindow } from '@/lib/sentry-alert/hook';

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
  it('one that became more urgent is sent again at once; the same or a lower urgency waits', () => {
    const now = Date.parse('2026-12-16T20:00:00Z');
    const p1 = stampOf('2026-12-16T19:59:00Z', 'P1');
    expect(withinWindow(p1, now, 'P0')).toBe(false);
    expect(withinWindow(p1, now, 'P1')).toBe(true);
    expect(withinWindow(p1, now, null)).toBe(true);
    expect(withinWindow(stampOf('2026-12-16T19:59:00Z', 'P0'), now, 'P1')).toBe(true);
    expect(withinWindow('2026-12-16T19:59:00Z', now, 'P0')).toBe(false);
  });
});

// #309: what the owner actually reads, end to end through issueFromPayload → alertText.
describe('Q-108 alert text never leaks payload text, and how it falls back without a short id', () => {
  const text = (payload: unknown, locale = 'en') => {
    const issue = issueFromPayload(payload);
    return issue ? alertText(alertFacts(payload), issue.shortId, locale).body : null;
  };
  const LONG = 'TypeError: '.padEnd(5000, 'x');
  const HE = 'שגיאה: לא נמצא מתאמן';

  it('a short id present is what is shown, in both locales', () => {
    const p = { data: { issue: { id: '123456789', shortId: 'MADREGOT-IOS-1E', title: 'Boom' } } };
    expect(text(p, 'en')).toBe('MADREGOT-IOS-1E');
    expect(text(p, 'he')).toBe('MADREGOT-IOS-1E');
    expect(text(p)).not.toContain('123456789');
  });
  it('a lower-case short id is upper-cased; snake_case and alert-rule spellings are read too', () => {
    expect(text({ data: { issue: { id: '1', shortId: 'madregot-ios-1e' } } })).toBe('MADREGOT-IOS-1E');
    expect(text({ data: { issue: { id: '1', short_id: 'MADREGOT-9' } } })).toBe('MADREGOT-9');
    expect(text({ data: { event: { issue_id: 1, issue: { shortId: 'MADREGOT-A' } } } })).toBe('MADREGOT-A');
    expect(text({ data: { event: { issue_id: 1, issue_short_id: 'MADREGOT-B' } } })).toBe('MADREGOT-B');
  });
  it('a short id without any numeric id still shows the short id', () => {
    expect(issueFromPayload({ data: { issue: { shortId: 'MADREGOT-4F' } } })).toEqual({ key: 'MADREGOT-4F', shortId: 'MADREGOT-4F' });
    expect(text({ data: { issue: { shortId: 'MADREGOT-4F' } } })).toBe('MADREGOT-4F');
  });

  // PINNED (#309): with no usable short id the text falls back to `#<numeric id>`, not to the
  // title / culprit / 'unknown'. title and culprit are never read (by design: only id + short id
  // may reach the push), so a "human" fallback would be a prod change. Flip these when fixed.
  it.each([
    ['missing', {}],
    ['empty', { shortId: '' }],
    ['blank', { shortId: '   ' }],
    ['null', { shortId: null }],
    ['not a string', { shortId: { v: 'MADREGOT-1' } }],
    ['bad shape', { shortId: 'MADREGOT 1E' }],
    ['too long', { shortId: 'M'.repeat(42) }],
  ])('PINNED: short id %s → bare "#<id>"', (_label, extra) => {
    const p = { data: { issue: { id: '123456789', title: 'Boom', culprit: 'app/api/x', ...extra } } };
    expect(text(p, 'en')).toBe('#123456789');
    expect(text(p, 'he')).toBe('#123456789');
  });
  it('PINNED: a numeric event issue_id with no short id → bare "#<id>"', () => {
    expect(text({ data: { event: { issue_id: 987654321, title: 'Boom' } } })).toBe('#987654321');
  });
  it('PINNED: a numeric-looking short id passes the shape check and is shown bare', () => {
    expect(text({ data: { issue: { id: '5', shortId: '123456789' } } })).toBe('123456789');
    expect(text({ data: { issue: { id: '5', shortId: 123456789 } } })).toBe('123456789');
  });
  it('41 characters is the longest short id accepted', () => {
    const s = 'M'.repeat(41);
    expect(text({ data: { issue: { id: '5', shortId: s } } })).toBe(`${s}`);
  });

  it('very long and Hebrew titles / culprits never reach the text', () => {
    for (const title of [LONG, HE]) {
      const withShort = text({ data: { issue: { id: '7', shortId: 'MADREGOT-7', title, culprit: title } } }, 'he');
      const without = text({ data: { issue: { id: '7', title, culprit: title } } }, 'he');
      expect(withShort).toBe('MADREGOT-7');
      expect(without).toBe('#7');
      expect(withShort).not.toContain(title.slice(0, 12));
      expect(without).not.toContain(title.slice(0, 12));
    }
  });
  it('a Hebrew short id fails the shape check and falls back', () => {
    expect(text({ data: { issue: { id: '7', shortId: 'מדרגות-1' } } })).toBe('#7');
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
    const f = alertFacts({});
    expect(alertText(f, 'MADREGOT-1', 'fr').title).toBe('תקלה חדשה');
    expect(alertText(f, 'MADREGOT-1', 'en').title).toBe('New error');
  });
});

describe('the alert says how urgent, what, where and which version', () => {
  const event = (over: object, rule = 'P1 · whatever') => ({ data: { triggered_rule: rule, event: { issue_id: '9', ...over } } });
  const he = (p: unknown) => alertText(alertFacts(p), 'MADREGOT-9', 'he');
  it.each([
    ['app sign-in', event({ message: 'sign-in failed: apple', release: 'madregot-ios@2.41.506+54' }), 'P1 · תקלה בכניסה', 'באפליקציה · גרסה 54 · MADREGOT-9'],
    ['a TestFlight build with a dot', event({ message: 'garmin connect failed: exchange garmin_429', release: 'madregot-ios@2.41.506+46.23' }), 'P1 · תקלה ב-Garmin', 'באפליקציה · גרסה 46.23 · MADREGOT-9'],
    ['server route tag', event({ tags: [['route', 'public/signup']], release: 'f1d782f5fe27b7805a5c4a35c77cfca64d0e93c3' }, 'P0 · x'), 'P0 · תקלה בהרשמה', 'בשרת · גרסה f1d782f · MADREGOT-9'],
    ['Garmin on the server is not "sign-in"', event({ transaction: 'POST /api/garmin/authenticate' }), 'P1 · תקלה ב-Garmin', 'MADREGOT-9'],
    ['the site is down', event({ title: 'Downtime detected for https://www.madregot.app/api/health' }, 'P0 · down'), 'P0 · האתר או השרת לא עונים', 'MADREGOT-9'],
    ['a cron', event({ title: 'Cron failure: cron-notifications' }), 'P1 · תקלה במשימת רקע', 'MADREGOT-9'],
  ])('%s', (_n, payload, title, body) => expect(he(payload)).toEqual({ title, body }));
  it('a rule with no level, and a release of any other shape, say nothing about them', () => {
    expect(he(event({ release: 'Dana 0500000000', message: 'Dana failed' }, 'Dana P0'))).toEqual({ title: 'תקלה חדשה', body: 'MADREGOT-9' });
    expect(he(event({ release: 'madregot-ios@1.0+Dana' })).body).toBe('MADREGOT-9');
  });
});

// ── the route ──
const settings = new Map<string, string>();
let dbDown = false;
const mails: Array<{ to: string[]; subject: string; html: string; idempotencyKey: string }> = [];
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: (typeof mails)[number]) => { mails.push(m); return { ok: true }; } }));
const pushes: Array<{ where: string; body: string; url: string; quiet: string }> = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let k = '';
      const q = {
        select: () => q,
        eq: (_c: string, v: string) => { k = v; return q; },
        maybeSingle: async () => (dbDown ? { data: null, error: { message: 'timeout' } } : { data: settings.has(k) ? { value: settings.get(k) } : null, error: null }),
        upsert: async (r: { key: string; value: string }) => { settings.set(r.key, r.value); return { error: null }; },
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/patrick/watchdog', () => ({
  pushToOwner: async (_db: unknown, where: string, push: (l: string) => { body: string; url: string }, quiet: string) => {
    pushes.push({ where, body: push('he').body, url: push('he').url, quiet }); return true;
  },
}));

describe('Q-108 POST /api/sentry/alert-hook', () => {
  beforeEach(() => { settings.clear(); pushes.length = 0; mails.length = 0; dbDown = false; process.env.SENTRY_WEBHOOK_SECRET = 'shh'; });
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
    expect(pushes.map((p) => p.body)).toEqual(['MADREGOT-1', 'MADREGOT-2']);
    expect(pushes.every((p) => p.where === 'sentry.alert-hook' && p.quiet === 'exempt')).toBe(true);
  });
  it('push and mail together, the mail to the owner alone and with nothing of the payload in it', async () => {
    const leak = { message: 'garmin connect failed for Dana dana@x.co', user: { email: 'dana@x.co' }, to: 'other@x.co', release: 'madregot-ios@2.41.506+54' };
    await call({ data: { triggered_rule: 'P1 · x', event: { issue_id: '7', ...leak } } });
    expect(pushes).toHaveLength(1);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toEqual([SUPER_USER_EMAIL]);
    expect(mails[0].subject).toBe('P1 · תקלה ב-Garmin');
    expect(mails[0].html).toContain('54');
    expect(mails[0].html).toContain('https://claude.ai/artifact/NHyFVCSDYKHuYqv73ysZDp#issue-7"');
    expect(pushes[0].url).toBe('https://claude.ai/artifact/NHyFVCSDYKHuYqv73ysZDp#issue-7');
    expect(mails[0].html).not.toMatch(/dana|other@x/i);
  });
  it('an id that is not a plain number opens the screen itself, with nothing of it in the link', async () => {
    await call({ data: { issue: { id: 'x"y?z', shortId: 'M-1' } } });
    expect(pushes[0].url).toBe('https://claude.ai/artifact/NHyFVCSDYKHuYqv73ysZDp');
  });
  it('a P0 on an issue just sent as P1 goes out at once', async () => {
    const at = (rule: string) => call({ data: { triggered_rule: rule, event: { issue_id: '7' } } });
    await at('P1 · x'); await at('P1 · x'); await at('P0 · y'); await at('P1 · x');
    expect(mails.map((m) => m.subject.slice(0, 2))).toEqual(['P1', 'P0']);
  });
  it('the database does not answer: the mail still goes, one key per 10 minutes', async () => {
    dbDown = true;
    expect(await (await call(payload)).json()).toMatchObject({ skipped: 'state-unreadable', mailed: true });
    expect(pushes).toEqual([]);
    expect(mails[0].idempotencyKey).toMatch(/^owner-alert-5-none-\d+$/);
  });
});
