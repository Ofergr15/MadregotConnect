import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

/** PATCH /api/feed/items/:id, `hiddenChange`: applied to the stored list, never over what somebody wrote meanwhile. Synthetic data only. */
const POST = '00000000-0000-4000-8000-000000000011';
let db: ReturnType<typeof createMemoryDb>;
let user = { athleteId: 'me', groupId: null, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
let meanwhile: Array<() => void> = [];
let writes = 0;
let fail: (q: { table: string; op: string }) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }), requireAthlete: async () => ({ ok: true, user }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), hiddenFromCaller: async () => false }));
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({ ...(await orig<object>()), isTestCaller: async () => false }));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/feed/only-me', async (orig) => ({ ...(await orig<object>()), onlyMeOn: async () => false, withoutOnlyMeCards: async (_db: unknown, _u: unknown, rows: unknown[]) => rows }));
vi.mock('@/lib/activities/strength-feed', async (orig) => ({ ...(await orig<object>()), strengthForFeed: async (_db: unknown, items: unknown[]) => items }));
vi.mock('@/lib/feed/project', async (orig) => ({ ...(await orig<object>()), FEED_SELECT: '*', projectFeedItem: (r: { id: string; payload: unknown }) => ({ id: r.id, payload: r.payload }) }));
const { GET, PATCH } = await import('@/app/api/feed/items/[id]/route');

const at = { params: Promise.resolve({ id: POST }) };
const save = async (body: object) => {
  const res = await PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }), at);
  return { status: res.status, body: await res.json() };
};
const row = () => db.tables.feed_items[0] as { payload: Record<string, unknown> | null; body: string | null; deleted_at: string | null };
const stored = () => row().payload?.hiddenFields;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  user = { ...user, athleteId: 'me' }; meanwhile = []; writes = 0; fail = () => false;
  db = createMemoryDb({
    schema: Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)])),
    // What somebody else writes between this request's read and its write.
    fail: (q) => {
      if (q.table === 'feed_items' && q.op === 'update') { writes += 1; meanwhile.shift()?.(); }
      return fail(q) ? { code: '57014', message: 'timeout' } : null;
    },
  });
  db.tables.feed_items.push({ id: POST, type: 'activity', author_athlete_id: 'me', body: 'words', payload: { tag: 'easy', hiddenFields: ['calories', 'cadence_of_tomorrow'] }, media: null, activity_id: null, visibility: 'club', deleted_at: null, occurred_at: '2026-12-01T08:00:00Z' });
});

describe('the change on the stored list', () => {
  it('hides and shows; a stored value this server does not know, the tag and the words stay; the answer has the final list', async () => {
    const r = await save({ hiddenChange: { hide: ['heart_rate'], show: ['calories'] } });
    expect(r).toMatchObject({ status: 200, body: { hiddenFields: ['cadence_of_tomorrow', 'heart_rate'], item: { id: POST, hiddenChangeKnown: true } } });
    expect(row()).toMatchObject({ body: 'words', payload: { tag: 'easy', hiddenFields: ['cadence_of_tomorrow', 'heart_rate'] } });
  });
  it('pace is no longer hideable: a change that hides it is dropped on write (31.12.2026)', async () => {
    const r = await save({ hiddenChange: { hide: ['pace', 'heart_rate'] } });
    expect(r.body.hiddenFields).toEqual(['calories', 'cadence_of_tomorrow', 'heart_rate']);
    expect(stored()).not.toContain('pace');
  });
  it('the same save again changes nothing', async () => {
    await save({ hiddenChange: { hide: ['heart_rate', 'heart_rate'] } });
    expect((await save({ hiddenChange: { hide: ['heart_rate'], show: ['power'] } })).body.hiddenFields).toEqual(['calories', 'cadence_of_tomorrow', 'heart_rate']);
  });
  it.each([[null], [{}], [{ hiddenFields: null, tag: 'x' }]])('a post with no list yet: %j', async (payload) => {
    row().payload = payload;
    expect((await save({ hiddenChange: { hide: ['heart_rate'] } })).body.hiddenFields).toEqual(['heart_rate']);
    expect(row().payload).toEqual({ ...payload, hiddenFields: ['heart_rate'] });
  });
  it('with a tag and words, in the same write', async () => {
    await save({ hiddenChange: { show: ['calories'] }, tag: 'long', body: 'new' });
    expect([row(), writes]).toMatchObject([{ body: 'new', payload: { tag: 'long', hiddenFields: ['cadence_of_tomorrow'] } }, 1]);
  });
});

describe('somebody else saved meanwhile', () => {
  const hides = (v: string) => () => { row().payload = { ...row().payload, hiddenFields: [...(stored() as string[]), v] }; };
  it('once: both stay', async () => {
    meanwhile = [hides('heart_rate')];
    expect((await save({ hiddenChange: { hide: ['power'] } })).body.hiddenFields).toEqual(['calories', 'cadence_of_tomorrow', 'heart_rate', 'power']);
    expect(writes).toBe(2);
  });
  it('another key of the post: it stays', async () => {
    meanwhile = [() => { row().payload = { ...row().payload, tag: 'theirs' }; }];
    await save({ hiddenChange: { hide: ['heart_rate'] } });
    expect(row().payload).toMatchObject({ tag: 'theirs', hiddenFields: expect.arrayContaining(['heart_rate']) });
  });
  it('twice: 409, and what they saved is there', async () => {
    meanwhile = [hides('heart_rate'), hides('power')];
    expect(await save({ hiddenChange: { hide: ['pace'] }, body: 'new' })).toMatchObject({ status: 409, body: { code: 'conflict' } });
    expect([stored(), row().body, writes]).toEqual([['calories', 'cadence_of_tomorrow', 'heart_rate', 'power'], 'words', 2]);
  });
  it('the post was deleted: 404, and it is not written', async () => {
    meanwhile = [() => { row().deleted_at = '2026-12-02T00:00:00Z'; }];
    expect((await save({ hiddenChange: { hide: ['pace'] } })).status).toBe(404);
    expect(stored()).not.toContain('pace');
  });
  it('a write that failed is a failure, not "changed meanwhile"', async () => {
    fail = (q) => q.table === 'feed_items' && q.op === 'update';
    expect((await save({ hiddenChange: { hide: ['pace'] } })).status).toBe(500);
    expect(writes).toBe(1);
  });
});

describe('refused, and nothing is written', () => {
  it('both fields', async () => {
    expect(await save({ hiddenChange: { hide: ['pace'] }, hiddenFields: [], activityName: 'x' })).toMatchObject({ status: 400, body: { code: 'hidden_both' } });
    expect(writes).toBe(0);
  });
  it.each([[null], ['pace'], [['pace']], [{}], [{ hide: [], show: [] }], [{ hide: 'pace' }], [{ hide: ['cadence'] }], [{ hide: ['pace'], show: [1] }], [{ hide: ['pace'], show: ['pace'] }]])('%j', async (hiddenChange) => {
    expect(await save({ hiddenChange, body: 'new' })).toMatchObject({ status: 400, body: { code: 'bad_request' } });
    expect(writes).toBe(0);
  });
  it('somebody else, staff too', async () => {
    user = { ...user, athleteId: 'coach', isStaff: true };
    expect((await save({ hiddenChange: { hide: ['pace'] } })).status).toBe(403);
    expect(writes).toBe(0);
  });
});

describe('older apps, and how an app knows', () => {
  it('`hiddenFields` replaces the list as before, and its answer has no list beside the item', async () => {
    const r = await save({ hiddenFields: ['power', 'cadence'] });
    expect([r.status, stored(), 'hiddenFields' in r.body]).toEqual([200, ['power'], false]);
  });
  it('the author reads that the server knows it, and nobody else does', async () => {
    const read = async () => (await (await GET(new Request('http://x'), at)).json()).item;
    expect(await read()).toMatchObject({ hiddenChangeKnown: true });
    user = { ...user, athleteId: 'mate' };
    expect(await read()).not.toHaveProperty('hiddenChangeKnown');
  });
});
