// Two senders that asked the database first and took a failed read for "no": a second push for one record, and a meetup whose
// reminder was marked as sent before it was known who is going. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const told = vi.hoisted(() => [] as Array<{ athleteId: string; url: string }>);
let client: unknown;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (p: { athleteId: string; url: string }) => { told.push(p); return { delivered: 1 }; } }));
vi.mock('@/lib/prs/attach-laps', () => ({ attachLapsForPrs: async (_d: unknown, _i: string, runs: unknown[]) => runs }));
vi.mock('@/lib/prs/exclusions-store', async (orig) => ({ ...(await orig<object>()), readPrExclusions: async () => new Map() }));
vi.mock('@/lib/prs/overrides-store', async (orig) => ({ ...(await orig<object>()), readPrOverrides: async () => [] }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => false, readClubEnablementRows: async () => ({ rows: [], failed: false }) }));
const { notifyNewRecords } = await import('@/lib/prs/new-record-alert');
const { sendSoonReminders } = await import('@/lib/runs/together-cron');

const TIMEOUT = { message: 'TimeoutError: The operation was aborted due to timeout' };
let unread = '';
beforeEach(() => { told.length = 0; unread = ''; vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('a broken record', () => {
  const ME = 'a1';
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 19);
  beforeEach(() => {
    const db = createMemoryDb({
      schema: { athletes: ['id', 'created_at', 'approved'], athlete_activities: ['id', 'athlete_id', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration', 'source'] },
      fail: (q) => (q.table === unread ? TIMEOUT : null),
    });
    db.tables.athletes.push({ id: ME, created_at: '2025-01-01T00:00:00Z', approved: true });
    const run = (id: string, ago: number, duration: number) => db.tables.athlete_activities.push({ id, athlete_id: ME, activity_name: 'Run', activity_type: 'running', start_time: day(ago), distance: 5000, duration, source: 'garmin' });
    run('old', 40, 1500); run('new', 1, 1400);
    // The memory database has no `like`: this one table is what was told so far.
    const said = () => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or']) q[m] = () => q;
      q.limit = async () => (unread === 'scheduled_notifications' ? { data: null, error: TIMEOUT } : { data: told.filter((p) => p.url.includes('new=new')), error: null });
      return q;
    };
    client = { from: (t: string) => (t === 'scheduled_notifications' ? said() : db.client.from(t)) };
  });

  it('said already or not was not read: no push; the next sync says it, once', async () => {
    unread = 'scheduled_notifications';
    expect(await notifyNewRecords(ME)).toEqual([]);
    expect(told).toEqual([]);
    unread = '';
    expect(await notifyNewRecords(ME)).toHaveLength(1);
    expect(await notifyNewRecords(ME)).toEqual([]);
    expect(told.map((p) => p.athleteId)).toEqual([ME]);
  });
  it('whether they are new was not read: no push either, and the next sync says it', async () => {
    unread = 'athletes';
    expect(await notifyNewRecords(ME)).toEqual([]);
    unread = '';
    expect(await notifyNewRecords(ME)).toHaveLength(1);
    expect(told).toHaveLength(1);
  });
});

describe('a run together, an hour before', () => {
  it('who is going was not read: not marked and nobody is told, another meetup still is; the next tick tells them, once', async () => {
    let failing: string | null = 'm1';
    const db = createMemoryDb({
      schema: { run_meetups: ['id', 'date', 'status', 'soon_notified_at', 'start_time', 'host_athlete_id', 'location'], run_meetup_requests: ['id', 'meetup_id', 'athlete_id', 'status'] },
      fail: (q) => (failing && q.table === 'run_meetup_requests' && q.filters.some((f) => f.includes(failing!)) ? TIMEOUT : null),
    });
    for (const id of ['m1', 'm2']) {
      db.tables.run_meetups.push({ id, date: '2026-12-29', status: 'open', soon_notified_at: null, start_time: '07:00', host_athlete_id: `${id}-host`, location: 'x' });
      db.tables.run_meetup_requests.push({ id: `${id}-r`, meetup_id: id, athlete_id: `${id}-guest`, status: 'accepted' });
    }
    const tick = (minute: number) => sendSoonReminders(db.client as never, { date: '2026-12-29', minute });
    expect(await tick(6 * 60)).toBe(2);
    expect(told.map((p) => p.athleteId)).toEqual(['m2-host', 'm2-guest']);
    expect(db.tables.run_meetups[0].soon_notified_at).toBeNull();
    failing = null;
    expect(await tick(6 * 60 + 5)).toBe(2);
    expect(await tick(6 * 60 + 10)).toBe(0);
    expect(told.map((p) => p.athleteId).slice(2)).toEqual(['m1-host', 'm1-guest']);
  });
});
