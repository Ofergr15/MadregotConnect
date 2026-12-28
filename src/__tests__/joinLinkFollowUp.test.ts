// Follow-up to inviteTokenAfterSignIn.test.ts: the approval grant and the public academy form.
// The real routes on an in-memory DB; synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPROVER_EMAILS, COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

const ID = '11111111-1111-4111-8111-111111111111';
const REQ = '22222222-2222-4222-8222-222222222222';
const CARD_TOKEN = 'cd34ab12'.repeat(4);
const APPROVED = '2026-12-01T08:00:00.000Z';
const CREATED = '2026-12-01T08:00:01.000Z';
const DAY = 86_400_000;

const SCHEMA = {
  athletes: ['id', 'name', 'email', 'phone', 'role', 'extra_roles', 'status', 'approved', 'created_at', 'first_seen_at', 'last_seen_at', 'invite_token',
    'group_id', 'onboarding_status', 'coach_id', 'is_academy', 'academy_intake'],
  onboarding_events: ['id', 'step', 'athlete_id'],
  groups: ['id', 'name', 'coach_id'],
  signup_requests: ['id', 'status', 'created_at', 'status_secret_hash', 'status_grant_used_at', 'notify_opt_in_at', 'athlete_id', 'group_id', 'approved_by', 'approved_at', 'intake'],
  academy_candidates: ['id', 'email', 'invited_at', 'source', 'intake', 'invite_token', 'athlete_id', 'accepted_at'],
};
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/features/server', () => ({ readEnablementRows: async () => ({ rows: [], failed: false }), readClubEnablementRows: async () => ({ rows: [], failed: false }) }));
const mint = vi.hoisted(() => vi.fn(async () => ({ ok: true, body: { session: { access_token: 't' } } })));
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: mint }));
vi.mock('@/lib/email', () => ({ notifyAdminNewAcademyRegistration: async () => ({ ok: true }), notifyAcademyFormReceived: async () => ({ ok: true }) }));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => ({ recipients: 0, sent: 0 }), academyManagerIds: async () => [] }));
vi.mock('@/lib/academy/link-server', () => ({ likelyClubMember: async () => null }));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: async () => true }));
const recorded = vi.hoisted(() => vi.fn(async () => 'card-1'));
vi.mock('@/lib/academy/intake-server', () => ({ recordFormCandidate: recorded, invitePrefill: async () => null }));

const { POST: statusRoute } = await import('@/app/api/public/signup/status/route');
const { POST: academyRoute } = await import('@/app/api/academy/register/route');
const { GRANT_DAYS, __resetRateLimit, hashStatusSecret, newStatusSecret } = await import('@/lib/onboarding/signup-status');
const { inviteTokenSpent } = await import('@/lib/auth/invite-token');
const { hashOfEmail } = await import('@/lib/join-flow/tokens');
const SECRET = newStatusSecret();

const me = () => db.tables.athletes.find((a) => a.id === ID)!;
const person = (over: object = {}) => db.tables.athletes.push({
  id: ID, name: 'Noa Barak', email: 'noa@example.test', phone: null, role: 'runner', extra_roles: [], status: 'invited', approved: true, created_at: CREATED,
  first_seen_at: null, last_seen_at: null, invite_token: null, group_id: null, onboarding_status: null, coach_id: COACH_ID, is_academy: false, academy_intake: null, ...over,
});
const poll = async () => (await statusRoute(new Request('https://x.test/s', { method: 'POST', body: JSON.stringify({ id: REQ, secret: SECRET }) }))).json();
const at = (ms: number) => vi.setSystemTime(Date.parse(APPROVED) + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(APPROVED) + 60_000 });
  __resetRateLimit();
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.clearAllMocks();
  db = createMemoryDb({ schema: SCHEMA, unique: { athletes: [['email']] }, defaults: { athletes: () => ({ id: uid() }) } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('the approval grant', () => {
  beforeEach(() => {
    db.tables.signup_requests.push({ id: REQ, status: 'approved', created_at: APPROVED, status_secret_hash: hashStatusSecret(SECRET), status_grant_used_at: null, notify_opt_in_at: null, athlete_id: ID, group_id: null, approved_by: null, approved_at: APPROVED, intake: { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail('noa@example.test') } } });
  });

  it('the applicant who comes back within the days lands signed in, and is marked so at once', async () => {
    person();
    at(GRANT_DAYS * DAY - 60_000);
    expect((await poll()).session).toBeTruthy();
    expect(me().last_seen_at).toEqual(expect.any(String));
    expect(await inviteTokenSpent(db.client as never, ID)).toBe(true);
  });

  it('after them: approved, no session (the app then opens the code sign-in)', async () => {
    person();
    at(GRANT_DAYS * DAY + 60_000);
    const r = await poll();
    expect(r.status).toBe('approved');
    expect(r).not.toHaveProperty('session');
    expect(mint).not.toHaveBeenCalled();
  });

  it.each([
    ['last_seen_at', () => person({ last_seen_at: APPROVED })],
    ['a code just verified', () => { person({ status: 'active' }); db.tables.onboarding_events.push({ id: 'e', step: 'code_verified', athlete_id: ID }); }],
  ])('the owner of the address already signed in (%s): whoever sent the form gets no session', async (_n, prepare) => {
    prepare();
    const r = await poll();
    expect(r.status).toBe('approved');
    expect(r).not.toHaveProperty('session');
    expect(mint).not.toHaveBeenCalled();
  });

  it('a member that cannot be checked: no session now, and the grant is kept', async () => {
    db = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => c !== 'last_seen_at') } });
    db.tables.signup_requests.push({ id: REQ, status: 'approved', created_at: APPROVED, status_secret_hash: hashStatusSecret(SECRET), status_grant_used_at: null, athlete_id: ID, approved_at: APPROVED });
    person();
    expect(await poll()).not.toHaveProperty('session');
    expect(db.tables.signup_requests[0].status_grant_used_at).toBeNull();
  });

  it("an approver's address never gets one", async () => {
    person({ email: APPROVER_EMAILS[0] });
    expect(await poll()).not.toHaveProperty('session');
    expect(mint).not.toHaveBeenCalled();
  });
});

describe('the academy form', () => {
  let ip = 0;
  const form = async (body: object) => {
    const r = await academyRoute(new Request('https://x.test/a', { method: 'POST', headers: { 'x-forwarded-for': `10.7.0.${++ip}` }, body: JSON.stringify({ name: 'Noa Barak', email: 'noa@example.test', ...body }) }));
    return { status: r.status, json: await r.json() };
  };
  const card = () => db.tables.academy_candidates.push({ id: 'card-1', email: null, invited_at: new Date().toISOString(), source: 'new', intake: null, invite_token: CARD_TOKEN, athlete_id: ID, accepted_at: APPROVED });

  it("a signed-in accepted trainee: `alreadyIn` only for the card's link, not for a typed address", async () => {
    person({ onboarding_status: 'academy_pending', is_academy: true, last_seen_at: APPROVED });
    card();
    expect((await form({})).json).toEqual({ success: true });
    expect((await form({ inviteToken: 'ee'.repeat(16) })).json).toEqual({ success: true }); // an unknown link is no link
    expect((await form({ inviteToken: CARD_TOKEN })).json).toEqual({ success: true, alreadyIn: true });
  });

  it.each(APPROVER_EMAILS)('the staff address %# is refused, for a new row and through a card, and nothing is written', async (email) => {
    expect(await form({ email: ` ${email.toUpperCase()} ` })).toMatchObject({ status: 409, json: { error: 'email-not-allowed' } });
    expect(db.tables.athletes).toHaveLength(0);
    person({ onboarding_status: 'academy_pending', is_academy: true, approved: false });
    card();
    expect((await form({ email, inviteToken: CARD_TOKEN })).status).toBe(409);
    expect(me().email).toBe('noa@example.test');
    expect(recorded).not.toHaveBeenCalled();
  });

  it('an approver who already has a row under that address may still send the form', async () => {
    person({ email: APPROVER_EMAILS[0], last_seen_at: APPROVED });
    expect((await form({ email: APPROVER_EMAILS[0] })).status).toBe(200);
  });
});
