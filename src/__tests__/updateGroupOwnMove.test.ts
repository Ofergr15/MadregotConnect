import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R131-02: an approved member who changes their own pack goes through the shared move (lib/groups/write-pack-move.ts):
 * a history row, no change left waiting for Saturday, nobody told and nothing sent to a watch. Synthetic rows only.
 */
type Row = Record<string, unknown>;
let tables: Record<string, Row[]> = {};
let writes: Array<{ table: string; kind: 'update' | 'insert'; values: unknown; hit: boolean }> = [];
let failHistoryRead = false;
/** Only the count before the write fails, or only the write. */
let failHistoryCount: 'error' | 'no count' | null = null;
let failHistoryInsert = false;
/** Runs once, right before the next update of `athletes`. */
let meanwhile: (() => void) | null = null;
const pending: Array<Promise<unknown>> = [];

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()), resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => { pending.push(Promise.resolve(fn())); } }));
const syncClubFollows = vi.fn(async () => {});
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows }));
const notifyAthlete = vi.fn(async () => {});
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<typeof import('@/lib/push')>()), notifyAthlete }));
const deliverWeek = vi.fn();
vi.mock('@/lib/watch', async (orig) => ({ ...(await orig<typeof import('@/lib/watch')>()), deliverWeek }));
const syncGroupChats = vi.fn(async () => {});
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats }));

function from(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let added: Row[] | null = null;
  let head = false;
  const run = () => {
    if (table === 'athlete_pack_history' && failHistoryRead && !added) return { data: null, count: null, error: { code: '57014', message: 'timeout' } };
    if (table === 'athlete_pack_history' && head && failHistoryCount) return { data: null, count: null, error: failHistoryCount === 'error' ? { code: '57014', message: 'timeout' } : null };
    if (added && failHistoryInsert && table === 'athlete_pack_history') return { data: null, error: { code: '23503', message: 'refused' } };
    if (added) {
      (tables[table] ??= []).push(...added);
      writes.push({ table, kind: 'insert', values: added, hit: true });
      return { data: added, error: null };
    }
    if (patch && table === 'athletes' && meanwhile) { const f = meanwhile; meanwhile = null; f(); }
    const found = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    if (patch) { found.forEach((r) => Object.assign(r, patch)); writes.push({ table, kind: 'update', values: patch, hit: found.length > 0 }); }
    return { data: found.map((r) => ({ ...r })), count: found.length, error: null };
  };
  const one = () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; };
  const chain: Record<string, unknown> = {
    select: (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return chain; },
    update: (v: Row) => { patch = v; return chain; },
    insert: (v: Row | Row[]) => { added = [v].flat(); return chain; },
    eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return chain; },
    is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return chain; },
    in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return chain; },
    // The one .or() on this path: NOT_REMOVED (lib/auth/account-inactive).
    or: () => { filters.push((r) => r.status !== 'removed'); return chain; },
    maybeSingle: async () => one(),
    single: async () => one(),
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
  };
  return chain;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));

const { COACH_ID } = await import('@/lib/constants');
const { israelToday } = await import('@/lib/utils');
const { POST } = await import('@/app/api/athletes/update-group/route');

const member = () => tables.athletes[0];
const history = () => tables.athlete_pack_history.map(({ group_id, from_date, changed_by }) => ({ group_id, from_date, changed_by }));
const signedIn = (athleteId: string, isStaff = false) => resolveVerifiedCaller.mockResolvedValue({
  denied: null,
  caller: { email: `${athleteId}@x`, athleteId, isSuperUser: false, canApprove: false, isStaff, role: isStaff ? 'coach' : 'runner', isCoreRunner: false },
});
async function change(body: Row) {
  const res = await POST(new Request('http://x/api/athletes/update-group', { method: 'POST', body: JSON.stringify({ email: 'm@x', ...body }) }) as never);
  await Promise.all(pending.splice(0));
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  tables = {
    athletes: [{ id: 'm', name: 'M', email: 'm@x', coach_id: COACH_ID, status: 'active', approved: true, group_id: 'g1', pending_group_id: 'g3', pending_group_from: '2026-12-26' }],
    athlete_pack_history: [],
  };
  writes = []; failHistoryRead = false; failHistoryCount = null; failHistoryInsert = false; meanwhile = null;
  vi.clearAllMocks();
  signedIn('m');
});

describe('update-group: an approved member changes their own pack', () => {
  it('writes the move, its history and the other fields, and cancels the change for Saturday', async () => {
    const r = await change({ groupId: 'g2', weekStartDay: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, athlete: { id: 'm', group_id: 'g2' } });
    expect(member()).toMatchObject({ group_id: 'g2', week_start_day: 1, pending_group_id: null, pending_group_from: null, status: 'active' });
    expect(history()).toEqual([
      { group_id: 'g1', from_date: '2000-01-01', changed_by: 'seed' },
      { group_id: 'g2', from_date: israelToday(), changed_by: 'self' },
    ]);
    expect(writes.filter((w) => w.table === 'athletes')).toHaveLength(1);
    expect(writes[0].values).not.toHaveProperty('status');
    expect(syncClubFollows).toHaveBeenCalledTimes(1);
  });

  it('sends nothing: no notification, nothing to the watch', async () => {
    await change({ groupId: 'g2' });
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(deliverWeek).not.toHaveBeenCalled();
    expect(syncGroupChats).toHaveBeenCalledWith(expect.anything(), ['g1', 'g2'], { moved: expect.any(String) });
  });

  it('the pack they are in already: no move, no history, and the change for Saturday stays', async () => {
    const r = await change({ groupId: 'g1' });
    expect(r.status).toBe(200);
    expect(member()).toMatchObject({ group_id: 'g1', pending_group_id: 'g3' });
    expect(history()).toEqual([]);
    expect(writes.every((w) => !('group_id' in (w.values as Row)))).toBe(true);
  });

  it('a history that cannot be read: 500 and nothing is written', async () => {
    failHistoryRead = true;
    expect((await change({ groupId: 'g2', weekStartDay: 1 })).status).toBe(500);
    expect(writes).toEqual([]);
    expect(member()).toMatchObject({ group_id: 'g1', pending_group_id: 'g3' });
  });

  it.each(['error', 'no count'] as const)('the rows they have were not counted (%s): moved, no second row from the beginning, and it is logged', async (how) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    tables.athlete_pack_history = [
      { athlete_id: 'm', group_id: 'g3', from_date: '2000-01-01', changed_by: 'seed' },
      { athlete_id: 'm', group_id: 'g1', from_date: '2026-11-01', changed_by: 'coach' },
    ];
    const before = history();
    failHistoryCount = how;
    expect((await change({ groupId: 'g2' })).status).toBe(200);
    expect(member().group_id).toBe('g2');
    expect(history()).toEqual(before);
    expect(warn.mock.calls.flat().join()).toContain('pack-history');
    warn.mockRestore();
  });

  it('a history row that was refused: moved, and it is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    failHistoryInsert = true;
    expect((await change({ groupId: 'g2' })).status).toBe(200);
    expect(member().group_id).toBe('g2');
    expect(warn.mock.calls.flat().join()).toContain('pack-history');
    warn.mockRestore();
  });

  it('a coach moved them meanwhile: 409, and the coach’s move stands', async () => {
    meanwhile = () => { member().group_id = 'g3'; };
    const r = await change({ groupId: 'g2' });
    expect([r.status, r.body.code]).toEqual([409, 'conflict']);
    expect(member().group_id).toBe('g3');
    expect(history()).toEqual([]);
  });

  it.each([['another pack', 'g2'], ['the pack they are in', 'g1']])('staff removed them meanwhile, %s: refused, nothing written', async (_n, groupId) => {
    meanwhile = () => { member().status = 'removed'; };
    const r = await change({ groupId, weekStartDay: 1 });
    expect([r.status, r.body.code]).toEqual([403, 'account_not_active']);
    expect(member()).toMatchObject({ status: 'removed', group_id: 'g1' });
    expect(member().week_start_day).toBeUndefined();
    expect(history()).toEqual([]);
  });

  it('the same change twice at once: both succeed, one history', async () => {
    meanwhile = () => { member().group_id = 'g2'; };
    expect((await change({ groupId: 'g2' })).status).toBe(200);
    expect(history()).toEqual([]);
  });

  it('someone in the academy with no club pack: the first pack starts today, and nothing else about them changes', async () => {
    Object.assign(member(), { group_id: null, is_academy: true, pending_group_id: null, pending_group_from: null });
    expect((await change({ groupId: 'g2' })).status).toBe(200);
    expect(member()).toMatchObject({ group_id: 'g2', is_academy: true });
    expect(history()).toEqual([{ group_id: 'g2', from_date: israelToday(), changed_by: 'self' }]);
  });
});

describe('update-group: everybody else as before', () => {
  it.each([{ status: 'invited', approved: false }, { status: 'invited', approved: true }, { status: 'active', approved: false }])('%o: only the row', async (state) => {
    Object.assign(member(), state);
    expect((await change({ groupId: 'g2' })).status).toBe(200);
    expect(member()).toMatchObject({ group_id: 'g2', pending_group_id: 'g3' });
    expect(history()).toEqual([]);
  });

  it.each([null, 'another'])('an approved member whose row has coach_id %o is not locked out: only the row, as before', async (coach_id) => {
    Object.assign(member(), { coach_id });
    const r = await change({ groupId: 'g2', weekStartDay: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, athlete: { group_id: 'g2' } });
    expect(member()).toMatchObject({ group_id: 'g2', week_start_day: 1, status: 'active' });
    expect(history()).toEqual([]);
  });

  it('staff acting for a member: only the row, and the member is not told', async () => {
    signedIn('coach', true);
    expect((await change({ groupId: 'g2' })).status).toBe(200);
    expect(member().group_id).toBe('g2');
    expect(history()).toEqual([]);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });

  it('another member is refused', async () => {
    signedIn('other');
    expect((await change({ groupId: 'g2' })).status).toBe(403);
    expect(writes).toEqual([]);
  });
});
