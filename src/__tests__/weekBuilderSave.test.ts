import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';

/**
 * POST /api/plan-builder/weeks/:week/begin: "בניית שבוע" saves the week as one trainee's draft. The gate, the lock and the
 * switch are the real ones; only the session is faked. It writes one draft or nothing, never over a week that is there.
 */

let db: ReturnType<typeof createMemoryDb>;
const sent = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => { sent.push('watch'); return { status: 'success' }; } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => { sent.push('told'); return {}; }, notifyAthletes: async () => { sent.push('told'); } }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => { sent.push('library'); } }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
const session = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => (session.user ? { ok: true, user: session.user } : { ok: false, status: 401, error: 'no session' }),
}));

const { POST } = await import('@/app/api/plan-builder/weeks/[week]/begin/route');
const { PUT } = await import('@/app/api/plan-builder/weeks/[week]/route');

const W = '2026-12-27';
const [TRAINEE, OTHER, COACH, COACH2, CLUB_COACH, MANAGER, RUNNER] = Array.from({ length: 7 }, () => uid());
const workout = (name: string, dayOfWeek = 1) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] });
const body = (name: string) => ({ workouts: [workout(name)] });
const as = (athleteId: string, role: string, more: Record<string, unknown> = {}) => {
  session.user = { athleteId, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false, email: `${athleteId}@example.test`, ...more };
};
const call = async (b: unknown, athleteId: string | null = TRAINEE, week = W) => {
  const q = athleteId ? `?athleteId=${athleteId}` : '';
  const r = await POST(new Request(`http://x/api/plan-builder/weeks/${week}/begin${q}`, { method: 'POST', body: JSON.stringify(b) }) as never, { params: Promise.resolve({ week }) });
  return { status: r.status, body: await r.json() };
};
const begin = (name: string, draftVersion?: string, athleteId = TRAINEE) => call({ body: body(name), ...(draftVersion ? { draftVersion } : {}) }, athleteId);
const rows = () => db.tables.weekly_plan_versions;
const flag = (enabled: boolean, scope_type = 'club', scope_id: string = CLUB_SCOPE_ID) => {
  db.tables.feature_enablements.push({ feature: 'native_week_builder_save', scope_type, scope_id, enabled, set_by: null, set_at: null });
};
const version = (state: string, name = 'theirs', more: Record<string, unknown> = {}) => {
  rows().push({ id: uid(), week_start: W, athlete_id: TRAINEE, plan_id: null, version: rows().length + 1, state, body: body(name), source: null, publish_at: null, published_at: null, created_at: '2026-12-24T10:00:00Z', ...more });
};
const plan = (more: Record<string, unknown>) => db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: W, parsed_workouts: body('row'), status: 'pushed', created_at: '2026-12-24T10:00:00Z', ...more });
const kept = () => JSON.stringify([rows(), db.tables.weekly_plans]);

beforeEach(() => {
  sent.length = 0;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'role', 'extra_roles'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    },
    unique: { weekly_plan_versions: [['week_start', 'athlete_id', 'version']] },
    defaults: { weekly_plan_versions: () => ({ id: uid(), plan_id: null, publish_at: null, published_at: null }) },
  });
  const a = (id: string, o: Record<string, unknown> = {}) => ({ id, coach_id: COACH_ID, name: `Person ${id.slice(-3)}`, email: null, status: 'active', is_academy: false, group_id: null, academy_coach_id: null, ...o });
  db.tables.athletes.push(
    a(TRAINEE, { is_academy: true, academy_coach_id: COACH }), a(OTHER, { is_academy: true, academy_coach_id: COACH2 }),
    a(COACH), a(COACH2), a(CLUB_COACH), a(MANAGER), a(RUNNER),
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: COACH, since: '2026-10-01' }, { athlete_id: OTHER, coach_id: COACH2, since: '2026-10-01' });
  as(COACH, 'academy_coach');
  flag(true);
});

describe('saves a draft', () => {
  it('one draft of that trainee, by that coach; nothing is published, sent or told', async () => {
    const r = await begin('mine');
    expect(r.status).toBe(200);
    expect(r.body.draft.draftVersion).toMatch(/\./);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ week_start: W, athlete_id: TRAINEE, state: 'draft', version: 1, created_by: COACH, plan_id: null, body: body('mine') });
    expect(db.tables.weekly_plans).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('the same week twice (the first answer was lost) is one draft', async () => {
    const first = await begin('mine');
    const again = await begin('mine');
    expect(again).toEqual(first);
    expect(rows()).toHaveLength(1);
  });

  it('changed and saved again over its own save', async () => {
    const first = await begin('mine');
    const next = await begin('changed', first.body.draft.draftVersion);
    expect(next.status).toBe(200);
    expect(next.body.draft.id).toBe(first.body.draft.id);
    expect(next.body.draft.draftVersion).not.toBe(first.body.draft.draftVersion);
    expect(rows().map((v) => v.body)).toEqual([body('changed')]);
  });

  it("a race the trainee wrote by hand, and the club's own week, do not stop it", async () => {
    plan({ parsed_workouts: { ...body('race'), manual: true }, original_input: '[manual]' });
    rows().push({ id: uid(), week_start: W, athlete_id: null, plan_id: null, version: 1, state: 'published', body: body('club'), source: null, created_at: '2026-12-24T10:00:00Z' });
    const before = db.tables.weekly_plans.length;
    const r = await begin('mine');
    expect(r.status).toBe(200);
    expect(db.tables.weekly_plans).toHaveLength(before);
  });
});

describe('never over a week that is there', () => {
  it.each(['draft', 'scheduled', 'published', 'unpublished'])('%s: 422 week_there in words, and nothing moved', async (state) => {
    version(state);
    const before = kept();
    const r = await begin('mine');
    expect(r).toMatchObject({ status: 422, body: { code: 'week_there' } });
    expect(r.body.error).toMatch(/[א-ת]/);
    expect(kept()).toBe(before);
  });

  it('a plan row with no version: the same', async () => {
    plan({});
    const before = kept();
    expect((await begin('mine')).body.code).toBe('week_there');
    expect(kept()).toBe(before);
  });

  it('its own save, changed since on the page of the trainee, or timed: 422 draft_changed', async () => {
    const first = await begin('mine');
    const url = new Request(`http://x/api/plan-builder/weeks/${W}?athleteId=${TRAINEE}`, { method: 'PUT', body: JSON.stringify({ body: body('page') }) });
    expect((await PUT(url as never, { params: Promise.resolve({ week: W }) })).status).toBe(200);
    const before = kept();
    expect(await begin('changed', first.body.draft.draftVersion)).toMatchObject({ status: 422, body: { code: 'draft_changed' } });
    expect(kept()).toBe(before);
    const now = await begin('page');
    rows()[0].state = 'scheduled';
    expect((await begin('changed', now.body.draft.draftVersion)).body.code).toBe('draft_changed');
    expect(rows()[0].body).toEqual(body('page'));
  });

  it("somebody's first save lands between the look and the write", async () => {
    const from = db.client.from.bind(db.client);
    let done = false;
    db.client.from = (t: string) => {
      const q = from(t);
      if (t !== 'weekly_plan_versions') return q;
      const insert = q.insert.bind(q);
      q.insert = (v: never) => { if (!done) { done = true; version('draft'); } return insert(v); };
      return q;
    };
    expect((await begin('mine')).body.code).toBe('week_there');
    expect(rows().map((v) => v.body)).toEqual([body('theirs')]);
  });
});

describe('who may, and when', () => {
  const nothing = () => expect(rows()).toEqual([]);

  it('the academy manager may; another coach, a club coach and a runner may not', async () => {
    for (const [id, role] of [[COACH2, 'academy_coach'], [CLUB_COACH, 'coach'], [RUNNER, 'runner']]) {
      as(id, role);
      expect((await begin('mine')).status, role).toBe(403);
    }
    session.user = null;
    expect((await begin('mine')).status).toBe(401);
    nothing();
    as(MANAGER, 'manager', { isSuperUser: true });
    expect((await begin('mine')).status).toBe(200);
  });

  it('not for a club runner, and not with no trainee named', async () => {
    as(MANAGER, 'manager', { isSuperUser: true });
    expect(await begin('mine', undefined, RUNNER)).toMatchObject({ status: 403, body: { code: 'not_academy' } });
    expect((await call({ body: body('mine') }, null)).status).toBe(400);
    nothing();
  });

  it('the switch off, as it is with no row, or off for this coach: 409 save_off', async () => {
    db.tables.feature_enablements.length = 0;
    expect(await begin('mine')).toMatchObject({ status: 409, body: { code: 'save_off' } });
    flag(true); flag(false, 'athlete', COACH);
    expect((await begin('mine')).body.code).toBe('save_off');
    nothing();
  });

  it('somebody else is editing: 409 with their lock', async () => {
    db.tables.plan_edit_locks.push({ week_start: W, athlete_id: TRAINEE, editor_id: MANAGER, editor_name: 'Coach B', heartbeat_at: new Date().toISOString() });
    expect(await begin('mine')).toMatchObject({ status: 409, body: { error: 'locked', lock: { editorName: 'Coach B' } } });
    nothing();
  });

  it('a body that is no week, or a day that is no Sunday: 400', async () => {
    const no: unknown[] = [null, {}, { body: { workouts: [] } }, { body: { workouts: [workout(' ')] } }, { body: { workouts: [workout('x', 7)] } }, { body: { workouts: [{ ...workout('x'), steps: [] }] } }, { body: { workouts: Array(22).fill(workout('x')) } }];
    for (const b of no) expect((await call(b)).status, JSON.stringify(b)?.slice(0, 60)).toBe(400);
    expect((await call({ body: body('mine') }, TRAINEE, '2026-12-28')).status).toBe(400);
    nothing();
  });

  it('a write that fails is an error, not a save', async () => {
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      const q = from(t);
      if (t === 'weekly_plan_versions') q.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) });
      return q;
    };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await begin('mine')).status).toBe(500);
    nothing();
  });
});
