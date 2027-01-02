import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { requestMark } from '@/lib/onboarding/request-mark';

// Q-178 race sweep: two approvers tap Approve on the same request at the same moment. Both
// read `pending`; before the claim, both wrote the athlete (the second overwriting the
// first's invite_token) and both mailed — two mails, the first one's /join link dead.

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true as const, user: { email: 'admin@example.com', athleteId: 'admin-1', role: 'admin', canApprove: true } }),
  authError: (r: { status: number; error: string }) => new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));
const mails = vi.hoisted(() => [] as Array<{ email: string; token: string }>);
vi.mock('@/lib/email', () => ({
  notifyRegistrationApproved: vi.fn(async (o: { email: string; token: string }) => { mails.push({ email: o.email, token: o.token }); return { ok: true as const }; }),
  notifyUserApproved: vi.fn(async () => ({ ok: true as const })),
}));
const pushes = vi.hoisted(() => [] as unknown[]);
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async (p: unknown) => { pushes.push(p); }) }));
vi.mock('@/lib/auth/apple-signup', () => ({ carryAppleSubToAthlete: async () => 'none' }));

const { POST } = await import('@/app/api/admin/registrations/approve/route');
const approve = () => POST(new Request('https://example.test/api/admin/registrations/approve', {
  method: 'POST',
  body: JSON.stringify({ id: 'req-1', action: 'approve', groupId: 'g1' }),
}));

const ATHLETE_COLS = ['id', 'coach_id', 'name', 'email', 'status', 'invite_token', 'approved', 'approved_at', 'approved_by', 'group_id', 'strava_auth', 'role', 'extra_roles', 'is_super_user'];

let reasonCols = ['decision_reason', 'decision_note'];
function seed(athleteCols = ATHLETE_COLS) {
  db = createMemoryDb({
    schema: {
      signup_requests: ['id', 'email', 'group_id', 'status', 'athlete_id', 'full_name', 'phone', 'notify_email', 'invite_token', 'approved_at', 'approved_by', 'rejected_at', 'rejected_by', ...reasonCols],
      groups: ['id', 'name', 'coach_id'],
      athletes: athleteCols,
      academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'created_at', 'archived_at', 'accepted_at'],
    },
    unique: { athletes: [['email']] },
  });
  db.tables.signup_requests.push({ id: 'req-1', email: 'dana@gmail.com', status: 'pending', group_id: null, athlete_id: null, full_name: 'Dana Levi', phone: null, notify_email: null, invite_token: null });
  db.tables.groups.push({ id: 'g1', name: 'Pack 1', coach_id: COACH_ID });
}

beforeEach(() => { mails.length = 0; pushes.length = 0; seed(); });

describe('registration approve race (Q-178)', () => {
  it('two approvers at once: one athlete, one mail, and the mailed link is the saved one', async () => {
    const [r1, r2] = await Promise.all([approve(), approve()]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const bodies = await Promise.all([r1.json(), r2.json()]);
    expect(bodies.filter((b) => b.status === 'approved')).toHaveLength(1);
    // The loser answers like a replay.
    expect(bodies.filter((b) => b.alreadyHandled === 'approved')).toHaveLength(1);
    expect(db.tables.athletes).toHaveLength(1);
    expect(mails).toHaveLength(1);
    const req = db.tables.signup_requests[0];
    expect(req).toMatchObject({ status: 'approved', athlete_id: db.tables.athletes[0].id });
    expect(mails[0].token).toBe(db.tables.athletes[0].invite_token);
    expect(req.invite_token).toBe(mails[0].token);
  });

  it('a decline that lost to an approve says so, and the approval stands', async () => {
    const reject = () => POST(new Request('https://example.test/api/admin/registrations/approve', { method: 'POST', body: JSON.stringify({ id: 'req-1', action: 'reject' }) }));
    const real = db.client.from.bind(db.client);
    // The other approver's claim lands after this request was read as pending, before its write.
    const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = real(t);
      return new Proxy(q, { get: (o, k) => (k === 'update' ? (v: unknown) => { db.tables.signup_requests[0].status = 'approved'; return o.update(v); } : Reflect.get(o, k)) });
    }) as never);
    const lost = await (await reject()).json();
    spy.mockRestore();
    expect(lost).toEqual({ ok: true, alreadyHandled: 'approved' });
    expect(db.tables.signup_requests[0].status).toBe('approved');
    seed();
    expect(await (await reject()).json()).toEqual({ ok: true, status: 'rejected' });
  });

  it('a decline keeps the reason it was given; none is an ordinary "no"; a made-up one is refused', async () => {
    const reject = (more: object) => POST(new Request('https://example.test/', { method: 'POST', body: JSON.stringify({ id: 'req-1', action: 'reject', ...more }) }));
    const row = () => db.tables.signup_requests[0];
    const bad = await reject({ reasonCode: 'ugly' });
    expect([bad.status, await bad.json()]).toEqual([400, expect.objectContaining({ code: 'bad-reason' })]);
    expect(row().status).toBe('pending');
    await reject({ reasonCode: 'duplicate' });
    expect(row()).toMatchObject({ status: 'rejected', decision_reason: 'duplicate' });
    seed(); await reject({});
    expect(row().status).toBe('rejected');
    expect(row().decision_reason ?? null).toBeNull();
    reasonCols = []; seed(); // before migration 240 the decision still stands
    expect(await (await reject({ reasonCode: 'spam' })).json()).toEqual({ ok: true, status: 'rejected' });
    reasonCols = ['decision_reason', 'decision_note'];
  });

  it('a failed athlete write hands the request back to pending, unmailed', async () => {
    // An athletes table that cannot hold the insert (42703): the write fails after the claim.
    seed(ATHLETE_COLS.filter((c) => c !== 'approved_by'));
    const res = await approve();
    expect(res.status).toBe(500);
    expect(db.tables.signup_requests[0]).toMatchObject({ status: 'pending', approved_at: null, approved_by: null, invite_token: null });
    expect(mails).toHaveLength(0);
    // …and it can be tried again once the cause is fixed.
  });

  it('the applicant corrects the address in the middle: nothing is approved, and it says to look again', async () => {
    const real = db.client.from.bind(db.client);
    let reads = 0;
    // The correction lands after the approval read the request.
    db.client.from = ((t: string) => {
      if (t === 'groups' && reads++ === 0) db.tables.signup_requests[0].email = 'dana.new@gmail.com';
      return real(t);
    }) as never;
    const res = await approve();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'request-changed', message: expect.any(String) });
    expect(db.tables.signup_requests[0]).toMatchObject({ status: 'pending', invite_token: null });
    expect(db.tables.athletes).toHaveLength(0);
    expect(mails).toHaveLength(0);
    // Looked at again: the corrected address is the one approved.
    expect((await approve()).status).toBe(200);
    expect(mails).toEqual([expect.objectContaining({ email: 'dana.new@gmail.com' })]);
  });

  describe('a screen that shows no address sends the mark of its list', () => {
    const send = (more: object) => POST(new Request('https://example.test/', { method: 'POST', body: JSON.stringify({ id: 'req-1', action: 'approve', groupId: 'g1', ...more }) }));
    const row = () => db.tables.signup_requests[0];
    const markNow = () => requestMark(row() as { id: string })!;
    beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32)); });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('the same request: approved', async () => {
      expect((await send({ shownMark: markNow() })).status).toBe(200);
      expect(mails).toHaveLength(1);
    });
    it.each([['email', 'dana.new@gmail.com'], ['full_name', 'Dana Other']])('another %s since: 409, and nobody is approved or mailed', async (column, value) => {
      const mark = markNow();
      row()[column] = value;
      const res = await send({ shownMark: mark });
      expect([res.status, (await res.json()).error]).toEqual([409, 'request-changed']);
      expect(row()).toMatchObject({ status: 'pending', invite_token: null });
      expect([db.tables.athletes.length, mails.length]).toEqual([0, 0]);
      expect((await send({ shownMark: markNow() })).status).toBe(200);
    });
    it.each([[{}], [{ shownMark: '' }], [{ shownMark: null }], [{ shownMark: 7 }]])('no mark (%j): as before', async (more) => {
      expect((await send(more)).status).toBe(200);
    });
    it('no key on the server: no mark is made, and one that comes is not checked', async () => {
      vi.stubEnv('ENCRYPTION_KEY', '');
      expect(requestMark(row() as { id: string })).toBeNull();
      expect((await send({ shownMark: 'x' })).status).toBe(200);
    });
    it('the mark holds nothing of the address or the name', () => {
      expect(markNow()).toMatch(/^[\w-]{22}$/);
      expect(markNow()).not.toMatch(/dana|gmail/i);
    });
  });
});

describe('somebody who also waits for the academy', () => {
  const withCard = () => {
    Object.assign(db.tables, { academy_candidates: [{ id: 'c1', name: 'Dana Levi', email: 'dana@gmail.com', phone: null, source: 'instagram', athlete_id: null, created_at: null, archived_at: null, accepted_at: null }] });
  };
  it('is asked about before anybody is let in, and "club" approves', async () => {
    withCard();
    const first = await approve();
    expect(first.status).toBe(409);
    expect((await first.json()).code).toBe('waits_for_academy');
    expect(db.tables.athletes).toHaveLength(0);
    expect(db.tables.signup_requests[0].status).toBe('pending');
    expect(mails).toHaveLength(0);
    const again = await POST(new Request('https://example.test/x', { method: 'POST', body: JSON.stringify({ id: 'req-1', action: 'approve', groupId: 'g1', place: 'club' }) }));
    expect((await again.json()).status).toBe('approved');
    expect(mails).toHaveLength(1);
  });
});
