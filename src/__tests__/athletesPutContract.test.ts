// Route-level contract for PUT /api/athletes, for the native profile/roster editor.
// FIXTURE data only. Side effects after the write (pack history, notifications,
// follows, academy membership) are stubbed and only counted — nothing is sent.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const db = createMemoryDb({
  schema: { athletes: ['id', 'coach_id', 'group_id', 'status', 'is_academy', 'pending_group_id', 'pending_group_from', 'name', 'email', 'approved', 'role', 'extra_roles', 'is_super_user', 'removed_at', 'created_at', 'garmin_auth', 'strava_auth', 'invite_token', 'academy_coach_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'] },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const easy = vi.hoisted(() => ({ asked: [] as string[], ended: [] as string[] }));
vi.mock('@/lib/plans/easy-week-end', () => ({ easyWeekEnds: async (_db: unknown, id: string) => { easy.asked.push(`${id}:${db.tables.athletes.find((r) => r.id === id)?.status}`); return async () => { easy.ended.push(`${id}:${db.tables.athletes.find((r) => r.id === id)?.status}`); }; } }));
let session: any = null;
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => session,
}));
const effects = { afterPackMove: 0, notifyPackScheduled: 0, applyAcademyMembership: 0, syncClubFollows: 0 };
vi.mock('@/lib/groups/pack-move', () => ({
  afterPackMove: async () => { effects.afterPackMove++; },
  notifyPackScheduled: async () => { effects.notifyPackScheduled++; },
}));
// Who the academy change is told to. Nothing is sent.
const told: { to: string; title: string; body: string }[] = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; kind: string; copy: (l: 'he') => { title: string; body: string } }) => { told.push({ to: `${o.athleteId}:${o.kind}`, ...o.copy('he') }); },
}));
vi.mock('@/lib/academy/membership-server', () => ({
  applyAcademyMembership: async (_s: unknown, id: string, joins: boolean) => {
    effects.applyAcademyMembership++;
    if (joins) return;
    row(id).academy_coach_id = null;
    db.tables.academy_trainee_coaches = db.tables.academy_trainee_coaches.filter((r) => r.athlete_id !== id);
  },
}));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => { effects.syncClubFollows++; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => { void fn(); } }));

const as = (athleteId: string | null, isStaff: boolean) => ({ ok: true, user: { athleteId, isStaff, email: 'x@example.test', role: isStaff ? 'coach' : 'runner' } });
const put = async (body: unknown) => {
  const { PUT } = await import('@/app/api/athletes/route');
  const res = await PUT(new Request('http://x/api/athletes', { method: 'PUT', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const row = (id: string) => db.tables.athletes.find((r) => r.id === id)!;

beforeEach(() => {
  db.tables.athletes.length = 0;
  db.tables.athletes.push(
    { id: 'me', coach_id: COACH_ID, group_id: 'g1', status: 'active', is_academy: false, pending_group_id: 'g3', pending_group_from: '2026-11-21', name: 'Me' },
    { id: 'other', coach_id: COACH_ID, group_id: 'g2', status: 'active', is_academy: false, pending_group_id: null, pending_group_from: null, name: 'Other' },
    { id: 'foreign', coach_id: 'another-coach', group_id: 'g1', status: 'active', is_academy: false, pending_group_id: null, pending_group_from: null, name: 'F' },
  );
  db.tables.academy_trainee_coaches.length = 0;
  told.length = 0;
  for (const k of Object.keys(effects)) (effects as any)[k] = 0;
});

describe('PUT /api/athletes contract', () => {
  it('401 without a session, nothing written', async () => {
    session = { ok: false, status: 401, error: 'unauthorized' };
    expect((await put({ id: 'me', groupId: 'g2' })).status).toBe(401);
    expect(row('me').group_id).toBe('g1');
  });
  it.each<[string, object, boolean]>([
    ['never let in', { approved: false, status: 'invited' }, false], ['never let in, paused', { approved: false, status: 'paused' }, false],
    ['approved, invited', { approved: true, status: 'invited' }, true], ['approved, paused', { approved: true, status: 'paused' }, true],
    ['approved, removed', { approved: true, status: 'removed' }, true], ['not known', { approved: null, status: 'paused' }, true],
    ['a coach', { approved: false, status: 'paused', role: 'coach' }, true], ['an extra staff role', { approved: false, status: 'paused', extra_roles: ['academy_coach'] }, true],
  ])('status active, %s', async (_n, over, works) => {
    for (const role of ['coach', 'admin']) {
      session = { ok: true, user: { athleteId: 'c', isStaff: true, email: 'x@example.test', role, roles: [role] } };
      Object.assign(row('other'), over);
      const before = JSON.stringify(row('other'));
      const r = await put({ id: 'other', status: 'active', groupId: 'g3' });
      if (works) { expect(r.status).toBe(200); expect(row('other')).toMatchObject({ status: 'active' }); continue; }
      expect(r).toEqual({ status: 409, body: { error: expect.stringContaining('לאשר'), code: 'approve_first' } });
      expect(JSON.stringify(row('other')), 'nothing written, the pack too').toBe(before);
      expect((await put({ id: 'other', status: 'paused' })).status, 'any other status as before').toBe(200);
    }
  });
  it('400 without id', async () => {
    session = as('me', false);
    expect((await put({ groupId: 'g2' })).status).toBe(400);
  });
  it('403 for a member editing someone else', async () => {
    session = as('me', false);
    const r = await put({ id: 'other', groupId: 'g1' });
    expect(r).toEqual({ status: 403, body: { error: 'You can only update your own profile' } });
    expect(row('other').group_id).toBe('g2');
  });
  it.each([['status', { status: 'archived' }], ['isAcademy', { isAcademy: true }]])('403 for a member setting the staff-only %s on themselves', async (_k, patch) => {
    session = as('me', false);
    const r = await put({ id: 'me', ...patch });
    expect(r).toEqual({ status: 403, body: { error: 'Staff access required for this change' } });
    expect(row('me')).toMatchObject({ status: 'active', is_academy: false });
  });
  it('FINDING: a member MAY move their own group immediately (groupId is not staff-only); it clears their pending change', async () => {
    session = as('me', false);
    const r = await put({ id: 'me', groupId: 'g2' });
    expect(r.status).toBe(200);
    expect(row('me')).toMatchObject({ group_id: 'g2', pending_group_id: null, pending_group_from: null });
    expect(effects.afterPackMove).toBe(1);
  });
  describe('in and out of the academy is told as the bulk move tells it', () => {
    const by = (athleteId: string) => ({ ok: true, user: { athleteId, isStaff: true, email: 'x@example.test', role: 'coach' } });
    const trainee = () => {
      Object.assign(row('other'), { is_academy: true, academy_coach_id: 'c1' });
      db.tables.academy_trainee_coaches.push({ athlete_id: 'other', coach_id: 'c1', since: '2026-10-01' }, { athlete_id: 'other', coach_id: 'c2', since: '2026-10-02' });
    };
    const to = () => told.map((t) => t.to).sort();

    it('out: the trainee and each of their coaches, once, also when it is sent again', async () => {
      session = by('staff');
      trainee();
      expect((await put({ id: 'other', isAcademy: false })).status).toBe(200);
      const once = ['c1:academy_trainee_removed', 'c2:academy_trainee_removed', 'other:academy_removed'];
      await vi.waitFor(() => expect(to()).toEqual(once));
      expect(told.find((t) => t.to.startsWith('c1'))).toMatchObject({ title: '🎓 Other כבר לא באקדמיה', body: 'השיוך אליך הסתיים.' });
      expect((await put({ id: 'other', isAcademy: false })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
      expect(to()).toEqual(once);
    });
    it('out, by one of their coaches: that coach is not told', async () => {
      session = by('c1');
      trainee();
      await put({ id: 'other', isAcademy: false });
      await vi.waitFor(() => expect(to()).toEqual(['c2:academy_trainee_removed', 'other:academy_removed']));
    });
    it('in: they are told, once', async () => {
      session = by('staff');
      await put({ id: 'other', isAcademy: true });
      await vi.waitFor(() => expect(to()).toEqual(['other:academy_joined']));
      await put({ id: 'other', isAcademy: true, status: 'active' });
      await new Promise((r) => setTimeout(r, 20));
      expect(to()).toEqual(['other:academy_joined']);
    });
    it.each([['removed', { status: 'removed' }], ['invited', { status: 'invited' }], ['disconnected', { status: 'disconnected' }], ['waiting for approval', { approved: false }]])('%s: not let in, nothing written or told', async (_s, is) => {
      session = by('staff');
      Object.assign(row('other'), is);
      const before = JSON.stringify(db.tables);
      expect(await put({ id: 'other', isAcademy: true, groupId: 'g3' })).toEqual({ status: 409, body: { error: 'Not an approved club member', code: 'not_club_member' } });
      expect(JSON.stringify(db.tables)).toBe(before);
      expect(effects).toEqual({ afterPackMove: 0, notifyPackScheduled: 0, applyAcademyMembership: 0, syncClubFollows: 0 });
      expect(told).toEqual([]);
    });
    it('somebody removed can still be taken out', async () => {
      session = by('staff');
      trainee();
      row('other').status = 'removed';
      expect((await put({ id: 'other', isAcademy: false })).status).toBe(200);
      expect(row('other').is_academy).toBe(false);
    });
    it("another club's athlete, or a change of other fields: nobody", async () => {
      session = by('staff');
      row('foreign').is_academy = true;
      expect((await put({ id: 'foreign', isAcademy: false })).status).toBe(403);
      trainee();
      expect((await put({ id: 'other', status: 'paused' })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
      expect(told).toEqual([]);
    });
  });
  it('staff move + status + academy: 200, returns the row, runs each after-effect once', async () => {
    session = as('coach', true);
    const r = await put({ id: 'other', groupId: 'g3', status: 'active', isAcademy: true });
    expect(r.status).toBe(200);
    expect(r.body.athlete).toMatchObject({ id: 'other', group_id: 'g3', is_academy: true });
    expect(effects).toEqual({ afterPackMove: 1, notifyPackScheduled: 0, applyAcademyMembership: 1, syncClubFollows: 1 });
  });
  it('out of the club is dated once; back in clears the date, with a pack move too', async () => {
    session = as('coach', true);
    await put({ id: 'other', status: 'removed' });
    expect(row('other').removed_at).toEqual(expect.any(String));
    row('other').removed_at = '2026-10-01T08:00:00Z';
    await put({ id: 'other', status: 'removed' });
    expect(row('other')).toMatchObject({ status: 'removed', removed_at: '2026-10-01T08:00:00Z' });
    await put({ id: 'other', groupId: 'g3' });
    expect(row('other').removed_at).toBe('2026-10-01T08:00:00Z');
    expect((await put({ id: 'other', status: 'active', groupId: 'g1' })).status).toBe(200);
    expect(row('other')).toMatchObject({ status: 'active', group_id: 'g1', removed_at: null });
    expect(effects.afterPackMove).toBe(2);
  });
  it('never answers with the credentials or the invite token, to staff or to the member', async () => {
    Object.assign(row('me'), { garmin_auth: 'SECRET-G', strava_auth: 'SECRET-S', invite_token: 'SECRET-T' });
    for (const who of [as('coach', true), as('me', false)]) {
      session = who;
      const r = await put({ id: 'me', groupId: 'g2' });
      expect(r.status).toBe(200);
      expect(Object.keys(r.body.athlete).sort()).toEqual(['approved', 'coach_id', 'created_at', 'email', 'group_id', 'id', 'is_academy', 'name', 'status']);
      expect(JSON.stringify(r.body)).not.toContain('SECRET');
    }
  });
  it('same group again: 200 but no pack-move effect', async () => {
    session = as('coach', true);
    await put({ id: 'other', groupId: 'g2' });
    expect(effects.afterPackMove).toBe(0);
  });
  it('pendingGroupId: self 200 schedules without notifying; null cancels', async () => {
    session = as('me', false);
    const r = await put({ id: 'me', pendingGroupId: 'g2' });
    expect(r.status).toBe(200);
    expect(r.body.pendingGroup.groupId).toBe('g2');
    expect(effects.notifyPackScheduled).toBe(0);
    expect((await put({ id: 'me', pendingGroupId: null })).body).toEqual({ pendingGroup: null });
    expect(row('me')).toMatchObject({ pending_group_id: null, pending_group_from: null });
  });
  it('pendingGroupId by staff for someone else notifies them; by a member for someone else is 403', async () => {
    session = as('coach', true);
    expect((await put({ id: 'other', pendingGroupId: 'g1' })).status).toBe(200);
    expect(effects.notifyPackScheduled).toBe(1);
    session = as('me', false);
    expect((await put({ id: 'other', pendingGroupId: 'g3' })).status).toBe(403);
  });
  describe('the same move from Saturday, asked for again', () => {
    const move = (groupId = 'g1') => put({ id: 'other', pendingGroupId: groupId });
    beforeEach(() => { session = as('coach', true); });

    it('a retry: 200, says it already waits, and the member is told once', async () => {
      const first = await move();
      expect(first.body).not.toHaveProperty('alreadyWaiting');
      expect(await move()).toEqual({ status: 200, body: { pendingGroup: first.body.pendingGroup, alreadyWaiting: true } });
      expect(effects.notifyPackScheduled).toBe(1);
    });
    it('two at once: both 200 with the same answer, one of them already waiting, and one message', async () => {
      const both = await Promise.all([move(), move()]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect(both[0].body.pendingGroup).toEqual(both[1].body.pendingGroup);
      expect(both.filter((r) => r.body.alreadyWaiting)).toHaveLength(1);
      expect(effects.notifyPackScheduled).toBe(1);
    });
    it('asked again after its Saturday began, before it was applied: the first day stands', async () => {
      Object.assign(row('other'), { pending_group_id: 'g1', pending_group_from: '2026-11-21' });
      expect((await move()).body).toEqual({ pendingGroup: { groupId: 'g1', from: '2026-11-21' }, alreadyWaiting: true });
      expect(row('other').pending_group_from).toBe('2026-11-21');
      expect(effects.notifyPackScheduled).toBe(0);
    });
    it('another pack, or the same one after a cancel, is a new move and is told', async () => {
      await move();
      expect((await move('g3')).body.pendingGroup.groupId).toBe('g3');
      await put({ id: 'other', pendingGroupId: null });
      expect((await move('g3')).body).not.toHaveProperty('alreadyWaiting');
      expect(effects.notifyPackScheduled).toBe(3);
    });
    it('an athlete of another coach is 403 and a pack id that is not one is 400: nothing written, nobody told', async () => {
      expect((await put({ id: 'foreign', pendingGroupId: 'g2' })).status).toBe(403);
      expect((await move('g1,id.not.is.null')).status).toBe(400);
      expect([row('foreign').pending_group_id, row('other').pending_group_id]).toEqual([null, null]);
      expect(effects.notifyPackScheduled).toBe(0);
    });
  });
  it('FIXED (B27): an athlete of another coach is 403 "Athlete not in this club", not 500', async () => {
    session = as('coach', true);
    const r = await put({ id: 'foreign', groupId: 'g2' });
    expect(r).toEqual({ status: 403, body: { error: 'Athlete not in this club' } });
    expect(row('foreign').group_id).toBe('g1');
  });
  it('FIXED (B26): a malformed or non-object JSON body is 400', async () => {
    session = as('me', false);
    const { PUT } = await import('@/app/api/athletes/route');
    for (const raw of ['{', 'null', '7']) {
      const res = await PUT(new Request('http://x/api/athletes', { method: 'PUT', body: raw }));
      expect(res.status).toBe(400);
    }
  });
});

describe('an easy week, when the status takes them out of the club or back in', () => {
  const save = async (was: string, status: string) => {
    session = { ok: true, user: { athleteId: 'c', isStaff: true, email: 'x@example.test', role: 'admin', roles: ['admin'] } };
    Object.assign(row('other'), { status: was, approved: true }); easy.asked.length = easy.ended.length = 0;
    expect((await put({ id: 'other', status })).status).toBe(200);
  };
  it.each([['active', 'removed'], ['removed', 'active']])('%s to %s: it ends, asked before the write and done after it', async (was, status) => {
    await save(was, status);
    expect(easy).toEqual({ asked: [`other:${was}`], ended: [`other:${status}`] });
  });
  it('saved as active again: it goes on', async () => { await save('active', 'active'); expect(easy).toEqual({ asked: [], ended: [] }); });
});
