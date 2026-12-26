// Row 86: "members can find me" is off, and somebody types the name (switch `search_hides_unlisted`). Both searches; synthetic people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
let caller: { athleteId: string | null; email: string; isStaff: boolean; isSuperUser: boolean };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/youth/world', async (o) => ({ ...(await o<object>()), youthAthleteIds: async () => ({ ids: new Set(), failed: false }) }));

const { GET: search } = await import('@/app/api/search/route');
const { GET: members } = await import('@/app/api/members/search/route');
const { memberSearchLimiter } = await import('@/lib/members/search');

const as = (athleteId: string | null, isStaff = false) => { caller = { athleteId, email: `${athleteId}@x`, isStaff, isSuperUser: false }; };
const ROUTES: Array<[string, () => Promise<Response>]> = [
  ['the search', () => search(new Request('http://x/api/search?q=alon&part=people'))],
  ['the teammate finder', () => members(new Request('http://x/api/members/search?q=alon'))],
];
const found = async (go: () => Promise<Response>) => ((await (await go()).json()).members as Array<{ id: string }>).map((m) => m.id).sort();
const on = () => db.tables.feature_enablements.push({ feature: 'search_hides_unlisted', scope_type: 'club', scope_id: '*', enabled: true });

beforeEach(() => {
  memberSearchLimiter.reset();
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'avatar_url', 'group_id', 'status', 'approved', 'is_test_account', 'discoverable', 'is_youth', 'role'],
    groups: ['id', 'name'], athlete_follows: ['follower_id', 'followee_id'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
  } });
  for (const [id, name, discoverable] of [['open', 'Alon Open', true], ['old', 'Alon Neverasked', null], ['shy', 'Alon Shy', false], ['me', 'Dana Me', true]] as const) {
    db.tables.athletes.push({ id, name, avatar_url: null, group_id: null, status: 'active', approved: true, is_test_account: false, discoverable, is_youth: false, role: 'athlete' });
  }
  as('me');
});

describe.each(ROUTES)('%s', (_n, go) => {
  it('off: found, as before', async () => { expect(await found(go)).toEqual(['old', 'open', 'shy']); });

  it('on: not found; whoever never answered still is', async () => { on(); expect(await found(go)).toEqual(['old', 'open']); });

  it('on: staff and they themselves still find them; a follower does not, for the daily job makes everybody one', async () => {
    on();
    as('coach', true); expect(await found(go)).toContain('shy');
    as('shy'); expect(await found(go)).toContain('shy');
    as('me'); db.tables.athlete_follows.push({ follower_id: 'me', followee_id: 'shy' });
    expect(await found(go)).toEqual(['old', 'open']);
  });

  it('on: who asked could not be read: an error, never their name', async () => {
    on(); vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => {
      const q = from(t) as never as Record<string, (...a: unknown[]) => unknown>;
      const eq = q.eq.bind(q);
      q.eq = (c, v) => { const r = eq(c, v); if (c === 'discoverable') Object.assign(r as object, { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) }); return r; };
      return q;
    }) as never;
    expect((await go()).status).toBe(500);
  });
});
