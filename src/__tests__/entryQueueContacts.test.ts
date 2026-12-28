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
const TWIN = '55555555-5555-4555-8555-555555555555';

const ATHLETES = [
  { id: MEMBER, name: 'רץ ותיק', email: 'member@example.com', status: 'active', role: 'runner', approved: true },
  { id: SHELL, name: 'ממתין סטרבה', email: 'strava_9@strava.madregot.local', status: 'active', role: 'runner', approved: false },
  { id: NAMELESS, name: null, email: 'nameless@example.com', status: 'active', role: 'runner', approved: true },
];

let onList = false;
let joinFlow = false;
let listError: unknown = null;
let youth: string[] = [];
/** The address on the waiting form: by default nobody's row. */
let formEmail = 'stranger@example.com';
/** Forms that were turned down. */
let rejected: Array<Record<string, unknown>> = [];
/** The form waits; false = it was decided. */
let formWaits = true;
/** How the turned-down forms were asked for: the column, and how many values in one read. */
let askedIn: Array<[string, number]> = [];
let u21: { data: unknown[] | null; error: unknown } = { data: [], error: null };
function from(table: string) {
  const sel: { cols: string } = { cols: '' };
  const b: Record<string, unknown> = {};
  b.maybeSingle = async () => ({ data: onList ? { enabled: true } : null, error: listError });
  for (const m of ['eq', 'not', 'in', 'order', 'range', 'is']) b[m] = () => b;
  let only: [string, string[]] | null = null;
  b.in = (col: string, values: string[]) => { only = [col, values]; if (sel.cols.includes('rejected_at')) askedIn.push([col, values.length]); return b; };
  b.select = (cols: string) => { sel.cols = cols; return b; };
  const rows = (): unknown[] => {
    if (table === 'athletes') return ATHLETES;
    if (table === 'groups') return [];
    if (table === 'feature_enablements') return joinFlow ? ['native_join_flow', 'signup_rejection_mail'].map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })) : [];
    if (table === 'signup_requests') {
      if (sel.cols.includes('notify_email')) return [{ athlete_id: SHELL, notify_email: 'shell-notify@example.com' }];
      if (sel.cols.includes('rejected_at')) return rejected.filter((r) => !only || only[1].includes(r[only[0]] as string));
      if (!formWaits) return [];
      if (sel.cols.includes('intake')) return [{ id: ORPHAN, full_name: 'מצטרפת חדשה', intake: { noRace: true, race: 'מרוץ הלילה', academyInterest: true, joiner: { birthDate: '2010-01-02', guardianPhone: '050-000-0001', proven: 'x' } } }];
      return [{ id: ORPHAN, email: formEmail, source: 'register', created_at: '2026-12-20T08:00:00Z', group_id: null, athlete_id: null }];
    }
    return [];
  };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(table === 'u21_registrations' ? u21 : { data: sel.cols === 'id, is_youth' ? youth.map((id) => ({ id, is_youth: true })) : rows(), error: null }).then(res, rej);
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
const { clearYouthCache } = await import('@/lib/youth/world');

const base = { athleteId: '99999999-9999-4999-8999-999999999999', email: 'staff@example.com', isStaff: true, isSuperUser: false, canApprove: false };
const as = (c: Partial<Caller> & { role: string }) => { caller = { ...base, ...c }; };
const read = async () => {
  const res = await GET(new Request('http://x/api/admin/entry-queue'));
  return { status: res.status, text: await res.clone().text(), body: (await res.json()) as {
    members: Array<{ id: string; name: string; email: string | null; notifyEmail?: string | null; unplaced?: boolean; matchCandidates?: Array<{ id: string }> }>;
    orphanRequests: Array<{ id: string; email: string; fullName?: string | null; intake?: string[]; createdAt: string | null }>;
  } };
};
const ADDRESSES = ['member@example.com', 'nameless@example.com', 'shell-notify@example.com', 'stranger@example.com'];

beforeEach(() => { askedIn = []; rejected = []; formWaits = true; formEmail = 'stranger@example.com'; onList = false; joinFlow = false; vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); listError = null; u21 = { data: [], error: null }; youth = []; clearYouthCache(); as({ role: 'coach' }); });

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
  const shell = (b: Awaited<ReturnType<typeof read>>['body']) => b.members.find((m) => m.id === SHELL)!;
  it('somebody waiting who already has an account: a dash and no look-alikes, for whoever neither decides nor is on the list', async () => {
    ATHLETES.push({ id: TWIN, name: 'ממתין סטרבה', email: 'twin@example.com', status: 'active', role: 'runner', approved: true });
    try {
      for (const c of [{ role: 'coach' }, { role: 'coach', roles: ['coach', 'academy_manager'] }]) {
        as(c); onList = false;
        const { body } = await read();
        expect(shell(body)).toMatchObject({ name: '—', email: null, notifyEmail: null, unplaced: false, matchCandidates: [] });
        // Approved members stay as they were.
        expect(body.members.filter((m) => m.id === MEMBER || m.id === TWIN).map((m) => m.name).sort()).toEqual(['ממתין סטרבה', 'רץ ותיק']);
        onList = true;
        expect(shell((await read()).body)).toMatchObject({ name: 'ממתין סטרבה', unplaced: true, matchCandidates: [expect.objectContaining({ id: TWIN })] });
      }
      onList = false;
      as({ role: 'coach', canApprove: true });
      expect(shell((await read()).body)).toMatchObject({ name: 'ממתין סטרבה', unplaced: true, matchCandidates: [expect.objectContaining({ id: TWIN })] });
    } finally { ATHLETES.pop(); }
  });
  it('under 21: no name, mail or answers for whoever is on the list; whoever decides keeps them', async () => {
    onList = true;
    u21.data = [{ email: 'Stranger@Example.com' }]; youth = [SHELL];
    for (const c of [{ role: 'coach' }, { role: 'coach', roles: ['coach', 'academy_manager'] }]) {
      as(c);
      const { text, body } = await read();
      expect(body.orphanRequests[0]).toMatchObject({ id: ORPHAN, fullName: null, email: '', intake: [] });
      expect(shell(body).name).toBe('—');
      expect(text).not.toMatch(/מצטרפת חדשה|stranger@|ממתין סטרבה/i);
    }
    for (const c of [{ role: 'coach', canApprove: true }, { role: 'admin' }]) {
      as(c);
      const { body } = await read();
      expect([body.orphanRequests[0].fullName, body.orphanRequests[0].email, shell(body).name]).toEqual(['מצטרפת חדשה', 'stranger@example.com', 'ממתין סטרבה']);
    }
  });
  it('under 21 by the address a Strava sign-in left, and never as somebody else\'s look-alike', async () => {
    onList = true;
    u21.data = [{ email: 'shell-notify@example.com' }];
    expect(shell((await read()).body).name).toBe('—');
    u21.data = []; youth = [TWIN];
    ATHLETES.push({ id: TWIN, name: 'ממתין סטרבה', email: 'twin@example.com', status: 'active', role: 'runner', approved: false });
    try {
      clearYouthCache();
      expect(shell((await read()).body)).toMatchObject({ name: 'ממתין סטרבה', matchCandidates: [] });
    } finally { ATHLETES.pop(); }
  });
  it('who is under 21 was not read: nobody waiting is named, and the queue still answers; no such table = nobody is', async () => {
    onList = true;
    u21 = { data: null, error: { code: '57014', message: 'timeout' } };
    const { status, body } = await read();
    expect([status, body.orphanRequests[0].fullName, shell(body).name]).toEqual([200, null, '—']);
    u21 = { data: null, error: { code: '42P01', message: 'no table' } };
    expect((await read()).body.orphanRequests[0].fullName).toBe('מצטרפת חדשה');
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

describe('the new sign-up form: the birth date and the parent\'s phone', () => {
  it('only for whoever may approve, and only while the flow is on', async () => {
    as({ role: 'coach', canApprove: true });
    expect((await read()).text).not.toMatch(/2010-01-02|joiner|050-000-0001/);
    joinFlow = true;
    expect((await read()).body.orphanRequests[0]).toMatchObject({ joiner: { birthDate: '2010-01-02', guardianPhone: '050-000-0001', minor: true, addressProven: false } });
    // An admin or a coach who may not approve: not even the name of the field.
    for (const role of ['admin', 'coach', 'academy_coach']) {
      as({ role });
      expect((await read()).text, role).not.toMatch(/2010-01-02|joiner|050-000-0001/);
    }
  });
});

describe('a form sent by somebody who already has an invited row', () => {
  const INVITED = '66666666-6666-4666-8666-666666666666';
  const withRow = async (more: object, run: () => Promise<void>) => {
    ATHLETES.push({ id: INVITED, name: 'מוזמנת ישנה', email: 'invited@example.com', status: 'invited', role: 'runner', approved: false, ...more } as (typeof ATHLETES)[number]);
    formEmail = 'invited@example.com'; joinFlow = true;
    try { await run(); } finally { ATHLETES.pop(); }
  };
  const card = (b: unknown) => (b as { members: Array<{ id: string; request?: unknown }> }).members.find((m) => m.id === INVITED)!;
  it('whoever may approve reads its answers on that card, once', async () => {
    await withRow({}, async () => {
      as({ role: 'coach', canApprove: true });
      const { body } = await read();
      expect(card(body).request).toMatchObject({ id: ORPHAN, email: 'invited@example.com', fullName: 'מצטרפת חדשה', intake: expect.arrayContaining([expect.any(String)]), joiner: { birthDate: '2010-01-02', guardianPhone: '050-000-0001', minor: true } });
      expect(body.orphanRequests).toEqual([]);
    });
  });
  it('the flow off: the card is as before, for whoever may approve too', async () => {
    await withRow({}, async () => {
      as({ role: 'coach', canApprove: true });
      joinFlow = false; rejected = [{ email: 'invited@example.com', athlete_id: null, rejected_at: '2026-12-21T08:00:00Z', created_at: null }];
      const { text, body } = await read();
      expect(Object.keys(card(body)).filter((k) => k.startsWith('request'))).toEqual([]);
      expect(body.orphanRequests).toEqual([]);
      expect(text).not.toMatch(/מצטרפת חדשה|joiner|requestDeclinedAt/);
    });
  });
  it('turned down: the row stays, and whoever may approve reads when; nobody else', async () => {
    await withRow({}, async () => {
      formWaits = false;
      const at = (d: string, more: object = {}) => ({ email: 'invited@example.com', athlete_id: null, rejected_at: `2026-12-${d}T08:00:00Z`, created_at: null, ...more });
      rejected = [at('21'), at('22'), at('24', { email: 'Invited@example.com' }), at('25', { athlete_id: MEMBER })];
      as({ role: 'coach', canApprove: true });
      expect(card((await read()).body)).toMatchObject({ approved: false, requestDeclinedAt: '2026-12-22T08:00:00Z' });
      // Under an address this server made up, it is theirs by the row.
      rejected.push(at('23', { email: 'strava_5@strava.madregot.local', athlete_id: INVITED }));
      expect(card((await read()).body)).toMatchObject({ requestDeclinedAt: '2026-12-23T08:00:00Z' });
      // A new form waits: that one is on the card.
      formWaits = true;
      const again = card((await read()).body);
      expect(again).toMatchObject({ request: { id: ORPHAN } });
      expect(again).not.toHaveProperty('requestDeclinedAt');
      formWaits = false;
      for (const c of [{ role: 'coach' }, { role: 'admin' }, { role: 'runner', isStaff: false, isSuperUser: true }]) { as(c); expect((await read()).text).not.toContain('requestDeclinedAt'); }
    });
  });
  it('many who wait: the turned-down forms are read in parts of 100, and the last part counts', async () => {
    joinFlow = true; formWaits = false;
    const many = Array.from({ length: 249 }, (_, i) => ({ id: `77777777-7777-4777-8777-${String(i).padStart(12, '0')}`, name: `Runner ${i}`, email: `r${i}@example.com`, status: 'invited', role: 'runner', approved: false }));
    ATHLETES.push(...many);
    try {
      const at = '2026-12-22T08:00:00Z';
      rejected = [{ email: 'r0@example.com', athlete_id: null, rejected_at: at }, { email: 'r248@example.com', athlete_id: null, rejected_at: at }, { email: 'x@strava.madregot.local', athlete_id: many[247].id, rejected_at: at }];
      as({ role: 'coach', canApprove: true });
      const { body } = await read();
      expect((body.members as unknown as Array<{ id: string; requestDeclinedAt?: string }>).filter((m) => m.requestDeclinedAt).map((m) => m.id).sort()).toEqual([many[0].id, many[247].id, many[248].id]);
      // 249, and the one who always waits in this file.
      expect(askedIn).toEqual([['email', 100], ['email', 100], ['email', 50], ['athlete_id', 100], ['athlete_id', 100], ['athlete_id', 50]]);
    } finally { ATHLETES.splice(-many.length); }
  });
  it('no answer to "approved" on the row: the form is on that card too', async () => {
    await withRow({ approved: null }, async () => {
      as({ role: 'coach', canApprove: true });
      expect(card((await read()).body)).toMatchObject({ approved: false, request: { id: ORPHAN } });
    });
  });
  it('nobody else, on the list or not: as GET /api/admin/join-requests', async () => {
    await withRow({}, async () => {
      for (const c of [{ role: 'coach' }, { role: 'academy_coach' }, { role: 'coach', roles: ['coach', 'academy_manager'] }, { role: 'admin' }, { role: 'runner', isStaff: false, isSuperUser: true }]) {
        for (const listed of [false, true]) {
          as(c); onList = listed;
          const { status, text, body } = await read();
          expect(status).toBe(200);
          expect(card(body), JSON.stringify(c)).not.toHaveProperty('request');
          expect(text).not.toMatch(/מצטרפת חדשה|2010-01-02|joiner|050-000-0001|עניין גם באקדמיה/);
        }
      }
    });
  });
  it.each([['approved', { approved: true, status: 'active' }], ['removed', { status: 'removed' }], ['the academy', { is_academy: true }], ['another spelling', { email: 'Invited@example.com' }]])('%s: the card is as before', async (_n, more) => {
    await withRow(more, async () => {
      as({ role: 'coach', canApprove: true });
      const { body } = await read();
      expect(card(body)).not.toHaveProperty('request');
      expect(body.orphanRequests).toEqual([]);
    });
  });
});

describe('a row with no answer to "approved"', () => {
  const ROW = '66666666-6666-4666-8666-666666666666';
  const one = async (row: Record<string, unknown>) => {
    const list = ATHLETES as Array<Record<string, unknown>>;
    list.push({ id: ROW, name: 'מוזמנת חדשה', email: 'invited@example.com', role: 'runner', ...row });
    try {
      const { body, text } = await read();
      const m = (body.members as unknown as Array<{ id: string; name: string; approved: boolean; stage: string }>).find((x) => x.id === ROW)!;
      return { m, text };
    } finally { list.pop(); }
  };
  it('invited: waits, like a row that says no', async () => {
    as({ role: 'admin', canApprove: true });
    const { m } = await one({ status: 'invited', approved: null });
    expect(m).toMatchObject({ approved: false, name: 'מוזמנת חדשה' });
    expect(m).toEqual((await one({ status: 'invited', approved: false })).m);
  });
  it('invited: who it is stays with whoever decides, like anybody who waits', async () => {
    const { m, text } = await one({ status: 'invited', approved: null });
    expect(m).toMatchObject({ approved: false, name: '—' });
    expect(text).not.toMatch(/מוזמנת חדשה|invited@/);
  });
  it('any other status, a yes, or no such column: in, as before', async () => {
    as({ role: 'admin', canApprove: true });
    for (const status of ['active', 'inactive', 'disconnected', 'removed', null]) expect((await one({ status, approved: null })).m.approved, String(status)).toBe(true);
    expect((await one({ status: 'invited', approved: true })).m.approved).toBe(true);
    expect((await one({ status: 'invited' })).m.approved).toBe(true);
  });
});
