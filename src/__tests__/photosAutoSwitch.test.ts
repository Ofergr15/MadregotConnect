import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * "לפרסם לבד" and the five-minute photo job share one app_settings row. The job read it at its start and wrote it back whole
 * at its end, so a switch turned off meanwhile came back on and the club got the push. Synthetic data; Drive, the photo
 * storage and the pushes are stubbed: nothing leaves the process.
 */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const DAY = '2026-11-24';
const BEFORE = '2026-11-23';
type Day = Record<string, unknown>;
let db: ReturnType<typeof createMemoryDb>;
/** Which reads of the days fail, counted from 1. */
let failingReads: number[] = [];
let reads = 0;
let writeFails = false;
/** What a person does while the job is fetching the photos / making a folder. */
let meanwhile: () => void | Promise<void> = () => {};
const h = vi.hoisted(() => ({ told: vi.fn(async (_p: { kind: string }) => ({ subscriptions: 1, delivered: 1 })) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/google-drive/writer', () => ({ driveWriter: () => ({ files: { update: async () => { meanwhile(); return {}; } } }), ensureDayFolder: async (_d: unknown, date: string) => { meanwhile(); return { id: `f-${date}`, link: `l-${date}` }; } }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, folderPhotosNow: async () => ['p1', 'p2'].map((id) => ({ id, w: 1, h: 1, at: null })), signedImageUrl: (id: string) => id }));
vi.mock('@/lib/photos/folder-meta', () => ({ setFolderMeta: async () => {} }));
vi.mock('@/lib/quality-session/album-fetch', () => ({
  pullDrivePhotos: async (_s: unknown, ids: string[]) => { await meanwhile(); return { ok: true, found: ids.length, media: ids.map((id) => ({ path: id, url: id, w: 1, h: 1 })) }; },
  pullAlbumPhotos: async () => ({ ok: false, error: 'no-photos' }), albumPhotoUrls: async () => ({ ok: false, error: 'no-photos' }),
}));
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => null }));
vi.mock('@/lib/quality-session/access', () => ({ storyEditorIds: async () => [], qualitySessionRecipientIds: async () => [] }));
vi.mock('@/lib/cron/lock', () => ({ withCronLock: async (_k: string, _s: number, run: () => Promise<unknown>) => ({ ran: true, value: await run() }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.told }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: h.told }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'a1', isSuperUser: true } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/access/require-content', () => ({ requireContentLevel: async () => ({ denied: null }) }));

const P = await import('@/lib/quality-session/photos-server');
const route = await import('@/app/api/quality-session/photos/status/route');
const hand = await import('@/app/api/quality-session/photos/route');

const s = () => db.client as never;
const row = () => db.tables.app_settings[0];
const days = () => JSON.parse(row().value) as Record<string, Day>;
const setDays = (d: Record<string, Day>) => { row().value = JSON.stringify(d); };
const change = (date: string, patch: Day) => { const d = days(); setDays({ ...d, [date]: { ...d[date], ...patch } }); };
const run = () => P.runSessionPhotoFolders(s());
const patch = async (date: string, auto: boolean) => {
  const r = await route.PATCH(new Request('http://x/api', { method: 'PATCH', body: JSON.stringify({ date, auto }) }));
  return { status: r.status, body: await r.json() };
};
const at = (israel: string) => vi.setSystemTime(new Date(`${israel}+02:00`));

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  at(`${DAY}T17:00:00`);
  failingReads = []; reads = 0; writeFails = false; meanwhile = () => {}; h.told.mockClear();
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'deleted_at'],
      athletes: ['id', 'coach_id', 'status', 'email'],
    },
    unique: { app_settings: [['key']] },
    defaults: { feed_items: () => ({ id: 'card1', deleted_at: null }) },
    fail: (q) => (q.table !== 'app_settings' ? null : q.op === 'select' ? (failingReads.includes(++reads) ? TIMEOUT : null) : writeFails ? TIMEOUT : null),
  });
  db.tables.app_settings.push({ key: P.FOLDER_LEDGER_KEY, value: '{}' });
  setDays({ [BEFORE]: { folderId: 'f23', link: 'l23', name: 'yesterday' }, [DAY]: { folderId: 'f24', link: 'l24', name: 'today', autoPublish: true } });
  const { COACH_ID } = await import('@/lib/constants');
  db.tables.athletes.push({ id: 'm1', coach_id: COACH_ID, status: 'active' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the job, and a person who changes the day while it runs', () => {
  it('nobody touches it: published once, the club told, as before', async () => {
    expect(await run()).toEqual([`sessionPhotos:${DAY}`]);
    expect(h.told).toHaveBeenCalledTimes(1);
    expect(days()[DAY]).toMatchObject({ autoPublish: true, publishedId: 'card1', found: 2 });
  });

  it.each<[string, Day]>([
    ['publish by itself off', { autoPublish: false }],
    ['no folder for the day', { skipped: true }],
    ['not to the feed', { autoFeed: false }],
  ])('%s: no card, nobody told, and it stays that way', async (_what, now) => {
    meanwhile = () => change(DAY, now);
    expect(await run()).toEqual([]);
    expect(db.tables.feed_items).toHaveLength(0);
    expect(h.told).not.toHaveBeenCalled();
    expect(days()[DAY]).toMatchObject({ ...now, found: 2 });
    expect(days()[DAY].checkedAt).toBeTruthy();
  });

  it('only what the job changed is written: a new name, another day, and a day dropped, all stay', async () => {
    meanwhile = () => { const d = days(); delete d[BEFORE]; setDays({ ...d, [DAY]: { ...d[DAY], name: 'new name', tags: ['a'] }, '2026-11-26': { folderId: '', link: '', name: 'later' } }); };
    await run();
    expect(days()[DAY]).toMatchObject({ name: 'new name', tags: ['a'], publishedId: 'card1' });
    expect(Object.keys(days()).sort()).toEqual([DAY, '2026-11-26']);
  });

  it('a day dropped while the job looked at it does not come back, and nothing is published', async () => {
    meanwhile = () => { const d = days(); delete d[DAY]; setDays(d); };
    expect(await run()).toEqual([]);
    expect(Object.keys(days())).toEqual([BEFORE]);
    expect(h.told).not.toHaveBeenCalled();
  });

  it('a folder made for a day that was edited meanwhile: the folder and the edit are both kept', async () => {
    setDays({ '2026-11-25': { folderId: '', link: '', manual: true, notifyEditors: false, name: 'x', createAt: `${DAY}T10:00` } });
    meanwhile = () => change('2026-11-25', { autoFeed: false });
    await run();
    expect(days()['2026-11-25']).toMatchObject({ folderId: 'f-2026-11-25', link: 'l-2026-11-25', autoFeed: false });
  });

  it('the day not readable just before publishing: nothing goes out, and the next tick does it', async () => {
    failingReads = [2];
    expect(await run()).toEqual([]);
    expect(h.told).not.toHaveBeenCalled();
    expect(days()[DAY].checkedAt).toBeUndefined();
    at(`${DAY}T17:05:00`);
    expect(await run()).toEqual([`sessionPhotos:${DAY}`]);
    expect(h.told).toHaveBeenCalledTimes(1);
  });

  it('what it did was not saved: an error, not a quiet success', async () => {
    writeFails = true;
    await expect(run()).rejects.toMatchObject(TIMEOUT);
  });
});

describe('the card, and a person who touches it', () => {
  const live = () => db.tables.feed_items.filter((r) => !r.deleted_at);
  const takeDown = async () => (await hand.DELETE(new Request(`http://x/api?date=${DAY}`, { method: 'DELETE' }))) as Response;
  const approve = () => P.approveSessionPhotos(s(), { date: DAY, notify: 'quiet', audience: 'all', circle: false, byAthleteId: null });
  const later = (min: number) => at(`${DAY}T17:${min}:00`);

  it('taken down: the job does not put it back or tell the club again; by hand it still goes up', async () => {
    await run();
    expect((await takeDown()).status).toBe(200);
    for (const min of [20, 40]) { later(min); expect(await run()).toEqual([]); }
    expect(live()).toHaveLength(0);
    expect(h.told).toHaveBeenCalledTimes(1);
    await approve();
    expect(live()).toHaveLength(1);
  });

  it('published on the quality-session screen and taken down: the same', async () => {
    const res = (await hand.POST(new Request('http://x/api', { method: 'POST', body: JSON.stringify({ date: DAY, link: 'https://drive.google.com/drive/folders/f24', notify: false }) }))) as Response;
    expect(res.status).toBe(200);
    expect(days()[DAY]).toMatchObject({ publishedId: 'card1', autoPublish: true });
    await takeDown();
    expect(await run()).toEqual([]);
    expect(live()).toHaveLength(0);
    expect(h.told).not.toHaveBeenCalled();
  });

  it('taken down while the job was adding to it: it stays down, "publish by itself" stays off, and nobody is told', async () => {
    const { SESSION_PHOTOS_KIND } = await import('@/lib/quality-session/photos');
    const link = 'https://drive.google.com/drive/folders/f24';
    change(DAY, { link });
    db.tables.feed_items.push({ id: 'c', type: 'announcement', media: [{ path: 'one' }], payload: { kind: SESSION_PHOTOS_KIND, date: DAY, link }, deleted_at: null });
    let answer = 0;
    meanwhile = async () => { answer = (await takeDown()).status; };
    expect(await run()).toEqual([]);
    expect(answer).toBe(200);
    expect(live()).toHaveLength(0);
    expect(days()[DAY]).toMatchObject({ autoPublish: false, found: 2 });
    meanwhile = () => {};
    later(20);
    // From here on it only tells the editors that there are photos, as on any day with the switch off.
    expect(await run()).toEqual([`sessionPhotosFound:${DAY}:2`]);
    expect(live()).toHaveLength(0);
    expect(db.tables.feed_items).toHaveLength(1);
    expect(h.told.mock.calls.filter(([m]) => m.kind === 'session_photos')).toEqual([]);
  });

  it('staff published their own set while the job was downloading: theirs stays, nobody is told', async () => {
    const { SESSION_PHOTOS_KIND } = await import('@/lib/quality-session/photos');
    const picked = [{ path: 'picked', url: 'u', w: 1, h: 1 }];
    meanwhile = () => { db.tables.feed_items.push({ id: 'theirs', type: 'announcement', media: picked, payload: { kind: SESSION_PHOTOS_KIND, date: DAY, link: 'l24' }, deleted_at: null }); };
    expect(await run()).toEqual([]);
    expect(live()).toHaveLength(1);
    expect(live()[0].media).toEqual(picked);
    expect(h.told).not.toHaveBeenCalled();
  });

  it('a set changed while the job was adding to it: the changed one stays', async () => {
    const { SESSION_PHOTOS_KIND } = await import('@/lib/quality-session/photos');
    const link = 'https://drive.google.com/drive/folders/f24';
    change(DAY, { link });
    db.tables.feed_items.push({ id: 'c', type: 'announcement', media: [{ path: 'one' }], payload: { kind: SESSION_PHOTOS_KIND, date: DAY, link }, deleted_at: null });
    const staff = vi.fn(() => { db.tables.feed_items[0].media = [{ path: 'other' }]; });
    meanwhile = staff;
    expect(await run()).toEqual([]);
    expect(staff).toHaveBeenCalledTimes(1);
    expect(live()[0].media).toEqual([{ path: 'other' }]);
  });
});

describe('a folder made or changed by hand, and "off" pressed while Drive answers', () => {
  const off = () => change(DAY, { autoPublish: false });
  it('a new name: saved, and it stays off', async () => {
    meanwhile = off;
    expect(await P.updateDayFolder(s(), DAY, { name: 'renamed' })).toMatchObject({ name: 'renamed', autoPublish: false });
    expect(days()[DAY]).toMatchObject({ name: 'renamed', autoPublish: false, folderId: 'f24' });
    expect(days()[BEFORE]).toMatchObject({ name: 'yesterday' });
  });
  it('a folder asked for again, or for another day: it stays off', async () => {
    meanwhile = off;
    const make = (date: string) => P.createFolderNow(s(), { date, name: 'n', notifyEditors: false, autoFeed: true, byAthleteId: null });
    expect(await make(DAY)).toMatchObject({ autoPublish: false });
    change(DAY, { autoPublish: true });
    expect(await make('2026-11-26')).toMatchObject({ folderId: 'f-2026-11-26', name: 'n' });
    expect(days()[DAY].autoPublish).toBe(false);
  });
  it('a day with nothing left in it goes, as before', async () => {
    change('2026-11-27', { folderId: '', link: '', createAt: '2026-11-26T10:00' });
    expect(await P.updateDayFolder(s(), '2026-11-27', { createAt: null })).toBeNull();
    expect(Object.keys(days()).sort()).toEqual([BEFORE, DAY]);
    expect(await P.updateDayFolder(s(), '2026-11-28', { autoFeed: true })).toBeNull();
    expect(Object.keys(days()).sort()).toEqual([BEFORE, DAY]);
  });
});

describe('staff publish the day', () => {
  const approve = () => P.approveSessionPhotos(s(), { date: DAY, notify: 'quiet', audience: 'all', circle: false, byAthleteId: null });
  it('publish by itself, turned off meanwhile, stays off', async () => {
    meanwhile = () => change(DAY, { autoPublish: false });
    await approve();
    expect(days()[DAY]).toMatchObject({ autoPublish: false, publishedId: 'card1' });
  });
  it('the card is up and only the note was not saved: still a success', async () => {
    writeFails = true;
    expect(await approve()).toMatchObject({ id: 'card1', photos: 2 });
    expect(console.error).toHaveBeenCalled();
  });
});

describe('PATCH photos/status', () => {
  it('the day of the card: on and off are saved', async () => {
    expect(await patch(DAY, false)).toEqual({ status: 200, body: { ok: true } });
    expect(days()[DAY].autoPublish).toBe(false);
    expect(await patch(DAY, true)).toEqual({ status: 200, body: { ok: true } });
    expect(days()[DAY].autoPublish).toBe(true);
  });

  it('not saved, or not read: 500, never ok', async () => {
    writeFails = true;
    expect(await patch(DAY, false)).toMatchObject({ status: 500, body: { code: 'not_saved' } });
    writeFails = false; failingReads = [reads + 1];
    expect(await patch(DAY, false)).toMatchObject({ status: 500, body: { code: 'not_saved' } });
    expect(days()[DAY].autoPublish).toBe(true);
  });

  it('a day with no folder: 404, nothing written', async () => {
    const was = row().value;
    expect(await patch('2026-11-20', false)).toMatchObject({ status: 404, body: { code: 'no_folder' } });
    expect(row().value).toBe(was);
  });

  it('yesterday: on is refused once it is over, off is taken', async () => {
    expect(await patch(BEFORE, true)).toMatchObject({ status: 409, body: { code: 'day_not_current' } });
    expect(days()[BEFORE].autoPublish).toBeUndefined();
    change(BEFORE, { autoPublish: true });
    expect((await patch(BEFORE, false)).status).toBe(200);
    expect(days()[BEFORE].autoPublish).toBe(false);
  });

  it('on is taken for exactly the day the card shows', async () => {
    setDays({ [BEFORE]: { folderId: 'f23', link: 'l23' } });
    for (const [time, status] of [['06:30', 200], ['14:59', 200], ['15:00', 409]] as const) {
      at(`${DAY}T${time}:00`);
      expect((await P.sessionPhotosStatus(s()))?.date ?? null, time).toBe(status === 200 ? BEFORE : null);
      expect((await patch(BEFORE, true)).status, time).toBe(status);
    }
  });
});
