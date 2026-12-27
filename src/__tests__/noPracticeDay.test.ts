import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * R124-01: the two "practice tomorrow" pushes went out by the weekday alone, so a practice that
 * was cancelled or moved was still announced to everybody. lib/practice/club-day says when it is
 * written that there is none; anything not known sends as before.
 */
const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const s = vi.hoisted(() => ({ approvals: null as unknown, asked: [] as string[], claimed: 0 }));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/day-session/who-sees', () => ({ whoOfTheseSees: async (_db: unknown, ids: string[]) => ids })); // its own test: daySessionWhoSees
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/notifications/approval-server', async (orig) => ({ ...(await orig<object>()), loadApprovals: async () => s.approvals }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), loadOverrides: async () => ({}) }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null }));
vi.mock('@/lib/notifications/staff', async (orig) => ({ ...(await orig<object>()), notifyStaff: async (o: { kind: string; tag: string }) => { s.asked.push(o.tag); return { sent: 1 }; } }));
vi.mock('@/lib/surveys', async (orig) => ({ ...(await orig<object>()), claimJoinedPolls: async () => { s.claimed++; return []; } }));

import { isNoPractice, noPracticeDates, saysNoPractice } from '@/lib/practice/club-day';

// Tuesday 2026-12-01, in the plan week of Sunday 2026-11-29.
const WEEK = '2026-11-29';
const TUE = '2026-12-01';
const w = (dayOfWeek: number, over: object = {}) => ({ dayOfWeek, name: 'אינטרוולים', steps: [{ type: 'interval', durationType: 'distance', durationValue: 1 }], ...over });
const plan = (...workouts: object[]) => ({ workouts });
const withTuesday = plan(w(1), w(2), w(4));
const noTuesday = plan(w(1), w(4));

beforeEach(() => {
  Object.assign(h, newHarnessState());
  Object.assign(s, { approvals: null, asked: [], claimed: 0 });
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('is it written that the club does not practise', () => {
  const says = (f: Partial<Parameters<typeof saysNoPractice>[1]>) => saysNoPractice(TUE, { daySessionQuality: null, plan: null, ...f });

  it('a published week decides: a required workout, or none', () => {
    expect(says({ plan: withTuesday })).toBe(false);
    expect(says({ plan: noTuesday })).toBe(true);
    expect(says({ plan: plan(w(1), w(2, { optional: true })) })).toBe(true);
    expect(says({ plan: plan(w(1), w(2, { name: 'מנוחה', steps: [] })) })).toBe(true);
    // A workout somebody wrote with no steps is a workout.
    expect(says({ plan: plan(w(1), w(2, { name: 'מבחן 5 ק״מ', steps: [] })) })).toBe(false);
  });
  it('one pack that practises is a practice', () => {
    expect(says({ plan: { group1: plan(w(1)), group2: withTuesday } })).toBe(false);
    expect(says({ plan: { group1: plan(w(1)), group2: noTuesday } })).toBe(true);
  });
  it('a required workout of the plan is a practice, whatever the one-day session says', () => {
    expect(says({ plan: withTuesday, daySessionQuality: false })).toBe(false);
    expect(says({ plan: withTuesday, daySessionQuality: true })).toBe(false);
    expect(says({ plan: { group1: plan(w(1)), group2: withTuesday }, daySessionQuality: false })).toBe(false);
  });
  it('without one, the one-day session decides, before the marks by hand', () => {
    const optional = plan(w(1), w(2, { optional: true }));
    for (const p of [noTuesday, optional, plan(), null]) {
      expect(says({ plan: p, daySessionQuality: true })).toBe(false);
      expect(says({ plan: p, daySessionQuality: false })).toBe(true);
    }
    expect(says({ plan: optional, daySessionQuality: false, special: true, picked: true })).toBe(true);
  });
  it('no published week, and a week that holds no workouts, are not known', () => {
    expect(says({})).toBe(false);
    expect(says({ plan: {} })).toBe(false);
    expect(says({ plan: plan() })).toBe(false);
  });
  it('a day marked by hand is a practice: special always, a picked day when something is planned in it', () => {
    expect(says({ plan: noTuesday, special: true })).toBe(false);
    expect(says({ plan: plan(w(1), w(2, { optional: true })), picked: true })).toBe(false);
    expect(says({ plan: noTuesday, picked: true })).toBe(true);
  });
});

describe('read from the database', () => {
  let failing: string | null = null;
  const make = (without: string[] = []) => {
    const schema: Record<string, string[]> = {
      weekly_plans: ['coach_id', 'athlete_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'],
      day_sessions: ['session_date', 'quality', 'published_at'], app_settings: ['key', 'value'],
    };
    for (const t of without) delete schema[t];
    return createMemoryDb({ schema, fail: (q) => (q.table === failing ? { code: '57014', message: 'timeout' } : null) });
  };
  const row = (parsed_workouts: unknown, over: object = {}) => ({ coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-11-28T10:00:00Z', parsed_workouts, ...over });
  beforeEach(() => { failing = null; });

  it('the newest published club week: not a draft, not a trainee\'s own', async () => {
    const db = make();
    db.tables.weekly_plans.push(row(withTuesday), row(noTuesday, { created_at: '2026-11-29T10:00:00Z' }),
      row(withTuesday, { status: 'draft', created_at: '2026-11-30T10:00:00Z' }), row(withTuesday, { athlete_id: 'a1', created_at: '2026-11-30T11:00:00Z' }));
    expect(await isNoPractice(db.client as never, TUE)).toBe(true);
  });
  it('an unpublished one-day session is not asked', async () => {
    const db = make();
    db.tables.weekly_plans.push(row(plan(w(1), w(2, { optional: true }))));
    db.tables.app_settings.push({ key: 'quality_special_days', value: JSON.stringify([TUE]) });
    db.tables.day_sessions.push({ session_date: TUE, quality: false, published_at: null });
    expect(await isNoPractice(db.client as never, TUE)).toBe(false);
    db.tables.day_sessions[0].published_at = '2026-11-30T09:00:00Z';
    expect(await isNoPractice(db.client as never, TUE)).toBe(true);
  });
  it('several weeks in one read, each by its own plan', async () => {
    const db = make();
    db.tables.weekly_plans.push(row(noTuesday), row(withTuesday, { week_start_date: '2026-12-06' }));
    expect([...(await noPracticeDates(db.client as never, [TUE, '2026-12-08', '2026-12-15']))!]).toEqual([TUE]);
    expect(db.log.filter((q) => q.table === 'weekly_plans')).toHaveLength(1);
  });
  it.each(['weekly_plans', 'day_sessions', 'app_settings'])('a failed read of %s: not known, so the push goes', async (table) => {
    const db = make();
    db.tables.weekly_plans.push(row(noTuesday));
    failing = table;
    expect(await noPracticeDates(db.client as never, [TUE])).toBeNull();
    expect(await isNoPractice(db.client as never, TUE)).toBe(false);
  });
  it('a database without one-day sessions still answers by the week', async () => {
    const db = make(['day_sessions']);
    db.tables.weekly_plans.push(row(noTuesday));
    expect(await isNoPractice(db.client as never, TUE)).toBe(true);
  });
});

describe('cron/tick', () => {
  const plans = (parsed_workouts: unknown) => [{ week_start_date: WEEK, parsed_workouts }];
  /** One tick at `at`: the practice pushes that went, and the ledger rows it wrote. */
  async function tick(at: string, fixtures: Record<string, unknown>) {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) });
    h.audience['all:'] = ['a1', 'b1-en'];
    h.calls = [];
    const writes: Array<[string, string, { url?: string; sent_count?: number }]> = [];
    (globalThis as { __db?: unknown }).__db = fakeDb(fixtures, writes);
    const body = await (await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'))).json();
    return {
      sent: (h.calls as Array<[string, unknown, { tag?: string }]>).filter((c) => c[0].startsWith('sendPush')).map((c) => c[2]?.tag).filter((t) => /^(dayBefore|eveningBefore):/.test(String(t))),
      marked: writes.filter(([t, op, v]) => t === 'scheduled_notifications' && op === 'insert' && /Before:/.test(String(v?.url))).map(([, , v]) => [v.url, v.sent_count]),
      fired: (body.fired as string[]).filter((f) => /Before:/.test(f)),
    };
  }
  const MORNING = '2026-11-30T06:00:00Z'; // Monday 08:00 in Israel
  const EVENING = '2026-11-30T16:00:00Z'; // Monday 18:00

  it.each([['the morning push', MORNING, 'dayBefore'], ['the evening one', EVENING, 'eveningBefore']])('%s: not sent and marked when there is no practice, sent when there is', async (_n, at, stage) => {
    const tag = `${stage}:${WEEK}:2`;
    const off = await tick(at, { weekly_plans: plans(noTuesday) });
    expect(off.sent).toEqual([]);
    expect(off.marked).toEqual([[`#ledger:${tag}`, 0]]);
    expect(off.fired).toEqual([`${tag} → no practice`]);
    // The poll waiting to ride in the push is left alone: it goes by itself.
    expect(s.claimed).toBe(0);
    expect((await tick(at, { weekly_plans: plans(withTuesday) })).sent).toEqual([tag]);
    // No published week: as before.
    expect((await tick(at, {})).sent).toEqual([tag]);
  }, 30_000);

  it('put back after the morning: the evening push goes', async () => {
    expect((await tick(MORNING, { weekly_plans: plans(noTuesday) })).sent).toEqual([]);
    expect((await tick(EVENING, { weekly_plans: plans(withTuesday) })).sent).toEqual([`eveningBefore:${WEEK}:2`]);
  }, 30_000);

  it.each([['the morning push', MORNING, 'dayBefore'], ['the evening one', EVENING, 'eveningBefore']])('%s and a one-day session: the plan\'s required workout first, then the mark', async (_n, at, stage) => {
    const day = (quality: boolean) => [{ session_date: TUE, quality }];
    const goes = [`${stage}:${WEEK}:2`];
    // A coach who only added details to a normal Tuesday (the switch starts at off): the push goes.
    expect((await tick(at, { weekly_plans: plans(withTuesday), day_sessions: day(false) })).sent).toEqual(goes);
    expect((await tick(at, { weekly_plans: plans(noTuesday), day_sessions: day(true) })).sent).toEqual(goes);
    expect((await tick(at, { weekly_plans: plans(noTuesday), day_sessions: day(false) })).sent).toEqual([]);
    expect((await tick(at, { day_sessions: day(false) })).sent).toEqual([]);
  }, 30_000);

  it('the approver is not asked about a push that will not go, and is once the practice is back', async () => {
    s.approvals = { mode: 'team', days: {} };
    const SUNDAY_20 = '2026-11-29T18:00:00Z';
    await tick(SUNDAY_20, { weekly_plans: plans(noTuesday) });
    expect(s.asked).toEqual([]);
    await tick('2026-11-29T20:00:00Z', { weekly_plans: plans(withTuesday) }); // 22:00, the reminder
    expect(s.asked).toEqual([`push-approval-${TUE}`]);
  }, 30_000);
});
