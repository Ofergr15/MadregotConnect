import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';

/**
 * DELETE /api/plan-builder/weeks/:week/draft: a coach throws away the open draft of one trainee's week. The gate, the
 * lock and the version check are the real ones; only the session is faked. The week must then read as it did before
 * the draft, and nothing that went out may move.
 */

let db: ReturnType<typeof createMemoryDb>;
const sent = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string } }) => { sent.push(`watch ${o.athlete.id}`); return { status: 'success' }; } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => { sent.push('told'); return {}; }, notifyAthletes: async (l: unknown[]) => { sent.push(...l.map(() => 'told')); } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
// The club's week at the trainee's pace has its own tests: here it is the club's list as written.
vi.mock('@/lib/academy/club-week-start', () => ({ clubWeekFor: async (_db: unknown, _who: string, club: { workouts: unknown[] }) => club.workouts, ownWeekInto: async (_db: unknown, _who: string, workouts: unknown[]) => workouts }));
const session = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => (session.user ? { ok: true, user: session.user } : { ok: false, status: 401, error: 'no session' }),
}));

const weekRoute = await import('@/app/api/plan-builder/weeks/[week]/route');
const copyLast = await import('@/app/api/plan-builder/weeks/[week]/copy-last/route');
const publish = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const draftRoute = await import('@/app/api/plan-builder/weeks/[week]/draft/route');

const W = '2026-12-27';
const [TRAINEE, OTHER, COACH, COACH2, CLUB_COACH, MANAGER, RUNNER] = Array.from({ length: 7 }, () => uid());
const params = { params: Promise.resolve({ week: W }) };
const body = (name: string) => ({ workouts: [{ dayOfWeek: 1, name, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'open' }] }] });
const as = (athleteId: string, roles: string[], more: Record<string, unknown> = {}) => {
  session.user = { athleteId, role: roles[0], roles, isStaff: roles[0] !== 'runner', isSuperUser: false, email: `${athleteId}@example.test`, ...more };
};
const coach = () => as(COACH, ['academy_coach']);
const req = (path: string, method: string, q: Record<string, string>, b?: unknown) =>
  new Request(`http://x/api/plan-builder/weeks/${W}${path}?${new URLSearchParams(q)}`, { method, body: b ? JSON.stringify(b) : undefined }) as never;
const out = async (r: Response) => ({ status: r.status, body: await r.json() });

const look = async (athleteId = TRAINEE) => (await out(await weekRoute.GET(req('', 'GET', { athleteId }), params))).body;
const save = async (name: string, athleteId = TRAINEE) => {
  const r = await out(await weekRoute.PUT(req('', 'PUT', athleteId ? { athleteId } : {}, { body: body(name) }), params));
  expect(r.status).toBe(200);
  return r.body;
};
const go = async (b: Record<string, unknown> = {}) => out(await publish.POST(req('/publish', 'POST', { athleteId: TRAINEE }, { mode: 'now', ...b }), params));
const drop = async (q: Record<string, string>) => out(await draftRoute.DELETE(req('/draft', 'DELETE', q), params));
const rows = () => db.tables.weekly_plan_versions;
const states = (athlete: string | null = TRAINEE) => rows().filter((r) => (r.athlete_id ?? null) === athlete).map((r) => r.state);
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
/** Everything beside the versions: the plan the runner sees, the watch lines, the locks. */
const rest = () => copy({ plans: db.tables.weekly_plans, watch: db.tables.plan_push_status, locks: db.tables.plan_edit_locks });
const clubWeek = () => { rows().push({ id: uid(), week_start: W, athlete_id: null, plan_id: null, version: 1, state: 'published', body: body('club'), source: null, publish_at: null, published_at: '2026-12-24T10:00:00Z', created_at: '2026-12-24T10:00:00Z' }); };
const lockedBy = (editor: string, secondsAgo: number) => {
  db.tables.plan_edit_locks.push({ week_start: W, athlete_id: TRAINEE, editor_id: editor, editor_name: 'Coach B', heartbeat_at: new Date(Date.now() - secondsAgo * 1000).toISOString() });
};
/** Runs `act` once, after the route read the draft and right before its DELETE. */
function justBeforeDelete(act: () => void) {
  const from = db.client.from.bind(db.client);
  let done = false;
  db.client.from = (t: string) => {
    const q = from(t);
    if (t === 'weekly_plan_versions') {
      const del = q.delete.bind(q);
      q.delete = () => { if (!done) { done = true; act(); } return del(); };
    }
    return q;
  };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
beforeEach(() => {
  sent.length = 0;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'notification_prefs', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'role', 'extra_roles'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    },
    defaults: { weekly_plan_versions: () => ({ id: uid(), plan_id: null, publish_at: null, published_at: null }), weekly_plans: () => ({ id: uid() }) },
  });
  const a = (id: string, o: Record<string, unknown> = {}) => ({ id, coach_id: COACH_ID, name: `Person ${id.slice(-3)}`, email: null, status: 'active', garmin_auth: { t: 1 }, is_academy: false, group_id: null, academy_coach_id: null, academy_band_id: null, academy_pace_offset_sec: null, ...o });
  db.tables.athletes.push(
    a(TRAINEE, { is_academy: true, academy_coach_id: COACH, group_id: 'pack-2' }), a(OTHER, { is_academy: true, academy_coach_id: COACH2 }),
    a(COACH), a(COACH2), a(CLUB_COACH), a(MANAGER), a(RUNNER),
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: COACH, since: '2026-10-01' }, { athlete_id: OTHER, coach_id: COACH2, since: '2026-10-01' });
  coach();
});

describe('after the delete the week is as if there had been no draft', () => {
  it("with nothing of their own out: the club's week again, exactly as before", async () => {
    clubWeek();
    const before = await look();
    expect(before).toMatchObject({ fromClub: true, draft: { id: null } });
    const { draft } = await save('mine');
    expect((await look()).draft.body.workouts[0].name).toBe('mine');
    expect(await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).toEqual({ status: 200, body: { deleted: true } });
    expect(await look()).toEqual(before);
    expect(states()).toEqual([]);
  });

  it("for a trainee the club's week is not for: an empty week again", async () => {
    db.tables.athletes.find((a) => a.id === TRAINEE)!.group_id = null;
    clubWeek();
    const before = await look();
    expect(before.draft).toBeNull();
    const { draft } = await save('mine');
    expect((await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).status).toBe(200);
    expect(await look()).toEqual(before);
  });

  it('with a published week: that one, and what was sent stays as it is', async () => {
    await save('out');
    expect((await go({ push: true })).body).toMatchObject({ published: true });
    const before = await look();
    const [was, wasRest] = [copy(rows()), rest()];
    expect(was).toHaveLength(1);
    expect(wasRest.plans).toHaveLength(1);
    expect(wasRest.watch).toHaveLength(1);
    sent.length = 0;
    const { draft } = await save('second thoughts');
    expect((await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).status).toBe(200);
    expect(rows()).toEqual(was);
    expect(rest()).toEqual(wasRest);
    expect(await look()).toEqual(before);
    expect(sent).toEqual([]);
  });

  it('a new draft can be begun, and the old version does not fit it', async () => {
    const { draft } = await save('one');
    await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion });
    const next = (await save('one')).draft;
    expect(next.draftVersion).not.toBe(draft.draftVersion);
    expect((await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).body.code).toBe('draft_changed');
    expect(states()).toEqual(['draft']);
  });

  it('a draft from before drafts kept a version goes too', async () => {
    rows().push({ id: uid(), week_start: W, athlete_id: TRAINEE, plan_id: null, version: 1, state: 'draft', body: body('old'), source: null, publish_at: null, published_at: null, created_at: 'x' });
    const { draft } = await look();
    expect((await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).status).toBe(200);
    expect(states()).toEqual([]);
  });
});

describe('only this draft', () => {
  it("the club's draft and another trainee's draft stay", async () => {
    as(CLUB_COACH, ['coach']);
    const club = await save('club draft', '');
    as(COACH2, ['academy_coach']);
    await save('theirs', OTHER);
    coach();
    const { draft } = await save('mine');
    // Neither draft can be reached through this trainee.
    expect((await drop({ athleteId: TRAINEE, draftVersion: club.draft.draftVersion })).body.code).toBe('draft_changed');
    expect((await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).status).toBe(200);
    expect([states(), states(null), states(OTHER)]).toEqual([[], ['draft'], ['draft']]);
  });

  it('400 without a trainee (the club has no delete), without a version, for a week that is not one', async () => {
    as(CLUB_COACH, ['coach']);
    const { draft } = await save('club draft', '');
    expect((await drop({ draftVersion: draft.draftVersion })).status).toBe(400);
    coach();
    await save('mine');
    expect((await drop({ athleteId: TRAINEE })).status).toBe(400);
    expect((await drop({ athleteId: TRAINEE, draftVersion: '' })).status).toBe(400);
    const r = await draftRoute.DELETE(req('/draft', 'DELETE', { athleteId: TRAINEE, draftVersion: 'x' }), { params: Promise.resolve({ week: '2026-12-28' }) });
    expect(r.status).toBe(400);
    expect([states(), states(null)]).toEqual([['draft'], ['draft']]);
  });
});

describe('who', () => {
  it('their coach and the academy manager; not a club coach, another coach, the trainee, a runner or nobody', async () => {
    const { draft } = await save('mine');
    const q = { athleteId: TRAINEE, draftVersion: draft.draftVersion };
    as(CLUB_COACH, ['coach']); expect((await drop(q)).status).toBe(403);
    as(COACH2, ['academy_coach']); expect((await drop(q)).status).toBe(403);
    as(TRAINEE, ['runner']); expect((await drop(q)).status).toBe(403);
    as(RUNNER, ['runner']); expect((await drop(q)).status).toBe(403);
    session.user = null; expect((await drop(q)).status).toBe(401);
    expect(states()).toEqual(['draft']);
    as(MANAGER, ['academy_coach', 'academy_manager']); expect((await drop(q)).status).toBe(200);
    expect(states()).toEqual([]);
  });

  it('nobody while viewing as somebody, and the week does not offer it', async () => {
    const { draft } = await save('mine');
    as(COACH, ['academy_coach'], { viewingAsBy: 'owner@example.test' });
    expect(await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).toMatchObject({ status: 403, body: { code: 'view_as_read_only' } });
    expect('mayDeleteDraft' in await look()).toBe(false);
    expect(states()).toEqual(['draft']);
  });
});

describe('the switch native_coach_draft_delete', () => {
  const row = (enabled: boolean, scope_type = 'club', scope_id: string = CLUB_SCOPE_ID) =>
    db.tables.feature_enablements.push({ feature: 'native_coach_draft_delete', scope_type, scope_id, enabled, set_by: null, set_at: null });

  it('off for the club or for this coach: 409 delete_off in words, nothing deleted; on again: deleted', async () => {
    const { draft } = await save('mine');
    const q = { athleteId: TRAINEE, draftVersion: draft.draftVersion };
    row(false);
    const r = await drop(q);
    expect(r).toMatchObject({ status: 409, body: { code: 'delete_off' } });
    expect(r.body.error).toMatch(/[א-ת]/);
    db.tables.feature_enablements.length = 0; row(false, 'athlete', COACH);
    expect((await drop(q)).body.code).toBe('delete_off');
    expect(states()).toEqual(['draft']);
    db.tables.feature_enablements.length = 0; row(true);
    expect((await drop(q)).status).toBe(200);
  });

  it.each(['feature_enablements', 'athletes'])('not read (%s): 503 switch_unread, nothing deleted', async (table) => {
    const { draft } = await save('mine');
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      const q = from(t);
      if (t !== table) return q;
      const select = q.select.bind(q);
      q.select = (cols: string) => {
        if (table === 'athletes' && !cols.includes('role')) return select(cols); // the pairing's own read
        const no: Record<string, unknown> = {};
        for (const m of ['eq', 'in']) no[m] = () => no;
        const down = { data: null, error: { code: '57014', message: 'timeout' } };
        no.maybeSingle = async () => down;
        no.then = (ok: (v: unknown) => unknown) => Promise.resolve(down).then(ok);
        return no;
      };
      return q;
    };
    expect(await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).toMatchObject({ status: 503, body: { code: 'switch_unread' } });
    expect(states()).toEqual(['draft']);
  });
});

describe('refused, and nothing deleted', () => {
  it('somebody else is editing: 409 with their lock; an old lock or my own does not stop it', async () => {
    const { draft } = await save('mine');
    const q = { athleteId: TRAINEE, draftVersion: draft.draftVersion };
    lockedBy(MANAGER, 10);
    expect(await drop(q)).toMatchObject({ status: 409, body: { error: 'locked', lock: { state: 'other', editorName: 'Coach B' } } });
    expect(states()).toEqual(['draft']);
    db.tables.plan_edit_locks.length = 0; lockedBy(COACH, 10);
    expect((await drop(q)).status).toBe(200);
    const again = (await save('again')).draft;
    db.tables.plan_edit_locks.length = 0; lockedBy(MANAGER, 600);
    expect((await drop({ ...q, draftVersion: again.draftVersion })).status).toBe(200);
  });

  it('saved again since the coach looked', async () => {
    const { draft } = await save('mine');
    as(MANAGER, ['academy_coach', 'academy_manager']);
    await save('theirs');
    coach();
    const r = await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion });
    expect(r).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(r.body.error).toMatch(/לא נמחקה/);
    expect(rows()).toMatchObject([{ state: 'draft', body: { workouts: [{ name: 'theirs' }] } }]);
  });

  it.each([
    ['saved', { source: { rev: 'other' } }], ['scheduled', { state: 'scheduled' }], ['published', { state: 'published' }],
  ])('%s between the read and the delete: the delete itself checks', async (_name, change) => {
    const { draft } = await save('mine');
    justBeforeDelete(() => { Object.assign(rows()[0], change); });
    expect(await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(rows()).toHaveLength(1);
  });

  it('scheduled: 409 and it still waits for its hour', async () => {
    const { draft } = await save('mine');
    const publishAt = new Date(Date.now() + 3_600_000).toISOString();
    expect((await go({ mode: 'scheduled', publishAt })).body).toMatchObject({ scheduled: true });
    expect('mayDeleteDraft' in await look()).toBe(false);
    expect((await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).body.code).toBe('draft_changed');
    expect(rows()).toMatchObject([{ state: 'scheduled', publish_at: publishAt }]);
  });

  it('published, or already deleted: 404 no_draft, and the published week stands', async () => {
    const first = (await save('mine')).draft;
    await go();
    expect(await drop({ athleteId: TRAINEE, draftVersion: first.draftVersion })).toMatchObject({ status: 404, body: { code: 'no_draft' } });
    expect(states()).toEqual(['published']);
    const { draft } = await save('more');
    const q = { athleteId: TRAINEE, draftVersion: draft.draftVersion };
    expect((await drop(q)).status).toBe(200);
    expect((await drop(q)).body.code).toBe('no_draft');
    expect(states()).toEqual(['published']);
  });

  it('the week is being saved at this moment: 409 week_busy', async () => {
    const { draft } = await save('mine');
    // Somebody else holds the week's lease, for longer than the route waits.
    (db.client as { rpc?: unknown }).rpc = async (fn: string) => {
      if (fn === 'cron_lock_acquire') vi.setSystemTime(Date.now() + 6000);
      return { data: false, error: null };
    };
    expect(await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).toMatchObject({ status: 409, body: { code: 'week_busy' } });
    expect(states()).toEqual(['draft']);
  });

  it('two taps at once: one delete', async () => {
    const { draft } = await save('mine');
    const q = { athleteId: TRAINEE, draftVersion: draft.draftVersion };
    const both = await Promise.all([drop(q), drop(q)]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it('a failed delete is a 500, and the draft stands', async () => {
    const { draft } = await save('mine');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      const q = from(t);
      if (t === 'weekly_plan_versions') q.delete = () => { const no: Record<string, unknown> = {}; for (const m of ['eq', 'is']) no[m] = () => no; no.select = async () => ({ data: null, error: { code: '08006', message: 'down' } }); return no; };
      return q;
    };
    expect((await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion })).status).toBe(500);
    expect(states()).toEqual(['draft']);
  });
});

describe('beside a publish', () => {
  /** Runs `act` once, when the plan was written and its lease given back, right before the version is marked published. */
  function beforeTheMark(act: () => Promise<void>) {
    const from = db.client.from.bind(db.client);
    let done = false;
    db.client.from = (t: string) => {
      const q = from(t);
      if (t === 'weekly_plan_versions') {
        const update = q.update.bind(q);
        q.update = (p: Record<string, unknown>) => {
          const w = update(p);
          if (!p.published_at || done) return w;
          done = true;
          const then = w.then.bind(w);
          w.then = (ok: unknown, no: unknown) => act().then(() => then(ok, no));
          return w;
        };
      }
      return q;
    };
  }

  it.each([['without a version (the website, older apps)', false], ['with a version', true]])('a delete after the plan was written and before the mark, publish %s: the publish wins', async (_name, named) => {
    const { draft } = await save('mine');
    let gone: { status: number; body: { code?: string } } | null = null;
    beforeTheMark(async () => { gone = await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion }); });
    expect((await go({ push: true, ...(named ? { draftVersion: draft.draftVersion } : {}) })).body).toMatchObject({ published: true });
    expect([404, 409]).toContain(gone!.status);
    expect(rows()).toMatchObject([{ state: 'published', body: { workouts: [{ name: 'mine' }] } }]);
    expect(rows()[0].published_at).toBeTruthy();
    expect(db.tables.plan_push_status).toMatchObject([{ athlete_id: TRAINEE, state: 'sent' }]);
  });

  it('a delete that lands first: a publish without a version writes and sends nothing', async () => {
    await save('mine');
    const from = db.client.from.bind(db.client);
    let done = false;
    db.client.from = (t: string) => {
      const q = from(t);
      if (t === 'weekly_plan_versions') {
        const update = q.update.bind(q);
        q.update = (p: Record<string, unknown>) => { if (!done && p.state === 'published') { done = true; rows().length = 0; } return update(p); };
      }
      return q;
    };
    expect(await go({ push: true })).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(rest()).toEqual({ plans: [], watch: [], locks: [] });
    expect(sent).toEqual([]);
  });

  const planRow = (name: string, status = 'pushed') => db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: TRAINEE, week_start_date: W, parsed_workouts: body(name), status, created_at: 'x' });

  it('a publish that wrote the plan and stopped: the trainee sees it, so it is not deleted', async () => {
    const { draft } = await save('mine');
    planRow('mine');
    const q = { athleteId: TRAINEE, draftVersion: draft.draftVersion };
    expect(await drop(q)).toMatchObject({ status: 409, body: { code: 'draft_is_out' } });
    expect(states()).toEqual(['draft']);
    // Taken off the trainee's page: it is only a draft again.
    db.tables.weekly_plans[0].status = 'draft';
    expect((await drop(q)).status).toBe(200);
  });

  it('the plan holds another week, or the same one that is published: deleted', async () => {
    planRow('something else');
    const first = (await save('mine')).draft;
    expect((await drop({ athleteId: TRAINEE, draftVersion: first.draftVersion })).status).toBe(200);
    db.tables.weekly_plans.length = 0;
    await save('out');
    await go();
    const same = (await save('out')).draft;
    expect((await drop({ athleteId: TRAINEE, draftVersion: same.draftVersion })).status).toBe(200);
    expect(states()).toEqual(['published']);
  });

  it('a page that was open before the delete and saves afterwards begins a new draft; nothing goes out', async () => {
    const { draft } = await save('mine');
    await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion });
    await save('from the old page');
    expect(rows()).toMatchObject([{ state: 'draft', body: { workouts: [{ name: 'from the old page' }] } }]);
    expect([db.tables.weekly_plans, sent]).toEqual([[], []]);
  });
});

describe('what the screen and the log are told', () => {
  it("mayDeleteDraft: beside a trainee's stored draft only", async () => {
    clubWeek();
    expect('mayDeleteDraft' in await look()).toBe(false); // the club's week as a start
    expect((await save('mine')).mayDeleteDraft).toBe(true);
    expect((await look()).mayDeleteDraft).toBe(true);
    await go();
    expect('mayDeleteDraft' in await look()).toBe(false);
    as(CLUB_COACH, ['coach']);
    expect('mayDeleteDraft' in await save('club draft', '')).toBe(false);
    expect('mayDeleteDraft' in await look('')).toBe(false);
  });

  it('copy-last says it too', async () => {
    rows().push({ id: uid(), week_start: '2026-12-20', athlete_id: TRAINEE, plan_id: null, version: 1, state: 'published', body: body('last'), source: null, publish_at: null, published_at: '2026-12-18T10:00:00Z', created_at: 'x' });
    const r = await out(await copyLast.POST(req('/copy-last', 'POST', { athleteId: TRAINEE }), params));
    expect(r.body).toMatchObject({ copiedFrom: 'own', mayDeleteDraft: true });
  });

  it('one log line with who, whose and which; no name, and none when nothing was deleted', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { draft } = await save('secret session');
    await drop({ athleteId: TRAINEE, draftVersion: 'x.y' });
    expect(log).not.toHaveBeenCalled();
    await drop({ athleteId: TRAINEE, draftVersion: draft.draftVersion });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe('[plan-builder] draft deleted');
    expect(JSON.parse(log.mock.calls[0][1])).toEqual({ by: COACH, athleteId: TRAINEE, week: W, versionId: draft.id, version: 1, rev: draft.source.rev, workouts: 1 });
  });
});
