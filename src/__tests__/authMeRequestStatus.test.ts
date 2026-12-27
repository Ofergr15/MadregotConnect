// NM-01, NM-03: somebody signed in and refused was told "we'll update you when it's approved" for ever.
// GET /api/auth/me now says what became of their own request, on any phone they sign in on.
// The real requireSession and route on an in-memory DB; only the JWT check is faked. Synthetic people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';

const ME = '00000000-0000-4000-8000-0000000000b1';
const OTHER = '00000000-0000-4000-8000-0000000000b2';
const EMAIL = 'strava_9@strava.madregot.local';
const OTHER_EMAIL = 'other@example.test';

let db: ReturnType<typeof createMemoryDb>;
let failRequests = false;
let failCards = false;
let viewingAsBy: string | null = null;
vi.mock('@/lib/auth/local-jwt', async (orig) => ({
  ...(await orig<object>()), verifyAccessTokenLocally: async () => ({ kind: 'valid', email: EMAIL }),
}));
vi.mock('@/lib/auth-session', async (orig) => {
  const real = await orig<typeof import('@/lib/auth-session')>();
  return { ...real, requireSession: async (r: Request) => {
    const a = await real.requireSession(r);
    return a.ok && viewingAsBy ? { ...a, user: { ...a.user, viewingAsBy } } : a;
  } };
});
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (t: string) => {
      const q = db.client.from(t);
      if ((t === 'signup_requests' && failRequests) || (t === 'academy_candidates' && failCards)) q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'XX000', message: 'boom' } }).then(ok);
      return q;
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
const { clearSessionCache } = await import('@/lib/auth-session');
const { GET } = await import('@/app/api/auth/me/route');

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const token = () => `${b64(JSON.stringify({ alg: 'ES256', kid: 'k1' }))}.${b64(JSON.stringify({ email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`;
const me = async (query = '', headers: Record<string, string> = {}) => {
  const res = await GET(new Request(`http://x/api/auth/me${query}`, { headers: { authorization: `Bearer ${token()}`, ...headers } }));
  return { status: res.status, body: await res.json() };
};
const asked = (status: string, day: number, o: Record<string, unknown> = {}) => db.tables.signup_requests.push({
  id: `r${day}`, athlete_id: ME, email: EMAIL, status, created_at: `2026-12-${String(day).padStart(2, '0')}T08:00:00Z`, ...o,
});
const row = () => db.tables.athletes.find((a) => a.id === ME)!;

beforeEach(() => {
  clearSessionCache();
  failRequests = false;
  failCards = false;
  viewingAsBy = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const person = (id: string, email: string) => ({ id, email, name: 'Noa', role: 'runner', extra_roles: [], group_id: null, status: 'active', approved: false, is_academy: false, first_seen_at: '2026-12-01T00:00:00Z' });
  db = createMemoryDb({ schema: {
    athletes: ['id', 'email', 'name', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'is_academy', 'first_seen_at', 'last_seen_at', 'is_story_editor', 'is_core_runner', 'is_super_user', 'is_youth', 'can_approve', 'strava_athlete_id', 'apple_sub', 'avatar_url', 'garmin_auth', 'setup_progress'],
    coaches: ['id', 'email', 'name', 'role'],
    signup_requests: ['id', 'athlete_id', 'email', 'status', 'created_at'],
    academy_candidates: ['id', 'athlete_id', 'email', 'archived_at', 'accepted_at'],
  } });
  db.tables.athletes.push(person(ME, EMAIL), person(OTHER, OTHER_EMAIL));
});

describe('GET /api/auth/me for somebody who is not approved', () => {
  it.each(['rejected', 'declined'])('their request was %s: said, and everything the app decides by is as it was', async (status) => {
    asked(status, 10);
    for (const q of ['', '?setup=1']) {
      const { status: http, body } = await me(q);
      expect(http).toBe(200);
      expect(body).toMatchObject({ requestStatus: 'declined', membership: 'pending', approved: false });
      expectIosContract('auth.me', body);
    }
    expect((await me('', { 'x-session-gate': '1' })).body).toMatchObject({ requestStatus: 'declined', membership: 'pending' });
  });

  it('their request waits', async () => {
    asked('pending', 10);
    expect((await me()).body).toMatchObject({ requestStatus: 'pending', membership: 'pending', approved: false });
  });

  it('asked again after a no: waiting', async () => {
    asked('rejected', 10); asked('pending', 12);
    expect((await me()).body.requestStatus).toBe('pending');
  });

  it('asked again by the form, whose request holds the address and no account id: waiting', async () => {
    asked('rejected', 10); asked('pending', 12, { athlete_id: null });
    expect((await me()).body.requestStatus).toBe('pending');
  });

  it('refused twice: refused, whichever is read first', async () => {
    asked('rejected', 12); asked('rejected', 10);
    expect((await me()).body.requestStatus).toBe('declined');
  });

  it('the no was taken back (undo): waiting', async () => {
    asked('rejected', 10);
    db.tables.signup_requests[0].status = 'pending';
    expect((await me()).body.requestStatus).toBe('pending');
  });

  it("a no on a form somebody sent with this address is not this person's", async () => {
    asked('rejected', 10, { athlete_id: null });
    expect((await me()).body).not.toHaveProperty('requestStatus');
  });

  it('no request, or one that cannot be read: nothing is said, never a no', async () => {
    expect((await me()).body).not.toHaveProperty('requestStatus');
    asked('rejected', 10);
    failRequests = true;
    const { status, body } = await me();
    expect(status).toBe(200);
    expect(body).toMatchObject({ membership: 'pending', approved: false });
    expect(body).not.toHaveProperty('requestStatus');
  });
});

describe('a no is never said to somebody who is still waiting', () => {
  // A Strava sign-in: the session holds the made-up address, the account the real one.
  const twoAddresses = () => Object.assign(row(), { strava_athlete_id: 9, email: 'Noa@Example.test' });
  const card = (o: Record<string, unknown>) => db.tables.academy_candidates.push({ id: 'c1', athlete_id: null, email: null, archived_at: null, accepted_at: null, ...o });

  it.each([['the account', 'noa@example.test'], ['the session', EMAIL]])('asked again by the form with the address of %s', async (_, email) => {
    twoAddresses();
    asked('rejected', 10); asked('pending', 12, { athlete_id: null, email });
    expect((await me()).body.requestStatus).toBe('pending');
  });

  it('an academy account: nothing is said, the academy answers them', async () => {
    asked('rejected', 10);
    row().is_academy = true;
    expect((await me()).body).not.toHaveProperty('requestStatus');
  });

  it.each([['the account', { athlete_id: ME }], ["the account's address", { email: 'noa@example.test' }], ["the session's address", { email: EMAIL }]])(
    'only the academy card knows they applied, by %s: nothing is said', async (_, o) => {
      twoAddresses();
      asked('rejected', 10);
      card(o);
      expect((await me()).body).not.toHaveProperty('requestStatus');
    });

  it('the academy card cannot be read: nothing is said', async () => {
    asked('rejected', 10);
    failCards = true;
    expect((await me()).body).not.toHaveProperty('requestStatus');
  });

  it("an academy card that was closed, or somebody else's, holds nothing back", async () => {
    asked('rejected', 10);
    card({ athlete_id: ME, email: EMAIL, archived_at: '2026-12-11T00:00:00Z' });
    card({ id: 'c2', athlete_id: OTHER, email: OTHER_EMAIL });
    expect((await me()).body.requestStatus).toBe('declined');
  });
});

describe('nobody learns about somebody else', () => {
  it("another person's no is not told, whatever the caller sends", async () => {
    asked('rejected', 10, { athlete_id: OTHER, email: OTHER_EMAIL });
    expect((await me(`?athleteId=${OTHER}&email=${OTHER_EMAIL}`, { 'x-user-email': OTHER_EMAIL, 'x-session-athlete': OTHER })).body).not.toHaveProperty('requestStatus');
  });

  it('an admin who views as them is not told', async () => {
    asked('rejected', 10);
    viewingAsBy = 'admin@example.test';
    expect((await me()).body).not.toHaveProperty('requestStatus');
  });

  it('a member is told nothing and costs no read', async () => {
    asked('rejected', 10);
    row().approved = true;
    const { body } = await me();
    expect(body.membership).toBe('active');
    expect(body).not.toHaveProperty('requestStatus');
    expect(db.log.filter((q) => q.table === 'signup_requests')).toEqual([]);
  });
});
