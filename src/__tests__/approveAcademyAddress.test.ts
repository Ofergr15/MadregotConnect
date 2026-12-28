// The approve button of the entry queue, on a waiting academy account whose card holds another address. Nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

type Q = { table: string; op: string; payload: unknown };
let db: ReturnType<typeof createMemoryDb>;
let before: ((q: Q) => Promise<unknown> | null) | null = null;
let fail: ((q: Q) => { code: string; message: string } | null) | null = null;
const h = vi.hoisted(() => ({ user: {} as Record<string, unknown>, mails: [] as string[], released: [] as Array<string | null>, approvedAtRelease: [] as unknown[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async (a: { email: string | null }) => {
  h.released.push(a.email); h.approvedAtRelease.push(row().approved); return { on: true, released: true };
} }));
vi.mock('@/lib/email', async (orig) => Object.fromEntries(Object.entries(await orig<Record<string, unknown>>()).map(([k, v]) => [k, k.startsWith('notify')
  ? async (m: { email: string }) => { if (k !== 'notifyAdminUserApproved') h.mails.push(m.email); return { ok: true }; } : v])));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {} }));
vi.mock('@/lib/watch/after-approval', () => ({ sendWaitingAfterApproval: () => {} }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => null }));
vi.mock('@/lib/onboarding/approval-sync', () => ({ syncApprovedJoiner: async () => null }));

const { POST } = await import('@/app/api/admin/approve/route');
const ON_CARD = 'card@example.test', ON_ACCOUNT = 'account@example.test', ROW = uid(), CARD = uid();
const row = () => db.tables.athletes.find((a) => a.id === ROW)!;
const card = () => db.tables.academy_candidates[0];
const approver = { email: 'a@example.test', athleteEmail: 'a@example.test', athleteId: uid(), isSuperUser: false, canApprove: true, isStaff: true, role: 'coach', roles: ['coach'] };
const manager = { ...approver, role: 'academy_manager', roles: ['academy_manager'] };
const approve = async (body: object = {}) => {
  const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: ROW, ...body }) }) as never);
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) };
};
const notIn = () => { expect(row().approved).toBe(false); expect(h.released).toEqual([]); expect(h.mails).toEqual([]); };
const accountWrite = (q: Q) => q.table === 'athletes' && q.op === 'update';
const justBeforeWrite = (job: () => void) => { before = (q) => { if (!accountWrite(q)) return null; before = null; job(); return null; }; };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(h, { user: manager, mails: [], released: [], approvedAtRelease: [] });
  before = null; fail = null;
  db = createMemoryDb({
    wait: (q) => before?.(q as Q) ?? null, fail: (q) => fail?.(q as Q) ?? null,
    schema: {
      athletes: ['id', 'name', 'email', 'approved', 'approved_at', 'approved_by', 'removed_at', 'is_academy', 'has_garmin', 'has_strava', 'garmin_auth', 'strava_auth', 'invite_token', 'group_id', 'first_seen_at', 'status', 'role', 'extra_roles', 'is_super_user', 'is_approver', 'is_story_editor'],
      academy_candidates: ['id', 'email', 'athlete_id'], coaches: ['id', 'email'], app_settings: ['key', 'value'],
      signup_requests: ['id', 'athlete_id', 'notify_email', 'created_at'], email_log: ['id', 'template', 'athlete_id', 'status', 'error_code'],
    },
    unique: { athletes: [['email']] },
  });
  db.tables.athletes.push({ id: ROW, name: 'Dana', email: ON_ACCOUNT, approved: false, is_academy: true, group_id: null, status: 'invited', role: 'academy_user', extra_roles: [], invite_token: 'j'.repeat(32), first_seen_at: null });
  db.tables.academy_candidates.push({ id: CARD, email: ON_CARD, athlete_id: ROW });
});

describe('the card and the account hold two addresses', () => {
  it('whoever may accept to the academy is asked which; nothing is written', async () => {
    expect(await approve()).toMatchObject({ status: 409, body: { code: 'email_mismatch', cardEmail: ON_CARD, accountEmail: ON_ACCOUNT } });
    notIn();
  });

  it.each([ON_CARD, ON_ACCOUNT])('and says %s: both hold it, the mail goes there, and it is let through after the write', async (email) => {
    const { body } = await approve({ confirmedEmail: ` ${email.toUpperCase()} ` });
    expect(body).toMatchObject({ success: true, released: true });
    expect(body.signInEmailChanged).toBe(email === ON_CARD ? true : undefined); // only when the account's own was replaced
    expect(row()).toMatchObject({ approved: true, email });
    expect(card().email).toBe(email);
    expect(h).toMatchObject({ mails: [email], released: [email], approvedAtRelease: [true] });
  });

  it('another approver: told who accepts, with neither address, also when they name one', async () => {
    h.user = approver;
    for (const body of [{}, { confirmedEmail: ON_CARD }]) {
      const r = await approve(body);
      expect(r).toMatchObject({ status: 409, body: { code: 'academy_manager_accepts' } });
      expect(r.text).not.toContain('@');
    }
    notIn();
  });

  it('a third address; one that carries staff powers; one another account has: refused, nothing written or let through', async () => {
    expect((await approve({ confirmedEmail: 'third@example.test' })).body.code).toBe('email_mismatch');
    db.tables.coaches.push({ id: uid(), email: ON_CARD });
    expect((await approve({ confirmedEmail: ON_CARD })).body.error).toBe('email-not-allowed');
    db.tables.coaches.length = 0;
    db.tables.athletes.push({ ...row(), id: uid(), email: ON_CARD });
    expect(await approve({ confirmedEmail: ON_CARD })).toMatchObject({ status: 409, body: { code: 'email_in_use' } });
    expect(row().email).toBe(ON_ACCOUNT);
    notIn();
  });
});

it('the card cannot be read: an error, and nobody is let in', async () => {
  fail = (q) => (q.table === 'academy_candidates' ? { code: '57014', message: 'timeout' } : null);
  expect((await approve()).status).toBe(500);
  notIn();
});

it.each([['no card', () => { db.tables.academy_candidates.length = 0; }], ['the same address', () => { card().email = ON_ACCOUNT.toUpperCase(); }], ['a card with none', () => { card().email = null; }]])('%s: any approver lets them in, as before', async (_n, set) => {
  set(); h.user = approver;
  const r = await approve();
  expect(r.status).toBe(200);
  expect(r.body).not.toHaveProperty('signInEmailChanged');
  expect(row()).toMatchObject({ approved: true, email: ON_ACCOUNT });
});

it('an account opened through Strava has no address of its own: as before', async () => {
  row().email = 'strava_1@strava.madregot.local'; h.user = approver;
  expect((await approve()).status).toBe(200);
});

describe('the account changes just before the write', () => {
  it('its address: not let in, and not called approved', async () => {
    card().email = ON_ACCOUNT;
    justBeforeWrite(() => { row().email = 'new@example.test'; });
    expect(await approve()).toMatchObject({ status: 409, body: { code: 'email_mismatch', accountEmail: 'new@example.test' } });
    row().email = ON_ACCOUNT; h.user = approver;
    justBeforeWrite(() => { row().email = 'new@example.test'; });
    const r = await approve();
    expect(r.body.code).toBe('academy_manager_accepts');
    expect(r.text).not.toContain('@');
    notIn();
  });
  it('a club member\'s: the same, to be tried again', async () => {
    Object.assign(row(), { is_academy: false, group_id: 'g' }); db.tables.academy_candidates.length = 0;
    justBeforeWrite(() => { row().email = 'new@example.test'; });
    expect((await approve()).body.code).toBe('email_changed');
    notIn();
    expect((await approve()).body.success).toBe(true);
  });
  it('somebody else approved them: "Already approved", and let through', async () => {
    card().email = ON_ACCOUNT;
    justBeforeWrite(() => { row().approved = true; });
    expect((await approve()).body).toMatchObject({ message: 'Already approved', released: true });
    expect(h.mails).toEqual([]);
  });
});
