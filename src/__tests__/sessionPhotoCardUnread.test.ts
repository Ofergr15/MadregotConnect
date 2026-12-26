import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * R128-03: the day's photo card could not be read for a moment, and that counted as "there is none": the photos staff had
 * picked were replaced, or a second card went up and the club was told again. Synthetic data; Drive and pushes are stubbed.
 */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const DAY = '2026-11-24';
let db: ReturnType<typeof createMemoryDb>;
/** Which reads of the card fail, counted from 1. */
let failing: number[] = [];
let reads = 0;
const h = vi.hoisted(() => ({ told: vi.fn(async () => ({ subscriptions: 1, delivered: 1 })), pulled: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/google-drive/writer', () => ({ driveWriter: () => ({}), ensureDayFolder: async (_d: unknown, date: string) => ({ id: `f-${date}`, link: `l-${date}` }) }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, folderPhotosNow: async () => ['p1', 'p2', 'p3'].map((id) => ({ id, w: 1, h: 1, at: null })), signedImageUrl: (id: string) => id }));
vi.mock('@/lib/photos/folder-meta', () => ({ setFolderMeta: async () => {} }));
vi.mock('@/lib/quality-session/album-fetch', () => ({
  pullDrivePhotos: async (_s: unknown, ids: string[], o: { skip?: number }) => { h.pulled(); return { ok: true, found: ids.length, media: ids.slice(o.skip ?? 0).map((id) => ({ path: id, url: id, w: 1, h: 1 })) }; },
  pullAlbumPhotos: async () => ({ ok: false, error: 'no-photos' }), albumPhotoUrls: async () => ({ ok: false, error: 'no-photos' }),
}));
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => null }));
vi.mock('@/lib/quality-session/access', () => ({ storyEditorIds: async () => [], qualitySessionRecipientIds: async () => [], isStoryEditor: async () => true }));
vi.mock('@/lib/cron/lock', () => ({ withCronLock: async (_k: string, _s: number, run: () => Promise<unknown>) => ({ ran: true, value: await run() }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.told }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: h.told }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: h.told }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'a1', isSuperUser: true } }), authError: () => new Response(null, { status: 401 }) }));

const P = await import('@/lib/quality-session/photos-server');
const route = await import('@/app/api/quality-session/photos/route');

const PICKED = [{ path: 'picked', url: 'u', w: 1, h: 1 }];
const s = () => db.client as never;
const cards = () => db.tables.feed_items;
const card = () => cards().push({ id: 'card1', type: 'announcement', media: PICKED, payload: { kind: 'session-photos', date: DAY, link: 'https://x.test/l24' }, deleted_at: null });
const ledger = () => JSON.parse(db.tables.app_settings[0].value)[DAY];
const approve = () => P.approveSessionPhotos(s(), { date: DAY, notify: 'push', audience: 'all', circle: false, byAthleteId: null });
const req = (method: string) => new Request(`http://x/api?date=${DAY}`, { method });

beforeEach(async () => {
  const { SESSION_PHOTOS_KIND } = await import('@/lib/quality-session/photos');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ now: new Date(`${DAY}T15:00:00Z`), toFake: ['Date'] }); // 17:00 in Israel
  failing = []; reads = 0; h.told.mockClear(); h.pulled.mockClear();
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'deleted_at'],
      athletes: ['id', 'coach_id', 'status', 'email'], events: ['name', 'date', 'kind'],
    },
    unique: { app_settings: [['key']] },
    defaults: { feed_items: () => ({ deleted_at: null }) },
    fail: (q) => (q.table === 'feed_items' && q.op === 'select' && q.filters.some((f) => f.includes('payload')) && failing.includes(++reads) ? TIMEOUT : null),
  });
  db.tables.app_settings.push({ key: P.FOLDER_LEDGER_KEY, value: JSON.stringify({ [DAY]: { folderId: 'f24', link: 'https://x.test/l24', name: 'n', autoPublish: true } }) });
  const { COACH_ID } = await import('@/lib/constants');
  db.tables.athletes.push({ id: 'm1', coach_id: COACH_ID, status: 'active' });
  card(); cards()[0].payload.kind = SESSION_PHOTOS_KIND;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the card could not be read', () => {
  it.each([1, 2])('publishing again, read %i of 2 fails: refused, the picked photos stay, one card, nobody told', async (n) => {
    failing = [n];
    const before = JSON.stringify(db.tables);
    await expect(approve()).rejects.toBeInstanceOf(P.SessionCardUnreadError);
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(h.told).not.toHaveBeenCalled();
  });

  it.each([1, 2, 3])('the automatic check, read %i of 3 fails: nothing changes, and the next tick does it', async (n) => {
    failing = [n];
    expect(await P.runSessionPhotoFolders(s())).toEqual([]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0].media).toEqual(PICKED);
    expect(h.told).not.toHaveBeenCalled();
    expect(ledger().checkedAt).toBeUndefined();
    failing = [];
    vi.setSystemTime(Date.now() + 60_000);
    expect(await P.runSessionPhotoFolders(s())).toEqual([`sessionPhotosMore:${DAY}`]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0].media[0]).toEqual(PICKED[0]);
    expect(ledger().checkedAt).toBeTruthy();
  });

  it('a card made by hand with another link is left alone by the check', async () => {
    cards()[0].payload.link = 'https://x.test/by-hand'; failing = [1];
    await P.runSessionPhotoFolders(s());
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({ media: PICKED, payload: { link: 'https://x.test/by-hand' } });
    expect(h.pulled).not.toHaveBeenCalled();
  });

  it('a folder made in the same tick is still written down', async () => {
    db.tables.app_settings[0].value = JSON.stringify({ [DAY]: { folderId: 'f24', link: 'https://x.test/l24', autoPublish: true }, '2026-11-25': { folderId: '', link: '', manual: true, name: 'x', createAt: `${DAY}T10:00` } });
    failing = [1];
    await P.runSessionPhotoFolders(s());
    expect(JSON.parse(db.tables.app_settings[0].value)['2026-11-25'].folderId).toBe('f-2026-11-25');
  });

  it('the screen and "take it down" answer an error, not "there is no card"', async () => {
    failing = [1, 2];
    expect((await route.GET(req('GET')))?.status).toBe(500);
    expect((await route.DELETE(req('DELETE')))?.status).toBe(500);
    expect(cards()[0].deleted_at).toBeNull();
  });
});

it('no card, and read as such: one is made, as before', async () => {
  db.tables.feed_items.length = 0;
  expect(await approve()).toMatchObject({ photos: 3, told: 1 });
  expect(cards()).toHaveLength(1);
});
