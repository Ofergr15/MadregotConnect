import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { parseAssign } from '@/lib/packs/leader-assign';

/**
 * POST /api/packs/:id/leaders (set 13.12, r-pack-leader-empty's staff path, flag pack_leader_status):
 * an admin adds / removes one leader in pack_leaders, one log line per change; other staff and a runner — a leader included — cannot; flag off is 404;
 * only an active club member can lead; the answer is the pack's leaders by name.
 */

const PACK = uid(), OTHER_PACK = uid(), RUNNER = uid(), LEADER = uid(), STAFF = uid(), INVITED = uid(), OUTSIDER = uid();

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; viewingAsBy?: string; role?: string };
const caller: { current: Caller } = { current: { athleteId: STAFF, isStaff: true, isSuperUser: false, role: 'admin' } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async (r: Request) => {
    if (!r.headers.get('authorization')) return { denied: new Response('{}', { status: 401 }), caller: {} };
    const c = { email: 'x', canApprove: false, role: 'coach', isCoreRunner: false, ...caller.current };
    return c.isStaff || c.isSuperUser
      ? { denied: null, caller: c }
      : { denied: new Response(JSON.stringify({ code: 'staff_required' }), { status: 403 }), caller: c };
  },
}));
const captured = vi.fn();
vi.mock('@sentry/nextjs', () => ({ captureException: (...a: unknown[]) => captured(...a) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
const failLog = { current: false };
/** The read of the whole list (after the write) answers a timeout. */
const failList = { current: '' };
const LIST_READ: Record<string, string> = { pack_leaders: 'athlete_id', athletes: 'id, name, group_id' };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));

const { GET, POST } = await import('@/app/api/packs/[id]/leaders/route');
const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const post = async (packId: string, body: unknown, headers: Record<string, string> = H) => {
  const r = await POST(new Request(`http://x/api/packs/${packId}/leaders`, { method: 'POST', headers, body: JSON.stringify(body) }), { params: Promise.resolve({ id: packId }) });
  return { status: r.status, body: await r.json() };
};

const get = async (packId: string, headers: Record<string, string> = H) => {
  const r = await GET(new Request(`http://x/api/packs/${packId}/leaders`, { headers }), { params: Promise.resolve({ id: packId }) });
  return { status: r.status, body: await r.json() };
};

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      groups: ['id', 'name'],
      athletes: ['id', 'name', 'group_id', 'status', 'coach_id', 'role', 'extra_roles', 'is_youth'],
      pack_leaders: ['pack_id', 'athlete_id', 'created_by', 'created_at'],
      app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { pack_leaders: [['pack_id', 'athlete_id']], app_settings: [['key']] },
    fail: (q) => ((failLog.current && q.table === 'app_settings' && (q.op === 'insert' || q.op === 'update'))
      || (q.op === 'select' && q.table === failList.current && LIST_READ[q.table] === q.columns) ? { code: '57014', message: 'timeout' } : null),
    defaults: { pack_leaders: () => ({ created_at: new Date().toISOString() }) },
  });
  db.tables.groups.push({ id: PACK, name: 'Group 2' }, { id: OTHER_PACK, name: 'Group 3' });
  db.tables.athletes.push(
    { id: RUNNER, name: 'יואב', group_id: PACK, status: 'active', coach_id: COACH_ID },
    { id: LEADER, name: 'אלה', group_id: PACK, status: 'active', coach_id: COACH_ID },
    { id: STAFF, name: 'דן', group_id: null, status: 'active', coach_id: COACH_ID },
    { id: INVITED, name: 'ממתין', group_id: PACK, status: 'invited', coach_id: COACH_ID },
    { id: OUTSIDER, name: 'מועדון אחר', group_id: PACK, status: 'active', coach_id: uid() },
  );
  db.tables.pack_leaders.push({ pack_id: PACK, athlete_id: LEADER, created_by: STAFF, created_at: '2026-12-01T00:00:00Z' });
  flagOn.current = true;
  failLog.current = false;
  failList.current = '';
  caller.current = { athleteId: STAFF, isStaff: true, isSuperUser: false, role: 'admin' };
});
const logged = () => JSON.parse(db.tables.app_settings.find((r) => r.key === 'access_log')?.value ?? '[]') as Array<Record<string, unknown>>;

describe('parseAssign', () => {
  it('needs a uuid athleteId and a boolean leader', () => {
    expect(parseAssign({ athleteId: RUNNER, leader: true })).toEqual({ athleteId: RUNNER, leader: true });
    expect(parseAssign({ athleteId: RUNNER })).toBeNull();
    expect(parseAssign({ athleteId: 'x', leader: true })).toBeNull();
    expect(parseAssign(null)).toBeNull();
  });
});

describe('POST /api/packs/:id/leaders', () => {
  it('an admin adds a leader: the row, created_by, and the pack leaders by name', async () => {
    const r = await post(PACK, { athleteId: RUNNER, leader: true });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      pack: { id: PACK, name: 'Group 2', groupIndex: 2 },
      leaders: [{ athleteId: LEADER, name: 'אלה', inPack: true }, { athleteId: RUNNER, name: 'יואב', inPack: true }],
    });
    expect(db.tables.pack_leaders.find((r) => r.athlete_id === RUNNER)).toMatchObject({ pack_id: PACK, created_by: STAFF });
  });

  it('adding twice is one row; a leader of another pack is allowed and marked inPack false', async () => {
    await post(PACK, { athleteId: RUNNER, leader: true });
    await post(PACK, { athleteId: RUNNER, leader: true });
    expect(db.tables.pack_leaders.filter((r) => r.athlete_id === RUNNER)).toHaveLength(1);
    const r = await post(OTHER_PACK, { athleteId: LEADER, leader: true });
    expect(r.body.leaders).toEqual([{ athleteId: LEADER, name: 'אלה', inPack: false }]);
  });

  it('an admin clears a leader: that row only', async () => {
    await post(PACK, { athleteId: RUNNER, leader: true });
    const r = await post(PACK, { athleteId: LEADER, leader: false });
    expect(r.body.leaders.map((l: { athleteId: string }) => l.athleteId)).toEqual([RUNNER]);
    expect((await post(PACK, { athleteId: LEADER, leader: false })).status).toBe(200);
  });

  it('a runner — even this pack\'s leader — cannot assign (403); no session is 401', async () => {
    caller.current = { athleteId: LEADER, isStaff: false, isSuperUser: false };
    expect((await post(PACK, { athleteId: RUNNER, leader: true })).status).toBe(403);
    expect(db.tables.pack_leaders).toHaveLength(1);
    expect((await post(PACK, { athleteId: RUNNER, leader: true }, {})).status).toBe(401);
  });

  it('any other staff account is refused, itself included, and nothing is written; the super user passes', async () => {
    for (const role of ['coach', 'academy_coach', 'academy_manager']) {
      caller.current = { athleteId: STAFF, isStaff: true, isSuperUser: false, role };
      for (const body of [{ athleteId: STAFF, leader: true }, { athleteId: LEADER, leader: false }]) {
        expect(await post(PACK, body)).toMatchObject({ status: 403, body: { code: 'admin_only' } });
      }
      expect((await get(PACK)).status).toBe(200); // reading stays every staff member's
    }
    expect(db.tables.pack_leaders.map((r) => r.athlete_id)).toEqual([LEADER]);
    expect(logged()).toEqual([]);
    caller.current = { athleteId: STAFF, isStaff: false, isSuperUser: true, role: 'runner' };
    expect((await post(PACK, { athleteId: RUNNER, leader: true })).status).toBe(200);
  });

  it('one log line per real change: who, whom, which pack, before and after', async () => {
    await post(PACK, { athleteId: RUNNER, leader: true });
    await post(PACK, { athleteId: RUNNER, leader: true });
    await post(PACK, { athleteId: LEADER, leader: false });
    await post(PACK, { athleteId: LEADER, leader: false });
    expect(logged()).toMatchObject([
      { by: STAFF, byName: 'דן', athleteId: LEADER, name: 'אלה', what: '− מוביל דבוקה · Group 2 (לפני: מוביל, אחרי: לא מוביל)' },
      { by: STAFF, byName: 'דן', athleteId: RUNNER, name: 'יואב', what: '+ מוביל דבוקה · Group 2 (לפני: לא מוביל, אחרי: מוביל)' },
    ]);
    expect(logged()[0].at).toEqual(expect.any(String));
  });

  it('a change that could not be logged is put back as it was', async () => {
    const before = structuredClone(db.tables.pack_leaders);
    failLog.current = true;
    expect(await post(PACK, { athleteId: RUNNER, leader: true })).toMatchObject({ status: 500, body: { code: 'not_logged' } });
    expect(db.tables.pack_leaders).toEqual(before);
    expect((await post(PACK, { athleteId: LEADER, leader: false })).status).toBe(500);
    expect(db.tables.pack_leaders).toMatchObject(before); // the same row: who appointed, and when
    expect(logged()).toEqual([]);
  });

  it.each(['pack_leaders', 'athletes'])('saved, but the list was not read (%s): 200 that says so, never "nobody leads"', async (table) => {
    const line = vi.spyOn(console, 'error').mockImplementation(() => {});
    failList.current = table;
    const pack = { id: PACK, name: 'Group 2', groupIndex: 2 };
    expect(await post(PACK, { athleteId: RUNNER, leader: true })).toEqual({
      status: 200, body: { pack, leaders: [{ athleteId: RUNNER, name: 'יואב', inPack: true }], leadersRead: false },
    });
    expect(await post(PACK, { athleteId: RUNNER, leader: false })).toEqual({ status: 200, body: { pack, leaders: [], leadersRead: false } });
    expect(db.tables.pack_leaders.map((r) => r.athlete_id)).toEqual([LEADER]);
    expect(logged()).toHaveLength(2);
    expect(line.mock.calls).toEqual([['pack leaders saved, list not read:', '57014'], ['pack leaders saved, list not read:', '57014']]);
    failList.current = '';
    expect((await post(PACK, { athleteId: RUNNER, leader: true })).body).not.toHaveProperty('leadersRead');
    vi.restoreAllMocks();
  });

  it('not logged and not put back either: both failures are reported, by their shape', async () => {
    failLog.current = true;
    const from = db.client.from.bind(db.client);
    const broken = { data: null, error: { code: '57014', message: 'timeout for person@example.test' } };
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t) as unknown as Record<string, unknown>;
      if (t === 'pack_leaders') q.delete = () => ({ eq: () => ({ eq: async () => broken }) });
      return q;
    }) as never);
    const line = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await post(PACK, { athleteId: RUNNER, leader: true })).status).toBe(500);
    expect(line.mock.calls.map((c) => c[0])).toEqual(['pack leader change not logged:', 'pack leader change not put back:']);
    expect(line.mock.calls[1][1]).toBe('57014');
    expect(captured).toHaveBeenCalledTimes(1); // the second goes with the 500 (lib/sentry/capture-5xx)
    expect((captured.mock.calls[0][0] as Error).message).toMatch(/^not logged: /);
    vi.restoreAllMocks();
  });

  it('only an active member of this club can lead', async () => {
    expect((await post(PACK, { athleteId: INVITED, leader: true })).body.code).toBe('invalid_athlete');
    expect((await post(PACK, { athleteId: OUTSIDER, leader: true })).body.code).toBe('invalid_athlete');
    expect((await post(PACK, { athleteId: uid(), leader: true })).body.code).toBe('invalid_athlete');
    expect(db.tables.pack_leaders).toHaveLength(1);
  });

  it('bad body 400, unknown pack 404, flag off 404 feature_off, view-as 403', async () => {
    expect((await post(PACK, { athleteId: RUNNER })).status).toBe(400);
    expect((await post(uid(), { athleteId: RUNNER, leader: true })).body.code).toBe('not_found');
    flagOn.current = false;
    expect(await post(PACK, { athleteId: RUNNER, leader: true })).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    flagOn.current = true;
    caller.current = { athleteId: STAFF, isStaff: true, isSuperUser: false, viewingAsBy: STAFF };
    expect((await post(PACK, { athleteId: RUNNER, leader: true })).body.code).toBe('view_as');
  });

  it('before migration 215: 503 unavailable', async () => {
    db = createMemoryDb({ schema: { groups: ['id', 'name'], athletes: ['id', 'name', 'group_id', 'status', 'coach_id'] } });
    db.tables.groups.push({ id: PACK, name: 'Group 2' });
    db.tables.athletes.push({ id: RUNNER, name: 'יואב', group_id: PACK, status: 'active', coach_id: COACH_ID });
    expect(await post(PACK, { athleteId: RUNNER, leader: true })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});

describe('GET /api/packs/:id/leaders (B9)', () => {
  it('staff read the pack leaders: the same shape the POST answers', async () => {
    const r = await get(PACK);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ pack: { id: PACK, name: 'Group 2', groupIndex: 2 }, leaders: [{ athleteId: LEADER, name: 'אלה', inPack: true }] });
    const after = await post(PACK, { athleteId: RUNNER, leader: true });
    expect((await get(PACK)).body).toEqual(after.body);
  });

  it('a pack with no leaders is an empty list; a leader of another pack is inPack false', async () => {
    expect((await get(OTHER_PACK)).body).toEqual({ pack: { id: OTHER_PACK, name: 'Group 3', groupIndex: 3 }, leaders: [] });
    await post(OTHER_PACK, { athleteId: LEADER, leader: true });
    expect((await get(OTHER_PACK)).body.leaders).toEqual([{ athleteId: LEADER, name: 'אלה', inPack: false }]);
  });

  it('a runner, even this pack\'s leader, gets 403; no session is 401', async () => {
    caller.current = { athleteId: LEADER, isStaff: false, isSuperUser: false };
    expect(await get(PACK)).toMatchObject({ status: 403, body: { code: 'staff_required' } });
    expect((await get(PACK, {})).status).toBe(401);
  });

  it('unknown or malformed pack 404 not_found; flag off 404 feature_off; view-as may read', async () => {
    expect((await get(uid())).body.code).toBe('not_found');
    expect((await get('nope')).body.code).toBe('not_found');
    flagOn.current = false;
    expect(await get(PACK)).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    flagOn.current = true;
    caller.current = { athleteId: STAFF, isStaff: true, isSuperUser: false, viewingAsBy: STAFF };
    expect((await get(PACK)).status).toBe(200);
  });

  it('before migration 215: 503 unavailable', async () => {
    db = createMemoryDb({ schema: { groups: ['id', 'name'], athletes: ['id', 'name', 'group_id', 'status', 'coach_id'] } });
    db.tables.groups.push({ id: PACK, name: 'Group 2' });
    expect(await get(PACK)).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});

describe('Y8: a youth group\'s leader is the youth coach — admin sets it, staff only', () => {
  const YOUTH = uid(), YG = uid(), COACH2 = uid();
  beforeEach(async () => {
    (await import('@/lib/youth/world')).clearYouthCache();
    db.tables.groups.push({ id: YG, name: 'U21' });
    db.tables.athletes.push(
      { id: YOUTH, name: 'נועה', group_id: YG, status: 'active', coach_id: COACH_ID, role: 'u21', extra_roles: [], is_youth: true },
      { id: COACH2, name: 'רועי', group_id: null, status: 'active', coach_id: COACH_ID, role: 'coach', extra_roles: [], is_youth: false },
    );
  });

  it('a coach who is not an admin cannot change a youth group\'s leaders (nor any other pack\'s)', async () => {
    caller.current = { athleteId: STAFF, isStaff: true, isSuperUser: false, role: 'coach' };
    const res = await post(YG, { athleteId: COACH2, leader: true });
    expect([res.status, res.body.code]).toEqual([403, 'admin_only']);
    expect((await post(PACK, { athleteId: RUNNER, leader: true })).body.code).toBe('admin_only');
  });

  it('an admin sets a staff account as the youth coach; an adult runner cannot lead a youth group', async () => {
    caller.current = { athleteId: STAFF, isStaff: true, isSuperUser: false, role: 'admin' };
    const runner = await post(YG, { athleteId: RUNNER, leader: true });
    expect([runner.status, runner.body.code]).toEqual([400, 'youth_group_staff_only']);
    const ok = await post(YG, { athleteId: COACH2, leader: true });
    expect(ok.status).toBe(200);
    const { youthCoachSeat } = await import('@/lib/youth/coach-role');
    expect(await youthCoachSeat(db.client as never, { athleteId: COACH2, isStaff: true, role: 'coach' })).toBe('youth_coach');
    expect(await youthCoachSeat(db.client as never, { athleteId: STAFF, isStaff: true, role: 'coach' })).toBeNull();
  });
});
