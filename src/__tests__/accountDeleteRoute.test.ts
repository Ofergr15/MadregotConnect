// POST /api/account/delete — the member's own, immediate account deletion (App Store 5.1.1(v)).
// The real handler against an in-memory DB; anonymise_athlete is modelled on migration 193, the
// Supabase auth admin API and Strava are stubbed and counted. FIXTURE only, nothing leaves the test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import { selfDeleteRefusal, CONFIRM_WORD, SELF_DELETE_BLOCKED_REASON, SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON, SELF_DELETE_REASON, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON } from '@/lib/account/self-delete';
import { HISTORY_CURSOR_KEY, runScheduledHistoryBackfill } from '@/lib/garmin/history-schedule';
import { COACH_ID } from '@/lib/constants';
import { FORM_NOTE } from '@/lib/account/form-note';
import { signInAddressHash } from '@/lib/auth/sign-in-erase';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const SCHEMA = {
  athletes: ['id', 'name', 'email', 'avatar_url', 'role', 'is_super_user', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'phone', 'status', 'removed_at', 'apple_sub',
    'coach_id', 'active_shoe_id', 'gender', 'birth_date', 'garmin_auth_failed_at', 'garmin_last_sync_at'],
  push_subscriptions: ['id', 'athlete_id', 'endpoint', 'created_at'],
  account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at', 'handled_by'],
  plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
  app_settings: ['key', 'value', 'updated_at'],
  pack_leaders: ['pack_id', 'athlete_id', 'created_by', 'created_at'],
  athlete_faces: ['id', 'athlete_id', 'created_at'],
  detected_faces: ['id', 'athlete_id', 'created_at'],
  athlete_devices: ['id', 'athlete_id', 'apns_token', 'revoked_at', 'created_at'],
  device_tokens: ['id', 'device_id', 'token_hash', 'revoked_at', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'distance_km', 'created_at', 'activity_name'],
  activity_streams: ['activity_id', 'series', 'created_at'],
  feed_comments: ['id', 'athlete_id', 'feed_item_id', 'body', 'deleted_at', 'created_at'],
  u21_registrations: ['id', 'email', 'first_name', 'last_name', 'birth_date', 'guardian_name', 'guardian_phone', 'guardian_consent', 'created_at'],
  sign_in_sessions: ['session_id', 'athlete_id', 'auth_email_hash', 'way', 'created_at'],
  run_meetup_messages: ['id', 'athlete_id', 'body', 'kind'],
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
let everything: boolean | null = false;
// The switches asked one by one: none has a row, unless a test puts one.
let switches: { on: string[]; unread: boolean } = { on: [], unread: false };
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => flagOn,
  featureKnown: async () => everything,
  readEnablementRows: async (keys: string[]) => ({
    rows: keys.filter((k) => switches.on.includes(k)).map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })), failed: switches.unread,
  }),
  readClubEnablementRows: async (keys: string[]) => ({
    rows: keys.filter((k) => switches.on.includes(k)).map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })), failed: switches.unread,
  }),
  athleteFacts: async (id: string) => ({ id, groupId: null, role: 'runner', isAcademy: false }),
}));
const notified: unknown[] = [];
vi.mock('@/lib/notifications/staff', () => ({ academyManagerIds: async () => [], notifyStaff: async (x: unknown) => { notified.push(x); return { recipients: 1, sent: 1 }; } }));
let stream: unknown = null;
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { if (!stream) throw new Error('not configured'); return stream; } }));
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
  rpcCalls = []; rpcMissing = false; flagOn = true; switches = { on: [], unread: false }; everything = false; stream = null; vi.unstubAllEnvs();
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

describe('POST /api/account/delete — the chats go before the login', () => {
  type M = { id: string; text: string; user: { id: string }; type?: string };
  let msgs: M[];
  let broken: (id: string | null) => boolean;   // null = the search and the profile
  let status = 503;
  let hasUser = true;
  let inChat: string[] = [];
  let revoked: string[] = [];
  const no = (code = 0, s = status) => Object.assign(new Error('stream says no'), { status: s, code, response: { status: s } });
  beforeEach(() => {
    everything = true; vi.stubEnv('SELF_DELETE_CHATS', 'on');
    inChat = [ME, OTHER];
    status = 503; hasUser = true;
    msgs = [{ id: 's1', text: 'one', user: { id: ME } }, { id: 's2', text: 'two', user: { id: ME } }, { id: 's3', text: 'theirs', user: { id: OTHER } }];
    broken = () => false;
    const find = (id: string) => { if (broken(id)) throw no(); return msgs.find((m) => m.id === id)!; };
    stream = {
      queryChannelsRequest: async (f: { members?: { $in: string[] } }) => (f.members && !inChat.includes(f.members.$in[0]) ? [] : [{ channel: { cid: 'messaging:run-1', created_at: '2026-01-01T00:00:00Z' } }]),
      channel: () => ({ removeMembers: async (ids: string[]) => { inChat = inChat.filter((x) => !ids.includes(x)); } }),
      search: async () => { if (broken(null)) throw no(); return { results: msgs.filter((m) => m.type !== 'deleted').map((m) => ({ message: { ...m } })) }; },
      getMessage: async (id: string) => ({ message: { ...find(id) } }),
      partialUpdateMessage: async (id: string, p: { set: object }) => { Object.assign(find(id), p.set); },
      deleteMessage: async (id: string) => { find(id).type = 'deleted'; },
      partialUpdateUser: async () => { if (broken(null)) throw no(); if (!hasUser) throw no(16, 404); },
      revokeUserToken: async (id: string) => { if (!hasUser) throw no(16, 404); revoked.push(id); },
    };
    revoked = [];
    db.tables.run_meetup_messages.push({ id: 'm1', athlete_id: ME, body: 'mine', kind: 'user' });
  });
  // app_settings: the count of stops, tested below.
  // Not the face rows: they go before the chats, and a deletion that stops at the chats has erased them.
  const everythingElse = () => JSON.stringify([{ ...db.tables, app_settings: [], athlete_faces: [], detected_faces: [] }, authUsers, objects, rpcCalls, fetches, invalidated, notified]);
  const gone = () => {
    expect(inChat).toEqual([OTHER]);
    expect(msgs.map((m) => m.text)).toEqual(['הודעה נמחקה', 'הודעה נמחקה', 'theirs']);
    expect(db.tables.run_meetup_messages[0].body).toBe('הודעה נמחקה');
    expect(me()).toMatchObject({ email: `deleted+${ME}@invalid`, status: 'removed' });
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);
    expect(rpcCalls).toHaveLength(1);
    expect(db.tables.account_deletion_requests).toHaveLength(1);
  };

  it('Stream is down → 500 and nothing at all is deleted: login, address, Strava, rows; the second try works', async () => {
    broken = () => true;
    const before = everythingElse();
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(everythingElse()).toBe(before);
    expect(msgs.map((m) => m.text)).toEqual(['one', 'two', 'theirs']);
    broken = () => false;
    expect((await post({ confirm: CONFIRM_WORD })).body).toEqual({ deleted: true, stravaDeauthorized: true, signedOut: true });
    gone();
  });

  it('half the messages done → the member can still sign in, and the second try finishes', async () => {
    broken = (id) => id === 's2'; status = 429;
    const before = everythingElse();
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(msgs.map((m) => m.text)).toEqual(['הודעה נמחקה', 'two', 'theirs']);
    expect(everythingElse()).toBe(before);
    broken = () => false;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    gone();
  });

  it('put back in a chat, with their name, while the deletion runs: both are undone after the row has no name', async () => {
    const rpc = db.client.rpc; const names: Array<string | null> = [];
    const s = stream as { partialUpdateUser: (u: { id: string }) => Promise<void> };
    s.partialUpdateUser = async (u) => { expect(u.id).toBe(ME); names.push(String(me().name)); };
    db.client.rpc = (async (...a: Parameters<typeof rpc>) => { inChat.push(ME); return rpc(...a); }) as typeof rpc;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(names).toEqual(['Dana Runner', 'חבר/ה לשעבר']);
    expect(revoked).toEqual([ME]);
    gone();
  });

  it('stopped at the chats: the tokens still work, because the account does; done: the kept list of chats goes', async () => {
    const list = { key: `account_delete_channels:${ME}`, value: '{"from":"2026-01-01T00:00:00Z","cids":["messaging:run-1"]}' };
    const theirs = { key: `account_delete_channels:${OTHER}`, value: '{}' };
    db.tables.app_settings.push(list, theirs);
    broken = () => true;
    await post({ confirm: CONFIRM_WORD });
    expect(revoked).toEqual([]);
    expect(db.tables.app_settings).toContainEqual(expect.objectContaining(list));
    broken = () => false;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.app_settings.filter((r) => String(r.key).startsWith('account_delete_'))).toEqual([expect.objectContaining(theirs)]);
  });

  it('a member who never opened a chat (no Stream user) is deleted at the first try', async () => {
    hasUser = false; msgs = msgs.filter((m) => m.user.id !== ME); db.tables.run_meetup_messages = [];
    expect((await post({ confirm: CONFIRM_WORD })).body).toEqual({ deleted: true, stravaDeauthorized: true, signedOut: true });
    expect(me().status).toBe('removed');
    expect(notified).toHaveLength(1);
  });

  it('one message is always refused → everything else goes, the account is deleted at the first try, the staff get the id', async () => {
    broken = (id) => id === 's2'; status = 403;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(msgs.map((m) => m.text)).toEqual(['הודעה נמחקה', 'two', 'theirs']);
    expect(me().status).toBe('removed');
    expect(notified).toHaveLength(2);
    const copy = (notified[0] as { copy: (l: string) => { body: string } }).copy('en').body;
    expect(copy).toContain('message s2');
    expect(copy).not.toMatch(/two|Dana/);
  });

  const body = (n: unknown, l = 'en') => (n as { copy: (l: string) => { body: string } }).copy(l).body;

  it('messages are left → the ordinary notice does not say "nothing to do"; without any it does', async () => {
    broken = (id) => id === 's2'; status = 403;
    await post({ confirm: CONFIRM_WORD });
    expect(body(notified[1])).not.toMatch(/Nothing to do/);
    expect(body(notified[1], 'he')).not.toMatch(/אין צורך/);
  });

  it('messages are left and a later step fails → the ids are logged and told all the same, on the first call and on the retry', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const told = () => notified.filter((n) => body(n).includes('message s2')).length;
    broken = (id) => id === 's2'; status = 403;
    authDeleteFails = true;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(told()).toBe(1);
    expect(errors.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/chat items left: message s2/);
    authDeleteFails = false; softRemoveFails = true; wire();
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);   // the login and the name are gone now
    expect(told()).toBe(2);
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);   // the resume
    expect(told()).toBe(3);
    // The same ids are one matter for notifyStaff, which sends it once. The step that failed after the login has its own.
    const matters = [...new Set(notified.map((n) => String((n as { objectId?: string }).objectId)))];
    expect(matters).toEqual([expect.stringMatching(/^chats-left-/), `rest-after-login:${ME}`]);
    errors.mockRestore();
  });

  it('the search is refused for good, or the Stream keys are missing → nothing is deleted', async () => {
    const before = everythingElse();
    broken = (id) => id === null; status = 403;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    stream = null;
    db.tables.app_settings = [];
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(everythingElse()).toBe(before);
  });

  it('stopped again and again → asked for at every stop from the second, as one matter, so a notice that failed is tried again; done → the count is forgotten', async () => {
    broken = () => true;
    await post({ confirm: CONFIRM_WORD });
    expect(notified).toHaveLength(0);
    for (let i = 0; i < 3; i++) await post({ confirm: CONFIRM_WORD });
    expect(notified).toHaveLength(3);
    expect(new Set(notified.map((n) => (n as { objectId?: string }).objectId))).toEqual(new Set([`chats-stopped-${ME}`]));   // notifyStaff sends one
    expect(body(notified[0])).toContain(ME);
    expect(body(notified[0])).not.toMatch(/stream says no|Dana|two/);
    broken = () => false;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.app_settings.filter((r) => String(r.key).startsWith('account_delete_stops:'))).toEqual([]);
  });

  it('a photo sent from the web is deleted at Stream too', async () => {
    const gone: string[] = [];
    Object.assign(msgs[0], { cid: 'messaging:run-1', attachments: [{ type: 'image', image_url: 'https://x.stream-io-cdn.com/9/images/99999999-9999-4999-8999-999999999999.jpg?Signature=s' }] });
    Object.assign(stream as object, { channel: (type: string, id: string) => ({ removeMembers: async () => {}, deleteImage: async (url: string) => { gone.push(`${type}:${id} ${url}`); } }) });
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(gone).toEqual(['messaging:run-1 https://x.stream-io-cdn.com/9/images/99999999-9999-4999-8999-999999999999.jpg?Signature=s']);
  });

  it('the chats took more than 20 s → stops there; the second try does the rest', async () => {
    const real = Date.now.bind(Date); let skew = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew);
    const s = stream as { deleteMessage: (id: string) => Promise<void> }; const del = s.deleteMessage;
    s.deleteMessage = async (id) => { skew += 10_500; return del(id); };
    try {
      const before = JSON.stringify([db.tables.athletes, authUsers, fetches]);
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
      expect(JSON.stringify([db.tables.athletes, authUsers, fetches])).toBe(before);
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    } finally { clock.mockRestore(); }
    gone();
  });

  it('all chats done but it took more than 30 s → the login is not touched in this request', async () => {
    const real = Date.now.bind(Date); let skew = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew);
    db.tables.run_meetup_messages = [];
    (stream as { partialUpdateUser: () => Promise<void> }).partialUpdateUser = async () => { if (!skew) skew = 31_000; };
    try {
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
      expect(msgs.map((m) => m.text)).toEqual(['הודעה נמחקה', 'הודעה נמחקה', 'theirs']);
      expect(authUsers).toHaveLength(3);
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    } finally { clock.mockRestore(); }
    expect(me().status).toBe('removed');
  });

  it('the faces took the time → the chats are left for the next request, with the login alive', async () => {
    const real = Date.now.bind(Date); let skew = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew);
    const store = (db.client as any).storage.from;
    (db.client as any).storage.from = (b: string) => { if (b === 'reference-faces' && !skew) skew = 21_000; return store(b); };
    try {
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
      expect(authUsers).toHaveLength(3);
      expect(me().email).toBe('dana@example.test');
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    } finally { clock.mockRestore(); }
    gone();
  });

  it('chats done, login delete fails → the second try finds no messages left and finishes', async () => {
    authDeleteFails = true;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(me().email).toBe('dana@example.test');
    authDeleteFails = false;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    gone();
  });

  it('a retry after the login is gone does not stop at the chats: Garmin and the ledger are still done, and it is not called ok', async () => {
    softRemoveFails = true; const plain = db.client.from; wire();
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    softRemoveFails = false; (db.client as any).from = plain;
    me().garmin_auth = 'left';
    broken = () => true;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(me()).toMatchObject({ garmin_auth: null, status: 'removed' });
    broken = () => false;
    expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ alreadyDeleted: true });
  });

  it.each([[false, 'on'], [true, undefined], [true, ''], [true, 'true'], [true, 'ON'], [true, '1']])('switch %s and SELF_DELETE_CHATS=%s: no chat is read or changed, Stream is not asked', async (on, v) => {
    everything = on; vi.unstubAllEnvs();
    if (v !== undefined) vi.stubEnv('SELF_DELETE_CHATS', v);
    stream = new Proxy({}, { get: () => { throw new Error('Stream was asked'); } });
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(db.tables.run_meetup_messages[0].body).toBe('mine');
    expect(db.log.some((q) => q.table === 'run_meetup_messages')).toBe(false);
    expect(inChat).toEqual([ME, OTHER]);
  });
});

describe('POST /api/account/delete — youth data', () => {
  const seedYouth = () => {
    db.tables.u21_registrations.push(
      { id: 'u1', email: 'DANA@example.test', first_name: 'Dana', last_name: 'Runner', guardian_name: 'Parent', guardian_phone: '052', guardian_consent: true },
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
    Object.assign(db.tables.u21_registrations[0], { first_name: 'Dana', last_name: null, birth_date: '2008-03-01' });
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
      db.tables.u21_registrations.push({ id: 'u9', email: 'typed@example.test', first_name: 'Dana', last_name: 'Runner' });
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

describe('`self_delete_everything`', () => {
  const run = () => db.tables.athlete_activities.find((a) => a.athlete_id === ME)!;
  it('is asked for this member, and only on does the deletion take the rest', async () => {
    if (!run()) db.tables.athlete_activities.push({ id: 'aaaaaaaa-0000-4000-8000-000000000001', athlete_id: ME });
    run().activity_name = 'Haifa Running';
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(run().activity_name).toBe('Haifa Running');
    everything = true;
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 200, body: { alreadyDeleted: true } });
    expect(run().activity_name).not.toBe('Haifa Running');
  });

  it('not known: nothing is deleted, and they can ask again', async () => {
    everything = null;
    const before = JSON.stringify(db.tables);
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(rpcCalls).toEqual([]);
  });
});

describe('selfDeleteRefusal (pure)', () => {
  const row = { id: ME, email: 'a@example.test', role: 'runner', is_super_user: false, strava_athlete_id: null, strava_auth: null };
  const c = { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
  it('allows the member with the word', () => expect(selfDeleteRefusal(c, row, 'DELETE')).toBeNull());
  it('refuses a row that is not the caller', () => expect(selfDeleteRefusal(c, { ...row, id: OTHER }, 'DELETE')?.code).toBe('not_found'));
  it('refuses with no athlete', () => expect(selfDeleteRefusal({ ...c, athleteId: null }, row, 'DELETE')?.code).toBe('no_athlete'));
});

describe('self_delete_everything: a step after the login fails', () => {
  type Note = { copy: (l: string) => { title: string; body: string }; objectId?: string };
  const pending = () => db.tables.account_deletion_requests.filter((r) => r.athlete_id === ME && r.status === 'pending');
  const texts = () => notified.flatMap((n) => ['he', 'en'].map((l) => (n as Note).copy(l).body)).join(' ');
  const last = { status: 500, body: { error: 'המחיקה עוד לא הושלמה. הבקשה נשמרה והצוות ישלים אותה.', code: 'finish_later', requestOpen: true, retry: false } };
  /** One table refuses this kind of write; returns how to mend it. */
  const breaks = (table: string, op: 'update' | 'delete', when: (p?: Record<string, unknown>) => boolean = () => true) => {
    const from = db.client.from.bind(db.client);
    const no: Record<string, unknown> = { error: { code: '57014', message: 'timeout' } };
    for (const k of ['eq', 'in', 'is', 'not', 'or', 'select']) no[k] = () => no;
    (db.client as any).from = (n: string) => { const q = from(n) as any; if (n === table) { const was = q[op].bind(q); q[op] = (p?: Record<string, unknown>) => (when(p) ? no : was(p)); } return q; };
    return () => { (db.client as any).from = from; };
  };
  const steps: Array<[string, () => () => void]> = [
    ['the Apple link', () => { me().apple_sub = 'sub-me'; return breaks('athletes', 'update', (p) => !!p && 'apple_sub' in p); }],
    ['the uploads', () => { storageFail = { op: 'list', bucket: 'avatars' }; return () => { storageFail = null; }; }],
    ['the devices', () => { db.tables.athlete_devices.push({ id: 'dev-x', athlete_id: ME, revoked_at: null }); return breaks('athlete_devices', 'update'); }],
  ];
  beforeEach(() => { db.tables.account_deletion_requests = []; });

  it.each(steps)('%s: the request stays open and the staff are told once, with no word about faces; a second try finishes it', async (_what, stop) => {
    everything = true;
    const mend = stop();
    expect(await post({ confirm: 'DELETE' })).toEqual(last);
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);
    expect(pending()).toMatchObject([{ reason: SELF_DELETE_UNFINISHED_REASON }]);
    expect((notified as Note[]).map((n) => n.objectId)).toEqual([`rest-after-login:${ME}`]);
    expect(texts()).toContain('צריך את הצוות הטכני'); expect(texts()).toContain('technical team');
    expect(texts()).not.toMatch(/face|פנים|Dana|dana@/);
    // The same with the session that is still in the phone.
    expect(await post({ confirm: 'DELETE' })).toEqual(last);
    expect(pending()).toHaveLength(1);
    expect(new Set((notified as Note[]).map((n) => n.objectId)).size).toBe(1);   // notifyStaff sends one
    mend();
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
    expect(pending()).toEqual([]);
  });

  it.each(steps)('%s, switch off: nobody is told; a request stays open when a step failed', async (what, stop) => {
    stop();
    const r = await post({ confirm: 'DELETE' });
    // Nobody is told with the switch off, and the login is gone: only logged, the account is deleted.
    if (what === 'the Apple link') { expect(r.status).toBe(200); return; }
    expect(r).toEqual({ status: 500, body: { error: 'failed to delete', code: 'failed' } });
    expect(notified).toEqual([]);
    expect(pending()).toMatchObject([{ reason: SELF_DELETE_LOGIN_GONE_REASON }]);
  });

  it('a step before the login fails: nobody is told, the login is alive', async () => {
    everything = true;
    breaks('pack_leaders', 'delete');
    expect((await post({ confirm: 'DELETE' })).body).toEqual({ error: 'failed to delete', code: 'failed' });
    expect(notified).toEqual([]); expect(pending()).toEqual([]); expect(authUsers).toHaveLength(3);
  });

  describe('the clock', () => {
    let skew = 0; let clock: { mockRestore: () => void };
    beforeEach(() => { skew = 0; const real = Date.now.bind(Date); clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew); });
    afterEach(() => { clock.mockRestore(); });
    const slowAt = (table: string, ms: number) => { const from = db.client.from.bind(db.client); (db.client as any).from = (n: string) => { if (n === table && !skew) skew = ms; return from(n); }; };

    it('too late before Strava: Strava is not disconnected', async () => {
      everything = true;
      slowAt('pack_leaders', 31_000);
      // Nothing is asked by the step after it either: it has the same limit.
      expect((await post({ confirm: 'DELETE' })).status).toBe(500);
      expect(fetches).toEqual([]);
      expect(me().strava_auth).toBeTruthy(); expect(authUsers).toHaveLength(3);
      expect((await post({ confirm: 'DELETE' })).status).toBe(200);
      expect(fetches).toHaveLength(1);
    });

    it('only the second look at the places had no time: the member sees "deleted", the staff are told, the request stays open', async () => {
      everything = true;
      slowAt('push_subscriptions', 45_000);
      expect(await post({ confirm: 'DELETE' })).toEqual({ status: 200, body: { deleted: true, stravaDeauthorized: true, signedOut: true } });
      expect(invalidated).toHaveLength(1);
      expect(me()).toMatchObject({ status: 'removed', email: `deleted+${ME}@invalid` });
      expect((notified as Note[]).map((n) => n.objectId)).toEqual([`rest-after-login:${ME}`]);
      expect(texts()).not.toMatch(/face|פנים|Nothing to do|אין צורך/);
      expect(pending()).toHaveLength(1);
    });

    it('the faces had no time either: that is said, and it is not "deleted"', async () => {
      everything = true;
      slowAt('push_subscriptions', 53_000);
      expect(await post({ confirm: 'DELETE' })).toEqual(last);
      expect((notified as Note[]).map((n) => n.objectId)).toEqual([`faces-after-login:${ME}`]);
    });

    it('that and one more step: not "deleted"', async () => {
      everything = true;
      storageFail = { op: 'list', bucket: 'avatars' };
      slowAt('push_subscriptions', 45_000);
      expect(await post({ confirm: 'DELETE' })).toEqual(last);
    });
  });
});

describe('self_delete_everything: the packs they lead', () => {
  const leaders = () => db.tables.pack_leaders.map((r) => `${r.pack_id} ${r.athlete_id}`);
  beforeEach(() => { db.tables.pack_leaders.push({ pack_id: 'p1', athlete_id: ME, created_by: OTHER }, { pack_id: 'p1', athlete_id: OTHER, created_by: ME }); });

  it('off: as today', async () => {
    const before = leaders();
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
    expect(leaders()).toEqual(before);
  });
  it('on: only their own rows go', async () => {
    everything = true;
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
    expect(leaders()).toEqual([`p1 ${OTHER}`]);
  });
  it('it fails: stopped with the login alive, and the second try finishes', async () => {
    everything = true;
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => { const q = from(t); if (t === 'pack_leaders') q.delete = () => ({ eq: async () => ({ error: { code: '57014', message: 'timeout' } }) }) as never; return q; };
    expect(await post({ confirm: 'DELETE' })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(authUsers).toHaveLength(3);
    expect(me().email).toBe('dana@example.test');
    (db.client as any).from = from;
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
    expect(leaders()).toEqual([`p1 ${OTHER}`]);
  });
});

describe('self_delete_everything: the Apple link', () => {
  // No template id on the rows here, so Amazon is not asked (eraseFaces.test.ts does that).
  const apple = () => db.tables.athletes.map((a) => a.apple_sub);
  beforeEach(() => { db.tables.athletes[0].apple_sub = 'sub-me'; db.tables.athletes[1].apple_sub = 'sub-other'; });

  it('off: it goes too, only theirs', async () => {
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
    expect(apple()).toEqual([null, 'sub-other']);
  });
  it('on: it goes, only theirs', async () => {
    everything = true;
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
    expect(apple()).toEqual([null, 'sub-other']);
  });
  it('on, but staff had removed them before: it stays', async () => {
    everything = true; me().status = 'removed';
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
    expect(apple()).toEqual(['sub-me', 'sub-other']);
  });
  it('it cannot be read: nothing is deleted, and the member can try again', async () => {
    everything = null;
    const before = JSON.stringify([db.tables, objects]);
    expect(await post({ confirm: 'DELETE' })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(JSON.stringify([db.tables, objects])).toBe(before);
    everything = false;
    expect((await post({ confirm: 'DELETE' })).status).toBe(200);
  });
});

describe('a deletion that stops while the account is alive leaves the phone as it was', () => {
  // The app sends its registration once, and not again at the next open: nobody else would put it back.
  const phone = () => [db.tables.athlete_devices.find((d) => d.id === 'd1')!.revoked_at, db.tables.device_tokens.find((d) => d.id === 't1')!.revoked_at];
  const stops: Array<[string, boolean, () => void]> = [
    ['the login is not removed', false, () => { authDeleteFails = true; }],
    ['the login is not removed', true, () => { authDeleteFails = true; }],
    ['the row is not anonymised', false, () => { rpcMissing = true; }],
    ['the row is not anonymised', true, () => { rpcMissing = true; }],
    ['the face step', true, () => { storageFail = { op: 'list', bucket: 'reference-faces' }; }],
  ];
  it.each(stops)('%s (everything: %s); the next try takes it off', async (_what, all, stop) => {
    everything = all;
    stop();
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(me().email).toBe('dana@example.test');
    expect(phone()).toEqual([null, null]);
    authDeleteFails = false; rpcMissing = false; storageFail = null;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(phone().every(Boolean)).toBe(true);
    expect(db.tables.athlete_devices.find((d) => d.id === 'd2')!.revoked_at).toBeNull();
  });
});

describe('once the login is gone, a request is open until every step has ended well', () => {
  const mine = () => db.tables.account_deletion_requests.filter((r) => r.athlete_id === ME).map((r) => [r.status, r.reason]);
  it.each<[string, string | null, string]>([
    ['their own request, with words', 'moving away', `${SELF_DELETE_LOGIN_GONE_REASON}\nmoving away`],
    ['their own request, without words', null, SELF_DELETE_LOGIN_GONE_REASON],
    ['no request', '-', SELF_DELETE_LOGIN_GONE_REASON],
  ])('the full deletion is off and a step fails (%s): open, nobody is told, and a retry closes it', async (_what, words, open) => {
    if (words === '-') db.tables.account_deletion_requests = [];
    else db.tables.account_deletion_requests[0].reason = words;
    const { from } = db.client;
    softRemoveFails = true; wire();
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);
    expect(mine()).toEqual([['pending', open]]);
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    expect(mine()).toEqual([['pending', open]]);
    expect(notified).toEqual([]);
    softRemoveFails = false; (db.client as any).from = from;
    expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ deleted: true, alreadyDeleted: true });
    expect(mine()).toEqual([['done', words === 'moving away' ? words : SELF_DELETE_REASON]]);
  });
  it('one that was closed too early by an older version is opened by the next try that fails', async () => {
    const { from } = db.client;
    softRemoveFails = true; wire();
    await post({ confirm: CONFIRM_WORD });
    Object.assign(db.tables.account_deletion_requests[0], { status: 'done', reason: null });
    await post({ confirm: CONFIRM_WORD });
    expect(mine()).toEqual([['done', null], ['pending', SELF_DELETE_LOGIN_GONE_REASON]]);
    softRemoveFails = false; (db.client as any).from = from;
  });
  it('it all went well: nothing is left open, and their words stay as today', async () => {
    db.tables.account_deletion_requests[0].reason = 'moving away';
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(mine()).toEqual([['done', 'moving away']]);
  });
  it.each([false, true])('the login went and the row was not anonymised (full deletion %s): open, nobody is told; they sign in and ask again', async (full) => {
    everything = full;
    db.tables.account_deletion_requests[0].reason = 'moving away';
    rpcMissing = true;
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);
    expect(me().email).toBe('dana@example.test');
    // The full deletion has already erased their words by then.
    expect(mine()).toEqual([['pending', full ? SELF_DELETE_NOT_ANONYMISED_REASON : `${SELF_DELETE_NOT_ANONYMISED_REASON}\nmoving away`]]);
    expect(notified).toEqual([]);
    rpcMissing = false;
    authUsers.push({ id: 'u-again', email: 'dana@example.test' });
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(authUsers.map((u) => u.id)).toEqual(['u-other']);
    expect(mine()).toEqual([['done', full ? SELF_DELETE_REASON : 'moving away']]);
  });
  it.each([[1, false], [1, true], [0, false], [0, true]])('%s of two logins went and the other failed (full deletion %s): a request says so only when one went', async (gone, full) => {
    everything = full;
    db.tables.account_deletion_requests = [];
    const { deleteUser } = db.client.auth!.admin as any;
    const stuck = gone ? ['u-strava'] : authUsers.map((u) => u.id);
    (db.client.auth!.admin as any).deleteUser = async (id: string) => (stuck.includes(id) ? { error: { message: 'auth admin down' } } : deleteUser(id));
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(authUsers).toHaveLength(3 - gone);
    expect(me().email).toBe('dana@example.test');
    expect(mine()).toEqual(gone ? [['pending', SELF_DELETE_NOT_ANONYMISED_REASON]] : []);
    expect(notified).toEqual([]);
    (db.client.auth!.admin as any).deleteUser = deleteUser;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(mine()).toEqual([['done', SELF_DELETE_REASON]]);
  });
  it('stopped at the faces and the reason cannot be written: it is not said that the request is open', async () => {
    everything = true;
    storageFail = { op: 'list', bucket: 'reference-faces' };
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => {
      const q = from(t);
      if (t === 'account_deletion_requests') q.update = (() => ({ eq: () => ({ eq: async () => ({ error: { code: '57014', message: 'timeout' } }) }) })) as never;
      return q;
    };
    expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ code: 'finish_later', requestOpen: false });
    expect(notified).toHaveLength(1);
  });
});

describe('stopped at the face step, and tried again with `self_delete_everything` off', () => {
  const mine = () => db.tables.account_deletion_requests.filter((r) => r.athlete_id === ME);
  const faces = () => db.tables.athlete_faces.map((f) => f.id);
  async function stopped() {
    everything = true;
    storageFail = { op: 'list', bucket: 'reference-faces' };
    expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ code: 'finish_later', requestOpen: true });
    storageFail = null;
    everything = false;
    notified.length = 0;
  }

  it('nothing is touched, the face rows stay, the request stays open and that is said; with the switch on again it is finished', async () => {
    mine()[0].reason = 'moving away'; // their own words, from before: they stay, after ours
    await stopped();
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toMatchObject({ status: 'pending', reason: `${SELF_DELETE_BLOCKED_REASON}\nmoving away` });
    const before = JSON.stringify([db.tables, authUsers, objects]);
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r).toMatchObject({ status: 500, body: { code: 'finish_later', requestOpen: true, retry: false } });
    expect(r.body.error).toContain('הבקשה נשמרה');
    expect(r.body.error).not.toContain('לנסות שוב');
    expect(JSON.stringify([db.tables, authUsers, objects])).toBe(before);
    expect(rpcCalls).toEqual([]);
    expect(fetches).toEqual([]);
    expect(notified).toEqual([]); // `deletion_left_open_notice` is off
    everything = true;
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(faces()).toEqual(['f2']);
    expect(mine()[0]).toMatchObject({ status: 'done', reason: SELF_DELETE_REASON });
  });
  it.each<[string, typeof switches, number]>([
    ['on: one notice', { on: ['deletion_left_open_notice'], unread: false }, 1],
    ['off: none', { on: [], unread: false }, 0],
    ['another switch is on: none', { on: ['deletion_finish'], unread: false }, 0],
  ])('the notice about it, `deletion_left_open_notice` %s; the rows are held in any case', async (_what, set, times) => {
    await stopped();
    switches = set;
    const r = await post({ confirm: CONFIRM_WORD });
    expect(r).toMatchObject({ status: 500, body: { code: 'finish_later', requestOpen: true, retry: false } });
    expect(notified.map((n) => (n as { objectId?: string }).objectId)).toEqual(Array(times).fill(`faces-held:${ME}`));
    expect(faces()).toEqual(['f1', 'f2']);
    expect(me().email).toBe('dana@example.test');
  });
  it('they took the request back and try again: the rows still stay, and a request is open again', async () => {
    await stopped();
    mine()[0].status = 'cancelled';
    expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ code: 'finish_later', requestOpen: true });
    expect(faces()).toEqual(['f1', 'f2']);
    expect(mine().map((r) => r.status)).toEqual(['cancelled', 'pending']);
  });
  it.each(['account_deletion_requests', 'athlete_faces', 'detected_faces'])('%s cannot be read: the rows stay', async (table) => {
    await stopped();
    if (table === 'detected_faces') db.tables.athlete_faces = [];
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => {
      const q = from(t);
      if (t !== table) return q;
      if (t === 'account_deletion_requests') { // only the read that asks whether a deletion had stopped before
        const like = q.like.bind(q);
        q.like = ((c: string, v: string) => (c === 'reason' ? { order: () => ({ range: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) } : like(c, v))) as never;
        return q;
      }
      const select = q.select.bind(q);
      q.select = ((c: string) => (c === 'id' ? { limit: (n: number) => select(c).limit(n), eq: () => ({ in: () => ({ limit: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }), limit: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }), eq: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) } : select(c))) as never;
      return q;
    };
    expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
    expect(me().email).toBe('dana@example.test');
    expect(authUsers).toHaveLength(3);
    expect(mine()[0]).toMatchObject({ status: 'pending', reason: SELF_DELETE_BLOCKED_REASON });
    // It really stopped before: once it can be read, the rows are held as before.
    (db.client as any).from = from;
    if (table !== 'detected_faces') expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ code: 'finish_later', retry: false });
  });
  it('nothing of the face is left: deleted as usual', async () => {
    await stopped();
    db.tables.athlete_faces = db.tables.athlete_faces.filter((f) => f.athlete_id !== ME);
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
  });
  it.each([false, true])('the login was gone already: the rest is finished, the face rows stay and the request stays open; the notice only with its switch (%s)', async (told) => {
    everything = true;
    storageFail = { op: 'remove', bucket: 'avatars' };
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
    storageFail = null;
    everything = false;
    db.tables.athlete_faces.push({ id: 'f3', athlete_id: ME });
    notified.length = 0;
    if (told) switches = { on: ['deletion_left_open_notice'], unread: false };
    expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ code: 'finish_later', requestOpen: true, retry: false });
    expect(notified).toHaveLength(told ? 1 : 0);
    expect(faces()).toEqual(['f2', 'f3']);
    expect(objects.avatars.some((p) => p.includes(ME))).toBe(false);
    expect(mine().map((r) => r.status)).toEqual(['pending']);
  });

  describe('a read that failed is not a deletion that stopped', () => {
    const bad = async () => ({ data: null, error: { code: '57014', message: 'timeout' } });
    /** The next `times` reads fail: the one that asks for an earlier stop, or (`rows`) the one that lists the face rows. */
    function unread(times: number, rows = false) {
      let left = times;
      const from = db.client.from.bind(db.client);
      (db.client as any).from = (t: string) => {
        const q = from(t);
        const fails = { order: () => ({ range: async () => { left--; return bad(); } }) };
        if (!rows && t === 'account_deletion_requests') {
          const like = q.like.bind(q);
          q.like = ((c: string, v: string) => (left > 0 ? fails : like(c, v))) as never;
        }
        if (rows && t === 'athlete_faces') {
          const select = q.select.bind(q);
          q.select = ((c: string) => (c === '*' && left > 0 ? { eq: () => fails } : select(c))) as never;
        }
        return q;
      };
      return () => left;
    }
    const all = () => JSON.stringify([db.tables, authUsers, objects]);

    it.each([1, 3])('it fails %s times: each time nothing is touched or written, and then they are deleted', async (times) => {
      switches = { on: ['deletion_left_open_notice'], unread: false };
      mine()[0].reason = 'moving away';
      const left = unread(times);
      const before = all();
      for (let i = 0; i < times; i++) {
        expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
        expect(all()).toBe(before);
      }
      expect(left()).toBe(0);
      expect([rpcCalls, fetches, notified]).toEqual([[], [], []]);
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(faces()).toEqual(['f2']);
      expect(mine().map((r) => r.status)).toEqual(['done']);
    });
    it('with no request of theirs, none is written', async () => {
      db.tables.account_deletion_requests = [];
      unread(1);
      expect((await post({ confirm: CONFIRM_WORD })).body.code).toBe('failed');
      expect(mine()).toEqual([]);
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    });
    it('the full deletion could not read the face rows: the same, also when it is off at the next try', async () => {
      everything = true;
      const left = unread(1, true);
      const before = all();
      expect(await post({ confirm: CONFIRM_WORD })).toMatchObject({ status: 500, body: { code: 'failed' } });
      expect(left()).toBe(0);
      expect(all()).toBe(before);
      expect(notified).toEqual([]);
      everything = false;
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(faces()).toEqual(['f2']);
    });
    /** The login is gone, one step after it failed, and a face row is there. */
    async function cutOff() {
      const { from } = db.client;
      softRemoveFails = true;
      wire();
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(500);
      softRemoveFails = false;
      (db.client as any).from = from;
      db.tables.athlete_faces.push({ id: 'f3', athlete_id: ME });
      notified.length = 0;
    }
    it.each<[string, boolean, string[], number]>([
      ['off, no notice', false, [], 0],
      ['off, with the notice switch', false, ['deletion_left_open_notice'], 1],
      ['on, the notice as before', true, [], 1],
    ])('after the login (full deletion %s): the rest is finished, the face rows stay, the request says so; a later try takes them', async (_what, full, on, times) => {
      everything = false;
      await cutOff();
      everything = full;
      switches = { on, unread: false };
      const { from } = db.client;
      const left = unread(1, full);
      const r = await post({ confirm: CONFIRM_WORD });
      expect(left()).toBe(0);
      expect(r).toMatchObject({ status: 500, body: { code: 'finish_later', requestOpen: true, retry: false } });
      expect(me().status).toBe('removed');
      expect(faces()).toEqual(['f2', 'f3']);
      expect(mine().filter((x) => x.status === 'pending').map((x) => x.reason)).toEqual([SELF_DELETE_UNREAD_REASON]);
      expect(notified).toHaveLength(times);
      (db.client as any).from = from;
      expect((await post({ confirm: CONFIRM_WORD })).body).toMatchObject({ deleted: true, alreadyDeleted: true });
      expect(faces()).toEqual(['f2']);
      expect(mine().every((x) => x.status === 'done')).toBe(true);
    });
    it.each([false, true])('after the login, of a full deletion that had stopped (now on: %s): its own reason stays, so the rows are held until it is on', async (full) => {
      everything = true;
      await cutOff();
      everything = full;
      const { from } = db.client;
      unread(1, full);
      expect((await post({ confirm: CONFIRM_WORD })).body.code).toBe('finish_later');
      expect(mine().map((x) => [x.status, x.reason])).toEqual([['pending', SELF_DELETE_UNFINISHED_REASON]]);
      (db.client as any).from = from;
      everything = false;
      expect((await post({ confirm: CONFIRM_WORD })).body.code).toBe('finish_later');
      expect(faces()).toEqual(['f2', 'f3']);
      everything = true;
      expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
      expect(faces()).toEqual(['f2']);
    });
  });
  it('a member whose deletion never stopped is deleted as today', async () => {
    expect((await post({ confirm: CONFIRM_WORD })).status).toBe(200);
    expect(faces()).toEqual(['f2']);
  });
});
