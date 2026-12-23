import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ROLE-AUDIT S10 — GET /api/admin/people: the account support detail is the admin's.
 *
 * The list stays staff-wide (the coach space, the People wall, pack moves and the native
 * management screens read it), so a coach keeps names, packs, watch, last run, last seen,
 * setup, the push on/off signal and `role`. How and when a member last opened the app, when a
 * push last reached them, and an `admin` grant in `extraRoles` go only to the primary admin,
 * an extra-role admin and the super user. A runner is still refused. The real handler runs
 * against a fake Supabase client; synthetic data only.
 */

const recent = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const ATHLETES = [
  { id: 'a-1', name: 'דנה', role: 'runner', group_id: 'g-1', status: 'active', approved: true, garmin_auth: true, strava_auth: false, last_seen_at: recent(1), created_at: recent(100), onboarding_completed_at: recent(90), extra_roles: [] },
  { id: 'a-2', name: 'נוי', role: 'coach', group_id: null, status: 'active', approved: true, garmin_auth: false, strava_auth: true, last_seen_at: recent(2), created_at: recent(200), onboarding_completed_at: recent(190), extra_roles: ['academy_coach', 'admin'] },
];
const TABLES: Record<string, unknown[]> = {
  athletes: ATHLETES,
  groups: [{ id: 'g-1', name: 'Group A' }],
  athlete_activities: [{ athlete_id: 'a-1', start_time: recent(3) }],
  push_subscriptions: [{ athlete_id: 'a-1', created_at: recent(50), last_success_at: recent(1) }],
  scheduled_notifications: [],
  client_events: [{ athlete_id: 'a-1', message: 'browser', created_at: recent(1) }, { athlete_id: 'a-2', message: 'app', created_at: recent(2) }],
};

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or', 'in', 'gte', 'gt', 'order', 'range', 'limit']) q[m] = () => q;
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: TABLES[table] ?? [], error: null }).then(res);
      return q;
    },
  }),
}));

type Caller = { email: string; athleteId: string; isStaff: boolean; isSuperUser: boolean; role: string; roles?: readonly string[] };
let caller: Caller;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireStaffCaller: async () => ({
    denied: caller.isStaff || caller.isSuperUser ? null : new Response(JSON.stringify({ error: 'Staff access required' }), { status: 403 }),
    caller,
  }),
}));

const { GET } = await import('@/app/api/admin/people/route');

const as = (c: Partial<Caller> & { role: string }) => {
  caller = { email: 'me@madregot.test', athleteId: 'me', isStaff: true, isSuperUser: false, ...c };
};
type P = {
  id: string; name: string; role: string; groupName: string | null; source: string | null; lastRunDay: string | null; lastSeenAt: string | null;
  setupDone: boolean; pushDevices: number; lastPushAt: string | null; openedAs?: string | null; openedAt?: string | null; extraRoles?: string[];
};
const read = async () => {
  const res = await GET(new Request('https://madregot.app/api/admin/people'));
  return { status: res.status, body: (await res.json()) as { people?: P[] } };
};

beforeEach(() => as({ role: 'coach' }));

describe('S10: staff who are not admins get the list without the support detail', () => {
  for (const role of ['coach', 'academy_coach', 'academy_manager']) {
    it(`${role}: 200, what the coach screens draw is kept`, async () => {
      as({ role });
      const { status, body } = await read();
      expect(status).toBe(200);
      const [dana, noy] = body.people ?? [];
      expect([dana.id, dana.name, dana.role, dana.groupName, dana.source, dana.setupDone, dana.pushDevices]).toEqual(['a-1', 'דנה', 'runner', 'Group A', 'garmin', true, 1]);
      expect(dana.lastRunDay).not.toBeNull();
      expect(dana.lastSeenAt).toBe(ATHLETES[0].last_seen_at);
      expect(noy.role).toBe('coach');
      // The support detail is gone, and the admin grant with it.
      for (const p of [dana, noy]) {
        expect(p.openedAs).toBeNull();
        expect(p.openedAt).toBeNull();
        expect(p.lastPushAt).toBeNull();
      }
      expect(noy.extraRoles).toEqual(['academy_coach']);
    });
  }
  it('a runner is still refused outright', async () => {
    as({ role: 'runner', isStaff: false });
    expect((await read()).status).toBe(403);
  });
});

describe('S10: admins keep the whole card', () => {
  for (const [who, c] of [
    ['the primary admin', { role: 'admin' }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'] }],
    ['the super user', { role: 'runner', isStaff: false, isSuperUser: true }],
  ] as const) {
    it(who, async () => {
      as(c);
      const { status, body } = await read();
      expect(status).toBe(200);
      const [dana, noy] = body.people ?? [];
      expect([dana.openedAs, noy.openedAs]).toEqual(['browser', 'app']);
      expect(dana.openedAt).toBe((TABLES.client_events[0] as { created_at: string }).created_at);
      expect(dana.lastPushAt).toBe((TABLES.push_subscriptions[0] as { last_success_at: string }).last_success_at);
      expect(noy.extraRoles).toEqual(['academy_coach', 'admin']);
    });
  }
});
