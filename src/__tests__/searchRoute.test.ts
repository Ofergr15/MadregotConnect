import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/search (mockup search-mockup.html, 2026-10-19): a name is found by its letters, and by
 * the same name in the other script (question 23; the rule and its cases: searchNameRank.test.ts), photo albums are searched, the hidden store's products are not, and
 * `?start=1` gives the screen before typing — the pack, the next races, the newest albums.
 */

const ME = 'me-id';
const ROSTER = [
  { id: 'a1', name: 'Alon Lifshitz', avatar_url: null, group_id: 'g2' },
  { id: 'a2', name: 'Guy Joselson', avatar_url: null, group_id: 'g2' },
  { id: ME, name: 'Ofer Grosfeld', avatar_url: null, group_id: 'g2' },
  { id: 'a3', name: 'Tal Levi', avatar_url: null, group_id: 'g1' },
];
const asked: string[] = [];
// The U21 runners and the photos they are tagged in (photo_tags); `tagsFail` = that read errors.
let youth: string[] = [];
let tagged: string[] = [];
let tagsFail = false;
let isStaff = false;

function from(table: string) {
  asked.push(table);
  const f: Record<string, unknown> = {};
  const rows = () => {
    if (table === 'athletes') {
      if (f.is_youth) return youth.map((id) => ({ id, is_youth: true }));
      let r = ROSTER;
      if (f.approved === false) return []; // pendingAthleteIds: nobody here is pending
      if (f.id) r = r.filter((a) => a.id === f.id);
      if (f.group_id) r = r.filter((a) => a.group_id === f.group_id && a.id !== f.neq);
      return r;
    }
    if (table === 'photo_tags') return tagged.map((photo_id) => ({ photo_id, athlete_id: youth[0] }));
    if (table === 'groups') return [{ name: 'Group B' }];
    if (table === 'events') return [{ id: 'e1', name: 'חצי מרתון עמק החולה', kind: 'race', date: '2099-10-30', location: 'x' }];
    return [];
  };
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'ilike', 'or', 'order', 'limit', 'gte', 'in']) b[m] = () => b;
  b.eq = (k: string, v: unknown) => { f[k] = v; return b; };
  b.neq = (_k: string, v: unknown) => { f.neq = v; return b; };
  b.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => {
    const error = table === 'photo_tags' && tagsFail ? { code: '57014', message: 'timeout' } : null;
    return Promise.resolve({ data: error ? null : rows(), error }).then(ok);
  };
  return b;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, isStaff, isSuperUser: false } }) }));
vi.mock('@/lib/photos/drive-browse', () => ({
  THUMB: 480,
  signedImageUrl: (id: string) => `/img/${id}`,
  listPhotoFolders: async () => [
    { id: 'p0', name: 'מרוץ הסרגל 2026', title: 'מרוץ הסרגל 2026', date: '2026-10-09', count: 14, covers: ['c0'], pinned: true },
    { id: 'p1', name: 'יום שישי 16.10', title: 'שישי 16.10', date: '2026-10-16', count: 19, covers: ['c1', 'c1b'], pinned: false },
    { id: 'p2', name: '13.11', title: '13.11', date: '2026-11-13', count: 0, videos: 3, covers: [], pinned: false },
    { id: 'p3', name: 'ריק 13.11', title: 'ריק 13.11', date: '2026-11-14', count: 0, videos: 0, covers: [], pinned: false },
  ],
}));
vi.mock('@/lib/photos/mirror', () => ({ mirroredUrls: async () => ({ thumb: {}, full: {}, lqip: {} }) }));

const { GET } = await import('@/app/api/search/route');
const { clearSearchRoster } = await import('@/lib/search/roster');
const { clearYouthCache } = await import('@/lib/youth/world');
const get = async (qs: string) => (await GET(new Request(`http://x/api/search?${qs}`))).json();

beforeEach(() => { asked.length = 0; youth = []; tagged = []; tagsFail = false; isStaff = false; clearYouthCache(); clearSearchRoster(); });

describe('typing', () => {
  it('"alon" and "אלון" find Alon Lifshitz, and nobody else', async () => {
    const r = await get('q=alon');
    expect(r.members.map((m: { name: string }) => m.name)).toEqual(['Alon Lifshitz']);
    expect((await get(`q=${encodeURIComponent('אלון')}`)).members).toEqual(r.members);
  });
  it('a start comes before a name that contains the text, before the cut to 8; other spellings are not listed', async () => {
    const before = [...ROSTER];
    ROSTER.push(...['Dori Pardan', 'Ofer Golan', ...Array.from({ length: 9 }, (_, i) => `Kofirman ${i}`), 'Ofir Last'].map((name, i) => ({ id: `x${i}`, name, avatar_url: null, group_id: 'g1' })));
    try {
      const names = (await get('q=ofir')).members.map((m: { name: string }) => m.name);
      expect(names).toHaveLength(8);
      expect(names[0]).toBe('Ofir Last');
      expect(names.slice(1).every((n: string) => n.startsWith('Kofirman'))).toBe(true);
    } finally { ROSTER.splice(0, ROSTER.length, ...before); }
  });
  it('?part=people: the same people, without waiting for the albums, the runs or the events', async () => {
    const all = await get('q=alon');
    asked.length = 0;
    const r = await get('q=alon&part=people');
    expect(r).toEqual({ part: 'people', members: all.members });
    expect(all.part).toBeUndefined();
    expect(asked).not.toContain('events');
    expect((await get('q=a&part=people')).members).toEqual([]);
  });
  it('an album is found by its title', async () => {
    const r = await get(`q=${encodeURIComponent('סרגל')}`);
    expect(r.albums).toEqual([{ id: 'p0', title: 'מרוץ הסרגל 2026', date: '2026-10-09', count: 14, videos: 0, cover: '/img/c0' }]);
  });
  it('a video-only album is a result with its video count; an empty one is not (QA #6)', async () => {
    const r = await get(`q=${encodeURIComponent('13.11')}`);
    expect(r.albums).toEqual([{ id: 'p2', title: '13.11', date: '2026-11-13', count: 0, videos: 3, cover: null }]);
  });
  it('the hidden store is not asked for products', async () => {
    await get('q=shirt');
    expect(asked).not.toContain('store_products');
  });
});

describe('before typing (?start=1)', () => {
  it('my pack without me, the next race, the newest unpinned albums', async () => {
    const r = await get('start=1');
    expect(r.pack.map((m: { id: string }) => m.id)).toEqual(['a1', 'a2']);
    expect(r.packName).toBe('Group B');
    expect(r.races).toHaveLength(1);
    expect(r.albums.map((a: { id: string }) => a.id)).toEqual(['p1', 'p2']);
  });
});

describe('an album cover with a U21 runner tagged in it', () => {
  type Row = { id: string; cover: string | null };
  const covers = async () => {
    const typed = (await get(`q=${encodeURIComponent('שישי')}`)).albums as Row[];
    const start = (await get('start=1')).albums as Row[];
    return [typed, start].map((list) => list.find((a) => a.id === 'p1')?.cover);
  };
  beforeEach(() => { youth = ['kid']; });

  it('a member gets the next photo of the album, or no cover when none is left', async () => {
    tagged = ['c1'];
    expect(await covers()).toEqual(['/img/c1b', '/img/c1b']);
    tagged = ['c1', 'c1b'];
    expect(await covers()).toEqual([null, null]);
  });
  it('a failed read of the tags sends the album without a cover', async () => {
    tagsFail = true;
    expect(await covers()).toEqual([null, null]);
  });
  it('staff, and an album with nobody tagged: the first photo, as before', async () => {
    expect(await covers()).toEqual(['/img/c1', '/img/c1']);
    isStaff = true;
    tagged = ['c1'];
    expect(await covers()).toEqual(['/img/c1', '/img/c1']);
  });
});
