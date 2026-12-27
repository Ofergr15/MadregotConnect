import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/** The workout's name on the photo card and in its notice comes from the PUBLISHED week. Drive, storage and pushes are stubbed. Synthetic data only. */
let db: ReturnType<typeof createMemoryDb>;
let down: string | null;
const h = vi.hoisted(() => ({ told: vi.fn(async (_p: { copy: (l: string) => unknown }) => ({ subscriptions: 1, delivered: 1 })) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/google-drive/writer', () => ({ driveWriter: () => null, ensureDayFolder: vi.fn() }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, folderPhotosNow: async () => [{ id: 'p1', w: 1, h: 1, at: null }], signedImageUrl: (id: string) => id }));
vi.mock('@/lib/photos/folder-meta', () => ({ setFolderMeta: async () => {} }));
vi.mock('@/lib/quality-session/album-fetch', () => ({
  pullDrivePhotos: async (_s: unknown, ids: string[]) => ({ ok: true, found: ids.length, media: ids.map((id) => ({ path: id, url: 'x', w: 1, h: 1 })) }),
  pullAlbumPhotos: async () => ({ ok: true, media: [{ path: 'p', url: 'x', w: 1, h: 1 }] }), albumPhotoUrls: async () => ({ ok: false, error: 'no-photos' }),
}));
vi.mock('@/lib/cron/lock', () => ({ withCronLock: async (_k: string, _s: number, run: () => Promise<unknown>) => ({ ran: true, value: await run() }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.told }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: h.told }));
const P = await import('@/lib/quality-session/photos-server');

const WEEK = '2026-12-13', TUESDAY = '2026-12-15';
const body = (name: string) => ({ workouts: [{ dayOfWeek: 2, name, description: '', steps: [{ order: 1, type: 'repeat', repeatCount: 6, repeatSteps: [
  { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 220, targetPaceMaxPerKm: 220 },
  { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' },
] }] }] });
let n = 0;
const week = (status: string, name: string) => db.tables.weekly_plans.push({ id: `p${++n}`, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status, parsed_workouts: { group1: body(name) }, created_at: `2026-12-12T10:00:0${n}Z` });
const sent = (name: string) => db.tables.weekly_plan_versions.push({ id: `v${++n}`, state: 'published', week_start: WEEK, athlete_id: null, version: n, body: body(name), source: null });
const publish = (notify = true) => P.publishSessionPhotos(db.client as never, { date: TUESDAY, link: 'l', media: [], byAthleteId: null, notify });
const approve = (notify: 'push' | 'app') => P.approveSessionPhotos(db.client as never, { date: TUESDAY, notify: notify as never, audience: 'all', circle: false, byAthleteId: null });
const cardName = () => db.tables.feed_items[0].payload.workoutName;
const pushed = () => JSON.stringify(h.told.mock.calls.map(([p]) => p.copy('he')));

beforeEach(() => {
  n = 0; down = null; h.told.mockClear();
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts', 'status'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source', 'version', 'body'],
      workout_deliveries: ['plan_id'], activity_plan_matches: ['weekly_plan_id', 'workout_key'],
      app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'coach_id', 'status', 'email'], workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending'], events: ['name', 'date', 'kind'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'deleted_at'],
      scheduled_notifications: ['id', 'audience_type', 'audience_id', 'title', 'body', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'kind', 'category', 'status', 'enabled', 'last_sent_at', 'send_at', 'created_at', 'created_by', 'recurrence', 'next_run_at'],
    },
    defaults: { feed_items: () => ({ id: 'card1' }) },
    fail: (q) => (q.table === down ? { code: '57014', message: 'timeout' } : null),
  });
  (db.client as unknown as { storage: unknown }).storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  db.tables.athletes.push({ id: 'm1', coach_id: COACH_ID, status: 'active' });
  db.tables.workout_attendance.push({ athlete_id: 'm1', week_start_date: WEEK, day_of_week: 2, attending: true });
  db.tables.app_settings.push({ key: P.FOLDER_LEDGER_KEY, value: JSON.stringify({ [TUESDAY]: { folderId: 'f', link: 'l', name: 'Tuesday' } }) });
  vi.spyOn(console, 'warn').mockClear().mockImplementation(() => {});
});

describe.each<[string, () => Promise<unknown>]>([
  ['published by itself', () => publish()],
  ['approved by staff, with a push', () => approve('push')],
])('%s: the card and the notice', (_what, act) => {
  it('a published week: its name', async () => {
    week('pushed', 'Hills');
    await act();
    expect(cardName()).toBe('Hills');
    expect(pushed()).toContain('Hills');
  });
  it('a draft alone: no name in either', async () => {
    week('draft', 'Secret');
    await act();
    expect(cardName()).toBeNull();
    expect(console.warn).not.toHaveBeenCalled(); // read, and not published
    expect(h.told).toHaveBeenCalledTimes(1);
    expect(pushed()).not.toContain('Secret');
  });
  it.each([['beside', () => week('pushed', 'Hills')], ['over', () => sent('Hills')]])('a draft %s a published week: the published name', async (_where, base) => {
    base();
    week('draft', 'Secret');
    await act();
    expect(cardName()).toBe('Hills');
    expect(pushed()).toContain('Hills');
    expect(pushed()).not.toContain('Secret');
  });
});

describe('the plan could not be read', () => {
  it.each(['weekly_plans', 'weekly_plan_versions'])('%s: a card that is up keeps its name, and it is logged', async (table) => {
    sent('Hills');
    week('draft', 'Secret');
    await publish();
    down = table;
    expect(await publish()).toMatchObject({ updated: true });
    expect(cardName()).toBe('Hills');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('quality-session.photos.workout'));
  });
  it('a new card has no name, and the club still hears', async () => {
    week('pushed', 'Hills');
    down = 'weekly_plans';
    await publish();
    expect(cardName()).toBeNull();
    expect(h.told).toHaveBeenCalledTimes(1);
  });
});

it('a week taken back: the next update takes the name off the card', async () => {
  week('pushed', 'Hills');
  await publish();
  db.tables.weekly_plans[0].status = 'draft';
  await publish();
  expect(cardName()).toBeNull();
});

it('the staff still see the draft in their week of folders', async () => {
  week('draft', 'Secret');
  db.tables.app_settings.length = 0; // no folder yet
  const w = await P.socialWeek(db.client as never, new Date('2026-12-14T10:00:00Z'));
  expect(w.upcoming.find((d) => d.date === TUESDAY)?.workout).toBe('Secret');
});
