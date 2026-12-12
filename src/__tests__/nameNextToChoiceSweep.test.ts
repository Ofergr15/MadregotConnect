import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Round 8, task 213 — routes that put a name next to something a person chose or did:
 *   - GET /api/activities/[id]/kudos had no gate: anyone with a run id got the kudos givers' names.
 *   - /api/club/champions and /api/groups/leaderboard ignored athletes.leaderboard_opt_out (195).
 */
const h = vi.hoisted(() => ({
  denied: null as Response | null,
  caller: { athleteId: 'me', isStaff: false, isSuperUser: false } as Record<string, unknown>,
  rows: [] as Array<Record<string, unknown>>,
}));
let db: ReturnType<typeof createMemoryDb>;

vi.mock('@/lib/athletes/test-caller-scope', () => ({
  // Not what these tests are about: no test-account caller here (App Review gate, test-caller-scope).
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>(), sees: () => true }),
  isTestCaller: async () => false,
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: h.denied, caller: h.caller }),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/feed/likes', () => ({ feedItemForActivity: async () => ({ id: 'fi' }) }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set(), hiddenTestAccountsFor: () => new Set() }));
vi.mock('@/lib/champions/server', () => ({ readResults: async () => ({ ready: true, rows: h.rows }), readSuggestions: async () => [] }));

const { leaderboardOptOutIds } = await import('@/lib/records/opt-out');
const { GET: kudosGet } = await import('@/app/api/activities/[id]/kudos/route');
const { GET: championsGet } = await import('@/app/api/club/champions/route');

function seed(withOptOut = true) {
  db = createMemoryDb({
    schema: {
      athletes: withOptOut ? ['id', 'name', 'avatar_url', 'leaderboard_opt_out'] : ['id', 'name', 'avatar_url'],
      feed_items: ['id', 'like_count'],
      feed_likes: ['feed_item_id', 'athlete_id', 'created_at'],
    },
  });
  db.tables.athletes.push(
    { id: 'a', name: 'Eylon', avatar_url: null, ...(withOptOut ? { leaderboard_opt_out: false } : {}) },
    { id: 'b', name: 'Asaf', avatar_url: null, ...(withOptOut ? { leaderboard_opt_out: true } : {}) },
    { id: 'me', name: 'Sahar', avatar_url: null, ...(withOptOut ? { leaderboard_opt_out: true } : {}) },
  );
}

beforeEach(() => {
  seed();
  h.denied = null;
  h.caller = { athleteId: 'me', isStaff: false, isSuperUser: false };
});

describe('leaderboardOptOutIds', () => {
  it('the opted-out ids, limited to the ids asked', async () => {
    expect([...(await leaderboardOptOutIds(db.client as never))].sort()).toEqual(['b', 'me']);
    expect([...(await leaderboardOptOutIds(db.client as never, ['a', 'b']))]).toEqual(['b']);
    expect((await leaderboardOptOutIds(db.client as never, [])).size).toBe(0);
  });
  it('migration 195 missing: nobody opted out, no error', async () => {
    seed(false);
    expect((await leaderboardOptOutIds(db.client as never)).size).toBe(0);
  });
});

describe('GET /api/activities/[id]/kudos', () => {
  const call = () => kudosGet(new Request('http://x/api/activities/r1/kudos?athleteId=a'), { params: Promise.resolve({ id: 'r1' }) }).then((r) => r.json());
  beforeEach(() => {
    // A tiny fake: the route reads the counter and the likes joined to athletes (an embed).
    const likes = [
      { feed_item_id: 'fi', created_at: '2026-11-01T08:01:00Z', athletes: { id: 'b', name: 'Asaf', avatar_url: null } },
      { feed_item_id: 'fi', created_at: '2026-11-01T08:00:00Z', athletes: { id: 'a', name: 'Eylon', avatar_url: null } },
    ];
    const fake = {
      from: (table: string) => {
        const q: any = {
          select: () => q, eq: () => q, order: () => q, in: () => q,
          limit: async () => ({ data: likes, error: null }),
          // the exact "given by me" lookup (task 257, lib/feed/interaction-counts)
          then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: likes, error: null }).then(resolve),
          maybeSingle: async () => ({ data: table === 'feed_items' ? { like_count: 2 } : null, error: null }),
        };
        return q;
      },
    };
    db = { ...db, client: fake as never };
  });
  it('no verified session: the count only, no names', async () => {
    h.denied = new Response(null, { status: 401 });
    const body = await call();
    expect(body).toMatchObject({ count: 2, givenByMe: false, givers: [] });
    expect(JSON.stringify(body)).not.toMatch(/Eylon|Asaf/);
  });
  it('a signed-in member: names as before', async () => {
    const body = await call();
    expect(body.count).toBe(2);
    expect(body.givers.map((g: { name: string }) => g.name).sort()).toEqual(['Asaf', 'Eylon']);
    expect(body.givenByMe).toBe(true);
  });
});

describe('GET /api/club/champions honours the opt-out', () => {
  const result = (athleteId: string, name: string, seconds: number) => ({
    id: `r-${athleteId}`, athleteId, name, avatarUrl: null, gender: 'male', pack: 1, distance: '10k', seconds, raceName: 'x', raceDate: '2026-10-01',
  });
  beforeEach(() => { h.rows = [result('a', 'Eylon', 2400), result('b', 'Asaf', 2300), result('me', 'Sahar', 2350)]; });
  it('an opted-out runner is off the board for others, still on it for themselves', async () => {
    const body = await (await championsGet(new Request('http://x/api/club/champions'))).json();
    const text = JSON.stringify(body.boards);
    expect(text).not.toContain('Asaf');
    expect(text).toContain('Eylon');
    expect(text).toContain('Sahar'); // the caller, opted out, sees their own row
  });
});

describe('GET /api/groups/leaderboard reads the opt-out', () => {
  const src = readFileSync('src/app/api/groups/leaderboard/route.ts', 'utf8');
  it('every flat ranking is built from the opted-out-free list', () => {
    expect(src).toMatch(/const optedOut = await leaderboardOptOutIds\(supabase, athleteIds\);/);
    for (const name of ['leaderboard', 'leaderboardByStreak', 'leaderboardByRuns', 'leaderboardMonthly', 'leaderboardByEvents']) {
      expect(src).toMatch(new RegExp(`const ${name} = ranked\\b`));
    }
  });
});
