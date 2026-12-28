// T94b — the weekly summary push (lib/week-summary/sender.ts): per runner's range and time,
// flag-gated, dry run until app_settings week_summary_push = 'on', once per week. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const SCHEMA = {
  athletes: ['id', 'coach_id', 'group_id', 'role', 'extra_roles', 'is_academy', 'status', 'notification_prefs'],
  athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'calories', 'source'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr'],
  app_settings: ['key', 'value', 'updated_at'],
  scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'body_en', 'audience_type', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
};
let broken = '';
let brokenOp = 'select';
const newDb = () => createMemoryDb({ schema: SCHEMA, unique: { scheduled_notifications: [['id']] }, fail: (q) => (q.op === brokenOp && q.table === broken ? { message: 'TimeoutError: The operation was aborted due to timeout' } : null) });
let db = newDb();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'club' }));
let flagRows: Array<{ feature: string; scope_type: string; scope_id: string; enabled: boolean }> = [];
vi.mock('@/lib/features/server', () => ({ enablementRows: async () => flagRows }));
const sent: Array<{ athleteId: string; url: string; kind: string; body: string }> = [];
const categories: Array<string | undefined> = [];
/** Runs as the send begins. */
let hook: (onStart: () => void) => unknown = () => {};
vi.mock('@/lib/push', () => ({
  localesForAthletes: async () => new Map(),
  notifyAthlete: async (o: { athleteId: string; url: string; kind: string; category?: string; onStart: () => void; copy: (l: string) => { body: string } }) => {
    await hook(o.onStart);
    categories.push(o.category);
    sent.push({ athleteId: o.athleteId, url: o.url, kind: o.kind, body: o.copy('he').body });
    return { subscriptions: 1, delivered: 1 };
  },
}));

const { runWeekSummaryPushes, isSendDay } = await import('@/lib/week-summary/sender');
// Israel is UTC+2 in December: 2026-12-12 (Saturday) 10:05 Israel = 08:05Z.
const SAT_1005 = new Date('2026-12-12T08:05:00Z');
const SAT_0955 = new Date('2026-12-12T07:55:00Z');
const SUN_1905 = new Date('2026-12-13T17:05:00Z');

beforeEach(() => {
  broken = ''; brokenOp = 'select'; hook = () => {}; db = newDb();
  sent.length = 0;
  categories.length = 0;
  flagRows = [{ feature: 'native_week_summary', scope_type: 'athlete', scope_id: A, enabled: true },
    { feature: 'native_week_summary', scope_type: 'athlete', scope_id: B, enabled: true }];
  db.tables.athletes.push(
    { id: A, coach_id: 'club', role: 'runner', status: 'active', is_academy: false, notification_prefs: null },
    { id: B, coach_id: 'club', role: 'runner', status: 'active', is_academy: false, notification_prefs: { weekSummary: { range: 'monSun', notifyAt: '19:00' } } },
    { id: C, coach_id: 'club', role: 'runner', status: 'active', is_academy: false, notification_prefs: null },
  );
  for (const id of [A, B, C]) {
    db.tables.athlete_activities.push({ id: `r-${id}`, athlete_id: id, activity_type: 'running', start_time: '2026-12-08T07:00:00', distance: 12000, duration: 3600, calories: 700, source: 'garmin' });
  }
});

describe('runWeekSummaryPushes', () => {
  it('only Saturday and Sunday are send days', () => {
    expect([0, 1, 2, 3, 4, 5, 6].filter(isSendDay)).toEqual([0, 6]);
  });

  it('dry by default: computes who is due and sends nothing, writes no ledger', async () => {
    const r = await runWeekSummaryPushes(db.client as never, SAT_1005);
    expect(r.mode).toBe('dry');
    expect(r.outcomes).toEqual([{ athleteId: A, weekEnd: '2026-12-12', range: 'sunSat', result: 'dry', body: '12.0 ק״מ, ריצה אחת. לחיצה לעריכה ושיתוף.' }]);
    expect(sent).toEqual([]);
    expect(db.tables.scheduled_notifications).toEqual([]);
  });

  it('live: Sun–Sat runner on Saturday at 10:00, once; flag-off runner never; deep link to the editor', async () => {
    db.tables.app_settings.push({ key: 'week_summary_push', value: 'on' });
    expect((await runWeekSummaryPushes(db.client as never, SAT_0955)).due).toBe(0);
    const r = await runWeekSummaryPushes(db.client as never, SAT_1005);
    expect(r.sent).toBe(1);
    expect(categories).toEqual(['week_summary']); // S21: the member's switch governs it
    expect(sent).toEqual([{ athleteId: A, url: '/dashboard/my-week?summary=edit&weekStart=2026-12-06', kind: 'week_summary', body: '12.0 ק״מ, ריצה אחת. לחיצה לעריכה ושיתוף.' }]);
    const again = await runWeekSummaryPushes(db.client as never, new Date('2026-12-12T12:00:00Z'));
    expect(again.outcomes.map((o) => o.result)).toEqual(['already']);
    expect(sent.length).toBe(1);
  });

  it('who already got it was not read: it throws and nobody is told; the next tick tells only who was not', async () => {
    db.tables.app_settings.push({ key: 'week_summary_push', value: 'on' });
    await runWeekSummaryPushes(db.client as never, SAT_1005);
    db.tables.athletes.find((a) => a.id === C)!.status = 'active';
    flagRows.push({ feature: 'native_week_summary', scope_type: 'athlete', scope_id: C, enabled: true });
    broken = 'scheduled_notifications';
    await expect(runWeekSummaryPushes(db.client as never, SAT_1005)).rejects.toMatchObject({ message: expect.stringContaining('TimeoutError') });
    expect(sent.map((s) => s.athleteId)).toEqual([A]);
    broken = '';
    await runWeekSummaryPushes(db.client as never, SAT_1005);
    await runWeekSummaryPushes(db.client as never, SAT_1005);
    expect(sent.map((s) => s.athleteId)).toEqual([A, C]);
  });

  describe('the ledger row comes before the push', () => {
    const LATER = new Date('2026-12-12T08:10:00Z');
    const go = (at = SAT_1005) => runWeekSummaryPushes(db.client as never, at).then((r) => r.outcomes.map((o) => o.result));
    const rows = () => db.tables.scheduled_notifications;
    beforeEach(() => { db.tables.app_settings.push({ key: 'week_summary_push', value: 'on' }); vi.spyOn(console, 'error').mockImplementation(() => {}); });

    it('it is there when the push goes, and reads as before afterwards', async () => {
      let during = 0;
      hook = () => { during = rows().length; };
      expect(await go()).toEqual(['sent']);
      expect(during).toBe(1);
      expect(rows()).toEqual([expect.objectContaining({ kind: 'training_before', title_he: 'reminder', audience_type: 'all', status: 'sent', sent_count: 1, body_en: null })]);
    });
    it('cut between the push and the record: the next tick does not send it again', async () => {
      let begun = 0;
      hook = () => { begun += 1; return new Promise(() => {}); };
      void go();
      await vi.waitFor(() => expect(begun).toBe(1));
      expect(await go(LATER)).toEqual(['already']);
      expect(begun).toBe(1);
    });
    it('two ticks at once: one push, one row', async () => {
      expect((await Promise.all([go(), go()])).flat().sort()).toEqual(['already', 'sent']);
      expect(sent).toHaveLength(1);
      expect(rows()).toHaveLength(1);
    });
    it('the row could not be written: not sent, and the next tick sends once', async () => {
      broken = 'scheduled_notifications'; brokenOp = 'insert';
      expect(await go()).toEqual(['failed']);
      expect(sent).toEqual([]);
      broken = '';
      expect(await go(LATER)).toEqual(['sent']);
      expect(await go(LATER)).toEqual(['already']);
      expect(sent).toHaveLength(1);
    });
    it.each([['before anything left: given back, and the next tick sends', false, 'sent'], ['after something left: not again', true, 'already']])('the send threw %s', async (_n, left, next) => {
      hook = (onStart) => { if (left) onStart(); throw new Error('down'); };
      expect(await go()).toEqual(['failed']);
      hook = () => {};
      expect(await go(LATER)).toEqual([next]);
    });
    it('a row of before this rule, with an id of its own: still told', async () => {
      await go();
      rows()[0].id = 'another';
      expect(await go(LATER)).toEqual(['already']);
      expect(sent).toHaveLength(1);
    });
  });

  it('live: the Mon–Sun runner on Sunday at their own 19:00', async () => {
    db.tables.app_settings.push({ key: 'week_summary_push', value: 'on' });
    const r = await runWeekSummaryPushes(db.client as never, SUN_1905);
    expect(r.outcomes).toEqual([{ athleteId: B, weekEnd: '2026-12-13', range: 'monSun', result: 'sent' }]);
    // S67: the link names the summary's own week, in the runner's own range. Phones match the path and `summary` alone.
    const link = new URL(sent[0].url, 'https://x.test');
    expect([link.pathname, link.searchParams.get('summary'), link.searchParams.get('weekStart')]).toEqual(['/dashboard/my-week', 'edit', '2026-12-07']);
  });

  it('no enabled flag row → idle, nothing read', async () => {
    flagRows = [];
    expect((await runWeekSummaryPushes(db.client as never, SAT_1005)).mode).toBe('idle');
  });
});
