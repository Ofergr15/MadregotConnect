import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/members/search (round 11, task 308): find a teammate by first name, optionally in
 * one pack. Member-gated (401 / 403), rate-limited (429), never lists a pending applicant,
 * a test account or a non-active member, and answers only the teammate-safe fields.
 */

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
type Row = { role?: string; id: string; name: string; avatar_url: string | null; group_id: string | null; status: string; approved: boolean; is_test_account?: boolean; email?: string; phone?: string };
const ROSTER: Row[] = [
  { id: 'alon', name: 'Alon Lifshitz', avatar_url: 'a.png', group_id: P1, status: 'active', approved: true, email: 'alon@x.com', phone: '050' },
  { id: 'alona', name: 'Alona Cohen', avatar_url: null, group_id: P2, status: 'active', approved: true },
  { id: 'levi', name: 'Tal Alon', avatar_url: null, group_id: P1, status: 'active', approved: true },
  { id: 'pend', name: 'Alon Pending', avatar_url: null, group_id: P1, status: 'active', approved: false },
  { id: 'test', name: 'Alon Tester', avatar_url: null, group_id: P1, status: 'active', approved: true, is_test_account: true },
  { id: 'gone', name: 'Alon Removed', avatar_url: null, group_id: P1, status: 'removed', approved: true },
  { id: 'disc', name: 'Alon Disconnected', avatar_url: null, group_id: P1, status: 'disconnected', approved: true },
  { id: 'me', name: 'Ofer Me', avatar_url: null, group_id: P1, status: 'active', approved: true },
  { id: 'demo', name: 'Alon Demo', avatar_url: null, group_id: P2, status: 'active', approved: true, is_test_account: true },
  { id: 'coach', name: 'Dana Coach', avatar_url: null, group_id: P1, status: 'active', approved: true, role: 'coach' },
  { id: 'kid', name: 'Alon Kid', avatar_url: null, group_id: P2, status: 'active', approved: true },
];
const state = vi.hoisted(() => ({
  denied: null as Response | null,
  caller: { athleteId: 'me' as string | null, email: 'me@x.com', isStaff: false, isSuperUser: false },
}));

function from(table: string) {
  const f: Record<string, unknown> = {};
  const rows = (): unknown[] => {
    if (table === 'groups') return [{ id: P1, name: 'Pack A' }, { id: P2, name: 'Pack B' }];
    if (table !== 'athletes') return [];
    let r = ROSTER;
    for (const [k, v] of Object.entries(f)) r = r.filter((a) => (a as Record<string, unknown>)[k] === v);
    // The route selects narrow columns, but the mock hands back the whole row on purpose:
    // the answer must still carry no email or phone.
    return r;
  };
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'order', 'limit']) b[m] = () => b;
  b.eq = (k: string, v: unknown) => { f[k] = v; return b; };
  b.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
  return b;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
// The U21 youth read: 'kid' is a youth member, hidden from non-staff adults as in the members list.
vi.mock('@/lib/youth/world', async (o) => ({ ...(await o<object>()), youthAthleteIds: async () => ({ ids: new Set(['kid']), failed: false }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: state.denied, caller: state.caller }) }));

const { GET } = await import('@/app/api/members/search/route');
const { memberSearchLimiter, MEMBER_SEARCH_RATE, firstNameMatches } = await import('@/lib/members/search');
const call = (qs: string) => GET(new Request(`http://x/api/members/search?${qs}`));
const ids = async (qs: string) => ((await (await call(qs)).json()).members as Array<{ id: string }>).map((m) => m.id);

beforeEach(() => {
  memberSearchLimiter.reset();
  state.denied = null;
  state.caller = { athleteId: 'me', email: 'me@x.com', isStaff: false, isSuperUser: false };
});

describe('GET /api/members/search — gate', () => {
  it('401 without a session', async () => {
    state.denied = new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
    expect((await call('q=alon')).status).toBe(401);
  });

  it('403 for a session with no athlete row, and for a pending applicant', async () => {
    state.caller = { ...state.caller, athleteId: null };
    expect((await call('q=alon')).status).toBe(403);
    state.caller = { ...state.caller, athleteId: 'pend' };
    expect((await call('q=alon')).status).toBe(403);
  });

  it('staff pass without an athlete row', async () => {
    state.caller = { athleteId: null, email: 'coach@x.com', isStaff: true, isSuperUser: false };
    expect((await call('q=alon')).status).toBe(200);
  });

  it('429 with Retry-After once the caller passes the per-minute limit', async () => {
    for (let i = 0; i < MEMBER_SEARCH_RATE; i++) expect((await call('q=alon')).status).toBe(200);
    const res = await call('q=alon');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    // Another member has their own budget.
    state.caller = { ...state.caller, athleteId: 'alona' };
    expect((await call('q=alon')).status).toBe(200);
  });

  it('400 for a pack that is not an id', async () => {
    expect((await call('q=alon&pack=not-a-uuid')).status).toBe(400);
  });
});

describe('GET /api/members/search — answers', () => {
  it('matches the first name only, Latin and Hebrew', async () => {
    expect(await ids('q=alon')).toEqual(['alon', 'alona']); // not "Tal Alon"
    expect(await ids(`q=${encodeURIComponent('אלון')}`)).toContain('alon');
  });

  it('never lists pending applicants, test accounts, removed or disconnected members', async () => {
    const got = await ids('q=alon');
    for (const hidden of ['pend', 'test', 'gone', 'disc']) expect(got).not.toContain(hidden);
  });

  it('a test account still finds itself', async () => {
    state.caller = { ...state.caller, athleteId: 'test' };
    expect(await ids('q=alon')).toContain('test');
  });

  it('a test-account caller (App Review) finds no real member — only itself', async () => {
    state.caller = { ...state.caller, athleteId: 'test' };
    // Fellow test accounts stay hidden too (hiddenTestAccountsFor, unchanged): only itself.
    expect(await ids('q=alon')).toEqual(['test']);
    expect(await ids('q=ofer')).toEqual([]);
    expect(await ids(`q=alon&pack=${P1}`)).toEqual(['test']);
  });

  it('a youth runner: not found by a non-staff adult, found by staff; finds only themselves and staff', async () => {
    expect(await ids('q=alon')).toEqual(['alon', 'alona']);
    state.caller = { athleteId: null, email: 'coach@x.com', isStaff: true, isSuperUser: false };
    expect((await ids('q=alon')).sort()).toEqual(['alon', 'alona', 'demo', 'kid', 'test']);
    state.caller = { athleteId: 'test', email: 'coach@x.com', isStaff: true, isSuperUser: false };
    expect((await ids('q=alon')).sort()).toEqual(['alon', 'alona', 'demo', 'kid', 'test']);
    state.caller = { athleteId: 'kid', email: 'kid@x.com', isStaff: false, isSuperUser: false };
    expect(await ids('q=alon')).toEqual(['kid']);
    expect(await ids('q=dana')).toEqual(['coach']);
    expect(await ids(`q=alon&pack=${P1}`)).toEqual([]);
  });

  it('pack filter keeps only that pack', async () => {
    expect(await ids(`q=alon&pack=${P2}`)).toEqual(['alona']);
    expect(await ids(`q=alon&pack=${P1}`)).toEqual(['alon']);
  });

  it('answers only teammate-safe fields', async () => {
    const { members } = await (await call('q=alon')).json();
    expect(members[0]).toEqual({ id: 'alon', name: 'Alon Lifshitz', firstName: 'Alon', avatarUrl: 'a.png', pack: { id: P1, name: 'Pack A' } });
    for (const m of members) expect(Object.keys(m).sort()).toEqual(['avatarUrl', 'firstName', 'id', 'name', 'pack']);
  });

  it('a too-short query is an empty answer, not the roster', async () => {
    expect(await ids('q=a')).toEqual([]);
    expect(await ids('')).toEqual([]);
  });
});

describe('firstNameMatches', () => {
  it('a two-word query falls back to the whole name', () => {
    expect(firstNameMatches('Alon Lifshitz', 'alon lif')).toBe(true);
    expect(firstNameMatches('Tal Alon', 'alon')).toBe(false);
  });
});
