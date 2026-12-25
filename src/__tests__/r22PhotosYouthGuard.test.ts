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
// run_photos with its faces already joined (the in-memory DB has no list embeds).
let runPhotos: Array<Record<string, unknown>> = [];
const runPhotosQuery = () => {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order']) b[m] = () => b;
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: runPhotos, error: null }).then(ok);
  return b;
};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ ...db.client, from: (t: string) => (t === 'run_photos' ? runPhotosQuery() : db.client.from(t)) }),
}));
vi.mock('@/lib/auth/verify', async (o) => ({
  ...(await o<object>()),
  verifyRequest: async () => ({ athleteId: caller.athleteId, role: caller.isStaff ? 'coach' : 'athlete' }),
}));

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
    { id: 'folderAa001', date: '2026-12-13', title: null, name: 'folderAa001', count: 2, covers: ['photoYouth01', 'photoAdult01'], videoCovers: [{ id: 'videoYouth01', ms: 1000 }] },
    { id: 'folderBb001', date: '2026-12-15', title: null, name: 'folderBb001', count: 1, covers: ['photoOther01'] },
  ],
  listFolderPhotos: async (id: string) => ({
    folder: { id, covers: id === 'folderAa001' ? ['photoYouth01', 'photoAdult01'] : ['photoOther01'], videoCovers: id === 'folderAa001' ? [{ id: 'videoYouth01', ms: 1000 }] : [] },
    photos: id === 'folderAa001'
      ? [{ id: 'photoYouth01', w: 1, h: 1, at: '2026:12:13 07:00:00' }, { id: 'photoAdult01', w: 1, h: 1, at: '2026:12:13 07:05:00' }]
      : [{ id: 'photoOther01', w: 1, h: 1, at: '2026:12:15 07:00:00' }],
    videos: id === 'folderAa001' ? [{ id: 'videoYouth01', ms: 1000, at: null }, { id: 'videoAdult01', ms: 1000, at: null }] : [],
  }),
  signedImageUrl: (id: string) => `https://sig/${id}`,
  signedVideoUrl: (id: string) => `https://sig/${id}.mp4`,
}));
vi.mock('next/cache', async (o) => ({ ...(await o<object>()), unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/photos/mux', () => ({
  budgetStopped: () => false, markFolderWanted: async () => {}, muxConfigured: () => false, muxHls: () => null, muxPoster: () => null,
  readMuxBudget: async () => null, readMuxMap: async () => ({}),
}));
vi.mock('@/lib/photos/mirror', () => ({ mirroredUrls: async () => ({ thumb: {}, full: {}, lqip: {} }) }));

const ADULT: Caller = { athleteId: '00000000-0000-4000-8000-00000000a001', isStaff: false, isSuperUser: false };
const STAFF: Caller = { athleteId: '00000000-0000-4000-8000-00000000a002', isStaff: true, isSuperUser: false };
const YOUTH = '00000000-0000-4000-8000-00000000a003';
const TESTER = '00000000-0000-4000-8000-00000000a004';

const { clearYouthCache } = await import('@/lib/youth/world');
const albums = await import('@/app/api/photos/albums/route');
const albumPhotos = await import('@/app/api/photos/albums/photos/route');
const browse = await import('@/app/api/photos/browse/route');
const folder = await import('@/app/api/photos/browse/folder/route');
const sessionPhotos = await import('@/app/api/feed/session-photos/route');
const tags = await import('@/app/api/photos/tags/route');
const byDate = await import('@/app/api/photos/route');

const listAlbums = async () => (await albums.GET(new Request('http://x/api/photos/albums?by=week'))).json();
const openAlbum = (key = 'week:2026-12-13') => albumPhotos.GET(new Request(`http://x/api/photos/albums/photos?key=${key}`));

const openFolder = async (id = 'folderAa001') => {
  const j = await (await folder.GET(new Request(`http://x/api/photos/browse/folder?id=${id}`))).json();
  return [...j.photos, ...j.videos].map((x: { id: string }) => x.id).sort();
};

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

  it('a folder opened by its address drops it too, a photo and a video; staff still see all of it', async () => {
    db.tables.photo_tags.push({ id: 't2', photo_id: 'videoYouth01', folder_id: 'folderAa001', athlete_id: YOUTH, tagged_by: YOUTH, status: 'approved' });
    expect(await openFolder()).toEqual(['photoAdult01', 'videoAdult01']);
    expect(await openFolder('folderBb001')).toEqual(['photoOther01']);
    caller = STAFF;
    expect(await openFolder()).toEqual(['photoAdult01', 'photoYouth01', 'videoAdult01', 'videoYouth01']);
  });

  it('the list of folders: not as a cover, a video cover or the big photo, and no bare id of it either', async () => {
    db.tables.photo_tags.push({ id: 't2', photo_id: 'videoYouth01', folder_id: 'folderAa001', athlete_id: YOUTH, tagged_by: YOUTH, status: 'approved' });
    const list = async () => (await browse.GET(new Request('http://x/api/photos/browse'))).json();
    const one = async () => (await folder.GET(new Request('http://x/api/photos/browse/folder?id=folderAa001'))).json();
    const adult = await list();
    expect(adult.folders[0]).toMatchObject({ covers: ['https://sig/photoAdult01'], videoCovers: [], hero: 'https://sig/photoAdult01' });
    expect(adult.folders[1].covers).toEqual(['https://sig/photoOther01']);
    for (const answer of [adult, await one()]) expect(JSON.stringify(answer)).not.toMatch(/(photo|video)Youth01/);
    caller = STAFF;
    const staff = await list();
    expect(staff.folders[0]).toMatchObject({ covers: ['https://sig/photoYouth01', 'https://sig/photoAdult01'], hero: 'https://sig/photoYouth01' });
    expect(staff.folders[0].videoCovers).toHaveLength(1);
  });

  it('the old page, photos by date: not a tagged one, nor one with a youth face matched; staff still see all', async () => {
    const { NextRequest } = await import('next/server');
    const face = (id: string, name: string) => ({ id: `f-${id}`, athlete_id: id, athletes: { id, name } });
    runPhotos = [
      { id: 'r1', drive_file_id: 'photoYouth01', detected_faces: [] },
      { id: 'r2', drive_file_id: 'photoFace01', detected_faces: [face(ADULT.athleteId, 'Adult Runner'), face(YOUTH, 'Youth Runner')] },
      { id: 'r3', drive_file_id: 'photoAdult01', detected_faces: [face(ADULT.athleteId, 'Adult Runner')] },
      { id: 'r4', drive_file_id: 'photoTest01', detected_faces: [face(TESTER, 'Review')] },
    ];
    const get = async () => (await (await byDate.GET(new NextRequest('http://x/api/photos?date=2026-12-13'))).json()).photos as Array<{ id: string; detected_faces: unknown[] }>;
    const adult = await get();
    expect(adult.map((p) => p.id)).toEqual(['r3', 'r4']);
    expect(adult[0].detected_faces).toEqual([face(ADULT.athleteId, 'Adult Runner')]);
    // A test account's face is still an unnamed face, as before.
    expect(adult[1].detected_faces).toEqual([{ id: `f-${TESTER}`, athlete_id: null, athletes: null }]);
    expect(JSON.stringify(adult)).not.toMatch(/drive_file_id|Youth/);
    caller = STAFF;
    expect((await get()).map((p) => p.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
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
