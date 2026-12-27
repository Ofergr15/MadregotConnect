// "View as": one row when a view starts (migration 465), whatever happens to the write. The real requireSession on an
// in-memory database; synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const [ADMIN, RUNNER, OTHER] = [id('ad'), id('aa'), id('bb')];
const [VIEW1, VIEW2] = [id('01'), id('02')];
const ATHLETES = ['id', 'name', 'email', 'role', 'extra_roles', 'status', 'approved', 'is_super_user', 'is_approver', 'is_core_runner', 'group_id', 'strava_athlete_id', 'created_at'];
const LOG = ['id', 'viewer_athlete_id', 'viewed_athlete_id', 'started_at'];
const state = vi.hoisted(() => ({ email: '', down: false, tries: 0, late: [] as Array<() => unknown>, inRequest: true }));
let mem: ReturnType<typeof createMemoryDb>;

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { email: state.email } }, error: null }) } }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: (t: string) => { if (t === 'view_as_log') state.tries++; return mem.client.from(t); } }),
}));
vi.mock('next/server', async (o) => ({
  ...(await o<typeof import('next/server')>()),
  after: (job: () => unknown) => { if (!state.inRequest) throw new Error('outside a request'); state.late.push(job); },
}));

const { clearSessionCache, requireSession } = await import('@/lib/auth-session');
const { forgetViews } = await import('@/lib/auth/view-as-log');

const tok = () => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.s-${state.email}`;
const read = (viewed: string | null, view: string | null = VIEW1, path = '/api/feed', method = 'GET') => requireSession(new Request(`https://x.test${path}`, {
  method, headers: { authorization: `Bearer ${tok()}`, ...(viewed ? { 'x-view-as': viewed } : {}), ...(view ? { 'x-view-as-id': view } : {}) },
}));
/** What runs after the responses were sent. */
const settle = async () => { while (state.late.length) await state.late.shift()!(); };
const rows = () => (mem.tables.view_as_log ?? []).map((r) => [r.viewer_athlete_id, r.viewed_athlete_id]);
const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

function setup(withTable = true) {
  mem = createMemoryDb({
    schema: { athletes: ATHLETES, ...(withTable ? { view_as_log: LOG } : {}) },
    fail: (q) => (state.down && q.table === 'view_as_log' ? { code: '57014', message: 'timeout for admin@example.test' } : null),
  });
  const person = (pid: string, email: string, extra: object = {}) => ({ id: pid, name: 'Somebody', email, role: 'runner', status: 'active', approved: true, is_super_user: false, ...extra });
  mem.tables.athletes.push(person(ADMIN, 'admin@example.test', { extra_roles: ['admin'] }), person(RUNNER, 'runner@example.test'), person(OTHER, 'other@example.test', { role: 'academy_coach' }));
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
  Object.assign(state, { email: 'admin@example.test', down: false, tries: 0, inRequest: true });
  state.late.length = 0;
  clearSessionCache(); forgetViews(); warn.mockClear(); setup();
});

const viewed = (r: Awaited<ReturnType<typeof read>>) => r.ok && [r.user.athleteId, r.user.viewingAsBy];

describe('a view starts', () => {
  it('one row: who looked, whose account; nothing else is written', async () => {
    expect(viewed(await read(RUNNER))).toEqual([RUNNER, 'admin@example.test']);
    await settle();
    expect(rows()).toEqual([[ADMIN, RUNNER]]);
    expect(Object.keys(mem.tables.view_as_log[0]).sort()).toEqual(expect.arrayContaining(['id', 'viewed_athlete_id', 'viewer_athlete_id']));
    expect(JSON.stringify(mem.tables.view_as_log)).not.toMatch(/example\.test|Somebody|feed/);
  });

  it('the requests after it, together or one by one, write nothing more', async () => {
    await Promise.all(['/api/auth/me', '/api/feed', '/api/athletes'].map((p) => read(RUNNER, VIEW1, p)));
    await settle();
    await read(RUNNER); await settle();
    expect(rows()).toHaveLength(1);
    expect(state.tries).toBe(1);
  });

  it('another server, that has not seen the view: still one row', async () => {
    await read(RUNNER); await settle();
    forgetViews();
    await read(RUNNER); await settle();
    expect(state.tries).toBe(2);
    expect(rows()).toHaveLength(1);
  });

  it('a new view of the same person, and a view of somebody else: a row each', async () => {
    await read(RUNNER); await read(RUNNER, VIEW2); await read(OTHER, VIEW2);
    await settle();
    expect(rows()).toEqual([[ADMIN, RUNNER], [ADMIN, RUNNER], [ADMIN, OTHER]]);
  });

  it('no view id, or a bad one: it is recorded too, once an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:05:00Z') });
    try {
      await read(RUNNER, null); await read(RUNNER, 'not-an-id'); await settle();
      expect(rows()).toHaveLength(1);
      vi.setSystemTime(new Date('2026-12-24T11:05:00Z'));
      await read(RUNNER, null); await settle();
      expect(rows()).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });
});

describe('the write can not be done: the view opens as before', () => {
  it('no table yet: one log line with no personal data, and it is not tried again', async () => {
    setup(false);
    for (let i = 0; i < 3; i++) { expect(viewed(await read(RUNNER))).toEqual([RUNNER, 'admin@example.test']); await settle(); }
    expect(state.tries).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).not.toMatch(/example\.test|Somebody|0000-4000/);
  });

  it('a failed write: one log line, and the next request of the view writes the row', async () => {
    state.down = true;
    expect(viewed(await read(RUNNER))).toEqual([RUNNER, 'admin@example.test']); await settle();
    await read(RUNNER); await settle();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).not.toMatch(/example\.test/);
    state.down = false;
    await read(RUNNER); await settle();
    expect(rows()).toHaveLength(1);
  });

  it('it keeps failing: three tries, no more', async () => {
    state.down = true;
    for (let i = 0; i < 6; i++) { expect((await read(RUNNER)).ok).toBe(true); await settle(); }
    expect(state.tries).toBe(3);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('outside a request (no "after"): written at once', async () => {
    state.inRequest = false;
    expect((await read(RUNNER)).ok).toBe(true);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
  });
});

describe('nothing is written', () => {
  it.each(['runner@example.test', 'other@example.test'])('for %s, who may not view: the header still means nothing', async (email) => {
    state.email = email;
    const r = await read(ADMIN);
    expect(viewed(r)).toEqual([email.startsWith('runner') ? RUNNER : OTHER, undefined]);
    await settle();
    expect([rows(), state.tries]).toEqual([[], 0]);
  });

  it('for an admin as themselves, a refused write, an unknown account, and the paths a view does not reach', async () => {
    await read(null); await read(ADMIN);
    expect((await read(RUNNER, VIEW1, '/api/feed/like', 'POST')).ok).toBe(false);
    expect((await read(id('ff'))).ok).toBe(false);
    await read(RUNNER, VIEW1, '/api/admin/view-as');
    await settle();
    expect([rows(), state.tries]).toEqual([[], 0]);
  });
});
