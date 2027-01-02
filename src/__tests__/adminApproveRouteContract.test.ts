// Route-level contract for POST /api/admin/approve, for a native entry queue.
// FIXTURE only. Every outbound effect (email, push, maintenance release, joiner
// sync, onboarding event) is stubbed and counted: nothing is sent.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';

const schema: Record<string, string[]> = {
  athletes: ['id', 'name', 'email', 'approved', 'approved_at', 'approved_by', 'is_academy', 'garmin_auth', 'invite_token', 'group_id', 'first_seen_at', 'strava_auth', 'status', 'role', 'extra_roles', 'is_super_user'],
  signup_requests: ['id', 'athlete_id', 'status', 'notify_email', 'email', 'created_at'],
  email_log: ['id', 'template', 'athlete_id', 'status', 'error_code', 'created_at'],
  groups: ['id', 'name'],
  academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'created_at', 'archived_at', 'accepted_at'],
};
const db = createMemoryDb({ schema });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let session: any = null;
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<typeof import('@/lib/auth-session')>()), requireSession: async () => session }));
const fx: Record<string, number> = {};
const count = (k: string) => async () => { fx[k] = (fx[k] ?? 0) + 1; return {}; };
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: count('release') }));
let userMail: { ok: boolean };
let academyMails: Array<{ email: string; link: boolean }> = [];
vi.mock('@/lib/email', () => ({
  notifyUserApproved: async () => { await count('mailUser')(); return userMail; },
  notifyAcademyApproved: async (u: { email: string; token: string | null }) => { academyMails.push({ email: u.email, link: !!u.token }); await count('mailAcademy')(); return userMail; } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: count('push') }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: count('onb'), deviceFromUa: () => null }));
vi.mock('@/lib/onboarding/approval-sync', () => ({ syncApprovedJoiner: count('sync') }));

const approver = { ok: true, user: { athleteId: 'coach', isStaff: true, canApprove: true, isSuperUser: false, email: 'c@example.test', athleteEmail: 'c@example.test' } };
const call = async (body: unknown) => {
  const { POST } = await import('@/app/api/admin/approve/route');
  const res = await POST(new NextRequest('http://x/api/admin/approve', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const row = (id: string) => db.tables.athletes.find((r) => r.id === id)!;
const outbound = () => (fx.mailUser ?? 0) + (fx.mailAcademy ?? 0) + (fx.push ?? 0);

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
  for (const k of Object.keys(fx)) delete fx[k];
  db.tables.athletes.push(
    { id: 'p', name: 'P', email: 'p@example.test', approved: false, is_academy: false, group_id: 'g1', status: 'active' },
    { id: 'nogroup', name: 'N', email: 'n@example.test', approved: false, is_academy: false, group_id: null, status: 'active' },
  );
  session = approver;
  userMail = { ok: true }; academyMails = [];
});

describe('POST /api/admin/approve contract', () => {
  it('401 without a session', async () => {
    session = { ok: false, status: 401, error: 'unauthorized' };
    expect((await call({ athleteId: 'p' })).status).toBe(401);
    expect(row('p').approved).toBe(false);
  });
  it('403 for staff WITHOUT canApprove (role is not enough)', async () => {
    session = { ok: true, user: { ...approver.user, canApprove: false } };
    expect((await call({ athleteId: 'p' })).status).toBe(403);
    expect(row('p').approved).toBe(false);
    expect(outbound()).toBe(0);
  });
  it('400 without athleteId; 404 for an unknown id', async () => {
    expect((await call({})).status).toBe(400);
    expect((await call({ athleteId: 'ghost' })).status).toBe(404);
  });
  it('400 group_required for a club applicant with no pack', async () => {
    expect(await call({ athleteId: 'nogroup' })).toMatchObject({ status: 400, body: { error: 'group_required' } });
    expect(row('nogroup').approved).toBe(false);
  });
  it('somebody who also waits for the academy: asked first, nothing written; "club" approves', async () => {
    db.tables.academy_candidates.push({ id: 'c1', name: 'P', email: 'p@example.test', phone: null, source: 'instagram', athlete_id: null, created_at: null, archived_at: null, accepted_at: null });
    expect(await call({ athleteId: 'p' })).toMatchObject({ status: 409, body: { code: 'waits_for_academy', academy: { from: 'form', sure: true } } });
    expect(row('p').approved).toBe(false);
    expect(outbound()).toBe(0);
    expect((await call({ athleteId: 'p', place: 'club' })).status).toBe(200);
    expect(row('p').approved).toBe(true);
  });
  it('200 approves, stamps approved_by, and notifies once', async () => {
    const r = await call({ athleteId: 'p' });
    expect(r.status).toBe(200);
    expect(row('p')).toMatchObject({ approved: true, approved_by: 'c@example.test' });
    expect(outbound()).toBeGreaterThanOrEqual(1);
  });
  it("the approver is told in the answer whether a mail really went", async () => {
    Object.assign(row('p'), { first_seen_at: '2026-12-01T00:00:00Z' });
    const told = [(await call({ athleteId: 'p' })).body.sync.emailed];
    Object.assign(row('p'), { approved: false });
    userMail = { ok: false };
    told.push((await call({ athleteId: 'p' })).body.sync.emailed);
    // Not signed in yet: the joiner sync is what mails, and here it mailed nothing.
    Object.assign(row('p'), { approved: false, first_seen_at: null });
    told.push((await call({ athleteId: 'p' })).body.sync.emailed);
    expect(told.map(Boolean)).toEqual([true, false, false]);
  });
  it('REPLAY: a second approve is 200 "Already approved", with no second approval mail or push', async () => {
    await call({ athleteId: 'p' });
    const sent = outbound();
    const stamp = row('p').approved_at;
    const r = await call({ athleteId: 'p' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ message: 'Already approved', approved: true });
    expect(row('p').approved_at).toBe(stamp);
    expect(outbound()).toBe(sent);
  });
});

describe('POST /api/admin/approve brings a removed person back', () => {
  const athletes = schema.athletes;
  afterEach(() => { schema.athletes = athletes; });
  it('clears the day they left', async () => {
    schema.athletes = [...athletes, 'removed_at'];
    Object.assign(row('p'), { status: 'removed', removed_at: '2026-10-01T08:00:00Z' });
    expect((await call({ athleteId: 'p' })).status).toBe(200);
    expect(row('p')).toMatchObject({ approved: true, status: 'active', removed_at: null });
  });
});

describe('POST /api/admin/approve concurrency (B30)', () => {
  it('two approvals at once: one flips the row and notifies; the other answers "Already approved" and sends nothing', async () => {
    session = approver;
    const [a, b] = await Promise.all([call({ athleteId: 'p' }), call({ athleteId: 'p' })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const already = [a, b].filter((r) => r.body.message === 'Already approved');
    expect(already).toHaveLength(1);
    expect((fx.mailUser ?? 0) + (fx.push ?? 0) + (fx.mailAcademy ?? 0)).toBeLessThanOrEqual(2);
    expect(fx.onb ?? 0).toBe(1);
  });
});

describe('POST /api/admin/approve with a legacy NULL approved (B30 guard)', () => {
  it('a row whose approved is NULL is still approved, not mistaken for already approved', async () => {
    db.tables.athletes.push({ id: 'legacy', name: 'L', email: 'l@example.test', approved: null, is_academy: false, group_id: 'g1', status: 'active' });
    const r = await call({ athleteId: 'legacy' });
    expect(r.body.message).not.toBe('Already approved');
    expect(db.tables.athletes.find((x) => x.id === 'legacy')!.approved).toBe(true);
  });
});

describe('an academy applicant who came in through Strava', () => {
  const STAND_IN = 'strava_1@strava.madregot.local';
  const applicant = (over: object = {}) => Object.assign(row('p'), { email: STAND_IN, is_academy: true, group_id: null, garmin_auth: null, strava_auth: 'S', ...over });
  const left = (email: string | null, created_at: string, athlete_id = 'p') =>
    db.tables.signup_requests.push({ id: `r${db.tables.signup_requests.length}`, athlete_id, status: 'pending', email: STAND_IN, notify_email: email, created_at });

  it('is told at the address they left last, once, with no join link: they have an account', async () => {
    applicant();
    left('typo@example.com', '2026-12-01T00:00:00Z');
    left('dana@example.com', '2026-12-02T00:00:00Z');
    left('other@example.com', '2026-12-03T00:00:00Z', 'someone-else');
    await call({ athleteId: 'p' });
    await call({ athleteId: 'p' });
    expect(academyMails).toEqual([{ email: 'dana@example.com', link: false }]);
  });
  it('two approvals at once are one mail', async () => {
    applicant(); left('dana@example.com', '2026-12-01T00:00:00Z');
    await Promise.all([call({ athleteId: 'p' }), call({ athleteId: 'p' })]);
    expect(academyMails).toHaveLength(1);
  });
  it('left no address: no mail, and the approver is told so', async () => {
    applicant(); left(null, '2026-12-01T00:00:00Z');
    const r = await call({ athleteId: 'p' });
    expect(academyMails).toEqual([]);
    expect(r.body).toMatchObject({ sync: { emailed: false, emailReason: 'no-address' } });
  });
  it.each(['academy_approved', 'academy_accepted'])('already had an acceptance mail (%s): not a second one', async (template) => {
    applicant(); left('dana@example.com', '2026-12-01T00:00:00Z');
    db.tables.email_log.push({ id: 'l', template, athlete_id: 'p', status: 'delivered', created_at: '2026-12-01T00:00:00Z' });
    await call({ athleteId: 'p' });
    expect(academyMails).toEqual([]);
  });
  it('an earlier try that never went does not count as one', async () => {
    applicant(); left('dana@example.com', '2026-12-01T00:00:00Z');
    db.tables.email_log.push({ id: 'l', template: 'academy_approved', athlete_id: 'p', status: 'skipped', created_at: '2026-12-01T00:00:00Z' });
    await call({ athleteId: 'p' });
    expect(academyMails).toHaveLength(1);
  });
  it.each([['outbound_timeout', 0], [null, 0], ['validation_error', 1]])('an earlier try that is logged as refused (%s): mails now %i', async (error_code, mails) => {
    applicant(); left('dana@example.com', '2026-12-01T00:00:00Z');
    db.tables.email_log.push({ id: 'l', template: 'academy_approved', athlete_id: 'p', status: 'refused', error_code, created_at: '2026-12-01T00:00:00Z' });
    await call({ athleteId: 'p' });
    expect(academyMails).toHaveLength(mails as number);
  });
  it('the mail log could not be read: no mail', async () => {
    applicant(); left('dana@example.com', '2026-12-01T00:00:00Z');
    const had = schema.email_log; delete schema.email_log;
    await call({ athleteId: 'p' });
    schema.email_log = had;
    expect(academyMails).toEqual([]);
  });
  it('a real address on the row is mailed there with the link, as before', async () => {
    applicant({ email: 'dana@example.com', strava_auth: null }); left('other@example.com', '2026-12-01T00:00:00Z');
    await call({ athleteId: 'p' });
    expect(academyMails).toEqual([{ email: 'dana@example.com', link: true }]);
  });
});
