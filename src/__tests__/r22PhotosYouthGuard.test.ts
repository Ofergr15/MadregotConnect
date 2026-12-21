// R22 / R18 SOCIAL-PACK, narrowing only: the photo-album routes answer empty for a test-account or
// U21 youth caller, and a non-staff adult never gets a photo a youth runner is tagged in (covers,
// album grid) nor can tag a youth. Staff and ordinary adults with no youth tags see what they saw.
// Real handlers + real visibility helpers on an in-memory DB; Drive and the mirror are faked.
// Synthetic ids only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const db = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'status', 'approved', 'is_youth', 'is_test_account', 'group_id', 'role', 'extra_roles'],
    photo_tags: ['id', 'photo_id', 'folder_id', 'athlete_id', 'tagged_by', 'status', 'created_at', 'approved_at'],
    feed_items: ['id', 'type', 'payload', 'deleted_at', 'occurred_at'],
    events: ['id', 'name', 'date', 'end_date'],
  },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

type Caller = { athleteId: string; isStaff: boolean; isSuperUser: boolean };
let caller: Caller;
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/auth-session', async (o) => ({
  ...(await o<object>()),
  requireSession: async () => ({ ok: true, user: { ...caller, email: 'x@example.test' } }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));

// 2026-12-13 is a Sunday: one week album of two folders.
vi.mock('@/lib/photos/drive-browse', () => ({
  THUMB: 480, FULL: 1600,
  listPhotoFolders: async () => [
    { id: 'folderAa001', date: '2026-12-13', title: null, name: 'folderAa001', count: 2, covers: ['photoYouth01', 'photoAdult01'] },
    { id: 'folderBb001', date: '2026-12-15', title: null, name: 'folderBb001', count: 1, covers: ['photoOther01'] },
  ],
  listFolderPhotos: async (id: string) => ({
    folder: { id },
    photos: id === 'folderAa001'
      ? [{ id: 'photoYouth01', w: 1, h: 1, at: '2026:12:13 07:00:00' }, { id: 'photoAdult01', w: 1, h: 1, at: '2026:12:13 07:05:00' }]
      : [{ id: 'photoOther01', w: 1, h: 1, at: '2026:12:15 07:00:00' }],
    videos: [],
  }),
  signedImageUrl: (id: string) => `https://sig/${id}`,
}));
vi.mock('@/lib/photos/mirror', () => ({ mirroredUrls: async () => ({ thumb: {}, full: {}, lqip: {} }) }));

const ADULT: Caller = { athleteId: '00000000-0000-4000-8000-00000000a001', isStaff: false, isSuperUser: false };
const STAFF: Caller = { athleteId: '00000000-0000-4000-8000-00000000a002', isStaff: true, isSuperUser: false };
const YOUTH = '00000000-0000-4000-8000-00000000a003';
const TESTER = '00000000-0000-4000-8000-00000000a004';

const { clearYouthCache } = await import('@/lib/youth/world');
const albums = await import('@/app/api/photos/albums/route');
const albumPhotos = await import('@/app/api/photos/albums/photos/route');
const sessionPhotos = await import('@/app/api/feed/session-photos/route');
const tags = await import('@/app/api/photos/tags/route');

const listAlbums = async () => (await albums.GET(new Request('http://x/api/photos/albums?by=week'))).json();
const openAlbum = (key = 'week:2026-12-13') => albumPhotos.GET(new Request(`http://x/api/photos/albums/photos?key=${key}`));

beforeEach(() => {
  clearYouthCache();
  for (const t of Object.values(db.tables)) t.length = 0;
  db.tables.athletes.push(
    { id: ADULT.athleteId, name: 'Adult Runner', status: 'active', approved: true, is_youth: false, is_test_account: false, group_id: 'g1', role: 'runner' },
    { id: STAFF.athleteId, name: 'Coach', status: 'active', approved: true, is_youth: false, is_test_account: false, group_id: 'g1', role: 'coach' },
    { id: YOUTH, name: 'Youth Runner', status: 'active', approved: true, is_youth: true, is_test_account: false, group_id: 'g9', role: 'runner' },
    { id: TESTER, name: 'Review', status: 'active', approved: true, is_youth: false, is_test_account: true, group_id: 'g8', role: 'runner' },
  );
  db.tables.photo_tags.push({ id: 't1', photo_id: 'photoYouth01', folder_id: 'folderAa001', athlete_id: YOUTH, tagged_by: YOUTH, status: 'approved' });
  db.tables.feed_items.push({ id: 'card-1', type: 'announcement', payload: { kind: 'session_photos' }, deleted_at: null, occurred_at: new Date().toISOString() });
  caller = ADULT;
});

describe('test-account and youth callers: no albums, no album, no session-photos card', () => {
  it.each([['test account', TESTER], ['youth', YOUTH]])('%s', async (_l, id) => {
    caller = { athleteId: id, isStaff: false, isSuperUser: false };
    expect(await listAlbums()).toEqual({ configured: true, by: 'week', albums: [], nextCursor: null });
    expect((await openAlbum()).status).toBe(404);
    expect(await (await sessionPhotos.GET(new Request('http://x/api/feed/session-photos'))).json()).toEqual({ id: null });
  });
});

describe('a non-staff adult: no photo a youth runner is tagged in', () => {
  it('album covers and the album grid drop it; the rest stay', async () => {
    const list = await listAlbums();
    expect(list.albums).toHaveLength(1);
    expect(list.albums[0].covers.join(' ')).not.toContain('photoYouth01');
    expect(list.albums[0].covers.join(' ')).toContain('photoAdult01');
    const grid = await (await openAlbum()).json();
    expect(grid.photos.map((p: { id: string }) => p.id).sort()).toEqual(['photoAdult01', 'photoOther01']);
  });

  it('staff see what they saw before (the tagged photo included)', async () => {
    caller = STAFF;
    const grid = await (await openAlbum()).json();
    expect(grid.photos.map((p: { id: string }) => p.id).sort()).toEqual(['photoAdult01', 'photoOther01', 'photoYouth01']);
  });

  it('cannot tag a youth runner (404, as a missing athlete); can tag an adult', async () => {
    const post = (athleteId: string) => tags.POST(new Request('http://x/api/photos/tags', {
      method: 'POST', body: JSON.stringify({ photoId: 'photoAdult01', folderId: 'folderAa001', athleteId }),
    }));
    expect((await post(YOUTH)).status).toBe(404);
    expect(db.tables.photo_tags.filter((t) => t.photo_id === 'photoAdult01')).toHaveLength(0);
    expect((await post(STAFF.athleteId)).status).toBe(200);
  });
});
