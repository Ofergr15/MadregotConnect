import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Question 23: the people search of the feed, of "add a runner" and of the photo tags (all GET /api/search) finds a name
 * in Hebrew and in Latin letters. The other script opens nobody: whoever can't be found by the name as it is saved is not
 * found by the other one. Made-up names; the real route and visibility over an in-memory database.
 */
let db: ReturnType<typeof createMemoryDb>;
let caller: { athleteId: string; isStaff: boolean; isSuperUser: boolean };
/** Which reads of athletes fail. */
let broken: ((filters: string[]) => boolean) | null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({
  // The helper has no ilike inside `.or()`: the events and the perks, not looked at here, are empty.
  from: (t: string) => (t === 'events' || t === 'club_perks' ? nothing() : db.client.from(t)),
}) }));
function nothing() {
  const b: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok) };
  for (const m of ['select', 'eq', 'or', 'order', 'limit', 'gte', 'in', 'neq', 'is', 'not']) b[m] = () => b;
  return b;
}
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/photos/drive-browse', () => ({ THUMB: 480, signedImageUrl: () => '', listPhotoFolders: async () => [] }));
vi.mock('@/lib/photos/mirror', () => ({ mirroredUrls: async () => ({ thumb: {}, full: {}, lqip: {} }) }));
vi.mock('@/lib/search/runs', () => ({ EMPTY_RUNS: { today: [], runs: [] }, searchRuns: async () => ({ today: [], runs: [] }) }));

const { GET } = await import('@/app/api/search/route');
const { clearSearchRoster } = await import('@/lib/search/roster');
const { clearYouthCache } = await import('@/lib/youth/world');
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const ask = (q: string, part = '&part=people') => GET(new Request(`http://x/api/search?q=${encodeURIComponent(q)}${part}`));
const people = async (q: string) => {
  const r = await ask(q);
  expect(r.status).toBe(200);
  return (await r.json()).members as Array<{ id: string; name: string }>;
};
const names = async (q: string) => (await people(q)).map((m) => m.name);
const add = (name: string, over: object = {}) => {
  const row = { id: uid(), name, avatar_url: null, group_id: null, status: 'active', approved: true, is_test_account: false, is_youth: false, role: 'runner', ...over };
  db.tables.athletes.push(row);
  return row;
};
/** Reads of the whole active roster, and of some rows of it by id. */
const reads = () => {
  const mine = db.log.filter((l) => l.table === 'athletes' && l.columns?.includes('avatar_url'));
  return { whole: mine.filter((l) => !l.filters.some((f) => f.startsWith('id=in'))).length, byId: mine.filter((l) => l.filters.some((f) => f.startsWith('id=in'))).length };
};

beforeEach(() => {
  vi.useRealTimers();
  clearSearchRoster(); clearYouthCache();
  broken = null;
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'athletes' && q.op === 'select' && broken?.(q.filters) ? { code: '57014', message: 'timeout' } : null) });
  caller = { athleteId: add('Me Demo').id, isStaff: false, isSuperUser: false };
});

describe('one name, two scripts', () => {
  it('either finds the other, and the whole answer has the same people', async () => {
    add('Ofir Hadad'); add('אופיר חדד'); add('Ofer Golan'); add('עופר גולן');
    for (const q of ['ofir', 'אופיר']) expect((await names(q)).sort(), q).toEqual(['Ofir Hadad', 'אופיר חדד']);
    for (const q of ['ofer', 'עופר']) expect((await names(q)).sort(), q).toEqual(['Ofer Golan', 'עופר גולן']);
    expect((await (await ask('אופיר', '')).json()).members).toEqual(await people('אופיר'));
  });
  it('names that only look alike are not found', async () => {
    add('Tamar Bar'); add('Michael Bar'); add('Gal Bar');
    for (const q of ['תומר', 'מיכל', 'גיל']) expect(await names(q), q).toEqual([]);
  });
  it('a whole name in the other script is not cut off by longer names', async () => {
    for (let i = 0; i < 9; i += 1) add(`רונית ${i}`);
    add('Ron Gal');
    const found = await names('רון');
    expect([found[0], found.length]).toEqual(['Ron Gal', 8]);
  });
  it('the closest first, by name inside each part, and never more than 8', async () => {
    for (let i = 0; i < 9; i += 1) add(`Gil Kofirman ${i}`);
    add('Yam Ofir'); add('אופיר חדד'); add('Dan Ofir');
    const found = await names('ofir');
    expect(found.slice(0, 3)).toEqual(['Dan Ofir', 'Yam Ofir', 'אופיר חדד']);
    expect(found).toHaveLength(8);
  });
});

describe('nobody is opened by the other script', () => {
  const both = async () => [await names('Noga'), await names('נוגה')];
  it('waiting to be let in, left, or a test account', async () => {
    add('Noga Waiting', { approved: false }); add('Noga Left', { status: 'removed' }); add('Noga Test', { is_test_account: true });
    expect(await both()).toEqual([[], []]);
    // Staff: as today, everybody but who is waiting and who left.
    caller.isStaff = true;
    expect(await both()).toEqual([['Noga Test'], ['Noga Test']]);
  });
  it('who is waiting stays out also when the list of the waiting is not read', async () => {
    add('Noga Waiting', { approved: false });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    broken = (f) => f.some((x) => x.startsWith('approved='));
    expect(await both()).toEqual([[], []]);
  });
  it('a U21 runner is not found by an adult, nor an adult by them', async () => {
    const kid = add('Noga Young', { is_youth: true });
    add('Noga Adult');
    expect(await both()).toEqual([['Noga Adult'], ['Noga Adult']]);
    caller.athleteId = kid.id;
    expect(await both()).toEqual([['Noga Young'], ['Noga Young']]);
  });
  it('hidden people take no place in the 8', async () => {
    for (let i = 0; i < 12; i += 1) add(`Noga A${i}`, { is_test_account: true });
    add('Noga Zed');
    expect(await both()).toEqual([['Noga Zed'], ['Noga Zed']]);
  });
  it('the same fields, whichever is typed', async () => {
    add('Noga Demo', { email: 'x@example.com', phone: '0' });
    const [a, b] = [await people('noga'), await people('נוגה')];
    expect(a).toEqual(b);
    expect(Object.keys(a[0]).sort()).toEqual(['avatarUrl', 'id', 'lastRunId', 'name', 'pack']);
  });
});

describe('a read that failed is an error, not "nobody found"', () => {
  beforeEach(() => { add('Noga Demo'); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  it.each([['&part=people'], ['']])('the roster (%s); the next search reads it again', async (part) => {
    broken = (f) => f.includes('status=eq.active');
    expect((await ask('noga', part)).status).toBe(500);
    broken = null;
    expect(await names('noga')).toEqual(['Noga Demo']);
  });
  it('the rows read again by id', async () => {
    await names('noga');
    broken = (f) => f.some((x) => x.startsWith('id=in'));
    expect((await ask('nog')).status).toBe(500);
  });
});

describe('what a search reads', () => {
  it('typing a name: the roster once, then only the rows that answer', async () => {
    add('Noga Demo'); add('Other One');
    for (const q of ['no', 'nog', 'noga', 'נוגה']) expect(await names(q), q).toEqual(['Noga Demo']);
    expect(reads()).toEqual({ whole: 1, byId: 3 });
    expect(await names('xyz')).toEqual([]);
    expect(reads()).toEqual({ whole: 1, byId: 3 });
  });
  it('the two requests of one letter share the read', async () => {
    add('Noga Demo');
    await Promise.all([ask('noga'), ask('noga', '')]);
    expect(reads().whole).toBe(1);
  });
  it('who left, was renamed or was hidden since is shown as they are now', async () => {
    const [left, renamed, hidden] = [add('Noga Left'), add('Noga Renamed'), add('Noga Hidden')];
    add('Noga Stays');
    expect(await names('noga')).toHaveLength(4);
    left.status = 'removed'; renamed.name = 'Shira Renamed'; hidden.is_test_account = true;
    expect(await names('נוגה')).toEqual(['Noga Stays']);
  });
  it('somebody let in since is found within 20 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await names('noga')).toEqual([]);
    add('Noga New');
    vi.setSystemTime(Date.now() + 20_000);
    expect(await names('נוגה')).toEqual(['Noga New']);
  });
  it('more answers than are read by id: the whole roster, and nobody is missed', async () => {
    for (let i = 0; i < 70; i += 1) add(`Noga ${String(i).padStart(2, '0')}`, { is_test_account: i < 65 });
    await names('noga');
    expect(await names('נוגה')).toEqual(['Noga 65', 'Noga 66', 'Noga 67', 'Noga 68', 'Noga 69']);
    expect(reads()).toEqual({ whole: 2, byId: 0 });
  });
  it('a page of text is no name', async () => {
    add('Noga Demo');
    expect(await names('noga '.repeat(500))).toEqual([]);
    expect(reads().whole).toBe(0);
  });
});
