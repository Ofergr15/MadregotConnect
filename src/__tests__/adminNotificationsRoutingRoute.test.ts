import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET / PUT /api/admin/notifications — the Control Room screen that edits
 * `notification_routing` and previews who each management alert reaches.
 *
 * notificationRouting.test.ts pins the read every sender goes through
 * (lib/notifications/routing.ts). This file pins the route in front of the table:
 *
 *  - ADMIN-ONLY, where most admin routes are staff-gated: the write decides who
 *    hears that an athlete reported pain, and a coach account must not be able to
 *    silence that channel for everyone.
 *  - THE WRITE IS VALIDATED against the app's own lists. A `runner` row would fan a
 *    private report out to the club the day the read stopped filtering it, and a
 *    made-up kind is a row no screen shows.
 *  - AN UNAPPLIED MIGRATION is a 409 the screen can explain, not a 500.
 *  - THE PREVIEW MATCHES THE SEND: the people listed under a kind are the people
 *    `recipientsForKind` resolves, the owner's own account included.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));

type Op = { table: string; calls: Array<[string, unknown[]]> };
type Answer = { data: unknown[] | null; error: { code?: string; message?: string } | null };
let ops: Op[] = [];
let respond: (op: Op) => Answer = () => ({ data: [], error: null });

function chainFor(record: Op): unknown {
  return new Proxy({}, {
    get(_t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve().then(() => respond(record)).then(resolve, reject);
      }
      return (...args: unknown[]) => {
        record.calls.push([prop as string, args]);
        return chainFor(record);
      };
    },
  });
}

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const record: Op = { table, calls: [] };
      ops.push(record);
      return chainFor(record);
    },
  }),
}));

const { GET, PUT } = await import('@/app/api/admin/notifications/route');
const { ROUTABLE_ROLES, ROUTED_KINDS } = await import('@/lib/notifications/routing');
const { CATEGORIES } = await import('@/lib/notifications/prefs');
const { SUPER_USER_EMAIL } = await import('@/lib/constants');

const ADMIN = { athleteId: 'admin-1', isSuperUser: false, isStaff: true, role: 'admin', roles: ['admin'] };
const COACH = { athleteId: 'coach-1', isSuperUser: false, isStaff: true, role: 'coach', roles: ['coach'] };

const asCaller = (caller: Record<string, unknown>) =>
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller });

const get = () => GET(new Request('https://x/api/admin/notifications'));
const put = (body: unknown) => PUT(new Request('https://x/api/admin/notifications', {
  method: 'PUT',
  body: typeof body === 'string' ? body : JSON.stringify(body),
}));

const upserts = () => ops.filter((o) => o.calls.some(([m]) => m === 'upsert'));

/** The club: one admin, one coach, a runner and the owner, who runs with the club as a runner. */
const PEOPLE = [
  { id: 'admin-1', name: 'Admin', email: 'admin@example.com', role: 'admin', notification_prefs: null },
  { id: 'coach-1', name: 'Coach', email: 'coach@example.com', role: 'coach', notification_prefs: { management: false } },
  { id: 'runner-1', name: 'Runner', email: 'runner@example.com', role: 'runner', notification_prefs: { language: 'en' } },
  { id: 'owner', name: 'Owner', email: SUPER_USER_EMAIL, role: 'runner', notification_prefs: null },
];

function club(routing: Array<[string, string, boolean]> | 'missing', devices: string[] = []) {
  respond = (op) => {
    if (op.table === 'notification_routing') {
      if (routing === 'missing') return { data: null, error: { code: '42P01' } };
      return { data: routing.map(([kind, role, enabled]) => ({ kind, role, enabled })), error: null };
    }
    if (op.table === 'athletes') return { data: PEOPLE, error: null };
    if (op.table === 'push_subscriptions') {
      // fetchAllRows pages with .range(from, to); one short page ends it.
      return { data: devices.map((athlete_id) => ({ athlete_id })), error: null };
    }
    return { data: [], error: null };
  };
}

const kindOf = (body: { kinds: Array<{ kind: string }> }, kind: string) =>
  body.kinds.find((k) => k.kind === kind) as unknown as {
    roles: Record<string, boolean>;
    recipients: Array<{ id: string; role: string; devices: number; muted: boolean }>;
  };

beforeEach(() => {
  ops = [];
  asCaller(ADMIN);
  club([]);
});

describe('admin gate', () => {
  it.each([
    ['GET', () => get()],
    ['PUT', () => put({ kind: 'problem_report', role: 'coach', enabled: true })],
  ])('%s refuses a coach with 403 and touches no table', async (_m, send) => {
    asCaller(COACH);
    expect((await send()).status).toBe(403);
    expect(ops).toHaveLength(0);
  });

  it('passes the session refusal through unchanged', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response('nope', { status: 401 }), caller: null });
    expect((await get()).status).toBe(401);
    expect((await put({ kind: 'problem_report', role: 'coach', enabled: true })).status).toBe(401);
    expect(ops).toHaveLength(0);
  });

  it('admits an admin held as an extra role, and the super user', async () => {
    asCaller({ ...COACH, roles: ['coach', 'admin'] });
    expect((await get()).status).toBe(200);
    asCaller({ ...COACH, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: true });
    expect((await get()).status).toBe(200);
  });
});

describe('PUT — one cell of the grid', () => {
  it('upserts the cell on (kind, role)', async () => {
    const res = await put({ kind: 'feedback_alert', role: 'coach', enabled: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, kind: 'feedback_alert', role: 'coach', enabled: true });
    const [op] = upserts();
    expect(op.table).toBe('notification_routing');
    const [row, opts] = op.calls.find(([m]) => m === 'upsert')![1] as [Record<string, unknown>, unknown];
    expect(row).toMatchObject({ kind: 'feedback_alert', role: 'coach', enabled: true });
    expect(opts).toEqual({ onConflict: 'kind,role' });
  });

  it('writes enabled: false as a real "off", not as a delete', async () => {
    expect((await put({ kind: 'problem_report', role: 'admin', enabled: false })).status).toBe(200);
    const [row] = upserts()[0].calls.find(([m]) => m === 'upsert')![1] as [Record<string, unknown>];
    expect(row.enabled).toBe(false);
  });

  it.each([
    ['a role the screen never offers', { kind: 'feedback_alert', role: 'runner', enabled: true }],
    ['a role in the wrong case', { kind: 'feedback_alert', role: 'Admin', enabled: true }],
    ['a kind outside the catalogue', { kind: 'not_a_kind', role: 'admin', enabled: true }],
    ['no kind', { role: 'admin', enabled: true }],
    ['no role', { kind: 'problem_report', enabled: true }],
    ['enabled as a string', { kind: 'problem_report', role: 'admin', enabled: 'true' }],
    ['enabled as a number', { kind: 'problem_report', role: 'admin', enabled: 1 }],
    ['no enabled', { kind: 'problem_report', role: 'admin' }],
  ])('rejects %s with 400 and writes nothing', async (_label, body) => {
    expect((await put(body)).status).toBe(400);
    expect(upserts()).toHaveLength(0);
  });

  it('rejects a body that is not JSON with 400', async () => {
    expect((await put('{not json')).status).toBe(400);
    expect(upserts()).toHaveLength(0);
  });

  it('accepts every catalogued kind for every routable role', async () => {
    for (const { kind } of ROUTED_KINDS) {
      for (const role of ROUTABLE_ROLES) {
        expect((await put({ kind, role, enabled: true })).status, `${kind}/${role}`).toBe(200);
      }
    }
  });

  it('answers 409 migration-missing when the table is not there yet', async () => {
    respond = () => ({ data: null, error: { code: '42P01' } });
    const res = await put({ kind: 'problem_report', role: 'admin', enabled: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('migration-missing');
  });

  it('answers 500 on any other write error', async () => {
    respond = () => ({ data: null, error: { code: '23505', message: 'boom' } });
    expect((await put({ kind: 'problem_report', role: 'admin', enabled: true })).status).toBe(500);
  });
});

describe('GET — the grid and its recipient preview', () => {
  it('migrated: false when the table is missing; every kind still listed, every cell off', async () => {
    club('missing');
    const body = await (await get()).json();
    expect(body.migrated).toBe(false);
    expect(body.kinds.map((k: { kind: string }) => k.kind)).toEqual(ROUTED_KINDS.map((k) => k.kind));
    for (const k of body.kinds) {
      expect(Object.values(k.roles).every((v) => v === false)).toBe(true);
    }
  });

  it('lists only the people holding an enabled role, with their device count and mute', async () => {
    club([
      ['feedback_alert', 'coach', true],
      ['feedback_alert', 'admin', false],
    ], ['coach-1', 'coach-1', 'admin-1']);
    const body = await (await get()).json();
    expect(body.migrated).toBe(true);
    const k = kindOf(body, 'feedback_alert');
    expect(k.roles).toEqual({ admin: false, coach: true, academy_coach: false });
    // The coach turned `management` off: on the list, but muted — what the send drops.
    expect(k.recipients).toEqual([
      expect.objectContaining({ id: 'coach-1', role: 'coach', devices: 2, muted: true }),
    ]);
  });

  it('a runner row in the table neither ticks a box nor lists a runner', async () => {
    club([['feedback_alert', 'runner', true]]);
    const k = kindOf(await (await get()).json(), 'feedback_alert');
    expect(Object.keys(k.roles).sort()).toEqual([...ROUTABLE_ROLES].sort());
    expect(k.recipients.map((r) => r.role)).not.toContain('runner');
  });

  it('an admin-routed kind lists the owner\'s own account, as recipientsForKind sends to it', async () => {
    // routing.ts adds the account at SUPER_USER_EMAIL to every admin-routed kind
    // (he runs with the club as role 'runner'). A preview without him is the
    // "screen says one thing, phones get another" bug the routing table exists to end.
    club([['problem_report', 'admin', true]], ['owner']);
    const k = kindOf(await (await get()).json(), 'problem_report');
    expect(k.recipients.map((r) => r.id).sort()).toEqual(['admin-1', 'owner']);
    expect(k.recipients.find((r) => r.id === 'owner')).toMatchObject({ devices: 1 });
  });

  it('a kind not routed to admins does not list the owner', async () => {
    club([['store_order', 'coach', true], ['store_order', 'admin', false]]);
    const k = kindOf(await (await get()).json(), 'store_order');
    expect(k.recipients.map((r) => r.id)).toEqual(['coach-1']);
  });

  it('lists the owner once when he also holds the admin role', async () => {
    const base = respond;
    club([['problem_report', 'admin', true]]);
    const routed = respond;
    respond = (op) => (op.table === 'athletes'
      ? { data: PEOPLE.map((p) => (p.id === 'owner' ? { ...p, role: 'admin' } : p)), error: null }
      : routed(op));
    const k = kindOf(await (await get()).json(), 'problem_report');
    expect(k.recipients.map((r) => r.id).sort()).toEqual(['admin-1', 'owner']);
    respond = base;
  });

  it('people carry exactly the categories — never the notification language riding in the prefs', async () => {
    const body = await (await get()).json();
    for (const p of body.people) {
      expect(Object.keys(p.prefs).sort()).toEqual([...CATEGORIES].sort());
    }
    expect(body.people.find((p: { id: string }) => p.id === 'runner-1').prefs).not.toHaveProperty('language');
  });

  it('never ships a device endpoint, only the count', async () => {
    club([], ['runner-1']);
    const text = JSON.stringify(await (await get()).json());
    expect(text).not.toMatch(/endpoint|p256dh|auth_key/);
    const subs = ops.find((o) => o.table === 'push_subscriptions')!;
    expect(subs.calls.find(([m]) => m === 'select')?.[1]).toEqual(['athlete_id']);
  });

  it('a failed device read shows zero devices rather than failing the screen', async () => {
    const routed = respond;
    respond = (op) => (op.table === 'push_subscriptions' ? { data: null, error: { message: 'down' } } : routed(op));
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).people.every((p: { devices: number }) => p.devices === 0)).toBe(true);
  });

  it('answers 500 when the members cannot be read', async () => {
    respond = (op) => (op.table === 'athletes' ? { data: null, error: { message: 'down' } } : { data: [], error: null });
    expect((await get()).status).toBe(500);
  });
});
