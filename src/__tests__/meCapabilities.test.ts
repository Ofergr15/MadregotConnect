import { beforeEach, describe, expect, it, vi } from 'vitest';

/** GET /api/me/capabilities — least privilege, read-only, view-as never carries the admin's rights. */

const h = vi.hoisted(() => ({
  auth: null as null | { ok: true; user: Record<string, unknown> } | { ok: false; status: number },
  settings: {} as Record<string, string>,
  writes: 0,
  failRead: false,
  outbound: vi.fn(),
  packsOn: true,
}));

vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => h.auth ?? { ok: false, status: 401 },
}));
vi.mock('@/lib/coach/packs-overview', () => ({ coachPacksOn: async () => h.packsOn }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.outbound, sendPushLocalized: h.outbound, resolveAudience: h.outbound }));
vi.mock('@/lib/email', () => { throw new Error('email must not load'); });
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let key = '';
      const c: any = {};
      c.select = () => c;
      c.eq = (_: string, v: string) => { key = v; return c; };
      c.maybeSingle = async () => {
        if (h.failRead) throw new Error('settings read failed');
        return { data: key in h.settings ? { value: h.settings[key] } : null, error: null };
      };
      for (const m of ['insert', 'update', 'upsert', 'delete']) c[m] = () => { h.writes++; return c; };
      return c;
    },
  }),
}));

const { GET } = await import('@/app/api/me/capabilities/route');
const get = async () => GET(new Request('http://x/api/me/capabilities'));
const base = { email: 'x@example.test', athleteEmail: null, name: 'X', groupId: null, athleteStatus: 'active',
  isStaff: false, isSuperUser: false, canApprove: false, isCoreRunner: false, roles: [] as string[] };
const as = (over: Record<string, unknown>) => { h.auth = { ok: true, user: { ...base, ...over } }; };

const NONE = { viewingAs: false, events: { manage: false }, messages: 'none',
  clubUpdates: { read: false, write: false, admin: false }, people: { read: false, admin: false }, approve: false, viewAs: false, storyEditor: false, superUser: false, packs: { move: 'none' }, inquiries: 'none' };

beforeEach(async () => {
  h.auth = null; h.settings = {}; h.writes = 0; h.failRead = false; h.outbound.mockClear();
});

describe('GET /api/me/capabilities', () => {
  it('no session → 401', async () => {
    expect((await get()).status).toBe(401);
  });
  it('a runner with no grants gets nothing', async () => {
    as({ athleteId: 'r1', role: 'runner' });
    expect(await (await get()).json()).toEqual(NONE);
  });
  it('a missing / unknown role is treated as nothing, not as staff', async () => {
    as({ athleteId: 'r2', role: '' });
    expect(await (await get()).json()).toEqual(NONE);
    as({ athleteId: 'r3', role: 'mystery' });
    expect(await (await get()).json()).toEqual(NONE);
  });
  it('a coach: events + people read; NOT approve, people admin, view-as or messages without canApprove', async () => {
    as({ athleteId: 'c1', role: 'coach', isStaff: true });
    expect(await (await get()).json()).toEqual({ ...NONE, events: { manage: true }, people: { read: true, admin: false }, storyEditor: true, packs: { move: 'all' } });
  });
  it('packs is one object (R40-01): only an academy manager is told `view`, and only while the packs view is on', async () => {
    const manager = { athleteId: 'm1', role: 'academy_coach', roles: ['academy_coach', 'academy_manager'], isStaff: true };
    as(manager);
    expect((await (await get()).json()).packs).toEqual({ move: 'academy', view: 'numbers' });
    as({ ...manager, role: 'runner', roles: ['runner', 'academy_manager'] });
    expect((await (await get()).json()).packs).toEqual({ move: 'academy', view: 'numbers' });
    for (const other of [
      { role: 'academy_coach', roles: ['academy_coach'], isStaff: true },
      { role: 'coach', roles: ['coach', 'academy_manager'], isStaff: true },
      { role: 'admin', roles: ['admin', 'academy_manager'], isStaff: true },
      { role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true, isSuperUser: true },
      { role: 'runner', roles: ['runner'] },
    ]) {
      as({ athleteId: 'x', ...other });
      expect((await (await get()).json()).packs).not.toHaveProperty('view');
    }
    // An admin looking at the app as a manager sees the manager's entry: it is reading only.
    as({ ...manager, viewingAsBy: 'admin@example.test' });
    expect((await (await get()).json()).packs).toEqual({ move: 'none', view: 'numbers' });
    h.packsOn = false;
    as(manager);
    expect((await (await get()).json()).packs).toEqual({ move: 'academy' });
    h.packsOn = true;
  });
  it('an approver publishes messages and approves; that alone is not staff', async () => {
    as({ athleteId: 'a1', role: 'runner', canApprove: true });
    const j = await (await get()).json();
    expect(j).toMatchObject({ messages: 'publish', approve: true, events: { manage: false }, people: { read: false, admin: false } });
  });
  it('a messages grant: level 2 → draft, level 3 → publish (grant only, as publishGate reads it)', async () => {
    for (const [lvl, want] of [[2, 'draft'], [3, 'publish'], [1, 'none']] as const) {
      vi.resetModules(); // readGrants caches for 60 s per module instance
      const fresh = await import('@/app/api/me/capabilities/route');
      h.settings.access_grants = JSON.stringify({ g1: { content: { messages: lvl } } });
      as({ athleteId: 'g1', role: 'runner' });
      const j = await (await fresh.GET(new Request('http://x/api/me/capabilities'))).json();
      expect(j.messages).toBe(want);
      expect(j.events.manage).toBe(false);
    }
  });
  it('an admin: everything', async () => {
    as({ athleteId: 'ad', role: 'admin', isStaff: true, canApprove: true });
    expect(await (await get()).json()).toEqual({ viewingAs: false, events: { manage: true }, messages: 'publish',
      clubUpdates: { read: true, write: true, admin: true }, people: { read: true, admin: true }, approve: true, viewAs: true, storyEditor: true, superUser: false, packs: { move: 'all' }, inquiries: 'none' }); // not even an admin, without a personal row
  });
  it('packs.move: an academy manager moves academy people only, an academy coach nobody, nobody while viewing as', async () => {
    const move = async (over: Record<string, unknown>) => { as(over); return (await (await get()).json()).packs.move; };
    expect(await move({ athleteId: 'm1', role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true })).toBe('academy');
    expect(await move({ athleteId: 'm2', role: 'academy_coach', roles: ['academy_coach', 'academy_manager'], isStaff: true })).toBe('academy');
    expect(await move({ athleteId: 'm3', role: 'coach', roles: ['coach', 'academy_manager'], isStaff: true })).toBe('all');
    expect(await move({ athleteId: 'c2', role: 'academy_coach', roles: ['academy_coach'], isStaff: true })).toBe('none');
    expect(await move({ athleteId: 'm1', role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true, viewingAsBy: 'admin@example.test' })).toBe('none');
  });
  it('view-as: the admin viewing a runner gets the runner answer and no write at all', async () => {
    as({ athleteId: 'r1', role: 'runner', viewingAsBy: 'admin@example.test' });
    expect(await (await get()).json()).toEqual({ ...NONE, viewingAs: true });
    as({ athleteId: 'ad2', role: 'admin', isStaff: true, viewingAsBy: 'admin@example.test' });
    const j = await (await get()).json();
    expect(j).toMatchObject({ viewingAs: true, events: { manage: false }, messages: 'none', approve: false, viewAs: false,
      people: { read: true, admin: false }, clubUpdates: { write: false, admin: false } });
  });
  it('club updates: enabled + named writer may write; others only read', async () => {
    h.settings.club_updates = JSON.stringify({ enabled: true, writerIds: ['w1'] });
    as({ athleteId: 'w1', role: 'runner' });
    expect((await (await get()).json()).clubUpdates).toEqual({ read: true, write: true, admin: false });
    as({ athleteId: 'w2', role: 'runner' });
    expect((await (await get()).json()).clubUpdates).toEqual({ read: true, write: false, admin: false });
  });
  it('storyEditor mirrors publishGate("circle"): legacy (super/staff/approver) or circle grant 3; level 2 is a draft, not the editor', async () => {
    as({ athleteId: 'a1', role: 'runner', canApprove: true });
    expect((await (await get()).json()).storyEditor).toBe(true);
    for (const [lvl, want] of [[3, true], [2, false], [1, false]] as const) {
      vi.resetModules();
      const fresh = await import('@/app/api/me/capabilities/route');
      h.settings.access_grants = JSON.stringify({ g1: { content: { circle: lvl } } });
      as({ athleteId: 'g1', role: 'runner' });
      expect((await (await fresh.GET(new Request('http://x/api/me/capabilities'))).json()).storyEditor).toBe(want);
    }
  });
  it('superUser: true only for the super user, false under view-as', async () => {
    as({ isSuperUser: true, role: 'runner' });
    const j = await (await get()).json();
    expect(j.superUser).toBe(true);
    expect(j.storyEditor).toBe(true);
    as({ isSuperUser: true, role: 'runner', viewingAsBy: 'owner@example.test' });
    const v = await (await get()).json();
    expect(v.superUser).toBe(false);
    expect(v.storyEditor).toBe(false);
  });
  it('never writes and never sends', async () => {
    for (const u of [{ role: 'admin', isStaff: true, canApprove: true }, { role: 'runner' }]) { as({ athleteId: 'z', ...u }); await get(); }
    expect(h.writes).toBe(0);
    expect(h.outbound).not.toHaveBeenCalled();
  });
  it('a super-user whose role is runner gets NO events.manage, because the events routes check isStaff alone', async () => {
    as({ isSuperUser: true, isStaff: false, role: 'runner', roles: ['runner'] });
    const j = await (await get()).json();
    expect(j.events.manage).toBe(false);
    expect(j.people).toEqual({ read: true, admin: true });
  });
  it('view-as a person holding EVERY write (approver, messages grant 3, club-updates writer, staff): all write flags false', async () => {
    vi.resetModules();
    const fresh = await import('@/app/api/me/capabilities/route');
    h.settings.access_grants = JSON.stringify({ w1: { content: { messages: 3 } } });
    h.settings.club_updates = JSON.stringify({ enabled: true, writerIds: ['w1'] });
    as({ athleteId: 'w1', role: 'coach', isStaff: true, canApprove: true, viewingAsBy: 'admin@example.test' });
    const j = await (await fresh.GET(new Request('http://x/api/me/capabilities'))).json();
    expect(j).toMatchObject({
      viewingAs: true, events: { manage: false }, messages: 'none', approve: false, viewAs: false,
      people: { admin: false }, clubUpdates: { read: true, write: false, admin: false },
    });
    expect(h.writes).toBe(0);
  });
  it('every answer is Cache-Control: private, no-store (401, 403 pending, 200, 500)', async () => {
    const cc = (r: Response) => r.headers.get('cache-control');
    h.auth = null;
    const r401 = await get();
    expect(r401.status).toBe(401);
    expect(cc(r401)).toBe('private, no-store');
    h.auth = { ok: false, status: 403, error: 'pending' } as never;
    const r403 = await get();
    expect(r403.status).toBe(403);
    expect(cc(r403)).toBe('private, no-store');
    as({ athleteId: 'r1', role: 'runner' });
    const r200 = await get();
    expect(r200.status).toBe(200);
    expect(cc(r200)).toBe('private, no-store');
    vi.resetModules(); // readGrants caches for 60 s per module instance
    const fresh = await import('@/app/api/me/capabilities/route');
    h.failRead = true;
    const r500 = await fresh.GET(new Request('http://x/api/me/capabilities'));
    expect(r500.status).toBe(500);
    expect(cc(r500)).toBe('private, no-store');
  });
});
