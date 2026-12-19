import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * lib/photos/drive-browse — the photos module's Drive listing. googleapis is replaced by a
 * fake Drive (a folder tree answered per `'<id>' in parents` query, paged), Supabase storage
 * by a map of bucket/path → text, and fetch by a stub. The module keeps a per-instance
 * cache and the JWT, so every test loads it fresh.
 */

type File = {
  id: string; name?: string; mimeType: string; createdTime?: string; parent: string;
  appProperties?: Record<string, string>;
  imageMediaMetadata?: { width?: number; height?: number; time?: string };
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
  thumbnailLink?: string;
};

const FOLDER = 'application/vnd.google-apps.folder';
const ROOT = 'ROOTFOLDER00';
let files: File[] = [];
const listCalls: string[] = [];
const getCalls: string[] = [];
const storage = new Map<string, string>();
const uploads: Array<{ bucket: string; path: string }> = [];

const fakeDrive = {
  files: {
    list: vi.fn(async ({ q, pageToken }: { q: string; pageToken?: string }) => {
      listCalls.push(q);
      const parent = /^'([^']+)' in parents/.exec(q)![1];
      const foldersOnly = q.includes(`mimeType = '${FOLDER}' and trashed`);
      const kids = files.filter((f) => f.parent === parent && (!foldersOnly || f.mimeType === FOLDER)
        && (q.includes("'video/'") || !f.mimeType.startsWith('video/')));
      // Two pages when there are more than two children, to walk nextPageToken.
      if (kids.length > 2 && !pageToken) return { data: { files: kids.slice(0, 2), nextPageToken: 'p2' } };
      return { data: { files: pageToken ? kids.slice(2) : kids } };
    }),
    get: vi.fn(async ({ fileId }: { fileId: string }) => {
      getCalls.push(fileId);
      const f = files.find((x) => x.id === fileId);
      if (!f) throw new Error('404');
      return { data: { thumbnailLink: f.thumbnailLink, mimeType: f.mimeType } };
    }),
  },
};

vi.mock('googleapis', () => ({
  google: {
    auth: { JWT: class { async getAccessToken() { return { token: 'tok-1' }; } } },
    drive: () => fakeDrive,
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          const v = storage.get(`${bucket}/${path}`);
          return v == null ? { data: null, error: { message: 'not found' } } : { data: { text: async () => v }, error: null };
        },
        upload: async (path: string, body: string) => {
          uploads.push({ bucket, path });
          storage.set(`${bucket}/${path}`, body);
          return { data: {}, error: null };
        },
      }),
    },
  }),
}));

const load = async () => {
  vi.resetModules();
  return import('@/lib/photos/drive-browse');
};

const photo = (id: string, parent: string, time: string, extra: Partial<File> = {}): File => ({
  id, parent, mimeType: 'image/jpeg', createdTime: '2026-10-30T00:00:00Z',
  imageMediaMetadata: { width: 4000, height: 3000, time }, thumbnailLink: `https://lh3.example/${id}=s220`, ...extra,
});
const video = (id: string, parent: string, name: string, ms: number): File => ({
  id, parent, name, mimeType: 'video/mp4', createdTime: '2026-10-30T00:00:00Z',
  videoMediaMetadata: { width: 1920, height: 1080, durationMillis: String(ms) }, thumbnailLink: `https://lh3.example/${id}=s220-c`,
});

function seedTree() {
  files = [
    // A quality session: three photos on the top level (paged), one in a subfolder, one video.
    { id: 'FOLDER0001', parent: ROOT, name: 'אימון איכות 12.10.26', mimeType: FOLDER, createdTime: '2026-10-12T10:00:00Z' },
    photo('PHOTO00012', 'FOLDER0001', '2026:10:12 06:40:00'),
    photo('PHOTO00011', 'FOLDER0001', '2026:10:12 06:30:00'),
    { id: 'SUBFOLDER1', parent: 'FOLDER0001', name: 'צילומים שני', mimeType: FOLDER },
    photo('PHOTO00013', 'SUBFOLDER1', '2026:10:12 06:35:00'),
    video('VIDEO00011', 'FOLDER0001', 'VID_20261012_064500.mp4', 30_000),
    // The pinned race, with a staff-picked cover, title, type and tags.
    { id: 'FOLDER0002', parent: ROOT, name: 'מרוץ הסרגל 2026', mimeType: FOLDER, createdTime: '2026-09-01T10:00:00Z',
      appProperties: { madregotCover: 'PHOTO00022', madregotTitle: 'הסרגל', madregotType: 'event', madregotTags: 'מרוץ|קבוצתי' } },
    photo('PHOTO00021', 'FOLDER0002', '2026:09:01 07:00:00'),
    photo('PHOTO00022', 'FOLDER0002', '2026:09:01 08:00:00'),
    // Scratch and empty folders never show.
    { id: 'FOLDER0003', parent: ROOT, name: 'test upload', mimeType: FOLDER, createdTime: '2026-10-20T10:00:00Z' },
    photo('PHOTO00031', 'FOLDER0003', '2026:10:20 07:00:00'),
    { id: 'FOLDER0004', parent: ROOT, name: 'ריק', mimeType: FOLDER, createdTime: '2026-10-21T10:00:00Z' },
    // Videos only: a folder too. One Insta360 export (name not trusted) and one with no time in its name.
    { id: 'FOLDER0005', parent: ROOT, name: 'ארוכה 25.10.26', mimeType: FOLDER, createdTime: '2026-10-25T10:00:00Z' },
    video('VIDEO00051', 'FOLDER0005', 'VID_20261025_070000_00_012.mp4', 10_000),
    video('VIDEO00052', 'FOLDER0005', 'clip.mp4', 5_000),
  ];
}

beforeEach(() => {
  seedTree();
  listCalls.length = 0; getCalls.length = 0; uploads.length = 0; storage.clear();
  vi.stubEnv('SESSION_PHOTOS_DRIVE_FOLDER_ID', ROOT);
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL', 'sa@example.iam');
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY', 'line1\\nline2');
  storage.set('club-photos/video-times.json', JSON.stringify({ VIDEO00052: '2026-10-25T04:10:00.000Z' }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('the listing', () => {
  it('pinned first, then newest; scratch and empty folders dropped; a videos-only folder kept', async () => {
    const m = await load();
    const folders = await m.listPhotoFolders();
    expect(folders!.map((f) => f.id)).toEqual(['FOLDER0002', 'FOLDER0005', 'FOLDER0001']);
  });

  it('one folder card: subfolder photos counted, capture order, cleaned title, kind, videos', async () => {
    const m = await load();
    const f = (await m.listPhotoFolders())!.find((x) => x.id === 'FOLDER0001')!;
    expect(f).toMatchObject({
      name: 'אימון איכות 12.10.26', date: '2026-10-12', count: 3, pinned: false, kind: 'quality', tags: [],
      covers: ['PHOTO00011', 'PHOTO00013', 'PHOTO00012'], videos: 1, videoMs: 30_000,
      videoCovers: [{ id: 'VIDEO00011', ms: 30_000 }],
    });
    expect(f.title).toBe('אימון איכות');
  });

  it("a staff member's cover, title, type and tags win over the name", async () => {
    const m = await load();
    const f = (await m.listPhotoFolders())!.find((x) => x.id === 'FOLDER0002')!;
    expect(f).toMatchObject({ title: 'הסרגל', kind: 'event', tags: ['מרוץ', 'קבוצתי'], pinned: true, covers: ['PHOTO00022', 'PHOTO00021'] });
  });

  it('a cover no longer in the folder is ignored', async () => {
    files.find((x) => x.id === 'FOLDER0002')!.appProperties!.madregotCover = 'GONEPHOTO1';
    const m = await load();
    const f = (await m.listPhotoFolders())!.find((x) => x.id === 'FOLDER0002')!;
    expect(f.covers).toEqual(['PHOTO00021', 'PHOTO00022']);
  });

  it("a video's shot time: a trusted name, else the header's time, else the upload", async () => {
    const m = await load();
    const res = await m.listFolderPhotos('FOLDER0005');
    const byId = Object.fromEntries(res!.videos.map((v) => [v.id, v]));
    expect(byId.VIDEO00052.at).toBe('2026-10-25T04:10:00.000Z'); // from video-times.json
    // Insta360 export: the name is only the fallback, read as Israel wall clock (07:00 IST after the 25.10 switch).
    expect(byId.VIDEO00051.at).toBe('2026-10-25T05:00:00.000Z');
    expect(byId.VIDEO00052).toMatchObject({ mime: 'video/mp4', name: 'clip.mp4', ms: 5_000, w: 1920, h: 1080 });
    // Sorted by shot time.
    expect(res!.videos.map((v) => v.id)).toEqual(['VIDEO00052', 'VIDEO00051']);
  });

  it('ids across folders, in screen order; videos only from folders that have them', async () => {
    const m = await load();
    // Capture order inside a folder (the cover only leads the card, not the list).
    expect(await m.listAllPhotoIds()).toEqual(['PHOTO00021', 'PHOTO00022', 'PHOTO00011', 'PHOTO00013', 'PHOTO00012']);
    expect(await m.listAllVideoIds()).toEqual(['VIDEO00052', 'VIDEO00051', 'VIDEO00011']);
    const vf = await m.listVideoFolders();
    expect(vf!.map((x) => x.folder.id)).toEqual(['FOLDER0005', 'FOLDER0001']);
  });

  it('listFolderPhotos: a malformed or unknown id is null', async () => {
    const m = await load();
    expect(await m.listFolderPhotos('short')).toBeNull();
    expect(await m.listFolderPhotos('FOLDER0003')).toBeNull(); // scratch: never listed
    const res = await m.listFolderPhotos('FOLDER0001');
    expect(res!.photos.map((p) => p.id)).toEqual(['PHOTO00011', 'PHOTO00013', 'PHOTO00012']);
    expect(res!.photos[0]).toMatchObject({ w: 4000, h: 3000, at: '2026:10:12 06:30:00' });
  });

  it('videosWithoutTime: neither a trusted name nor a known header time', async () => {
    const m = await load();
    expect((await m.videosWithoutTime({})).sort()).toEqual(['VIDEO00051', 'VIDEO00052']);
    expect(await m.videosWithoutTime({ VIDEO00052: '' })).toEqual(['VIDEO00051']);
  });
});

describe('the stored listing', () => {
  it('the first request builds and stores it; a fresh instance reads the file, not Drive', async () => {
    const m1 = await load();
    await m1.listPhotoFolders();
    expect(uploads).toEqual([{ bucket: 'club-photos', path: 'library.json' }]);
    const callsAfterBuild = listCalls.length;
    expect(callsAfterBuild).toBeGreaterThan(5);

    const m2 = await load();
    const folders = await m2.listPhotoFolders();
    expect(folders!.map((f) => f.id)).toEqual(['FOLDER0002', 'FOLDER0005', 'FOLDER0001']);
    expect(listCalls.length).toBe(callsAfterBuild);
  });

  it('concurrent requests on one instance share one read', async () => {
    const m = await load();
    await Promise.all([m.listPhotoFolders(), m.listAllPhotoIds(), m.listAllVideoIds()]);
    expect(uploads).toHaveLength(1);
  });

  it('rebuildLibrary walks Drive and stores; null without Drive configured', async () => {
    const m = await load();
    expect(await m.rebuildLibrary()).toMatchObject({ folders: 3 });
    expect(uploads).toHaveLength(1);
    vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL', '');
    const off = await load();
    expect(await off.rebuildLibrary()).toBeNull();
  });

  it('#255: the walk is one files.list per folder as before, its 12 walkers started apart, not in one burst', async () => {
    // 30 top-level folders with one photo each: 30 folder listings + the root's (paged).
    files = [];
    for (let i = 0; i < 30; i++) {
      const id = `WALKFOLD${String(i).padStart(2, '0')}`;
      files.push({ id, parent: ROOT, name: `אימון ${i + 1}.10.26`, mimeType: FOLDER, createdTime: '2026-10-01T10:00:00Z' });
      files.push(photo(`WALKPHOT${String(i).padStart(2, '0')}`, id, '2026:10:01 06:00:00'));
    }
    const starts: number[] = [];
    const original = fakeDrive.files.list.getMockImplementation()!;
    fakeDrive.files.list.mockImplementation(async ({ q, pageToken }: { q: string; pageToken?: string }) => {
      listCalls.push(q);
      const parent = /^'([^']+)' in parents/.exec(q)![1];
      if (parent !== ROOT) starts.push(performance.now());
      const kids = files.filter((f) => f.parent === parent);
      await new Promise((r) => setTimeout(r, 30));
      if (parent === ROOT && kids.length > 20 && !pageToken) return { data: { files: kids.slice(0, 20), nextPageToken: 'p2' } };
      return { data: { files: parent === ROOT && pageToken ? kids.slice(20) : kids } };
    });
    try {
      const m = await load();
      expect(await m.rebuildLibrary()).toMatchObject({ folders: 30 });
      expect(listCalls.filter((q) => !q.startsWith(`'${ROOT}'`))).toHaveLength(30);
      // Every photo still listed.
      expect(await m.listAllPhotoIds()).toHaveLength(30);
      // Never 10 folder listings started within the same 10 ms (all 12 used to start together).
      const most = Math.max(...starts.map((t) => starts.filter((u) => u >= t && u < t + 10).length));
      expect(most).toBeLessThan(10);
    } finally {
      fakeDrive.files.list.mockImplementation(original);
    }
  });

  it('refreshLibraryFolders re-reads only the folder records over the stored lists', async () => {
    const m = await load();
    await m.rebuildLibrary();
    const before = listCalls.length;
    files.find((x) => x.id === 'FOLDER0001')!.appProperties = { madregotTitle: 'שם חדש', madregotPinned: '1' };
    files.push(photo('PHOTO00014', 'FOLDER0001', '2026:10:12 07:00:00')); // not picked up: lists are reused
    await m.refreshLibraryFolders();
    // The root's folder listing only (two pages of it): no folder is walked again.
    expect(listCalls.slice(before)).toEqual([listCalls[0], listCalls[0]]);
    const f = (await m.listPhotoFolders())!;
    expect(f[0]).toMatchObject({ id: 'FOLDER0001', title: 'שם חדש', pinned: true, count: 3 });
  });

  it('refreshLibraryFolders with nothing stored rebuilds in full', async () => {
    const m = await load();
    await m.refreshLibraryFolders();
    expect(uploads).toHaveLength(1);
    expect(listCalls.length).toBeGreaterThan(5);
  });

  it('a corrupt stored file is rebuilt from Drive', async () => {
    storage.set('club-photos/library.json', '{"nope":1}');
    const m = await load();
    expect((await m.listPhotoFolders())!.length).toBe(3);
    expect(uploads).toHaveLength(1);
  });
});

describe('without Drive configured', () => {
  it('lists nothing and fetches nothing', async () => {
    vi.stubEnv('SESSION_PHOTOS_DRIVE_FOLDER_ID', '');
    const m = await load();
    expect(m.photosRoot()).toBeNull();
    expect(await m.listPhotoFolders()).toBeNull();
    expect(await m.listAllPhotoIds()).toEqual([]);
    expect(await m.folderPhotosNow('FOLDER0001')).toBeNull();
    expect(await m.fetchDriveThumbnail('PHOTO00011', 480)).toBeNull();
    expect(listCalls).toEqual([]);
  });
});

describe('folderPhotosNow', () => {
  it('straight from Drive, subfolders included, no videos', async () => {
    const m = await load();
    const photos = await m.folderPhotosNow('FOLDER0001');
    expect(photos!.map((p) => p.id)).toEqual(['PHOTO00011', 'PHOTO00013', 'PHOTO00012']);
    expect(listCalls.every((q) => !q.includes("'video/'"))).toBe(true);
    expect(await m.folderPhotosNow("x' or '1'='1")).toBeNull();
  });
});

describe('the bytes', () => {
  it('fetchPhotoImage only at the two sizes; the thumbnail link resized, with the bearer', async () => {
    const fetchMock = vi.fn(async () => new Response('img', { status: 200, headers: { 'content-type': 'image/webp' } }));
    vi.stubGlobal('fetch', fetchMock);
    const m = await load();
    expect(await m.fetchPhotoImage('PHOTO00011', 300)).toBeNull();
    const out = await m.fetchPhotoImage('PHOTO00011', m.THUMB);
    expect(out!.type).toBe('image/webp');
    expect(fetchMock).toHaveBeenCalledWith('https://lh3.example/PHOTO00011=s480', { headers: { Authorization: 'Bearer tok-1' } });
  });

  it("fetchDriveThumbnail: a video's poster too, suffix replaced; bad size, id or mime is null", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    files.push({ id: 'DOCUMENT01', parent: 'FOLDER0001', mimeType: 'application/pdf', thumbnailLink: 'https://lh3.example/doc=s220' });
    const m = await load();
    expect((await m.fetchDriveThumbnail('VIDEO00011', 64))!.type).toBe('image/jpeg');
    expect(fetchMock).toHaveBeenCalledWith('https://lh3.example/VIDEO00011=s64', expect.anything());
    expect(await m.fetchDriveThumbnail('VIDEO00011', 8)).toBeNull();
    expect(await m.fetchDriveThumbnail('VIDEO00011', 4096)).toBeNull();
    expect(await m.fetchDriveThumbnail('VIDEO00011', 64.5)).toBeNull();
    expect(await m.fetchDriveThumbnail('../etc', 64)).toBeNull();
    expect(await m.fetchDriveThumbnail('DOCUMENT01', 64)).toBeNull();
    expect(await m.fetchDriveThumbnail('MISSING001', 64)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('driveThumbnails: one metadata read for any number of sizes; a bad size reads nothing (Q-102)', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const m = await load();
    const thumbs = m.driveThumbnails('PHOTO00011');
    expect(await thumbs(8)).toBeNull();
    expect(getCalls).toEqual([]);
    for (const size of [480, 24, 1600]) expect(await thumbs(size)).not.toBeNull();
    expect(getCalls).toEqual(['PHOTO00011']);
    expect(fetchMock.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      'https://lh3.example/PHOTO00011=s480', 'https://lh3.example/PHOTO00011=s24', 'https://lh3.example/PHOTO00011=s1600',
    ]);
    // A file Drive won't answer for: null at every size, still one read.
    const missing = m.driveThumbnails('MISSING001');
    expect(await missing(480)).toBeNull();
    expect(await missing(24)).toBeNull();
    expect(getCalls.filter((id) => id === 'MISSING001')).toHaveLength(1);
  });

  it('#331: after the walk the copy job reads no photo metadata; a missing or dead link falls back to one read', async () => {
    const fetchMock = vi.fn(async (url: string) => new Response(new Uint8Array([1]), { status: url.includes('dead') ? 403 : 200 }));
    vi.stubGlobal('fetch', fetchMock);
    files.find((f) => f.id === 'PHOTO00021')!.thumbnailLink = undefined;
    files.find((f) => f.id === 'PHOTO00022')!.thumbnailLink = 'https://lh3.example/dead=s220';
    const m = await load();
    await m.rebuildLibrary();
    expect(fakeDrive.files.list).toHaveBeenLastCalledWith(expect.objectContaining({ fields: expect.stringContaining('thumbnailLink') }));
    // The links stay in memory: never in the stored listing.
    expect(storage.get('club-photos/library.json')).not.toContain('lh3.example');
    files.find((f) => f.id === 'PHOTO00021')!.thumbnailLink = 'https://lh3.example/late=s220';
    files.find((f) => f.id === 'PHOTO00022')!.thumbnailLink = 'https://lh3.example/fresh=s220';

    for (const id of ['PHOTO00011', 'PHOTO00012', 'PHOTO00013', 'VIDEO00011']) {
      const thumbs = m.driveThumbnails(id, { listed: true });
      for (const size of [480, 24, 1600]) expect(await thumbs(size)).not.toBeNull();
    }
    expect(getCalls).toEqual([]);
    for (const id of ['PHOTO00021', 'PHOTO00022']) {
      const thumbs = m.driveThumbnails(id, { listed: true });
      for (const size of [480, 24, 1600]) expect(await thumbs(size)).not.toBeNull();
    }
    expect(getCalls).toEqual(['PHOTO00021', 'PHOTO00022']);
    // The image route does not use them: it asks Drive, as before.
    await m.fetchPhotoImage('PHOTO00011', m.THUMB);
    expect(getCalls).toHaveLength(3);
  });

  it('a failed thumbnail fetch is null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 403 })));
    const m = await load();
    expect(await m.fetchDriveThumbnail('PHOTO00011', 480)).toBeNull();
  });

  it('fetchDriveVideo forwards the range and accepts 206; readDriveRange asks for exactly the bytes', async () => {
    const fetchMock = vi.fn(async (_url: string, init: { headers: Record<string, string> }) =>
      new Response(new Uint8Array([1, 2, 3, 4]), { status: init.headers.Range ? 206 : 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const m = await load();
    const res = await m.fetchDriveVideo('VIDEO00011', 'bytes=0-99');
    expect(res!.status).toBe(206);
    expect(fetchMock.mock.calls[0][0]).toBe('https://www.googleapis.com/drive/v3/files/VIDEO00011?alt=media&supportsAllDrives=true');
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer tok-1', Range: 'bytes=0-99' });

    const bytes = await m.readDriveRange('VIDEO00011', 100, 4);
    expect(Array.from(bytes!)).toEqual([1, 2, 3, 4]);
    expect(fetchMock.mock.calls[1][1].headers.Range).toBe('bytes=100-103');
    expect(await m.fetchDriveVideo('bad id', null)).toBeNull();
  });

  it('a refused video fetch is null, and so is its range read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 404 })));
    const m = await load();
    expect(await m.fetchDriveVideo('VIDEO00011', null)).toBeNull();
    expect(await m.readDriveRange('VIDEO00011', 0, 10)).toBeNull();
  });
});
