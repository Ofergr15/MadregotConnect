// Pain in the staff answers follows staffMaySeePain (lib/feedback/pain) in every route that
// carries it. The real routes and gates on an in-memory DB; synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';
import { PAIN_HIDDEN_NOTICE, feedbackWithoutPain, rosterFor } from '@/lib/feedback/pain-view';

const CLUB = 'club-runner'; const MINE = 'my-trainee'; const OTHER = 'other-trainee';
const PACK = 'pack-1';
// A Wednesday noon: the reports of the last hours belong to this plan week. On a real Sunday they fell into the week before.
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-12-23T12:00:00+02:00'));
const now = Date.now();
const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();

const SCHEMA = {
  athletes: ['id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'coach_id', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'email'],
  academy_workout_feedback: ['id', 'athlete_id', 'workout_date', 'activity_id', 'author_id', 'execution', 'effort', 'action', 'lap_comments', 'note', 'rendered', 'metric', 'sent_at'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'is_lead', 'created_at', 'assigned_at'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at', 'created_at', 'coach_last_read_at', 'athlete_last_read_at'],
  workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'start_time', 'laps', 'perceived_rpe', 'perceived_feel', 'source'],
  pain_reports: ['id', 'athlete_id', 'area', 'created_at', 'status', 'side', 'severity', 'since', 'effect', 'note', 'activity_id', 'mark_injured', 'seen_at', 'seen_by', 'resolved_at', 'updated_at', 'withdrawn_at'],
  pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status'],
  pack_week_summaries: ['pack_id', 'week_start', 'msg_by_day', 'items', 'attendance'],
};
let db = createMemoryDb({ schema: SCHEMA });
/** When set, the read of who is an academy trainee fails. */
let scopeFails = false;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    ...db.client,
    from: (t: string) => {
      const q = (db.client as unknown as { from: (t: string) => { select: (c: string) => unknown } }).from(t);
      if (!scopeFails || t !== 'athletes') return q;
      return new Proxy(q, { get: (o, k) => (k === 'select' ? (c: string) => {
        if (c === 'id, is_academy') return { in: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) };
        return o.select(c);
      } : Reflect.get(o, k)) });
    },
  }),
}));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: () => {} }));
let user: Record<string, unknown>;
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ weeks: ['a', 'b'], byAthlete: new Map() }) }));
vi.mock('@/lib/features/server', () => ({ featureResolution: async () => ({ enabled: false, source: 'default' }) }));
vi.mock('@/lib/features/manage-server', () => ({ athleteToggleFacts: async () => null, toggleCaller: () => ({}) }));

const row = (id: string, pain: { repeat: boolean } | null, over = {}) => ({
  id, name: id, avatarUrl: null, squad: null, pack: null, sub: null, groupId: null, academy: id !== CLUB, isNew: false, joined: null, availability: 'active',
  availabilitySetBy: null, lists: [], populations: [], planKm: 0, toDateTarget: 0, weekTarget: 0, kmWeek: 0, strip: [], missedRun: 0, lastRun: null, offBand: null, slowBand: null,
  pain: pain ? { date: '2026-12-20', detail: 'כאב בברך', where: 'ברך', rpe: 5, repeat: pain.repeat } : null, weekExec: { done: 0, of: 0, pct: null }, accuracy: [],
  plannedToday: false, ranToday: false, todayName: null, attention: pain ? (pain.repeat ? 5 : 4) : 0, ...over,
});
const roster = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/coach/roster-server', () => ({
  readLists: async () => null,
  computeRoster: async (_d: unknown, o: { onlyAthleteId?: string }) => {
    const r = roster.value as { runners: Array<{ id: string }> };
    return o.onlyAthleteId ? { ...r, runners: r.runners.filter((x) => x.id === o.onlyAthleteId) } : r;
  },
}));

const staff = (roles: string[], athleteId = 'me') => ({ email: 'me@x', isSuperUser: false, canApprove: false, isStaff: true, athleteId, role: roles[0], roles, isCoreRunner: false });
/** Who may see the pain of whom: the table of lib/feedback/pain. */
const WHO: Array<[string, Record<string, unknown>, string[]]> = [
  ['admin', staff(['admin']), [CLUB, MINE, OTHER]],
  ['super user', { ...staff(['runner']), isSuperUser: true }, [CLUB, MINE, OTHER]],
  ['club coach', staff(['coach'], 'cc'), [CLUB]],
  ['academy manager', staff(['runner', 'academy_manager'], 'am'), [MINE, OTHER]],
  ['academy coach', staff(['academy_coach'], 'ac'), [MINE]],
];
const ALL = [CLUB, MINE, OTHER];

beforeEach(() => {
  scopeFails = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA });
  const person = (id: string, over = {}) => ({ id, name: `שם ${id}`, avatar_url: null, group_id: PACK, is_academy: false, created_at: ago(9999), status: 'active', approved: true, role: 'runner', coach_id: COACH_ID, academy_coach_id: null, email: `${id}@x`, ...over });
  db.tables.athletes.push(person(CLUB), person(MINE, { is_academy: true, academy_coach_id: 'ac' }), person(OTHER, { is_academy: true, academy_coach_id: 'zz' }));
  db.tables.academy_trainee_coaches.push({ athlete_id: MINE, coach_id: 'ac' }, { athlete_id: OTHER, coach_id: 'zz' });
  db.tables.groups.push({ id: PACK, name: 'Group 1' });
  for (const [i, id] of ALL.entries()) {
    db.tables.workout_feedback.push({ id: `f-${id}`, athlete_id: id, garmin_activity_id: 100 + i, difficulty: 5, feel: 2, pain: true, pain_detail: `כאב של ${id}`, wants_feedback: false, comment: `סוד ${id}`, coach_reply: `תשובה ${id}`, coach_reply_at: ago(5), coach_reply_by: null, created_at: ago(10) });
    db.tables.workout_feedback_messages.push({ id: `m-${id}`, feedback_id: `f-${id}`, sender_athlete_id: 'zz', body: `הודעה ${id}`, created_at: ago(4) });
    db.tables.athlete_activities.push({ id: `r-${id}`, athlete_id: id, garmin_activity_id: 100 + i, activity_name: 'run', activity_type: 'running', distance: 5000, duration: 1500, start_time: ago(11) });
    db.tables.pain_reports.push({ id: `p-${id}`, athlete_id: id, area: 'knee', created_at: ago(1), status: 'open' });
  }
  roster.value = { meta: { today: '2026-12-23', activityWeek: '2026-12-21' }, squads: [], runners: ALL.map((id) => row(id, { repeat: false })) };
});

const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: 'Bearer t' } });
const p = (id: string) => ({ params: Promise.resolve({ id }) });
const read = async (r: Response) => ({ status: r.status, json: await r.clone().json(), text: await r.text() });
const list = async () => read(await (await import('@/app/api/workout-feedback/route')).GET(req('/api/workout-feedback?list=1')));
const one = async (id: string) => read(await (await import('@/app/api/workout-feedback/route')).GET(req(`/api/workout-feedback?athleteId=${id}&activityId=${100 + ALL.indexOf(id)}`)));
const rosterGet = async () => read(await (await import('@/app/api/coach/roster/route')).GET(req('/api/coach/roster')));
const card = async (id: string) => read(await (await import('@/app/api/coach/athlete/[id]/route')).GET(req(`/api/coach/athlete/${id}`), p(id)));
const pulse = async () => read(await (await import('@/app/api/coach/pulse/route')).GET(req('/api/coach/pulse')));
const club = async () => read(await (await import('@/app/api/club/summary/route')).GET(req('/api/club/summary')));
const pack = async () => read(await (await import('@/app/api/packs/[id]/week-summary/route')).GET(req(`/api/packs/${PACK}/week-summary?week=2026-12-13`), p(PACK)));

describe.each(WHO)('%s', (_n, who, sees) => {
  beforeEach(() => { user = who; });
  const hidden = ALL.filter((id) => !sees.includes(id));

  it('coach/roster', async () => {
    const { json, text } = await rosterGet();
    expect(json.runners).toHaveLength(3);
    for (const r of json.runners) {
      if (sees.includes(r.id)) expect(r).toMatchObject({ pain: { where: 'ברך' }, attention: 4 });
      else expect(r).toMatchObject({ pain: null, painHidden: true, attention: 0 });
    }
    expect(text.split('כאב בברך').length - 1).toBe(sees.length);
  });

  it('coach/athlete: the post-run feedback and the roster row', async () => {
    for (const id of ALL) {
      const { status, json, text } = await card(id);
      expect(status).toBe(200);
      if (sees.includes(id)) {
        expect(json.staff.feedback).toMatchObject({ pain: true, detail: `כאב של ${id}` });
        expect(json.runner.pain).not.toBeNull();
      } else {
        // Old app builds say "no pain" over an answer with no pain and no text: there is always a text.
        expect(json.staff.feedback).toMatchObject({ pain: false, detail: PAIN_HIDDEN_NOTICE, where: null, repeat: false, painHidden: true });
        expect(json.runner).toMatchObject({ pain: null, painHidden: true });
        expect(json.staff).not.toHaveProperty('painReports'); // an empty list reads as "no reports"
        expect(json.staff).toMatchObject({ painReportsHidden: true });
        expect(text).not.toMatch(/כאב של|סוד|ברך/);
      }
    }
  });

  it('coach/athlete: without a pain the card says the same thing, also with no feedback at all', async () => {
    for (const f of db.tables.workout_feedback) f.pain = false;
    for (const id of hidden) {
      const { feedback } = (await card(id)).json.staff;
      expect(feedback).toMatchObject({ pain: false, painHidden: true });
      expect(feedback.detail).toBe(`סוד ${id}\n${PAIN_HIDDEN_NOTICE}`);
    }
    db.tables.workout_feedback.length = 0;
    for (const id of ALL) {
      const { feedback } = (await card(id)).json.staff;
      if (sees.includes(id)) expect(feedback).toBeNull();
      else expect(feedback).toMatchObject({ detail: PAIN_HIDDEN_NOTICE, pain: false, rpe: null, painHidden: true, date: '2026-12-23' });
    }
  });

  it('staff/attention: a pain out of reach is not counted, a request on it still is', async () => {
    db.tables.workout_feedback_messages.length = 0;
    for (const f of db.tables.workout_feedback) { f.coach_reply = null; f.coach_reply_at = null; }
    const get = async () => (await read(await (await import('@/app/api/staff/attention/route')).GET(req('/api/staff/attention')))).json;
    expect(await get()).toMatchObject({ pain: sees.length, wantsReply: 0, people: sees.length });
    for (const f of db.tables.workout_feedback) f.wants_feedback = true;
    // The list's own scope still narrows it: an academy coach reads their trainees only.
    const counts = await get();
    expect(counts.pain).toBe(sees.length);
    expect(counts.wantsReply).toBe(who.roles && (who.roles as string[]).includes('coach') ? hidden.length : 0);
  });

  it('academy/feedback: the trainee\'s report, for whoever may open it', async () => {
    const { GET } = await import('@/app/api/academy/feedback/route');
    const report = async (id: string) => read(await GET(req(`/api/academy/feedback?athleteId=${id}&date=${day}`)));
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(ago(11)));
    for (const pain of [true, false]) {
      for (const f of db.tables.workout_feedback) f.pain = pain;
      for (const id of ALL) {
        const r = await report(id);
        if (r.status === 403) continue;
        if (sees.includes(id)) expect(r.json.traineeReport).toMatchObject({ pain, comment: `סוד ${id}` });
        else {
          expect(r.json.traineeReport).toMatchObject({ pain: null, painDetail: null, painHidden: true, feel: 2, difficulty: 5 });
          expect(r.json.traineeReport.comment).toBe(pain ? PAIN_HIDDEN_NOTICE : `סוד ${id}\n${PAIN_HIDDEN_NOTICE}`);
        }
      }
    }
  });

  it('packs/week-summary: the mark says who may not see, not that somebody reported', async () => {
    db.tables.pack_week_summaries.push({ pack_id: PACK, week_start: '2026-12-13', msg_by_day: [1], attendance: [], items: [] });
    expect((await pack()).json.summary.painHidden).toBe(hidden.length ? true : undefined);
  });

  it('coach/pulse: a row that was only pain goes, and is not counted', async () => {
    const { json, text } = await pulse();
    expect(json.attention.map((a: { athleteId: string }) => a.athleteId).sort()).toEqual([...sees].sort());
    expect(json.counts).toMatchObject({ attention: sees.length, pain: sees.length });
    for (const id of hidden) expect(text).not.toContain(`כאב של ${id}`);
  });

  it('coach/pulse: a row that also asked for an answer stays, for that alone', async () => {
    for (const f of db.tables.workout_feedback) f.wants_feedback = true;
    const { json } = await pulse();
    expect(json.attention).toHaveLength(3);
    for (const a of json.attention) {
      if (sees.includes(a.athleteId)) expect(a).toMatchObject({ reasons: ['pain', 'wants'], priority: 3 });
      else expect(a).toMatchObject({ reasons: ['wants'], painTimes: 0, painDetail: null, priority: 2, painHidden: true });
    }
  });

  it('club/summary: names only in scope, the counts are the club\'s', async () => {
    const { json } = await club();
    expect(json.painReports.reporters.map((r: { athleteId: string }) => r.athleteId).sort()).toEqual([...sees].sort());
    expect(json.painReports.total).toBe(3);
  });

  it('packs/week-summary: pain items in scope, the rest untouched', async () => {
    db.tables.pack_week_summaries.push({ pack_id: PACK, week_start: '2026-12-13', msg_by_day: [1], attendance: [], items: [
      ...ALL.map((id) => ({ kind: 'pain', athleteId: id, text: `פצוע ${id}`, messageId: id })),
      { kind: 'question', athleteId: OTHER, text: 'מתי?', messageId: 'q' }] });
    const { json } = await pack();
    const items = json.summary.items as Array<{ kind: string; athleteId: string }>;
    expect(items.filter((i) => i.kind === 'pain').map((i) => i.athleteId)).toEqual(sees);
    expect(items.filter((i) => i.kind === 'question')).toHaveLength(1);
    expect(json.summary.painHidden).toBe(hidden.length ? true : undefined);
  });

  it('workout-feedback list: pain and what was written about it', async () => {
    const { json, text } = await list();
    for (const i of json.items) {
      if (sees.includes(i.athleteId)) expect(i).toMatchObject({ pain: true, painDetail: `כאב של ${i.athleteId}`, comment: `סוד ${i.athleteId}` });
      else expect(i).toMatchObject({ pain: null, painDetail: null, comment: null, coachReply: null, messages: [], painHidden: true, coachReplyAt: ago(4), difficulty: 5 });
    }
    expect(json.counts.pain).toBe(sees.length);
    expect(json.counts.painHidden).toBe(json.items.some((i: { athleteId: string }) => hidden.includes(i.athleteId)) ? true : undefined);
    for (const id of hidden) expect(text).not.toMatch(new RegExp(`(כאב של|סוד|תשובה|הודעה) ${id}`));
    // Nobody is moved to "did not answer" because their pain is hidden.
    expect(json.missing).toEqual([]);
  });

  it('workout-feedback, one answer and its thread', async () => {
    const thread = await import('@/app/api/workout-feedback/[id]/messages/route');
    for (const id of ALL) {
      const r = await one(id);
      const t = await read(await thread.GET(req(`/api/workout-feedback/f-${id}/messages`), p(`f-${id}`)));
      if (sees.includes(id)) {
        expect(r.json.existing).toMatchObject({ pain: true, pain_detail: `כאב של ${id}`, comment: `סוד ${id}` });
        expect(t.status).toBe(200);
      } else {
        expect(r.text).not.toMatch(/כאב של|סוד|תשובה/);
        if (r.status === 200) expect(r.json.existing).toMatchObject({ pain: null, pain_detail: null, painHidden: true });
        else expect(r.status).toBe(403);
        // The answer of a thread with nothing in it: a refusal here alone would say "pain".
        // Academy staff have no club runner's threads at all, pain or not: 404 as before.
        if ((who.roles as string[]).includes('coach')) expect(t).toMatchObject({ status: 200, json: { messages: [], coachReply: null, viewerSide: 'coach' } });
        else expect(t.status).toBe(404);
        expect(db.tables.workout_feedback.find((f) => f.id === `f-${id}`)!.coach_last_read_at ?? null).toBeNull();
      }
    }
  });
});

describe('the edges', () => {
  it('a member of staff sees their own', async () => {
    user = staff(['academy_manager'], CLUB);
    expect((await rosterGet()).json.runners.find((r: { id: string }) => r.id === CLUB).pain).not.toBeNull();
    expect((await one(CLUB)).json.existing.pain).toBe(true);
  });

  it('a scope that cannot be read hides everybody else, and the screen still answers', async () => {
    user = staff(['coach'], 'cc');
    scopeFails = true;
    const { status, json } = await rosterGet();
    expect(status).toBe(200);
    expect(json.runners.every((r: { pain: unknown; painHidden: boolean }) => r.pain === null && r.painHidden)).toBe(true);
  });

  it('no read per runner: the same number of queries for 3 and for 60', async () => {
    user = staff(['academy_coach'], 'ac');
    const count = async () => { db.log.length = 0; await rosterGet(); return db.log.length; };
    const three = await count();
    roster.value = { ...(roster.value as object), runners: Array.from({ length: 60 }, (_, i) => row(`x${i}`, null)) };
    expect(await count()).toBeLessThanOrEqual(three);
    expect(three).toBeLessThanOrEqual(3);
  });

  it('the shared roster is not changed by a narrower caller', async () => {
    const before = JSON.stringify(roster.value);
    user = staff(['academy_coach'], 'ac'); await rosterGet();
    expect(JSON.stringify(roster.value)).toBe(before);
  });

  it('a hidden pain no longer lifts the runner to the top of the list', () => {
    const r = { runners: [row(CLUB, { repeat: true }), row(MINE, null, { missedRun: 5 })] } as never;
    expect(rosterFor(r, () => false).runners.map((x) => x.id)).toEqual([MINE, CLUB]);
  });

  it('the mark is on everybody out of reach, also with no pain: it says nothing about who reported', () => {
    const f = { pain: false, painDetail: null, comment: 'היה כיף', coachReply: null, coachReplyAt: null, messages: [] };
    expect(feedbackWithoutPain(f)).toMatchObject({ pain: null, painHidden: true, comment: 'היה כיף' });
  });
});
