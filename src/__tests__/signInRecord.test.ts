// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onMovedClock } from './helpers/moved-clock';

/** `signin_ledger`: off, not known or no table = the sign-in as before; on = recorded, or no sign-in. */
type Row = Record<string, unknown>;
type Failure = { code?: string; message?: string } | null;
vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));   // here, not only below: ROW is made before the first test
const h = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { verifyOtp: async () => ({ data: { session: h.session, user: { id: 'u1' } }, error: null }) } }) }));
const { createSyntheticSession } = await import('@/lib/auth/synthetic-session');
const { sessionIdOf, RECORD_WAIT_MS, SWITCH_WAIT_MS } = await import('@/lib/auth/sign-in-record');
const { signInAddressHash } = await import('@/lib/auth/sign-in-erase');
const { FEATURES } = await import('@/lib/features/flags');

const SID = '11111111-2222-4333-8444-555555555555';
const token = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const SESSION = { access_token: token({ session_id: SID }), refresh_token: 'r', expires_in: 3600, token_type: 'bearer', extra: 'never sent' };
const SENT = { access_token: SESSION.access_token, refresh_token: 'r', expires_in: 3600, token_type: 'bearer' };

let switches: Row[]; let readFails: Failure; let hangs: boolean; let answers: Failure[];
let memberFails: Failure; let memberHangs: boolean; let writeHangs: boolean; let asked: string[]; let written: Row[]; let ended: unknown[][];

function db() {
  const read = (rows: Row[], error: Failure = null) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'or', 'ilike']) q[m] = () => q;
    q.in = () => (hangs ? new Promise(() => {}) : q);
    q.maybeSingle = () => (memberHangs ? new Promise(() => {}) : Promise.resolve({ data: rows[0] ?? null, error }));
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: error ? null : rows, error }).then(ok);
    return q;
  };
  return {
    from: (table: string) => {
      asked.push(table);
      if (table === 'feature_enablements') return read(switches, readFails);
      if (table === 'athletes') return read([{ id: 'a1', email: 'one@example.test', role: 'runner', status: 'active', created_at: '2026-01-01' }], memberFails);
      return { insert: async (row: Row) => { if (writeHangs) await new Promise(() => {}); const error = answers.shift() ?? null; if (!error) written.push(row); return { error }; } };
    },
    auth: { admin: {
      createUser: async () => ({ data: { user: { id: 'u1', user_metadata: {} } }, error: null }),
      updateUserById: async () => ({ error: null }),
      generateLink: async () => ({ data: { properties: { hashed_token: 'x' } }, error: null }),
      signOut: async (...a: unknown[]) => { ended.push(a); },
    } },
  } as never;
}
const on = (scope_type = 'club', scope_id = '*') => ({ feature: 'signin_ledger', scope_type, scope_id, enabled: true });
const signIn = (meta: Row = { athlete_id: 'a1' }) => createSyntheticSession(db(), 'one@example.test', meta, { way: 'email_code', headers: new Headers({ 'user-agent': 'iPhone' }) });

beforeEach(() => {
  h.session = SESSION;
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  switches = []; readFails = null; hangs = false; memberFails = null; memberHangs = false; writeHangs = false; answers = []; asked = []; written = []; ended = [];
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
const asBefore = (r: Awaited<ReturnType<typeof signIn>>) => {
  expect(r).toEqual({ session: SENT, user: { id: 'u1' } });
  expect(written).toEqual([]);
  expect(ended).toEqual([]);
};

describe('off: a sign-in as it always was', () => {
  it('is off by default', () => expect(FEATURES.signin_ledger.defaultEnabled).toBe(false));
  it('nothing written, and one read beside the work', async () => { asBefore(await signIn()); expect(asked).toEqual(['feature_enablements']); });
  it('the switch is asked for before the session is made, not after it', async () => {
    const d = db() as unknown as { auth: { admin: { createUser: () => Promise<unknown> } } };
    const create = d.auth.admin.createUser; let before: string[] = [];
    d.auth.admin.createUser = () => { before = [...asked]; return create(); };
    await createSyntheticSession(d as never, 'one@example.test', {}, { way: 'apple' });
    expect(before).toEqual(['feature_enablements']);
  });
  it('on for somebody else by name: nothing more is read about this person', async () => { switches = [on('athlete', 'somebody-else')]; asBefore(await signIn()); expect(asked).toEqual(['feature_enablements']); });
  it('on for the club, and off for this person by name', async () => { switches = [on(), { ...on('athlete', 'a1'), enabled: false }]; asBefore(await signIn()); });
  it.each(['', 'short'])('on, and the server has no key (%j): signed in, and nothing written in clear', async (key) => { vi.stubEnv('ENCRYPTION_KEY', key); switches = [on()]; asBefore(await signIn()); });
  it('on for the club, and the member does not answer: the sign-in goes on after a moment', async () => {
    switches = [on()]; memberHangs = true; const { value, ms } = await onMovedClock(() => signIn()); asBefore(value);
    expect(ms).toBe(SWITCH_WAIT_MS);
  });
  it('on for another, and this member could not be read', async () => { switches = [on('athlete', 'somebody-else')]; memberFails = { code: '57014' }; asBefore(await signIn({})); });
  it('the switch could not be read', async () => { readFails = { code: '57014' }; asBefore(await signIn()); });
  it('the switches have no table', async () => { readFails = { code: '42P01' }; asBefore(await signIn()); });
  it('the limits themselves stay short', () => {
    expect(SWITCH_WAIT_MS).toBeLessThanOrEqual(500);
    expect(RECORD_WAIT_MS).toBeLessThanOrEqual(5000);
  });
  it('the switch does not answer: the sign-in goes on after a moment', async () => {
    hangs = true; const { value, ms } = await onMovedClock(() => signIn()); asBefore(value);
    expect(ms).toBe(SWITCH_WAIT_MS);
  });
  it.each(['42P01', 'PGRST205'])('on, and the table is not there yet (%s)', async (code) => { switches = [on()]; answers = [{ code }]; asBefore(await signIn()); });
  it('a client that can read nothing at all', async () => {
    const d = db() as unknown as { from?: unknown }; d.from = undefined;
    asBefore(await createSyntheticSession(d as never, 'one@example.test', {}, { way: 'dev' }) as never);
  });
});

describe('on: recorded, or no sign-in', () => {
  const ROW = { session_id: SID, auth_user_id: 'u1', auth_email_hash: signInAddressHash('One@example.test'), athlete_id: 'a1', way: 'email_code', device: 'iphone' };
  it('one row, no token and no address in it, and the same answer', async () => {
    switches = [on('athlete', 'a1')];
    expect(await signIn()).toEqual({ session: SENT, user: { id: 'u1' } });
    expect(written).toEqual([ROW]);
    expect(ROW.auth_email_hash).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(written)).not.toMatch(/example|h\.ey/);
  });
  it('the app, by the system\'s own agent', async () => {
    switches = [on()];
    await createSyntheticSession(db(), 'one@example.test', { athlete_id: 'a1' }, { way: 'apple', headers: new Headers({ 'user-agent': 'Madregot/4625 CFNetwork/1568.200.51 Darwin/24.1.0' }) });
    expect(written[0].device).toBe('ios_app');
  });
  it('the record does not answer: no session is given', async () => {
    switches = [on()]; writeHangs = true;
    expect(await onMovedClock(() => signIn())).toEqual({ value: { error: 'sign_in_not_recorded' }, ms: RECORD_WAIT_MS });
    expect(ended).toHaveLength(1);
  });
  it('a way that knows only the address finds the member', async () => { switches = [on('athlete', 'a1')]; await signIn({}); expect(written).toEqual([ROW]); });
  it('asked again once', async () => { switches = [on()]; answers = [{ code: '57014' }]; expect((await signIn()).error).toBeUndefined(); expect(written).toHaveLength(1); });
  it('written the first time, though the answer was lost', async () => { switches = [on()]; answers = [{ code: '57014' }, { code: '23505' }]; expect((await signIn()).error).toBeUndefined(); });
  it('not written: no session is given, and the one just made is ended alone', async () => {
    switches = [on()]; answers = [{ code: '57014' }, { code: '57014' }];
    expect(await signIn()).toEqual({ error: 'sign_in_not_recorded' });
    expect(ended).toEqual([[SESSION.access_token, 'local']]);
  });
  it('a token that names no session is not recorded, so it is no sign-in', async () => {
    switches = [on()]; h.session = { ...SESSION, access_token: token({ sub: 'u1' }) };
    expect(await signIn()).toEqual({ error: 'sign_in_not_recorded' });
  });
});

it('sessionIdOf: only a real id', () => {
  expect(sessionIdOf(SESSION.access_token)).toBe(SID);
  for (const t of ['', 'a.b.c', token({ session_id: 'x' }), token({ session_id: 5 })]) expect(sessionIdOf(t)).toBeNull();
});

describe('every door says which way it is', () => {
  const src = join(process.cwd(), 'src');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === '__tests__' ? [] : files(p)) : /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
  const code = files(src).map((f) => [f.slice(src.length + 1), readFileSync(f, 'utf8')] as const);
  const doors = code.flatMap(([f, s]) => [...s.matchAll(/await (?:createSyntheticSession|mintMemberSession)\(|return mintMemberSession\(/g)].map((m) => {
    const call = s.slice(m.index, s.indexOf(';', m.index));
    return `${f} ${/way: '(\w+)'/.exec(call)?.[1] ?? (/, made\)$/.test(call) ? 'passed on' : 'NOT SAID')}`;
  }));

  it('the doors there are', () => {
    expect(doors.sort()).toEqual([
      'app/api/admin/login/route.ts staff_password', 'app/api/auth/apple/route.ts apple', 'app/api/auth/claim-login/route.ts parked_login',
      'app/api/auth/email-code/route.ts email_code', 'app/api/auth/reviewer/route.ts reviewer', 'app/api/auth/silent-session/route.ts remembered_browser',
      'app/api/dev/test-signin/route.ts dev', 'app/api/public/join/verify/route.ts join_code', 'app/api/public/signup/status/route.ts approved_request',
      'app/api/strava/callback/route.ts strava', 'app/api/strava/callback/route.ts strava_join', 'lib/auth/member-session.ts passed on', 'lib/join-flow/account.ts join_code',
    ]);
  });
  it('and no other file makes a session by itself', () => {
    const makes = /auth\.(verifyOtp|signInWith\w+|signUp|exchangeCodeForSession)\(|admin\.generateLink\(/;
    // reviewer: a yes or no, ended at once. resolve: a link from a mail; nothing here sends one. callback: keeps and gives nobody the session.
    expect(code.filter(([, s]) => makes.test(s)).map(([f]) => f).sort()).toEqual(['app/api/auth/reviewer/route.ts', 'app/auth/callback/route.ts', 'app/auth/resolve/page.tsx', 'lib/auth/synthetic-session.ts']);
  });
});
