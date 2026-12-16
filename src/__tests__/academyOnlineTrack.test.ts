import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import { COACH_ID } from '@/lib/constants';
import {
  FOCUS_FRONTAL, FOCUS_ONLINE, cohortOut, effectiveTrack, nextMeetings, questionnaireMaySet, trackFromIntake,
  validCohortInput, zoomBlock,
} from '@/lib/academy/online-track';

/**
 * Owner item 14 — the online academy TRACK (flag academy_online_track, migration 420) on top of 411:
 * the questionnaire sets the track and staff override it; the Zoom link reaches only online-track trainees;
 * cohorts with a biweekly meeting at an Israel wall time (DST-safe); the trainee and their coaches / the
 * manager create, edit and delete goals, and nobody else reads them.
 */

const TRAINEE = uid(), FRONTAL = uid(), FORM_ONLINE = uid(), OTHER_TRAINEE = uid();
const COACH = uid(), OTHER_COACH = uid(), MANAGER = uid(), RUNNER = uid();
const COHORT = uid(), OLD_COHORT = uid();

// ── pure: track ──────────────────────────────────────────────────────────────────────────────────────────

describe('track from the questionnaire', () => {
  it('the academy form focus: online-only → online, combined → frontal', () => {
    expect(trackFromIntake({ focus: FOCUS_ONLINE })).toBe('online');
    expect(trackFromIntake({ focus: ` ${FOCUS_FRONTAL} ` })).toBe('frontal');
  });

  it('item 13 canAttend: false → online, true → frontal; focus wins over it', () => {
    expect(trackFromIntake({ canAttend: false })).toBe('online');
    expect(trackFromIntake({ canAttend: true })).toBe('frontal');
    expect(trackFromIntake({ canAttend: false, focus: FOCUS_FRONTAL })).toBe('frontal');
  });

  it('nothing usable → null', () => {
    for (const v of [null, undefined, 'online', [], {}, { focus: 'משהו אחר' }, { canAttend: 'no' }]) expect(trackFromIntake(v)).toBeNull();
  });

  it('effective track: stored wins (no source = staff), else the form, else frontal', () => {
    expect(effectiveTrack({ academy_track: 'frontal', academy_intake: { focus: FOCUS_ONLINE } })).toEqual({ track: 'frontal', source: 'staff' });
    expect(effectiveTrack({ academy_track: 'online', academy_track_source: 'questionnaire' })).toEqual({ track: 'online', source: 'questionnaire' });
    expect(effectiveTrack({ academy_track: null, academy_intake: { focus: FOCUS_ONLINE } })).toEqual({ track: 'online', source: 'questionnaire' });
    expect(effectiveTrack({})).toEqual({ track: 'frontal', source: 'default' });
  });

  it('a questionnaire writes over nothing or over a questionnaire, never over staff', () => {
    expect(questionnaireMaySet({ academy_track: null })).toBe(true);
    expect(questionnaireMaySet({ academy_track: 'online', academy_track_source: 'questionnaire' })).toBe(true);
    expect(questionnaireMaySet({ academy_track: 'online', academy_track_source: 'staff' })).toBe(false);
    expect(questionnaireMaySet({ academy_track: 'frontal', academy_track_source: null })).toBe(false);
  });
});

// ── pure: biweekly meetings ─────────────────────────────────────────────────────────────────────────────

describe('biweekly meetings, Asia/Jerusalem', () => {
  const at = (iso: string) => Date.parse(iso);
  const rule = (firstDate: string, time: string | null = '20:30', everyDays = 14) => ({ firstDate, time, everyDays });

  it('every 14 days from the first date, at 20:30 Israel time', () => {
    const m = nextMeetings(rule('2026-11-02'), at('2026-12-01T10:00:00Z'), 3);
    expect(m).toEqual([
      { date: '2026-12-14', time: '20:30', startsAt: '2026-12-14T18:30:00.000Z' },
      { date: '2026-12-28', time: '20:30', startsAt: '2026-12-28T18:30:00.000Z' },
      { date: '2027-01-11', time: '20:30', startsAt: '2027-01-11T18:30:00.000Z' },
    ]);
  });

  it('a first date still ahead is the first meeting', () => {
    expect(nextMeetings(rule('2027-01-05'), at('2026-12-14T10:00:00Z'), 1)[0]).toMatchObject({ date: '2027-01-05' });
  });

  it('autumn clock change (25.10.2026): 20:30 stays 20:30 — 17:30Z in summer time, 18:30Z after', () => {
    const m = nextMeetings(rule('2026-10-12'), at('2026-10-01T00:00:00Z'), 2);
    expect(m.map((x) => x.startsAt)).toEqual(['2026-10-12T17:30:00.000Z', '2026-10-26T18:30:00.000Z']);
    expect(m.map((x) => x.date)).toEqual(['2026-10-12', '2026-10-26']);
  });

  it('spring clock change (26.3.2027): 18:30Z before, 17:30Z after', () => {
    const m = nextMeetings(rule('2027-03-15'), at('2027-03-01T00:00:00Z'), 2);
    expect(m.map((x) => x.startsAt)).toEqual(['2027-03-15T18:30:00.000Z', '2027-03-29T17:30:00.000Z']);
  });

  it('a meeting ON the clock-change day keeps its wall time', () => {
    // Friday 26.3.2027 is the day Israel moves to summer time (02:00 → 03:00).
    expect(nextMeetings(rule('2027-03-12'), at('2027-03-20T00:00:00Z'), 1)[0]).toEqual({ date: '2027-03-26', time: '20:30', startsAt: '2027-03-26T17:30:00.000Z' });
    // Sunday 25.10.2026, the day it moves back.
    expect(nextMeetings(rule('2026-10-11'), at('2026-10-20T00:00:00Z'), 1)[0]).toEqual({ date: '2026-10-25', time: '20:30', startsAt: '2026-10-25T18:30:00.000Z' });
  });

  it('a meeting that started under 90 minutes ago is still listed; after that, the next one', () => {
    const start = '2026-12-14T18:30:00Z';
    expect(nextMeetings(rule('2026-11-02'), at(start) + 60 * 60_000, 1)[0].date).toBe('2026-12-14');
    expect(nextMeetings(rule('2026-11-02'), at(start) + 91 * 60_000, 1)[0].date).toBe('2026-12-28');
  });

  it('the Israel date decides "today", not UTC: 23:30 UTC on the 13th is already the 14th in Israel', () => {
    // A meeting with no time is "today" all Israel day.
    expect(nextMeetings(rule('2026-11-02', null), at('2026-12-13T23:30:00Z'), 1)[0]).toEqual({ date: '2026-12-14', time: null, startsAt: null });
    expect(nextMeetings(rule('2026-11-02', null), at('2026-12-14T22:30:00Z'), 1)[0].date).toBe('2026-12-28');
  });

  it('weekly works too; bad input → []', () => {
    expect(nextMeetings(rule('2026-12-01', '07:00', 7), at('2026-12-02T00:00:00Z'), 2).map((x) => x.date)).toEqual(['2026-12-08', '2026-12-15']);
    expect(nextMeetings(rule('2026-02-31'), Date.now())).toEqual([]);
    expect(nextMeetings({ firstDate: null, time: '20:30', everyDays: 14 }, Date.now())).toEqual([]);
    expect(nextMeetings(rule('2026-11-02', '20:30', 0), Date.now())).toEqual([]);
    expect(nextMeetings(rule('2026-11-02', '25:00'), at('2026-12-01T00:00:00Z'), 1)[0]).toMatchObject({ time: null, startsAt: null });
  });

  it('cohort input: strict, names every bad field', () => {
    expect(validCohortInput({ name: ' בוקר ', zoomLink: 'https://zoom.us/j/1', firstDate: '2026-12-15', time: '20:30', everyDays: 14 }, false))
      .toEqual({ ok: true, value: { name: 'בוקר', zoomLink: 'https://zoom.us/j/1', firstDate: '2026-12-15', time: '20:30', everyDays: 14 } });
    const bad = validCohortInput({ name: '', zoomLink: 'http://x', firstDate: '2026-02-30', time: '9:00', everyDays: 0 }, false);
    expect(bad).toEqual({ ok: false, fields: ['name', 'zoomLink', 'firstDate', 'time', 'everyDays'] });
    expect(validCohortInput({ time: null }, true)).toEqual({ ok: true, value: { time: null } });
    expect(validCohortInput({}, false)).toEqual({ ok: false, fields: ['name'] });
  });

  it('zoom block: an active cohort wins over the season; an archived one falls back', () => {
    const season = { zoomLink: 'https://zoom.us/j/season', zoomFirstDate: '2026-11-02', zoomTime: '20:30', zoomEveryDays: 14 };
    const c = cohortOut({ id: 'c', name: 'ערב', zoom_link: 'https://zoom.us/j/c', first_date: '2026-12-01', meet_time: '19:00', every_days: 14 });
    const now = Date.parse('2026-12-02T00:00:00Z');
    expect(zoomBlock(c, season, now)).toMatchObject({ source: 'cohort', cohort: { name: 'ערב' }, zoomLink: 'https://zoom.us/j/c', meetings: [{ date: '2026-12-15' }, {}, {}, {}] });
    expect(zoomBlock({ ...c, archived: true }, season, now)).toMatchObject({ source: 'season', zoomLink: 'https://zoom.us/j/season' });
    expect(zoomBlock(null, null, now)).toBeNull();
  });
});

// ── routes ───────────────────────────────────────────────────────────────────────────────────────────────

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[]; viewingAsBy?: string };
const caller: { current: Caller } = { current: { athleteId: TRAINEE, isStaff: false, isSuperUser: false, role: 'academy_user', roles: ['academy_user'] } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async (r: Request) => (r.headers.get('authorization')
    ? { denied: null, caller: { email: 'x', canApprove: false, isCoreRunner: false, ...caller.current } }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: {} }),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flags = { native_academy_online: true, academy_online_track: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (key: string) => !!(flags as Record<string, boolean>)[key] }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-13' }));

const { GET: ME } = await import('@/app/api/academy/online/me/route');
const { GET: LIST, POST: ADD } = await import('@/app/api/academy/online/goals/route');
const { PATCH: EDIT, DELETE: REMOVE } = await import('@/app/api/academy/online/goals/[id]/route');
const { PUT: SET_TRACK } = await import('@/app/api/academy/online/track/route');
const { GET: COHORTS, POST: ADD_COHORT } = await import('@/app/api/academy/online/cohorts/route');
const { PATCH: EDIT_COHORT, DELETE: ARCHIVE_COHORT } = await import('@/app/api/academy/online/cohorts/[id]/route');
const { applyQuestionnaireTrack } = await import('@/lib/academy/online-server');

const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const json = async (r: Response) => ({ status: r.status, body: r.status === 204 ? null : await r.json() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (url: string, method = 'GET', body?: unknown) => new Request(`http://x${url}`, { method, headers: H, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const me = async () => json(await ME(req('/api/academy/online/me')));
const list = async (athleteId?: string) => json(await LIST(req(`/api/academy/online/goals${athleteId ? `?athleteId=${athleteId}` : ''}`)));
const add = async (body: unknown) => json(await ADD(req('/api/academy/online/goals', 'POST', body)));
const edit = async (id: string, body: unknown) => json(await EDIT(req(`/api/academy/online/goals/${id}`, 'PATCH', body), ctx(id)));
const remove = async (id: string) => json(await REMOVE(req(`/api/academy/online/goals/${id}`, 'DELETE'), ctx(id)));
const setTrack = async (body: unknown) => json(await SET_TRACK(req('/api/academy/online/track', 'PUT', body)));
const cohorts = async (q = '') => json(await COHORTS(req(`/api/academy/online/cohorts${q}`)));
const addCohort = async (body: unknown) => json(await ADD_COHORT(req('/api/academy/online/cohorts', 'POST', body)));
const editCohort = async (id: string, body: unknown) => json(await EDIT_COHORT(req(`/api/academy/online/cohorts/${id}`, 'PATCH', body), ctx(id)));
const archiveCohort = async (id: string) => json(await ARCHIVE_COHORT(req(`/api/academy/online/cohorts/${id}`, 'DELETE'), ctx(id)));

const as = (athleteId: string, kind: 'trainee' | 'coach' | 'manager' | 'runner') => {
  caller.current = {
    trainee: { athleteId, isStaff: false, isSuperUser: false, role: 'academy_user', roles: ['academy_user'] },
    coach: { athleteId, isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_coach'] },
    manager: { athleteId, isStaff: true, isSuperUser: false, role: 'academy_manager', roles: ['academy_manager'] },
    runner: { athleteId, isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] },
  }[kind];
};

const ATHLETE_411 = ['id', 'name', 'coach_id', 'is_academy', 'academy_track', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'academy_intake'];
const ATHLETE_420 = [...ATHLETE_411, 'academy_track_source', 'academy_online_cohort_id'];
const GOALS_411 = ['id', 'athlete_id', 'set_by', 'text', 'done', 'done_at', 'created_at'];
const COHORT_COLS = ['id', 'name', 'zoom_link', 'first_date', 'meet_time', 'every_days', 'created_by', 'created_at', 'updated_at', 'archived_at'];

function makeDb(opts: { migrated420?: boolean } = {}) {
  const m = opts.migrated420 ?? true;
  db = createMemoryDb({
    schema: {
      athletes: m ? ATHLETE_420 : ATHLETE_411,
      academy_trainee_coaches: ['athlete_id', 'coach_id'],
      app_settings: ['key', 'value'],
      content_items: ['id', 'kind', 'title', 'body', 'date', 'start_time', 'link', 'audience', 'pack_id', 'created_at'],
      academy_online_goals: m ? [...GOALS_411, 'updated_at', 'updated_by'] : GOALS_411,
      ...(m ? { academy_online_cohorts: COHORT_COLS } : {}),
    },
    defaults: {
      academy_online_goals: () => ({ id: uid(), created_at: new Date().toISOString(), done_at: null }),
      ...(m ? { academy_online_cohorts: () => ({ id: uid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), archived_at: null }) } : {}),
    },
  });
  const extra = (o: Record<string, unknown>) => (m ? o : {});
  db.tables.athletes.push(
    { id: TRAINEE, name: 'נועה', coach_id: COACH_ID, is_academy: true, academy_track: 'online', academy_coach_id: COACH, ...extra({ academy_track_source: 'staff', academy_online_cohort_id: COHORT }) },
    { id: FRONTAL, name: 'עומר', coach_id: COACH_ID, is_academy: true, academy_track: 'frontal', academy_coach_id: COACH, ...extra({ academy_track_source: 'staff' }) },
    { id: FORM_ONLINE, name: 'מאיה', coach_id: COACH_ID, is_academy: true, academy_track: null, academy_coach_id: COACH, academy_intake: { focus: FOCUS_ONLINE, medicalHistory: 'פרטי' } },
    { id: OTHER_TRAINEE, name: 'יואב', coach_id: COACH_ID, is_academy: true, academy_track: 'online', academy_coach_id: OTHER_COACH },
    { id: COACH, name: 'דן', coach_id: COACH_ID, is_academy: false },
    { id: OTHER_COACH, name: 'רוני', coach_id: COACH_ID, is_academy: false },
    { id: MANAGER, name: 'מנהלת', coach_id: COACH_ID, is_academy: false },
    { id: RUNNER, name: 'רץ', coach_id: COACH_ID, is_academy: false },
  );
  db.tables.academy_trainee_coaches.push(
    { athlete_id: TRAINEE, coach_id: COACH }, { athlete_id: FRONTAL, coach_id: COACH }, { athlete_id: FORM_ONLINE, coach_id: COACH },
    { athlete_id: OTHER_TRAINEE, coach_id: OTHER_COACH },
  );
  db.tables.app_settings.push({ key: 'academy_online_season', value: JSON.stringify({ name: 'חורף', zoomLink: 'https://zoom.us/j/season', zoomFirstDate: '2026-11-02', zoomTime: '20:30' }) });
  if (m) {
    db.tables.academy_online_cohorts.push(
      { id: COHORT, name: 'קבוצת ערב', zoom_link: 'https://zoom.us/j/evening', first_date: '2026-12-08', meet_time: '19:00', every_days: 14, archived_at: null, created_at: '2026-12-01T00:00:00Z' },
      { id: OLD_COHORT, name: 'ישנה', zoom_link: null, first_date: null, meet_time: null, every_days: 14, archived_at: '2026-12-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z' },
    );
  }
}

beforeEach(() => {
  makeDb();
  flags.native_academy_online = true;
  flags.academy_online_track = true;
  as(TRAINEE, 'trainee');
});

describe('GET /me with the track layer', () => {
  it("an online trainee: their cohort's Zoom and next meetings; still the 411 contract", async () => {
    const r = await me();
    expect(r.status).toBe(200);
    expectIosContract('academy-online.me', r.body);
    expect(r.body).toMatchObject({ track: 'online', trackSource: 'staff', zoom: { source: 'cohort', cohort: { id: COHORT, name: 'קבוצת ערב' }, zoomLink: 'https://zoom.us/j/evening', time: '19:00', everyDays: 14, timezone: 'Asia/Jerusalem' } });
    expect(r.body.zoom.meetings).toHaveLength(4);
    for (const m of r.body.zoom.meetings) expect(Object.keys(m).sort()).toEqual(['date', 'startsAt', 'time']);
  });

  it('a frontal trainee never gets a Zoom link — not the season, not a cohort', async () => {
    as(FRONTAL, 'trainee');
    const r = await me();
    expect(r.body).toMatchObject({ track: 'frontal', zoom: null, season: { zoomLink: null, zoomNextDate: null, name: 'חורף' } });
    expect(JSON.stringify(r.body)).not.toContain('zoom.us');
  });

  it('no stored track: the questionnaire decides (and the intake itself never leaves the server)', async () => {
    as(FORM_ONLINE, 'trainee');
    const r = await me();
    expect(r.body).toMatchObject({ track: 'online', trackSource: 'questionnaire', zoom: { source: 'season', zoomLink: 'https://zoom.us/j/season' } });
    expect(JSON.stringify(r.body)).not.toContain('פרטי');
  });

  it('layer off: exactly the 411 answer (no zoom / trackSource; season as stored)', async () => {
    flags.academy_online_track = false;
    as(FRONTAL, 'trainee');
    const r = await me();
    expect(r.body).not.toHaveProperty('zoom');
    expect(r.body).not.toHaveProperty('trackSource');
    expect(r.body.season.zoomLink).toBe('https://zoom.us/j/season');
  });

  it('before 420: works on the 411 columns; the questionnaire still decides a null track', async () => {
    makeDb({ migrated420: false });
    as(FORM_ONLINE, 'trainee');
    expect((await me()).body).toMatchObject({ track: 'online', zoom: { source: 'season' } });
  });
});

describe('goals: the auth matrix', () => {
  it('the trainee creates (no athleteId = self), lists, edits the title, ticks and deletes their own', async () => {
    const a = await add({ title: 'שלוש ריצות בשבוע' });
    expect(a).toMatchObject({ status: 201, body: { goal: { title: 'שלוש ריצות בשבוע', done: false } } });
    expectIosContract('academy-online.goals.create', a.body);
    const id = a.body.goal.id as string;
    expect(db.tables.academy_online_goals[0]).toMatchObject({ athlete_id: TRAINEE, set_by: TRAINEE });
    expect((await list()).body.goals.map((g: { id: string }) => g.id)).toEqual([id]);
    expect((await list(TRAINEE)).status).toBe(200);
    const e = await edit(id, { title: '  ארבע ריצות ', done: true });
    expect(e).toMatchObject({ status: 200, body: { goal: { title: 'ארבע ריצות', done: true, doneAt: expect.any(String) } } });
    expectIosContract('academy-online.goals.update', e.body);
    expect(db.tables.academy_online_goals[0]).toMatchObject({ updated_by: TRAINEE, updated_at: expect.any(String) });
    expect((await remove(id)).status).toBe(204);
    expect(db.tables.academy_online_goals).toEqual([]);
  });

  it("another trainee can't read, add, edit or delete them", async () => {
    const id = (await add({ title: 'שלי' })).body.goal.id as string;
    as(OTHER_TRAINEE, 'trainee');
    expect((await list(TRAINEE)).status).toBe(403);
    expect((await add({ athleteId: TRAINEE, title: 'שלך' })).status).toBe(403);
    expect(await edit(id, { title: 'נפרץ' })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect((await edit(id, { done: true })).status).toBe(404);
    expect((await remove(id)).status).toBe(403);
    expect(db.tables.academy_online_goals).toHaveLength(1);
    expect(db.tables.academy_online_goals[0]).toMatchObject({ text: 'שלי', done: false });
    // and /me of the other trainee doesn't carry it
    expect(JSON.stringify((await me()).body)).not.toContain('שלי');
  });

  it("the trainee's coach and the manager create, edit and delete; another coach can't; a runner can't", async () => {
    as(COACH, 'coach');
    const id = (await add({ athleteId: TRAINEE, title: 'מטרה של המאמן' })).body.goal.id as string;
    expect((await edit(id, { title: 'מטרה מעודכנת' })).body.goal.title).toBe('מטרה מעודכנת');
    as(MANAGER, 'manager');
    expect((await edit(id, { done: true })).status).toBe(200);
    expect((await list(TRAINEE)).status).toBe(200);
    as(OTHER_COACH, 'coach');
    expect(await list(TRAINEE)).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
    expect((await add({ athleteId: TRAINEE, title: 'x' })).status).toBe(403);
    expect((await edit(id, { title: 'x' })).status).toBe(404);
    expect((await remove(id)).status).toBe(403);
    as(RUNNER, 'runner');
    expect((await list(TRAINEE)).status).toBe(403);
    expect((await add({ title: 'x' })).status).toBe(403);
    expect((await edit(id, { title: 'x' })).status).toBe(404);
    as(COACH, 'coach');
    expect((await remove(id)).status).toBe(204);
  });

  it('a non-academy caller writing "own" goals is 403 not_academy; validation is 400', async () => {
    as(RUNNER, 'runner');
    expect(await add({ title: 'x' })).toMatchObject({ status: 403, body: { code: 'not_academy' } });
    as(TRAINEE, 'trainee');
    expect((await add({ title: '' })).status).toBe(400);
    const id = (await add({ title: 'x' })).body.goal.id as string;
    expect((await edit(id, { title: 'א'.repeat(121) })).status).toBe(400);
    expect((await edit(id, { done: 'yes' })).status).toBe(400);
    expect((await edit(id, {})).status).toBe(400);
  });

  it('view-as never writes', async () => {
    caller.current = { ...caller.current, viewingAsBy: MANAGER };
    expect(await add({ title: 'x' })).toMatchObject({ status: 403, body: { code: 'view_as' } });
  });

  it('layer off: the trainee is back to tick-only (411)', async () => {
    as(COACH, 'coach');
    const id = (await add({ athleteId: TRAINEE, title: 'מטרה' })).body.goal.id as string;
    flags.academy_online_track = false;
    as(TRAINEE, 'trainee');
    expect((await add({ title: 'x' })).status).toBe(400); // athleteId required again
    expect((await add({ athleteId: TRAINEE, title: 'x' })).status).toBe(403);
    expect((await remove(id)).status).toBe(403);
    expect((await edit(id, { title: 'x' })).status).toBe(400);
    expect((await edit(id, { done: true })).status).toBe(200);
  });

  it('before 420: an edit still lands, without the stamps', async () => {
    makeDb({ migrated420: false });
    as(OTHER_TRAINEE, 'trainee');
    const id = (await add({ title: 'x' })).body.goal.id as string;
    expect((await edit(id, { title: 'y' })).body.goal.title).toBe('y');
  });
});

describe('PUT /track with the layer: staff override + cohort', () => {
  const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;

  it('stamps source staff and puts the trainee in a cohort; null takes them out', async () => {
    as(MANAGER, 'manager');
    expect(await setTrack({ athleteId: FORM_ONLINE, track: 'frontal' })).toEqual({ status: 200, body: { athleteId: FORM_ONLINE, track: 'frontal', trackSource: 'staff' } });
    expect(row(FORM_ONLINE)).toMatchObject({ academy_track: 'frontal', academy_track_source: 'staff' });
    expect((await setTrack({ athleteId: FRONTAL, track: 'online', cohortId: COHORT })).body).toMatchObject({ cohortId: COHORT });
    expect(row(FRONTAL)).toMatchObject({ academy_track: 'online', academy_online_cohort_id: COHORT });
    as(FRONTAL, 'trainee');
    expect((await me()).body.zoom).toMatchObject({ source: 'cohort', zoomLink: 'https://zoom.us/j/evening' });
    as(MANAGER, 'manager');
    await setTrack({ athleteId: FRONTAL, track: 'online', cohortId: null });
    expect(row(FRONTAL).academy_online_cohort_id).toBeNull();
  });

  it('unknown / archived cohort 404; bad cohortId 400; a coach is still 403 manager_required', async () => {
    as(MANAGER, 'manager');
    expect((await setTrack({ athleteId: FRONTAL, track: 'online', cohortId: uid() })).status).toBe(404);
    expect((await setTrack({ athleteId: FRONTAL, track: 'online', cohortId: OLD_COHORT })).status).toBe(404);
    expect((await setTrack({ athleteId: FRONTAL, track: 'online', cohortId: 'x' })).status).toBe(400);
    as(COACH, 'coach');
    expect(await setTrack({ athleteId: FRONTAL, track: 'online' })).toMatchObject({ status: 403, body: { code: 'manager_required' } });
  });

  it('before 420: the track still moves; a cohort is 503', async () => {
    makeDb({ migrated420: false });
    as(MANAGER, 'manager');
    expect((await setTrack({ athleteId: FRONTAL, track: 'online' })).status).toBe(200);
    expect(row(FRONTAL).academy_track).toBe('online');
    expect(await setTrack({ athleteId: FRONTAL, track: 'online', cohortId: COHORT })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});

describe('/cohorts (staff)', () => {
  it('staff list (active only by default), add, edit, archive — with the next meetings', async () => {
    as(COACH, 'coach');
    const l = await cohorts();
    expect(l.body.cohorts.map((c: { id: string }) => c.id)).toEqual([COHORT]);
    expect(l.body.cohorts[0].meetings.length).toBeGreaterThan(0);
    expect((await cohorts('?archived=1')).body.cohorts).toHaveLength(2);
    const a = await addCohort({ name: 'בוקר', zoomLink: 'https://zoom.us/j/m', firstDate: '2026-12-16', time: '07:00' });
    expect(a).toMatchObject({ status: 201, body: { cohort: { name: 'בוקר', everyDays: 14, time: '07:00', timezone: 'Asia/Jerusalem', archived: false } } });
    const id = a.body.cohort.id as string;
    expect((await editCohort(id, { time: '07:30' })).body.cohort.time).toBe('07:30');
    expect((await archiveCohort(id)).status).toBe(204);
    expect((await editCohort(id, { time: '08:00' })).status).toBe(404);
  });

  it('a link needs a first date; bad fields are named', async () => {
    as(MANAGER, 'manager');
    expect(await addCohort({ name: 'x', zoomLink: 'https://zoom.us/j/1' })).toMatchObject({ status: 400, body: { fields: ['firstDate'] } });
    expect(await editCohort(COHORT, { firstDate: null })).toMatchObject({ status: 400, body: { fields: ['firstDate'] } });
    expect(await addCohort({ name: 'x', time: '7' })).toMatchObject({ status: 400, body: { fields: ['time'] } });
  });

  it('a trainee or runner 403; layer off 404; before 420 503', async () => {
    as(TRAINEE, 'trainee');
    expect(await cohorts()).toMatchObject({ status: 403, body: { code: 'staff_required' } });
    as(RUNNER, 'runner');
    expect((await addCohort({ name: 'x' })).status).toBe(403);
    as(COACH, 'coach');
    flags.academy_online_track = false;
    expect((await cohorts()).status).toBe(404);
    flags.academy_online_track = true;
    makeDb({ migrated420: false });
    expect(await cohorts()).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});

describe('the academy questionnaire sets the track', () => {
  const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;

  it('over no track: set, source questionnaire', async () => {
    expect(await applyQuestionnaireTrack(db.client as never, FORM_ONLINE, { focus: FOCUS_ONLINE })).toBe('set');
    expect(row(FORM_ONLINE)).toMatchObject({ academy_track: 'online', academy_track_source: 'questionnaire' });
    // a second form changes it again: still the questionnaire's
    expect(await applyQuestionnaireTrack(db.client as never, FORM_ONLINE, { focus: FOCUS_FRONTAL })).toBe('set');
    expect(row(FORM_ONLINE).academy_track).toBe('frontal');
  });

  it("a staff choice stands; no answer / flag off / before 420 do nothing", async () => {
    expect(await applyQuestionnaireTrack(db.client as never, FRONTAL, { focus: FOCUS_ONLINE })).toBe('kept');
    expect(row(FRONTAL).academy_track).toBe('frontal');
    expect(await applyQuestionnaireTrack(db.client as never, FORM_ONLINE, { city: 'חיפה' })).toBe('skipped');
    flags.academy_online_track = false;
    expect(await applyQuestionnaireTrack(db.client as never, FORM_ONLINE, { focus: FOCUS_ONLINE })).toBe('skipped');
    flags.academy_online_track = true;
    makeDb({ migrated420: false });
    expect(await applyQuestionnaireTrack(db.client as never, FORM_ONLINE, { focus: FOCUS_ONLINE })).toBe('skipped');
    expect(row(FORM_ONLINE).academy_track).toBeNull();
  });
});
