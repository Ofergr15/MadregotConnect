import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addedTabs, newlyGranted, pendingWelcome, viewForRole, welcomeRoleOf } from '@/lib/role-views';
import { academyJoinedCopy, roleGrantedCopy, storyEditorCopy } from '@/lib/notifications/copy';

/**
 * "קיבלת תפקיד חדש" — the push the roles screen sends when a role is switched on,
 * and the welcome it opens. The route half is about what only the route can get
 * wrong: a push for a role switched ON and never for one switched off, and the
 * resend refusing somebody who holds no role at all.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));

const notifyAthlete = vi.fn(async (_opts: unknown) => {});
vi.mock('@/lib/push', () => ({ notifyAthlete: (opts: unknown) => notifyAthlete(opts) }));

const applyAcademyMembership = vi.fn(async (..._a: unknown[]) => {});
vi.mock('@/lib/academy/membership-server', () => ({
  applyAcademyMembership: (...a: unknown[]) => applyAcademyMembership(...a),
}));

// Losing the academy coach role releases the coach's trainees (the pairing itself is tested
// in add-coaches-server); here only that it happens, to whom, and that the managers hear of it.
const pairs: Record<string, string[]> = {};
/** Runs right before a trainee loses the coach. */
let meanwhile = (_id: string) => {};
const removePairCoach = vi.fn(async (id: string, coach: string) => { meanwhile(id); pairs[id] = pairs[id].filter((c) => c !== coach); return { ok: true, unchanged: false, after: pairs[id] }; });
vi.mock('@/lib/academy/add-coaches-server', () => ({ removePairCoach: (id: string, c: string) => removePairCoach(id, c) }));
vi.mock('@/lib/academy/trainee-coaches', () => ({
  traineeIdsOfCoach: async (_s: unknown, coach: string) => Object.keys(pairs).filter((t) => pairs[t].includes(coach)),
}));
vi.mock('@/lib/notifications/staff', () => ({ academyManagerIds: async () => ['boss'] }));

type Row = Record<string, unknown>;
const db: { athletes: Row[]; scheduled_notifications: Row[]; app_settings: Row[] } = { athletes: [], scheduled_notifications: [], app_settings: [] };

class Query {
  private filters: Array<(r: Row) => boolean> = [];
  private single = false;
  private patch: Row | null = null;
  constructor(private table: keyof typeof db) {}
  select() { return this; }
  eq(c: string, v: unknown) { this.filters.push(r => r[c] === v); return this; }
  order() { return this; }
  limit() { return this; }
  maybeSingle() { this.single = true; return this; }
  update(p: Row) { this.patch = p; return this; }
  then<A, B>(ok?: ((v: { data: unknown; error: unknown }) => A) | null, bad?: ((e: unknown) => B) | null) {
    const rows = db[this.table].filter(r => this.filters.every(f => f(r)));
    if (this.patch) for (const r of rows) Object.assign(r, this.patch);
    const data = this.single ? rows[0] ?? null : rows;
    return Promise.resolve({ data, error: null }).then(ok, bad);
  }
}

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: (t: keyof typeof db) => new Query(t) }),
}));

const ADMIN = { email: 'boss@x', isSuperUser: true, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] };

function req(method: string, body: unknown) {
  return new Request('http://x/api/admin/roles', { method, body: JSON.stringify(body) });
}

beforeEach(() => {
  db.athletes = [
    { id: 'boss', name: 'Ofer Gros', role: 'admin', extra_roles: [], status: 'active' },
    { id: 'shahar', name: 'Shahar Levi', role: 'runner', extra_roles: [], status: 'active', is_academy: false },
    { id: 'maya', name: 'Maya Katz', role: 'runner', extra_roles: [], status: 'active', is_academy: true, is_story_editor: true },
    { id: 'dan', name: 'Dan Ron', role: 'coach', extra_roles: ['academy_coach'], status: 'active' },
  ];
  db.scheduled_notifications = [];
  notifyAthlete.mockClear();
  removePairCoach.mockClear();
  meanwhile = () => {};
  for (const k of Object.keys(pairs)) delete pairs[k];
  applyAcademyMembership.mockClear();
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: ADMIN });
});

describe('the pure half', () => {
  it('maps each role to the view it opens', () => {
    expect(viewForRole('academy_coach')).toBe('coach');
    expect(viewForRole('coach')).toBe('coach');
    expect(viewForRole('academy_manager')).toBe('manager');
    expect(viewForRole('admin')).toBe('admin');
    expect(viewForRole('runner')).toBeNull();
  });

  it('lists only roles switched on, highest first', () => {
    expect(newlyGranted(['coach'], ['coach', 'academy_coach', 'academy_manager'])).toEqual(['academy_manager', 'academy_coach']);
    expect(newlyGranted(['coach', 'admin'], ['coach'])).toEqual([]);
  });

  it('welcomes the highest role held', () => {
    expect(welcomeRoleOf(['academy_coach', 'coach'])).toBe('coach');
    expect(welcomeRoleOf([])).toBeNull();
  });

  it('welcomes from the link only for a role still held', () => {
    expect(pendingWelcome(['runner', 'academy_coach'], 'academy_coach', null)).toBe('academy_coach');
    expect(pendingWelcome(['runner'], 'academy_coach', null)).toBeNull();
  });

  it('catches a missed push on the next open, but never on the first look', () => {
    expect(pendingWelcome(['runner', 'coach'], null, ['runner'])).toBe('coach');
    expect(pendingWelcome(['runner', 'coach'], null, null)).toBeNull();
    expect(pendingWelcome(['runner', 'coach'], null, ['runner', 'coach'])).toBeNull();
  });

  it('lists the tabs a view adds, never the profile', () => {
    const runner = [{ tab: 'feed' }, { tab: 'profile' }];
    const coach = [{ tab: 'feed' }, { tab: 'athletes' }, { tab: 'profile' }, { tab: 'coach-tools' }];
    expect(addedTabs(coach, runner).map(i => i.tab)).toEqual(['athletes', 'coach-tools']);
  });

  it('names the role, the person who added them, and where the tap goes', () => {
    const he = roleGrantedCopy('he', { role: 'academy_coach', by: 'Ofer Gros' });
    expect(he.title).toBe('🎓 קיבלת תפקיד חדש: צוות האימון באקדמיה');
    expect(he.body).toContain('נוספת על ידי Ofer');
    expect(he.body).toContain('תצוגת המאמן');
    expect(roleGrantedCopy('en', { role: 'admin' }).body).not.toContain('undefined');
  });
});

describe('PUT /api/admin/roles', () => {
  it('a Strava that is on the row already is said with a new right, not without one, and is left alone', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    const put = async (body: object) => (await PUT(req('PUT', { athleteId: 'shahar', ...body }))).json();
    expect(await put({ roles: ['coach'] })).not.toHaveProperty('stravaToCheck');
    const shahar = db.athletes.find((a) => a.id === 'shahar')!;
    shahar.strava_athlete_id = 5;
    expect(await put({ roles: ['coach'] })).not.toHaveProperty('stravaToCheck');
    expect(await put({ roles: ['coach', 'academy_coach'] })).toMatchObject({ success: true, stravaToCheck: true });
    expect(await put({ roles: ['coach', 'academy_coach'], storyEditor: true })).toMatchObject({ stravaToCheck: true });
    expect(await put({ roles: [] })).not.toHaveProperty('stravaToCheck');
    expect(shahar.strava_athlete_id).toBe(5);
  });
  it('pushes the new role, opening its view', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    const res = await PUT(req('PUT', { athleteId: 'shahar', roles: ['academy_coach'] }));
    const body = await res.json();
    expect(body.notified).toBe('academy_coach');
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    const opts = notifyAthlete.mock.calls[0][0] as { athleteId: string; url: string; kind: string };
    expect(opts).toMatchObject({ athleteId: 'shahar', url: '/dashboard?welcome=academy_coach', kind: 'role_granted' });
  });

  it('sends nothing when a role is only taken away', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    const res = await PUT(req('PUT', { athleteId: 'dan', roles: ['coach'] }));
    expect((await res.json()).notified).toBeNull();
    expect(notifyAthlete).not.toHaveBeenCalled();
  });
});

describe('the "רץ אקדמיה" switch', () => {
  it('lists who is in the academy', async () => {
    const { GET } = await import('@/app/api/admin/roles/route');
    const body = await (await GET(req('GET', undefined) as never)).json();
    const byId = Object.fromEntries(body.people.map((p: { id: string; academy: boolean }) => [p.id, p.academy]));
    expect(byId).toMatchObject({ shahar: false, maya: true });
  });

  it('writes is_academy, stamps the join, and says "נכנסת לאקדמיה"', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    const body = await (await PUT(req('PUT', { athleteId: 'shahar', roles: [], academy: true }))).json();
    expect(body).toMatchObject({ academy: true, academyNotified: true, notified: null });
    expect(db.athletes.find(a => a.id === 'shahar')!.is_academy).toBe(true);
    expect(applyAcademyMembership).toHaveBeenCalledWith(expect.anything(), 'shahar', true);
    expect(notifyAthlete.mock.calls[0][0]).toMatchObject({ url: '/dashboard/academy', kind: 'academy_joined' });
  });

  it('taking somebody out ends the pairing and sends nothing', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    const body = await (await PUT(req('PUT', { athleteId: 'maya', roles: [], academy: false }))).json();
    expect(body.academyNotified).toBe(false);
    expect(db.athletes.find(a => a.id === 'maya')!.is_academy).toBe(false);
    expect(applyAcademyMembership).toHaveBeenCalledWith(expect.anything(), 'maya', false, { stopOnFailure: true });
    expect(notifyAthlete).not.toHaveBeenCalled();
  });

  it('leaves the flag alone when the save does not mention it', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    await PUT(req('PUT', { athleteId: 'maya', roles: ['coach'] }));
    expect(db.athletes.find(a => a.id === 'maya')!.is_academy).toBe(true);
    expect(applyAcademyMembership).not.toHaveBeenCalled();
  });

  it('has copy in both languages', () => {
    expect(academyJoinedCopy('he', { by: 'Ofer Gros' }).title).toBe('🎓 נכנסת לאקדמיה');
    expect(academyJoinedCopy('he', { by: 'Ofer Gros' }).body).toContain('נוספת על ידי Ofer');
    expect(academyJoinedCopy('en', {}).body).not.toContain('undefined');
  });
});

describe('the "אינסטגרם" switch', () => {
  it('lists who has it', async () => {
    const { GET } = await import('@/app/api/admin/roles/route');
    const body = await (await GET(req('GET', undefined) as never)).json();
    expect(body.storyMigrated).toBe(true);
    const byId = Object.fromEntries(body.people.map((p: { id: string; storyEditor: boolean }) => [p.id, p.storyEditor]));
    expect(byId).toMatchObject({ shahar: false, maya: true });
  });

  it('writes is_story_editor and says "נוספת לשיתוף אימוני הקבוצה", opening the quality session', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    const body = await (await PUT(req('PUT', { athleteId: 'shahar', roles: [], storyEditor: true }))).json();
    expect(body).toMatchObject({ storyEditor: true, storyNotified: true, notified: null, academyNotified: false });
    expect(db.athletes.find(a => a.id === 'shahar')!.is_story_editor).toBe(true);
    expect(notifyAthlete.mock.calls[0][0]).toMatchObject({ url: '/dashboard/quality-session', kind: 'story_editor' });
  });

  it('turning it off sends nothing, and a save that does not mention it leaves it', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    await PUT(req('PUT', { athleteId: 'maya', roles: ['coach'] }));
    expect(db.athletes.find(a => a.id === 'maya')!.is_story_editor).toBe(true);
    notifyAthlete.mockClear();
    const body = await (await PUT(req('PUT', { athleteId: 'maya', roles: ['coach'], storyEditor: false }))).json();
    expect(body.storyNotified).toBe(false);
    expect(db.athletes.find(a => a.id === 'maya')!.is_story_editor).toBe(false);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });

  it('has copy in both languages', () => {
    expect(storyEditorCopy('he', { by: 'Ofer Gros' }).title).toBe('📸 נוספת לשיתוף אימוני הקבוצה');
    expect(storyEditorCopy('he', { by: 'Ofer Gros' }).body).toContain('נוספת על ידי Ofer');
    expect(storyEditorCopy('en', { by: 'Ofer Gros' }).body).toContain('Ofer added you');
    expect(storyEditorCopy('en', {}).body).not.toContain('undefined');
  });
});

describe('POST /api/admin/roles (send again)', () => {
  it('sends the highest role held', async () => {
    const { POST } = await import('@/app/api/admin/roles/route');
    const res = await POST(req('POST', { athleteId: 'dan', action: 'notify' }));
    expect(res.status).toBe(200);
    expect((notifyAthlete.mock.calls[0][0] as { url: string }).url).toBe('/dashboard?welcome=coach');
  });

  it('refuses somebody with no role', async () => {
    const { POST } = await import('@/app/api/admin/roles/route');
    const res = await POST(req('POST', { athleteId: 'shahar', action: 'notify' }));
    expect(res.status).toBe(400);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });

  it('is admin-only', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { ...ADMIN, isSuperUser: false, role: 'coach', roles: ['coach'] } });
    const { POST } = await import('@/app/api/admin/roles/route');
    const res = await POST(req('POST', { athleteId: 'dan', action: 'notify' }));
    expect(res.status).toBe(403);
  });
});

describe('taking the academy coach role away', () => {
  it('unpairs every trainee of theirs, keeps a co-coach, and tells the managers how many need one', async () => {
    pairs.t1 = ['dan'];
    pairs.t2 = ['dan', 'noa'];
    const { PUT } = await import('@/app/api/admin/roles/route');
    const body = await (await PUT(req('PUT', { athleteId: 'dan', roles: ['coach'] }))).json();
    expect(body).toMatchObject({ traineesReleased: 2, traineesOrphaned: 1 });
    expect(pairs).toEqual({ t1: [], t2: ['noa'] });
    const push = notifyAthlete.mock.calls.map(([o]) => o as { athleteId: string; kind: string; copy: (l: string) => { body: string } })
      .find((o) => o.kind === 'academy_coach_role_removed')!;
    expect(push.athleteId).toBe('boss');
    expect(push.copy('en').body).toBe('2 trainees were unassigned. One has no coach now.');
  });

  it('a coach added in the same moment stays, and the trainee is not counted as one without a coach', async () => {
    pairs.t1 = ['dan'];
    meanwhile = (id) => { pairs[id] = [...pairs[id], 'noa']; };
    const { PUT } = await import('@/app/api/admin/roles/route');
    const body = await (await PUT(req('PUT', { athleteId: 'dan', roles: ['coach'] }))).json();
    expect(pairs).toEqual({ t1: ['noa'] });
    expect(body).toMatchObject({ traineesReleased: 1, traineesOrphaned: 0 });
  });

  it('leaves the trainees alone while they still hold a role that coaches', async () => {
    pairs.t1 = ['dan'];
    const { PUT } = await import('@/app/api/admin/roles/route');
    const body = await (await PUT(req('PUT', { athleteId: 'dan', roles: ['coach', 'academy_manager'] }))).json();
    expect(body.traineesReleased).toBe(0);
    expect(removePairCoach).not.toHaveBeenCalled();
  });

  it('sends nothing when they had nobody', async () => {
    const { PUT } = await import('@/app/api/admin/roles/route');
    await PUT(req('PUT', { athleteId: 'dan', roles: ['coach'] }));
    expect(notifyAthlete.mock.calls.some(([o]) => (o as { kind: string }).kind === 'academy_coach_role_removed')).toBe(false);
  });
});
