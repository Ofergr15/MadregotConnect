// Two people sign in on one phone, one after the other: a notification reaches only whoever is signed in now.
// The real register and revoke routes, and the list the sender takes its phones from, on an in-memory database. Synthetic data.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./helpers/memory-db').createMemoryDb>, who: 'ath-1' }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: async () => ({ ok: true, user: { athleteId: h.who } }),
  authError: (r: { status: number; error: string }) => new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));
import { POST as register } from '@/app/api/device/register/route';
import { POST as revoke } from '@/app/api/device/revoke/route';
import { nativeDevicesForAthletes } from '@/lib/watch/devices';
import { resetWatchSchemaCache } from '@/lib/watch/schema';

process.env.ENCRYPTION_KEY = 'a'.repeat(64);
const PHONE = 'ab'.repeat(32);
const post = (path: string, body: object, headers: Record<string, string> = {}) => new Request(`http://x/api/device/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
/** The app keeps one installation id for the phone, whoever signs in. */
const signIn = async (who: string, installationId = 'this-phone', apnsToken = PHONE) => {
  h.who = who;
  const res = await register(post('register', { platform: 'ios', installationId, apnsToken }, { authorization: 'Bearer jwt' }));
  expect(res.status).toBe(201);
  return (await res.json()).refreshToken as string;
};
const signOut = async (refreshToken: string) => expect((await revoke(post('revoke', { refreshToken }))).status).toBe(200);
const reached = async () => (await nativeDevicesForAthletes(h.db.client as never, ['ath-1', 'ath-2'])).map((d) => `${d.athlete_id}:${d.apns_token.slice(0, 2)}`);

beforeEach(() => {
  resetWatchSchemaCache();
  h.db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'status', 'active_shoe_id', 'max_hr_bpm', 'group_id'],
    athlete_devices: ['id', 'athlete_id', 'platform', 'installation_id', 'device_name', 'app_version', 'os_version', 'apns_token', 'scheduler_authorized', 'health_authorized', 'last_seen_at', 'created_at', 'revoked_at'],
    device_tokens: ['id', 'device_id', 'token_hash', 'created_at', 'expires_at', 'used_at', 'replaced_by', 'revoked_at'],
    workout_deliveries: ['id', 'provider', 'provider_plan_id', 'superseded_at', 'removed_at'],
    athlete_activities: ['id', 'apple_workout_uuid', 'provider_plan_id'],
  } });
  for (const id of ['ath-1', 'ath-2']) h.db.tables.athletes.push({ id, name: 'Synthetic', status: 'active' });
});

describe('two accounts on one phone', () => {
  it('one signs out and the other signs in, there and back', async () => {
    const first = await signIn('ath-1');
    expect(await reached()).toEqual(['ath-1:ab']);
    await signOut(first);
    expect(await reached()).toEqual([]);
    const second = await signIn('ath-2');
    expect(await reached()).toEqual(['ath-2:ab']);
    await signOut(second);
    await signIn('ath-1');
    expect(await reached()).toEqual(['ath-1:ab']);
  });

  it('the sign-out never arrived (no network): the next sign-in moves the phone, there and back', async () => {
    await signIn('ath-1');
    await signIn('ath-2');
    expect(await reached()).toEqual(['ath-2:ab']);
    await signIn('ath-1');
    expect(await reached()).toEqual(['ath-1:ab']);
  });

  it('the sign-out arrives late, after the other person is in: it does not take their notifications', async () => {
    const first = await signIn('ath-1');
    await signIn('ath-2');
    await signOut(first);
    expect(await reached()).toEqual(['ath-2:ab']);
  });

  it('the first person\'s other phone keeps its notifications', async () => {
    await signIn('ath-1', 'their-ipad', 'cd'.repeat(32));
    await signIn('ath-1');
    await signIn('ath-2');
    expect((await reached()).sort()).toEqual(['ath-1:cd', 'ath-2:ab']);
  });

  it('the answer to a weekly registration was lost, so the sign-out carries the old key: the next member still gets the phone alone', async () => {
    const old = await signIn('ath-1');
    await signIn('ath-1'); // it arrived, and its answer did not
    await signOut(old);
    await signIn('ath-2');
    expect(await reached()).toEqual(['ath-2:ab']);
  });

  it('somebody sends the installation id of another member with a token of their own: that member\'s phone stays', async () => {
    await signIn('ath-1');
    await signIn('ath-2', 'this-phone', 'ef'.repeat(32));
    expect((await reached()).sort()).toEqual(['ath-1:ab', 'ath-2:ef']);
  });

  it('two phones of one member: a weekly registration of one leaves the other', async () => {
    await signIn('ath-1', 'phone-1', PHONE);
    await signIn('ath-1', 'phone-2', 'cd'.repeat(32));
    await signIn('ath-1', 'phone-1', PHONE);
    expect((await reached()).sort()).toEqual(['ath-1:ab', 'ath-1:cd']);
  });

  it('the same person again on the same phone: one entry, not two', async () => {
    await signIn('ath-1');
    await signIn('ath-1');
    expect(await reached()).toEqual(['ath-1:ab']);
  });
});
