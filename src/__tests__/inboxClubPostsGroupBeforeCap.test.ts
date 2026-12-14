import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/notifications/inbox: the club tab's posts are filtered by the caller's group
 * BEFORE the cap of 20, not after it. The cap used to apply to the read and the group filter
 * to what it returned, so a week where other groups posted 20+ times left a member with none
 * of their own group's posts (and none of the club-wide ones older than those 20).
 */

const h = vi.hoisted(() => ({
  posts: [] as Array<{ id: string; body: string; occurred_at: string; group_id: string | null }>,
  feedReads: [] as Array<{ limit: number; or: string | null; isGroupNull: boolean }>,
}));

vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>(), sees: () => true }),
  isTestCaller: async () => false,
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ID, isStaff: false, isSuperUser: false } }),
}));
vi.mock('@/lib/notifications/read-sync', async (orig) => ({
  ...(await orig<typeof import('@/lib/notifications/read-sync')>()),
  readStateIfOn: async () => null,
}));

// A feed_items read that honours the filters the route sends (group `or`, `is group_id null`,
// order by occurred_at desc, limit), like PostgREST would.
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const st = { limit: Infinity, or: null as string | null, isGroupNull: false };
      const q: any = {};
      for (const m of ['select', 'eq', 'not', 'gte', 'order', 'in', 'returns']) q[m] = () => q;
      q.or = (c: string) => { if (table === 'feed_items') st.or = c; return q; };
      q.is = (col: string, v: unknown) => { if (col === 'group_id' && v === null) st.isGroupNull = true; return q; };
      q.limit = (n: number) => { st.limit = n; return q; };
      const result = (): Promise<unknown> => {
        if (table === 'athletes') {
          return Promise.resolve({ data: { group_id: 'g1', role: 'runner', is_academy: false, last_seen_at: null, notification_prefs: null }, error: null });
        }
        if (table === 'feed_items') {
          h.feedReads.push({ ...st });
          let rows = [...h.posts].sort((x, y) => y.occurred_at.localeCompare(x.occurred_at));
          if (st.or) {
            const g = /group_id\.eq\.([^,)]+)/.exec(st.or)?.[1];
            rows = rows.filter((p) => p.group_id === null || p.group_id === g);
          } else if (st.isGroupNull) rows = rows.filter((p) => p.group_id === null);
          return Promise.resolve({ data: rows.slice(0, st.limit), error: null });
        }
        return Promise.resolve({ data: [], error: null });
      };
      q.maybeSingle = () => result();
      q.then = (ok: any, ko: any) => result().then(ok, ko);
      return q;
    },
  }),
}));

const { GET } = await import('@/app/api/notifications/inbox/route');
const ID = '11111111-1111-4111-8111-111111111111';
const req = () => new Request(`http://x/api/notifications/inbox?athleteId=${ID}`);
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const post = (id: string, minutesAgo: number, group_id: string | null) => ({ id, body: `Post ${id}`, occurred_at: at(minutesAgo), group_id });
const clubPostIds = async () =>
  ((await (await GET(req())).json()).items as Array<{ kind: string; id: string }>)
    .filter((i) => i.kind === 'club_post').map((i) => i.id);

beforeEach(() => { h.posts = []; h.feedReads = []; });

describe('inbox club posts: group filter before the cap', () => {
  it('30 newer posts from another group do not hide the caller’s own 3 or the club-wide 2', async () => {
    for (let i = 0; i < 30; i++) h.posts.push(post(`other-${i}`, i + 1, 'g2'));
    h.posts.push(post('mine-1', 100, 'g1'), post('mine-2', 110, 'g1'), post('mine-3', 120, 'g1'));
    h.posts.push(post('all-1', 105, null), post('all-2', 130, null));

    const ids = await clubPostIds();
    expect(ids.sort()).toEqual(['post:all-1', 'post:all-2', 'post:mine-1', 'post:mine-2', 'post:mine-3']);
    expect(h.feedReads).toHaveLength(1); // under the wide scan: no second read
  });

  it('still caps at 20, newest first, after filtering', async () => {
    for (let i = 0; i < 25; i++) h.posts.push(post(`mine-${i}`, i + 1, 'g1'));
    for (let i = 0; i < 10; i++) h.posts.push(post(`other-${i}`, i + 1, 'g3'));
    const ids = await clubPostIds();
    expect(ids).toHaveLength(20);
    expect(ids).toContain('post:mine-0');
    expect(ids).not.toContain('post:mine-20');
    expect(ids.some((id) => id.startsWith('post:other'))).toBe(false);
  });

  it('when even the wide read is all other groups, a group-filtered read fills the tab', async () => {
    for (let i = 0; i < 150; i++) h.posts.push(post(`other-${i}`, i + 1, 'g2'));
    h.posts.push(post('mine-old', 1000, 'g1'), post('all-old', 1100, null));

    const ids = await clubPostIds();
    expect(ids.sort()).toEqual(['post:all-old', 'post:mine-old']);
    expect(h.feedReads).toHaveLength(2);
    expect(h.feedReads[1]).toMatchObject({ limit: 20, or: 'group_id.is.null,group_id.eq.g1' });
  });
});
