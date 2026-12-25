import { expect } from 'vitest';

/**
 * R11: a role matrix over the staff / manager / admin gates of the API routes.
 *
 * Each roleGates*.test.ts file mocks the session and the database with the
 * factories below, imports the real route handlers, and calls each one as every
 * role. The gates themselves (lib/auth/self-or-staff.ts, require-admin.ts and the
 * domain wrappers over them) are NOT mocked: what is under test is which role the
 * route lets in.
 *
 * The database is an empty fake: every read answers no rows, every write
 * succeeds and is recorded. So an allowed role reaches the handler and gets its
 * own answer for an empty club (200, or the handler's 400/404 for an empty body),
 * and a refused role must get 403 before any write.
 */

export const ME = '11111111-1111-4111-8111-111111111111';
export const ID = '33333333-3333-4333-8333-333333333333';

const runner = {
  email: 'runner@madregot.local',
  athleteEmail: 'runner@madregot.local',
  athleteId: ME,
  name: 'Runner',
  role: 'runner',
  roles: ['runner'],
  groupId: null,
  athleteStatus: 'active',
  membership: 'active',
  isStaff: false,
  isSuperUser: false,
  canApprove: false,
  isCoreRunner: false,
};

/** A session per role, shaped like lib/auth-session.ts SessionUser. */
export const ROLES = {
  runner,
  core: { ...runner, isCoreRunner: true },
  /** a runner with `is_approver` (canApprove): not staff */
  approver: { ...runner, canApprove: true },
  coach: { ...runner, email: 'coach@madregot.local', athleteEmail: 'coach@madregot.local', role: 'coach', roles: ['coach'], isStaff: true },
  academyCoach: { ...runner, role: 'academy_coach', roles: ['academy_coach'], isStaff: true },
  academyManager: { ...runner, role: 'academy_manager', roles: ['academy_manager'], isStaff: true },
  admin: { ...runner, role: 'admin', roles: ['admin'], isStaff: true },
  super: { ...runner, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, canApprove: true },
} as const;
export type RoleName = keyof typeof ROLES;

/** Who a gate lets in. Everyone not in the set must get 403. */
export const ALLOW = {
  /** any staff role (isStaff) or the super user */
  staff: ['coach', 'academyCoach', 'academyManager', 'admin', 'super'],
  /** club coach or admin; the academy-only roles are refused */
  club: ['coach', 'admin', 'super'],
  /** club coach or admin, and the academy manager (for academy people only) */
  packMove: ['coach', 'academyManager', 'admin', 'super'],
  /** the academy manager, an admin or the super user */
  manager: ['academyManager', 'admin', 'super'],
  /** the super user or an account holding `admin` (require-admin.ts) */
  admin: ['admin', 'super'],
  /** the super user only */
  super: ['super'],
  /** canApprove: an approver runner or the super user, and no staff role by itself */
  approver: ['approver', 'super'],
  /** any staff role, or an approver runner */
  staffOrApprover: ['approver', 'coach', 'academyCoach', 'academyManager', 'admin', 'super'],
} as const satisfies Record<string, readonly RoleName[]>;
export type AllowSet = keyof typeof ALLOW;

/** The role that proves the allowed side, per set: the narrowest role the set admits. */
const PROOF: Record<AllowSet, RoleName> = { staff: 'coach', club: 'coach', packMove: 'academyManager', manager: 'academyManager', admin: 'admin', super: 'super', approver: 'approver', staffOrApprover: 'approver' };

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * [method, route under app/api, who is allowed, what the proof role gets from an
 * empty club with an empty body, options].
 *
 * `reach` is the handler's own answer once the gate let the caller in: 200 when an
 * empty club is a valid answer, or the handler's 400/404 for the empty body. 'any'
 * where the empty fake makes the handler throw (a multipart or storage route): the
 * row then only pins that the gate let the caller through.
 */
export type GateRow = [Method, string, AllowSet, number | 'any', RowOptions?];
export interface RowOptions {
  /** Dynamic segment values, by name. Default: every segment is ID. */
  params?: Record<string, string>;
  /** Query string, without the '?'. */
  query?: string;
  /** JSON body for a write. Default: {}. */
  body?: unknown;
  /** Send a multipart form with these fields instead of a JSON body. */
  form?: Record<string, string>;
}

// ── session + database state, read by the vi.mock factories ────────────────────

export const state: { user: unknown; writes: string[] } = { user: null, writes: [] };

/** For vi.mock('@/lib/auth-session'): only requireSession is replaced. */
export async function authSessionMock(orig: () => Promise<Record<string, unknown>>) {
  return {
    ...(await orig()),
    requireSession: async () =>
      state.user ? { ok: true, user: state.user } : { ok: false, status: 401, error: 'Missing bearer token' },
  };
}

const WRITES = new Set(['insert', 'update', 'upsert', 'delete', 'rpc', 'upload', 'remove']);

function fakeClient(): unknown {
  const chain: unknown = new Proxy(function () {}, {
    get(_t, k) {
      if (k === 'then') return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null, count: 0 }).then(ok, bad);
      if (k === 'single' || k === 'maybeSingle') return () => Promise.resolve({ data: null, error: null });
      if (typeof k === 'symbol') return undefined;
      return (...args: unknown[]) => {
        if (WRITES.has(k)) state.writes.push(String(k) + (typeof args[0] === 'string' ? ` ${args[0]}` : ''));
        return chain;
      };
    },
    apply: () => chain,
  });
  return chain;
}

/** For vi.mock('@/lib/supabase/server'). */
export const supabaseMock = { createServerClient: () => fakeClient() };

// ── calling a route ───────────────────────────────────────────────────────────

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response> | Response;

export async function callAs(
  mod: Record<string, unknown>,
  [method, route, , , opts]: GateRow,
  role: RoleName | null,
): Promise<number> {
  state.user = role ? ROLES[role] : null;
  const url = `https://madregot.test/api/${route}${opts?.query ? `?${opts.query}` : ''}`;
  const init: RequestInit = { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' } };
  if (opts?.form) {
    const form = new FormData();
    for (const [k, v] of Object.entries(opts.form)) form.set(k, v);
    init.headers = { authorization: 'Bearer t' };
    init.body = form;
  } else if (method !== 'GET') init.body = JSON.stringify(opts?.body ?? {});
  const params = new Proxy(opts?.params ?? {}, {
    get: (t, k) => (typeof k === 'string' && k !== 'then' ? (t as Record<string, string>)[k] ?? ID : undefined),
  });
  const res = await (mod[method] as Handler)(new Request(url, init), { params: Promise.resolve(params) });
  return res.status;
}

const DENIED: RoleName[] = Object.keys(ROLES) as RoleName[];

/** Runs one row: no session gets 401, every role outside the set 403, neither with a write; the proof role gets `reach`. */
export async function assertGate(mod: Record<string, unknown>, row: GateRow) {
  const [method, route, allow, reach] = row;
  const allowed = ALLOW[allow] as readonly RoleName[];
  const label = `${method} /api/${route}`;
  state.writes = [];
  expect(await callAs(mod, row, null), `${label} with no session`).toBe(401);
  expect(state.writes, `${label} with no session wrote`).toEqual([]);
  for (const role of DENIED.filter((r) => !allowed.includes(r))) {
    state.writes = [];
    expect(await callAs(mod, row, role), `${label} as ${role}`).toBe(403);
    expect(state.writes, `${label} as ${role} wrote before refusing`).toEqual([]);
  }
  const got = await callAs(mod, row, PROOF[allow]);
  if (reach === 'any') expect([401, 403], `${label} as ${PROOF[allow]}`).not.toContain(got);
  else expect(got, `${label} as ${PROOF[allow]}`).toBe(reach);
  for (const role of allowed.filter((r) => r !== PROOF[allow])) {
    expect([401, 403], `${label} as ${role}`).not.toContain(await callAs(mod, row, role));
  }
}

/** The route module for a row; imported by path, so a table row is all a new route needs. */
export const routeModule = (route: string) =>
  import(/* @vite-ignore */ `/src/app/api/${route}/route.ts`) as Promise<Record<string, unknown>>;
