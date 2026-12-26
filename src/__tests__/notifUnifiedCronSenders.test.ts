import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dev, fakeDb, newHarnessState, offThenOn } from './helpers/notifSenderHarness';

/**
 * notif_unified_senders (d0112), the scheduled senders: the Notification Center scanner (a due broadcast, the
 * quiet-hours re-send), the morning workout teaser, and the six cron/tick pushes (day-before, evening-before,
 * the Saturday plan nag, event tomorrow, registration closing, the weekly story). Each runs through the real
 * route at the hour it fires, flag OFF then ON: OFF = the pre-d0112 transport calls (written out here from that
 * code); ON = one sendNotification call of that kind; and ON's transport calls equal OFF's.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => h.flag }));
vi.mock('@/lib/notifications/send', async (orig) => {
  const m = await orig<typeof import('@/lib/notifications/send')>();
  return { ...m, sendNotification: vi.fn(m.sendNotification) };
});
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/day-session/who-sees', () => ({ whoOfTheseSees: async (_db: unknown, ids: string[]) => ids })); // its own test: daySessionWhoSees
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/notifications/approval-server', async (orig) => ({ ...(await orig<object>()), loadApprovals: async () => null }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), loadOverrides: async () => ({}) }));
vi.mock('@/lib/notifications/routing', async (orig) => ({ ...(await orig<object>()), recipientsForKind: async (k: string) => (k === 'program_week_missing' ? ['c1'] : null) }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null, storyGateMany: async (_: string, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/stories/instances', async (orig) => ({ ...(await orig<object>()), readInstances: async () => ({ map: new Map() }) }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
vi.mock('@/lib/notifications/quiet-deferred', async (orig) => ({ ...(await orig<object>()), deferredStillEligible: async () => ({ ok: true }) }));

import { sendNotification } from '@/lib/notifications/send';

const sn = vi.mocked(sendNotification);
const setDb = (fixtures: Record<string, unknown>) => { (globalThis as { __db?: unknown }).__db = fakeDb(fixtures); };
const get = (path = '/api/cron/tick') => new Request(`http://localhost${path}`);
type Call = [string, ...unknown[]];

beforeEach(() => {
  Object.assign(h, newHarnessState());
  sn.mockClear();
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** Run at `at` (UTC) twice; keep only the sendNotification calls of `kind`, and the transport calls. */
async function runAt(at: string, kind: string, scenario: () => Promise<unknown>, fixtures: Record<string, unknown> = {}) {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { off, on } = await offThenOn(h, async () => {
    vi.setSystemTime(new Date(at));
    setDb(fixtures);
    const before = sn.mock.calls.length;
    await scenario();
    if (!h.flag) expect(sn.mock.calls.length, 'flag off must not call sendNotification').toBe(before);
  });
  const calls = sn.mock.calls.filter((c) => c[0] === kind);
  expect(calls, `one sendNotification('${kind}')`).toHaveLength(1);
  return { off: off as Call[], on: on as Call[], call: calls[0] };
}
const pushes = (log: Call[]) => log.filter((c) => c[0] === 'sendPushLocalized' || c[0] === 'sendPushDetailed' || c[0] === 'persistNotifications');
const withTag = (log: Call[], re: RegExp) => log.filter((c) => c[0].startsWith('sendPush') && re.test(String((c[2] as { tag?: string })?.tag)));

describe('cron/notifications (the scanner)', () => {
  it('a due broadcast — OFF: resolveAudience(row) + news push, renotify on a recurring row; ON: equal', async () => {
    h.audience['all:'] = ['a1', 'b1-en'];
    const row = { id: 'n1', kind: 'custom', status: 'scheduled', schedule_type: 'recurring', recur_interval: 1, recur_unit: 'week', next_run_at: '2026-12-01T09:59:00Z', title_he: 'שלום', body_he: 'גוף', title_en: 'Hello', body_en: 'Body', url: '/feed', audience_type: 'all', audience_id: null, image_url: null, sent_count: 0 };
    const { GET } = await import('@/app/api/cron/notifications/route');
    const { off, on, call } = await runAt('2026-12-01T10:00:00Z', 'custom', () => GET(get('/api/cron/notifications')), { scheduled_notifications: [row] });
    expect(off).toEqual([
      ['resolveAudience', 'all', null],
      ['sendPushLocalized', [dev('a1'), dev('b1-en')],
        { title: 'שלום', body: 'גוף', url: '/feed', tag: 'notif-n1', renotify: true, category: 'news' },
        { title: 'Hello', body: 'Body', url: '/feed', tag: 'notif-n1', renotify: true, category: 'news' }],
    ]);
    expect(call?.slice(0, 2)).toEqual(['custom', { audience: 'all', id: null }]);
    expect(on).toEqual(off);
  });

  it('the quiet-hours re-send — OFF: sendPushDetailed with deferred: true; ON: quietHours exempt, transport single, equal', async () => {
    const row = { id: 'q1', kind: 'quiet_deferred', status: 'scheduled', schedule_type: 'once_at', next_run_at: '2026-12-01T05:00:00Z', title_he: 'כאב', body_he: 'דיווח', url: '/dashboard/pain', audience_type: 'athlete', audience_id: 'c1', sent_count: 0 };
    const { GET } = await import('@/app/api/cron/notifications/route');
    const { off, on, call } = await runAt('2026-12-01T05:01:00Z', 'quiet_deferred', () => GET(get('/api/cron/notifications')), { scheduled_notifications: [row] });
    expect(off).toEqual([
      ['subscriptionsForAthletes', ['c1']],
      ['sendPushDetailed', [dev('c1')], { title: 'כאב', body: 'דיווח', url: '/dashboard/pain', category: 'management', kind: 'quiet_deferred', deferred: true }],
    ]);
    expect(call).toEqual(['quiet_deferred', { devices: [dev('c1')] }, expect.objectContaining({ transport: 'single', quietHours: 'exempt' })]);
    expect(on).toEqual(off);
  });
});

describe('cron/workout-watch', () => {
  it("OFF: the runner's devices, workouts category, workout-detected-<id>; ON: equal", async () => {
    const acts = [{ id: 'run-77', garmin_activity_id: 77, athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-01T07:10:00', activity_name: null, distance: 8000 }];
    const { GET } = await import('@/app/api/cron/workout-watch/route');
    // Tuesday (a team day) 09:00 Israel.
    const { off, on, call } = await runAt('2026-12-01T07:00:00Z', 'workout_detected', () => GET(get('/api/cron/workout-watch')), { athlete_activities: acts, feed_items: [{ id: 'item-77' }] });
    expect(off[0]).toEqual(['subscriptionsForAthletes', ['a1']]);
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1')], expect.objectContaining({ url: '/feed?activity=run-77', tag: 'workout-detected-77', category: 'workouts' }), expect.any(Object)]);
    expect(call?.slice(0, 2)).toEqual(['workout_detected', { devices: [dev('a1')] }]);
    expect(on).toEqual(off);
  });
});

describe('cron/workout-watch, a run its link cannot open', () => {
  const run = { id: 'run-77', garmin_activity_id: 77, athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-01T07:10:00', activity_name: null, distance: 8000 };
  const item = [{ id: 'item-77' }];
  it.each<[string, Record<string, unknown>]>([
    ['out of the feed', { athlete_activities: [run], feed_items: [] }],
    ['no distance', { athlete_activities: [{ ...run, distance: null }], feed_items: item }],
    ['a failed read', { athlete_activities: [run], feed_items: () => { throw new Error('down'); } }],
  ])('is still sent, with the old link: %s', async (_name, fixtures) => {
    const { GET } = await import('@/app/api/cron/workout-watch/route');
    const { off, on } = await runAt('2026-12-01T07:00:00Z', 'workout_detected', () => GET(get('/api/cron/workout-watch')), fixtures);
    expect(off[1]).toEqual(['sendPushLocalized', [dev('a1')], ...['he', 'en'].map(() => expect.objectContaining({ url: '/dashboard/feedback?activity=77&run=run-77' }))]);
    expect(on).toEqual(off);
  });
});

describe('cron/tick', () => {
  const tick = async () => (await import('@/app/api/cron/tick/route')).GET(get());

  it('Stage 1 (day before, to all) — OFF: RSVP push + an inbox row per person with the real counts; ON: equal', async () => {
    h.audience['all:'] = ['a1', 'b1-en'];
    // Monday 08:00 Israel: the day before Tuesday's team day.
    const { off, on, call } = await runAt('2026-11-30T06:00:00Z', 'training_before', tick);
    const push = withTag(off, /^dayBefore:/);
    expect(push).toHaveLength(1);
    expect(push[0][1]).toEqual([dev('a1'), dev('b1-en')]);
    expect(push[0][2]).toMatchObject({ url: '/dashboard?rsvp=2026-11-29:2', tag: 'dayBefore:2026-11-29:2', category: 'workouts', rsvp: { weekStart: '2026-11-29', day: 2 } });
    expect((push[0][2] as { actions: unknown[] }).actions).toHaveLength(2);
    const persist = off[off.indexOf(push[0]) + 1];
    expect(persist[0]).toBe('persistNotifications');
    expect((persist[1] as Array<{ athleteId: string; kind: string }>).map((r) => [r.athleteId, r.kind])).toEqual([['a1', 'training_before'], ['b1-en', 'training_before']]);
    expect(persist[2]).toEqual({ a1: 1, 'b1-en': 1 });
    expect(call).toEqual(['training_before', { devices: [dev('a1'), dev('b1-en')] }, expect.objectContaining({ inbox: { rows: expect.any(Function) } })]);
    expect(pushes(on)).toEqual(pushes(off));
    expect(on).toEqual(off);
  }, 30_000);

  it('Stage 1, four devices: four pushes, one inbox row', async () => {
    h.audience['all:'] = ['a1', 'b1-en'];
    h.deviceCount = { a1: 4 };
    const { off, on } = await runAt('2026-11-30T06:00:00Z', 'training_before', tick);
    for (const log of [off, on]) {
      const push = withTag(log, /^dayBefore:/);
      expect(push).toHaveLength(1);
      expect((push[0][1] as Array<{ id: string }>).map((d) => d.id)).toEqual(['sub-a1-1', 'sub-a1-2', 'sub-a1-3', 'sub-a1-4', 'sub-b1-en-1']);
      const persist = log[log.indexOf(push[0]) + 1];
      expect((persist[1] as Array<{ athleteId: string }>).map((r) => r.athleteId)).toEqual(['a1', 'b1-en']);
      expect(persist[2]).toEqual({ a1: 4, 'b1-en': 1 });
    }
  }, 30_000);

  it('Stage 2 (evening before, non-responders) — OFF: inbox rows for every non-responder, devices or not; ON: equal', async () => {
    h.audience['all:'] = ['a1', 'n1'];
    h.noDevice = new Set(['n1']);
    // Monday 18:00 Israel.
    const { off, on, call } = await runAt('2026-11-30T16:00:00Z', 'training_before', tick);
    const push = withTag(off, /^eveningBefore:/);
    expect(push).toHaveLength(1);
    expect(push[0][1]).toEqual([dev('a1')]);
    const persist = off[off.indexOf(push[0]) + 1];
    expect((persist[1] as Array<{ athleteId: string }>).map((r) => r.athleteId)).toEqual(['a1', 'n1']);
    expect(persist[2]).toEqual({ a1: 1 });
    expect(call?.slice(0, 2)).toEqual(['training_before', { devices: [dev('a1')] }]);
    expect(on).toEqual(off);
  }, 30_000);

  it("Saturday 20:00 plan nag — OFF: the routed coaches' devices, program category; ON: equal", async () => {
    const { off, on, call } = await runAt('2026-12-05T18:00:00Z', 'program_week_missing', tick);
    const push = withTag(off, /^rollover:/);
    expect(push).toHaveLength(1);
    expect(push[0][1]).toEqual([dev('c1')]);
    expect(push[0][2]).toMatchObject({ url: '/dashboard/week?week=2026-12-06', tag: 'rollover:2026-12-06', category: 'program', kind: 'program_week_missing' });
    expect(call?.slice(0, 2)).toEqual(['program_week_missing', { devices: [dev('c1')] }]);
    expect(on).toEqual(off);
  }, 30_000);

  const events = (filters: unknown[][]) => {
    if (filters.some((f) => f[0] === 'neq')) return []; // hiddenEventIds: nothing hidden
    if (filters.some((f) => f[1] === 'date')) return [{ id: 'ev1', name: 'מרוץ', kind: 'race', location: 'TLV', start_time: '18:30:00' }];
    if (filters.some((f) => f[1] === 'registration_deadline')) return [{ id: 'ev2', name: 'מחנה' }];
    return [];
  };

  it('09:00 event tomorrow — OFF: the registered runners, events category; ON: equal', async () => {
    const { off, on, call } = await runAt('2026-12-01T07:00:00Z', 'event_tomorrow', tick, { events, event_registrations: [{ event_id: 'ev1', athlete_id: 'r1' }] });
    const push = withTag(off, /^eventReminder:/);
    expect(push).toHaveLength(1);
    expect(push[0][1]).toEqual([dev('r1')]);
    expect(push[0][2]).toMatchObject({ url: '/dashboard/calendar/ev1', tag: 'eventReminder:ev1:2026-12-02', category: 'events' });
    expect(call?.slice(0, 2)).toEqual(['event_tomorrow', { devices: [dev('r1')] }]);
    expect(on).toEqual(off);
  }, 30_000);

  it('09:00 registration closing — OFF: everyone NOT registered, events category; ON: equal', async () => {
    h.audience['all:'] = ['r1', 'u1'];
    const { off, on, call } = await runAt('2026-12-01T07:00:00Z', 'event_registration_closing', tick, { events, event_registrations: [{ event_id: 'ev2', athlete_id: 'r1' }] });
    const push = withTag(off, /^regDeadline:/);
    expect(push).toHaveLength(1);
    expect(push[0][1]).toEqual([dev('u1')]);
    expect(push[0][2]).toMatchObject({ url: '/dashboard/calendar/ev2', tag: 'regDeadline:ev2:2026-12-02', category: 'events' });
    expect(call?.slice(0, 2)).toEqual(['event_registration_closing', { devices: [dev('u1')] }]);
    expect(on).toEqual(off);
  }, 30_000);

  it("Saturday's weekly story — OFF: one week-summary push per runner who ran; ON: equal", async () => {
    const acts = [
      { id: 'x1', athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-03T06:00:00', distance: 10000, duration: 3000 },
      { id: 'x2', athlete_id: 'a1', activity_type: 'running', start_time: '2026-12-05T06:00:00', distance: 12000, duration: 3700 },
    ];
    // Saturday 14:00 Israel.
    const { off, on, call } = await runAt('2026-12-05T12:00:00Z', 'weekly_report', tick, { athletes: [{ id: 'a1' }], athlete_activities: acts });
    const push = withTag(off, /^report7:/);
    expect(push).toHaveLength(1);
    expect(push[0][1]).toEqual([dev('a1')]);
    expect(push[0][2]).toMatchObject({ url: '/feed?weekStory=1', tag: 'report7:2026-12-05', category: 'week_summary', kind: 'achievements' });
    // S21: its own switch, and the phone still reads the kind it always got.
    expect(call?.slice(0, 2)).toEqual(['weekly_report', { devices: [dev('a1')] }]);
    expect(on).toEqual(off);
  }, 30_000);
});
