import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { ACADEMY_ONLINE_FEATURE, ACADEMY_ONLINE_SEASON_KEY } from '@/lib/academy/online';

/**
 * The online academy's shared gates and reads (src/lib/academy/online-server.ts), called directly:
 * onlineGate / onlineStaffGate / mayManageGoals decide who gets through, readGoals / readGoal / onlineHome
 * read and shape. academyOnline.test.ts covers the same code through the routes; this file pins the
 * branches the routes don't reach (503 from the pair lookup, superusers, non-schema errors rethrown).
 */

const TODAY = '2026-12-13';
const TRAINEE = uid(), COACH = uid(), OTHER = uid();

type Caller = {
  athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[]; viewingAsBy?: string;
  email: string; canApprove: boolean; isCoreRunner: boolean;
};
const mk = (over: Partial<Caller>): Caller => ({
  athleteId: TRAINEE, isStaff: false, isSuperUser: false, role: 'academy_user', roles: ['academy_user'],
  email: 'x', canApprove: false, isCoreRunner: false, ...over,
});
const session: { denied: Response | null; caller: Caller } = { denied: null, caller: mk({}) };
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => session }));

let db: ReturnType<typeof createMemoryDb>;
let byForm = false;
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => k === 'academy_track_from_form' && byForm }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flag = { on: true, only: '', asked: [] as Array<[string, string]> };
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (key: string, athleteId: string) => { flag.asked.push([key, athleteId]); return flag.on || key === flag.only; },
}));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => TODAY }));

const {
  GOAL_COLS, err, mayManageGoals, onlineGate, onlineHome, onlineStaffGate, readGoal, readGoals, tracksFor,
} = await import('@/lib/academy/online-server');

const ATHLETE_COLS = ['id', 'name', 'coach_id', 'is_academy', 'academy_track', 'academy_intake', 'is_youth', 'role', 'extra_roles', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec'];
const GOALS = ['id', 'athlete_id', 'set_by', 'text', 'done', 'done_at', 'created_at'];
function makeDb(over: Record<string, string[] | undefined> = {}) {
  const schema: Record<string, string[]> = {
    athletes: ATHLETE_COLS,
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_online_goals: GOALS,
    app_settings: ['key', 'value'],
    content_items: ['id', 'kind', 'title', 'body', 'date', 'start_time', 'link', 'audience', 'event_id', 'created_at'],
  };
  for (const [k, v] of Object.entries(over)) { if (v) schema[k] = v; else delete schema[k]; }
  db = createMemoryDb({ schema });
  return db;
}

const req = () => new Request('http://x/api/academy/online/me', { headers: { authorization: 'Bearer t' } });
const body = async (r: Response) => ({ status: r.status, body: await r.json() });

beforeEach(() => {
  session.denied = null;
  session.caller = mk({});
  flag.on = true;
  flag.asked = [];
  makeDb();
});

describe('err', () => {
  it('a JSON error with the code, and the code as the message by default', async () => {
    expect(await body(err(403, 'staff_required'))).toEqual({ status: 403, body: { error: 'staff_required', code: 'staff_required' } });
    expect(await body(err(404, 'not_found', 'Not found'))).toEqual({ status: 404, body: { error: 'Not found', code: 'not_found' } });
  });
});

describe('onlineGate', () => {
  it('passes the verified caller and a db through when the flag is on for them', async () => {
    const g = await onlineGate(req());
    expect(g.denied).toBeNull();
    if (g.denied) throw new Error('unreachable');
    expect(g.caller.athleteId).toBe(TRAINEE);
    expect(g.db).toBe(db.client);
    expect(flag.asked).toEqual([[ACADEMY_ONLINE_FEATURE, TRAINEE]]);
  });

  it('hands back the session denial untouched', async () => {
    const denied = new Response('no', { status: 401 });
    session.denied = denied;
    const g = await onlineGate(req());
    expect(g.denied).toBe(denied);
    expect(flag.asked).toEqual([]);
  });

  it('404 when the flag is off', async () => {
    flag.on = false;
    const g = await onlineGate(req());
    expect(await body(g.denied!)).toEqual({ status: 404, body: { error: 'Not found', code: 'not_found' } });
  });

  it('404 for a staff account with no athlete row, without asking the flag', async () => {
    session.caller = mk({ athleteId: null, isStaff: true });
    const g = await onlineGate(req());
    expect(g.denied!.status).toBe(404);
    expect(flag.asked).toEqual([]);
  });
});

describe('onlineStaffGate', () => {
  it('refuses writes while viewing-as', async () => {
    session.caller = mk({ isSuperUser: true, viewingAsBy: 'admin' });
    const g = await onlineStaffGate(req(), 'staff');
    expect(await body(g.denied!)).toMatchObject({ status: 403, body: { code: 'view_as' } });
  });

  it('a trainee is staff_required', async () => {
    const g = await onlineStaffGate(req(), 'staff');
    expect(await body(g.denied!)).toMatchObject({ status: 403, body: { code: 'staff_required' } });
  });

  it('a coach passes the staff gate but not the manager one', async () => {
    session.caller = mk({ athleteId: COACH, isStaff: true, role: 'academy_coach', roles: ['academy_coach'] });
    expect((await onlineStaffGate(req(), 'staff')).denied).toBeNull();
    const g = await onlineStaffGate(req(), 'manager');
    expect(await body(g.denied!)).toMatchObject({ status: 403, body: { code: 'manager_required' } });
  });

  it('the academy manager role and a superuser pass the manager gate', async () => {
    session.caller = mk({ athleteId: COACH, role: 'academy_manager', roles: ['academy_manager'] });
    expect((await onlineStaffGate(req(), 'manager')).denied).toBeNull();
    session.caller = mk({ athleteId: COACH, isSuperUser: true });
    expect((await onlineStaffGate(req(), 'manager')).denied).toBeNull();
  });

  it('the flag gate runs first', async () => {
    flag.on = false;
    session.caller = mk({ isSuperUser: true });
    expect((await onlineStaffGate(req(), 'staff')).denied!.status).toBe(404);
  });
});

describe('mayManageGoals', () => {
  const coach = () => mk({ athleteId: COACH, isStaff: true, role: 'academy_coach', roles: ['academy_coach'] });
  const seed = (over: Record<string, unknown> = {}) =>
    db.tables.athletes.push({ id: TRAINEE, name: 'T', coach_id: COACH_ID, is_academy: true, academy_coach_id: COACH, ...over });

  it("the trainee's own coach may", async () => {
    seed();
    expect(await mayManageGoals(coach(), TRAINEE)).toEqual({ ok: true });
  });

  it('a second coach through the link table may too', async () => {
    seed({ academy_coach_id: OTHER });
    db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: COACH, since: '2026-01-01' });
    expect(await mayManageGoals(coach(), TRAINEE)).toEqual({ ok: true });
  });

  it("another coach's trainee is 403 not_your_trainee", async () => {
    seed({ academy_coach_id: OTHER });
    const r = await mayManageGoals(coach(), TRAINEE);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(await body(r.res)).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
  });

  it('a superuser may manage anyone in the academy', async () => {
    seed({ academy_coach_id: OTHER });
    expect(await mayManageGoals(mk({ athleteId: COACH, isSuperUser: true }), TRAINEE)).toEqual({ ok: true });
  });

  it('a non-staff caller is refused before any lookup', async () => {
    const r = await mayManageGoals(mk({}), TRAINEE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await body(r.res)).toMatchObject({ status: 403, body: { code: 'staff_required' } });
    expect(db.log).toEqual([]);
  });

  it('404 for an athlete that is not there', async () => {
    const r = await mayManageGoals(coach(), uid());
    if (r.ok) throw new Error('expected a refusal');
    expect(await body(r.res)).toMatchObject({ status: 404, body: { code: 'not_found' } });
  });

  it('503 when the pair cannot be read (pre-077 schema)', async () => {
    makeDb({ athletes: ['id', 'name', 'coach_id'] });
    const r = await mayManageGoals(coach(), TRAINEE);
    if (r.ok) throw new Error('expected a refusal');
    expect(await body(r.res)).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });

  it('400 not_academy for their own coach once the trainee left the academy', async () => {
    seed({ is_academy: false });
    const r = await mayManageGoals(coach(), TRAINEE);
    if (r.ok) throw new Error('expected a refusal');
    expect(await body(r.res)).toMatchObject({ status: 400, body: { code: 'not_academy' } });
  });
});

describe('readGoals / readGoal', () => {
  it('oldest first, shaped for the app, this athlete only', async () => {
    db.tables.academy_online_goals.push(
      { id: 'g2', athlete_id: TRAINEE, text: 'שני', done: true, done_at: '2026-12-10T00:00:00Z', created_at: '2026-12-02' },
      { id: 'g1', athlete_id: TRAINEE, text: 'ראשון', done: null, done_at: null, created_at: '2026-12-01' },
      { id: 'gx', athlete_id: OTHER, text: 'זר', done: false, done_at: null, created_at: '2026-11-01' },
    );
    expect(await readGoals(db.client, TRAINEE)).toEqual([
      { id: 'g1', title: 'ראשון', done: false, doneAt: null },
      { id: 'g2', title: 'שני', done: true, doneAt: '2026-12-10T00:00:00Z' },
    ]);
    expect(db.log[0].columns).toBe(GOAL_COLS);
  });

  it('null before the goals table exists', async () => {
    makeDb({ academy_online_goals: undefined });
    expect(await readGoals(db.client, TRAINEE)).toBeNull();
    expect(await readGoal(db.client, 'g1')).toBe('unavailable');
  });

  it('any other error is thrown', async () => {
    makeDb({ academy_online_goals: ['id', 'athlete_id'] });
    await expect(readGoals(db.client, TRAINEE)).rejects.toMatchObject({ code: '42703' });
    await expect(readGoal(db.client, 'g1')).rejects.toMatchObject({ code: '42703' });
  });

  it('readGoal: the raw row, or null when missing', async () => {
    db.tables.academy_online_goals.push({ id: 'g1', athlete_id: TRAINEE, text: 'x', done: false, done_at: null, created_at: '2026-12-01' });
    expect(await readGoal(db.client, 'g1')).toMatchObject({ id: 'g1', athlete_id: TRAINEE, text: 'x' });
    expect(await readGoal(db.client, 'nope')).toBeNull();
  });
});

describe('onlineHome', () => {
  const seedMe = (over: Record<string, unknown> = {}) =>
    db.tables.athletes.push({ id: TRAINEE, name: 'T', coach_id: COACH_ID, is_academy: true, academy_track: 'online', academy_coach_id: COACH, ...over });

  it('the whole home: track, coach, season, content, events and goals', async () => {
    seedMe();
    db.tables.athletes.push({ id: COACH, name: 'המאמנת', coach_id: COACH_ID });
    db.tables.app_settings.push({ key: ACADEMY_ONLINE_SEASON_KEY, value: JSON.stringify({ name: 'חורף', zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-11-02', zoomTime: '20:30' }) });
    db.tables.content_items.push(
      { id: 'c1', kind: 'content', title: 'תזונה', audience: 'academy', created_at: '2026-12-08T10:00:00Z' },
      { id: 'e1', kind: 'event', title: 'מרוץ', audience: 'club', date: '2026-12-20', start_time: '07:00:00', event_id: 'ev1', created_at: '2026-12-01' },
      { id: 'p1', kind: 'content', title: 'לדבוקה', audience: 'pack', created_at: '2026-12-09' },
    );
    db.tables.academy_online_goals.push({ id: 'g1', athlete_id: TRAINEE, text: 'שלוש ריצות', done: false, done_at: null, created_at: '2026-12-01' });
    const r = await body(await onlineHome(db.client, TRAINEE));
    expect(r).toEqual({
      status: 200,
      body: {
        track: 'online',
        coach: { name: 'המאמנת' },
        season: { name: 'חורף', zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-11-02', zoomTime: '20:30', zoomEveryDays: 14, zoomNextDate: '2026-12-14' },
        content: [{ id: 'c1', title: 'תזונה', body: null, link: null, date: '2026-12-08' }],
        events: [{ id: 'e1', title: 'מרוץ', date: '2026-12-20', startTime: '07:00', location: null }],
        goals: [{ id: 'g1', title: 'שלוש ריצות', done: false, doneAt: null }],
      },
    });
  });

  it('a club event that was deleted from the calendar is not shown; its row stays, and the academy\'s own events are untouched', async () => {
    seedMe();
    const on = { date: '2026-12-20', created_at: '2026-12-01' };
    db.tables.content_items.push(
      { id: 'gone', kind: 'event', title: 'נמחק', audience: 'club', event_id: null, ...on },
      { id: 'gone-zoom', kind: 'zoom', title: 'זום שנמחק', audience: 'club', event_id: null, ...on },
      { id: 'kept', kind: 'event', title: 'מרוץ', audience: 'club', event_id: 'ev1', ...on },
      { id: 'academy', kind: 'event', title: 'מפגש', audience: 'academy', event_id: null, ...on },
      { id: 'text', kind: 'content', title: 'תזונה', audience: 'club', event_id: null, created_at: '2026-12-02' },
    );
    const r = await body(await onlineHome(db.client, TRAINEE)) as { body: { events: { id: string }[]; content: { id: string }[] } };
    expect(r.body.events.map((e) => e.id).sort()).toEqual(['academy', 'kept']);
    expect(r.body.content.map((c) => c.id)).toEqual(['text']);
    expect(db.tables.content_items).toHaveLength(5);
  });

  it('a white paper is not a line here too: it has its own page and switch', async () => {
    makeDb({ content_items: ['id', 'kind', 'title', 'body', 'date', 'start_time', 'link', 'audience', 'event_id', 'created_at', 'category'] });
    seedMe();
    db.tables.content_items.push(
      { id: 'paper', kind: 'content', title: 'סיכום', audience: 'academy', category: 'white_paper', created_at: '2026-12-08' },
      { id: 'text', kind: 'content', title: 'תזונה', audience: 'academy', category: null, created_at: '2026-12-07' },
    );
    const r = await body(await onlineHome(db.client, TRAINEE)) as { body: { content: { id: string }[] } };
    expect(r.body.content.map((c) => c.id)).toEqual(['text']);
  });

  it('403 not_academy for someone outside the academy, or not in this club', async () => {
    seedMe({ is_academy: false });
    expect(await body(await onlineHome(db.client, TRAINEE))).toMatchObject({ status: 403, body: { code: 'not_academy' } });
    makeDb();
    seedMe({ coach_id: uid() });
    expect((await onlineHome(db.client, TRAINEE)).status).toBe(403);
  });

  it('before 411 (no track column) everyone is frontal', async () => {
    makeDb({ athletes: ATHLETE_COLS.filter(c => c !== 'academy_track') });
    db.tables.athletes.push({ id: TRAINEE, name: 'T', coach_id: COACH_ID, is_academy: true });
    const r = await body(await onlineHome(db.client, TRAINEE));
    expect(r.status).toBe(200);
    expect(r.body.track).toBe('frontal');
    expect(db.log.filter(l => l.table === 'athletes').length).toBeGreaterThanOrEqual(2);
  });

  it('no coach, no season, no content table, no goals table: an empty but valid home', async () => {
    makeDb({ content_items: undefined, academy_online_goals: undefined });
    seedMe({ academy_coach_id: null, academy_track: null });
    const r = await body(await onlineHome(db.client, TRAINEE));
    expect(r).toEqual({ status: 200, body: { track: 'frontal', coach: null, season: null, content: [], events: [], goals: [] } });
  });

  it('a coach row without a name is no coach', async () => {
    seedMe();
    db.tables.athletes.push({ id: COACH, name: null, coach_id: COACH_ID });
    expect((await body(await onlineHome(db.client, TRAINEE))).body.coach).toBeNull();
  });

  it('a content error that is not a missing table is thrown', async () => {
    makeDb({ content_items: ['id'] });
    seedMe();
    await expect(onlineHome(db.client, TRAINEE)).rejects.toMatchObject({ code: '42703' });
  });

  it('an athletes error that is not a missing column is thrown', async () => {
    const broken = {
      from: () => ({
        select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: 'XX000', message: 'boom' } }) }) }) }),
      }),
    };
    await expect(onlineHome(broken as never, TRAINEE)).rejects.toMatchObject({ code: 'XX000' });
  });

  it('the pre-411 fallback read failing is thrown', async () => {
    let n = 0;
    const broken = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => (n++ === 0
                ? { data: null, error: { code: '42703', message: 'column athletes.academy_track does not exist' } }
                : { data: null, error: { code: 'XX001', message: 'down' } }),
            }),
          }),
        }),
      }),
    };
    await expect(onlineHome(broken as never, TRAINEE)).rejects.toMatchObject({ code: 'XX001' });
  });
});

describe('tracksFor', () => {
  const [A, B, C, D] = [uid(), uid(), uid(), uid()];
  const ask = async (manager: boolean) => { const m = await tracksFor(db.client as never, { athleteId: COACH, manager }, [A, B, C]); return m && Object.fromEntries(m); };
  beforeEach(() => {
    makeDb(); flag.on = false; flag.only = '';
    const row = (id: string, academy_track: string | null, over = {}) => db.tables.athletes.push({ id, name: 'n', coach_id: COACH_ID, is_academy: true, academy_track, is_youth: false, role: 'runner', extra_roles: [], ...over });
    row(A, 'online'); row(B, null); row(C, 'online', { is_youth: true }); row(D, 'online');
  });
  afterEach(() => { flag.on = true; flag.only = ''; });
  it('says nothing while the switches are off', async () => { expect(await ask(false)).toBeNull(); });
  it('native_academy_track_marks: only of the people asked about; a coach is not told that nobody chose; under 21 has none', async () => {
    flag.only = 'native_academy_track_marks';
    expect(await ask(false)).toEqual({ [A]: 'online' });
    expect(await ask(true)).toEqual({ [A]: 'online', [B]: null, [C]: 'u21' });
  });
});

describe('onlineHome by the one rule (academy_track_from_form)', () => {
  const ONLINE = { focus: 'רק תכנית אימון און ליין ומעקב' }, MEET = { focus: 'שילוב עם מפגשים פיזיים' };
  const track = async (over: object) => {
    makeDb();
    db.tables.athletes.push({ id: TRAINEE, name: 'n', coach_id: COACH_ID, is_academy: true, academy_track: null, academy_intake: null, is_youth: false, role: 'runner', extra_roles: [], ...over });
    return (await (await onlineHome(db.client as never, TRAINEE)).json()).track;
  };
  afterEach(() => { byForm = false; });
  it('off: only what the staff chose', async () => {
    expect(await track({ academy_intake: ONLINE })).toBe('frontal');
    expect(await track({ academy_track: 'online' })).toBe('online');
  });
  it('on: the staff, then the form; not known and under 21 are as before', async () => {
    byForm = true;
    expect(await track({ academy_intake: ONLINE })).toBe('online');
    expect(await track({ academy_intake: MEET })).toBe('frontal');
    expect(await track({ academy_track: 'frontal', academy_intake: ONLINE })).toBe('frontal');
    expect(await track({})).toBe('frontal');
    expect(await track({ academy_intake: ONLINE, is_youth: true })).toBe('frontal');
  });
});
