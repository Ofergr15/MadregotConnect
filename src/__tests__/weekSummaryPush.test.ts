import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { FEATURES } from '@/lib/features/flags';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';
import {
  decideRecipient, summaryPushCopy, summaryPushWindow, WEEK_SUMMARY_PUSH_KIND,
} from '@/lib/weekly-summary/summary-push';
import { buildWeekSummary, type WeekSummary } from '@/lib/week-story/summary';

// 2026-11-29 is a Sunday in winter (IST, UTC+2): 19:00 Israel = 17:00 UTC.
// 2026-10-18 is a Sunday in summer (IDT, UTC+3, DST ends 2026-10-25): 19:00 Israel = 16:00 UTC.
// 2026-10-25 is the Sunday DST ends (01:00-ish that night already IST): 19:00 = 17:00 UTC.
// 2026-03-29 is the Sunday after DST starts (Friday 03-27): 19:00 = 16:00 UTC.

describe('summaryPushWindow — Sunday 19:00 Israel, DST-safe', () => {
  it('winter: 17:00–17:59 UTC is due, 16:59 and 18:00 are not', () => {
    expect(summaryPushWindow(new Date('2026-11-29T17:00:00Z'))).toEqual({ weekStart: '2026-11-23', weekEnd: '2026-11-29' });
    expect(summaryPushWindow(new Date('2026-11-29T17:59:00Z'))).not.toBeNull();
    expect(summaryPushWindow(new Date('2026-11-29T16:59:00Z'))).toBeNull();
    expect(summaryPushWindow(new Date('2026-11-29T18:00:00Z'))).toBeNull();
  });
  it('summer: 16:00 UTC is due, 17:00 UTC is already 20:00', () => {
    expect(summaryPushWindow(new Date('2026-10-18T16:00:00Z'))).toEqual({ weekStart: '2026-10-12', weekEnd: '2026-10-18' });
    expect(summaryPushWindow(new Date('2026-10-18T17:00:00Z'))).toBeNull();
  });
  it('the DST-change Sundays land on 19:00 local', () => {
    expect(summaryPushWindow(new Date('2026-10-25T17:10:00Z'))).toEqual({ weekStart: '2026-10-19', weekEnd: '2026-10-25' });
    expect(summaryPushWindow(new Date('2026-10-25T16:10:00Z'))).toBeNull();
    expect(summaryPushWindow(new Date('2026-03-29T16:10:00Z'))).toEqual({ weekStart: '2026-03-23', weekEnd: '2026-03-29' });
    expect(summaryPushWindow(new Date('2026-03-29T17:10:00Z'))).toBeNull();
  });
  it('19:00 on another weekday is not due', () => {
    expect(summaryPushWindow(new Date('2026-11-28T17:00:00Z'))).toBeNull();
    expect(summaryPushWindow(new Date('2026-11-30T17:00:00Z'))).toBeNull();
  });
});

const NOW = new Date('2026-11-29T17:05:00Z').getTime();
const base = { athleteId: 'a', role: 'runner', status: 'active', flagOn: true };

describe('decideRecipient — prefs respected', () => {
  it('flag off = nobody', () => {
    expect(decideRecipient({ ...base, flagOn: false }, NOW)).toEqual({ send: false, reason: 'flag_off' });
  });
  it('the push has its own switch, which follows achievements while unset; muting either skips it', () => {
    expect(KIND_CATEGORY[WEEK_SUMMARY_PUSH_KIND]).toBe('week_summary');
    expect(decideRecipient({ ...base, prefs: { week_summary: false } }, NOW)).toEqual({ send: false, reason: 'muted' });
    expect(decideRecipient({ ...base, prefs: { achievements: false, week_summary: true } }, NOW)).toEqual({ send: true, locale: 'he' });
    expect(decideRecipient({ ...base, prefs: { achievements: false } }, NOW)).toEqual({ send: false, reason: 'muted' });
    expect(decideRecipient({ ...base, prefs: { teammates: false } }, NOW)).toEqual({ send: true, locale: 'he' });
  });
  it('quiet hours that cover 19:00 skip it; the default 22–07 does not', () => {
    expect(decideRecipient({ ...base, prefs: { quietHours: { enabled: true, from: '18:00', to: '21:00' } } }, NOW))
      .toEqual({ send: false, reason: 'quiet_hours' });
    expect(decideRecipient({ ...base, prefs: { quietHours: { enabled: false, from: '18:00', to: '21:00' } } }, NOW).send).toBe(true);
    expect(decideRecipient(base, NOW).send).toBe(true);
  });
  it('language from prefs; club account and inactive never', () => {
    expect(decideRecipient({ ...base, prefs: { language: 'en' } }, NOW)).toEqual({ send: true, locale: 'en' });
    expect(decideRecipient({ ...base, role: 'admin' }, NOW)).toEqual({ send: false, reason: 'club_account' });
    expect(decideRecipient({ ...base, status: 'removed' }, NOW)).toEqual({ send: false, reason: 'not_active' });
  });
});

function summary(): WeekSummary {
  return buildWeekSummary({
    window: { weekStart: '2026-11-23', weekEnd: '2026-11-29' },
    runs: [{ day: '2026-11-24', km: 10, seconds: 3000 }, { day: '2026-11-27', km: 12.4, seconds: 3720 }],
    plan: null, records: [], packRank: null,
  })!;
}

describe('summaryPushCopy — the card\'s numbers', () => {
  it('Hebrew and English carry km, runs, pace', () => {
    const he = summaryPushCopy('he', summary());
    expect(he.body).toContain('22.4 ק״מ');
    expect(he.body).toContain('2 ריצות');
    expect(he.body).toContain('קצב 5:00');
    const en = summaryPushCopy('en', summary());
    expect(en.body).toMatch(/^22\.4 km · 2 runs · 5:00\/km/);
  });
});

describe('the flag and the schedule', () => {
  it('week_summary_push is default-off', () => {
    expect(FEATURES.week_summary_push.defaultEnabled).toBe(false);
  });
  it('nothing schedules the route and the sender imports no push sender', () => {
    if (existsSync('vercel.json')) expect(readFileSync('vercel.json', 'utf8')).not.toContain('week-summary-push');
    for (const f of ['src/lib/weekly-summary/summary-push.ts', 'src/lib/weekly-summary/summary-push-server.ts', 'src/app/api/cron/week-summary-push/route.ts']) {
      expect(readFileSync(f, 'utf8')).not.toMatch(/@\/lib\/push['"]|sendPush|notifyAthlete|persistNotifications|\.insert\(|\.update\(|\.upsert\(/);
    }
  });
});

describe('GET /api/cron/week-summary-push', () => {
  const ORIG = process.env.CRON_SECRET;
  const send = vi.fn();
  const load = vi.fn();
  let flagRows: Array<Record<string, unknown>> | null = [];
  const SUNDAY_19 = '2026-11-29T17:05:00Z';

  beforeEach(() => {
    vi.resetModules();
    send.mockReset(); load.mockReset();
    flagRows = [];
    vi.doMock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
    vi.doMock('@/lib/push', () => ({ sendPushLocalized: send, notifyAthlete: send, sendPushDetailed: send }));
    vi.doMock('@/lib/week-story/server', () => ({ loadWeekSummary: load }));
    vi.doMock('@/lib/features/server', () => ({ enablementRows: async () => flagRows }));
  });
  afterEach(() => { process.env.CRON_SECRET = ORIG; vi.doUnmock('@/lib/supabase/server'); });

  const noDb = () => vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => { throw new Error('must not touch the db'); } }));

  it('fails closed: no secret configured, no / wrong bearer, a session cookie → 401, db untouched', async () => {
    noDb();
    delete process.env.CRON_SECRET;
    let { GET } = await import('@/app/api/cron/week-summary-push/route');
    expect((await GET(new Request(`http://x/api/cron/week-summary-push?at=${SUNDAY_19}`))).status).toBe(401);
    process.env.CRON_SECRET = 's';
    vi.resetModules(); noDb();
    ({ GET } = await import('@/app/api/cron/week-summary-push/route'));
    for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: 's' }, { cookie: 'sb-access-token=x' }] as Record<string, string>[]) {
      const res = await GET(new Request(`http://x/api/cron/week-summary-push?at=${SUNDAY_19}`, { headers }));
      expect(res.status).toBe(401);
    }
  });

  it('outside Sunday 19:00 it is not due and reads nothing', async () => {
    process.env.CRON_SECRET = 's';
    noDb();
    const { GET } = await import('@/app/api/cron/week-summary-push/route');
    const res = await GET(new Request('http://x/api/cron/week-summary-push?at=2026-11-29T15:00:00Z', { headers: { authorization: 'Bearer s' } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ dryRun: true, due: false });
    const bad = await GET(new Request('http://x/api/cron/week-summary-push?at=nope', { headers: { authorization: 'Bearer s' } }));
    expect(bad.status).toBe(400);
  });

  async function withDb() {
    const { createMemoryDb } = await import('./helpers/memory-db');
    const db = createMemoryDb({
      schema: { athletes: ['id', 'coach_id', 'role', 'status', 'group_id', 'extra_roles', 'is_academy', 'notification_prefs'] },
    });
    const { COACH_ID } = await import('@/lib/constants');
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id, coach_id: COACH_ID, role: 'runner', status: 'active', group_id: 'g1', extra_roles: [], is_academy: false, notification_prefs: null, ...extra,
    });
    db.tables.athletes.push(
      row('a1'),
      row('a2', { notification_prefs: { achievements: false } }),
      row('a3', { notification_prefs: { language: 'en' } }),
      row('a4'),
      row('a5', { status: 'invited' }),
    );
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
    return db;
  }

  it('flag off (no enablement rows): due, nobody, no summary read, nothing sent', async () => {
    process.env.CRON_SECRET = 's';
    await withDb();
    const { GET } = await import('@/app/api/cron/week-summary-push/route');
    const res = await GET(new Request(`http://x/api/cron/week-summary-push?at=${SUNDAY_19}`, { headers: { authorization: 'Bearer s' } }));
    const body = await res.json();
    expect(body).toMatchObject({ dryRun: true, due: true, members: 4, wouldSend: [] });
    expect(body.skipped.flag_off).toBe(4);
    expect(load).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('flag on club-wide: muted and run-less members skipped, the rest previewed, nothing sent or written', async () => {
    process.env.CRON_SECRET = 's';
    const db = await withDb();
    flagRows = [{ feature: 'week_summary_push', scope_type: 'club', scope_id: '*', enabled: true }];
    load.mockImplementation(async (_db: unknown, id: string) => (id === 'a4' ? null : summary()));
    const { GET } = await import('@/app/api/cron/week-summary-push/route');
    const res = await GET(new Request(`http://x/api/cron/week-summary-push?at=${SUNDAY_19}`, { headers: { authorization: 'Bearer s' } }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.wouldSend.map((w: { athleteId: string; locale: string }) => [w.athleteId, w.locale])).toEqual([['a1', 'he'], ['a3', 'en']]);
    expect(body.wouldSend[0]).toMatchObject({ url: '/feed', km: 22.4, runs: 2 });
    expect(body.skipped).toMatchObject({ muted: 1, no_runs: 1, flag_off: 0 });
    expect(load.mock.calls.map((c) => c[2])).toEqual(Array(3).fill({ weekStart: '2026-11-23', weekEnd: '2026-11-29' }));
    expect(send).not.toHaveBeenCalled();
    expect(db.log.filter((l: { op: string }) => l.op !== 'select')).toEqual([]);
  });

  it('flag on for one athlete only', async () => {
    process.env.CRON_SECRET = 's';
    await withDb();
    flagRows = [{ feature: 'week_summary_push', scope_type: 'athlete', scope_id: 'a3', enabled: true }];
    load.mockResolvedValue(summary());
    const { GET } = await import('@/app/api/cron/week-summary-push/route');
    const body = await (await GET(new Request(`http://x/api/cron/week-summary-push?at=${SUNDAY_19}`, { headers: { authorization: 'Bearer s' } }))).json();
    expect(body.wouldSend.map((w: { athleteId: string }) => w.athleteId)).toEqual(['a3']);
  });
});
