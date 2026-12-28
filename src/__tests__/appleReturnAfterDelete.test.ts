// Deleted the account, came back with the same Apple ID. The real deletion, the real Apple match and the real
// carry at approval, against an in-memory DB. FIXTURE only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { appleLeftKey, forgetAppleLink } from '@/lib/account/apple-link';
import { eraseIdentityCopies } from '@/lib/account/leftovers';
import { selfDeleteAccount, type SelfRow } from '@/lib/account/self-delete';
import { softRemove } from '@/lib/admin/purge-athlete';
import { linkAppleToAthlete, matchAppleIdentity } from '@/lib/auth/apple-signin';
import { carryAppleSubToAthlete } from '@/lib/auth/apple-signup';
import { hashOfEmail } from '@/lib/join-flow/tokens';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NEW = '33333333-3333-4333-8333-333333333333';
const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'name', 'email', 'phone', 'role', 'status', 'removed_at', 'approved', 'coach_id', 'group_id', 'is_academy', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'academy_intake', 'apple_sub', 'is_super_user', 'extra_roles'],
  signup_requests: ['id', 'email', 'full_name', 'phone', 'notify_email', 'status', 'rejected_at', 'rejected_by', 'athlete_id', 'apple_sub', 'intake'],
  account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at', 'handled_by'],
  push_subscriptions: ['id', 'athlete_id'], coaches: ['id', 'email'], app_settings: ['key', 'value', 'updated_at'],
};
let db: ReturnType<typeof createMemoryDb>;
const c = () => db.client as never;
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const claims = (sub: string) => ({ sub, email: null, emailVerified: false, isPrivateEmail: true }) as never;
const signIn = async (sub: string) => (await matchAppleIdentity(c(), claims(sub))).kind;

function seed(schema = SCHEMA) {
  db = createMemoryDb({ schema });
  const client = db.client as any;
  client.rpc = async (_f: string, a: { target: string }) => { Object.assign(row(a.target), { name: 'חבר/ה לשעבר', email: `deleted+${a.target}@invalid`, phone: null, strava_auth: null, garmin_auth: null }); return { error: null }; };
  client.auth = { admin: { listUsers: async () => ({ data: { users: [] }, error: null }), deleteUser: async () => ({ error: null }) } };
  client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  const has = (t: string, k: string) => schema[t].includes(k);
  const member = (id: string, name: string, sub: string) => ({ id, name, email: `${name}@example.test`, role: 'runner', status: 'active', approved: true, coach_id: COACH_ID, ...(has('athletes', 'apple_sub') ? { apple_sub: sub } : {}) });
  db.tables.athletes.push(member(ME, 'dana', 'sub-dana'), member(OTHER, 'gil', 'sub-gil'));
  const ask = (id: string, who: string, name: string, sub: string) => ({ id, email: `${name}@example.test`, full_name: name, status: 'approved', athlete_id: who, ...(has('signup_requests', 'apple_sub') ? { apple_sub: sub } : {}) });
  db.tables.signup_requests.push(ask('q1', ME, 'dana', 'sub-dana'), ask('q2', OTHER, 'gil', 'sub-gil'));
}
const remove = (everything = true, resume = false) => selfDeleteAccount(c(), { ...row(ME) } as unknown as SelfRow, 'dana@example.test', { everything, resume });

beforeEach(() => { vi.restoreAllMocks(); vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {}); seed(); });

describe('the same Apple ID after a deletion', () => {
  it('is blanked on the member\'s own rows only', async () => {
    expect((await remove()).ok).toBe(true);
    expect(db.tables.athletes.map((a) => a.apple_sub)).toEqual([null, 'sub-gil']);
    expect(db.tables.signup_requests.map((q) => q.apple_sub)).toEqual([null, 'sub-gil']);
  });

  it('is no longer "account closed": they are nobody, ask to join, are approved, and sign in to the NEW row', async () => {
    expect(await signIn('sub-dana')).toBe('member');
    await remove();
    expect(await signIn('sub-dana')).toBe('not-linked');
    db.tables.athletes.push({ id: NEW, name: 'Dana', email: 'dana@example.test', role: 'runner', status: 'active', approved: true, apple_sub: null });
    db.tables.signup_requests.push({ id: 'q3', email: 'dana@example.test', status: 'approved', athlete_id: NEW, apple_sub: 'sub-dana', intake: { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail('dana@example.test') } } });
    expect(await carryAppleSubToAthlete(c(), 'q3', NEW)).toBe('linked');
    expect(await matchAppleIdentity(c(), claims('sub-dana'))).toMatchObject({ kind: 'member', member: { id: NEW }, via: 'sub' });
    expect(row(ME)).toMatchObject({ apple_sub: null, status: 'removed' });
  });

  it('can be linked by hand to the new row (it was "apple-taken")', async () => {
    db.tables.athletes.push({ id: NEW, email: 'dana2@example.test', status: 'active', approved: true, apple_sub: null });
    expect(await linkAppleToAthlete(c(), NEW, 'sub-dana')).toEqual({ ok: false, error: 'apple-taken' });
    await remove();
    expect(await linkAppleToAthlete(c(), NEW, 'sub-dana')).toEqual({ ok: true });
  });

  it('a member staff only REMOVED keeps it and stays closed: that is reversible and not theirs to undo', async () => {
    await softRemove(c(), ME);
    expect(row(ME).apple_sub).toBe('sub-dana');
    expect(await signIn('sub-dana')).toBe('closed');
  });

  it('the switch is off: it comes off all the same, and they can ask to join again', async () => {
    expect((await remove(false)).ok).toBe(true);
    expect(db.tables.athletes.map((a) => a.apple_sub)).toEqual([null, 'sub-gil']);
    expect(db.tables.signup_requests.map((q) => q.apple_sub)).toEqual([null, 'sub-gil']);
    expect(await signIn('sub-dana')).toBe('not-linked');
    expect(await signIn('sub-gil')).toBe('member');
  });

  it('the switch is off and staff had removed them before: they stay "account closed"', async () => {
    await softRemove(c(), ME);
    expect((await remove(false)).ok).toBe(true);
    expect(row(ME).apple_sub).toBe('sub-dana');
    expect(await signIn('sub-dana')).toBe('closed');
  });

  it('the shared clean-up (nightly job, manager) never takes it', async () => {
    await eraseIdentityCopies(c(), ME);
    expect(row(ME).apple_sub).toBe('sub-dana');
  });

  it('it fails: the deletion is not called finished, and a repeat finishes it', async () => {
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => {
      const q = from(t) as any; const update = q.update.bind(q);
      const no = { eq: () => no, not: async () => ({ error: { code: '57014', message: 'timeout' } }) };
      q.update = (p: object) => ('apple_sub' in p && t === 'athletes' ? no : update(p));
      return q;
    };
    expect(await remove()).toMatchObject({ ok: false, failed: ['apple link athletes: timeout [57014]'] });
    expect(db.tables.signup_requests.map((q) => q.apple_sub)).toEqual([null, 'sub-gil']);
    (db.client as any).from = from;
    expect(db.tables.app_settings.map((r) => r.key)).toEqual([appleLeftKey(ME)]);
    expect((await remove(true, true)).ok).toBe(true);
    expect(db.tables.athletes.map((a) => a.apple_sub)).toEqual([null, 'sub-gil']);
    expect(db.tables.app_settings).toEqual([]);
  });

  it('staff removed them BEFORE they deleted the account: they stay "account closed", also after a second try', async () => {
    await softRemove(c(), ME);
    expect((await remove()).ok).toBe(true);
    expect((await remove(true, true)).ok).toBe(true);
    expect(row(ME)).toMatchObject({ apple_sub: 'sub-dana', status: 'removed', email: `deleted+${ME}@invalid` });
    expect(db.tables.signup_requests.map((q) => q.apple_sub)).toEqual(['sub-dana', 'sub-gil']);
    expect(await signIn('sub-dana')).toBe('closed');
    expect(await signIn('sub-gil')).toBe('member');
  });

  it('an empty id does nothing; a database without the columns still deletes', async () => {
    const before = JSON.stringify(db.tables);
    expect(await forgetAppleLink(c(), '')).toEqual(['apple link: no athlete']);
    expect(JSON.stringify(db.tables)).toBe(before);
    seed({ ...SCHEMA, athletes: SCHEMA.athletes.filter((x) => x !== 'apple_sub'), signup_requests: SCHEMA.signup_requests.filter((x) => x !== 'apple_sub') });
    expect((await remove()).ok).toBe(true);
  });
});
