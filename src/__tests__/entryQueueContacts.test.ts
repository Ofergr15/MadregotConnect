import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ROLE-AUDIT S7 — GET /api/admin/entry-queue: contact details only for whoever may act on them.
 *
 * The screen is staff-wide, but every action on it needs approver rights (and removing, admin).
 * A coach or academy staff member who is neither still reads the flow — stages, setup, who is
 * waiting — without anybody's address: no member email, no notify address, and an applicant with
 * no athlete row shows a date only: the name too is for whoever decides or is on the 'פניות' list. An approver, the
 * primary admin and the super user get everything as before. The real handler runs against a
 * fake Supabase client; synthetic data only.
 */

const MEMBER = '11111111-1111-4111-8111-111111111111';
const SHELL = '22222222-2222-4222-8222-222222222222';
const NAMELESS = '44444444-4444-4444-8444-444444444444';
const ORPHAN = '33333333-3333-4333-8333-333333333333';

const ATHLETES = [
  { id: MEMBER, name: 'רץ ותיק', email: 'member@example.com', status: 'active', role: 'runner', approved: true },
  { id: SHELL, name: 'ממתין סטרבה', email: 'strava_9@strava.madregot.local', status: 'active', role: 'runner', approved: false },
  { id: NAMELESS, name: null, email: 'nameless@example.com', status: 'active', role: 'runner', approved: true },
];

let onList = false;
let listError: unknown = null;
function from(table: string) {
  const sel: { cols: string } = { cols: '' };
  const b: Record<string, unknown> = {};
  b.maybeSingle = async () => ({ data: onList ? { enabled: true } : null, error: listError });
  for (const m of ['eq', 'not', 'in', 'order', 'range', 'is']) b[m] = () => b;
  b.select = (cols: string) => { sel.cols = cols; return b; };
  const rows = (): unknown[] => {
    if (table === 'athletes') return ATHLETES;
    if (table === 'groups') return [];
    if (table === 'signup_requests') {
      if (sel.cols.includes('notify_email')) return [{ athlete_id: SHELL, notify_email: 'shell-notify@example.com' }];
      if (sel.cols.includes('intake')) return [{ id: ORPHAN, full_name: 'מצטרפת חדשה', intake: { noRace: true, race: 'מרוץ הלילה', academyInterest: true } }];
      return [{ id: ORPHAN, email: 'stranger@example.com', source: 'register', created_at: '2026-12-20T08:00:00Z', group_id: null, athlete_id: null }];
    }
    return [];
  };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(res, rej);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from,
    auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
  }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({
  ...(await orig<typeof import('@/lib/maintenance')>()),
  readMaintenance: async () => ({ on: false, allow: [] }),
}));

type Caller = { athleteId: string; email: string; isStaff: boolean; isSuperUser: boolean; canApprove: boolean; role: string; roles?: readonly string[] };
let caller: Caller;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => (caller.isStaff || caller.isSuperUser
    ? { denied: null, caller }
    : { denied: new Response(JSON.stringify({ error: 'Staff access required' }), { status: 403 }), caller }),
}));

const { GET } = await import('@/app/api/admin/entry-queue/route');

const base = { athleteId: '99999999-9999-4999-8999-999999999999', email: 'staff@example.com', isStaff: true, isSuperUser: false, canApprove: false };
const as = (c: Partial<Caller> & { role: string }) => { caller = { ...base, ...c }; };
const read = async () => {
  const res = await GET(new Request('http://x/api/admin/entry-queue'));
  return { status: res.status, text: await res.clone().text(), body: (await res.json()) as {
    members: Array<{ id: string; name: string; email: string | null; notifyEmail?: string | null }>;
    orphanRequests: Array<{ id: string; email: string; fullName?: string | null; intake?: string[]; createdAt: string | null }>;
  } };
};
const ADDRESSES = ['member@example.com', 'nameless@example.com', 'shell-notify@example.com', 'stranger@example.com'];

beforeEach(() => { onList = false; listError = null; as({ role: 'coach' }); });

describe('S7: a staff member who may not approve reads the queue without contacts', () => {
  for (const role of ['coach', 'academy_coach']) {
    it(`${role}: no email, no notify address, no applicant email or intake anywhere in the answer`, async () => {
      as({ role });
      const { status, text, body } = await read();
      expect(status).toBe(200);
      for (const a of ADDRESSES) expect(text).not.toContain(a);
      expect(text).not.toContain('עניין גם באקדמיה');
      expect(body.members.map((m) => m.email)).toEqual([null, null, null]);
      expect(body.members.find((m) => m.id === SHELL)?.notifyEmail).toBeNull();
      // The flow itself is still there: who is waiting, by name and date.
      expect(body.members.map((m) => m.id).sort()).toEqual([MEMBER, SHELL, NAMELESS].sort());
      expect(body.members.find((m) => m.id === NAMELESS)?.name).toBe('—');
      expect(body.orphanRequests).toEqual([expect.objectContaining({ id: ORPHAN, email: '', intake: [], fullName: null, createdAt: '2026-12-20T08:00:00Z' })]);
      expect(text).not.toContain('מצטרפת חדשה');
      // On the 'פניות' list: the name, and still no address or answers.
      onList = true;
      const listed = await read();
      expect(listed.body.orphanRequests).toEqual([expect.objectContaining({ id: ORPHAN, email: '', intake: [], fullName: 'מצטרפת חדשה' })]);
      for (const a of ADDRESSES) expect(listed.text).not.toContain(a);
      // The list not read is not on the list, and the queue still answers.
      listError = { code: '57014', message: 'timeout' };
      const unread = await read();
      expect([unread.status, unread.body.orphanRequests[0].fullName]).toEqual([200, null]);
    });
  }
  it('the academy manager keeps the members\' contacts; an applicant with no athlete row is a date until on the list', async () => {
    as({ role: 'coach', roles: ['coach', 'academy_manager'] });
    const { text, body } = await read();
    expect(body.members.find((m) => m.id === MEMBER)?.email).toBe('member@example.com');
    expect(body.orphanRequests).toEqual([expect.objectContaining({ id: ORPHAN, email: '', intake: [], fullName: null })]);
    expect(text).not.toMatch(/מצטרפת חדשה|stranger@/);
    onList = true;
    expect((await read()).body.orphanRequests[0]).toMatchObject({ fullName: 'מצטרפת חדשה', email: 'stranger@example.com' });
  });
  it('a runner is still refused outright', async () => {
    as({ role: 'runner', isStaff: false });
    expect((await read()).status).toBe(403);
  });
});

describe('S7: whoever may act keeps every contact', () => {
  for (const [who, c] of [
    ['an approving coach', { role: 'coach', canApprove: true }],
    ['the primary admin', { role: 'admin' }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'] }],
    ['the super user', { role: 'runner', isStaff: false, isSuperUser: true }],
  ] as const) {
    it(`${who}`, async () => {
      as(c);
      const { status, body } = await read();
      expect(status).toBe(200);
      expect(body.members.find((m) => m.id === MEMBER)?.email).toBe('member@example.com');
      expect(body.members.find((m) => m.id === NAMELESS)?.name).toBe('nameless@example.com');
      expect(body.members.find((m) => m.id === SHELL)?.email).toBeNull(); // synthetic: never shown, as before
      expect(body.members.find((m) => m.id === SHELL)?.notifyEmail).toBe('shell-notify@example.com');
      expect(body.orphanRequests).toEqual([expect.objectContaining({ id: ORPHAN, email: 'stranger@example.com', fullName: 'מצטרפת חדשה' })]);
      expect(body.orphanRequests[0].intake?.length).toBeGreaterThan(0);
    });
  }
});
