import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * POST + GET /api/admin/members/[id]/lifecycle (LIFECYCLE-SPEC §7 slice 1, migration 458, flag member_lifecycle).
 *
 *  - left / returned-from-left: admin only (the entry-queue/remove gate); paused / injured / returned-from-pause: staff;
 *  - never the caller themselves, an admin or a protected row, never while viewing as;
 *  - every action appends a history row; "returned" keeps the earlier rows; nothing is deleted;
 *  - 409 on a no-op; 404 when the flag is off; 503 before 458 is pasted, with nothing written.
 */

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; canApprove: boolean; role: string; roles?: string[]; viewingAsBy?: string };
const ADMIN: Caller = { athleteId: 'adm', isStaff: true, isSuperUser: false, canApprove: true, role: 'admin' };
const COACH: Caller = { athleteId: 'coach', isStaff: true, isSuperUser: false, canApprove: false, role: 'coach' };
const RUNNER: Caller = { athleteId: 'run', isStaff: false, isSuperUser: false, canApprove: false, role: 'runner' };
const caller = { current: ADMIN as Caller | null };

vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => {
    const c = caller.current;
    if (!c) return { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: {} };
    if (!c.isStaff && !c.isSuperUser) return { denied: Response.json({ code: 'staff_required' }, { status: 403 }), caller: c };
    return { denied: null, caller: { email: `${c.athleteId}@example.test`, ...c } };
  },
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));

const { GET, POST } = await import('@/app/api/admin/members/[id]/lifecycle/route');

const ATH_COLS = ['id', 'name', 'email', 'role', 'is_super_user', 'status', 'availability', 'availability_reason', 'availability_set_by',
  'availability_since', 'left_reason', 'removed_at', 'created_at', 'approved_at', 'is_academy', 'academy_joined_on', 'garmin_auth', 'strava_auth', 'extra_roles'];
const EV_COLS = ['id', 'athlete_id', 'kind', 'reason', 'note', 'effective_on', 'by_athlete_id', 'actor_email', 'meta', 'at', 'created_at'];

function setup(opts: { noTable?: boolean; noColumn?: boolean } = {}) {
  let tick = 0;
  db = createMemoryDb({
    schema: {
      athletes: opts.noColumn ? ATH_COLS.filter((c) => c !== 'left_reason') : ATH_COLS,
      push_subscriptions: ['id', 'athlete_id'],
      ...(opts.noTable ? {} : { member_lifecycle_events: EV_COLS }),
    },
    defaults: { member_lifecycle_events: () => ({ at: `2026-12-22T10:00:${String(tick++).padStart(2, '0')}Z`, meta: {} }) },
  });
  db.tables.athletes.push(
    { id: 'm1', name: 'רץ אחד', email: 'm1@example.test', role: 'runner', is_super_user: false, status: 'active', availability: 'active',
      availability_reason: null, left_reason: null, removed_at: null, created_at: '2026-01-05T08:00:00Z', approved_at: '2026-01-06T08:00:00Z',
      is_academy: false, academy_joined_on: null, garmin_auth: { t: 1 }, strava_auth: null },
    { id: 'adm', name: 'מנהל', email: 'a@example.test', role: 'admin', is_super_user: false, status: 'active', availability: 'active', created_at: '2025-01-01T00:00:00Z' },
    { id: 'coach', name: 'מאמן', email: 'c@example.test', role: 'coach', is_super_user: false, status: 'active', availability: 'active', created_at: '2025-01-01T00:00:00Z' },
  );
  db.tables.push_subscriptions.push({ id: 'p1', athlete_id: 'm1' });
}

const post = (id: string, body: unknown) => POST(new Request(`http://x/api/admin/members/${id}/lifecycle`, { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const get = (id: string) => GET(new Request(`http://x/api/admin/members/${id}/lifecycle`), { params: Promise.resolve({ id }) });
const m1 = () => db.tables.athletes.find((a) => a.id === 'm1')!;

beforeEach(() => { caller.current = ADMIN; flagOn.current = true; setup(); });

describe('POST lifecycle', () => {
  it('left (admin): soft-removes, keeps the row, records the reason and one event', async () => {
    const res = await post('m1', { action: 'left', reason: 'moved', note: '  עבר לחיפה ', effectiveOn: '2026-12-20' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.state).toMatchObject({ status: 'removed', leftReason: 'moved' });
    expect(body.state.removedAt).toBeTruthy();
    expect(body.event).toMatchObject({ kind: 'left', reason: 'moved', note: 'עבר לחיפה', effectiveOn: '2026-12-20', actorName: 'מנהל' });
    expect(m1()).toMatchObject({ status: 'removed', garmin_auth: null, left_reason: 'moved' });
    expect(db.tables.push_subscriptions).toHaveLength(0);
    expect(db.tables.member_lifecycle_events).toHaveLength(1);
    expect(db.tables.athletes).toHaveLength(3); // never deleted
  });

  it('left without a reason is "unknown"', async () => {
    const body = await (await post('m1', { action: 'left' })).json();
    expect(body.event.reason).toBe('unknown');
    expect(m1().left_reason).toBe('unknown');
  });

  it('left is admin only — a coach gets 403 and nothing changes', async () => {
    caller.current = COACH;
    const res = await post('m1', { action: 'left', reason: 'time' });
    expect(res.status).toBe(403);
    expect(m1().status).toBe('active');
    expect(db.tables.member_lifecycle_events).toHaveLength(0);
  });

  it('paused / injured: any staff, with a reason; returned clears it; the history keeps both rows', async () => {
    caller.current = COACH;
    const p = await (await post('m1', { action: 'injured', reason: 'injury' })).json();
    expect(p.state).toMatchObject({ availability: 'injured', availabilityReason: 'injury', status: 'active' });
    expect(m1().availability_set_by).toBe('coach');
    const r = await (await post('m1', { action: 'returned' })).json();
    expect(r.state).toMatchObject({ availability: 'active', availabilityReason: null });
    expect(r.needsWatchReconnect).toBeUndefined();
    expect(db.tables.member_lifecycle_events.map((e) => [e.kind, e.meta.from])).toEqual([['injured', 'active'], ['returned', 'injured']]);
  });

  it('returned from left: admin only, restores, clears removed_at + reason, says the watch needs reconnecting', async () => {
    await post('m1', { action: 'left', reason: 'cost' });
    caller.current = COACH;
    expect((await post('m1', { action: 'returned' })).status).toBe(403);
    caller.current = ADMIN;
    const body = await (await post('m1', { action: 'returned' })).json();
    expect(body).toMatchObject({ ok: true, needsWatchReconnect: true, state: { status: 'active', removedAt: null, leftReason: null } });
    expect(db.tables.member_lifecycle_events.map((e) => e.kind)).toEqual(['left', 'returned']);
    expect(db.tables.member_lifecycle_events[1].meta).toEqual({ from: 'left', leftReason: 'cost' });
  });

  it('409 on a no-op', async () => {
    expect((await post('m1', { action: 'returned' })).status).toBe(409);
    await post('m1', { action: 'paused', reason: 'time' });
    expect((await post('m1', { action: 'paused', reason: 'time' })).status).toBe(409);
    expect((await post('m1', { action: 'paused', reason: 'moved' })).status).toBe(200); // a new reason is a change
    await post('m1', { action: 'left' });
    expect((await post('m1', { action: 'left' })).status).toBe(409);
    expect((await post('m1', { action: 'paused' })).status).toBe(409);
  });

  it('400 on a bad body', async () => {
    for (const b of [{}, { action: 'deleted' }, { action: 'paused', reason: 'bored' }, { action: 'paused', note: 'x'.repeat(281) }, { action: 'paused', effectiveOn: '2026-02-30' }]) {
      expect((await post('m1', b)).status).toBe(400);
    }
  });

  it('403: yourself, an admin row, a member (not staff), view-as', async () => {
    caller.current = COACH;
    expect((await post('coach', { action: 'paused' })).status).toBe(403);
    expect((await post('adm', { action: 'paused' })).status).toBe(403);
    caller.current = RUNNER;
    expect((await post('m1', { action: 'paused' })).status).toBe(403);
    caller.current = { ...ADMIN, viewingAsBy: 'owner' };
    expect((await post('m1', { action: 'paused' })).status).toBe(403);
    expect(db.tables.member_lifecycle_events).toHaveLength(0);
  });

  it('404: unknown id, and the whole route while the flag is off', async () => {
    expect((await post('nobody', { action: 'paused' })).status).toBe(404);
    flagOn.current = false;
    expect((await post('m1', { action: 'paused' })).status).toBe(404);
    expect((await get('m1')).status).toBe(404);
    expect(m1().availability).toBe('active');
  });

  it('503 migration_pending before 458 — table or column missing — and nothing is written', async () => {
    setup({ noTable: true });
    const a = await post('m1', { action: 'left' });
    expect(a.status).toBe(503);
    expect((await a.json()).code).toBe('migration_pending');
    expect(m1().status).toBe('active');
    setup({ noColumn: true });
    expect((await post('m1', { action: 'paused' })).status).toBe(503);
    expect(m1().availability).toBe('active');
  });
});

describe('GET lifecycle', () => {
  it('tenure + state + history, newest first, with who did it', async () => {
    await post('m1', { action: 'paused', reason: 'time' });
    await post('m1', { action: 'returned' });
    caller.current = COACH;
    const res = await get('m1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tenure).toMatchObject({ since: '2026-01-06', basis: 'approved_at', endedAt: null });
    expect(body.state).toMatchObject({ status: 'active', availability: 'active' });
    expect(body.historyAvailable).toBe(true);
    expect(body.events.map((e: { kind: string }) => e.kind)).toEqual(['returned', 'paused']);
    expect(body.events[1]).toMatchObject({ reason: 'time', actorName: 'מנהל', backfilled: false });
  });

  it('a left member: tenure ends at removed_at', async () => {
    await post('m1', { action: 'left' });
    m1().removed_at = '2026-07-06T08:00:00Z';
    const body = await (await get('m1')).json();
    expect(body.tenure).toMatchObject({ months: 6, endedAt: '2026-07-06' });
  });

  it('before 458\'s table: tenure still answers, history is empty and says so', async () => {
    setup({ noTable: true });
    const body = await (await get('m1')).json();
    expect(body.historyAvailable).toBe(false);
    expect(body.events).toEqual([]);
    expect(body.tenure.basis).toBe('approved_at');
  });

  it('members never reach it', async () => {
    caller.current = RUNNER;
    expect((await get('m1')).status).toBe(403);
  });
});
