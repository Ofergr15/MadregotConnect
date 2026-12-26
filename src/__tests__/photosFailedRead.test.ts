import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The photo folders' ledger and the club's circle are one app_settings row each, written back whole. A read that failed
 * counted as "empty", so the write that followed forgot every other day's folder, or every other message in the circle.
 * Drive, the photo storage and the pushes are stubbed: nothing here leaves the process. Synthetic people only.
 */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
let db: ReturnType<typeof createMemoryDb>;
let unread: string | null = null;
let planUnread = false;
const h = vi.hoisted(() => ({ made: vi.fn(async (_d: unknown, date: string) => ({ id: `f-${date}`, link: `l-${date}` })), renamed: vi.fn(async () => ({})), told: vi.fn(async () => ({ subscriptions: 1, delivered: 1 })) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-11-24' }));
vi.mock('@/lib/google-drive/writer', () => ({ driveWriter: () => ({ files: { update: h.renamed } }), ensureDayFolder: h.made }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, folderPhotosNow: async () => [{ id: 'p1', w: 1, h: 1, at: null }], signedImageUrl: (id: string) => id }));
vi.mock('@/lib/photos/folder-meta', () => ({ setFolderMeta: async () => {} }));
vi.mock('@/lib/quality-session/album-fetch', () => ({
  pullDrivePhotos: async (_s: unknown, ids: string[]) => ({ ok: true, found: ids.length, media: ids.map((id) => ({ path: id, url: 'x', w: 1, h: 1 })) }),
  pullAlbumPhotos: async () => ({ ok: false, error: 'no-photos' }), albumPhotoUrls: async () => ({ ok: false, error: 'no-photos' }),
}));
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => { if (planUnread) throw TIMEOUT; return null; } }));
vi.mock('@/lib/quality-session/access', () => ({ storyEditorIds: async () => [], qualitySessionRecipientIds: async () => [] }));
vi.mock('@/lib/cron/lock', () => ({ withCronLock: async (_k: string, _s: number, run: () => Promise<unknown>) => ({ ran: true, value: await run() }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.told }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: h.told }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: h.told }));
vi.mock('@/lib/auth/require-content-staff', () => ({ requireContentStaff: async () => ({ denied: null, email: 'a@x', athleteId: 'a1' }) }));
vi.mock('@/lib/access/publish-gate', () => ({ publishGate: async () => ({ denied: null, user: { email: 'a@x', athleteId: 'a1' } }) }));

const P = await import('@/lib/quality-session/photos-server');
const { CLUB_STORIES_KEY } = await import('@/lib/feed/club-stories');
const circle = await import('@/app/api/admin/club-stories/route');
const celebrations = await import('@/app/api/admin/celebrations/route');

const LEDGER = { '2026-11-23': { folderId: 'f23', link: 'l23', name: 'yesterday' }, '2026-11-24': { folderId: 'f24', link: 'l24' } };
const STORIES = [{ id: 's1', title: 't', text: 'x', from: '2026-11-24', until: '2026-11-26', createdAt: '2026-11-24T06:00:00Z', createdBy: 'a@x' }];
const value = (key: string) => JSON.parse(db.tables.app_settings.find((r) => r.key === key)!.value);
const req = (method: string, body?: unknown, q = '') => new Request(`http://x/api${q}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ now: new Date('2026-11-24T19:00:00Z'), toFake: ['Date'] }); // 21:00 in Israel
  unread = null; planUnread = false; for (const f of Object.values(h)) f.mockClear();
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'deleted_at'],
      athletes: ['id', 'coach_id', 'status', 'email'], events: ['name', 'date', 'kind'],
    },
    unique: { app_settings: [['key']] },
    defaults: { feed_items: () => ({ id: 'card1' }) },
    fail: (q) => (q.op === 'select' && unread && q.table === 'app_settings' && q.filters.includes(`key=eq.${unread}`) ? TIMEOUT : null),
  });
  db.tables.app_settings.push({ key: P.FOLDER_LEDGER_KEY, value: JSON.stringify(LEDGER) }, { key: CLUB_STORIES_KEY, value: JSON.stringify(STORIES) });
});

describe('the folders could not be read: nothing is written, made or renamed', () => {
  const s = () => db.client as never;
  it.each<[string, () => Promise<unknown>]>([
    ['the tick', () => P.runSessionPhotoFolders(s())],
    ['a folder made now', () => P.createFolderNow(s(), { date: '2026-11-26', name: 'n', notifyEditors: false, autoFeed: true, byAthleteId: null })],
    ['a folder for later', () => P.createFolderNow(s(), { date: '2026-11-26', name: 'n', notifyEditors: false, autoFeed: true, byAthleteId: null, createAt: '2026-11-25T20:00' })],
    ['a day changed', () => P.updateDayFolder(s(), '2026-11-24', { name: 'new' })],
    ['publish by itself', () => P.setSessionPhotosAuto(s(), '2026-11-24', true)],
    ['photos approved', () => P.approveSessionPhotos(s(), { date: '2026-11-24', notify: 'push', audience: 'all', circle: true, byAthleteId: null })],
  ])('%s', async (_what, act) => {
    const before = JSON.stringify(db.tables);
    unread = P.FOLDER_LEDGER_KEY;
    await expect(act()).rejects.toMatchObject(TIMEOUT);
    expect(JSON.stringify(db.tables)).toBe(before);
    for (const f of Object.values(h)) expect(f).not.toHaveBeenCalled();
  });

  it('the plan of tomorrow not read: the folder made just now for today is kept', async () => {
    const row = db.tables.app_settings.find((r) => r.key === P.FOLDER_LEDGER_KEY)!;
    row.value = JSON.stringify({ '2026-11-24': { folderId: '', link: '', name: 'today', manual: true, notifyEditors: false, createAt: '2026-11-24T20:00' } });
    planUnread = true;
    await P.runSessionPhotoFolders(s());
    expect(value(P.FOLDER_LEDGER_KEY)['2026-11-24'].folderId).toBe('f-2026-11-24');
    expect(value(P.FOLDER_LEDGER_KEY)['2026-11-25']).toBeUndefined();
  });

  it('read: a new day joins the others', async () => {
    await P.createFolderNow(s(), { date: '2026-11-26', name: 'n', notifyEditors: false, autoFeed: true, byAthleteId: null });
    expect(Object.keys(value(P.FOLDER_LEDGER_KEY)).sort()).toEqual(['2026-11-23', '2026-11-24', '2026-11-26']);
  });
});

describe('the circle could not be read: the messages in it stay', () => {
  const approve = () => P.approveSessionPhotos(db.client as never, { date: '2026-11-24', notify: 'quiet', audience: 'all', circle: true, byAthleteId: null });

  it('photos approved: the card is up and in the ledger, only the circle is given up', async () => {
    unread = CLUB_STORIES_KEY;
    expect(await approve()).toMatchObject({ id: 'card1', photos: 1 });
    expect(value(CLUB_STORIES_KEY)).toEqual(STORIES);
    expect(value(P.FOLDER_LEDGER_KEY)['2026-11-24'].publishedId).toBe('card1');
  });

  it('read: the photos join the circle', async () => {
    await approve();
    expect(value(CLUB_STORIES_KEY).map((s: { id: string }) => s.id)).toEqual(['photos-2026-11-24', 's1']);
  });

  it('a message published, ended or changed: an error, nothing written, nobody told', async () => {
    unread = CLUB_STORIES_KEY;
    for (const res of [
      await circle.POST(req('POST', { title: 'new', text: 'x', days: 1, push: true })),
      await circle.DELETE(req('DELETE', undefined, '?id=s1')),
      await celebrations.PATCH(req('PATCH', { id: 's1', source: 'club', end: true })),
    ]) expect(res.status).toBe(500);
    expect(value(CLUB_STORIES_KEY)).toEqual(STORIES);
    expect(h.told).not.toHaveBeenCalled();
  });
});
