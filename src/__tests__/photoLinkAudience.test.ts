import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Row 157 (25.12): a pasted photographer's link tells only who marked "coming", once a day, also when the card was taken
 * down and published again. Synthetic data; pushes are stubbed.
 */
const h = vi.hoisted(() => ({ told: vi.fn(async (_p: { athleteId: string }) => ({ subscriptions: 1, delivered: 1 as number | null })) }));
let db: ReturnType<typeof createMemoryDb>;
let down: string | null = null;
let stuck: string | null = null; // read, but not written
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/google-drive/writer', () => ({ driveWriter: () => null, ensureDayFolder: vi.fn() }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, folderPhotosNow: async () => [{ id: 'p1', w: 1, h: 1, at: null }], signedImageUrl: (id: string) => id }));
vi.mock('@/lib/quality-session/album-fetch', () => ({
  pullDrivePhotos: async () => ({ ok: true, found: 1, media: [{ path: 'p1', url: 'u', w: 1, h: 1 }] }), pullAlbumPhotos: vi.fn(), albumPhotoUrls: vi.fn(),
}));
vi.mock('@/lib/quality-session/server', () => ({ loadQualityWorkout: async () => null }));
vi.mock('@/lib/quality-session/access', () => ({ qualitySessionRecipientIds: async () => [], isStoryEditor: async () => true }));
vi.mock('@/lib/cron/lock', () => ({ withCronLock: async (_k: string, _s: number, run: () => Promise<unknown>) => ({ ran: true, value: await run() }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.told }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: h.told }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'editor', isSuperUser: true } }), authError: () => new Response(null, { status: 401 }) }));
const P = await import('@/lib/quality-session/photos-server');
const route = await import('@/app/api/quality-session/photos/route');

const DAY = '2026-12-22'; // a Tuesday
const WEEK = '2026-12-20';
const url = `http://x/api/quality-session/photos?date=${DAY}`;
const post = async (notify?: boolean, media: Array<{ path: string }> = [], link = 'https://x.test/album') => {
  const res = (await route.POST(new Request(url, { method: 'POST', body: JSON.stringify({ date: DAY, link, notify, media }) }))) as Response;
  return { status: res.status, body: await res.json() };
};
const read = async () => ((await route.GET(new Request(url))) as Response).json();
const remove = async () => (await route.DELETE(new Request(url, { method: 'DELETE' }))) as Response;
const told = () => h.told.mock.calls.map(([p]) => p.athleteId).sort();
const live = () => db.tables.feed_items.filter((r) => !r.deleted_at);
const folder = (over = {}) => db.tables.app_settings.push({ key: P.FOLDER_LEDGER_KEY, value: JSON.stringify({ [DAY]: { folderId: 'f', link: 'https://x.test/d/f', name: 'n', ...over } }) });
const ledger = () => JSON.parse(db.tables.app_settings[0].value)[DAY];
const mark = (athlete_id: string, over = {}) => db.tables.workout_attendance.push({ athlete_id, week_start_date: WEEK, day_of_week: 2, attending: true, ...over });

beforeEach(() => {
  // The folders' note keeps two weeks back from now, so the test's day stays inside them.
  vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00Z'), toFake: ['Date'] });
  down = null; stuck = null; h.told.mockClear(); let n = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      app_settings: ['key', 'value', 'updated_at'], athletes: ['id', 'coach_id', 'status'],
      workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending'],
      feed_items: ['id', 'type', 'author_athlete_id', 'body', 'media', 'payload', 'occurred_at', 'deleted_at'],
    },
    unique: { app_settings: [['key']] },
    defaults: { feed_items: () => ({ id: `card${++n}`, deleted_at: null }) },
    fail: (q) => (q.table === down || (q.table === stuck && q.op !== 'select') ? { code: '57014', message: 'timeout' } : null),
  });
  (db.client as unknown as { storage: unknown }).storage = { from: () => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: p } }) }) };
  for (const id of ['editor', 'coming', 'silent', 'said-no', 'other-day', 'other-week']) db.tables.athletes.push({ id, coach_id: COACH_ID, status: 'active' });
  db.tables.athletes.push({ id: 'left', coach_id: COACH_ID, status: 'inactive' });
  mark('editor'); mark('coming'); mark('left');
  mark('said-no', { attending: false }); mark('other-day', { day_of_week: 3 }); mark('other-week', { week_start_date: '2026-12-13' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('who is told', () => {
  it('only an active member who marked "coming" to that day, and not who published', async () => {
    expect((await post()).body).toMatchObject({ told: 1 });
    expect(told()).toEqual(['coming']);
  });
  it('notify: false tells nobody', async () => {
    expect((await post(false)).body).toMatchObject({ told: 0 });
    expect(told()).toEqual([]);
  });
  it.each(['workout_attendance', 'athletes'])('%s not read: refused before a card goes up, so the next try still tells', async (table) => {
    down = table;
    expect((await post()).status).toBe(500);
    expect(live()).toHaveLength(0);
    down = null;
    await post();
    expect(told()).toEqual(['coming']);
  });
  it('counts only a message a phone took', async () => {
    for (const id of ['refused', 'unknown', 'broken']) { db.tables.athletes.push({ id, coach_id: COACH_ID, status: 'active' }); mark(id); }
    h.told.mockImplementation(async ({ athleteId }) => {
      if (athleteId === 'broken') throw new Error('no network');
      return { subscriptions: 1, delivered: athleteId === 'refused' ? 0 : athleteId === 'unknown' ? null : 1 };
    });
    expect((await post()).body).toMatchObject({ told: 1 });
    expect(told()).toHaveLength(4);
    h.told.mockImplementation(async () => ({ subscriptions: 1, delivered: 1 }));
  });
  it('past a thousand rows nobody is left out', async () => {
    for (let i = 0; i < 1005; i++) { const id = `m${i}`; db.tables.athletes.push({ id, coach_id: COACH_ID, status: 'active' }); mark(id); }
    expect(await P.comingMembers(db.client as never, DAY)).toHaveLength(1007);
  });
  it('the morning automation and staff who chose everybody still reach the club', async () => {
    await P.publishSessionPhotos(db.client as never, { date: DAY, link: 'l', media: [], byAthleteId: null, notify: true, audience: 'club' });
    expect(told()).toHaveLength(6);
  });
});

describe('once a day', () => {
  it('an update tells nobody and keeps the mark', async () => {
    await post();
    const at = live()[0].payload.announcedAt;
    expect(at).toBeTruthy();
    expect((await post()).body).toMatchObject({ updated: true, told: 0 });
    expect(live()[0].payload.announcedAt).toBe(at);
    expect(told()).toEqual(['coming']);
  });
  it('taken down and published again, twice: a card each time, one message in all', async () => {
    await post();
    for (let i = 0; i < 2; i++) {
      expect((await remove()).status).toBe(200);
      expect((await post()).body).toMatchObject({ told: 0 });
      expect(live()).toHaveLength(1);
    }
    expect(told()).toEqual(['coming']);
  });
  it('published quietly, taken down, published with a message: the first message goes out', async () => {
    await post(false); await remove(); await post();
    expect(told()).toEqual(['coming']);
  });
  it('a card from before the mark counts as announced', async () => {
    await post(); delete live()[0].payload.announcedAt; h.told.mockClear();
    await remove(); await post();
    expect(told()).toEqual([]);
  });
  it('staff who publish from the folder do not announce the day a second time', async () => {
    folder();
    const approve = () => P.approveSessionPhotos(db.client as never, { date: DAY, notify: 'push', audience: 'attendees', circle: false, byAthleteId: 'editor' });
    expect(await approve()).toMatchObject({ told: 2 }); // "left" is still on that path's own list
    h.told.mockClear(); await remove();
    expect(await approve()).toMatchObject({ told: 0 });
    await remove();
    expect((await post()).body).toMatchObject({ told: 0 });
    expect(told()).toEqual([]);
  });
});

describe('the photos of a card that is changed', () => {
  it('photos another editor put on it stay, and somebody else\'s that are not on it do not get in', async () => {
    await post(false);
    const theirs = { path: 'other/1.jpg', url: 'https://s.test/1?sz=640', w: 1, h: 1 };
    live()[0].media = [theirs];
    await post(false, [{ path: 'other/1.jpg' }, { path: 'editor/2.jpg' }, { path: 'other/3.jpg' }]);
    expect(live()[0].media.map((m: { path: string }) => m.path)).toEqual(['other/1.jpg', 'editor/2.jpg']);
    expect(live()[0].media[0]).toEqual(theirs);
  });
});

describe('the day has its own folder', () => {
  it.each([['https://x.test/d/f', undefined], ['https://x.test/d/f?usp=sharing', undefined], ['https://x.test/album', true]])('%s: a pasted link? %s', async (link, is) => {
    folder();
    await post(false, [], link);
    expect(live()[0].payload.fromLink).toBe(is);
  });
  it('a card that was marked by mistake loses the mark at the next save of the folder link', async () => {
    folder(); await post(false, [], 'https://x.test/d/f'); live()[0].payload.fromLink = true;
    await post(false, [], 'https://x.test/d/f');
    expect(live()[0].payload.fromLink).toBeUndefined();
  });
  it.each([true, undefined])('a day the folders\' note no longer holds, same link: the mark stays as it was (%s)', async (was) => {
    await post(false, [], 'https://x.test/d/f');
    if (!was) delete live()[0].payload.fromLink;
    await post(false, [], 'https://x.test/d/f');
    expect(live()[0].payload.fromLink).toBe(was);
    await post(false, [], 'https://x.test/album');
    expect(live()[0].payload.fromLink).toBe(true);
  });
  it('the folders not read: refused, nothing published', async () => {
    folder(); down = 'app_settings';
    expect((await post()).status).toBe(500);
    expect(live()).toHaveLength(0);
    expect(told()).toEqual([]);
  });
  it('taking the card down switches "publish by itself" off for the day', async () => {
    folder({ autoPublish: true }); await post(false);
    expect((await remove()).status).toBe(200);
    expect(ledger()).toMatchObject({ folderId: 'f', autoPublish: false });
    expect(live()).toHaveLength(0);
  });
  it.each(['read', 'written'])('the switch not %s: 500, and the card stays', async (what) => {
    folder({ autoPublish: true }); await post(false);
    if (what === 'read') down = 'app_settings'; else stuck = 'app_settings';
    expect((await remove()).status).toBe(500);
    expect(live()).toHaveLength(1);
    expect(ledger().autoPublish).toBe(true);
  });
});

describe('what the app reads', () => {
  it('a card from a pasted link says so, also after the folder fills it up; another link takes that off', async () => {
    await post(false);
    expect(live()[0].payload.fromLink).toBe(true);
    const top = (link: string) => P.publishSessionPhotos(db.client as never, { date: DAY, link, media: [], byAthleteId: null, notify: false });
    await top('https://x.test/album');
    expect(live()[0].payload.fromLink).toBe(true);
    await top('https://x.test/folder');
    expect(live()[0].payload.fromLink).toBeUndefined();
  });
  it('says the audience, and that a message is open only before the first one', async () => {
    expect(await read()).toMatchObject({ card: null, notify: { audience: 'coming', open: true } });
    await post(false);
    expect(await read()).toMatchObject({ card: { link: 'https://x.test/album' }, notify: { open: false } });
    await remove();
    expect((await read()).notify.open).toBe(true);
    await post(); await remove();
    expect((await read()).notify.open).toBe(false);
  });
});
