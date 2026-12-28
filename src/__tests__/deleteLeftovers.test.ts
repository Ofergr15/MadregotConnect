// What a deletion leaves behind: copies of the person's name, email and phone, and their login.
// The real code against an in-memory DB. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { claimOwnRequests, eraseIdentityCopies, FORMER_MEMBER, sweepDeletedLeftovers } from '@/lib/account/leftovers';
import { selfDeleteAccount, type SelfRow } from '@/lib/account/self-delete';
import { ownLogins } from '@/lib/admin/logins';
import { purgeAthlete, softRemove } from '@/lib/admin/purge-athlete';
import { eraseSignInsAt, signInAddressHash } from '@/lib/auth/sign-in-erase';
import { COACH_ID } from '@/lib/constants';

vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
const hashOf = (email: string) => signInAddressHash(email)!;

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PHONE = '0501234567';
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'name', 'email', 'phone', 'role', 'status', 'removed_at', 'approved', 'onboarding_status', 'coach_id', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'academy_intake', 'is_super_user', 'extra_roles'],
  practice_presence: ['id', 'athlete_id', 'marked_by'], run_photos: ['id', 'coach_id'],
  signup_requests: ['id', 'email', 'full_name', 'phone', 'notify_email', 'status', 'rejected_at', 'rejected_by', 'athlete_id', 'source', 'created_at', 'intake'],
  academy_candidates: ['id', 'athlete_id', 'name', 'email', 'phone', 'intake', 'goal', 'source', 'archived_at', 'archived_reason'],
  academy_characterizations: ['id', 'candidate_id', 'limitations', 'weekly_km', 'available_days', 'pr_time_sec', 'target_race', 'fit'],
  feedback: ['id', 'athlete_id', 'athlete_name', 'athlete_email', 'message'],
  benchmark_results: ['id', 'athlete_id', 'athlete_name', 'time_seconds'],
  store_orders: ['id', 'athlete_id', 'contact_phone', 'status'],
  athlete_merge_log: ['id', 'real_id', 'duplicate_name'],
  athlete_claims: ['id', 'target_athlete_id', 'shell_athlete_id', 'sent_to'],
  login_codes: ['id', 'email'], login_handoffs: ['challenge', 'auth_email'], sign_in_sessions: ['session_id', 'auth_email_hash', 'athlete_id'],
  email_log: ['id', 'athlete_id', 'recipients'],
  account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at', 'handled_by'],
  push_subscriptions: ['id', 'athlete_id'], coaches: ['id', 'email'], weekly_plans: ['id', 'coach_id', 'athlete_id'],
  athlete_activities: ['id', 'athlete_id'], workout_deliveries: ['id', 'athlete_id'],
  app_settings: ['key', 'value', 'updated_at'],
};
let db = createMemoryDb({ schema: SCHEMA });
let users: Array<{ id: string; email: string }> = [];
let authDown = false;

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const admin = { athleteId: 'boss', email: 'boss@example.test', isStaff: true, isSuperUser: true, canApprove: true, role: 'admin', roles: ['admin'] };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: admin }),
  requireStaffCaller: async () => ({ denied: null, caller: admin }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: admin }) }));

const c = () => db.client as never;
const t = () => db.tables;
const row = (id = ME) => t().athletes.find((a) => a.id === id);
const logins = () => users.map((u) => u.id);
const selfDelete = (opts: object = {}) => selfDeleteAccount(c(), { ...(row() as object) } as SelfRow, 'dana@example.test', opts);

/** The next `times` calls of one kind on one table fail. */
function failing(table: string, op: 'select' | 'update' | 'delete', times = Infinity) {
  const from = db.client.from.bind(db.client); let left = times;
  (db.client as any).from = (name: string) => {
    const q = from(name) as any;
    if (name !== table) return q;
    const real = q[op].bind(q);
    q[op] = (...a: unknown[]) => {
      if (left <= 0) return real(...a);
      left--;
      const dead: any = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: any) => Promise.resolve({ data: null, error: { code: '57014', message: 'db timeout' } }).then(ok) : () => dead) });
      return dead;
    };
    return q;
  };
}

function seed(schema = SCHEMA) {
  db = createMemoryDb({ schema });
  authDown = false;
  Object.assign(admin, { athleteId: 'boss', isSuperUser: true });
  const client = db.client as any;
  client.rpc = async (_f: string, a: { target: string }) => { Object.assign(row(a.target)!, { name: 'חבר/ה לשעבר', strava_auth: null, garmin_auth: null, email: `deleted+${a.target}@invalid`, phone: null }); return { error: null }; };
  client.auth = { admin: {
    listUsers: async () => ({ data: { users }, error: null }),
    deleteUser: async (id: string) => { if (authDown) return { error: { message: 'auth down' } }; users = users.filter((u) => u.id !== id); return { error: null }; },
  } };
  client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  const put = (table: string, ...rows: object[]) => { if (t()[table]) t()[table].push(...(rows as never[])); };
  put('athletes',
    { id: ME, name: 'Dana Levi', email: 'dana@example.test', phone: PHONE, role: 'runner', status: 'active', approved: true, coach_id: COACH_ID, strava_athlete_id: 42, academy_intake: { firstName: 'Dana', medicalHistory: 'x' } },
    { id: OTHER, name: 'Gil Levi', email: 'gil@example.test', phone: PHONE, role: 'runner', status: 'active', approved: true, coach_id: COACH_ID, strava_athlete_id: null, academy_intake: { firstName: 'Gil' } });
  put('signup_requests',
    { id: 'q1', email: 'dana@example.test', full_name: 'Dana Levi', phone: PHONE, notify_email: null, status: 'approved', athlete_id: ME, source: 'public-form', intake: { goal: 'half', heard: 'from Noa' } },
    { id: 'q2', email: 'Dana@Example.test', full_name: 'Dana L', phone: PHONE, notify_email: 'd2@example.test', status: 'pending', athlete_id: null, source: 'club-backfill', intake: { goal: '10k' } },
    { id: 'q3', email: 'gil@example.test', full_name: 'Gil Levi', phone: PHONE, notify_email: null, status: 'approved', athlete_id: OTHER, intake: { goal: '5k' } },
    { id: 'q4', email: 'dad@example.test', full_name: 'Avi Levi', phone: PHONE, notify_email: 'dana@example.test', status: 'pending', athlete_id: null });
  put('academy_candidates', { id: 'k1', athlete_id: ME, name: 'Dana Levi', email: 'dana@example.test', phone: PHONE, intake: { firstName: 'Dana' }, goal: '10k', source: 'form' }, { id: 'k2', athlete_id: null, name: 'Avi', email: null, phone: PHONE, intake: null });
  put('academy_characterizations', { id: 'h1', candidate_id: 'k1', limitations: 'knee surgery', weekly_km: 40, pr_time_sec: 2400 }, { id: 'h2', candidate_id: 'k2', limitations: 'back pain' });
  put('feedback', { id: 'f1', athlete_id: ME, athlete_name: 'Dana Levi', athlete_email: 'dana@example.test', message: 'bug' });
  put('benchmark_results', { id: 'b1', athlete_id: ME, athlete_name: 'Dana Levi', time_seconds: 420 });
  put('store_orders', { id: 'o1', athlete_id: ME, contact_phone: PHONE, status: 'paid' }, { id: 'o2', athlete_id: OTHER, contact_phone: PHONE });
  put('athlete_merge_log', { id: 'm1', real_id: ME, duplicate_name: 'Dana Strava' });
  put('athlete_claims', { id: 'c1', target_athlete_id: ME, shell_athlete_id: 'x', sent_to: 'dana@example.test' }, { id: 'c2', target_athlete_id: OTHER, shell_athlete_id: 'y', sent_to: 'gil@example.test' });
  put('login_codes', { id: 'l1', email: 'dana@example.test' }, { id: 'l2', email: 'gil@example.test' });
  // By the member, and by the address of a sign-in with no member row. s4: somebody else at the same address keeps theirs.
  put('sign_in_sessions', { session_id: 's1', auth_email_hash: 'an address they had before', athlete_id: ME }, { session_id: 's2', auth_email_hash: hashOf('Dana@example.test '), athlete_id: null },
    { session_id: 's3', auth_email_hash: hashOf('gil@example.test'), athlete_id: OTHER }, { session_id: 's4', auth_email_hash: hashOf('dana@example.test'), athlete_id: OTHER }, { session_id: 's5', auth_email_hash: hashOf('strava_42@strava.madregot.local'), athlete_id: null });
  put('email_log', { id: 'e1', athlete_id: ME, recipients: ['dana@example.test'] });
  users = [{ id: 'u-dana', email: 'dana@example.test' }, { id: 'u-strava', email: 'strava_42@strava.madregot.local' }, { id: 'u-gil', email: 'gil@example.test' }];
}
const othersOf = () => JSON.stringify([row(OTHER), t().signup_requests.slice(2), t().academy_candidates[1], t().store_orders[1], t().athlete_claims.filter((x) => x.id === 'c2'), t().login_codes.filter((x) => x.id === 'l2')]);

// The key again each time: a test that clears the stubbed variables would leave the addresses unmatched.
beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); vi.restoreAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}); seed(); });

describe('self-delete', () => {
  it('takes the person out of every copy, keeps the rows the club counts, and nobody else is touched', async () => {
    const others = othersOf();
    expect((await selfDelete()).ok).toBe(true);
    const { email_log: mails, ...rest } = t();
    expect(JSON.stringify({ ...rest, athletes: [row()], signup_requests: t().signup_requests.slice(0, 2), academy_candidates: [t().academy_candidates[0]], store_orders: [t().store_orders[0]] })).not.toMatch(/Dana|dana@|d2@|0501234567/);
    expect(t().signup_requests.slice(0, 2)).toMatchObject([
      { id: 'q1', email: 'deleted+q1@invalid', full_name: null, phone: null, intake: null, status: 'approved', source: 'public-form' },
      { id: 'q2', email: 'deleted+q2@invalid', notify_email: null, intake: null, status: 'rejected', rejected_by: 'account-deleted', athlete_id: ME },
    ]);
    expect(t().academy_candidates[0]).toMatchObject({ name: FORMER_MEMBER, goal: '10k', source: 'form', intake: null });
    expect(t().benchmark_results[0]).toMatchObject({ athlete_name: FORMER_MEMBER, time_seconds: 420 });
    expect(t().feedback[0]).toMatchObject({ athlete_email: null, message: 'bug' });
    expect(row()!.strava_athlete_id).toBeNull(); // unique: kept, it would lock its owner out of Strava on coming back
    expect(t().sign_in_sessions.map((x) => x.session_id)).toEqual(['s3', 's4']);
    expect(logins()).toEqual(['u-gil']);           // …and it was read for the login before it went
    expect(mails).toEqual([{ id: 'e1', athlete_id: ME, recipients: ['dana@example.test'] }]); // retention is the owner's call
    expect(othersOf()).toBe(others); // the same phone, and a notify_email that is Dana's, on somebody else's rows
  });

  // R34-04: the form's own health answers were blanked, and these stayed on the card.
  describe('what they told the academy about their health', () => {
    const answers = () => t().academy_characterizations.map((x) => x.id);

    it('goes with the account, from every card of theirs; the card stays, and so do the answers of others', async () => {
      t().academy_candidates.push({ id: 'k3', athlete_id: ME, name: 'Dana', archived_at: '2026-01-01' }, { id: 'k4', athlete_id: OTHER, name: 'Gil' });
      t().academy_characterizations.push({ id: 'h3', candidate_id: 'k3', limitations: 'old injury' }, { id: 'h4', candidate_id: 'k4', limitations: 'asthma' });
      expect((await selfDelete()).ok).toBe(true);
      expect(answers()).toEqual(['h2', 'h4']);
      expect(t().academy_candidates.map((x) => x.id)).toEqual(['k1', 'k2', 'k3', 'k4']);
    });

    it('a delete that fails once is asked again', async () => {
      failing('academy_characterizations', 'delete', 1);
      expect((await selfDelete()).ok).toBe(true);
      expect(answers()).toEqual(['h2']);
    });

    it.each([['academy_characterizations', 'delete'], ['academy_candidates', 'select']] as const)('%s cannot be reached: stopped before the login goes, so they can ask again', async (table, op) => {
      const from = (db.client as any).from;
      failing(table, op);
      const r = await selfDelete();
      expect(r.ok).toBe(false);
      expect(r.failed.join()).toMatch(/academy_characterizations/);
      expect(answers()).toEqual(['h1', 'h2']);
      expect(row()).toMatchObject({ name: 'Dana Levi', status: 'active' });
      expect(logins()).toHaveLength(3);
      (db.client as any).from = from;
      expect((await selfDelete()).ok).toBe(true);
      expect(answers()).toEqual(['h2']);
    });

    it('a resume that cannot delete them still finishes the rest, and says it is not complete', async () => {
      failing('academy_characterizations', 'delete');
      const r = await selfDelete({ resume: true });
      expect(r.failed.join()).toMatch(/academy_characterizations/);
      expect(r.ok).toBe(false);
      expect(row()!.status).toBe('removed');
    });

    it.each(['academy_characterizations', 'academy_candidates'])('without %s (a migration not applied) the deletion is complete', async (table) => {
      const { [table]: _gone, ...rest } = SCHEMA;
      seed(rest);
      expect((await selfDelete()).ok).toBe(true);
    });

    it('stays when a member is only taken out of the club, and the nightly job does not touch it', async () => {
      await softRemove(c(), ME);
      expect(answers()).toEqual(['h1', 'h2']);
      Object.assign(row()!, { name: 'חבר/ה לשעבר', email: `deleted+${ME}@invalid`, strava_auth: null, garmin_auth: null });
      users = users.filter((u) => u.id === 'u-gil');
      expect((await sweepDeletedLeftovers(c(), { write: true })).accounts).toBe(1);
      expect(t().academy_candidates[0].name).toBe(FORMER_MEMBER);
      expect(answers()).toEqual(['h1', 'h2']);
    });
  });

  it('cannot put its id on the join requests → stops with nothing changed and the login alive', async () => {
    failing('signup_requests', 'update', 2);
    const before = JSON.stringify(t());
    expect(await selfDelete()).toMatchObject({ ok: false, authUsers: 0 });
    expect(JSON.stringify(t())).toBe(before);
    expect(logins()).toEqual(['u-dana', 'u-strava', 'u-gil']);
  });

  // The login is gone and the row is anonymous by then: stopping there leaves somebody half removed.
  describe('the day they left cannot be read', () => {
    /** Only the read of the day fails; every other read of the row answers. */
    const dayUnread = () => {
      const from = db.client.from.bind(db.client);
      let asked = 0;
      (db.client as any).from = (name: string) => {
        const q = from(name) as any;
        if (name !== 'athletes') return q;
        const real = q.select.bind(q);
        q.select = (...a: unknown[]) => {
          if (a[0] !== 'status, removed_at') return real(...a);
          asked++;
          return { eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: '57014', message: 'db timeout' } }) }) };
        };
        return q;
      };
      return () => asked;
    };

    it('in their own deletion → they are out, with today as the day', async () => {
      const asked = dayUnread();
      const from = Date.now();
      expect(await selfDelete()).toMatchObject({ ok: true, failed: [] });
      expect(asked()).toBe(1);
      expect(row()!.status).toBe('removed');
      expect(Date.parse(String(row()!.removed_at))).toBeGreaterThanOrEqual(from);
      expect(logins()).toEqual(['u-gil']);
    });

    it('when staff remove them → nothing is written, and it says so', async () => {
      const asked = dayUnread();
      const before = JSON.stringify(t());
      const { POST } = await import('@/app/api/admin/people/delete/route');
      const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: ME, mode: 'soft' }) }));
      expect(res.status).toBe(500);
      expect(asked()).toBe(1);
      expect(JSON.stringify(t())).toBe(before);
      expect(logins()).toEqual(['u-dana', 'u-strava', 'u-gil']);
    });
  });

  it('a copy that cannot be blanked: tried twice, still deleted, and the nightly job finds it', async () => {
    failing('benchmark_results', 'update', 2);
    expect((await selfDelete()).ok).toBe(true);
    expect(t().benchmark_results[0].athlete_name).toBe('Dana Levi');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('copies left for the nightly job'), expect.stringContaining('benchmark_results'));
    expect(await sweepDeletedLeftovers(c(), { write: true })).toMatchObject({ accounts: 1, found: 1, failed: [] });
    expect(t().benchmark_results[0].athlete_name).toBe(FORMER_MEMBER);
  });

  it('a retry does not swallow a new join request made with the same address meanwhile', async () => {
    await selfDelete();
    t().signup_requests.push({ id: 'new', email: 'dana@example.test', full_name: 'Dana', status: 'pending', athlete_id: null });
    expect((await selfDelete({ resume: true })).ok).toBe(true);
    expect(t().signup_requests.at(-1)).toMatchObject({ email: 'dana@example.test', status: 'pending', athlete_id: null });
  });

  it('works on a database without the newer tables and columns', async () => {
    const { academy_candidates: _a, athlete_claims: _c, store_orders: _s, sign_in_sessions: _i, ...rest } = SCHEMA;
    seed({ ...rest, signup_requests: SCHEMA.signup_requests.filter((x) => x !== 'notify_email') });
    t().signup_requests.forEach((r) => { delete (r as any).notify_email; });
    expect((await selfDelete()).ok).toBe(true);
    expect(t().signup_requests[0]).toMatchObject({ email: 'deleted+q1@invalid', full_name: null });
  });
});

describe('the nightly job', () => {
  beforeEach(async () => { await claimOwnRequests(c(), ME, ['dana@example.test']); await (db.client as any).rpc('anonymise_athlete', { target: ME }); row()!.status = 'removed'; users = users.filter((u) => u.id === 'u-gil'); });

  it('counts by default and changes nothing; with write it cleans; then there is nothing left', async () => {
    const before = JSON.stringify(t());
    const dry = await sweepDeletedLeftovers(c(), { write: false });
    expect(dry).toMatchObject({ mode: 'dry-run', accounts: 1, found: 10, failed: [] });
    expect(JSON.stringify(t())).toBe(before);
    const others = othersOf();
    expect((await sweepDeletedLeftovers(c(), { write: true })).found).toBe(10);
    expect(othersOf()).toBe(others);
    expect(t().signup_requests.map((r) => r.intake ?? null)).toEqual([null, null, { goal: '5k' }, null]);
    expect((await sweepDeletedLeftovers(c(), { write: true })).found).toBe(0);
  });

  it('never acts on a row whose address is not exactly the one this row was given', async () => {
    row()!.email = `deleted+${OTHER}@invalid`;
    expect(await sweepDeletedLeftovers(c(), { write: true })).toMatchObject({ accounts: 0, found: 0 });
  });

  // Self-deleted → signed in with Strava again (the callback adopts the row by strava_athlete_id: name and
  // token, not the address) → put back by an admin. That is a living person with a `deleted+` address.
  it('the whole Strava chain: every step after the deletion is left alone', async () => {
    const sweep = () => sweepDeletedLeftovers(c(), { write: true });
    const before = JSON.stringify([t().signup_requests, t().academy_candidates, t().benchmark_results]);
    Object.assign(row()!, { name: 'Dana Strava', strava_auth: 'enc' });
    users.push({ id: 'u-again', email: 'strava_42@strava.madregot.local' });
    expect(await sweep()).toMatchObject({ accounts: 0, skipped: 1, found: 0 });
    row()!.status = 'active';
    expect(await sweep()).toMatchObject({ accounts: 0, skipped: 1, found: 0 });
    // Removed again: the token is gone, but the name says somebody was here.
    Object.assign(row()!, { status: 'removed', strava_auth: null }); users = [];
    expect(await sweep()).toMatchObject({ accounts: 0, skipped: 1, found: 0 });
    expect(JSON.stringify([t().signup_requests, t().academy_candidates, t().benchmark_results])).toBe(before);
  });

  it.each([
    ['active', { status: 'active' }], ['no status read', { status: null }], ['a Strava token', { strava_auth: 'x' }],
    ['a Garmin token', { garmin_auth: 'x' }], ['a real name', { name: 'Dana' }],
  ])('one missing proof is enough to skip: %s', async (_n, over) => {
    Object.assign(row()!, over);
    expect(await sweepDeletedLeftovers(c(), { write: true })).toMatchObject({ accounts: 0, skipped: 1, found: 0 });
  });

  it('a live login skips the row, and an unreadable login list stops the pass', async () => {
    users.push({ id: 'u-again', email: 'Strava_42@strava.madregot.local' });
    expect(await sweepDeletedLeftovers(c(), { write: true })).toMatchObject({ accounts: 0, skipped: 1 });
    (db.client as any).auth.admin.listUsers = async () => ({ data: null, error: { message: 'down' } });
    expect(await sweepDeletedLeftovers(c(), { write: true })).toMatchObject({ accounts: 0, found: 0, failed: ['logins: could not be listed'] });
  });

  it.each(['entry-queue restore', 'PUT /api/athletes'])('%s refuses a deleted account, in words, and changes nothing', async (how) => {
    Object.assign(row()!, { name: 'Dana Strava', strava_auth: 'enc' });
    const res = how.startsWith('PUT')
      ? await (await import('@/app/api/athletes/route')).PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ id: ME, status: 'active' }) }))
      : await (await import('@/app/api/admin/entry-queue/remove/route')).POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: ME, action: 'restore' }) }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: 'deleted_account', error: expect.stringContaining('החשבון הזה נמחק') });
    expect(row()!.status).toBe('removed');
  });

  it('a living member is never swept', async () => {
    row()!.email = 'dana@example.test';
    expect((await sweepDeletedLeftovers(c(), { write: true })).accounts).toBe(0);
  });

  it('the route writes only with DELETED_LEFTOVERS_PURGE=on', async () => {
    vi.stubEnv('CRON_SECRET', 's');
    const { GET } = await import('@/app/api/cron/retention/route');
    const call = async () => (await GET(new Request('http://x', { headers: { authorization: 'Bearer s' } }) as never)).json();
    expect((await call()).leftovers).toMatchObject({ mode: 'dry-run', found: 10 });
    vi.stubEnv('DELETED_LEFTOVERS_PURGE', 'true');
    expect((await call()).leftovers.mode).toBe('dry-run');
    vi.stubEnv('DELETED_LEFTOVERS_PURGE', 'on');
    expect((await call()).leftovers).toMatchObject({ mode: 'purge', found: 10 });
    vi.unstubAllEnvs();
  });
});

describe('whose login is it', () => {
  const me = () => ({ id: ME, email: 'dana@example.test', strava_athlete_id: 42 });
  it('their own two addresses', async () => {
    expect(await ownLogins(c(), me())).toEqual({ emails: ['dana@example.test', 'strava_42@strava.madregot.local'] });
  });
  it('not one another row has, whatever its case or status', async () => {
    t().athletes.push({ id: 'x', email: 'DANA@example.test', status: 'removed' });
    expect((await ownLogins(c(), me())).emails).toEqual(['strava_42@strava.madregot.local']);
  });
  it('not a duplicate\'s Strava address that a merged member signs in with', async () => {
    row(OTHER)!.strava_athlete_id = 77;
    expect(await ownLogins(c(), { id: ME, email: 'strava_77@strava.madregot.local', strava_athlete_id: null })).toEqual({ emails: [] });
  });
  it('not a legacy coach\'s, unless that row goes too', async () => {
    t().coaches.push({ id: 'co', email: 'dana@example.test' });
    expect((await ownLogins(c(), me())).emails).not.toContain('dana@example.test');
    expect((await ownLogins(c(), me(), { coachRowGoes: true })).emails).toContain('dana@example.test');
  });
  it('a failed read is an error, not "nobody"', async () => {
    failing('athletes', 'select');
    expect(await ownLogins(c(), me())).toMatchObject({ emails: [], error: expect.stringContaining('db timeout') });
  });
});

describe.each([
  ['DELETE /api/admin/users', '@/app/api/admin/users/route'],
  ['DELETE /api/athletes', '@/app/api/athletes/route'],
])('%s', (_n, path) => {
  const del = async (id = ME) => {
    const mod = path.includes('admin/users') ? await import('@/app/api/admin/users/route') : await import('@/app/api/athletes/route');
    return (await mod.DELETE(new Request(`http://x/api?id=${id}`, { method: 'DELETE' }))).status;
  };

  it('removes the row and the login, and only theirs', async () => {
    t().app_settings.push({ key: `packwelcome:p:${ME}`, value: '{}' }, { key: `packwelcome:p:${OTHER}`, value: '{}' });
    expect(await del()).toBe(200);
    expect(t().app_settings.map((r) => r.key)).toEqual([`packwelcome:p:${OTHER}`]); // lib/account/stored-ids
    expect(row()).toBeUndefined();
    expect(logins()).toEqual(['u-gil']);
    expect(row(OTHER)).toBeDefined();
  });

  it('login cannot be removed → 500 and nothing else was deleted; the retry finishes', async () => {
    t().athlete_activities.push({ id: 'a1', athlete_id: ME });
    authDown = true;
    const before = JSON.stringify(t());
    expect(await del()).toBe(500);
    expect(JSON.stringify(t())).toBe(before);
    authDown = false;
    expect(await del()).toBe(200);
    expect(logins()).toEqual(['u-gil']);
  });

  it('nobody can say who else uses the login → 500, the login and the row stay', async () => {
    t().athletes[0].email = 'dana@example.test';
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (n: string) => { const q = from(n) as any; if (n === 'athletes') q.ilike = async () => ({ data: null, error: { code: '57014', message: 'db timeout' } }); return q; };
    expect(await del()).toBe(500);
    expect(logins()).toHaveLength(3);
    expect(row()).toBeDefined();
  });

  it('the row cannot be deleted → 500, the row stays for a retry', async () => {
    failing('athletes', 'delete', 1);
    expect(await del()).toBe(500);
    expect(row()).toBeDefined();
    expect(await del()).toBe(200);
  });

  const refused = async (code: number, id = ME) => {
    const before = JSON.stringify(t());
    expect(await del(id)).toBe(code);
    expect(JSON.stringify(t())).toBe(before);
    expect(logins()).toHaveLength(3);
  };

  it('marked somebody\'s attendance → 409 before the login is touched; their own marks do not block', async () => {
    t().practice_presence.push({ id: 'own', athlete_id: ME, marked_by: ME });
    t().practice_presence.push({ id: 'p1', athlete_id: OTHER, marked_by: ME });
    await refused(409);
    t().practice_presence.pop();
    expect(await del()).toBe(200);
  });

  it('the references cannot be read → 500, nothing touched', async () => {
    failing('practice_presence', 'select');
    await refused(500);
  });

  it.each([['role', { role: 'admin' }], ['extra role', { extra_roles: ['admin'] }], ['super user', { is_super_user: true }]])('an admin (%s) is refused to an admin', async (_n2, over) => {
    admin.isSuperUser = false;
    Object.assign(row()!, over);
    await refused(403);
  });

  it.each([['role', { role: 'admin' }], ['extra role', { extra_roles: ['admin'] }], ['super user', { is_super_user: true }]])('an admin (%s) is refused to a super user too: the role goes first, then it works', async (_n2, over) => {
    Object.assign(row()!, over);
    await refused(403);
    Object.assign(row()!, { role: 'runner', extra_roles: [], is_super_user: false });
    expect(await del()).toBe(200);
  });

  it('nobody deletes themselves here, a super user included', async () => {
    admin.athleteId = ME;
    await refused(403);
  });

  it('a login another row uses survives', async () => {
    Object.assign(row()!, { email: 'strava_77@strava.madregot.local', strava_athlete_id: null });
    row(OTHER)!.strava_athlete_id = 77;
    users.push({ id: 'u-77', email: 'strava_77@strava.madregot.local' });
    expect(await del()).toBe(200);
    expect(logins()).toContain('u-77');
  });
});

it('DELETE /api/athletes that cannot read the row deletes nothing', async () => {
  failing('athletes', 'select');
  const { DELETE } = await import('@/app/api/athletes/route');
  expect((await DELETE(new Request(`http://x/api?id=${ME}`, { method: 'DELETE' }))).status).toBe(500);
  expect(row()).toBeDefined();
  expect(logins()).toHaveLength(3);
});

it('DELETE /api/athletes on a row of another coach deletes neither the row nor the login', async () => {
  row()!.coach_id = 'someone-else';
  const { DELETE } = await import('@/app/api/athletes/route');
  await DELETE(new Request(`http://x/api?id=${ME}`, { method: 'DELETE' }));
  expect(row()).toBeDefined();
  expect(logins()).toHaveLength(3);
});

it('the full purge keeps a login another row still uses, and says so when it could not check', async () => {
  t().athletes.push({ id: 'x', email: 'Dana@example.test', status: 'active' });
  expect((await purgeAthlete(c(), { id: ME, email: 'dana@example.test', strava_athlete_id: 42 })).authUsers).toBe(1);
  expect(logins()).toEqual(['u-dana', 'u-gil']);
});

it('eraseIdentityCopies on an id with nothing is a no-op', async () => {
  expect(await eraseIdentityCopies(c(), '99999999-9999-4999-8999-999999999999')).toEqual({ found: 0, failed: [] });
});

it('a primary-role admin is refused on both older delete routes even to a super user', async () => {
  row()!.role = 'admin';
  const users2 = await import('@/app/api/admin/users/route');
  expect((await users2.DELETE(new Request(`http://x/api?id=${ME}`, { method: 'DELETE' }))).status).toBe(403);
  const roster = await import('@/app/api/athletes/route');
  expect((await roster.DELETE(new Request(`http://x/api?id=${ME}`, { method: 'DELETE' }))).status).toBe(403);
});

it('a person with a coach record is never deleted: with a roster, with run photos, or with nothing', async () => {
  const { DELETE } = await import('@/app/api/admin/users/route');
  const del = async () => { const r = await DELETE(new Request(`http://x/api?id=${ME}`, { method: 'DELETE' })); return [r.status, (await r.json()).error]; };
  t().coaches.push({ id: 'co', email: 'dana@example.test' });
  row(OTHER)!.coach_id = 'co';
  expect(await del()).toEqual([409, expect.stringContaining('ספורטאים')]);
  row(OTHER)!.coach_id = COACH_ID;
  t().run_photos.push({ id: 'ph', coach_id: 'co' });
  expect(await del()).toEqual([409, expect.stringContaining('תמונות')]);
  expect(logins()).toHaveLength(3);
  t().run_photos.length = 0;
  t().weekly_plans.push({ id: 'wp', coach_id: 'co', athlete_id: null });
  const before = JSON.stringify(t());
  expect(await del()).toEqual([409, expect.stringContaining('רשומת מאמן')]);
  expect(JSON.stringify(t())).toBe(before);
  expect(logins()).toHaveLength(3);
  t().coaches.length = 0;
  expect((await del())[0]).toBe(200);
  expect(t().weekly_plans).toEqual([expect.objectContaining({ id: 'wp' })]);
});

// The live hotfix of 22.12 (c2/hotfix-coach-delete) covers the same case on production.
it('a coach with athletes linked, or a coach lookup that fails: nothing at all is deleted', async () => {
  const { DELETE } = await import('@/app/api/admin/users/route');
  const del = async () => (await DELETE(new Request(`http://x/api?id=${ME}`, { method: 'DELETE' }))).status;
  t().coaches.push({ id: 'co', email: 'dana@example.test' });
  row(OTHER)!.coach_id = 'co';
  const before = JSON.stringify(t());
  expect(await del()).toBe(409);
  expect(JSON.stringify(t())).toBe(before);

  const from = db.client.from.bind(db.client);
  const down = { data: null, error: { code: '57014', message: 'timeout' } };
  const spy = vi.spyOn(db.client, 'from').mockImplementation(((table: string) => (table === 'coaches'
    ? { select: () => ({ eq: () => ({ maybeSingle: async () => down }) }) }
    : from(table))) as never);
  expect(await del()).toBe(500);
  spy.mockRestore();
  expect(JSON.stringify(t())).toBe(before);
  expect(logins()).toHaveLength(3);
});

it('a foreign key nobody knew about: 409 in words, not a crash', async () => {
  const from = db.client.from.bind(db.client);
  (db.client as any).from = (n: string) => { const q = from(n) as any; if (n === 'athletes') q.delete = () => ({ eq: () => ({ eq: async () => ({ error: { code: '23503', message: 'violates foreign key' } }) }) }); return q; };
  const { DELETE } = await import('@/app/api/athletes/route');
  const res = await DELETE(new Request(`http://x/api?id=${ME}`, { method: 'DELETE' }));
  expect([res.status, (await res.json()).code]).toEqual([409, 'blocked']);
});

it('the full purge route asks about blocking references before it empties anything', async () => {
  t().practice_presence.push({ id: 'p1', athlete_id: OTHER, marked_by: ME });
  const before = JSON.stringify(t());
  const { POST } = await import('@/app/api/admin/people/delete/route');
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: ME, mode: 'full', confirmName: 'Dana Levi' }) }));
  expect([res.status, (await res.json()).error]).toEqual([409, expect.stringContaining('סימוני נוכחות')]);
  expect(JSON.stringify(t())).toBe(before);
});

describe('self-delete and shared logins', () => {
  it('an address another row signs in with stays; the member is deleted all the same', async () => {
    t().athletes.push({ id: 'x', email: 'Dana@example.test', status: 'active' });
    expect(await selfDelete()).toMatchObject({ ok: true, authUsers: 1 });
    expect(logins()).toEqual(['u-dana', 'u-gil']);
  });
  it('who else uses it cannot be read → stops with the login and the profile in place', async () => {
    failing('athletes', 'select');
    const r = await selfDeleteAccount(c(), { id: ME, email: 'dana@example.test', strava_athlete_id: 42 } as SelfRow, 'dana@example.test');
    expect(r.ok).toBe(false);
    expect(logins()).toHaveLength(3);
    expect(t().athletes[0].name).toBe('Dana Levi');
  });
});

describe('POST /api/admin/people/delete refuses an admin by an extra role too', () => {
  const post = async (mode: string, id = ME) => {
    const { POST } = await import('@/app/api/admin/people/delete/route');
    const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: id, mode, confirmName: 'Dana Levi' }) }));
    return [r.status, (await r.json()).error];
  };
  it.each(['soft', 'full'])('%s: refused to an admin, nothing changed; to a super user too, until the role is off', async (mode) => {
    admin.isSuperUser = false;
    row()!.extra_roles = ['admin'];
    const before = JSON.stringify(t());
    expect(await post(mode)).toEqual([400, 'protected']);
    expect(JSON.stringify(t())).toBe(before);
    expect(logins()).toHaveLength(3);
    admin.isSuperUser = true;
    expect(await post(mode)).toEqual([400, 'protected']);
    row()!.extra_roles = [];
    expect((await post(mode))[0]).toBe(200);
  });
  it('a primary-role admin and a super user stay refused even to a super user, and so does yourself', async () => {
    row()!.role = 'admin';
    expect(await post('full')).toEqual([400, 'protected']);
    Object.assign(row()!, { role: 'runner', is_super_user: true });
    expect(await post('full')).toEqual([400, 'protected']);
    row()!.is_super_user = false; admin.athleteId = ME;
    expect(await post('soft')).toEqual([400, 'yourself']);
  });
  it('an ordinary member is still removed and deleted', async () => {
    admin.isSuperUser = false;
    expect((await post('soft'))[0]).toBe(200);
    expect((await post('full'))[0]).toBe(200);
    expect(row()).toBeUndefined();
  });
});

describe('the sign-ins recorded at an address', () => {
  const ids = () => t().sign_in_sessions.map((x) => x.session_id);
  it('a full delete by an admin leaves none of theirs, and all of somebody else\'s', async () => {
    expect((await purgeAthlete(c(), { id: ME, email: 'dana@example.test', strava_athlete_id: 42 })).failed.filter((f) => f.includes('sign_in'))).toEqual([]);
    expect(ids()).toEqual(['s3', 's4']);
  });
  it('no table: nothing to erase', async () => {
    const { sign_in_sessions: _i, ...rest } = SCHEMA; seed(rest);
    expect(await eraseSignInsAt(c(), ['dana@example.test'])).toEqual([]);
  });
  it('a failure is asked again once, then said', async () => {
    failing('sign_in_sessions', 'delete', 1);
    expect(await eraseSignInsAt(c(), ['dana@example.test'])).toEqual([]);
    failing('sign_in_sessions', 'delete');
    expect(await eraseSignInsAt(c(), ['dana@example.test'])).toEqual(['sign_in_sessions: db timeout']);
  });
  it('no key: nothing is erased by a guess, and rows that cannot be matched are said', async () => {
    vi.stubEnv('ENCRYPTION_KEY', '');
    try {
      expect(await eraseSignInsAt(c(), ['dana@example.test'])).toEqual(['sign_in_sessions: no key']);
      expect(ids()).toHaveLength(5);
    } finally { vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); }
  });
});
