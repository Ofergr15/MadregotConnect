// Somebody deleted their account and comes back with the same Strava. The dead row held their unique
// Strava id. The real callback on an in-memory DB; Strava's token exchange is a stub. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { signLinkState, reserveLinkState } from '@/lib/strava/link-state';
import { releaseStravaFromDeleted } from '@/lib/account/release-strava';
import { isProvenDeleted } from '@/lib/account/deleted-proof';

const DEAD = '11111111-1111-4111-8111-111111111111';
const NEW = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';
const S = 777;
const TOKEN = 'ab12cd34'.repeat(4);
const COLUMNS = ['id', 'name', 'email', 'role', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth',
  'strava_enabled', 'data_source', 'avatar_url', 'coach_id', 'invite_token', 'onboarding_status', 'strava_connected_at'];
let db = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
const sessions: Array<{ email: string; athlete_id: string }> = [];
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async (_a: unknown, email: string, meta: { athlete_id: string }) => {
    sessions.push({ email, athlete_id: meta.athlete_id });
    return { session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null };
  },
}));
const merges: unknown[] = [];
vi.mock('@/lib/auth/merge-athletes', () => ({ mergeAthleteRows: async (_a: unknown, x: unknown) => { merges.push(x); return { merged: false, error: 'refusing' }; } }));
const queued: Array<{ athleteId: string }> = [];
vi.mock('@/lib/signup-queue', () => ({ queuePendingStravaSignup: async (x: { athleteId: string }) => { queued.push(x); } }));
vi.mock('@/lib/onboarding/events', () => ({ deviceFromUa: () => 'test', recordOnbEvent: async () => undefined }));

const row = (id = DEAD) => db.tables.athletes.find((a) => a.id === id)!;
const holders = () => db.tables.athletes.filter((a) => a.strava_athlete_id === S).map((a) => a.id);
const base = { role: 'runner', created_at: '2026-01-01T00:00:00Z', strava_auth: null, garmin_auth: null, strava_enabled: false, data_source: 'garmin', avatar_url: null, coach_id: 'c', strava_athlete_id: null };

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      athletes: COLUMNS, coaches: ['id', 'email', 'name'], signup_requests: ['id', 'athlete_id', 'full_name'],
      login_handoffs: ['challenge', 'auth_email', 'expires_at'], app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { athletes: [['strava_athlete_id'], ['email']], app_settings: [['key']] },
  });
  sessions.length = 0; merges.length = 0; queued.length = 0;
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'ab'.repeat(32), STRAVA_CLIENT_ID: 'c', STRAVA_CLIENT_SECRET: 's', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', SUPABASE_SERVICE_ROLE_KEY: 't' })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_at: 9999999999, athlete: { id: S, firstname: 'Dana', lastname: 'Back' } })));
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  // Deleted before deletions cleared the Strava id, and nobody has been back since.
  db.tables.athletes.push({ ...base, id: DEAD, name: 'חבר/ה לשעבר', email: `deleted+${DEAD}@invalid`, status: 'removed', approved: true, strava_athlete_id: S });
});

const callback = async (state: string) => {
  const { GET } = await import('@/app/api/strava/callback/route');
  const r = await GET(new Request(`https://www.madregot.app/api/strava/callback?code=c&state=${encodeURIComponent(state)}`));
  const l = new URL(r.headers.get('location')!);
  return l.pathname + l.search;
};
const connect = async (id = NEW) => { const st = signLinkState(id)!; await reserveLinkState(db.client as never, st, id); return callback(st); };
const joinNew = (over: object = {}) => db.tables.athletes.push({ ...base, id: NEW, name: 'Dana Back', email: 'dana@example.test', status: 'active', approved: true, ...over });
/** What an earlier Strava sign-in, before this fix, wrote on the dead row. */
const adopted = () => Object.assign(row(), { name: 'Dana Back', strava_auth: 'enc', strava_enabled: true, avatar_url: 'https://pic' });

describe.each([['untouched', () => {}], ['already adopted by an earlier Strava sign-in', adopted]])('the dead row is %s', (_n, prepare) => {
  beforeEach(() => { prepare(); });

  it('sign in with Strava: a NEW person waiting for approval, not the dead row', async () => {
    expect(await callback('login')).toMatch(/^\/auth\/resolve/);
    expect(db.tables.athletes).toHaveLength(2);
    const fresh = db.tables.athletes[1];
    expect(fresh).toMatchObject({ status: 'invited', approved: false, strava_athlete_id: S, email: `strava_${S}@strava.madregot.local` });
    expect(sessions).toEqual([{ email: `strava_${S}@strava.madregot.local`, athlete_id: fresh.id }]);
    expect(queued).toMatchObject([{ athleteId: fresh.id }]);
    expect(row()).toMatchObject({ status: 'removed', email: `deleted+${DEAD}@invalid`, strava_athlete_id: null, strava_auth: null, strava_enabled: false, avatar_url: null });
    expect(isProvenDeleted({ ...row(), has_strava: false, has_garmin: false } as never)).toBe(true);
  });

  it('signing in again finds the same waiting row, still waiting', async () => {
    await callback('login'); await callback('login');
    expect(db.tables.athletes).toHaveLength(2);
    expect(db.tables.athletes[1]).toMatchObject({ approved: false, status: 'invited' });
    expect(sessions[1].athlete_id).toBe(sessions[0].athlete_id);
    expect(queued).toHaveLength(1);
  });

  it('connect from the new account links to it, and to it only', async () => {
    joinNew();
    expect(await connect()).toBe('/dashboard/profile?tab=datasource&strava=connected');
    expect(holders()).toEqual([NEW]);
    expect(row()).toMatchObject({ status: 'removed', strava_auth: null });
  });

  it('the Strava step of the join link works, with no merge', async () => {
    joinNew({ status: 'invited', invite_token: TOKEN });
    expect(await callback(`join:${TOKEN}`)).toMatch(/^\/auth\/resolve/);
    expect(holders()).toEqual([NEW]);
    expect(merges).toEqual([]);
  });

  it('a join link of somebody not approved does not let them in', async () => {
    joinNew({ status: 'invited', approved: false, invite_token: TOKEN });
    expect(await callback(`join:${TOKEN}`)).toMatch(/^\/auth\/resolve/);
    expect(row(NEW)).toMatchObject({ approved: false, status: 'invited', strava_athlete_id: S });
  });
});

it('came back by email under the same name, then taps Strava: asked to prove the email, nobody signed in', async () => {
  joinNew();
  expect(await callback('login')).toBe('/?strava=error&reason=verify_email');
  expect(sessions).toEqual([]);
  expect(row(NEW).strava_athlete_id).toBeNull();
  expect(await connect()).toContain('strava=connected');
});

describe('two people, one Strava account', () => {
  it('the living holder keeps it: connect and join by another account are refused as before', async () => {
    row().strava_athlete_id = null;
    db.tables.athletes.push({ ...base, id: THIRD, name: 'Gil', email: 'gil@example.test', status: 'active', approved: true, strava_athlete_id: S, strava_auth: 'gil' });
    joinNew({ invite_token: TOKEN });
    const before = JSON.stringify(row(THIRD));
    expect(await connect()).toContain('strava=error&reason=save_failed');
    expect(await callback(`join:${TOKEN}`)).toBe(`/join/${TOKEN}?strava=duplicate`);
    expect(JSON.stringify(row(THIRD))).toBe(before);
    expect(row(NEW).strava_athlete_id).toBeNull();
    expect(await callback('login')).toMatch(/^\/auth\/resolve/);
    expect(sessions).toMatchObject([{ athlete_id: THIRD }]);
  });

  it('after a deletion the first to connect gets it, the second is refused', async () => {
    joinNew();
    db.tables.athletes.push({ ...base, id: THIRD, name: 'Gil', email: 'gil@example.test', status: 'active', approved: true });
    expect(await connect(THIRD)).toContain('strava=connected');
    expect(await connect(NEW)).toContain('save_failed');
    expect(holders()).toEqual([THIRD]);
  });
});

describe('who is never matched', () => {
  const staffRemoved = { email: 'dana@example.test', name: 'Dana Back', strava_auth: 'enc' };

  it.each([['with their token', staffRemoved], ['soft-removed, token gone', { ...staffRemoved, strava_auth: null }]])('removed by staff, not deleted (%s): no session, nothing written, in every flow', async (_n, over) => {
    Object.assign(row(), over);
    // Until 12-23 this minted a session on the removed row; now nobody removed gets one (removedSession.test.ts).
    const before = JSON.stringify(row());
    expect(await callback('login')).toBe('/?strava=error&reason=account_inactive');
    expect(sessions).toEqual([]);
    expect(JSON.stringify(row())).toBe(before);
    expect(row()).toMatchObject({ status: 'removed', strava_athlete_id: S, email: 'dana@example.test' });
    expect(db.tables.athletes).toHaveLength(1);
    expect(queued).toEqual([]);
    joinNew({ email: 'second@example.test', invite_token: TOKEN });
    expect(await connect()).toContain('save_failed');
    expect(await callback(`join:${TOKEN}`)).toContain('strava=duplicate');
    expect(holders()).toEqual([DEAD]);
  });

  it.each([
    ['active', { status: 'active' }], ['invited', { status: 'invited' }], ['paused', { status: 'paused' }], ['no status', { status: null }],
    ['a Garmin credential', { garmin_auth: 'g' }], ['the deleted address of ANOTHER row', { email: `deleted+${NEW}@invalid` }],
    ['another Strava id', { strava_athlete_id: 555 }],
  ])('%s: not released', async (_n, over) => {
    Object.assign(row(), over);
    const before = JSON.stringify(row());
    expect(await releaseStravaFromDeleted(db.client as never, S)).toBe('none');
    expect(JSON.stringify(row())).toBe(before);
  });

  it('made active between the read and the write: not touched', async () => {
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => { const q = from(t) as any; const up = q.update.bind(q); q.update = (p: unknown) => { row().status = 'active'; return up(p); }; return q; };
    expect(await releaseStravaFromDeleted(db.client as never, S)).toBe('none');
    expect(row()).toMatchObject({ strava_athlete_id: S, status: 'active' });
  });
});

describe('the Strava id sits on the member’s own removed duplicate', () => {
  const SYNTH = `strava_${S}@strava.madregot.local`;
  const own = async (id = NEW, mine = true) => { const st = signLinkState(id)!; await reserveLinkState(db.client as never, st, id, 'profile', mine); return callback(st); };
  beforeEach(() => { Object.assign(row(), { email: SYNTH, name: 'Dana B', approved: true }); });

  it('connecting from the row they use frees it; Strava sign-in then opens that row; the duplicate stays restorable', async () => {
    joinNew();
    expect(await callback('login')).toContain('account_inactive'); // a name is no proof
    expect(await own()).toContain('strava=connected');
    expect(holders()).toEqual([NEW]);
    expect(row()).toMatchObject({ status: 'removed', email: SYNTH, name: 'Dana B', strava_auth: null });
    expect(await callback('login')).toMatch(/^\/auth\/resolve/);
    expect(sessions.at(-1)).toMatchObject({ athlete_id: NEW });
    expect(merges).toEqual([]);
    expect(row()).toMatchObject({ status: 'removed', email: SYNTH });
  });

  it('the native app connect counts as their own; it is one use', async () => {
    joinNew();
    const st = signLinkState(NEW)!; await reserveLinkState(db.client as never, st, NEW, 'app');
    const { GET } = await import('@/app/api/strava/callback/route');
    const r = await GET(new Request(`https://www.madregot.app/api/strava/callback?code=c&state=${encodeURIComponent(st)}`));
    expect(r.headers.get('location')).toContain('result=connected');
    expect(holders()).toEqual([NEW]);
  });

  it.each([
    ['a coach (or an admin viewing as them) started the link', {}, {}, false],
    ['the removed row has an address of its own', { email: 'other@example.test' }, {}, true],
    ['its address names another Strava account', { email: 'strava_555@strava.madregot.local' }, {}, true],
    ['it is not removed', { status: 'active' }, {}, true],
    ['the new account waits for approval', {}, { approved: false }, true],
    ['the new account is not active', {}, { status: 'invited' }, true],
  ])('not freed: %s', async (_n, dup, mine, self) => {
    Object.assign(row(), dup); joinNew(mine);
    const before = JSON.stringify(row());
    expect(await own(NEW, self)).toContain('save_failed');
    expect(JSON.stringify(row())).toBe(before);
    expect(row(NEW).strava_athlete_id).toBeNull();
  });
});

it('the release fails: nobody is signed into the dead row, and the retry works', async () => {
  const from = db.client.from.bind(db.client); let broken = true;
  (db.client as any).from = (t: string) => {
    const q = from(t) as any; const up = q.update.bind(q);
    q.update = (p: any) => { if (!broken || p.strava_athlete_id !== null) return up(p); const dead: any = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: any) => Promise.resolve({ data: null, error: { code: '57014' } }).then(ok) : () => dead) }); return dead; };
    return q;
  };
  joinNew({ name: 'Somebody Else', email: 'x@example.test' });
  expect(await callback('login')).toBe('/?strava=error&reason=lookup_failed');
  expect(await connect()).toContain('save_failed');
  expect(sessions).toEqual([]);
  expect(holders()).toEqual([DEAD]);
  broken = false;
  expect(await callback('login')).toMatch(/^\/auth\/resolve/);
  expect(sessions[0].athlete_id).not.toBe(DEAD);
});

it('an ordinary sign-in and link never ask about deleted rows', async () => {
  row().strava_athlete_id = 555;
  joinNew();
  db.log.length = 0;
  await connect();
  expect(db.log.filter((q) => q.table === 'athletes' && q.columns === 'id, email, status')).toEqual([]);
});
