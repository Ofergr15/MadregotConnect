// Who reads the pain answer of a run because of what they are to the runner (lib/feedback/pain-relations, switch
// `pain_answers_to_leaders`). Real routes and gates on the memory db; synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';

const P1 = 'pack-1'; const P2 = 'pack-2'; const P3 = 'pack-3'; const YOUTH = 'pack-youth';
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const SCHEMA = {
  athletes: ['id', 'name', 'avatar_url', 'group_id', 'is_academy', 'is_youth', 'availability', 'created_at', 'status', 'approved', 'role', 'extra_roles', 'coach_id', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'email', 'last_seen_at', 'is_test_account', 'is_super_user', 'academy_joined_on'],
  athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at'],
  academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'],
  pack_leaders: ['pack_id', 'athlete_id', 'created_by', 'created_at'],
  workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at', 'created_at', 'withdrawn_at', 'coach_last_read_at', 'athlete_last_read_at'],
  workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'start_time', 'duration', 'laps'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let db: ReturnType<typeof createMemoryDb>;
let broken: (q: { table: string; columns?: string }) => boolean;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let user: Record<string, unknown>;
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
type Told = { athleteId: string; kind: string; icon?: string; hideActor?: boolean; actorAthleteId?: string | null; copy: (l: string) => { title: string; body: string } };
const told: Told[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: Told) => { told.push(o); return {}; } }));
type Staff = { icon?: string; hideActor?: boolean; narrow?: (ids: string[]) => Promise<string[]>; copy: Told['copy'] };
const staffTold: Array<{ id: string; body: string; icon?: string; hideActor?: boolean }> = [];
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (o: Staff) => {
  const all = ['boss', 'coach', 'y-coach'];
  for (const id of o.narrow ? await o.narrow(all) : all) staffTold.push({ id, body: o.copy('he').body, icon: o.icon, hideActor: o.hideActor });
  return {};
} }));

vi.mock('@/lib/athletes/weekly-volume', () => ({ fetchWeeklyVolume: async () => ({ weeks: [], byAthlete: new Map() }) }));
vi.mock('@/lib/coach/roster-server', () => ({
  readLists: async () => null,
  computeRoster: async (_db: unknown, o: { onlyAthleteId: string }) => ({
    meta: { today: new Date().toISOString().slice(0, 10), activityWeek: null }, squads: [],
    runners: [{ id: o.onlyAthleteId, lists: [], accuracy: [], missedStreak: 0, pain: { date: 'd', detail: 'ברך', where: null, rpe: 7, repeat: false } }],
  }),
}));

const { painRelations, leadsPack, neutralPainWords } = await import('@/lib/feedback/pain-relations');
const { painAnswerEyes, callerMaySeePainAnswer } = await import('@/lib/feedback/pain-answer-readers');
const { callerMaySeePain } = await import('@/lib/feedback/pain-server');
const { sendFeedbackAlerts } = await import('@/lib/feedback/feedback-alerts');
const route = await import('@/app/api/packs/[id]/pain-answers/route');
const list = await import('@/app/api/workout-feedback/route');
const card = await import('@/app/api/coach/athlete/[id]/route');
const thread = await import('@/app/api/workout-feedback/[id]/messages/route');

const as = (athleteId: string, roles: string[], over = {}) => ({ email: `${athleteId}@x`, isSuperUser: false, canApprove: false, isStaff: roles.some((r) => r !== 'runner'), athleteId, role: roles[0], roles, isCoreRunner: false, ...over });
const LEADER = as('leader', ['runner']);
const Y_COACH = as('y-coach', ['academy_coach']);
const find = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const open = (enabled = true, set_at: string | null = ago(24 * 60)) => { db.tables.feature_enablements.length = 0; db.tables.feature_enablements.push({ feature: 'pain_answers_to_leaders', scope_type: 'club', scope_id: '*', enabled, set_at }); };
const moved = (athlete_id: string, group_id: string | null, from_date: string, created_at = ago(24 * 50)) => db.tables.athlete_pack_history.push({ id: `h${db.tables.athlete_pack_history.length}`, athlete_id, group_id, from_date, created_at });
const get = async (pack = P1) => {
  const res = await route.GET(new Request(`http://x/api/packs/${pack}/pain-answers`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id: pack }) });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text), cache: res.headers.get('cache-control') };
};
const ids = (j: { members: Array<{ athleteId: string }> }) => j.members.map((m) => m.athleteId).sort();
const relation = async (reader: string, runner: string, isStaff = false) => (await painRelations(db.client as never, { athleteId: reader, isStaff }, [runner])).get(runner) ?? null;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken = () => false;
  told.length = 0; staffTold.length = 0;
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (broken(q) ? { code: '57014', message: 'timeout' } : null) } as MemoryDbOptions);
  const person = (id: string, over = {}) => db.tables.athletes.push({ id, name: `שם ${id}`, avatar_url: 'http://face', group_id: P1, is_academy: false, is_youth: false, availability: 'active', created_at: ago(9999), status: 'active', approved: true, role: 'runner', extra_roles: [], coach_id: COACH_ID, academy_coach_id: null, email: `${id}@x`, last_seen_at: null, is_test_account: false, is_super_user: false, ...over });
  person('leader'); person('leader-2', { group_id: P2 }); person('runner'); person('runner-2', { group_id: P2 });
  person('trainee', { is_academy: true, academy_coach_id: 'a-coach' });
  person('young', { is_youth: true, academy_coach_id: 'y-coach' });
  person('coach', { role: 'coach', group_id: null }); person('a-coach', { role: 'academy_coach', group_id: null }); person('y-coach', { role: 'academy_coach', group_id: null });
  person('boss', { role: 'admin', group_id: null });
  for (const [i, id] of [P1, P2, P3].entries()) db.tables.groups.push({ id, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal: `2:${30 + i * 5}` }, created_at: ago(100 - i) });
  db.tables.pack_leaders.push({ pack_id: P1, athlete_id: 'leader' }, { pack_id: P2, athlete_id: 'leader-2' });
  db.tables.academy_trainee_coaches.push({ athlete_id: 'trainee', coach_id: 'a-coach' }, { athlete_id: 'young', coach_id: 'y-coach' });
  for (const [i, id] of ['leader', 'runner', 'runner-2', 'trainee', 'young'].entries()) {
    db.tables.workout_feedback.push({ id: `f-${id}`, athlete_id: id, garmin_activity_id: 100 + i, difficulty: 7, feel: 2, pain: true, pain_detail: `ברך ${id}`, wants_feedback: false, comment: `סוד ${id}`, coach_reply: null, coach_reply_at: null, created_at: ago(5), withdrawn_at: null });
  }
  for (const id of ['leader', 'runner', 'trainee']) moved(id, P1, '2000-01-01');
  open();
});

describe('the relation', () => {
  it('a leader: the club runners of their own pack, and nobody else', async () => {
    expect(await relation('leader', 'runner')).toBe('leader');
    expect(await relation('leader', 'runner-2')).toBeNull();
    expect(await relation('runner', 'leader')).toBeNull();
    expect(await relation('leader', 'trainee')).toBeNull(); // the academy: the coach's
    expect(await relation('leader', 'young')).toBeNull(); // U21
    expect(await relation('leader', 'leader')).toBeNull(); // themselves: not by relation
  });
  it('the coach: their own academy or U21 trainee, and no other coach by role', async () => {
    expect(await relation('a-coach', 'trainee', true)).toBe('coach');
    expect(await relation('y-coach', 'young', true)).toBe('coach'); // U21
    expect(await relation('a-coach', 'young', true)).toBeNull(); // U21
    expect(await relation('coach', 'young', true)).toBeNull(); // U21
    expect(await relation('coach', 'trainee', true)).toBeNull();
    expect(await relation('coach', 'runner', true)).toBeNull();
    expect(await relation('y-coach', 'young', false)).toBeNull(); // U21: paired, and no longer staff
  });
  it('only as it is now: taken off, moved, removed, on a break, turned 21 or left the academy', async () => {
    find('runner').group_id = P2;
    expect(await relation('leader', 'runner')).toBeNull();
    find('runner').group_id = P1;
    for (const off of [{ status: 'removed' }, { status: 'pending' }, { status: 'paused' }, { availability: 'paused' }, { is_youth: true }]) {
      const was = { ...find('leader') };
      Object.assign(find('leader'), off);
      expect(await relation('leader', 'runner'), JSON.stringify(off)).toBeNull();
      expect(await leadsPack(db.client as never, 'leader', P1)).toBe(false);
      Object.assign(find('leader'), was);
    }
    db.tables.pack_leaders.splice(0, 1);
    expect(await relation('leader', 'runner')).toBeNull();
    find('y-coach').status = 'removed';
    expect(await relation('y-coach', 'young', true)).toBeNull(); // U21
    find('y-coach').status = 'active';
    find('young').is_youth = false;
    expect(await relation('y-coach', 'young', true)).toBeNull();
    db.tables.academy_trainee_coaches.length = 0;
    find('trainee').academy_coach_id = 'coach';
    expect(await relation('a-coach', 'trainee', true)).toBeNull();
  });
  it('only packs 1 to 3', async () => {
    db.tables.groups.push({ id: YOUTH, name: 'Juniors', coach_id: COACH_ID, pace_profile: null, created_at: ago(1) });
    db.tables.pack_leaders.push({ pack_id: YOUTH, athlete_id: 'leader' });
    find('runner').group_id = YOUTH;
    expect(await relation('leader', 'runner')).toBeNull();
    expect(await leadsPack(db.client as never, 'leader', YOUTH)).toBe(false);
  });
  it.each(['athletes', 'pack_leaders', 'groups'])('%s not read: an error, not "nobody"', async (table) => {
    broken = (q) => q.table === table;
    await expect(relation('leader', 'runner')).rejects.toBeTruthy();
  });
  it('the pairs not read: an error, not "nobody"', async () => {
    broken = (q) => q.table === 'academy_trainee_coaches';
    await expect(relation('y-coach', 'young', true)).rejects.toBeTruthy();
  });
});

describe('GET /api/packs/:id/pain-answers', () => {
  it('the leader: a yes or no per run of their pack, and no other word', async () => {
    user = LEADER;
    db.tables.workout_feedback.push(
      { id: 'n1', athlete_id: 'runner', garmin_activity_id: 200, pain: false, created_at: ago(30), withdrawn_at: null },
      { id: 'n2', athlete_id: 'runner', garmin_activity_id: 201, pain: null, created_at: ago(40), withdrawn_at: null },
      { id: 'n3', athlete_id: 'runner', garmin_activity_id: 202, pain: true, created_at: ago(20), withdrawn_at: ago(1) },
      { id: 'n4', athlete_id: 'runner', garmin_activity_id: null, pain: true, created_at: ago(20), withdrawn_at: null },
      { id: 'n5', athlete_id: 'runner', garmin_activity_id: 203, pain: true, created_at: ago(24 * 9), withdrawn_at: null },
    );
    const { status, json, text, cache } = await get();
    expect(status).toBe(200);
    expect(cache).toContain('no-store');
    expect(ids(json)).toEqual(['leader', 'runner', 'trainee']); // the U21 member is not there at all
    const of = (id: string) => json.members.find((m: { athleteId: string }) => m.athleteId === id);
    expect(of('runner').answers.map((a: { pain: boolean | null }) => a.pain)).toEqual([true, false, null]);
    expect(Object.keys(of('runner').answers[0]).sort()).toEqual(['at', 'pain']);
    expect(of('trainee')).toEqual({ athleteId: 'trainee', name: 'שם trainee', painHidden: true });
    expect(text).not.toMatch(/ברך|סוד|young|difficulty|comment/);
  });
  it('"view as" the leader or an admin: their own row says it is hidden, the rest is as before', async () => {
    for (const who of [LEADER, as('leader', ['admin'])]) {
      user = who;
      const was = (await get()).json.members;
      user = { ...who, viewingAsBy: 'boss@x' };
      const now = (await get()).json.members;
      expect(now.find((m: { athleteId: string }) => m.athleteId === 'leader')).toEqual({ athleteId: 'leader', name: 'שם leader', painHidden: true });
      const rest = (l: Array<{ athleteId: string; since?: string }>) => l.filter((m) => m.athleteId !== 'leader').map((m) => ({ ...m, since: !!m.since }));
      expect(rest(now)).toEqual(rest(was));
    }
  });
  it('refuses everybody else, and lets an admin in', async () => {
    for (const who of [as('runner', ['runner']), as('leader-2', ['runner']), as('coach', ['coach']), as('a-coach', ['academy_coach']), as('y-coach', ['academy_coach', 'academy_manager'])]) {
      user = who;
      expect((await get()).status, String(who.athleteId)).toBe(403);
    }
    user = LEADER;
    expect((await get(P2)).status).toBe(403);
    user = as('boss', ['admin']);
    expect((await get()).json.members.every((m: { answers?: unknown }) => !!m.answers)).toBe(true);
  });
  it('a leader who is staff too gets what every leader gets', async () => {
    find('leader').role = 'academy_coach';
    user = as('leader', ['academy_coach']);
    const { json } = await get();
    expect(ids(json)).not.toContain('young');
    expect(json.members.find((m: { athleteId: string }) => m.athleteId === 'trainee')).toMatchObject({ painHidden: true });
  });
  it('off: not there, for the leader and for an admin', async () => {
    open(false);
    for (const who of [LEADER, as('boss', ['admin'])]) { user = who; expect((await get()).json).toEqual({ error: 'feature_off', code: 'feature_off' }); }
    db.tables.feature_enablements.length = 0;
    expect((await get()).status).toBe(404);
  });
  it.each([
    ['who the people are', (q: { table: string; columns?: string }) => q.table === 'athletes' && !!q.columns?.includes('availability')],
    ['the leaders', (q: { table: string }) => q.table === 'pack_leaders'],
    ['the packs', (q: { table: string; columns?: string }) => q.table === 'groups' && !!q.columns?.includes('pace_profile')],
    ['the answers', (q: { table: string }) => q.table === 'workout_feedback'],
    ['the pack moves', (q: { table: string }) => q.table === 'athlete_pack_history'],
    ['the academy past', (q: { table: string }) => q.table === 'academy_coach_history'],
  ])('%s not read: 503 and no list, never "no pain reported"', async (_n, fail) => {
    user = LEADER;
    broken = fail;
    const { status, json } = await get();
    expect(status).toBe(503);
    expect(json).toEqual({ error: 'not_read', code: 'not_read' });
  });
});

describe('GET /api/packs/:id/pain-answers: nothing from before', () => {
  const of = async (id = 'runner') => (await get()).json.members.find((m: { athleteId: string }) => m.athleteId === id);
  const answer = (id: string, h: number, athlete_id = 'runner') => db.tables.workout_feedback.push({ id, athlete_id, garmin_activity_id: 300 + h, pain: true, created_at: ago(h), withdrawn_at: null });
  beforeEach(() => { user = LEADER; answer('old', 30); });
  it('an answer from before the switch opened for this reader is not shown, and `since` says from when', async () => {
    expect((await of()).answers).toHaveLength(2);
    const at = ago(10);
    open(true, at);
    expect(await of()).toMatchObject({ since: at, answers: [{ pain: true }] });
    open(true, at.replace('Z', '+00:00')); // as the database writes it
    expect((await of()).answers).toHaveLength(1);
    expect((await of('leader')).answers).toHaveLength(1); // their own is not cut
    answer('mine', 30, 'leader');
    expect((await of('leader')).answers).toHaveLength(2);
  });
  it('the row that decides for the reader gives the time, not the club row', async () => {
    db.tables.feature_enablements.push({ feature: 'pain_answers_to_leaders', scope_type: 'athlete', scope_id: 'leader', enabled: true, set_at: ago(1) });
    expect((await of()).answers).toEqual([]);
  });
  it.each([null, 'soon'])('no readable time (%s): nothing at all', async (at) => {
    open(true, at);
    expect((await get()).status).toBe(404);
  });
  it('an admin reads all of the days, as before', async () => {
    open(true, ago(1));
    user = as('boss', ['admin']);
    expect((await of()).answers).toHaveLength(2);
  });
  it('only since the runner joined this pack', async () => {
    db.tables.athlete_pack_history.length = 0;
    moved('runner', P2, '2000-01-01', ago(10)); moved('runner', P1, ago(48).slice(0, 10), ago(10)); // dated back
    expect((await of()).answers).toHaveLength(1);
    moved('runner', P2, ago(-72).slice(0, 10), ago(4)); moved('runner', P1, ago(-96).slice(0, 10), ago(3)); // starts later
    expect(await of()).toMatchObject({ painHidden: true });
  });
  it.each([
    ['no row at all', () => { db.tables.athlete_pack_history.length = 0; }],
    ['the last row names another pack', () => { moved('runner', P2, ago(200).slice(0, 10)); }],
    ['in the academy once', () => { find('runner').academy_joined_on = '2025-01-01'; }],
    ['coached in the academy once', () => { db.tables.academy_coach_history.push({ id: 'c', athlete_id: 'runner', coach_id: 'a-coach', started_on: '2025-01-01', ended_on: '2025-02-01' }); }],
  ])('no date to rely on (%s): hidden, and no answers', async (_n, make) => {
    make();
    expect(await of()).toEqual({ athleteId: 'runner', name: 'שם runner', painHidden: true });
  });
});

describe('the staff routes', () => {
  const eyes = async (who: unknown, of: string[], at: string | null = ago(5)) => { const sees = await painAnswerEyes(db.client as never, who as never, of); return of.filter((id) => sees(id, at)); };
  it('U21: that coach only what was given since it opened; the staff rule whenever', async () => {
    open(true, ago(10));
    expect(await eyes(Y_COACH, ALL)).toEqual(['young']);
    for (const at of [ago(11), null]) {
      expect(await eyes(Y_COACH, ALL, at)).toEqual([]);
      expect(await callerMaySeePainAnswer(db.client as never, Y_COACH as never, 'young', at)).toBeNull();
      expect(await eyes(as('boss', ['admin']), ALL, at)).toEqual(ALL);
      expect(await eyes(as('a-coach', ['academy_coach']), ALL, at)).toEqual(['trainee']);
    }
    open(true, null);
    expect(await eyes(Y_COACH, ALL)).toEqual([]);
  });
  const ALL = ['runner', 'trainee', 'young'];
  it('U21: the paired coach is added; every other staff caller is exactly as before', async () => {
    const all = [as('coach', ['coach']), as('a-coach', ['academy_coach']), as('m', ['runner', 'academy_manager']), as('boss', ['admin'])];
    const on = await Promise.all(all.map((w) => eyes(w, ALL)));
    expect(await eyes(Y_COACH, ALL)).toEqual(['young']);
    expect(await callerMaySeePainAnswer(db.client as never, Y_COACH as never, 'young', ago(5))).toBe('staff');
    open(false);
    expect(await Promise.all(all.map((w) => eyes(w, ALL)))).toEqual(on);
    expect(await eyes(Y_COACH, ALL)).toEqual([]);
    expect(await callerMaySeePainAnswer(db.client as never, Y_COACH as never, 'young', ago(5))).toBeNull();
  });
  it('a leader gets nothing on a staff route, staff or not', async () => {
    expect(await eyes(LEADER, ALL)).toEqual([]);
    find('leader').role = 'academy_coach';
    expect(await eyes(as('leader', ['academy_coach']), ALL)).toEqual([]);
  });
  it('U21: the card gives that coach the answer and a mark in place of the reports, and nothing from before', async () => {
    user = Y_COACH;
    const read = async () => (await (await card.GET(new Request('http://x/api/coach/athlete/young', { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id: 'young' }) })).json());
    const on = await read();
    expect(on.staff).toMatchObject({ painReportsHidden: true, feedback: { pain: true, detail: 'ברך young' } });
    expect(on.staff).not.toHaveProperty('painReports');
    expect(on.runner.pain).not.toBeNull();
    open(true, ago(24 * 20)); // the roster row speaks for more days than that
    expect(await read()).toMatchObject({ runner: { pain: null, painHidden: true }, staff: { feedback: { pain: true } } });
    open(true, ago(1));
    const before = await read();
    expect(before).toMatchObject({ runner: { painHidden: true }, staff: { feedback: { pain: false, painHidden: true } } });
    expect(JSON.stringify(before)).not.toMatch(/ברך|סוד/);
  });
  it('U21: one answer and its thread, by the time of the answer', async () => {
    user = Y_COACH;
    db.tables.workout_feedback_messages.push({ id: 'm', feedback_id: 'f-young', sender_athlete_id: 'young', body: 'סוד', created_at: ago(4) });
    const one = async () => (await (await list.GET(new Request('http://x/api/workout-feedback?athleteId=young&activityId=104', { headers: { authorization: 'Bearer t' } }))).json()).existing;
    const talk = async () => (await (await thread.GET(new Request('http://x/t', { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id: 'f-young' }) })).json()).messages;
    expect(await one()).toMatchObject({ pain: true });
    expect(await one()).not.toHaveProperty('created_at');
    expect(await talk()).toHaveLength(1);
    open(true, ago(1));
    expect(await one()).toMatchObject({ pain: null, comment: null, painHidden: true });
    expect(await talk()).toEqual([]);
  });
  it('U21: the pain reports, with the body area, are not opened by it', async () => {
    expect(await callerMaySeePain(db.client as never, Y_COACH as never, 'young')).toBeNull();
  });
  it('a whole club at once is read in parts, and one part not read hides', async () => {
    const many = [...Array.from({ length: 450 }, (_, i) => `x${i}`), 'young'];
    expect(await eyes(Y_COACH, many)).toEqual(['young']);
    let reads = 0;
    broken = (q) => q.table === 'athletes' && !!q.columns?.includes('availability') && ++reads === 3;
    expect(await eyes(Y_COACH, many)).toEqual([]);
    expect(reads).toBe(3);
  });
  it('U21: the pair not read hides', async () => {
    broken = (q) => q.table === 'academy_trainee_coaches';
    expect(await eyes(Y_COACH, ALL)).toEqual([]);
  });
  it('U21: the feedback list gives the paired coach the answer, and off it is hidden', async () => {
    user = Y_COACH;
    const read = async () => (await (await list.GET(new Request('http://x/api/workout-feedback?list=1', { headers: { authorization: 'Bearer t' } }))).json()).items ?? [];
    const row = async () => (await read()).find((r: { athleteId: string }) => r.athleteId === 'young');
    expect(await row()).toMatchObject({ pain: true });
    open(true, ago(1));
    expect(await row()).toMatchObject({ pain: null, painHidden: true, comment: null });
    open(false);
    expect(await row()).toMatchObject({ pain: null, painHidden: true });
  });
});

describe('the words of the pushes', () => {
  const send = (athleteId: string) => sendFeedbackAlerts(db.client as never, { athleteId, garminActivityId: 1, painNew: true, hardNew: false, askNew: false, claim: null });
  const NEUTRAL = 'יש דיווח חדש, לפתיחה באפליקציה';
  it('a new reader hears that there is a report, with no name, pain or face; the others as before', async () => {
    find('coach').role = 'coach';
    db.tables.pack_leaders.push({ pack_id: P1, athlete_id: 'coach' });
    await send('runner');
    expect(staffTold.map((s) => [s.id, s.body === NEUTRAL, !!s.icon, !!s.hideActor]).sort()).toEqual([['boss', false, true, false], ['coach', true, false, true]]);
    expect(told.map((t) => [t.athleteId, t.copy('he').body, t.icon, t.hideActor])).toEqual([['coach', NEUTRAL, undefined, true]]);
    expect(told[0].actorAthleteId).toBe('runner'); // still asked about: a test account, a pending runner, quiet hours
    expect(told.some((t) => t.athleteId === 'leader')).toBe(false); // a leader gets no push
  });
  it('off: the words of today', async () => {
    open(false);
    db.tables.pack_leaders.push({ pack_id: P1, athlete_id: 'coach' });
    await send('runner');
    expect([...staffTold.map((s) => s.body), ...told.map((t) => t.copy('he').body)].every((b) => b.includes('שם runner'))).toBe(true);
  });
  it('the relation not read: neutral, and nobody is lost', async () => {
    broken = (q) => q.table === 'pack_leaders';
    expect(await neutralPainWords(db.client as never, ['coach'], 'runner')).toEqual(new Set(['coach']));
    await send('runner');
    expect(told.map((t) => t.copy('he').body)).toEqual([NEUTRAL]);
  });
});
