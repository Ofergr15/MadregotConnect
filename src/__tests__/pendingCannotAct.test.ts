import { describe, expect, it, vi, beforeEach } from 'vitest';

// Owner rule (2026-12-02): a member whose `athletes.approved = false` does not use
// the app — no club reads, no likes, comments, kudos, posts, chat. Only what the
// waiting screen needs. Staff and super users are never pending-blocked. This runs
// the real requireSession → resolveVerifiedCaller → member gates over a mocked DB.

let athleteRows: Array<Record<string, unknown>>;

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { email: 'r@example.com' } }, error: null }) },
  }),
}));

vi.mock('@/lib/maintenance', () => ({
  readMaintenance: async () => null,
  maintenanceBlocks: () => false,
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: table === 'coaches' ? [] : athleteRows, error: null }).then(resolve),
      };
      return chain;
    },
  }),
}));

const { clearSessionCache } = await import('@/lib/auth-session');
const { requireMember, requireCallerForAthlete } = await import('@/lib/auth/self-or-staff');

let seq = 0;
function request(path: string): Request {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  return new Request(`https://madregot.app${path}`, {
    headers: { authorization: `Bearer h.${payload}.sig-${seq++}` },
  });
}

const PENDING = { id: 'p1', name: 'New', role: 'runner', group_id: 'g1', status: 'active', approved: false };
const APPROVED = { ...PENDING, id: 'm1', approved: true };
const STAFF = { ...PENDING, id: 'c1', role: 'coach' };
const SUPER = { ...PENDING, id: 's1', is_super_user: true };

/** Club content and every write a member makes — each must refuse a pending caller. */
const GATED = [
  '/api/feed',
  '/api/feed/like',
  '/api/feed/likes',
  '/api/feed/comments',
  '/api/feed/posts',
  '/api/feed/items/abc',
  '/api/activities/abc/kudos',
  '/api/run-chat',
  '/api/group-chat',
  '/api/chat',
  '/api/photos/likes',
  '/api/events/abc',
  '/api/records/weekly',
  '/api/athletes/abc/summary',
  '/api/plans',
  '/api/dashboard/weekly',
  '/api/strava',
  '/api/strava/sync-activities',
  '/api/strava/account-check',
  '/api/me/data-sources/strava',
];

/** What the waiting screen and the account's own setup need. */
const ALLOWED = [
  '/api/auth/me',
  '/api/auth/resolve-role',
  '/api/auth/claim-member',
  '/api/auth/sign-out',
  '/api/auth/device-token',
  '/api/push/subscribe',
  '/api/public/signup/status',
  '/api/athletes/update-group',
  '/api/onboarding/notify-email',
  '/api/garmin/authenticate',
  '/api/garmin/ticket-auth',
  '/api/garmin/sso-callback/app',
  '/api/garmin/sync-activities',
  '/api/strava/disconnect',
  '/api/account/delete-request',
  '/api/maintenance',
];

beforeEach(() => {
  clearSessionCache();
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://project.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
});

describe('a pending member cannot use the app', () => {
  it.each(GATED)('%s → 403 pending_approval for a pending runner', async (path) => {
    athleteRows = [PENDING];
    const denied = await requireMember(request(path));
    expect(denied?.status).toBe(403);
    expect(await denied!.json()).toMatchObject({ error: 'pending_approval', code: 'pending' });
  });

  it.each(GATED)('%s → passes for an approved member', async (path) => {
    athleteRows = [APPROVED];
    expect(await requireMember(request(path))).toBeNull();
  });

  it.each(GATED)('%s → passes for unapproved staff and super users', async (path) => {
    athleteRows = [STAFF];
    expect(await requireMember(request(path))).toBeNull();
    clearSessionCache();
    athleteRows = [SUPER];
    expect(await requireMember(request(path))).toBeNull();
  });

  it.each(ALLOWED)('%s → still reachable for a pending runner', async (path) => {
    athleteRows = [PENDING];
    expect(await requireMember(request(path))).toBeNull();
  });

  it('self-or-staff routes refuse too, even for their own id', async () => {
    athleteRows = [PENDING];
    const { denied } = await requireCallerForAthlete(request('/api/athletes/p1/prs'), 'p1');
    expect(denied?.status).toBe(403);
  });

  it('own-account sync stays open, but "sync everybody" stays staff-only', async () => {
    athleteRows = [PENDING];
    expect((await requireCallerForAthlete(request('/api/garmin/sync-activities'), 'p1')).denied).toBeNull();
    expect((await requireCallerForAthlete(request('/api/garmin/sync-activities'), null)).denied?.status).toBe(403);
    expect((await requireCallerForAthlete(request('/api/garmin/sync-activities'), 'someone-else')).denied?.status).toBe(403);
  });

  it('starting a Strava connection, and its sync, wait for approval; an approved member does both', async () => {
    athleteRows = [PENDING];
    for (const p of ['/api/strava?athleteId=p1', '/api/strava/sync-activities']) expect((await requireCallerForAthlete(request(p), 'p1')).denied?.status).toBe(403);
    clearSessionCache();
    athleteRows = [APPROVED];
    for (const p of ['/api/strava?athleteId=p1', '/api/strava/sync-activities']) expect((await requireCallerForAthlete(request(p), APPROVED.id)).denied).toBeNull();
  });
});
