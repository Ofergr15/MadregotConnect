// POST /api/account/delete — the member's own, immediate account deletion (App Store 5.1.1(v)).
// The real handler against an in-memory DB; anonymise_athlete is modelled on migration 193, the
// Supabase auth admin API and Strava are stubbed and counted. FIXTURE only, nothing leaves the test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import { selfDeleteRefusal, CONFIRM_WORD, SELF_DELETE_REASON } from '@/lib/account/self-delete';
import { HISTORY_CURSOR_KEY, runScheduledHistoryBackfill } from '@/lib/garmin/history-schedule';
import { COACH_ID } from '@/lib/constants';
import { FORM_NOTE } from '@/lib/account/form-note';
import { signInAddressHash } from '@/lib/auth/sign-in-erase';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const SCHEMA = {
  athletes: ['id', 'name', 'email', 'avatar_url', 'role', 'is_super_user', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'phone', 'status', 'removed_at',
    'coach_id', 'active_shoe_id', 'gender', 'birth_date', 'garmin_auth_failed_at', 'garmin_last_sync_at'],
  push_subscriptions: ['id', 'athlete_id', 'endpoint', 'created_at'],
  account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at', 'handled_by'],
  plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
  app_settings: ['key', 'value', 'updated_at'],
  athlete_faces: ['id', 'athlete_id', 'created_at'],
  detected_faces: ['id', 'athlete_id', 'created_at'],
  athlete_devices: ['id', 'athlete_id', 'apns_token', 'revoked_at', 'created_at'],
  device_tokens: ['id', 'device_id', 'token_hash', 'revoked_at', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'distance_km', 'created_at'],
  activity_streams: ['activity_id', 'series', 'created_at'],
  feed_comments: ['id', 'athlete_id', 'feed_item_id', 'body', 'deleted_at', 'created_at'],
  u21_registrations: ['id', 'email', 'first_name', 'last_name', 'birth_date', 'guardian_name', 'guardian_phone', 'guardian_consent', 'created_at'],
  sign_in_sessions: ['session_id', 'athlete_id', 'auth_email_hash', 'way', 'created_at'],
  youth_health: ['athlete_id', 'answers', 'created_at'],
  youth_guardian_consent: ['id', 'athlete_id', 'guardian_email', 'consented_at'],
  youth_messages: ['id', 'athlete_id', 'sender_id', 'body', 'created_at'],
};

let db = createMemoryDb({ schema: SCHEMA });
let authUsers: Array<{ id: string; email: string }> = [];
let rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
let rpcMissing = false;
// Storage: bucket → object paths. Failures injected per op.
let objects: Record<string, string[]> = {};
let storageFail: { op: 'list' | 'remove'; bucket: string } | null = null;
let authDeleteFails = false;
let softRemoveFails = false;

function wire() {
  db.client.rpc = async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push({ fn, args });
    if (rpcMissing) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    // migration 193's anonymise_athlete, the parts this route depends on
    const id = args.target as string;
    const a = db.tables.athletes.find((r) => r.id === id);
    if (a) Object.assign(a, { name: 'חבר/ה לשעבר', avatar_url: null, email: `deleted+${id}@invalid`, phone: null, garmin_auth: null, strava_auth: null });
    db.tables.push_subscriptions = db.tables.push_subscriptions.filter((r) => r.athlete_id !== id);
    for (const r of db.tables.account_deletion_requests) if (r.athlete_id === id && r.status === 'pending') Object.assign(r, { status: 'done', handled_at: new Date().toISOString(), handled_by: args.admin_id ?? null });
    return { data: null, error: null };
  };
  db.client.auth = {
    admin: {
      listUsers: async () => ({ data: { users: authUsers }, error: null }),
      deleteUser: async (uid: string) => {
        if (authDeleteFails) return { error: { message: 'auth admin down' } };
        authUsers = authUsers.filter((u) => u.id !== uid); return { error: null };
      },
    },
  };
  (db.client as any).storage = {
    from: (bucket: string) => ({
      list: async (prefix: string, o: { search?: string } = {}) => {
        if (storageFail?.op === 'list' && storageFail.bucket === bucket) return { data: null, error: { message: 'list failed' } };
        const all = objects[bucket] ?? [];
        const rows = prefix
          ? all.filter((p) => p.startsWith(`${prefix}/`)).map((p) => ({ name: p.slice(prefix.length + 1) }))
          : all.filter((p) => !p.includes('/') && (!o.search || p.includes(o.search))).map((p) => ({ name: p }));
        return { data: rows, error: null };
      },
      remove: async (paths: string[]) => {
        if (storageFail?.op === 'remove' && storageFail.bucket === bucket) return { data: null, error: { message: 'remove failed' } };
        objects[bucket] = (objects[bucket] ?? []).filter((p) => !paths.includes(p));
        return { data: paths, error: null };
      },
    }),
  };
  if (softRemoveFails) {
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => {
      const q = from(t);
      if (t !== 'athletes') return q;
      const update = q.update.bind(q);
      q.update = (p: Record<string, unknown>) => (p.status === 'removed'
        ? { eq: async () => ({ error: { code: 'XX000', message: 'update refused' } }) }
        : update(p)) as never;
      return q;
    };
  }
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

type Caller = { athleteId: string | null; email: string; isStaff: boolean; isSuperUser: boolean; role: string; roles?: string[]; viewingAsBy?: string };
let caller: Caller | null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (caller
    ? { denied: null, caller }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: null }),
}));
const invalidated: string[] = [];
vi.mock('@/lib/auth-session', () => ({ invalidateToken: (t: string) => { invalidated.push(t); } }));
let flagOn = true;
// The switches asked one by one: none has a row, unless a test puts one.
let switches: { on: string[]; unread: boolean } = { on: [], unread: false };
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => flagOn,
  readEnablementRows: async (keys: string[]) => ({
    rows: keys.filter((k) => switches.on.includes(k)).map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })), failed: switches.unread,
  }),
  athleteFacts: async (id: string) => ({ id, groupId: null, role: 'runner', isAcademy: false }),
}));
const notified: unknown[] = [];
vi.mock('@/lib/notifications/staff', () => ({ academyManagerIds: async () => [], notifyStaff: async (x: unknown) => { notified.push(x); return { recipients: 1, sent: 1 }; } }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 'strava-at', expires_at: 9e9 }) }));
vi.mock('@/lib/strava/enrich', () => ({ getValidStravaToken: async () => 'strava-at' }));
// The Garmin history walk itself (garminHistoryBackfill.test.ts) — here only who it is asked to walk.
const walked: string[] = [];
vi.mock('@/lib/garmin/history-backfill', () => ({
  backfillGarminHistory: async (_s: unknown, o: { athleteId: string }) => {
    walked.push(o.athleteId);
    return { athletes: [{ athleteId: o.athleteId, name: null, imported: 0, scanned: 0, pagesFetched: 1, oldestStored: null, nextPage: null }], imported: 0, more: false };
  },
}));
// The Garmin API: records whose credential the 5-minute sync would use, then fails the list call
// (a plain error — not an auth refusal — so nothing else runs).
const garminClientsFor: unknown[] = [];
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    constructor(auth: unknown) { garminClientsFor.push(auth); }
    async getActivities() { throw new Error('garmin offline (test)'); }
  },
}));
const fetches: string[] = [];
vi.stubGlobal('fetch', async (url: string) => { fetches.push(String(url)); return new Response('{}', { status: 200 }); });

const post = async (body: unknown) => {
  const { POST } = await import('@/app/api/account/delete/route');
  const res = await POST(new Request('http://x/api/account/delete', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer my-jwt' } }));
  return { status: res.status, body: await res.json() };
};
const me = () => db.tables.athletes.find((r) => r.id === ME)!;

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  wire();
  rpcCalls = []; rpcMissing = false; flagOn = true; switches = { on: [], unread: false };
  storageFail = null; authDeleteFails = false; softRemoveFails = false;
  notified.length = 0; fetches.length = 0; invalidated.length = 0; walked.length = 0; garminClientsFor.length = 0;
  caller = { athleteId: ME, email: 'strava_42@strava.madregot.local', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
  db.tables.athletes.push(
    { id: ME, name: 'Dana Runner', email: 'dana@example.test', role: 'runner', is_super_user: false, strava_athlete_id: 42, strava_auth: 'enc', garmin_auth: 'enc-g', phone: '050', status: 'active', coach_id: COACH_ID },
    { id: OTHER, name: 'Other', email: 'other@example.test', role: 'runner', is_super_user: false, strava_athlete_id: null, strava_auth: null, garmin_auth: 'g2', status: 'active', coach_id: COACH_ID },
  );
  db.tables.push_subscriptions.push({ id: 'p1', athlete_id: ME, endpoint: 'https://push/1' }, { id: 'p2', athlete_id: OTHER, endpoint: 'https://push/2' });
  db.tables.account_deletion_requests.push({ id: 'r1', athlete_id: ME, status: 'pending' });
  db.tables.athlete_faces.push({ id: 'f1', athlete_id: ME }, { id: 'f2', athlete_id: OTHER });
  db.tables.athlete_activities.push({ id: 'a1', athlete_id: ME, distance_km: 10 }, { id: 'a2', athlete_id: OTHER, distance_km: 5 });
  db.tables.activity_streams.push({ activity_id: 'a1', series: { lat: [32.1] } }, { activity_id: 'a2', series: { lat: [32.2] } });
  db.tables.feed_comments.push(
    { id: 'c1', athlete_id: ME, feed_item_id: 'fi', body: 'my words', deleted_at: null },
    { id: 'c2', athlete_id: OTHER, feed_item_id: 'fi', body: 'theirs', deleted_at: null },
  );
  objects = {
    // Q-190: both avatar layouts, each with its variants.
    avatars: [
      `${ME}.jpg`, `sized/${ME}@128.webp`, `${ME}/u1.jpg`, `${ME}/sized/u1@128.webp`, `${ME}/sized/u1@512.webp`,
      `${OTHER}.jpg`, `sized/${OTHER}@128.webp`, `${OTHER}/u2.jpg`, `${OTHER}/sized/u2@128.webp`,
    ],
    'feed-media': [`${ME}/p1.jpg`, `${ME}/p2.png`, `${ME}/sized/p1@640.webp`, `${OTHER}/p3.jpg`, `${OTHER}/sized/p3@640.webp`],
  };
  db.tables.athlete_devices.push({ id: 'd1', athlete_id: ME, apns_token: 'apns', revoked_at: null }, { id: 'd2', athlete_id: OTHER, apns_token: 'apns2', revoked_at: null });
  db.tables.device_tokens.push({ id: 't1', device_id: 'd1', token_hash: 'h', revoked_at: null }, { id: 't2', device_id: 'd2', token_hash: 'h2', revoked_at: null });
  db.tables.plan_push_status.push(
    { athlete_id: ME, version_id: 'v1', state: 'backoff', attempts: 2, retry_at: '2026-12-02T05:00:00Z' },
    { athlete_id: ME, version_id: 'v0', state: 'sent', attempts: 1, retry_at: null },
    { athlete_id: ME, version_id: 'v2', state: 'pending', attempts: 0, retry_at: null },
    { athlete_id: OTHER, version_id: 'v1', state: 'backoff', attempts: 2, retry_at: '2026-12-02T05:00:00Z' },
  );
  db.tables.app_settings.push({ key: HISTORY_CURSOR_KEY, value: JSON.stringify({ [ME]: { page: 3, updatedAt: '2026-11-30T00:00:00Z' }, [OTHER]: { page: 1, updatedAt: '2026-11-30T00:00:00Z' } }) });
  authUsers = [
    { id: 'u-strava', email: 'strava_42@strava.madregot.local' },
    { id: 'u-mail', email: 'Dana@Example.test' },
    { id: 'u-other', email: 'other@example.test' },
  ];
});

describe('POST /api/account/delete', () => {
  it('401 without a session, nothing touched', async () => {
    caller = null;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(401);
    expect(rpcCalls).toHaveLength(0);
  });

  it('404 not_enabled while native_account_delete is off', async () => {
    flagOn = false;
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r).toMatchObject({ status: 404, body: { code: 'not_enabled' } });
    expect(rpcCalls).toHaveLength(0);
    expect(me().name).toBe('Dana Runner');
  });

  it('400 without the typed confirmation', async () => {
    for (const confirm of [undefined, 'delete', 'yes', true]) {
      const r = await post({ confirm });
      expect(r).toMatchObject({ status: 400, body: { code: 'confirm_required' } });
    }
    expect(rpcCalls).toHaveLength(0);
  });

  it('deletes the CALLER, never an id from the body', async () => {
    const r = await post({ confirm: CONFIRM_WORD, athleteId: OTHER, target: OTHER, id: OTHER });
    expect(r.status).toBe(200);
    expect(rpcCalls).toEqual([{ fn: 'anonymise_athlete', args: { target: ME, admin_id: null } }]);
    const other = db.tables.athletes.find((a) => a.id === OTHER)!;
    expect(other).toMatchObject({ name: 'Other', status: 'active', garmin_auth: 'g2' });
    expect(db.tables.push_subscriptions.map((p) => p.id)).toEqual(['p2']);
    expect(db.tables.athlete_faces.map((f) => f.id)).toEqual(['f2']);
    expect(db.tables.athlete_devices.find((d) => d.id === 'd2')!.revoked_at).toBeNull();
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);
  });

  it('anonymises, removes, revokes devices and logins, tells Strava, signs out — and the contract holds', async () => {
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r.status).toBe(200);
    expectIosContract('account.delete', r.body);
    expect(r.body).toEqual({ deleted: true, stravaDeauthorized: true, signedOut: true });
    expect(me()).toMatchObject({ name: 'חבר/ה לשעבר', email: `deleted+${ME}@invalid`, strava_auth: null, garmin_auth: null, status: 'removed' });
    expect(db.tables.account_deletion_requests[0].status).toBe('done');
    expect(db.tables.athlete_devices.find((d) => d.id === 'd1')!.revoked_at).not.toBeNull();
    expect(db.tables.device_tokens.find((t) => t.id === 't1')!.revoked_at).not.toBeNull();
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);   // session (Strava) AND row (case-insensitive) logins
    expect(fetches).toEqual(['https://www.strava.com/oauth/deauthorize']);
    expect(invalidated).toEqual(['my-jwt']);
    expect(notified).toHaveLength(1);
    expect(JSON.stringify(notified)).not.toContain('Dana');
  });

  it('is idempotent: a second call answers alreadyDeleted and changes nothing', async () => {
    await post({ confirm: CONFIRM_WORD });
    rpcCalls = []; notified.length = 0;
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r.status).toBe(200);
    expectIosContract('account.delete', r.body);
    expect(r.body).toMatchObject({ deleted: true, alreadyDeleted: true });
    expect(rpcCalls).toHaveLength(0);
    expect(notified).toHaveLength(0);
  });

  it('stops the Garmin sync: credential gone, waiting plan pushes closed, history walk forgotten — the other member untouched', async () => {
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r.status).toBe(200);
    expect(me().garmin_auth).toBeNull();
    const push = (a: string, v: string) => db.tables.plan_push_status.find((p) => p.athlete_id === a && p.version_id === v)!;
    expect(push(ME, 'v1')).toMatchObject({ state: 'skipped', error_code: 'account_deleted', retry_at: null });
    expect(push(ME, 'v2')).toMatchObject({ state: 'skipped', error_code: 'account_deleted' });
    expect(push(ME, 'v0').state).toBe('sent');                                  // history, not a job
    expect(push(OTHER, 'v1')).toMatchObject({ state: 'backoff', retry_at: '2026-12-02T05:00:00Z' });
    const cursors = JSON.parse(db.tables.app_settings[0].value);
    expect(Object.keys(cursors)).toEqual([OTHER]);
  });

  it('the scheduled Garmin history walk skips the deleted member — even if a credential were left on the row', async () => {
    await post({ confirm: CONFIRM_WORD });
    me().garmin_auth = 'left-behind';                                           // belt and braces: status alone excludes them
    db.tables.app_settings[0].value = JSON.stringify({});                       // both "never walked"
    await runScheduledHistoryBackfill(db.client as never);
    expect(walked).not.toContain(ME);
    expect(walked).toContain(OTHER);
  });

  it('the 5-minute Garmin activity sync skips the deleted member (broadcast and the member\'s own path)', async () => {
    const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
    const sync = (body: unknown) => runSyncRequest(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
    await sync({});
    expect(garminClientsFor).toEqual(['enc-g', 'g2']);                          // before: both pulled
    await post({ confirm: CONFIRM_WORD });
    me().garmin_auth = 'left-behind';                                           // even with a credential left on the row
    garminClientsFor.length = 0;
    await sync({});
    expect(garminClientsFor).toEqual(['g2']);
    garminClientsFor.length = 0;
    const own = await (await sync({ athleteId: ME })).json();
    expect(garminClientsFor).toEqual([]);
    expect(own.synced).toBe(0);
  });

  it('writes the deletion to the audit ledger: the open request is closed BY the member', async () => {
    await post({ confirm: CONFIRM_WORD });
    expect(db.tables.account_deletion_requests).toHaveLength(1);
    expect(db.tables.account_deletion_requests[0]).toMatchObject({ id: 'r1', athlete_id: ME, status: 'done', handled_by: ME });
    expect(db.tables.account_deletion_requests[0].handled_at).toBeTruthy();
  });

  it('no request filed → a new done row says it was self-service (ids and times only)', async () => {
    db.tables.account_deletion_requests.length = 0;
    await post({ confirm: CONFIRM_WORD });
    expect(db.tables.account_deletion_requests).toHaveLength(1);
    const row = db.tables.account_deletion_requests[0];
    expect(row).toMatchObject({ athlete_id: ME, status: 'done', handled_by: ME, reason: SELF_DELETE_REASON });
    expect(JSON.stringify(row)).not.toMatch(/Dana|dana@/);
  });

  it('a second call writes no second audit row and touches no Garmin job again', async () => {
    db.tables.account_deletion_requests.length = 0;
    await post({ confirm: CONFIRM_WORD });
    const pushes = JSON.stringify(db.tables.plan_push_status);
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r.body).toMatchObject({ deleted: true, alreadyDeleted: true });
    expect(db.tables.account_deletion_requests).toHaveLength(1);
    expect(JSON.stringify(db.tables.plan_push_status)).toBe(pushes);
  });

  it('refuses while an admin views as the member', async () => {
    caller = { ...caller!, viewingAsBy: 'admin@example.test' };
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 403, body: { code: 'view_as' } });
    expect(rpcCalls).toHaveLength(0);
  });

  it('refuses staff and super users (they go through the admin)', async () => {
    for (const c of [{ isStaff: true, role: 'coach', roles: ['coach'] }, { isSuperUser: true }, { role: 'runner', roles: ['runner', 'academy_coach'] }]) {
      caller = { athleteId: ME, email: 'x@example.test', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'], ...c };
      expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 403, body: { code: 'staff_account' } });
    }
    me().role = 'admin';
    caller = { athleteId: ME, email: 'x@example.test', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 403, body: { code: 'staff_account' } });
    expect(rpcCalls).toHaveLength(0);
  });

  it('503 migration_pending without migration 193, before anything is touched', async () => {
    const rest: Record<string, string[]> = { ...SCHEMA };
    delete rest.account_deletion_requests;
    db = createMemoryDb({ schema: rest });
    wire();
    db.tables.athletes.push({ id: ME, name: 'Dana Runner', email: 'dana@example.test', role: 'runner', is_super_user: false, strava_athlete_id: 42, strava_auth: 'enc', status: 'active' });
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r).toMatchObject({ status: 503, body: { code: 'migration_pending' } });
    expect(rpcCalls).toHaveLength(0);
    expect(fetches).toHaveLength(0);
    expect(me().name).toBe('Dana Runner');
  });

  it('500 when anonymise fails; the profile is untouched and the member is not told it is gone', async () => {
    // Logins are deleted first (see self-delete.ts); the member signs in again with an email code and retries.
    rpcMissing = true;
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r.status).toBe(500);
    expect(me()).toMatchObject({ name: 'Dana Runner', status: 'active' });
    expect(db.tables.activity_streams).toHaveLength(2);
    expect(invalidated).toHaveLength(0);
  });
});

describe('POST /api/account/delete — what anonymise leaves behind', () => {
  it('deletes the traces, clears comment text, removes avatar and feed uploads — only the caller\'s', async () => {
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r.status).toBe(200);
    expect(db.tables.activity_streams.map((s) => s.activity_id)).toEqual(['a2']);
    expect(db.tables.athlete_activities.map((a) => a.id)).toEqual(['a1', 'a2']); // the anonymous numbers stay
    const c1 = db.tables.feed_comments.find((c) => c.id === 'c1')!;
    expect(c1.body).toBe('');
    expect(c1.deleted_at).not.toBeNull();
    expect(db.tables.feed_comments.find((c) => c.id === 'c2')).toMatchObject({ body: 'theirs', deleted_at: null });
    expect(objects.avatars).toEqual([`${OTHER}.jpg`, `sized/${OTHER}@128.webp`, `${OTHER}/u2.jpg`, `${OTHER}/sized/u2@128.webp`]);
    expect(objects['feed-media']).toEqual([`${OTHER}/p3.jpg`, `${OTHER}/sized/p3@640.webp`]);
  });
});

describe('POST /api/account/delete — a failed step is never ok', () => {
  it('500 when softRemove fails, and a retry finishes the job', async () => {
    const plain = db.client.from;
    softRemoveFails = true; wire();
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(invalidated).toEqual([]);
    softRemoveFails = false; (db.client as any).from = plain;
    const r = await post({ confirm: CONFIRM_WORD });
    expect(me().status).toBe('removed');
    expect(r).toMatchObject({ status: 200, body: { deleted: true, alreadyDeleted: true } });
  });

  it('500 when the auth-user delete fails — before anything is anonymised; the retry deletes every login', async () => {
    authDeleteFails = true;
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(rpcCalls).toHaveLength(0);
    expect(me().email).toBe('dana@example.test');
    expect(invalidated).toEqual([]);
    authDeleteFails = false;
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r).toMatchObject({ status: 200, body: { deleted: true } });
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);
    expect(rpcCalls).toHaveLength(1);
  });

  it.each([['list', 'avatars'], ['remove', 'feed-media']] as const)('500 when storage %s fails on %s', async (op, bucket) => {
    storageFail = { op, bucket };
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
  });

  it('500 when deleting activity_streams fails', async () => {
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => {
      const q = from(t);
      if (t === 'activity_streams') q.delete = () => ({ in: async () => ({ error: { code: 'XX000', message: 'denied' } }) }) as never;
      return q;
    };
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
  });
});

describe('POST /api/account/delete — youth data', () => {
  const seedYouth = () => {
    db.tables.u21_registrations.push(
      { id: 'u1', email: 'DANA@example.test', guardian_name: 'Parent', guardian_phone: '052', guardian_consent: true },
      { id: 'u2', email: 'other@example.test', guardian_name: 'P2', guardian_phone: '053', guardian_consent: true },
    );
    db.tables.youth_health.push({ athlete_id: ME, answers: {} }, { athlete_id: OTHER, answers: {} });
    db.tables.youth_guardian_consent.push({ id: 'g1', athlete_id: ME, guardian_email: 'p@example.test' }, { id: 'g2', athlete_id: OTHER, guardian_email: 'q@example.test' });
    db.tables.youth_messages.push({ id: 'm1', athlete_id: ME, sender_id: ME, body: 'hi' }, { id: 'm2', athlete_id: OTHER, sender_id: OTHER, body: 'yo' });
  };

  it('removes a youth member\'s registration (by address, any case), consent, health and messages; others untouched', async () => {
    seedYouth();
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.u21_registrations.map((r) => r.id)).toEqual(['u2']);
    expect(db.tables.youth_health.map((r) => r.athlete_id)).toEqual([OTHER]);
    expect(db.tables.youth_guardian_consent.map((r) => r.id)).toEqual(['g2']);
    expect(db.tables.youth_messages.map((r) => r.id)).toEqual(['m2']);
  });

  it('a form on an address like "*" is nobody else\'s: only the exact address counts', async () => {
    seedYouth();
    me().email = '*@example.test'; caller!.email = '*';
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.u21_registrations.map((r) => r.id)).toEqual(['u1', 'u2']);
  });

  it('a sister\'s form on the same address stays, and staff are told without a name', async () => {
    seedYouth();
    Object.assign(me(), { name: 'Dana', birth_date: '2008-03-01' });
    Object.assign(db.tables.u21_registrations[0], { first_name: 'Dana', birth_date: '2008-03-01' });
    db.tables.u21_registrations.push({ id: 'u3', email: 'dana@example.test', first_name: 'Noa', birth_date: '2010-07-09' });
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.u21_registrations.map((r) => r.id)).toEqual(['u2', 'u3']);
    const { copy } = notified.at(-1) as { copy: (l: string) => { body: string } };
    expect(copy('he').body).toMatch(/נשאר/);
    expect(copy('en').body).toMatch(/kept/);
    expect(copy('he').body + copy('en').body).not.toMatch(/Dana|Noa|@/);
  });

  it('a form that is not surely theirs stays too; with nothing left, staff get the usual line', async () => {
    seedYouth();
    Object.assign(me(), { birth_date: '1975-01-01' });
    db.tables.u21_registrations[0].birth_date = '2008-03-01';
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.u21_registrations.map((r) => r.id)).toEqual(['u1', 'u2']);
    expect((notified.at(-1) as { copy: (l: string) => { body: string } }).copy('he').body).toMatch(/נשאר/);
  });

  it('a kept form is told also when a later step fails: the retry could not find it', async () => {
    const plainFrom = db.client.from;
    seedYouth(); softRemoveFails = true; wire();
    Object.assign(me(), { birth_date: '1975-01-01' });
    db.tables.u21_registrations[0].birth_date = '2008-03-01';
    const before = notified.length;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    softRemoveFails = false; (db.client as any).from = plainFrom;
    expect(notified).toHaveLength(before + 1);
    expect((notified.at(-1) as { copy: (l: string) => { body: string } }).copy('he').body).toMatch(/נשאר/);
  });

  it.each([['the login could not be removed', () => { authDeleteFails = true; }], ['the row could not be anonymised', () => { rpcMissing = true; }]])('a kept form is told also when %s, and not as a finished deletion', async (_why, fail) => {
    seedYouth(); fail();
    Object.assign(me(), { birth_date: '1975-01-01' });
    db.tables.u21_registrations[0].birth_date = '2008-03-01';
    if (!authUsers.length) authUsers = [{ id: 'login', email: 'dana@example.test' }];
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(notified).toHaveLength(1);
    const { copy } = notified[0] as { copy: (l: string) => { title: string; body: string } };
    expect(copy('he').body).toMatch(/לא הסתיימה.*נשאר/);
    expect(copy('en').body).toMatch(/did not finish.*kept/);
    expect(copy('he').title).not.toMatch(/נמחק/);
  });

  it('when the form could not be erased the account stays as it was, so a retry still finds the address', async () => {
    seedYouth();
    const from = db.client.from.bind(db.client);
    const before = { ...me() }; const logins = authUsers.length;
    (db.client as any).from = (t: string) => {
      const q = from(t);
      if (t === 'u21_registrations') q.delete = () => ({ in: () => ({ select: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) }) as never;
      return q;
    };
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(me()).toEqual(before);
    expect(authUsers).toHaveLength(logins);
    expect(rpcCalls).toEqual([]);
    (db.client as any).from = from;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.u21_registrations.map((r) => r.id)).toEqual(['u2']);
  });

  // `self_delete_proven_address`
  describe('only at a proven address', () => {
    const signedIn = (way: string, email = 'dana@example.test', who = ME) => db.tables.sign_in_sessions.push({ session_id: `s${db.tables.sign_in_sessions.length}`, athlete_id: who, auth_email_hash: signInAddressHash(email), way });
    const left = () => db.tables.u21_registrations.map((r) => r.id);
    const looked = () => {
      const from = db.client.from.bind(db.client); const asked: string[] = [];
      (db.client as any).from = (t: string) => { asked.push(t); return from(t); };
      return asked;
    };
    beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); switches.on = ['self_delete_proven_address']; seedYouth(); });
    afterEach(() => vi.unstubAllEnvs());

    it.each(['email_code', 'join_code'])('a sign-in by %s at the address proves it: the form goes as before', async (way) => {
      signedIn(way, 'Dana@Example.test');
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(left()).toEqual(['u2']);
    });

    it.each<[string, () => void]>([
      ['no sign-in is recorded', () => {}],
      ['only sign-ins that prove no address', () => { for (const w of ['strava', 'apple', 'remembered_browser', 'approved_request', 'staff_password', 'not_recorded']) signedIn(w); }],
      ['the code was for another address', () => signedIn('email_code', 'dana.old@example.test')],
      ['the code was typed by another member', () => signedIn('email_code', 'dana@example.test', OTHER)],
      ['the server has no key', () => { signedIn('email_code'); vi.stubEnv('ENCRYPTION_KEY', ''); }],
    ])('%s: no form is looked for or erased, and the account is deleted', async (_why, given) => {
      given();
      const asked = looked();
      expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 200, body: { deleted: true } });
      expect(asked).not.toContain('u21_registrations');
      expect(left()).toEqual(['u1', 'u2']);
      expect(me().status).toBe('removed');
      expect(db.tables.youth_health.map((r) => r.athlete_id)).toEqual([OTHER]);   // what has the member's own id goes, as before
    });

    it.each(['an error', 'a throw'])('the sign-ins were not read (%s): the same', async (how) => {
      signedIn('email_code');
      const from = db.client.from.bind(db.client);
      let bad = true;
      (db.client as any).from = (t: string) => {
        if (t !== 'sign_in_sessions' || !bad) return from(t);
        bad = false;
        if (how === 'a throw') throw new Error('offline');
        return { select: () => ({ eq: () => ({ in: () => ({ in: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) }) }) };
      };
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(left()).toEqual(['u1', 'u2']);
    });

    it('the switch was not read: narrower, never wider', async () => {
      switches = { on: [], unread: true };
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(left()).toEqual(['u1', 'u2']);
    });

    it('a proven address does not make a doubtful form theirs', async () => {
      signedIn('email_code');
      Object.assign(me(), { birth_date: '1975-01-01' });
      db.tables.u21_registrations[0].birth_date = '2008-03-01';
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(left()).toEqual(['u1', 'u2']);
    });

    it('of two addresses only the proven one is looked at', async () => {
      signedIn('email_code');
      caller!.email = 'typed@example.test';
      db.tables.u21_registrations.push({ id: 'u9', email: 'typed@example.test' });
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(left()).toEqual(['u2', 'u9']);
    });

    it('off: as before, with no proof', async () => {
      switches.on = [];
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(left()).toEqual(['u2']);
    });
  });

  // `self_delete_form_note`: a line that came only sometimes would say whether there is a form.
  it.each<[string, () => void]>([
    ['a form was erased', () => {}],
    ['a form was kept', () => { me().birth_date = '1975-01-01'; db.tables.u21_registrations[0].birth_date = '2008-03-01'; }],
    ['there was none', () => { db.tables.u21_registrations = []; }],
    ['none was looked for', () => { switches.on.push('self_delete_proven_address'); }],
  ])('the line about a separate form is the same when %s, and on a second call', async (_why, given) => {
    switches.on = ['self_delete_form_note']; seedYouth(); given();
    const first = await post({ confirm: CONFIRM_WORD });
    expect(first.body).toEqual({ deleted: true, stravaDeauthorized: true, signedOut: true, formNote: FORM_NOTE });
    expectIosContract('account.delete', first.body);
    expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ alreadyDeleted: true, formNote: FORM_NOTE });
  });
  it('no line when the switch was not read, or on a refusal', async () => {
    switches = { on: [], unread: true };
    expect((await post({ confirm: CONFIRM_WORD })).body).not.toHaveProperty('formNote');
    switches = { on: ['self_delete_form_note'], unread: false };
    expect((await post({ confirm: 'no' })).body).not.toHaveProperty('formNote');
  });

  it('an adult with no youth rows is still deleted', async () => {
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r).toMatchObject({ status: 200, body: { deleted: true } });
    expect(me().email).toMatch(/^deleted\+/);
  });

  it('missing youth tables (unapplied migrations) do not fail the deletion', async () => {
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => {
      if (['u21_registrations', 'youth_health', 'youth_guardian_consent', 'youth_messages'].includes(t)) {
        const err = { error: { code: 'PGRST205', message: `Could not find the table 'public.${t}'` } };
        return { select: () => ({ ilike: async () => err }), delete: () => ({ eq: async () => err }) } as never;
      }
      return from(t);
    };
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r).toMatchObject({ status: 200, body: { deleted: true } });
  });

  it('a real failure deleting youth data answers 500', async () => {
    seedYouth();
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => {
      const q = from(t);
      if (t === 'youth_health') q.delete = () => ({ eq: async () => ({ error: { code: 'XX000', message: 'denied' } }) }) as never;
      return q;
    };
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
  });
});

describe('selfDeleteRefusal (pure)', () => {
  const row = { id: ME, email: 'a@example.test', role: 'runner', is_super_user: false, strava_athlete_id: null, strava_auth: null };
  const c = { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
  it('allows the member with the word', () => expect(selfDeleteRefusal(c, row, 'DELETE')).toBeNull());
  it('refuses a row that is not the caller', () => expect(selfDeleteRefusal(c, { ...row, id: OTHER }, 'DELETE')?.code).toBe('not_found'));
  it('refuses with no athlete', () => expect(selfDeleteRefusal({ ...c, athleteId: null }, row, 'DELETE')?.code).toBe('no_athlete'));
});
