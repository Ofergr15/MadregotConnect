// A poll's push goes out exactly once, whatever the every-minute job (cron/notifications) and the tick do meanwhile. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const NOW = '2026-12-01T10:00:00.000Z';
let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ sends: [] as unknown[][], unread: 0, during: null as null | (() => Promise<unknown>), refuse: (() => false) as (q: { table: string; op: string; payload: unknown }) => boolean }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => true }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (...a: unknown[]) => {
  const during = h.during; h.during = null;
  if (during) await during();
  if (h.unread > 0) { h.unread--; throw new (await import('@/lib/notifications/people-not-read')).PeopleNotRead('the club'); }
  h.sends.push(a);
  return { sent: 1 };
} }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), resolveAudience: async () => [] }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/cron/auth', () => ({ cronAuthDenied: () => null }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, fn: unknown) => fn }));

const { claimJoinedPolls, createAndSendSurvey } = await import('@/lib/surveys');
const { changePlannedPolls, sendDuePolls } = await import('@/lib/week-setup/planned-polls-server');
const cron = async () => (await import('@/app/api/cron/notifications/route')).GET(new Request('http://x/api/cron/notifications') as never);
const create = (extra: object = {}) => createAndSendSurvey({ questionHe: 'שאלה', optionsHe: ['א', 'ב'], audienceType: 'all', ...extra });
const row = () => db.tables.scheduled_notifications[0];
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ['Date'] });
  h.sends.length = 0; h.unread = 0; h.during = null; h.refuse = () => false;
  db = createMemoryDb({
    schema: {
      surveys: ['id', 'question_he', 'question_en', 'options_he', 'options_en', 'audience_type', 'audience_id', 'created_by', 'closes_at'],
      scheduled_notifications: ['id', 'kind', 'survey_id', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'audience_type', 'audience_id', 'schedule_type', 'next_run_at', 'status', 'last_sent_at', 'sent_count', 'created_by', 'updated_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'coach_id', 'status', 'role', 'group_id', 'is_academy'],
    },
    unique: { app_settings: [['key']] },
    fail: (q) => (h.refuse(q) ? { message: 'refused' } : null),
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a poll sent now', () => {
  it('the every-minute job runs while it is being sent: it does not send it too', async () => {
    h.during = cron;
    expect((await create()).sent).toBe(1);
    await cron();
    expect(h.sends).toHaveLength(1);
    expect(row()).toMatchObject({ status: 'sent', sent_count: 1 });
  });

  it('it could not be marked as sent: still a success, it is logged, and the job does not send it again', async () => {
    h.refuse = (q) => q.table === 'scheduled_notifications' && q.op === 'update';
    expect((await create()).sent).toBe(1);
    expect(vi.mocked(console.error)).toHaveBeenCalledWith(expect.stringContaining('not marked as sent'), row().id, expect.anything());
    h.refuse = () => false;
    at('2026-12-01T10:01:00Z');
    await cron();
    expect(h.sends).toHaveLength(1);
  });

  it('who to tell could not be read: the job sends it, once', async () => {
    h.unread = 1;
    expect(await create()).toMatchObject({ sent: 0, waiting: true });
    expect(h.sends).toHaveLength(0);
    at('2026-12-01T10:01:00Z'); await cron();
    at('2026-12-01T10:02:00Z'); await cron();
    expect(h.sends).toHaveLength(1);
    expect(row().status).toBe('sent');
  });
});

describe('a poll that rides inside the day-before push', () => {
  const JOIN = '2026-12-01T12:00:00.000Z';
  it('keeps its time: the job leaves it alone, the day-before push takes it, and it is not sent after that', async () => {
    expect(await create({ joinAt: JOIN })).toMatchObject({ sent: 0, joined: true });
    expect(row().next_run_at).toBe('2026-12-01T13:00:00.000Z');
    await cron();
    at(JOIN);
    expect(await claimJoinedPolls(db.client as never, new Date(JOIN))).toEqual([{ id: row().id, question: 'שאלה' }]);
    at('2026-12-01T13:01:00Z'); await cron();
    expect(h.sends).toHaveLength(0);
  });
  it('that push never went: its own goes an hour later, once', async () => {
    await create({ joinAt: JOIN });
    at('2026-12-01T13:01:00Z'); await cron();
    at('2026-12-01T13:02:00Z'); await cron();
    expect(h.sends).toHaveLength(1);
  });
  it('a poll being sent now is not taken by it', async () => {
    h.during = async () => { expect(await claimJoinedPolls(db.client as never, new Date(NOW))).toEqual([]); };
    await create();
    expect(h.sends).toHaveLength(1);
  });
});

describe('a poll timed for later', () => {
  const poll = { id: 'p1', question: 'שאלה', options: ['א', 'ב'], closesAt: null, multi: false, anonymous: false, audienceType: 'all', audienceId: null, sendAt: '2026-12-01T10:30:00.000Z', feed: false, by: 'Coach', byId: null, email: null, createdAt: NOW };
  const tick = () => sendDuePolls(db.client as never, new Date());
  beforeEach(() => changePlannedPolls(db.client as never, () => ({ '2026-11-29': [poll] }) as never));
  it('not before its time, and then exactly once, with the job running meanwhile', async () => {
    await tick(); await cron();
    expect(h.sends).toHaveLength(0);
    at('2026-12-01T10:30:00Z');
    h.during = cron;
    expect(await tick()).toBe(1);
    at('2026-12-01T10:35:00Z');
    expect(await tick()).toBe(0);
    await cron();
    expect(h.sends).toHaveLength(1);
  });
  it('who to tell could not be read at its time: once, from the job', async () => {
    at('2026-12-01T10:30:00Z');
    h.unread = 1;
    await tick();
    at('2026-12-01T10:35:00Z');
    await cron(); await tick(); await cron();
    expect(h.sends).toHaveLength(1);
  });
});
